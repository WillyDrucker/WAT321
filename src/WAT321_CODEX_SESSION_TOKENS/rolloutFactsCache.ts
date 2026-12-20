import { readHead } from "../engine/fs/fileReaders";
import { resolveCompactLimits, type CodexCompactLimits } from "./compactLimits";
import {
  extractFirstUserMessage,
  parseCwd,
  parseFirstTurnContext,
  parseLatestTurnContext,
} from "./rolloutParsers";
import { getSessionTitle } from "./rolloutDiscovery";

/**
 * The slow-changing facts about the followed rollout: its title, cwd,
 * model and effort, and the compact limits that depend on the model.
 * The title and cwd are derived again only when their key changes
 * (session or path), so a poll that saw the rollout grow pays for the
 * tail parse and little else. `forget()` runs on a move to another.
 */

interface RolloutFacts {
  sessionTitle: string;
  cwd: string | null;
  modelSlug: string | null;
  effort: string | null;
  limits: CodexCompactLimits;
}

interface RolloutFactsInput {
  codexDir: string;
  rolloutPath: string;
  sessionId: string;
  tail: string;
  contextWindowSize: number;
}

export class RolloutFactsCache {
  private title: string | null = null;
  private titleSessionId = "";
  private cwd: string | null = null;
  private cwdPath = "";
  private modelSlug: string | null = null;
  private effort: string | null = null;

  /** Another rollout was picked: every fact is derived again. */
  forget(): void {
    this.title = null;
    this.cwd = null;
    this.modelSlug = null;
    this.effort = null;
  }

  reset(): void {
    this.forget();
    this.titleSessionId = "";
    this.cwdPath = "";
  }

  read(input: RolloutFactsInput): RolloutFacts {
    if (this.title === null || this.titleSessionId !== input.sessionId) {
      let title = getSessionTitle(input.codexDir, input.sessionId);
      if (!title) {
        const head = readHead(input.rolloutPath, 32_768);
        if (head) title = extractFirstUserMessage(head);
      }
      this.title = title;
      this.titleSessionId = input.sessionId;
    }

    if (this.cwd === null || this.cwdPath !== input.rolloutPath) {
      this.cwd = parseCwd(input.rolloutPath);
      this.cwdPath = input.rolloutPath;
    }

    // Read on every poll, so a `/model` or an effort change shows at
    // once. Both come from one `turn_context`: the newest in the tail,
    // else the last one seen, else the head's first. A long turn pushes
    // its own out of the tail, and a new session has none there yet.
    const turn =
      parseLatestTurnContext(input.tail) ??
      (this.modelSlug !== null
        ? { model: this.modelSlug, effort: this.effort }
        : parseFirstTurnContext(input.rolloutPath));
    this.effort = turn?.effort ?? null;
    this.modelSlug = turn?.model ?? null;

    return {
      sessionTitle: this.title,
      cwd: this.cwd,
      modelSlug: this.modelSlug,
      effort: this.effort,
      // Read each time from the models cache, which is parsed again only
      // when Codex rewrites it, so a changed window shows at once.
      limits: resolveCompactLimits(input.contextWindowSize, this.modelSlug),
    };
  }
}
