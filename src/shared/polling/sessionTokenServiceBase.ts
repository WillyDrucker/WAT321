import type { SessionSource } from "../../engine/contracts";
import type { StateListener } from "../../engine/serviceTypes";
import { normalizePath } from "../../engine/fs/pathIdentity";
import { PathWatcher } from "./pathWatcher";

/**
 * The lifecycle both session token services share: state, listeners,
 * the poll timer, and a watcher on the active transcript. The watcher
 * reports a write at once, and the poll is the safety net for session
 * discovery and a missed event. Discovery, parsing, and the state's
 * shape belong to the provider's subclass.
 */

const TRANSCRIPT_WATCH_DEBOUNCE_MS = 50;

/** The part of a followed session the base reads, with a token count or
 * without one yet. Codex reports no source and no pid. */
interface SessionFacts {
  sessionId: string;
  lastActiveAt: number;
  source?: SessionSource;
  pid?: number;
}

export abstract class SessionTokenServiceBase<
  TState extends { status: string; session?: SessionFacts },
> {
  protected state: TState;
  private listeners = new Set<StateListener<TState>>();
  private timer: ReturnType<typeof setInterval> | null = null;
  protected disposed = false;
  protected readonly workspacePath: string;
  protected cachedTranscriptPath = "";
  /** The followed file's size at its last read, the growth watermark. */
  protected cachedTranscriptSize = 0;
  /** Set when the next poll reads the followed file in full even if it
   * did not grow. Apart from the watermark, so an unchanged file is
   * never taken for growth and stamped as fresh activity. */
  protected readInFull = false;

  private readonly transcriptWatcher = new PathWatcher(
    () => this.triggerPoll(),
    { debounceMs: TRANSCRIPT_WATCH_DEBOUNCE_MS, resetOnRename: true }
  );

  constructor(
    workspacePath: string,
    initialState: TState,
    private readonly pollIntervalMs: number
  ) {
    this.workspacePath = normalizePath(workspacePath);
    this.state = initialState;
  }

  start(): void {
    this.triggerPoll();
    this.timer = setInterval(() => this.triggerPoll(), this.pollIntervalMs);
  }

  subscribe(listener: StateListener<TState>): void {
    this.listeners.add(listener);
    listener(this.state);
  }

  unsubscribe(listener: StateListener<TState>): void {
    this.listeners.delete(listener);
  }

  /** Re-emits the state and makes the next poll read the transcript in
   * full, so a display-mode change shows fresh data. A subclass with
   * caches of its own clears them, then calls this. */
  rebroadcast(): void {
    this.readInFull = true;
    this.renotify();
  }

  /** Hands the unchanged state to every listener again. A subclass
   * calls it when a listener has something to collect from the service
   * and no state change is there to carry it. */
  protected renotify(): void {
    for (const fn of this.listeners) fn(this.state);
  }

  getState(): TState {
    return this.state;
  }

  /** Drops the session and returns to idle. A subclass clears its own
   * caches first, then calls this. */
  reset(): void {
    this.cachedTranscriptPath = "";
    this.cachedTranscriptSize = 0;
    this.readInFull = false;
    this.transcriptWatcher.close();
    this.setState(this.getIdleState());
  }

  protected abstract getIdleState(): TState;

  /** The transcript or rollout being followed, or null with no session
   * resolved. */
  getActiveTranscriptPath(): string | null {
    return this.cachedTranscriptPath || null;
  }

  /** Where the followed session came from, for the health command. */
  getActiveSessionDiagnostics(): {
    source: SessionSource | null;
    pid: number | null;
  } {
    const session = this.state.session;
    return { source: session?.source ?? null, pid: session?.pid ?? null };
  }

  /** Polls now and moves the watcher to the transcript the poll chose.
   * A subclass calls it when its sessions folder or config changes. */
  protected triggerPoll(): void {
    if (this.disposed) return;
    this.poll();
    this.transcriptWatcher.sync(this.cachedTranscriptPath);
  }

  /** When the followed session was last active, or null. The usage
   * service reads it as the activity signal for its kickstart. */
  getLastActivityMs(): number | null {
    return this.state.session?.lastActiveAt ?? null;
  }

  dispose(): void {
    this.disposed = true;
    this.transcriptWatcher.close();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.listeners.clear();
  }

  protected setState(s: TState): void {
    if (this.disposed) return;
    this.state = s;
    for (const fn of this.listeners) fn(s);
  }

  /** Emits a state only when it differs from the current one, compared
   * as JSON so no provider lists its fields. */
  protected setStateIfChanged(next: TState): void {
    if (JSON.stringify(this.state) !== JSON.stringify(next)) this.setState(next);
  }

  /** True while the state holds this session's own token count.
   * Constraint: a followed session that has no count yet must never
   * show the count of the one followed before it. */
  protected hasCountOf(sessionId: string): boolean {
    return this.state.status === "ok" && this.state.session?.sessionId === sessionId;
  }

  /** The followed session's file gave no token count: it has none yet,
   * and shows as waiting, or this read failed, and its count stays. */
  protected setWaiting(waiting: TState & { session: SessionFacts }): void {
    if (!this.hasCountOf(waiting.session.sessionId)) this.setStateIfChanged(waiting);
  }

  protected abstract poll(): void;
}
