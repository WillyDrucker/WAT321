import { accessSync, constants as fsConstants, existsSync, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, join } from "node:path";
import * as vscode from "vscode";
import { errorText } from "../../engine/errorText";
import { killCliProcessTree, spawnCli, type LaunchableCli } from "./cliProcess";

/**
 * Finds a provider's CLI: the one that its extension for VS Code brings along, or the one on the PATH. The
 * extension's comes first, unless the versions are compared and the newer one wins. Each is asked for its
 * version, so one that's broken doesn't count.
 */

export interface ResolvedCli extends LaunchableCli {
  source: "path" | "extension-bundled";
  /** What it prints for its version, or nothing. It tells an updated one from the one before. */
  version: string;
  /** Why the other one lost, when it's there and didn't run. The one that runs may know fewer models, so the
   * log says it. */
  passedOver?: string;
}

/** `failure` is null when there's none, which is no fault. */
type Probe = { version: string } | { version: null; failure: string | null };

interface TierProbe {
  cli: ResolvedCli | null;
  failure: string | null;
}

/** It takes well under a second. One that hangs would hold up everybody who asks. */
const VERSION_PROBE_TIMEOUT_MS = 15_000;

/** Everything else on Windows needs a shell. */
const WINDOWS_PROGRAM_EXTS = new Set([".exe", ".com"]);

/** True for one that's there and may not be looked at. */
function isFileOnDisk(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    return !statSync(path).isDirectory();
  } catch {
    return true;
  }
}

/** Searches the way the shell does, but only in full paths. The shell would first look in the folder it's in,
 * and a file somebody put into a project must never be the CLI. */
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

/** The same for macOS and Linux, where a file also has to be marked as a program. A link counts by what it
 * leads to. */
function findOnPosixPath(command: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, command);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // It's not there, or no program.
    }
  }
  return null;
}

/** The full path, so what was found is what runs, whatever folder it runs in. */
function pathLaunch(command: string): LaunchableCli | null {
  if (process.platform !== "win32") {
    const found = findOnPosixPath(command);
    return found === null ? null : { command: found, needsShell: false };
  }
  const found = findOnWindowsPath(command);
  if (found === null) return null;
  return { command: found, needsShell: !WINDOWS_PROGRAM_EXTS.has(extname(found).toLowerCase()) };
}

/** The line that says what went wrong. In an error of Node's it comes before the stack. */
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
  /** Null when the extension brings none along, as OpenCode's doesn't. */
  extensionId: string | null;
  bundledRelPath: (platform: NodeJS.Platform) => string | null;
  /** Positive when `a` is newer. Only with this are both asked. */
  compareVersions?: (a: string, b: string) => number;
}

/** Never throws, and never waits longer than the limit. */
function probeVersion(cli: LaunchableCli): Promise<Probe> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let child: ReturnType<typeof spawnCli>;
    try {
      child = spawnCli(cli, ["--version"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      resolve({ version: null, failure: errorText(e) });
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
    // The last output can come after the exit.
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ version: out.split("\n")[0]?.trim() ?? "" });
      resolve({ version: null, failure: failureLine(err, code) });
    });
  });
}

/** None when the extension isn't there, has none for this system, or was copied over from another kind of PC. */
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

async function probePath(spec: CliSpec): Promise<TierProbe> {
  const launch = pathLaunch(spec.pathCommand);
  if (launch === null) return { cli: null, failure: null };
  const probe = await probeVersion(launch);
  if (probe.version === null) return { cli: null, failure: probe.failure };
  return { cli: { ...launch, source: "path", version: probe.version }, failure: null };
}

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
  // With the same version it's the extension's, which it was tested with.
  return spec.compareVersions(onPath.cli.version, bundled.cli.version) > 0
    ? onPath.cli
    : bundled.cli;
}

/** One look answers everybody who asks meanwhile, and its answer is kept. */
interface CliResolver {
  resolve: () => Promise<ResolvedCli | null>;
  /** Null when there's none, and undefined while nobody has looked. */
  peek: () => ResolvedCli | null | undefined;
  /** The next one who asks starts a new look. */
  forget: () => void;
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
            // One that was told to forget meanwhile keeps nothing.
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

/** For a CLI that was just installed. */
export function resetCliResolverCache(): void {
  for (const resolver of resolvers) resolver.forget();
}
