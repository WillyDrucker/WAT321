import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { join } from "node:path";

/**
 * Launching and stopping a resolved CLI. On Windows an npm-installed
 * CLI is a `.cmd` shim only a shell can run, and a shell costs two
 * things a direct spawn gives for free: Node hands it arguments
 * unescaped, and killing the child stops the shell while the real
 * program lives on. Both are handled here so no caller spawns a CLI on
 * its own. Pure Node, importable outside the extension host.
 */

export interface LaunchableCli {
  /** What to run: an absolute path, or a bare name the OS finds on PATH. */
  command: string;
  /** True for a Windows `.cmd` or `.bat` shim, which only a shell runs. */
  needsShell: boolean;
}

/** One word of a command line as cmd.exe hands it on unchanged. Inside
 * double quotes cmd still expands percent signs and exclamation marks,
 * and a quote would end the quoting, so a word holding one is refused. */
function quoteForWindowsShell(word: string): string {
  if (/^[A-Za-z0-9_.:\\/@+-]+$/.test(word)) return word;
  if (/["%!\r\n]/.test(word)) {
    throw new Error("the command line holds a character the Windows shell would rewrite");
  }
  // A trailing backslash would escape the closing quote for the program.
  return `"${word.replace(/\\+$/, (run) => run + run)}"`;
}

/** Spawn `cli` with `args`. A shim goes to the shell as one quoted
 * command line, anything else spawns directly. Throws when a word
 * cannot be passed through the shell safely. */
export function spawnCli(
  cli: LaunchableCli,
  args: readonly string[],
  options: SpawnOptions
): ChildProcess {
  if (!cli.needsShell) return spawn(cli.command, [...args], { ...options, shell: false });
  const commandLine = [cli.command, ...args].map(quoteForWindowsShell).join(" ");
  return spawn(commandLine, { ...options, shell: true });
}

/** Force a CLI child and everything it started to end. On Windows the
 * direct child may be only the shell, so the tree is ended by pid from
 * a separate process that outlives a closing extension host, and the
 * child gets SIGKILL too if that process fails to start or exits with
 * an error. Constraint: elsewhere only the child gets SIGKILL, and
 * anything it started lives on. */
export function killCliProcessTree(child: ChildProcess): void {
  const killDirectly = (): void => {
    try {
      child.kill("SIGKILL");
    } catch {
      // best-effort
    }
  };
  if (process.platform !== "win32" || child.pid === undefined) {
    killDirectly();
    return;
  }
  try {
    // Named in full so a `taskkill` in the working directory never runs.
    const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    const killer = spawn(taskkill, ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    killer.on("error", killDirectly);
    killer.on("exit", (code) => {
      if (code !== 0) killDirectly();
    });
    killer.unref();
  } catch {
    killDirectly();
  }
}
