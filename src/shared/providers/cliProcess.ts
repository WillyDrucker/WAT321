import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { join } from "node:path";

/**
 * Starts and ends a CLI. FRICTION: npm installs one on Windows as a `.cmd` file, which only a shell can run.
 * Node hands a shell the arguments as they are, and ending the shell leaves the program running, so both are
 * taken care of here.
 */

export interface LaunchableCli {
  /** The path of its file. */
  command: string;
  /** For a `.cmd` or `.bat` file. */
  needsShell: boolean;
}

/** Quotes a word for cmd.exe. Even in quotes it changes percent and exclamation marks, and a quote would end
 * them, so a word with one of those is refused. */
function quoteForWindowsShell(word: string): string {
  if (/^[A-Za-z0-9_.:\\/@+-]+$/.test(word)) return word;
  if (/["%!\r\n]/.test(word)) {
    throw new Error("the command line holds a character the Windows shell would rewrite");
  }
  // A backslash at the end would take the closing quote with it.
  return `"${word.replace(/\\+$/, (run) => run + run)}"`;
}

/** It throws when a word can't be handed to the shell safely. */
export function spawnCli(
  cli: LaunchableCli,
  args: readonly string[],
  options: SpawnOptions
): ChildProcess {
  if (!cli.needsShell) return spawn(cli.command, [...args], { ...options, shell: false });
  const commandLine = [cli.command, ...args].map(quoteForWindowsShell).join(" ");
  return spawn(commandLine, { ...options, shell: true });
}

/** How long a window that closes waits at the most. It mostly takes a tenth of a second. */
const LONGEST_KILL_MS = 3_000;

/** Ends a CLI and all that it started. On Windows a program of its own does it, since the CLI may be only the
 * shell. On the other systems only the CLI itself ends. */
export function killCliProcessTree(child: ChildProcess): void {
  if (process.platform !== "win32" || child.pid === undefined) return killDirectly(child);
  try {
    const killer = spawn(taskkill(), treeOf(child.pid), { stdio: "ignore", windowsHide: true });
    killer.on("error", () => killDirectly(child));
    killer.on("exit", (code) => {
      if (code !== 0) killDirectly(child);
    });
    killer.unref();
  } catch {
    killDirectly(child);
  }
}

/** The same for a window that closes, and it's done when this returns. FRICTION: with VS Code, Windows ends the
 * shell and the program that would end the rest, but not what the shell has started. That would run on for good. */
export function killCliProcessTreeAndWait(child: ChildProcess): void {
  if (process.platform !== "win32" || child.pid === undefined) return killDirectly(child);
  const { status } = spawnSync(taskkill(), treeOf(child.pid), { stdio: "ignore", windowsHide: true, timeout: LONGEST_KILL_MS });
  if (status !== 0) killDirectly(child);
}

/** By its full path, so one that lies in the project's folder never runs. */
function taskkill(): string {
  return join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
}

function treeOf(pid: number): string[] {
  return ["/pid", String(pid), "/T", "/F"];
}

function killDirectly(child: ChildProcess): void {
  try {
    child.kill("SIGKILL");
  } catch {
    // It's gone already.
  }
}
