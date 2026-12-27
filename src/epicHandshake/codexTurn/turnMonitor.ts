import { BRIDGE_STAGE_ORDER, type BridgeStage } from "../../engine/bridgeTypes";
import type { TurnProgress } from "../../shared/codexSessions/turnProgress";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { announcedPauseMs, isPause, stallWindowOf } from "./stallWindow";
import type { TurnRollout } from "./turnRollout";

interface TurnMonitorOptions {
  rollout: TurnRollout;
  logger: EpicHandshakeLogger;
  /** Comes with every sign of life, so whoever waits for the turn knows that it goes on. */
  onProgress: (stage: BridgeStage, turn: TurnProgress | null) => void;
  /** Codex was silent for too long, or never took the prompt. */
  onStall: (reason: string) => void;
  /** The whole turn took too long. */
  onHardCap: () => void;
  hardCapMs?: number;
  /** The shortest silence that counts as stuck. */
  stallFloorMs?: number;
  /** Nothing ends the turn. Its stages are still reported. */
  isUntimed: boolean;
}

/** Codex takes a prompt within a second or two. */
const TAKES_PROMPT_MS = 20_000;
const HARD_CAP_MS = 300_000;
/** A file that didn't change costs next to nothing. */
const FILE_LOOK_MS = 5_000;

/**
 * Follows one Codex turn and says when it's stuck. It knows of the turn in two ways: what the app-server
 * reports, and the session's file, which has the tools, the tokens and the plan. It ends nothing itself.
 */
export class TurnMonitor {
  private stage: BridgeStage = "dispatched";
  /** What the file said last. */
  private turn: TurnProgress | null = null;
  private fileVersion = 0;
  private startedAt = 0;
  private lastSignAt = 0;
  /** When the pause ends that Codex took. */
  private pausedUntil = 0;
  private isStopped = false;
  private fileLook: ReturnType<typeof setInterval> | undefined;
  private stall: ReturnType<typeof setTimeout> | undefined;
  private readonly limits: ReturnType<typeof setTimeout>[] = [];

  constructor(private readonly options: TurnMonitorOptions) {}

  start(): void {
    this.startedAt = this.lastSignAt = Date.now();
    this.fileLook = setInterval(() => this.lookAtFile(), FILE_LOOK_MS);
    if (this.options.isUntimed) return;
    const { hardCapMs = HARD_CAP_MS, logger, onHardCap, onStall } = this.options;
    this.limits.push(
      setTimeout(() => {
        logger.warn(`[monitor] hard cap ${hardCapMs}ms exceeded - forcing interrupt`);
        onHardCap();
      }, hardCapMs),
      setTimeout(() => {
        if (this.stage !== "dispatched") return;
        logger.warn(`[monitor] activation window ${TAKES_PROMPT_MS}ms passed with no task_started`);
        onStall("Codex never activated");
      }, TAKES_PROMPT_MS)
    );
  }

  stop(): void {
    this.isStopped = true;
    clearInterval(this.fileLook);
    clearTimeout(this.stall);
    for (const limit of this.limits) clearTimeout(limit);
  }

  /** The app-server says that the turn began. */
  onTurnStarted(): void {
    this.onSign("received");
  }

  onItemStarted(params: unknown): void {
    const pauseMs = announcedPauseMs(params);
    if (pauseMs !== null) this.pausedUntil = Date.now() + pauseMs;
    this.onSign();
  }

  onItemCompleted(params: unknown): void {
    // Only its own end ends a pause. Another item can end while it lasts.
    if (isPause(params)) this.pausedUntil = 0;
    this.onSign();
  }

  /** Any sign of life. A turn can begin without a word of it, so a stage only goes further with one. */
  onSign(stage: BridgeStage = this.stage): void {
    if (this.isStopped) return;
    this.lastSignAt = Date.now();
    this.reach(stage);
    this.watchForStall();
    this.options.onProgress(this.stage, this.turn);
  }

  /** Before the turn's own beginning there's nothing to see, so an earlier turn never shows as this one. */
  private lookAtFile(): void {
    const read = this.options.rollout.read();
    if (read === null || read.version === this.fileVersion) return;
    this.fileVersion = read.version;
    this.turn = read.progress;
    this.onSign(read.progress.stage);
  }

  /** Goes through the stages one by one and never back. A quick turn is over before the file was looked at,
   * and the status bar only shows what was reported. */
  private reach(target: BridgeStage): void {
    const { logger, onProgress } = this.options;
    const from = BRIDGE_STAGE_ORDER.indexOf(this.stage);
    for (const stage of BRIDGE_STAGE_ORDER.slice(from + 1, BRIDGE_STAGE_ORDER.indexOf(target) + 1)) {
      this.stage = stage;
      const tool = this.turn?.activeTool ? ` tool=${this.turn.activeTool}` : "";
      logger.info(`[monitor] stage=${stage} elapsed=${Date.now() - this.startedAt}ms${tool}`);
      onProgress(stage, this.turn);
    }
  }

  /** Counts from now. A turn that Codex hasn't taken yet has a limit of its own. */
  private watchForStall(): void {
    clearTimeout(this.stall);
    const { isUntimed, stallFloorMs = 0, logger, onStall } = this.options;
    if (isUntimed || this.stage === "dispatched") return;
    const pauseMs = Math.max(0, this.pausedUntil - Date.now());
    this.stall = setTimeout(
      () => {
        const during = this.turn?.activeTool ? ` during ${this.turn.activeTool}` : "";
        const reason = `Codex stalled${during} (${Math.round((Date.now() - this.lastSignAt) / 1000)}s since last signal)`;
        logger.warn(`[monitor] ${reason}`);
        onStall(reason);
      },
      Math.max(stallWindowOf(this.turn), stallFloorMs) + pauseMs
    );
  }
}
