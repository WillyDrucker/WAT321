import type { BridgeStage, BridgeWaitMode } from "../../engine/bridgeTypes";
import { deleteHeartbeat, writeHeartbeat } from "../../engine/heartbeat/heartbeatWriter";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * Writes the heartbeat for one Codex turn. The stage-entry stamps, the
 * turn clock, and the last real signal are kept here, and the file
 * itself goes through the engine writer every backend shares, keyed by
 * the envelope id.
 */

interface HeartbeatStageInfo {
  activeTool?: { name: string } | null;
  toolCallCount: number;
}

interface HeartbeatWriterOptions {
  envelopeId: string;
  wsHash: string;
  waitMode: BridgeWaitMode;
  logger: EpicHandshakeLogger;
}

export interface HeartbeatWriter {
  /** Write a heartbeat for a signal from Codex. The first write at a
   * stage stamps its entry time. */
  write(stage: BridgeStage, info?: HeartbeatStageInfo): void;
  /** Re-stamp the heartbeat for a turn that is alive but quiet, so a
   * waiting reader keeps waiting. The stage, the tool, and the time of
   * the last real signal stay as that signal left them. */
  keepAlive(): void;
  /** Delete the heartbeat file after `delayMs`. The status bar needs
   * it at `complete` long enough to walk the stages it has left. */
  scheduleCleanup(delayMs: number): void;
}

/** The writer that owns each envelope's heartbeat file. A compact or a
 * rotation retry reuses the envelope id, and the first attempt's
 * cleanup timer would otherwise delete the retry's live heartbeat. */
const owners = new Map<string, symbol>();

export function createHeartbeatWriter(
  opts: HeartbeatWriterOptions
): HeartbeatWriter {
  const owner = Symbol(opts.envelopeId);
  owners.set(opts.envelopeId, owner);
  const stageEnteredAt: Partial<Record<BridgeStage, number>> = {};
  const turnStartedAt = Date.now();
  let stage: BridgeStage = "dispatched";
  let activeTool: string | null = null;
  let lastActivityAt = turnStartedAt;

  const flush = (): void => {
    writeHeartbeat({
      dispatchId: opts.envelopeId,
      target: "codex",
      workspaceHash: opts.wsHash,
      stage,
      activeTool,
      lastProgressAt: Date.now(),
      lastActivityAt,
      turnStartedAt,
      stageEnteredAt,
      // The turn's own wait mode, which a per-call argument can set
      // apart from the sticky flag the status bar would read.
      waitMode: opts.waitMode,
    });
  };

  return {
    write(nextStage, info) {
      stage = nextStage;
      activeTool = info?.activeTool?.name ?? null;
      lastActivityAt = Date.now();
      if (stageEnteredAt[nextStage] === undefined) {
        stageEnteredAt[nextStage] = lastActivityAt;
        // Logged once per stage with the time since dispatch, so a
        // status bar that sat on one stage can be explained afterwards.
        opts.logger.info(
          `[stage] envelope=${opts.envelopeId} -> ${nextStage} at +${lastActivityAt - turnStartedAt}ms (tools=${info?.toolCallCount ?? 0})`
        );
      }
      flush();
    },
    keepAlive: flush,
    scheduleCleanup(delayMs) {
      const t = setTimeout(() => {
        // A newer attempt on the same envelope owns the file by now.
        if (owners.get(opts.envelopeId) !== owner) return;
        owners.delete(opts.envelopeId);
        deleteHeartbeat(opts.envelopeId);
      }, delayMs);
      t.unref?.();
    },
  };
}
