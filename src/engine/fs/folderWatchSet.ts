import { existsSync, mkdirSync, statSync, watch, type FSWatcher } from "node:fs";

/**
 * One `fs.watch` per folder, kept in step with the set a caller wants
 * watched. A burst of events for `.md` files reaches `onChange` once.
 * A watcher that fails or loses its folder is dropped and the next
 * `sync()` attaches a new one, so the caller's own poll is what brings
 * a removed folder back under watch.
 */
export class FolderWatchSet {
  private watched = new Map<string, { watcher: FSWatcher; folderId: number }>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onChange: () => void,
    private readonly debounceMs: number
  ) {}

  /** Watch exactly `dirs`. A missing folder is made when `create` is
   * set, and otherwise waits for a later call. */
  sync(dirs: string[], create = false): void {
    for (const [dir, entry] of this.watched) {
      // Constraint: on Linux and macOS a watcher follows the folder it
      // was attached to. One removed and made again under the same name
      // is a different folder, which its old watcher never reports on.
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
          if (filename && !filename.toString().endsWith(".md")) return;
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

/** The folder's identity on disk, or null when it is not there. */
function folderIdOf(dir: string): number | null {
  try {
    return statSync(dir).ino;
  } catch {
    return null;
  }
}
