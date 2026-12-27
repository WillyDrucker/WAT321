import { existsSync, mkdirSync, statSync, watch, type FSWatcher } from "node:fs";

/**
 * Watches folders for files of one kind that come and go. Several changes in a row are told once. A folder
 * that's removed or fails is let go, and the next `sync` takes it up again.
 */
export class FolderWatchSet {
  private watched = new Map<string, { watcher: FSWatcher; folderId: number }>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onChange: () => void,
    private readonly debounceMs: number,
    private readonly files = /\.md$/
  ) {}

  /** Watches these folders and no others. A missing one is made with `create`, and otherwise waits for a
   * later call. */
  sync(dirs: string[], create = false): void {
    for (const [dir, entry] of this.watched) {
      // FRICTION: on Linux and macOS a watcher stays with the folder it was made for. One that was removed
      // and made again under the same name is another folder, which it never tells about.
      if (dirs.includes(dir) && folderIdOf(dir) === entry.folderId) continue;
      this.detach(dir, entry.watcher);
    }
    for (const dir of dirs) {
      if (this.watched.has(dir)) continue;
      if (create && !existsSync(dir)) {
        try {
          mkdirSync(dir, { recursive: true });
        } catch {
          continue;
        }
      }
      const folderId = folderIdOf(dir);
      if (folderId === null) continue;
      try {
        const watcher = watch(dir, { persistent: false }, (_event, filename) => {
          if (filename && !this.files.test(filename)) return;
          if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
          this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            this.onChange();
          }, this.debounceMs);
        });
        watcher.on("error", () => this.detach(dir, watcher));
        this.watched.set(dir, { watcher, folderId });
      } catch {
        // the next sync tries again
      }
    }
  }

  close(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    for (const [dir, entry] of this.watched) this.detach(dir, entry.watcher);
  }

  private detach(dir: string, watcher: FSWatcher): void {
    try {
      watcher.close();
    } catch {
      // already closed
    }
    if (this.watched.get(dir)?.watcher === watcher) this.watched.delete(dir);
  }
}

/** Tells a folder from one that was made anew in its place. */
function folderIdOf(dir: string): number | null {
  try {
    return statSync(dir).ino;
  } catch {
    return null;
  }
}
