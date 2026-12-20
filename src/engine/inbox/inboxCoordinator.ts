import * as vscode from "vscode";
import type { EventHub } from "../eventHub";
import { FolderWatchSet } from "../fs/folderWatchSet";
import { allInboundDirs } from "./inboxPaths";
import { summarizeLateReplies } from "./inboxReader";

/**
 * Counts the replies waiting in every backend's inbox for the open
 * workspace. One watcher per inbox folder feeds a debounced `tick()`,
 * since an atomic write fires several events, and a slow poll catches
 * an event the watcher missed. A change in the count goes out as
 * `inbox.countChanged`.
 */

const TICK_INTERVAL_MS = 5000;
const WATCH_DEBOUNCE_MS = 50;

interface InboxSnapshot {
  workspacePath: string | null;
  /** Replies waiting across every inbox. One younger than the reader's
   * late-reply threshold is left out, since its wait may still take it. */
  pendingCount: number;
  /** Time since the newest waiting reply landed, null with none. The
   * status bar pulses its mail glyph while this is small. */
  newestAgeMs: number | null;
}

const IDLE_SNAPSHOT: InboxSnapshot = {
  workspacePath: null,
  pendingCount: 0,
  newestAgeMs: null,
};

export class InboxCoordinator implements vscode.Disposable {
  private lastSnapshot: InboxSnapshot = IDLE_SNAPSHOT;
  private interval: ReturnType<typeof setInterval> | null = null;
  /** The open workspace's inbox folders. One that does not exist yet
   * is picked up by a later tick, since the first dispatch makes it. */
  private readonly watchers = new FolderWatchSet(() => this.tick(), WATCH_DEBOUNCE_MS);

  constructor(private readonly events: EventHub) {}

  start(): void {
    if (this.interval !== null) return;
    this.tick();
    this.interval = setInterval(() => this.tick(), TICK_INTERVAL_MS);
  }

  /** Recounts, and emits `inbox.countChanged` when the count moved,
   * which an arrival and a drain both do. */
  tick(): InboxSnapshot {
    const workspacePath =
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
    this.watchers.sync(
      workspacePath !== null ? allInboundDirs(workspacePath).map((d) => d.dir) : []
    );
    const next: InboxSnapshot =
      workspacePath === null
        ? { ...IDLE_SNAPSHOT }
        : { workspacePath, ...summarizeLateReplies(workspacePath) };
    const prev = this.lastSnapshot;
    this.lastSnapshot = next;
    if (prev.pendingCount !== next.pendingCount) {
      this.events.emit("inbox.countChanged", {
        from: prev.pendingCount,
        to: next.pendingCount,
        workspacePath: next.workspacePath,
      });
    }
    return next;
  }

  snapshot(): InboxSnapshot {
    return this.lastSnapshot;
  }

  dispose(): void {
    if (this.interval !== null) {
      clearInterval(this.interval);
      this.interval = null;
    }
    this.watchers.close();
    this.lastSnapshot = IDLE_SNAPSHOT;
  }
}
