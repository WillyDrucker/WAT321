import type * as vscode from "vscode";
import type { EventHub } from "../eventHub";
import { FolderWatchSet } from "../fs/folderWatchSet";
import { openWorkspaceId, openWorkspacePath } from "../openWorkspace";
import { listLateReplies } from "./lateReplies";
import { BRIDGE_TARGETS, mailFolders } from "./mailFolders";

/**
 * Counts the late replies of the open workspace and announces each change as `inbox.countChanged`. A
 * folder that isn't there yet, or was removed, is watched from the next look on.
 */

const LOOK_INTERVAL_MS = 5_000;
const WATCH_DEBOUNCE_MS = 50;

interface LateReplyCount {
  workspacePath: string | null;
  pendingCount: number;
  /** The mail icon pulses while that's little. */
  newestAgeMs: number | null;
}

const NOTHING: LateReplyCount = { workspacePath: null, pendingCount: 0, newestAgeMs: null };

export class LateReplyCounter implements vscode.Disposable {
  private count = NOTHING;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly watchers = new FolderWatchSet(() => this.look(), WATCH_DEBOUNCE_MS);

  constructor(private readonly events: EventHub) {}

  start(): void {
    if (this.timer !== null) return;
    this.look();
    this.timer = setInterval(() => this.look(), LOOK_INTERVAL_MS);
  }

  look(): LateReplyCount {
    const workspacePath = openWorkspacePath();
    this.watchers.sync(
      workspacePath === null ? [] : BRIDGE_TARGETS.map((target) => mailFolders(target, openWorkspaceId()).replies)
    );
    const from = this.count.pendingCount;
    const replies = workspacePath === null ? [] : listLateReplies(openWorkspaceId());
    const newest = replies.at(-1);
    this.count = {
      workspacePath,
      pendingCount: replies.length,
      newestAgeMs: newest === undefined ? null : Date.now() - newest.arrivedAt,
    };
    const to = this.count.pendingCount;
    if (from !== to) this.events.emit("inbox.countChanged", { from, to, workspacePath });
    return this.count;
  }

  snapshot(): LateReplyCount {
    return this.count;
  }

  dispose(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.watchers.close();
    this.count = NOTHING;
  }
}
