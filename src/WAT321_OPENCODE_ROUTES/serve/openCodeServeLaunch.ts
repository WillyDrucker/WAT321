import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { openCodeRoutesStateDir } from "../../engine/wat321Paths";
import { spawnCli } from "../../shared/providers/cliProcess";
import type { ServeModel } from "../../shared/providers/opencode/catalog";
import {
  forgetResolvedOpenCodeCli,
  isSupportedOpenCodeVersion,
  MIN_OPENCODE_MAJOR,
  resolveOpenCodeCli,
} from "../../shared/providers/opencode/cliResolver";
import { buildOpenCodeJson } from "../../shared/providers/opencode/configBuilder";
import type { OpenCodeServe } from "../../shared/providers/opencode/serveClient";
import { pickEphemeralPort, waitForServe, waitForServeConfig } from "./openCodeServeProbe";

/**
 * One launch of the managed `opencode serve`: find the CLI, write the
 * `opencode.json` its working directory holds, start it on a loopback
 * port the OS picks behind a password made for this launch, and wait
 * until it has loaded that config. `openCodeServeManager.ts` owns what
 * happens to the process afterwards.
 */

const OPENCODE_WORKDIR = join(openCodeRoutesStateDir(), "opencode-workdir");
const OPENCODE_CONFIG_PATH = join(OPENCODE_WORKDIR, "opencode.json");
/** How long a fresh spawn may take to answer its info route. */
const READY_TIMEOUT_MS = 10_000;
/** How long a server may take to load `opencode.json`. */
export const CONFIG_TIMEOUT_MS = 10_000;
const INSTALL_HINT = "from https://opencode.ai";

/** What `opencode.json` is built from. */
export interface ServeConfigInputs {
  /** llama-server base URL, empty when the user runs no local LLM. */
  localEndpoint: string;
  /** The window llama-server reports, null when it did not answer. */
  localContextWindow: number | null;
}

/** False when `opencode.json` could not be replaced. The server would
 * then load whatever an earlier write left there. */
export function writeServeConfig(config: ServeConfigInputs): boolean {
  try {
    mkdirSync(OPENCODE_WORKDIR, { recursive: true });
  } catch {
    return false;
  }
  return writeFileAtomic(
    OPENCODE_CONFIG_PATH,
    buildOpenCodeJson({ endpoint: config.localEndpoint, contextWindow: config.localContextWindow })
  );
}

interface LaunchOptions {
  /** The user's OpenCode API key, empty for none. It rides the process
   * environment, so it never reaches a file. */
  apiKey: string;
  /** Probe for the CLI again instead of trusting the cached answer,
   * which after a failure may predate an install or an update. */
  refreshCli: boolean;
  /** Handed the child the moment it exists, before any wait, so the
   * caller can kill it and hear it exit while the launch is waiting. */
  onSpawned(proc: ChildProcess): void;
  /** False once the caller has given up on the launch, before the
   * spawn or after it. */
  alive(): boolean;
}

/** A ready server and its model list, or why there is none, worded for
 * the user. A launch the caller gave up on resolves `abandoned`. */
type ServeLaunch =
  | { state: "ready"; serve: OpenCodeServe; models: ServeModel[]; description: string }
  | { state: "failed"; reason: string }
  | { state: "abandoned" };

export async function launchOpenCodeServe(
  config: ServeConfigInputs,
  options: LaunchOptions
): Promise<ServeLaunch> {
  const failed = (reason: string): ServeLaunch => ({ state: "failed", reason });

  if (options.refreshCli) forgetResolvedOpenCodeCli();
  const resolved = await resolveOpenCodeCli();
  if (resolved === null) {
    return failed(`The opencode CLI is not on PATH. Install OpenCode ${MIN_OPENCODE_MAJOR} or newer ${INSTALL_HINT}`);
  }
  if (!isSupportedOpenCodeVersion(resolved.version)) {
    return failed(
      `OpenCode ${MIN_OPENCODE_MAJOR} or newer is needed and ${resolved.version} is installed. Update it ${INSTALL_HINT}`
    );
  }

  if (!options.alive()) return { state: "abandoned" };

  if (!writeServeConfig(config)) {
    return failed("WAT321 could not write the config file for opencode serve.");
  }
  const port = await pickEphemeralPort();
  // No await sits between this check and the spawn, so a launch given
  // up on never leaves a child nobody will stop.
  if (!options.alive()) return { state: "abandoned" };
  if (port === 0) return failed("No free port for opencode serve.");

  const serve: OpenCodeServe = {
    url: `http://127.0.0.1:${port}`,
    password: randomBytes(24).toString("base64url"),
  };
  const env: NodeJS.ProcessEnv = { ...process.env, OPENCODE_PASSWORD: serve.password };
  // The older spelling would compete with the password set above.
  delete env.OPENCODE_SERVER_PASSWORD;
  if (options.apiKey.length > 0) env.OPENCODE_API_KEY = options.apiKey;

  let proc: ChildProcess;
  try {
    proc = spawnCli(resolved, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: OPENCODE_WORKDIR,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (err) {
    return failed(`opencode serve did not start: ${err instanceof Error ? err.message : String(err)}`);
  }
  // The server prints nothing WAT321 acts on. Drained so a full pipe
  // never stalls it.
  proc.stdout?.resume();
  proc.stderr?.resume();
  options.onSpawned(proc);

  const readiness = await waitForServe(serve, READY_TIMEOUT_MS, options.alive);
  if (!options.alive()) return { state: "abandoned" };
  if (readiness.state === "unsupported") {
    return failed(
      `The opencode on PATH does not speak the OpenCode ${MIN_OPENCODE_MAJOR} API. Update it ${INSTALL_HINT}`
    );
  }
  if (readiness.state === "silent") {
    return failed(`opencode serve did not answer within ${READY_TIMEOUT_MS / 1000}s.`);
  }
  const models = await waitForServeConfig(
    serve,
    config.localEndpoint.length > 0,
    CONFIG_TIMEOUT_MS,
    options.alive
  );
  if (!options.alive()) return { state: "abandoned" };
  if (models === null) return failed("opencode serve did not load the WAT321 config.");
  return {
    state: "ready",
    serve,
    models,
    description: `opencode serve ${readiness.version} at ${serve.url} (${resolved.command})`,
  };
}
