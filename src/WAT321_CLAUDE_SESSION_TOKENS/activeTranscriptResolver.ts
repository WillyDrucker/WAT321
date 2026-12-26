import type { SessionSource } from "../engine/contracts";
import { SESSION_TOKEN_RESCAN_MS } from "../shared/polling/pollingTimings";
import {
  findLastKnownTranscript,
  type LastKnownTranscript,
} from "./lastKnownTranscriptScan";
import { isDesktopSession, rankActiveSession } from "./sessionRanking";
import type { SessionCandidate } from "./transcriptDiscovery";

/**
 * Which transcript the widget follows. An open session of this
 * workspace wins. With none open the newest transcript the workspace
 * has stands in, found by a scan that runs at most once per
 * `SESSION_TOKEN_RESCAN_MS`. `source` says which of the two won, and
 * only an open session has a `pid`.
 */

interface ActiveTranscript {
  /** Not on disk yet in the moment after a session's first prompt. */
  transcriptPath: string;
  sessionId: string;
  cwdForLabel: string;
  source: SessionSource;
  /** The file time the session was found at, in ms. */
  lastActiveAt: number;
  selfAnnounced: boolean;
  pid?: number;
}

export class ActiveTranscriptResolver {
  private cachedLastKnown: LastKnownTranscript | null = null;
  private lastFallbackScan = 0;
  /** The open session followed last. When its process ends, its last
   * turn may still be news, which its app has announced already. */
  private lastOpen: { sessionId: string; selfAnnounced: boolean } | null = null;

  constructor(private readonly workspacePath: string) {}

  /** The sessions folder changed: the next resolve scans again. */
  invalidate(): void {
    this.lastFallbackScan = 0;
  }

  reset(): void {
    this.cachedLastKnown = null;
    this.lastFallbackScan = 0;
    this.lastOpen = null;
  }

  resolve(
    candidates: readonly SessionCandidate[],
    now: number
  ): ActiveTranscript | null {
    const open = rankActiveSession(candidates, this.workspacePath, now);
    if (open) {
      const { sessionId, cwd, pid } = open.entry;
      this.lastOpen = { sessionId, selfAnnounced: isDesktopSession(open) };
      return {
        ...this.lastOpen,
        transcriptPath: open.transcriptPath,
        cwdForLabel: cwd,
        source: "live",
        lastActiveAt: open.mtime,
        pid,
      };
    }

    if (
      now - this.lastFallbackScan >= SESSION_TOKEN_RESCAN_MS ||
      !this.cachedLastKnown
    ) {
      this.cachedLastKnown = findLastKnownTranscript(this.workspacePath);
      this.lastFallbackScan = now;
    }
    if (!this.cachedLastKnown) return null;
    const { path, sessionId, cwd, mtime } = this.cachedLastKnown;
    return {
      transcriptPath: path,
      sessionId,
      cwdForLabel: cwd || this.workspacePath,
      source: "lastKnown",
      lastActiveAt: mtime,
      selfAnnounced: this.lastOpen?.sessionId === sessionId && this.lastOpen.selfAnnounced,
    };
  }
}
