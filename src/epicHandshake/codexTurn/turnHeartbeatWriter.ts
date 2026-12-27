import type { BridgeStage, BridgeWaitMode } from "../../engine/bridgeTypes";
import { deleteHeartbeat, writeHeartbeat } from "../../engine/turnHeartbeat";
import type { TurnProgress } from "../../shared/codexSessions/turnProgress";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * Keeps the heartbeat of one Codex turn, by which the status bar shows it and Claude's side knows that it
 * lives.
 */

interface HeartbeatWriterOptions {
  envelopeId: string;
  wsHash: string;
  waitMode: BridgeWaitMode;
  logger: EpicHandshakeLogger;
}

export interface HeartbeatWriter {
  /** For a sign from Codex. */
  write(stage: BridgeStage, turn?: TurnProgress | null): void;
  /** For a turn that's silent and alive. When Codex was last heard stays as it was. */
  keepAlive(): void;
  /** The status bar still has stages to show when the turn is over. */
  scheduleCleanup(delayMs: number): void;
}

/** Who writes for each prompt. A second try has the same one, and the first try's cleanup would delete its
 * file. */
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
      // A call can wait in another way than the one that's picked.
      waitMode: opts.waitMode,
    });
  };

  return {
    write(nextStage, turn) {
      stage = nextStage;
      activeTool = turn?.activeTool ?? null;
      lastActivityAt = Date.now();
      if (stageEnteredAt[nextStage] === undefined) {
        stageEnteredAt[nextStage] = lastActivityAt;
        // Says later which stage took how long.
        opts.logger.info(
          `[stage] envelope=${opts.envelopeId} -> ${nextStage} at +${lastActivityAt - turnStartedAt}ms (tools=${turn?.toolCalls ?? 0})`
        );
      }
      flush();
    },
    keepAlive: flush,
    scheduleCleanup(delayMs) {
      const t = setTimeout(() => {
        // The next try has it now.
        if (owners.get(opts.envelopeId) !== owner) return;
        owners.delete(opts.envelopeId);
        deleteHeartbeat(opts.envelopeId);
      }, delayMs);
      t.unref?.();
    },
  };
}
