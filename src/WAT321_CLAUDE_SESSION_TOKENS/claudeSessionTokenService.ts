import { existsSync, statSync } from "node:fs";
import { basename } from "node:path";
import { logNotifEvent } from "../engine/notifications/notifEventLog";
import type { NonActiveCompletion } from "../engine/notifications/responseCompleteDetector";
import { sessionIdFromPath } from "../engine/transcriptSessionId";
import { PathWatcher } from "../shared/polling/pathWatcher";
import { SESSION_TOKEN_POLL_MS } from "../shared/polling/pollingTimings";
import { SessionTokenServiceBase } from "../shared/polling/sessionTokenServiceBase";
import {
  CLAUDE_HOME_DIR,
  CLAUDE_SESSIONS_DIR,
  CLAUDE_SETTINGS_PATH,
} from "../shared/providers/claude/claudeHome";
import { claudeRunsAtMillion } from "../shared/providers/claude/models";
import { readAutoCompactEffectiveTriggerTokens } from "../shared/providers/claude/settings";
import { NonActiveCompletionTracker } from "../shared/sessionTokens/nonActiveCompletionTracker";
import { TpsTracker } from "../shared/sessionTokens/tpsTracker";
import type { LastEntryKind } from "../shared/turnState";
import { ActiveTranscriptResolver } from "./activeTranscriptResolver";
import { ClaudeCompactFlash } from "./claudeCompactFlash";
import type { ClaudeTokenWidgetState } from "./claudeSessionTokenTypes";
import { classifyClaudeTurn } from "./claudeTurnClassifier";
import { SessionContextWindow } from "./sessionContextWindow";
import { isWindowSession } from "./sessionRanking";
import {
  tallyWorkspaceSessions,
  walkWorkspaceSessions,
  type SessionCandidate,
} from "./transcriptDiscovery";
import { parseFirstUserMessage, parseLastUsage } from "./transcriptParsers";
import { TranscriptTailCache } from "./transcriptTailCache";
import { TranscriptTitleCache } from "./transcriptTitleCache";
import { parseTurnInfo } from "./turnInfoParser";

/**
 * Follows the workspace's Claude session and turns its transcript into
 * the widget's state. Which transcript to follow, its title, its
 * window, and its compact flash each have a module of their own here.
 */

export class ClaudeSessionTokenService extends SessionTokenServiceBase<ClaudeTokenWidgetState> {
  private readonly transcripts: ActiveTranscriptResolver;
  private readonly titles = new TranscriptTitleCache();
  private readonly windows = new SessionContextWindow();
  /** Timed by the transcript's file time, so a pause between writes
   * adds nothing to the rate. */
  private readonly tpsTracker = new TpsTracker();
  private readonly compactFlash = new ClaudeCompactFlash();

  /** A CLI process file appeared or went: look for sessions now. */
  private readonly sessionsWatcher = new PathWatcher(() => {
    this.transcripts.invalidate();
    this.triggerPoll();
  });

  /** A settings change can move the auto-compact point with no write
   * to the transcript, so the poll reads the transcript in full and
   * does not stop at "nothing grew". */
  private readonly settingsWatcher = new PathWatcher(() => {
    this.readInFull = true;
    this.triggerPoll();
  });

  /** The tails the session walk read, which the followed transcript's
   * read reuses within one poll. */
  private readonly tails = new TranscriptTailCache();

  /** Finished turns of this window's other sessions. */
  private readonly nonActiveTracker =
    new NonActiveCompletionTracker<SessionCandidate>({
      freshWindowMs: 30_000,
      keyOf: (c) => c.entry.sessionId,
      completedTurnAtOf: (c) => c.completedTurnAt,
      mtimeOf: (c) => c.mtime,
      buildCompletion: (c, now) => ({
        sessionId: c.entry.sessionId,
        transcriptPath: c.transcriptPath,
        label: basename(c.entry.cwd) || c.entry.cwd,
        sessionTitle: parseFirstUserMessage(c.transcriptPath),
        completedAtMs: now,
      }),
    });

  constructor(workspacePath: string) {
    super(
      workspacePath,
      existsSync(CLAUDE_HOME_DIR)
        ? { status: "no-session" }
        : { status: "not-installed" },
      SESSION_TOKEN_POLL_MS
    );
    this.transcripts = new ActiveTranscriptResolver(workspacePath);
  }

  /** The compact flash's state and recent durations, for the health
   * command. */
  getCompactDiagnostics(): ReturnType<ClaudeCompactFlash["getDiagnostics"]> {
    return this.compactFlash.getDiagnostics();
  }

  reset(): void {
    this.transcripts.reset();
    this.tails.forget();
    this.titles.reset();
    this.windows.reset();
    this.compactFlash.reset();
    this.sessionsWatcher.close();
    this.settingsWatcher.close();
    this.nonActiveTracker.reset();
    super.reset();
  }

  dispose(): void {
    this.sessionsWatcher.close();
    this.settingsWatcher.close();
    super.dispose();
  }

  protected getIdleState(): ClaudeTokenWidgetState {
    return { status: "no-session" };
  }

  /** The other sessions' finished turns since the last call. */
  consumeNonActiveCompletions(): NonActiveCompletion[] {
    return this.nonActiveTracker.drain();
  }

  protected poll(): void {
    if (this.disposed) return;
    this.readSession();
    // A finished turn of another session waits for a listener to
    // collect it, and a poll that changed nothing emits nothing to
    // carry it, whatever the followed session's state.
    if (this.nonActiveTracker.hasPending) this.renotify();
  }

  private readSession(): void {
    if (!existsSync(CLAUDE_HOME_DIR)) {
      this.sessionsWatcher.close();
      this.settingsWatcher.close();
      if (this.state.status !== "not-installed") {
        this.setState({ status: "not-installed" });
      }
      return;
    }

    this.sessionsWatcher.sync(CLAUDE_SESSIONS_DIR);
    this.settingsWatcher.sync(CLAUDE_SETTINGS_PATH);

    const now = Date.now();
    // One walk per poll serves the pick, the tooltip's session count,
    // and the watch on the other sessions.
    const candidates = walkWorkspaceSessions(CLAUDE_SESSIONS_DIR, this.workspacePath, this.tails);
    const resolved = this.transcripts.resolve(candidates, now);
    // The other sessions are watched with or without one followed.
    this.nonActiveTracker.observe(
      candidates.filter((c) => isWindowSession(c, this.workspacePath)),
      resolved?.sessionId ?? null,
      now
    );
    if (!resolved) {
      // A count already shown stays, because a folder that could not be
      // read looks the same as an empty one.
      if (this.state.status !== "ok") this.setStateIfChanged({ status: "no-session" });
      return;
    }

    const { transcriptPath, sessionId, cwdForLabel, source, selfAnnounced, pid } = resolved;

    if (transcriptPath !== this.cachedTranscriptPath) {
      const prevPath = this.cachedTranscriptPath;
      this.cachedTranscriptSize = 0;
      this.cachedTranscriptPath = transcriptPath;
      // Logged so a missing notification can be traced to the moment
      // the widget moved between transcripts.
      logNotifEvent({
        at: now,
        kind: "session-switch",
        provider: "claude",
        fromPath: prevPath,
        toPath: transcriptPath,
        fromSessionId: prevPath ? sessionIdFromPath("claude", prevPath) : null,
        toSessionId: sessionId,
        source,
      });
    }

    const waitWith = (lastActiveAt: number, turnState: LastEntryKind): void =>
      this.setWaiting({
        status: "waiting",
        session: { sessionId, lastActiveAt, turnState, source, pid },
      });

    let size: number;
    let mtime: number;
    try {
      const st = statSync(transcriptPath);
      size = st.size;
      mtime = st.mtimeMs;
    } catch {
      // The transcript is gone, or not written yet.
      waitWith(resolved.lastActiveAt, "unknown");
      return;
    }

    if (size === this.cachedTranscriptSize && this.hasCountOf(sessionId) && !this.readInFull) {
      // Nothing was written. What can still move is how the transcript
      // was reached and the count of the workspace's sessions. The pid
      // is the resolved one: a live pid must not outlive a move to
      // last-known, and a new one must show on the way back.
      if (this.state.status === "ok") {
        this.setStateIfChanged({
          status: "ok",
          session: {
            ...this.state.session,
            source,
            selfAnnounced,
            lastActiveAt: mtime,
            pid,
            workspaceSessionInventory: tallyWorkspaceSessions(candidates),
          },
        });
      }
      return;
    }
    this.cachedTranscriptSize = size;

    const tail = this.tails.tailOf(transcriptPath, mtime, size);
    const usage = tail ? parseLastUsage(tail) : null;
    if (!tail || !usage) {
      waitWith(mtime, tail ? classifyClaudeTurn(tail) : "unknown");
      return;
    }
    this.readInFull = false;

    const contextUsed = usage.contextTokens;
    const contextWindowSize = this.windows.windowFor(sessionId, usage.modelId, contextUsed);

    this.setStateIfChanged({
      status: "ok",
      session: {
        sessionId,
        label: basename(cwdForLabel),
        sessionTitle: this.titles.read(transcriptPath),
        modelId: usage.modelId,
        effort: usage.effort,
        contextUsed,
        contextWindowSize,
        autoCompactEffectiveTokens: readAutoCompactEffectiveTriggerTokens({
          modelId: usage.modelId,
          contextWindowSize,
          contextUsed,
          nativeMillion: claudeRunsAtMillion(usage.modelId),
          cliVersion: usage.cliVersion,
        }),
        source,
        selfAnnounced,
        lastActiveAt: mtime,
        turnState: classifyClaudeTurn(tail),
        pid,
        turnInfo: parseTurnInfo(tail),
        tokensPerSecond: this.tpsTracker.add(sessionId, mtime, contextUsed),
        compactState: this.compactFlash.sync({ tail, sessionId, now }),
        workspaceSessionInventory: tallyWorkspaceSessions(candidates),
      },
    });
  }
}
