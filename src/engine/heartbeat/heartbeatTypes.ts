import type { BridgeStage, BridgeTarget, BridgeWaitMode } from "../bridgeTypes";

/**
 * The heartbeat every backend writes while a turn runs. The stage
 * coordinator animates the status bar from it, and the MCP server's
 * adaptive wait holds on while `lastProgressAt` is fresh. Codex walks
 * all five stages. OpenCode and Local have no stages of their own and
 * report `working` once the reply starts.
 */
export interface Heartbeat {
  /** The outbound envelope this heartbeat belongs to, which also names
   * its file. */
  dispatchId: string;
  /** The backend running the turn. */
  target: BridgeTarget;
  /** The workspace the turn belongs to. Every workspace's heartbeats
   * share one folder, and readers filter on this. */
  workspaceHash: string;
  stage: BridgeStage;
  /** The tool Codex is running, null between tools and for the other
   * backends. */
  activeTool: string | null;
  /** ms-epoch of the writer's last stamp: a progress signal, or a
   * keep-alive while the turn is alive but quiet. The adaptive wait
   * gives up when this goes stale. */
  lastProgressAt: number;
  /** ms-epoch of the last signal from the model itself, which a
   * keep-alive leaves alone. Absent from the OpenCode and Local
   * writers, where readers fall back to `lastProgressAt`. */
  lastActivityAt?: number;
  /** ms-epoch of the turn's start. */
  turnStartedAt?: number;
  /** When each stage was first entered. A missing key is a stage not
   * reached yet. */
  stageEnteredAt?: Partial<Record<BridgeStage, number>>;
  /** The wait mode this dispatch runs under, which a per-call argument
   * can set apart from the sticky flag. Absent means read the flag. */
  waitMode?: BridgeWaitMode;
}
