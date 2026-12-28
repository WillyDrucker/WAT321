import type { AppServerClient } from "../appServer/appServerClient";
import type { Envelope } from "../../engine/mailbox/envelope";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import type { TurnInterruptParams, TurnStartResult } from "../appServer/protocol";

import {
  COMPLETED_TURN_RECOVERY_WINDOW,
  INTERRUPT_RECOVERY_WINDOW,
  LATE_DELIVERY_WINDOW,
  pollRolloutForReply,
  type RecoveryWindow,
} from "./rolloutRecovery";
import { accumulateDelta, assembleTurnReply, type TurnCompleted } from "./turnCompletion";
import { writeProcessingFlag, writeSuppressCodexToast } from "./turnFlags";
import { createHeartbeatWriter } from "./turnHeartbeatWriter";
import { TurnMonitor } from "./turnMonitor";
import { buildTurnStartParams } from "./turnStartParams";
import type { TurnRollout } from "./turnRollout";
import { attachTurnWatchers } from "./turnWatchers";
import { PERSISTENT_EFFORT } from "../codexSettings/codexSessionPin";
import { HEARTBEAT_LINGER_MS, type BridgeWaitMode } from "../../engine/bridgeTypes";
import { LONGEST_ADAPTIVE_WAIT_MS } from "../../engine/mailbox/replyWait";

/**
 * Runs one Codex turn to its answer. Whatever comes first settles it, and only once: Codex says it's done,
 * the session's file has the answer, the user cancels, or it fails.
 */

/** Codex can think this long without a sign of life. */
const ADAPTIVE_STALL_FLOOR_MS = 120_000;

interface TurnRunnerOptions {
  client: AppServerClient;
  threadId: string;
  env: Envelope;
  workspacePath: string;
  wsHash: string;
  logger: EpicHandshakeLogger;
  waitMode: BridgeWaitMode;
  rollout: TurnRollout;
}

export async function runTurnOnce(opts: TurnRunnerOptions): Promise<string> {
  const { client, threadId, env, workspacePath, wsHash, logger, waitMode, rollout } = opts;
  const hb = createHeartbeatWriter({ envelopeId: env.id, wsHash, waitMode, logger });
  // Shows at once that it's on its way.
  hb.write("dispatched");
  const turnParams = await buildTurnStartParams({
    client,
    threadId,
    prompt: env.body,
    workspacePath,
    wsHash,
    logger,
  });
  return new Promise((resolve, reject) => {
    const itemText: Map<string, string> = new Map();
    let settled = false;

    const cleanup = (): void => {
      for (const listener of listeners) listener.dispose();
      disposeWatchers();
      monitor.stop();
      hb.scheduleCleanup(HEARTBEAT_LINGER_MS);
    };

    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      // However it ended, the status bar walks to the end from here.
      hb.write("complete");
      cleanup();
      fn();
    };

    // A stop has to name the turn, so there's nothing to stop before Codex has named it. It does so twice, in
    // its answer to `turn/start` and when the turn starts, and either one can get lost.
    let turnId: string | null = null;
    const nameTurn = (id: string | null): void => {
      if (id === null || turnId !== null) return;
      turnId = id;
      rollout.setTurnId(id);
    };
    const sendInterrupt = (): void => {
      if (turnId === null) return;
      const interruptParams: TurnInterruptParams = { threadId, turnId };
      client.sendRequest("turn/interrupt", interruptParams).catch(() => {
        // It may end by itself.
      });
    };

    const recoverFromRollout = (
      window: RecoveryWindow,
      logLabel: string,
      onTimeout: () => void
    ): void => {
      pollRolloutForReply({
        window,
        rollout,
        isSettled: () => settled,
        onRecovered: (text) => {
          logger.info(`${logLabel} (len=${text.length})`);
          writeSuppressCodexToast(workspacePath);
          settle(() => resolve(text));
        },
        onTimeout,
      });
    };

    /** Codex often finishes after all when it seemed stuck, and Claude no longer waits. So the answer still
     * goes to the inbox, for half an hour. */
    const startLateDeliveryWatch = (rejectReason: string): void => {
      if (settled) return;
      logger.info(
        `[monitor] initial recovery exhausted, opening ${LATE_DELIVERY_WINDOW.deadlineMs / 60_000}-min late-delivery watch`
      );
      recoverFromRollout(LATE_DELIVERY_WINDOW, "[monitor] late delivery recovered", () =>
        settle(() => reject(new Error(rejectReason)))
      );
    };

    // Nobody waits for these, and Codex can be silent for hours in them. Any limit would end them too soon.
    const isUntimed =
      waitMode === "fire-and-forget" || turnParams.effort === PERSISTENT_EFFORT;
    const isAdaptive = waitMode === "adaptive";

    const monitor = new TurnMonitor({
      rollout,
      logger,
      isUntimed,
      stallFloorMs: isAdaptive ? ADAPTIVE_STALL_FLOOR_MS : undefined,
      hardCapMs: isAdaptive ? LONGEST_ADAPTIVE_WAIT_MS : undefined,
      onProgress: (stage, turn) => hb.write(stage, turn),
      onStall: (reason) => {
        sendInterrupt();
        recoverFromRollout(
          INTERRUPT_RECOVERY_WINDOW,
          "[monitor] stall recovered via rollout fallback",
          () => startLateDeliveryWatch(reason)
        );
      },
      onHardCap: () => {
        sendInterrupt();
        recoverFromRollout(
          INTERRUPT_RECOVERY_WINDOW,
          "[monitor] hard cap recovered via rollout fallback",
          () => startLateDeliveryWatch("Codex exceeded max turn duration")
        );
      },
    });
    monitor.start();

    /** FRICTION: Codex tells of every session it has, also of the sub-agents it sent off. What they say and that
     * they're done isn't this turn's answer, only a sign that Codex is at work. */
    const onOwn = (method: string, handle: (params: unknown) => void): { dispose: () => void } =>
      client.onNotification(method, (params) => {
        const from = (params as { threadId?: string }).threadId;
        if (from === undefined || from === threadId) handle(params);
        else monitor.onSign();
      });

    /** The first turn that starts from here on is this one. An earlier one can still end late. */
    let startedId: string | null = null;
    let processingSignaled = false;
    const listeners = [
      onOwn("turn/started", (params) => {
        startedId ??= (params as TurnStartResult).turn?.id ?? null;
        nameTurn(startedId);
        monitor.onTurnStarted();
      }),
      onOwn("item/started", (params) => monitor.onItemStarted(params)),
      onOwn("item/completed", (params) => monitor.onItemCompleted(params)),
      onOwn("item/agentMessage/delta", (params) => {
        monitor.onSign();
        if (!processingSignaled) {
          // Whether it's the answer or a word in between, a piece of text doesn't say. The file does.
          writeProcessingFlag(workspacePath);
          processingSignaled = true;
        }
        accumulateDelta(itemText, params);
      }),
      onOwn("turn/completed", (params) => {
        const completed = params as TurnCompleted;
        if (startedId !== null && completed.turn.id !== startedId) return;
        monitor.onSign("complete");
        const outcome = assembleTurnReply(completed, itemText);
        if (outcome.kind === "reply") {
          writeSuppressCodexToast(workspacePath);
          settle(() => resolve(outcome.text));
          return;
        }
        recoverFromRollout(
          COMPLETED_TURN_RECOVERY_WINDOW,
          `[recover] ${outcome.logLabel} but rollout has fresh reply`,
          () => settle(() => reject(outcome.failure))
        );
      }),
    ];

    const disposeWatchers = attachTurnWatchers({
      envelopeId: env.id,
      workspacePath,
      logger,
      client,
      isUntimed,
      heartbeat: hb,
      rollout,
      settle,
      sendInterrupt,
      resolve,
      reject,
    });

    // The answer comes with `turn/completed`. An error here means that the turn never started.
    client
      .sendRequest("turn/start", turnParams)
      .then((started) => nameTurn((started as TurnStartResult).turn?.id ?? null))
      .catch((err: Error) => settle(() => reject(err)));
  });
}
