import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BridgeWaitMode } from "../../engine/bridgeTypes";
import { openCodeRoutesStateDir } from "../../engine/wat321Paths";

/**
 * The OpenCode Routes dispatch heartbeat, `heartbeat.json` in this
 * window's Routes state folder. Its writers keep it fresh for the whole
 * of an OpenCode or local call and remove it at the end. The Routes
 * widget shows it as the live "calling" badge, the bridge widget walks
 * its stages from it, and the session-token widgets animate on it.
 * Every reader takes it through the same freshness rule.
 */

export const OPENCODE_HEARTBEAT_PATH = join(openCodeRoutesStateDir(), "heartbeat.json");

/** One missed keepalive plus filesystem latency. A heartbeat older
 * than this belongs to a dispatch that died without removing it. */
const OPENCODE_HEARTBEAT_STALE_MS = 15_000;

export interface OpenCodeDispatchHeartbeat {
  phase: "calling";
  requestId?: string;
  startedAt: string;
  alias: string;
  instanceId?: string | null;
  /** The session the call runs in, once it is known. */
  sessionId?: string | null;
  dataRetention?: "local" | "retained" | null;
  model: string;
  timeoutMs: number;
  tokens?: number;
  tokensPerSec?: number;
  /** How the caller waits. A runtime that predates the field wrote it
   * only for calls run inline, which the caller waits on. */
  waitMode?: BridgeWaitMode;
}

/** The call in flight as the waiting indicators need it. */
interface OpenCodeDispatchCall {
  startedAtMs: number;
  waitMode: BridgeWaitMode;
}

/** True while the heartbeat was refreshed inside the stale window. One
 * file stat, so a widget asking on every frame parses the file only
 * while a call is live. */
function isOpenCodeDispatchActive(): boolean {
  try {
    return Date.now() - statSync(OPENCODE_HEARTBEAT_PATH).mtimeMs < OPENCODE_HEARTBEAT_STALE_MS;
  } catch {
    return false;
  }
}

/** The live heartbeat, or null when the file is absent, empty, torn,
 * or left behind by a dispatch that died. */
export function readOpenCodeDispatchHeartbeat(): OpenCodeDispatchHeartbeat | null {
  if (!isOpenCodeDispatchActive()) return null;
  try {
    const raw = readFileSync(OPENCODE_HEARTBEAT_PATH, "utf8").trim();
    if (raw.length === 0) return null;
    const parsed = JSON.parse(raw) as OpenCodeDispatchHeartbeat | null;
    return typeof parsed?.startedAt === "string" ? parsed : null;
  } catch {
    return null;
  }
}

/** The dispatch in flight, when it began and how its caller waits, or
 * null with none. A heartbeat naming no wait mode reads as a caller
 * that waits. */
export function readOpenCodeDispatchCall(): OpenCodeDispatchCall | null {
  const hb = readOpenCodeDispatchHeartbeat();
  if (hb === null) return null;
  const startedAtMs = new Date(hb.startedAt).getTime();
  if (!Number.isFinite(startedAtMs)) return null;
  const waitMode =
    hb.waitMode === "adaptive" || hb.waitMode === "fire-and-forget" ? hb.waitMode : "standard";
  return { startedAtMs, waitMode };
}

/** True while a caller is blocked on an OpenCode or local reply. A
 * detached call keeps the Routes widget busy and blocks no one. */
export function isOpenCodeCallerWaiting(): boolean {
  const call = readOpenCodeDispatchCall();
  return call !== null && call.waitMode !== "fire-and-forget";
}
