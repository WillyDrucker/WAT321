import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SessionSource } from "../engine/contracts";
import { CLAUDE_PROJECTS_DIR, claudeProjectKey } from "../shared/providers/claude/claudeHome";
import { SESSION_TOKEN_RESCAN_MS } from "../shared/polling/pollingTimings";
import {
  findLastKnownTranscript,
  type LastKnownTranscript,
} from "./lastKnownTranscriptScan";
import { rankActiveSession, type SessionCandidate } from "./transcriptDiscovery";

/**
 * Which transcript the widget follows. A live session of this
 * workspace wins when its transcript is on disk. Otherwise the newest
 * transcript the workspace has stands in, found by a scan that runs at
 * most once per `SESSION_TOKEN_RESCAN_MS`. `source` says which of the
 * two won, and only a live session has a `pid`.
 */

interface ActiveTranscript {
  transcriptPath: string;
  sessionId: string;
  cwdForLabel: string;
  source: SessionSource;
  pid?: number;
}

export class ActiveTranscriptResolver {
  private cachedLastKnown: LastKnownTranscript | null = null;
  private lastFallbackScan = 0;

  constructor(private readonly workspacePath: string) {}

  /** The sessions folder changed: the next resolve scans again. */
  invalidate(): void {
    this.lastFallbackScan = 0;
  }

  reset(): void {
    this.cachedLastKnown = null;
    this.lastFallbackScan = 0;
  }

  resolve(
    candidates: readonly SessionCandidate[],
    now: number
  ): ActiveTranscript | null {
    const live = rankActiveSession(candidates, now);
    if (live) {
      const transcriptPath = join(
        CLAUDE_PROJECTS_DIR,
        claudeProjectKey(live.cwd),
        `${live.sessionId}.jsonl`
      );
      if (existsSync(transcriptPath)) {
        return {
          transcriptPath,
          sessionId: live.sessionId,
          cwdForLabel: live.cwd,
          source: "live",
          pid: live.pid,
        };
      }
    }

    if (
      now - this.lastFallbackScan >= SESSION_TOKEN_RESCAN_MS ||
      !this.cachedLastKnown
    ) {
      this.cachedLastKnown = findLastKnownTranscript(this.workspacePath);
      this.lastFallbackScan = now;
    }
    if (!this.cachedLastKnown) return null;
    return {
      transcriptPath: this.cachedLastKnown.path,
      sessionId: this.cachedLastKnown.sessionId,
      cwdForLabel: this.cachedLastKnown.cwd || this.workspacePath,
      source: "lastKnown",
    };
  }
}
