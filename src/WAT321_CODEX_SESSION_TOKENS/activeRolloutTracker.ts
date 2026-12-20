import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { logNotifEvent } from "../engine/notifications/notifEventLog";
import { sessionIdFromPath } from "../engine/transcriptSessionId";
import { PathWatcher } from "../shared/polling/pathWatcher";
import {
  SESSION_TOKEN_POLL_MS,
  SESSION_TOKEN_RESCAN_MS,
} from "../shared/polling/pollingTimings";
import type { NonActiveCompletionTracker } from "../shared/sessionTokens/nonActiveCompletionTracker";
import {
  clearPersistedRollout,
  persistRollout,
  readPersistedRollout,
} from "./activeRolloutStore";
import { RolloutScanner } from "./rolloutDiscovery";
import type { RolloutCandidate } from "./rolloutRanking";

/**
 * Which Codex rollout this workspace's widget follows, and whether it
 * is still growing. Owns the watcher on the sessions folder, the scan
 * cadence, the pointer that survives a reload, the session count from
 * the same scan, and the growth watermark behind `lastActiveAt`.
 */

interface RolloutGrowth {
  mtimeMs: number;
  size: number;
  grew: boolean;
}

export class ActiveRolloutTracker {
  private path: string | null;
  private lastScan = 0;
  /** A rollout was written since the last scan. */
  private rescanAsked = false;
  private readonly scanner: RolloutScanner;
  /** The workspace's open sessions as the last scan counted them. */
  inventory: { total: number; inProgress: number } = { total: 0, inProgress: 0 };
  /** When the rollout was last seen to grow, in ms: its file time on
   * the first poll of a rollout, so a stale file does not read as live,
   * then the wall clock on each poll that finds it larger. */
  lastActivityObservedAt: number | null = null;
  /** Recursive, because rollouts sit in dated folders. */
  private readonly sessionsWatcher: PathWatcher;

  constructor(
    workspacePath: string,
    private readonly nonActive: NonActiveCompletionTracker<RolloutCandidate>,
    onInvalidate: () => void
  ) {
    this.scanner = new RolloutScanner(workspacePath);
    this.sessionsWatcher = new PathWatcher(
      (renamed) => {
        // A rollout that appeared or went is scanned for now. A write
        // only asks, and `resolve` answers once per poll period.
        // Constraint: this fires for every write to any rollout on the
        // machine, so a scan per event would run up to ten a second.
        if (renamed) this.lastScan = 0;
        else this.rescanAsked = true;
        onInvalidate();
      },
      { debounceMs: 100, recursive: true }
    );
    // The store has checked the pointer against the workspace.
    this.path = readPersistedRollout(workspacePath);
  }

  /** The rollout to read this poll, scanning when one is due. Null when
   * the workspace has none or the followed one is gone: Codex writes
   * one file per session and never rotates it, so a missing file means
   * the session was deleted. */
  resolve(codexDir: string, now: number): string | null {
    this.sessionsWatcher.sync(join(codexDir, "sessions"));
    const sinceScan = now - this.lastScan;
    const due =
      sinceScan >= SESSION_TOKEN_RESCAN_MS ||
      (this.rescanAsked ? sinceScan >= SESSION_TOKEN_POLL_MS : this.path === null);
    if (due) {
      // The followed path goes in with the rest, so a session too old
      // for the scan's day folders is not lost while it is written to.
      const result = this.scanner.scan(codexDir, this.path, now);
      if (result.path) this.path = result.path;
      this.inventory = { total: result.total, inProgress: result.inProgress };
      this.lastScan = now;
      this.rescanAsked = false;
      this.nonActive.observe(result.candidates, result.path, now);
    }
    if (!this.path || !existsSync(this.path)) {
      this.path = null;
      return null;
    }
    return this.path;
  }

  /** The service moved to `path`. Its growth watermark starts over, the
   * move is logged so a missing notification can be traced to it, and
   * the pointer is saved for the next launch. */
  adopt(path: string, prevPath: string | null): void {
    this.lastActivityObservedAt = null;
    logNotifEvent({
      at: Date.now(),
      kind: "session-switch",
      provider: "codex",
      fromPath: prevPath,
      toPath: path,
      fromSessionId: prevPath ? sessionIdFromPath("codex", prevPath) : null,
      toSessionId: sessionIdFromPath("codex", path),
      source: "rollout-scan",
    });
    persistRollout(path);
  }

  /** The rollout's size against the size the service last read. Null
   * when it cannot be stat'ed, and the caller skips the poll. */
  observeGrowth(path: string, knownSize: number): RolloutGrowth | null {
    try {
      const st = statSync(path);
      const grew = st.size !== knownSize;
      if (grew) {
        this.lastActivityObservedAt =
          this.lastActivityObservedAt === null ? st.mtimeMs : Date.now();
      }
      return { mtimeMs: st.mtimeMs, size: st.size, grew };
    } catch {
      return null;
    }
  }

  reset(): void {
    this.path = null;
    this.lastScan = 0;
    this.rescanAsked = false;
    this.scanner.forget();
    clearPersistedRollout();
    this.lastActivityObservedAt = null;
    this.sessionsWatcher.close();
  }

  close(): void {
    this.sessionsWatcher.close();
  }
}
