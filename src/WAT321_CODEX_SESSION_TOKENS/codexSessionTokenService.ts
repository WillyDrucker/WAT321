import { existsSync } from "node:fs";
import { basename } from "node:path";
import { readTail } from "../engine/fs/fileReaders";
import { sessionIdFromPath } from "../engine/transcriptSessionId";
import type { NonActiveCompletion } from "../engine/notifications/responseCompleteDetector";
import { parseStageInfo } from "../shared/codexRollout/stageInfoParser";
import { CompactFlashMachine } from "../shared/polling/compactFlashMachine";
import { SESSION_TOKEN_POLL_MS } from "../shared/polling/pollingTimings";
import { SessionTokenServiceBase } from "../shared/polling/sessionTokenServiceBase";
import { CODEX_HOME_DIR } from "../shared/providers/codex/codexHome";
import { NonActiveCompletionTracker } from "../shared/sessionTokens/nonActiveCompletionTracker";
import { TpsTracker } from "../shared/sessionTokens/tpsTracker";
import { ActiveRolloutTracker } from "./activeRolloutTracker";
import type { CodexTokenWidgetState } from "./codexSessionTokenTypes";
import { resolveCompactLimits } from "./compactLimits";
import { classifyCodexTurn } from "./codexTurnClassifier";
import { getSessionTitle } from "./rolloutDiscovery";
import { RolloutFactsCache } from "./rolloutFactsCache";
import { parseLastCompactTimestamp, parseLastTokenCount } from "./rolloutParsers";
import type { RolloutCandidate } from "./rolloutRanking";

/**
 * Follows the workspace's Codex session and turns its rollout into the
 * widget's state. Which rollout to follow and whether it still grows
 * belong to the tracker here, and its title, cwd, model, and limits to
 * the facts cache.
 */

/** Flash hold after a Codex compact. Codex's marker names no trigger,
 * so one hold sits between Claude's automatic and manual ones. */
const CODEX_COMPACT_FLASH_MS = 2_000;

export class CodexSessionTokenService extends SessionTokenServiceBase<CodexTokenWidgetState> {
  /** Finished turns of the workspace's other rollouts. The fresh
   * window is long because Codex reasons for a long time in silence. */
  private readonly nonActiveTracker =
    new NonActiveCompletionTracker<RolloutCandidate>({
      freshWindowMs: 120_000,
      keyOf: (c) => c.path,
      completedTurnAtOf: (c) => c.completedTurnAt,
      mtimeOf: (c) => c.mtime,
      buildCompletion: (c, now) => ({
        sessionId: sessionIdFromPath("codex", c.path),
        transcriptPath: c.path,
        label: c.cwd ? basename(c.cwd) : "Codex",
        sessionTitle: getSessionTitle(CODEX_HOME_DIR, sessionIdFromPath("codex", c.path)),
        completedAtMs: now,
      }),
    });
  private readonly rollout = new ActiveRolloutTracker(
    this.workspacePath,
    this.nonActiveTracker,
    () => this.triggerPoll()
  );
  private readonly facts = new RolloutFactsCache();
  /** Timed by the rollout's file time, so a pause between writes adds
   * nothing to the rate. Constraint: it counts the cumulative context
   * tokens, which Codex updates on every mid-turn `token_count`. The
   * stage's output tokens move only at a turn's end, and would show
   * nothing for a whole turn and then one jump. */
  private readonly tpsTracker = new TpsTracker();
  private readonly compactFlash = new CompactFlashMachine();

  constructor(workspacePath: string) {
    super(
      workspacePath,
      existsSync(CODEX_HOME_DIR)
        ? { status: "no-session" }
        : { status: "not-installed" },
      SESSION_TOKEN_POLL_MS
    );
  }

  /** The compact flash's state, for the health command. */
  getCompactDiagnostics(): ReturnType<CompactFlashMachine["getDiagnostics"]> {
    return this.compactFlash.getDiagnostics();
  }

  reset(): void {
    this.rollout.reset();
    this.facts.reset();
    this.compactFlash.reset();
    this.nonActiveTracker.reset();
    super.reset();
  }

  /** The other rollouts' finished turns since the last call. */
  consumeNonActiveCompletions(): NonActiveCompletion[] {
    return this.nonActiveTracker.drain();
  }

  dispose(): void {
    this.rollout.close();
    super.dispose();
  }

  protected getIdleState(): CodexTokenWidgetState {
    return { status: "no-session" };
  }

  protected poll(): void {
    if (this.disposed) return;
    this.readSession();
    // A finished turn of another rollout waits for a listener to
    // collect it, and a poll that changed nothing emits nothing to
    // carry it, whatever the followed rollout's state.
    if (this.nonActiveTracker.hasPending) this.renotify();
  }

  private readSession(): void {
    const now = Date.now();
    const codexDir = CODEX_HOME_DIR;

    if (!existsSync(codexDir)) {
      this.rollout.close();
      if (this.state.status !== "not-installed") {
        this.setState({ status: "not-installed" });
      }
      return;
    }

    const rolloutPath = this.rollout.resolve(codexDir, now);
    if (rolloutPath === null) {
      this.setStateIfChanged({ status: "no-session" });
      return;
    }

    if (rolloutPath !== this.cachedTranscriptPath) {
      const prevPath = this.cachedTranscriptPath;
      this.cachedTranscriptSize = 0;
      this.cachedTranscriptPath = rolloutPath;
      this.facts.forget();
      this.rollout.adopt(rolloutPath, prevPath);
    }

    const growth = this.rollout.observeGrowth(rolloutPath, this.cachedTranscriptSize);
    if (growth === null) return;
    if (growth.grew) this.cachedTranscriptSize = growth.size;
    const sessionId = sessionIdFromPath("codex", rolloutPath);
    if (!growth.grew && this.hasCountOf(sessionId) && !this.readInFull) {
      // Nothing was written. The count of the workspace's sessions can
      // still have moved with the last scan, and the limits with the
      // models cache, which Codex rewrites on its own schedule.
      if (this.state.status === "ok") {
        const session = this.state.session;
        const limits = resolveCompactLimits(session.contextWindowSize, session.modelSlug || null);
        this.setStateIfChanged({
          status: "ok",
          session: {
            ...session,
            ceilingTokens: limits.ceilingTokens,
            autoCompactEffectiveTokens: limits.autoCompactEffectiveTokens,
            workspaceSessionInventory: this.rollout.inventory,
          },
        });
      }
      return;
    }

    const lastActiveAt = this.rollout.lastActivityObservedAt ?? growth.mtimeMs;
    const tail = readTail(rolloutPath);
    const turnState = tail ? classifyCodexTurn(tail) : "unknown";
    const usage = tail ? parseLastTokenCount(tail) : null;
    if (!tail || !usage) {
      this.setWaiting({ status: "waiting", session: { sessionId, lastActiveAt, turnState } });
      return;
    }
    this.readInFull = false;

    const facts = this.facts.read({
      codexDir,
      rolloutPath,
      sessionId,
      tail,
      contextWindowSize: usage.contextWindowSize,
    });
    // One read of the compact time serves the LOAD banner and the
    // completion flash.
    const lastCompactAt = parseLastCompactTimestamp(tail);

    this.setStateIfChanged({
      status: "ok",
      session: {
        sessionId,
        label: facts.cwd ? basename(facts.cwd) : "Codex",
        sessionTitle: facts.sessionTitle,
        modelSlug: facts.modelSlug ?? "",
        effort: facts.effort,
        contextUsed: usage.tokens,
        contextWindowSize: usage.contextWindowSize,
        ceilingTokens: facts.limits.ceilingTokens,
        autoCompactEffectiveTokens: facts.limits.autoCompactEffectiveTokens,
        lastActiveAt,
        turnState,
        stageInfo: parseStageInfo(tail),
        lastCompactTimestamp: lastCompactAt,
        tokensPerSecond: this.tpsTracker.add(sessionId, growth.mtimeMs, usage.tokens),
        compactState: this.compactFlash.sync({
          sessionId,
          now,
          observation: {
            newestBoundaryAt: lastCompactAt,
            flashDurationMs: CODEX_COMPACT_FLASH_MS,
            recentDurationsMs: [],
          },
        }),
        workspaceSessionInventory: this.rollout.inventory,
      },
    });
  }
}
