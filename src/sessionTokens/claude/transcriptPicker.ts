import { basename } from "node:path";
import { SEARCH_EVERY_MS } from "../service/lookTimings";
import type { PickedSession } from "../service/sessionTokenServiceBase";
import { findNewestTranscript, type Transcript } from "./newestTranscript";
import { countOpen, type OpenSession } from "./openSessions";
import { isDesktopSession, pickOpenSession } from "./sessionRanking";

/** Says which Claude session of the project the widget follows: an open one, or else the last there was. */
export class TranscriptPicker {
  private newest: Transcript | null = null;
  private searchedAt = 0;
  /** The last one that was open. Its app can end right after a turn, which it has told the user of already. */
  private lastOpen: { sessionId: string; selfAnnounced: boolean } | null = null;

  constructor(private readonly workspacePath: string) {}

  /** A session began or ended, so the next look searches again. */
  noteChange(): void {
    this.searchedAt = 0;
  }

  forget(): void {
    this.newest = null;
    this.searchedAt = 0;
    this.lastOpen = null;
  }

  pick(sessions: readonly OpenSession[], now: number): PickedSession | null {
    const openSessions = countOpen(sessions);
    const open = pickOpenSession(sessions, this.workspacePath, now);
    if (open !== null) {
      const { sessionId, transcriptPath, cwd, pid, mtime } = open;
      const selfAnnounced = isDesktopSession(open);
      this.lastOpen = { sessionId, selfAnnounced };
      return { path: transcriptPath, sessionId, label: basename(cwd), openSessions, source: "live", pid, selfAnnounced, promptedAt: mtime };
    }
    if (this.newest === null || now - this.searchedAt >= SEARCH_EVERY_MS) {
      this.newest = findNewestTranscript(this.workspacePath);
      this.searchedAt = now;
    }
    if (this.newest === null) return null;
    const { path, sessionId, cwd } = this.newest;
    const selfAnnounced = this.lastOpen?.sessionId === sessionId && this.lastOpen.selfAnnounced;
    return { path, sessionId, label: basename(cwd ?? this.workspacePath), openSessions, source: "lastKnown", selfAnnounced };
  }
}
