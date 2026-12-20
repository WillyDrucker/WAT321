import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../atomicWrite.mjs";
import { OPENCODE_LAST_USED_PATH } from "../routesConfig.mjs";
import {
  deleteTurnHeartbeat,
  retireTurnHeartbeat,
  writeReturningFlag,
  writeTurnHeartbeat,
} from "../turnHeartbeat.mjs";
import { openCodeRoutesStateDir, workspaceId } from "../wat321Paths.mjs";
import { makeTpsComputer } from "./tpsComputer.mjs";

/**
 * Heartbeats for an inline opencode or local dispatch, kept beating
 * while it runs. The Routes heartbeat (`heartbeat.json` in the Routes
 * state dir) is what the Routes widget shows as a live call with its
 * token count. The turn heartbeat is what the status bar's stage walk
 * reads, so an inline dispatch plays the walk a Codex turn plays.
 */

const OPENCODE_HEARTBEAT_PATH = join(openCodeRoutesStateDir(), "heartbeat.json");
/** The widget counts elapsed time itself, so a steady restamp is all
 * it needs to see the call as live. */
const HEARTBEAT_KEEPALIVE_MS = 5_000;

function writeOpenCodeHeartbeat(payload) {
  try {
    writeFileAtomic(OPENCODE_HEARTBEAT_PATH, `${JSON.stringify(payload)}\n`);
  } catch {
    // best-effort, the widget falls back to idle on a missing file
  }
}

/** Remove the Routes heartbeat while it is still this request's.
 * Constraint: one file serves every call on the workspace, so a call
 * that started later owns it by now and keeps it. */
function clearOpenCodeHeartbeat(requestId) {
  try {
    const beat = JSON.parse(readFileSync(OPENCODE_HEARTBEAT_PATH, "utf8"));
    if (beat?.requestId === requestId) unlinkSync(OPENCODE_HEARTBEAT_PATH);
  } catch {
    // gone already
  }
}

/** Record the route a dispatch succeeded on, which the widget keeps
 * showing after the heartbeat clears. A dispatch with no resolved route
 * writes nothing, so the widget keeps the last real one. */
function writeOpenCodeLastUsed(meta) {
  if (typeof meta.instanceId !== "string" || meta.instanceId.length === 0) return;
  try {
    writeFileAtomic(
      OPENCODE_LAST_USED_PATH,
      `${JSON.stringify({
        instanceId: meta.instanceId,
        alias: meta.alias,
        dataRetention: meta.dataRetention,
        model: meta.model || "",
        at: new Date().toISOString(),
      })}\n`
    );
  } catch {
    // best-effort
  }
}

/** Run `runDispatch` under both heartbeats and clear them when it
 * settles. `meta` names the route, the session, the target, and the
 * wait mode. The dispatch gets a callback to report the characters
 * streamed so far. */
export async function withOpenCodeHeartbeat(meta, runDispatch) {
  const startedAt = new Date().toISOString();
  const startedAtMs = Date.now();
  const requestId = randomUUID();
  const wsHash = workspaceId();
  let tokens = 0;
  let tokensPerSec = 0;
  const computeTps = makeTpsComputer();
  let currentStage = "dispatched";

  const writeTurnBeat = () => {
    writeTurnHeartbeat({
      dispatchId: requestId,
      target: meta.target,
      workspaceHash: wsHash,
      stage: currentStage,
      activeTool: null,
      lastProgressAt: Date.now(),
      turnStartedAt: startedAtMs,
      waitMode: meta.waitMode,
    });
  };
  const writeBeat = () => {
    writeOpenCodeHeartbeat({
      phase: "calling",
      requestId,
      startedAt,
      alias: meta.alias,
      instanceId: meta.instanceId,
      sessionId: meta.sessionId ?? null,
      dataRetention: meta.dataRetention,
      model: meta.model || "",
      timeoutMs: meta.timeoutMs,
      tokens,
      tokensPerSec,
      waitMode: meta.waitMode,
    });
    writeTurnBeat();
  };
  // About four characters to a token, so the count reads in the same
  // magnitude as the real token counts Claude and Codex report.
  const updateProgress = (charCount) => {
    if (typeof charCount !== "number" || charCount < 0) return;
    tokens = Math.round(charCount / 4);
    tokensPerSec = Math.round(computeTps(Date.now(), tokens));
    // The first streamed text means the reply is on its way.
    if (currentStage === "dispatched") currentStage = "working";
    writeBeat();
  };
  writeBeat();
  const interval = setInterval(writeBeat, HEARTBEAT_KEEPALIVE_MS);
  try {
    const result = await runDispatch(updateProgress);
    if (result && result.ok !== false) {
      writeOpenCodeLastUsed(meta);
      // The walk plays its return only from a heartbeat it has read at
      // `complete`. The Routes heartbeat is left alone here: a call
      // that started later may own it by now.
      currentStage = "complete";
      writeTurnBeat();
      writeReturningFlag(wsHash);
    }
    return result;
  } finally {
    clearInterval(interval);
    clearOpenCodeHeartbeat(requestId);
    // A completed turn's heartbeat stays long enough to be read.
    if (currentStage === "complete") retireTurnHeartbeat(requestId);
    else deleteTurnHeartbeat(requestId);
  }
}
