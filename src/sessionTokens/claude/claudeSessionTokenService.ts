import type { Stats } from "node:fs";
import { basename } from "node:path";
import { CLAUDE_HOME_DIR, CLAUDE_SESSIONS_DIR, CLAUDE_SETTINGS_PATH } from "../../shared/providers/claude/claudeHome";
import { OtherSessionTurns } from "../service/otherSessionTurns";
import { PathWatcher } from "../service/pathWatcher";
import { type PickedSession, type SessionReading, SessionTokenServiceBase } from "../service/sessionTokenServiceBase";
import { findLoad } from "./cacheEvent";
import { readClaudeTurnFacts } from "./claudeTurn";
import { readClaudeTurn } from "./claudeTurnClassifier";
import { autoCompactAt } from "./contextSettings";
import { claudeRunsAtMillion } from "./models";
import { type OpenSession, readOpenSessions } from "./openSessions";
import { SessionContextWindow } from "./sessionContextWindow";
import { isWindowSession } from "./sessionRanking";
import { type Compaction, parseFirstUserMessage, parseLastCompaction, parseLastUsage } from "./transcriptParsers";
import { TranscriptPicker } from "./transcriptPicker";
import { TranscriptTails } from "./transcriptTails";

/** After `/compact` the user is watching, so it shows for longer. */
const COMPACT_FLASH_MS = { manual: 2_500, auto: 1_500 };

/** What was seen of the followed session, and can be out of reach at a later look. */
interface SeenSession {
  path: string;
  title: string;
  compaction: Compaction | null;
  /** The answer that filled the cache anew after it. */
  loadId: string | null;
}

const NOTHING_SEEN: SeenSession = { path: "", title: "", compaction: null, loadId: null };

/** Follows the project's Claude session. */
export class ClaudeSessionTokenService extends SessionTokenServiceBase {
  protected readonly otherSessions = new OtherSessionTurns<OpenSession>({
    newsMs: 30_000,
    sessionIdOf: ({ sessionId }) => sessionId,
    completedTurnAtOf: ({ turn }) => turn.completedAt,
    describe: ({ transcriptPath, cwd }) => ({
      transcriptPath,
      label: basename(cwd) || cwd,
      sessionTitle: parseFirstUserMessage(transcriptPath),
    }),
  });
  private readonly sessionsWatcher = new PathWatcher(() => {
    this.transcripts.noteChange();
    this.poll();
  });
  /** The settings say where a session compacts, and nothing is written to its file when they change. Whoever
   * writes them, WAT321 too, puts a new file in the old one's place. */
  private readonly settingsWatcher = new PathWatcher(
    () => {
      this.readAgain();
      this.poll();
    },
    { closeOnRename: true }
  );
  protected readonly watchers = [this.sessionsWatcher, this.settingsWatcher];
  private readonly transcripts = new TranscriptPicker(this.workspacePath);
  private readonly tails = new TranscriptTails();
  private readonly windows = new SessionContextWindow();
  private seen = NOTHING_SEEN;

  constructor(workspacePath: string) {
    super("claude", CLAUDE_HOME_DIR, workspacePath);
  }

  protected readonly readTail = (path: string, file: Stats): string | null => this.tails.tailOf(path, file);
  protected readonly readTurn = readClaudeTurn;

  protected pickSession(now: number): PickedSession | null {
    this.sessionsWatcher.sync(CLAUDE_SESSIONS_DIR);
    this.settingsWatcher.sync(CLAUDE_SETTINGS_PATH);
    const sessions = readOpenSessions(this.workspacePath, this.tails);
    const picked = this.transcripts.pick(sessions, now);
    const ofThisWindow = sessions.filter((session) => isWindowSession(session, this.workspacePath));
    this.otherSessions.observe(ofThisWindow, picked?.sessionId ?? null, now);
    return picked;
  }

  protected readSession({ path, sessionId }: PickedSession, tail: string): SessionReading | null {
    const usage = parseLastUsage(tail);
    if (usage === null) return null;
    const { modelId, effort, cliVersion, contextTokens: contextUsed } = usage;
    const contextWindow = this.windows.windowFor(sessionId, modelId, contextUsed, usage.recordedAt);
    const compactAt = autoCompactAt({ modelId, contextWindow, contextUsed, cliVersion, isNativeMillion: claudeRunsAtMillion(modelId) });
    const { title, compaction, loadId } = this.see(path, tail);
    return {
      sessionTitle: title,
      modelId,
      effort,
      contextUsed,
      contextWindow,
      // It never gets fuller than that, so that's what the percentage is of.
      ceiling: compactAt,
      baseline: 0,
      autoCompactAt: compactAt,
      lastCompactAt: compaction?.at ?? null,
      compactFlashMs: compaction?.isManual ? COMPACT_FLASH_MS.manual : COMPACT_FLASH_MS.auto,
      claudeTurn: readClaudeTurnFacts(tail, loadId),
    };
  }

  protected forget(): void {
    this.transcripts.forget();
    this.tails.forget();
    this.windows.reset();
    this.seen = NOTHING_SEEN;
  }

  private see(path: string, tail: string): SeenSession {
    const before = this.seen.path === path ? this.seen : NOTHING_SEEN;
    // A title never changes, but a new session has none until its first prompt is written.
    const title = before.title || parseFirstUserMessage(path);
    const compaction = parseLastCompaction(tail) ?? before.compaction;
    const knownLoad = compaction?.at === before.compaction?.at ? before.loadId : null;
    const loadId = knownLoad ?? (compaction === null ? null : findLoad(tail, compaction.at));
    return (this.seen = { path, title, compaction, loadId });
  }
}
