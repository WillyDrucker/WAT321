import { existsSync, type Stats, statSync } from "node:fs";
import type { ProviderKey, SessionSource } from "../../engine/contracts";
import { normalizePath } from "../../engine/fs/pathIdentity";
import { logNotifEvent } from "../../engine/notifications/notifEventLog";
import type { FinishedTurn } from "../../engine/notifications/responseCompleteDetector";
import type { StateListener } from "../../engine/serviceTypes";
import { TokenRate } from "../../engine/tokenRate";
import type { FollowedSession, SessionTokenState } from "../sessionTokenState";
import { CompactFlash } from "./compactFlash";
import { LOOK_EVERY_MS } from "./lookTimings";
import type { OtherSessionTurns } from "./otherSessionTurns";
import { PathWatcher } from "./pathWatcher";
import { sessionIdFromPath } from "./sessionIdFromPath";
import type { LastEntryKind, TurnReading } from "./turnState";

/** The session to follow, and what's known of it without its file. */
export interface PickedSession extends Pick<FollowedSession, "label" | "openSessions" | "source" | "pid" | "selfAnnounced"> {
  path: string;
  sessionId: string;
  /** Stands in for the time of a file that isn't there yet, as right after a first prompt. */
  promptedAt?: number;
}

/** What the end of its file says of it. */
export interface SessionReading
  extends Omit<
    FollowedSession,
    keyof PickedSession | "lastActiveAt" | "turnState" | "completedTurnAt" | "tokensPerSecond" | "compactFlashUntil"
  > {
  /** How long a new compaction shows. */
  compactFlashMs: number;
}

/**
 * What Claude's and Codex's service have in common: they follow the file of one session. It's watched, and a
 * look every few seconds finds other sessions and what the watcher missed. A provider says which session it
 * is and reads its file.
 */
export abstract class SessionTokenServiceBase {
  protected readonly workspacePath: string;
  /** Finds the turns that end in the project's other sessions. */
  protected abstract readonly otherSessions: Pick<OtherSessionTurns<unknown>, "hasNews" | "take" | "reset">;
  /** What's watched besides the session's file. */
  protected abstract readonly watchers: readonly PathWatcher[];
  private state: SessionTokenState;
  private followedPath = "";
  /** The size of its file at the last look. Null before the first. */
  private readSize: number | null = null;
  /** When the file was last seen to grow. FRICTION: its own time isn't enough. Codex keeps the file open, and
   * Windows notes the time of an open file up to tens of seconds late. */
  private grewAt: number | null = null;
  private readsAgain = false;
  private isDisposed = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new Set<StateListener<SessionTokenState>>();
  private readonly rate = new TokenRate();
  private readonly compactFlash = new CompactFlash();
  /** A line is written in several steps, so it waits for a moment. */
  private readonly fileWatcher = new PathWatcher(() => this.poll(), { debounceMs: 50, closeOnRename: true });

  constructor(
    private readonly provider: ProviderKey,
    private readonly homeDir: string,
    workspacePath: string
  ) {
    this.workspacePath = normalizePath(workspacePath);
    this.state = { status: existsSync(homeDir) ? "no-session" : "not-installed" };
  }

  protected abstract pickSession(now: number): PickedSession | null;
  /** `knownSize` is how large the file was at the last look. */
  protected abstract readTail(path: string, file: Stats, knownSize: number): string | null;
  protected abstract readTurn(tail: string): TurnReading;
  /** Null while the session has no token count. */
  protected abstract readSession(picked: PickedSession, tail: string): SessionReading | null;
  /** Clears what the provider keeps of its sessions. */
  protected abstract forget(): void;

  /** For what can change without a word in the session's file, which is at `path`. */
  protected refreshed(session: FollowedSession, _path: string): FollowedSession {
    return session;
  }

  /** Has the next look read the file even if it didn't grow. */
  protected readAgain(): void {
    this.readsAgain = true;
  }

  start(): void {
    this.poll();
    this.timer = setInterval(() => this.poll(), LOOK_EVERY_MS);
  }

  /** Looks at the session now. */
  poll(): void {
    if (this.isDisposed) return;
    this.setState(this.look());
    // Whoever listens collects them, and a look that changed nothing would reach nobody.
    if (this.otherSessions.hasNews) this.rebroadcast();
    this.fileWatcher.sync(this.followedPath);
  }

  subscribe(listener: StateListener<SessionTokenState>): void {
    this.listeners.add(listener);
    listener(this.state);
  }

  unsubscribe(listener: StateListener<SessionTokenState>): void {
    this.listeners.delete(listener);
  }

  /** Tells everybody the state again, as when a setting changes how it shows. */
  rebroadcast(): void {
    for (const listener of this.listeners) listener(this.state);
  }

  getState(): SessionTokenState {
    return this.state;
  }

  getActiveTranscriptPath(): string | null {
    return this.followedPath || null;
  }

  getActiveSessionDiagnostics(): { source: SessionSource | null; pid: number | null } {
    const session = "session" in this.state ? this.state.session : null;
    return { source: session?.source ?? null, pid: session?.pid ?? null };
  }

  getLastActivityMs(): number | null {
    return "session" in this.state ? this.state.session.lastActiveAt : null;
  }

  takeOtherFinishedTurns(): FinishedTurn[] {
    return this.otherSessions.take();
  }

  reset(): void {
    this.forget();
    this.otherSessions.reset();
    this.compactFlash.reset();
    this.follow("");
    this.closeWatchers();
    this.setState({ status: "no-session" });
  }

  dispose(): void {
    this.isDisposed = true;
    this.closeWatchers();
    if (this.timer !== null) clearInterval(this.timer);
    this.listeners.clear();
  }

  private look(): SessionTokenState {
    if (!existsSync(this.homeDir)) {
      for (const watcher of this.watchers) watcher.close();
      return { status: "not-installed" };
    }
    const picked = this.pickSession(Date.now());
    if (picked === null) {
      // A folder that can't be read for a moment looks like an empty one, so a count stays with its file.
      return this.state.status === "ok" && existsSync(this.followedPath) ? this.state : { status: "no-session" };
    }
    if (picked.path !== this.followedPath) {
      this.logSwitch(picked);
      this.follow(picked.path);
    }

    const file = statOf(picked.path);
    if (file === null) return this.withoutCount(picked, picked.promptedAt ?? 0, "unknown");
    const knownSize = this.readSize ?? file.size;
    const hasGrown = file.size !== this.readSize;
    // The first look at an old file isn't a sign of life.
    if (hasGrown || this.grewAt === null) this.grewAt = this.grewAt === null ? file.mtimeMs : Date.now();
    this.readSize = file.size;
    const lastActiveAt = this.grewAt;
    const { sessionId, label, openSessions, source, pid, selfAnnounced } = picked;
    const known = { label, openSessions, source, pid, selfAnnounced, lastActiveAt };
    if (!hasGrown && !this.readsAgain && this.state.status === "ok" && this.state.session.sessionId === sessionId) {
      // Asked again with the same count, so it's gone a while after the last word.
      const tokensPerSecond = this.rate.add(sessionId, file.mtimeMs, this.state.session.contextUsed);
      return { status: "ok", session: this.refreshed({ ...this.state.session, ...known, tokensPerSecond }, picked.path) };
    }

    const tail = this.readTail(picked.path, file, knownSize);
    const turn = tail === null ? null : this.readTurn(tail);
    const reading = tail === null ? null : this.readSession(picked, tail);
    // The next look tries again, though the file may not have grown by then.
    this.readsAgain = turn === null || reading === null;
    if (turn === null || reading === null) return this.withoutCount(picked, lastActiveAt, turn?.kind ?? "unknown");
    const { compactFlashMs, ...session } = reading;
    return {
      status: "ok",
      session: {
        sessionId,
        ...known,
        ...session,
        turnState: turn.kind,
        completedTurnAt: turn.completedAt,
        // By the file's own time, so a pause between two looks doesn't count as slow.
        tokensPerSecond: this.rate.add(sessionId, file.mtimeMs, session.contextUsed),
        compactFlashUntil: this.compactFlash.next(sessionId, session.lastCompactAt, compactFlashMs),
      },
    };
  }

  /** The file gave no count. The session has none yet, and then it waits instead of showing another one's. Or
   * this reading failed, and its count stays. */
  private withoutCount(picked: PickedSession, lastActiveAt: number, turnState: LastEntryKind): SessionTokenState {
    const { sessionId, source, pid } = picked;
    if (this.state.status === "ok" && this.state.session.sessionId === sessionId) return this.state;
    return { status: "waiting", session: { sessionId, lastActiveAt, turnState, source, pid } };
  }

  private follow(path: string): void {
    this.followedPath = path;
    this.readSize = null;
    this.grewAt = null;
    this.readsAgain = false;
  }

  /** Tells later why a toast didn't come. */
  private logSwitch({ sessionId, source }: PickedSession): void {
    logNotifEvent({
      at: Date.now(),
      kind: "session-switch",
      provider: this.provider,
      fromSessionId: this.followedPath === "" ? null : sessionIdFromPath(this.provider, this.followedPath),
      toSessionId: sessionId,
      source: source ?? "rollout-scan",
    });
  }

  private setState(next: SessionTokenState): void {
    if (this.isDisposed || JSON.stringify(next) === JSON.stringify(this.state)) return;
    this.state = next;
    this.rebroadcast();
  }

  private closeWatchers(): void {
    for (const watcher of [this.fileWatcher, ...this.watchers]) watcher.close();
  }
}

function statOf(path: string): Stats | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}
