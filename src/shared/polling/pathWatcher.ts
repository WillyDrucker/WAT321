import type { FSWatcher } from "node:fs";
import { existsSync, watch } from "node:fs";

/**
 * An `fs.watch` wrapper for one file or folder, which costs nothing
 * while idle. Where watching fails, the caller's own poll is the safety
 * net. Call `sync(path)` after each poll to start, move, or close the
 * watcher as the target changes.
 *
 * Constraint: on Linux and macOS a watcher follows the inode, so a file
 * replaced by an atomic write leaves it attached to the deleted one and
 * silent. `resetOnRename` closes it on a rename event, and the next
 * `sync()` rebuilds it on the new file.
 */
interface PathWatcherOptions {
  debounceMs?: number;
  recursive?: boolean;
  resetOnRename?: boolean;
}

export class PathWatcher {
  private watcher: FSWatcher | null = null;
  private watchedPath = "";
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private renamed = false;
  private readonly debounceMs: number;
  private readonly recursive: boolean;
  private readonly resetOnRename: boolean;

  /** `onChange` runs once per burst of events. `renamed` is true when
   * the burst held a rename, which is how a file or folder appearing or
   * going is reported, and false when files were only written. */
  constructor(
    private readonly onChange: (renamed: boolean) => void,
    options: PathWatcherOptions = {}
  ) {
    this.debounceMs = options.debounceMs ?? 100;
    this.recursive = options.recursive ?? false;
    this.resetOnRename = options.resetOnRename ?? false;
  }

  /** Watches `path`, and closes the watcher when the path is empty or
   * gone. A no-op while already watching it, so every poll can call
   * this. */
  sync(path: string): void {
    if (!path || !existsSync(path)) {
      this.close();
      return;
    }
    if (path === this.watchedPath && this.watcher) return;

    this.close();
    try {
      this.watcher = watch(
        path,
        { persistent: false, recursive: this.recursive },
        (eventType) => this.onEvent(eventType)
      );
      this.watcher.on("error", () => this.close());
      this.watchedPath = path;
    } catch {
      this.watcher = null;
      this.watchedPath = "";
    }
  }

  close(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.renamed = false;
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // already closed
      }
      this.watcher = null;
      this.watchedPath = "";
    }
  }

  private onEvent(eventType: string): void {
    if (eventType === "rename") {
      if (this.resetOnRename) this.close();
      this.renamed = true;
    }
    if (this.debounceTimer) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      const renamed = this.renamed;
      this.renamed = false;
      this.onChange(renamed);
    }, this.debounceMs);
  }
}
