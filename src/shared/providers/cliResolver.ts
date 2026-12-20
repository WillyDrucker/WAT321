import { accessSync, constants as fsConstants, existsSync, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, join } from "node:path";
import * as vscode from "vscode";
import { killCliProcessTree, spawnCli, type LaunchableCli } from "./cliProcess";

/**
 * Finds a provider's CLI by running `<command> --version` on up to two
 * candidates: the binary a VS Code extension bundles, and the command
 * on PATH. The bundled one wins by default. A spec that supplies
 * `compareVersions` has both probed and the newer one wins, which Codex
 * needs: a stale extension can bundle a Codex well behind the user's
 * own, and the older binary knows fewer models.
 */

export interface ResolvedCli extends LaunchableCli {
  /** Which candidate won, for logs and hints. */
  source: "path" | "extension-bundled";
  /** The first line of `<command> --version`, such as
   * `codex-cli 0.144.1`, or "" when it printed nothing. Callers key
   * caches on it, so a binary upgraded in place invalidates them. */
  version: string;
  /** Why the other candidate lost when it is installed but did not
   * run, such as a PATH install missing its platform binary. Filled
   * only when both are probed. Worth a log line: the binary that runs
   * in its place may know fewer models. */
  passedOver?: string;
}

/** A `--version` probe's answer. `failure` is null when the binary was
 * not found at all, an expected state rather than a fault. */
type Probe = { version: string } | { version: null; failure: string | null };

/** One candidate's outcome, with the failure for the passed-over note. */
interface TierProbe {
  cli: ResolvedCli | null;
  failure: string | null;
}

/** A CLI that prints its version answers in well under a second. Past
 * this it is hung, and waiting longer would hang every caller with it. */
const VERSION_PROBE_TIMEOUT_MS = 15_000;

/** Extensions Windows runs as programs. Anything else PATHEXT names is
 * a script only a shell can start. */
const WINDOWS_PROGRAM_EXTS = new Set([".exe", ".com"]);

/** True unless the path is missing or provably a directory. */
function isFileOnDisk(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    return !statSync(path).isDirectory();
  } catch {
    return true;
  }
}

/** The file a bare command names on the Windows PATH, searched the way
 * the shell does (PATHEXT order inside each directory) minus the places
 * it would try first: the working directory and relative entries. A
 * file planted in a workspace must never be the CLI. */
function findOnWindowsPath(command: string): string | null {
  const exts = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter((ext) => ext.length > 0);
  for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, "$1");
    if (!isAbsolute(dir)) continue;
    for (const ext of exts) {
      const candidate = join(dir, `${command}${ext}`);
      if (isFileOnDisk(candidate)) return candidate;
    }
  }
  return null;
}

/** The executable a bare command names on a POSIX PATH, searched in
 * order and skipping relative entries, directories, and files without
 * the execute bit. A symlink counts by what it points at. */
function findOnPosixPath(command: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, command);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // missing, a dangling link, or not executable
    }
  }
  return null;
}

/** How to launch a bare PATH command, or null when PATH has no such
 * file. The file is named in full, so the file found is the file that
 * runs in every working directory, the probe's and the launch's alike.
 * On Windows a real program needs no shell, and a script does. */
function pathLaunch(command: string): LaunchableCli | null {
  if (process.platform !== "win32") {
    const found = findOnPosixPath(command);
    return found === null ? null : { command: found, needsShell: false };
  }
  const found = findOnWindowsPath(command);
  if (found === null) return null;
  return { command: found, needsShell: !WINDOWS_PROGRAM_EXTS.has(extname(found).toLowerCase()) };
}

/** The line of a failed probe's stderr that says what went wrong:
 * Node's `Error: ...` line ahead of its stack, else the first line. */
function failureLine(stderr: string, code: number | null): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const text = lines.find((line) => /^\w*Error:\s/.test(line)) ?? lines[0] ?? `exit code ${code}`;
  return text.length > 200 ? `${text.slice(0, 197)}...` : text;
}

interface CliSpec {
  pathCommand: string;
  /** The extension whose bundled binary is a candidate. Null for a
   * tool whose extension bundles no CLI, as OpenCode's does not. */
  extensionId: string | null;
  bundledRelPath: (platform: NodeJS.Platform) => string | null;
  /** Positive when `a` is newer than `b`. With it, both candidates are
   * probed and the newer one wins. Without it, the bundled binary wins
   * and PATH is probed only when there is none. */
  compareVersions?: (a: string, b: string) => number;
}

/** Runs `<cli> --version` and resolves its first stdout line, or why it
 * did not answer. Never rejects and never waits past the timeout. */
function probeVersion(cli: LaunchableCli): Promise<Probe> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let child: ReturnType<typeof spawnCli>;
    try {
      child = spawnCli(cli, ["--version"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      resolve({ version: null, failure: e instanceof Error ? e.message : String(e) });
      return;
    }
    const timer = setTimeout(() => {
      killCliProcessTree(child);
      resolve({ version: null, failure: "no answer to --version" });
    }, VERSION_PROBE_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (err.length < 8192) err += chunk.toString();
    });
    child.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({ version: null, failure: e.code === "ENOENT" ? null : e.message });
    });
    // `close`, not `exit`: the last of stdout can arrive after the exit.
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ version: out.split("\n")[0]?.trim() ?? "" });
      resolve({ version: null, failure: failureLine(err, code) });
    });
  });
}

/** Probes the binary the spec's extension bundles. No CLI when the
 * extension is absent, has no binary for this platform, or ships one
 * that cannot run here, as a hand-copied extension folder for another
 * architecture does. */
async function probeBundled(spec: CliSpec): Promise<TierProbe> {
  if (spec.extensionId === null) return { cli: null, failure: null };
  const extension = vscode.extensions.getExtension(spec.extensionId);
  if (!extension) return { cli: null, failure: null };
  const relPath = spec.bundledRelPath(process.platform);
  if (relPath === null) return { cli: null, failure: null };
  const absolute = join(extension.extensionUri.fsPath, relPath);
  if (!existsSync(absolute)) return { cli: null, failure: null };
  const launch: LaunchableCli = { command: absolute, needsShell: false };
  const probe = await probeVersion(launch);
  if (probe.version === null) return { cli: null, failure: probe.failure };
  return {
    cli: { ...launch, source: "extension-bundled", version: probe.version },
    failure: null,
  };
}

/** Probes the spec's PATH command. A command that is not there is an
 * expected state, and one that is there and fails is a broken install. */
async function probePath(spec: CliSpec): Promise<TierProbe> {
  const launch = pathLaunch(spec.pathCommand);
  if (launch === null) return { cli: null, failure: null };
  const probe = await probeVersion(launch);
  if (probe.version === null) return { cli: null, failure: probe.failure };
  return { cli: { ...launch, source: "path", version: probe.version }, failure: null };
}

/** The winner, noting the other candidate when it is installed but
 * broken. */
function withPassedOver(
  cli: ResolvedCli | null,
  loser: TierProbe,
  loserLabel: string
): ResolvedCli | null {
  if (cli === null || loser.failure === null) return cli;
  return { ...cli, passedOver: `${loserLabel} failed to run (${loser.failure})` };
}

async function resolveCli(spec: CliSpec): Promise<ResolvedCli | null> {
  if (spec.compareVersions === undefined) {
    return (await probeBundled(spec)).cli ?? (await probePath(spec)).cli;
  }

  // Newest wins, which costs one more `--version` spawn per probe.
  const [bundled, onPath] = await Promise.all([
    probeBundled(spec),
    probePath(spec),
  ]);
  if (bundled.cli === null) {
    return withPassedOver(onPath.cli, bundled, `the ${spec.extensionId} extension's ${spec.pathCommand}`);
  }
  if (onPath.cli === null) {
    return withPassedOver(bundled.cli, onPath, `${spec.pathCommand} on PATH`);
  }
  // A tie goes to the bundled binary, the one the user's extension was
  // built and tested against.
  return spec.compareVersions(onPath.cli.version, bundled.cli.version) > 0
    ? onPath.cli
    : bundled.cli;
}

/** A provider's resolver. One probe serves every caller that asks
 * while it runs, and its answer is kept until `forget`. */
interface CliResolver {
  resolve(): Promise<ResolvedCli | null>;
  /** The kept answer: null for a failed probe, undefined before any. */
  peek(): ResolvedCli | null | undefined;
  /** Drops the answer, so the next `resolve` probes again. */
  forget(): void;
}

const resolvers: CliResolver[] = [];

export function createCliResolver(spec: CliSpec): CliResolver {
  let cached: ResolvedCli | null | undefined;
  let pending: Promise<ResolvedCli | null> | null = null;
  const resolver: CliResolver = {
    resolve() {
      if (cached !== undefined) return Promise.resolve(cached);
      if (pending === null) {
        const probe: Promise<ResolvedCli | null> = resolveCli(spec).then(
          (cli) => {
            // A probe that a `forget` overtook does not set the answer.
            if (pending === probe) {
              cached = cli;
              pending = null;
            }
            return cli;
          },
          (error: unknown) => {
            if (pending === probe) pending = null;
            throw error;
          }
        );
        pending = probe;
      }
      return pending;
    },
    peek: () => cached,
    forget() {
      cached = undefined;
      pending = null;
    },
  };
  resolvers.push(resolver);
  return resolver;
}

/** Drops every provider's answer, so a CLI installed since the last
 * probe is found without a window reload. */
export function resetCliResolverCache(): void {
  for (const resolver of resolvers) resolver.forget();
}
