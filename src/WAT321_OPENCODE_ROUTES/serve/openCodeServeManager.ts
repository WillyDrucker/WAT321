import type { ChildProcess } from "node:child_process";
import { killCliProcessTree } from "../../shared/providers/cliProcess";
import {
  cloudRoutesFromModels,
  LOCAL_PROVIDER_ID,
  type RouteEntry,
  type ServeModel,
} from "../../shared/providers/opencode/catalog";
import {
  listServeModels,
  reloadServeConfig,
  type OpenCodeServe,
} from "../../shared/providers/opencode/serveClient";
import {
  CONFIG_TIMEOUT_MS,
  launchOpenCodeServe,
  writeServeConfig,
  type ServeConfigInputs,
} from "./openCodeServeLaunch";
import { waitForServeConfig } from "./openCodeServeProbe";
import { createServeReconcileQueue } from "./serveReconcileQueue";

/**
 * Lifecycle of the WAT321-managed `opencode serve`, one per VS Code
 * window: when to launch it, reload its config, restart it, or stop
 * it. A config change is reloaded into the running server. Only a new
 * API key, which rides the process environment, costs a restart.
 * `openCodeServeLaunch.ts` owns the launch itself.
 */

/** A launch that fails, or dies this soon after it was ready, is not
 * tried again with the same inputs until the hold-off passes. Without
 * it a server that cannot stay up would respawn in a tight loop. */
const STABLE_UPTIME_MS = 60_000;
const RELAUNCH_HOLD_OFF_MS = 120_000;

interface OpenCodeServeInputs extends ServeConfigInputs {
  enabled: boolean;
  /** The user's OpenCode API key, empty for none. */
  apiKey: string;
}

export interface OpenCodeServeState {
  /** The ready server, null while there is none. */
  serve: OpenCodeServe | null;
  /** Cloud routes from the server's own model list. Empty until a list
   * names some, and kept across a restart once one has. */
  cloudRoutes: RouteEntry[];
  /** The local endpoint and window the ready server's config declares,
   * empty and null while there is no server. */
  localEndpoint: string;
  localContextWindow: number | null;
  /** Why there is no server, worded for the user. Empty while one is
   * ready or OpenCode is disabled. */
  issue: string;
}

interface OpenCodeServeLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

interface OpenCodeServeManager {
  /** Bring the server in line with `inputs`: launch, reload its config,
   * restart, or stop. Overlapping calls queue so the newest inputs win,
   * and each resolves once its inputs, or newer ones, took effect. */
  reconcile(inputs: OpenCodeServeInputs): Promise<void>;
  getState(): OpenCodeServeState;
  /** Fires after every change to `getState()`, a crash exit included. */
  onStateChanged(listener: () => void): { dispose(): void };
  /** Stop the server and drop a queued reconcile. The next one starts
   * it again. Synchronous, like `dispose`. */
  stop(): void;
  /** Stop the server for good. Synchronous so a closing window gets it
   * done, and nothing reconciled afterwards starts one. */
  dispose(): void;
}

function configOf(inputs: OpenCodeServeInputs): ServeConfigInputs {
  return { localEndpoint: inputs.localEndpoint, localContextWindow: inputs.localContextWindow };
}

export function createOpenCodeServeManager(logger: OpenCodeServeLogger): OpenCodeServeManager {
  let child: ChildProcess | null = null;
  let serve: OpenCodeServe | null = null;
  let readySince = 0;
  let cloudRoutes: RouteEntry[] = [];
  let issue = "";
  let appliedConfig: ServeConfigInputs = { localEndpoint: "", localContextWindow: null };
  let appliedApiKey = "";
  /** The inputs a hold-off applies to, and when it ends. */
  let heldInputs = "";
  let holdOffUntil = 0;
  /** Counts kills. A launch that began before one must not adopt the
   * child it goes on to spawn. */
  let killCount = 0;
  /** Counts stops. A run a stop overtook ends where it is, so it never
   * restarts a server that was told to stop. */
  let stopCount = 0;
  let disposed = false;
  const listeners = new Set<() => void>();

  const snapshot = (): string =>
    JSON.stringify([serve, cloudRoutes, appliedConfig.localEndpoint, appliedConfig.localContextWindow, issue]);

  const notify = (): void => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // a listener's failure is its own
      }
    }
  };

  /** Take a model list into state. A list with no cloud models, as an
   * offline machine gets, leaves the routes already known in place. */
  const adoptCloudRoutes = (models: readonly ServeModel[]): void => {
    const listed = cloudRoutesFromModels(models);
    if (listed.length > 0) cloudRoutes = listed;
  };

  /** Say so when the server did not take the local window as written:
   * it would then compact local sessions against the wrong size. */
  const checkLocalWindow = (models: readonly ServeModel[], config: ServeConfigInputs): void => {
    const local = models.find((m) => m.providerID === LOCAL_PROVIDER_ID);
    if (!local || config.localContextWindow === null) return;
    if (local.limit.context === config.localContextWindow) return;
    logger.warn(
      `opencode serve lists the local model at ${local.limit.context} tokens, not the ${config.localContextWindow} llama-server reports`
    );
  };

  const holdOff = (inputs: OpenCodeServeInputs): void => {
    heldInputs = JSON.stringify(inputs);
    holdOffUntil = Date.now() + RELAUNCH_HOLD_OFF_MS;
  };

  /** Kill the server. Nothing on disk needs flushing, so there is no
   * grace period: the kill has to be on its way before a closing
   * extension host stops running code. */
  const kill = (): void => {
    killCount++;
    const handle = child;
    child = null;
    serve = null;
    if (handle !== null) killCliProcessTree(handle);
  };

  /** Follow a child to its end. An exit nobody asked for clears the
   * state, and one that comes too early holds off the next launch. */
  const watch = (proc: ChildProcess, inputs: OpenCodeServeInputs): void => {
    const onGone = (detail: string): void => {
      logger.info(`opencode serve ${detail}`);
      if (child !== proc) return;
      if (serve === null || Date.now() - readySince < STABLE_UPTIME_MS) holdOff(inputs);
      child = null;
      serve = null;
      issue = "opencode serve stopped unexpectedly.";
      // A run in progress reports the change itself when it settles.
      if (!queue.isRunning()) notify();
    };
    proc.on("error", (err) => onGone(`failed: ${err.message}`));
    proc.on("exit", (code) => onGone(`exited with code ${code}`));
  };

  const start = async (inputs: OpenCodeServeInputs): Promise<void> => {
    const config = configOf(inputs);
    const launchedAt = killCount;
    let proc: ChildProcess | null = null;
    // Before the spawn a kill ends the launch, after it a new child.
    const alive = (): boolean => killCount === launchedAt && child === proc;
    const launch = await launchOpenCodeServe(config, {
      apiKey: inputs.apiKey,
      refreshCli: issue.length > 0,
      onSpawned: (spawned) => {
        proc = spawned;
        child = spawned;
        watch(spawned, inputs);
      },
      alive,
    });
    // Stopped or gone while the launch waited: the state is already set.
    if (launch.state === "abandoned" || !alive()) return;
    if (launch.state === "failed") {
      logger.warn(launch.reason);
      kill();
      issue = launch.reason;
      holdOff(inputs);
      return;
    }
    checkLocalWindow(launch.models, config);
    adoptCloudRoutes(launch.models);
    serve = launch.serve;
    readySince = Date.now();
    issue = "";
    heldInputs = "";
    appliedConfig = config;
    appliedApiKey = inputs.apiKey;
    logger.info(`${launch.description} is ready`);
  };

  /** Rewrite `opencode.json` and have the running server load it.
   * Sessions in flight carry on. `refused` when the server would not
   * load it, which leaves a restart as the way through. `unwritten`
   * when the file could not be replaced: the server keeps its config.
   * `stopped` when a stop came while it waited. */
  const reload = async (
    running: OpenCodeServe,
    config: ServeConfigInputs,
    stopped: () => boolean
  ): Promise<"applied" | "refused" | "unwritten" | "stopped"> => {
    if (!writeServeConfig(config)) return "unwritten";
    const accepted = await reloadServeConfig(running);
    if (stopped()) return "stopped";
    if (!accepted) return "refused";
    const models = await waitForServeConfig(running, config.localEndpoint.length > 0, CONFIG_TIMEOUT_MS);
    if (stopped()) return "stopped";
    if (models === null) return "refused";
    checkLocalWindow(models, config);
    adoptCloudRoutes(models);
    appliedConfig = config;
    logger.info("opencode serve reloaded its config");
    return "applied";
  };

  const run = async (inputs: OpenCodeServeInputs): Promise<void> => {
    const stops = stopCount;
    const stopped = (): boolean => stopCount !== stops;
    if (!inputs.enabled) {
      kill();
      issue = "";
      heldInputs = "";
      return;
    }
    if (child !== null && serve !== null && inputs.apiKey === appliedApiKey) {
      const config = configOf(inputs);
      const configChanged =
        config.localEndpoint !== appliedConfig.localEndpoint ||
        config.localContextWindow !== appliedConfig.localContextWindow;
      if (!configChanged) {
        const models = await listServeModels(serve);
        if (!stopped()) adoptCloudRoutes(models);
        return;
      }
      const reloaded = await reload(serve, config, stopped);
      if (reloaded === "applied" || reloaded === "stopped") return;
      if (reloaded === "unwritten") {
        // Not recorded as applied, so the next reconcile tries again.
        logger.warn("opencode.json could not be written, so opencode serve keeps its prior config");
        return;
      }
      logger.warn("opencode serve did not reload its config, restarting it");
    }
    if (child === null && JSON.stringify(inputs) === heldInputs && Date.now() < holdOffUntil) return;
    kill();
    await start(inputs);
  };

  const queue = createServeReconcileQueue<OpenCodeServeInputs>(async (inputs) => {
    const before = snapshot();
    try {
      await run(inputs);
    } catch (err) {
      logger.error(`opencode serve reconcile failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (snapshot() !== before) notify();
  });

  const stop = (): void => {
    queue.dropWaiting();
    stopCount++;
    kill();
    issue = "";
    heldInputs = "";
  };

  return {
    reconcile: (inputs) => (disposed ? Promise.resolve() : queue.submit(inputs)),
    getState: () => ({
      serve,
      cloudRoutes,
      localEndpoint: serve === null ? "" : appliedConfig.localEndpoint,
      localContextWindow: serve === null ? null : appliedConfig.localContextWindow,
      issue,
    }),
    onStateChanged(listener) {
      listeners.add(listener);
      return { dispose: () => void listeners.delete(listener) };
    },
    stop,
    dispose(): void {
      disposed = true;
      listeners.clear();
      stop();
    },
  };
}
