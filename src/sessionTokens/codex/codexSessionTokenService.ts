import type { Stats } from "node:fs";
import { basename } from "node:path";
import { readNewTail } from "../../engine/fs/fileReaders";
import { readTurnProgress } from "../../shared/codexSessions/turnProgress";
import { sessionName } from "../../shared/codexSessions/sessionIndex";
import { CODEX_HOME_DIR, CODEX_SESSIONS_DIR } from "../../shared/providers/codex/codexHome";
import { OtherSessionTurns } from "../service/otherSessionTurns";
import { PathWatcher } from "../service/pathWatcher";
import { sessionIdFromPath } from "../service/sessionIdFromPath";
import { type PickedSession, type SessionReading, SessionTokenServiceBase } from "../service/sessionTokenServiceBase";
import type { FollowedSession } from "../sessionTokenState";
import { readCodexTurn } from "./codexTurnClassifier";
import { CODEX_BASELINE_TOKENS, compactLimits } from "./compactLimits";
import { RolloutPicker } from "./rolloutPicker";
import type { FoundRollout } from "./rolloutSearch";
import { lastCompactAt, lastTokenCount } from "./rolloutTail";
import { SessionFacts } from "./sessionFacts";

const COMPACT_FLASH_MS = 2_000;

const idOf = (path: string): string => sessionIdFromPath("codex", path);

/** Follows the project's Codex session. */
export class CodexSessionTokenService extends SessionTokenServiceBase {
  protected readonly otherSessions = new OtherSessionTurns<FoundRollout>({
    // They're only looked at with each search.
    newsMs: 120_000,
    sessionIdOf: ({ path }) => idOf(path),
    completedTurnAtOf: ({ turn }) => turn.completedAt,
    describe: ({ path, cwd }) => ({ transcriptPath: path, label: basename(cwd), sessionTitle: sessionName(idOf(path)) }),
  });
  private readonly sessionsWatcher = new PathWatcher(
    (isRenamed) => {
      this.rollouts.noteChange(isRenamed);
      this.poll();
    },
    { recursive: true }
  );
  protected readonly watchers = [this.sessionsWatcher];
  private readonly rollouts = new RolloutPicker(this.workspacePath, (found, followed, now) =>
    this.otherSessions.observe(found, followed === null ? null : idOf(followed.path), now)
  );
  private readonly facts = new SessionFacts();

  constructor(workspacePath: string) {
    super("codex", CODEX_HOME_DIR, workspacePath);
  }

  protected readonly readTail = (path: string, { size }: Stats, knownSize: number): string | null =>
    readNewTail(path, size, knownSize);
  protected readonly readTurn = readCodexTurn;

  protected pickSession(now: number): PickedSession | null {
    this.sessionsWatcher.sync(CODEX_SESSIONS_DIR);
    const rollout = this.rollouts.pick(now);
    if (rollout === null) return null;
    const { path, cwd } = rollout;
    return { path, sessionId: idOf(path), label: basename(cwd), openSessions: this.rollouts.openSessions };
  }

  protected readSession({ path, sessionId }: PickedSession, tail: string): SessionReading | null {
    const count = lastTokenCount(tail);
    if (count === null) return null;
    const settings = this.facts.settingsOf(path, tail);
    const modelId = settings?.model ?? "";
    const limits = compactLimits(count.window, modelId);
    return {
      sessionTitle: this.facts.titleOf(path, sessionId),
      modelId,
      effort: settings?.effort ?? null,
      contextUsed: count.used,
      contextWindow: count.window ?? limits.ceiling,
      ...limits,
      baseline: CODEX_BASELINE_TOKENS,
      lastCompactAt: lastCompactAt(tail),
      compactFlashMs: COMPACT_FLASH_MS,
      codexTurn: readTurnProgress(tail),
    };
  }

  /** Codex writes the models' sizes anew whenever it likes, and the user can give a session another name. */
  protected refreshed(session: FollowedSession, path: string): FollowedSession {
    const { contextWindow, modelId, sessionId } = session;
    return { ...session, ...compactLimits(contextWindow, modelId), sessionTitle: this.facts.titleOf(path, sessionId) };
  }

  protected forget(): void {
    this.rollouts.forget();
    this.facts.forget();
  }
}
