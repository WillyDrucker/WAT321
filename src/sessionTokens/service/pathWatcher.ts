import { existsSync, type FSWatcher, watch } from "node:fs";

interface PathWatcherOptions {
  debounceMs?: number;
  recursive?: boolean;
  /** For a file that can be replaced. FRICTION: on Linux and macOS a watcher stays with the old file then, and
   * never says another word. So it's closed, and the next `sync` watches the new one. */
  closeOnRename?: boolean;
}

/** Watches a file or a folder. Where the system can't, nothing is reported, so whoever has one also looks by
 * himself from time to time and calls `sync` as he does. */
export class PathWatcher {
  private watcher: FSWatcher | null = null;
  private watchedPath = "";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private isRenamed = false;

  /** `onChange` comes once for a burst of changes. `isRenamed` means that something appeared or went, and not
   * only that a file was written. */
  constructor(
    private readonly onChange: (isRenamed: boolean) => void,
    private readonly options: PathWatcherOptions = {}
  ) {}

  /** Watches this path from now on. Nothing happens when it does already. */
  sync(path: string): void {
    if (path === "" || !existsSync(path)) return this.close();
    if (path === this.watchedPath && this.watcher !== null) return;
    this.close();
    try {
      const options = { persistent: false, recursive: this.options.recursive ?? false };
      this.watcher = watch(path, options, (event) => this.onEvent(event));
      this.watcher.on("error", () => this.close());
      this.watchedPath = path;
    } catch {
      this.close();
    }
  }

  close(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.isRenamed = false;
    this.watcher?.close();
    this.watcher = null;
    this.watchedPath = "";
  }

  private onEvent(event: string): void {
    if (event === "rename") {
      if (this.options.closeOnRename) this.close();
      this.isRenamed = true;
    }
    this.timer ??= setTimeout(() => {
      this.timer = null;
      const { isRenamed } = this;
      this.isRenamed = false;
      this.onChange(isRenamed);
    }, this.options.debounceMs ?? 100);
  }
}
