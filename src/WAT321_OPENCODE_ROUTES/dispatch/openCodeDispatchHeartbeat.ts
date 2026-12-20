import { mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import {
  OPENCODE_HEARTBEAT_PATH,
  type OpenCodeDispatchHeartbeat,
} from "../../shared/bridge/openCodeDispatchHeartbeat";
import { LAST_USED_PATH, OPENCODE_ROUTES_DIR } from "../openCodeRoutesPaths";

/**
 * Writers of the Routes widget heartbeat and the last-used sidecar for
 * the fire-and-forget dispatcher. The MCP runtime writes both in the
 * same shapes from `WAT321_MCP_SERVER/bin/opencode/heartbeat.mjs`, and
 * `shared/bridge/openCodeDispatchHeartbeat.ts` holds the heartbeat's
 * shape and its readers.
 */

type WidgetHeartbeatMeta = Pick<
  OpenCodeDispatchHeartbeat,
  | "startedAt"
  | "requestId"
  | "alias"
  | "instanceId"
  | "sessionId"
  | "dataRetention"
  | "model"
  | "timeoutMs"
  | "waitMode"
>;

/** This dispatcher streams nothing, so the token fields stay at zero
 * and the widget counts elapsed seconds. */
export function writeOpenCodeWidgetHeartbeat(meta: WidgetHeartbeatMeta): void {
  try {
    mkdirSync(OPENCODE_ROUTES_DIR, { recursive: true });
    const beat: OpenCodeDispatchHeartbeat = { phase: "calling", ...meta, tokens: 0, tokensPerSec: 0 };
    writeFileAtomic(OPENCODE_HEARTBEAT_PATH, `${JSON.stringify(beat)}\n`);
  } catch {
    // best-effort: the widget reads a missing file as idle
  }
}

/** Remove the widget heartbeat while it is still this request's.
 * Constraint: one file serves every call on the workspace, so a call
 * that started later owns it by now and keeps it. */
export function clearOpenCodeWidgetHeartbeat(requestId: string): void {
  try {
    const beat = JSON.parse(readFileSync(OPENCODE_HEARTBEAT_PATH, "utf8")) as {
      requestId?: unknown;
    } | null;
    if (beat?.requestId === requestId) unlinkSync(OPENCODE_HEARTBEAT_PATH);
  } catch {
    // gone already
  }
}

interface OpenCodeLastUsedMeta {
  instanceId: string | null;
  alias: string;
  dataRetention: "local" | "retained" | null;
  model: string;
}

/** Record the route a dispatch succeeded on, which the idle widget and
 * the default route follow. A dispatch with no resolved route writes
 * nothing, so the prior entry stands. */
export function writeOpenCodeLastUsed(meta: OpenCodeLastUsedMeta): void {
  if (!meta.instanceId) return;
  try {
    mkdirSync(OPENCODE_ROUTES_DIR, { recursive: true });
    const payload = {
      instanceId: meta.instanceId,
      alias: meta.alias,
      dataRetention: meta.dataRetention,
      model: meta.model,
      at: new Date().toISOString(),
    };
    writeFileAtomic(LAST_USED_PATH, `${JSON.stringify(payload)}\n`);
  } catch {
    // best-effort
  }
}

/** Forget the last-used route, so the picked route leads again. */
export function forgetOpenCodeLastUsed(): void {
  try {
    unlinkSync(LAST_USED_PATH);
  } catch {
    // none recorded
  }
}
