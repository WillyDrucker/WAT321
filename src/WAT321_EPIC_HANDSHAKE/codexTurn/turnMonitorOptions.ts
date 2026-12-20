import type { StageInfo } from "../../shared/codexRollout/turnStageTypes";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import type { BridgeStage } from "../../engine/bridgeTypes";
import type { TurnRollout } from "./turnRollout";

/**
 * What a caller hands the turn monitor: the turn's rollout, the
 * callbacks it reports through, and the budgets a wait mode may change.
 * Every other window is fixed inside the monitor.
 */

export interface TurnMonitorOptions {
  /** The turn's own view of the rollout, polled for the stage. It shows
   * nothing until Codex has written the turn's `task_started`. */
  rollout: TurnRollout;
  /** Every progress signal: a stage change, an RPC notification, or a
   * rollout write. The caller refreshes the heartbeat here, which is
   * what keeps an adaptive wait on the MCP side from giving up during
   * a long working stage. */
  onProgress: (stage: BridgeStage, info: StageInfo) => void;
  /** The stall window passed with no progress, or Codex never
   * acknowledged the turn. */
  onStall: (reason: string) => void;
  /** The wall-clock ceiling passed, whatever the progress. */
  onHardCap: () => void;
  logger: EpicHandshakeLogger;
  /** Wall-clock ceiling for the turn. */
  hardCapMs?: number;
  /** Lower bound for every stall window, for a wait mode that rides out
   * longer silences. */
  stallFloorMs?: number;
  /** Run with no stall, hard-cap, or activation timer. The rollout poll
   * still runs, since it drives the stage display. */
  untimed?: boolean;
}

/** An RPC progress signal. A sleep finishing is its own kind because it
 * ends the sleep allowance. */
export type RpcProgressKind =
  | "turn-started"
  | "item-started"
  | "delta"
  | "item-completed"
  | "sleep-completed";
