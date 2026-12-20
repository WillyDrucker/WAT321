import type * as vscode from "vscode";
import type { BridgeStage, BridgeWaitMode } from "../../engine/bridgeTypes";
import type {
  BackendDispatcher,
  DispatchRequest,
  DispatchResult,
} from "../../engine/dispatcher/dispatcherTypes";
import {
  deleteHeartbeat,
  retireHeartbeat,
  writeHeartbeat,
} from "../../engine/heartbeat/heartbeatWriter";
import { workspaceHash } from "../../engine/workspaceHash";
import {
  managedServeOf,
  readOpenCodeRoutesConfigSnapshot,
} from "../../shared/bridge/openCodeRoutesConfigSnapshot";
import type { SessionTarget } from "../../shared/bridge/sessionAliases";
import { readRoutesSettings } from "../openCodeRoutesConfig";
import {
  clearOpenCodeWidgetHeartbeat,
  writeOpenCodeLastUsed,
  writeOpenCodeWidgetHeartbeat,
} from "./openCodeDispatchHeartbeat";
import { createDispatchSession, sessionForAlias } from "./openCodeDispatchSession";
import { DISPATCH_TIMEOUT_MS, runSessionTurn } from "./openCodeSessionTurn";

/**
 * Fire-and-forget dispatcher for the opencode and local targets. It
 * implements the engine's `BackendDispatcher`, so `OutboundWatcher`
 * drives it like the Codex one: an outbound envelope lands, `run()`
 * resolves the session and route, keeps the stage and widget heartbeats
 * beating, and hands the turn to `openCodeSessionTurn.ts`. Sync
 * dispatches never come through here. They run inline in the MCP
 * runtime (`WAT321_MCP_SERVER/bin/opencode/dispatch.mjs`).
 */

const HEARTBEAT_INTERVAL_MS = 5_000;

interface InFlightDispatch {
  controller: AbortController;
  heartbeatTimer: ReturnType<typeof setInterval>;
}

class OpenCodeDispatcher implements BackendDispatcher {
  private accepting = true;
  private inFlight = new Set<InFlightDispatch>();

  constructor(readonly target: SessionTarget) {}

  isAccepting(): boolean {
    return this.accepting;
  }

  async run(request: DispatchRequest): Promise<DispatchResult> {
    const env = request.envelope;
    const startedAt = Date.now();
    // A prompt queued while OpenCode is off is answered at once, so its
    // caller is not left waiting. The setting is read live, since a
    // config that could not be rewritten may still name a server.
    const cfg = readRoutesSettings().enabled ? readOpenCodeRoutesConfigSnapshot() : null;
    const serve = managedServeOf(cfg);
    if (serve === null) {
      return {
        body:
          cfg?.openCodeServerIssue ||
          "opencode serve is not running. Enable OpenCode in WAT321 settings.",
        error: true,
      };
    }
    const existing = sessionForAlias(this.target, env.sessionAlias, cfg);
    if (!existing.ok) return { body: existing.error, error: true };

    const controller = new AbortController();
    if (request.signal.aborted) controller.abort();
    request.signal.addEventListener("abort", () => controller.abort(), { once: true });

    // Named before the session exists so the heartbeats can start at
    // once. A session about to be created fills the rest in.
    let session = existing.value;
    const fallbackAlias = env.alias || (this.target === "local" ? "Local LLM" : "OpenCode");
    const widget = {
      alias: session?.route?.alias || fallbackAlias,
      instanceId: session?.route?.id ?? null,
      sessionId: session?.sessionId ?? null,
      dataRetention: session?.route?.dataRetention ?? null,
      model: session?.route?.model ?? "",
    };

    // The stage walk has to pass `working`, or the stage coordinator
    // holds there for the whole dispatch and the reply just appears.
    const startedAtIso = new Date(startedAt).toISOString();
    const wsHash = workspaceHash(request.workspacePath);
    let stage: BridgeStage = "dispatched";
    let completed = false;
    // Every call here was queued by a caller that did not wait, so no
    // indicator shows a blocked caller for it.
    const waitMode: BridgeWaitMode = "fire-and-forget";
    const beatTurn = (): void => {
      try {
        writeHeartbeat({
          dispatchId: env.id,
          target: env.target,
          workspaceHash: wsHash,
          stage,
          activeTool: null,
          lastProgressAt: Date.now(),
          turnStartedAt: startedAt,
          waitMode,
        });
      } catch {
        // best-effort
      }
    };
    const beatWidget = (): void =>
      writeOpenCodeWidgetHeartbeat({
        startedAt: startedAtIso,
        requestId: env.id,
        ...widget,
        // The dispatch ceiling, kept in the heartbeat's shape.
        timeoutMs: DISPATCH_TIMEOUT_MS,
        waitMode,
      });
    // A stage change restamps the turn heartbeat alone. Constraint: one
    // widget heartbeat serves every call, so rewriting it at the end of
    // this one could take it from a call that started later.
    const setStage = (next: BridgeStage): void => {
      if (next === stage) return;
      stage = next;
      beatTurn();
    };
    const beat = (): void => {
      beatTurn();
      beatWidget();
    };
    beat();
    const heartbeatTimer = setInterval(beat, HEARTBEAT_INTERVAL_MS);
    const handle: InFlightDispatch = { controller, heartbeatTimer };
    this.inFlight.add(handle);

    try {
      if (session === null) {
        const created = await createDispatchSession(
          this.target,
          cfg,
          serve,
          env.instanceId ?? null,
          controller.signal
        );
        if (controller.signal.aborted) throw new Error("dispatch aborted");
        if (!created.ok) return { body: created.error, error: true };
        session = created.value;
        widget.sessionId = session.sessionId;
        if (session.route) {
          widget.alias = session.route.alias;
          widget.instanceId = session.route.id;
          widget.dataRetention = session.route.dataRetention;
          widget.model = session.route.model;
        }
        beatWidget();
      }
      const result = await runSessionTurn({
        target: this.target,
        prompt: env.body,
        serve,
        session,
        alias: widget.alias,
        // Measured from the dispatch's start, so creating its session
        // comes out of the same ten minutes.
        deadline: startedAt + DISPATCH_TIMEOUT_MS,
        signal: controller.signal,
        setStage,
      });
      if (!result.error) {
        // A failed call writes no last-used entry: the widget would
        // name a route that did not answer.
        writeOpenCodeLastUsed(widget);
        // The walk plays its return only from a heartbeat it has read
        // at `complete`.
        setStage("complete");
        completed = true;
      }
      return result;
    } catch (err) {
      if (controller.signal.aborted) {
        return {
          body:
            "[Dispatch aborted.]\n\nThe in-flight call to " +
            widget.alias +
            " was cancelled (likely VS Code shutdown). Reissue the prompt if you still need the answer.",
          error: true,
        };
      }
      return {
        body: `Dispatch error: ${err instanceof Error ? err.message : String(err)}`,
        error: true,
      };
    } finally {
      clearInterval(heartbeatTimer);
      this.inFlight.delete(handle);
      // A completed turn's heartbeat stays long enough to be read.
      if (completed) retireHeartbeat(env.id);
      else deleteHeartbeat(env.id);
      clearOpenCodeWidgetHeartbeat(env.id);
    }
  }

  async shutdown(): Promise<void> {
    this.accepting = false;
    for (const dispatch of this.inFlight) {
      dispatch.controller.abort();
      clearInterval(dispatch.heartbeatTimer);
    }
    this.inFlight.clear();
  }
}

/** Build the dispatcher for a target with a `dispose` attached, so
 * the activation code can push it to `context.subscriptions`. No
 * logger: the dispatcher surfaces errors through the inbound
 * envelope's `error: true` flag, which is what the user sees. */
export function createOpenCodeDispatcher(
  target: SessionTarget
): vscode.Disposable & BackendDispatcher {
  const dispatcher = new OpenCodeDispatcher(target);
  return Object.assign(dispatcher, {
    dispose(): void {
      void dispatcher.shutdown();
    },
  });
}
