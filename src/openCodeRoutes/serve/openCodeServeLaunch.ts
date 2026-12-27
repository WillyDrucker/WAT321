import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { errorText } from "../../engine/errorText";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { openCodeRoutesStateDir } from "../../engine/openWorkspace";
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

/** The server runs in this folder, so it finds its config there. */
const WORKDIR = join(openCodeRoutesStateDir(), "opencode-workdir");
/** How long a new server may take to answer at all. */
const READY_TIMEOUT_MS = 10_000;
/** How long one may take to load its config. */
export const CONFIG_TIMEOUT_MS = 10_000;
const INSTALL_HINT = "from https://opencode.ai";

export interface ServeConfigInputs {
  /** Where llama-server is, or empty without a local model. */
  localEndpoint: string;
  /** What it says of its context window, or null when it says nothing. */
  localContextWindow: number | null;
}

/** False when it couldn't be written, and the server would load what's there from before. */
export function writeServeConfig({ localEndpoint, localContextWindow }: ServeConfigInputs): boolean {
  try {
    mkdirSync(WORKDIR, { recursive: true });
  } catch {
    return false;
  }
  const config = buildOpenCodeJson({ endpoint: localEndpoint, contextWindow: localContextWindow });
  return writeFileAtomic(join(WORKDIR, "opencode.json"), config);
}

interface LaunchOptions {
  apiKey: string;
  /** Looks for the program again. After a failure it may have been installed or updated. */
  refreshCli: boolean;
  /** Gets the process as soon as there is one, so it can be ended while it still starts. */
  onSpawned: (child: ChildProcess) => void;
  /** False once nobody wants the server any more. */
  isAlive: () => boolean;
}

type ServeLaunch =
  | { state: "ready"; serve: OpenCodeServe; models: ServeModel[]; description: string }
  /** The reason is for the user. */
  | { state: "failed"; reason: string }
  | { state: "abandoned" };

/** Starts an `opencode serve` that only this computer reaches, with a password of its own, and waits until it
 * has loaded its config. */
export async function launchOpenCodeServe(config: ServeConfigInputs, options: LaunchOptions): Promise<ServeLaunch> {
  const failed = (reason: string): ServeLaunch => ({ state: "failed", reason });
  const { isAlive } = options;

  if (options.refreshCli) forgetResolvedOpenCodeCli();
  const cli = await resolveOpenCodeCli();
  if (cli === null) {
    return failed(`The opencode CLI is not on PATH. Install OpenCode ${MIN_OPENCODE_MAJOR} or newer ${INSTALL_HINT}`);
  }
  if (!isSupportedOpenCodeVersion(cli.version)) {
    return failed(
      `OpenCode ${MIN_OPENCODE_MAJOR} or newer is needed and ${cli.version} is installed. Update it ${INSTALL_HINT}`
    );
  }
  if (!isAlive()) return { state: "abandoned" };
  if (!writeServeConfig(config)) return failed("WAT321 could not write the config file for opencode serve.");
  const port = await pickEphemeralPort();
  // Nothing is waited for between this and the start, or a process could stay behind that nobody knows.
  if (!isAlive()) return { state: "abandoned" };
  if (port === 0) return failed("No free port for opencode serve.");

  const serve = { url: `http://127.0.0.1:${port}`, password: randomBytes(24).toString("base64url") };
  try {
    const child = spawnCli(cli, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: WORKDIR,
      env: environmentFor(serve, options.apiKey),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    // Its output is of no use here, but a full pipe would stop it.
    child.stdout?.resume();
    child.stderr?.resume();
    options.onSpawned(child);
  } catch (error) {
    return failed(`opencode serve did not start: ${errorText(error)}`);
  }

  const readiness = await waitForServe(serve, READY_TIMEOUT_MS, isAlive);
  if (!isAlive()) return { state: "abandoned" };
  if (readiness.state === "silent") {
    return failed(`opencode serve did not answer within ${READY_TIMEOUT_MS / 1_000}s.`);
  }
  if (readiness.state === "unsupported") {
    return failed(
      `The opencode on PATH does not speak the OpenCode ${MIN_OPENCODE_MAJOR} API. Update it ${INSTALL_HINT}`
    );
  }
  const models = await waitForServeConfig(serve, config.localEndpoint !== "", CONFIG_TIMEOUT_MS, isAlive);
  if (!isAlive()) return { state: "abandoned" };
  if (models === null) return failed("opencode serve did not load the WAT321 config.");
  return {
    state: "ready",
    serve,
    models,
    description: `opencode serve ${readiness.version} at ${serve.url} (${cli.command})`,
  };
}

/** The password and the key go through the environment, so neither is ever in a file. */
function environmentFor(serve: OpenCodeServe, apiKey: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...process.env, OPENCODE_PASSWORD: serve.password };
  // Its older name, which could hold another one.
  delete environment.OPENCODE_SERVER_PASSWORD;
  if (apiKey !== "") environment.OPENCODE_API_KEY = apiKey;
  return environment;
}
