import type { ChildProcess } from "node:child_process";
import { errorText } from "../../engine/errorText";
import type { OutputChannelLogger } from "../../engine/outputChannelLogger";
import { killCliProcessTree, killCliProcessTreeAndWait } from "../../shared/providers/cliProcess";
import {
  cloudRoutesFromModels,
  LOCAL_PROVIDER_ID,
  type RouteEntry,
  type ServeModel,
} from "../../shared/providers/opencode/catalog";
import { listServeModels, reloadServeConfig, type OpenCodeServe } from "../../shared/providers/opencode/serveClient";
import {
  CONFIG_TIMEOUT_MS,
  launchOpenCodeServe,
  writeServeConfig,
  type ServeConfigInputs,
} from "./openCodeServeLaunch";
import { waitForServeConfig } from "./openCodeServeProbe";
import { createServeReconcileQueue } from "./serveReconcileQueue";

/** A server that ends sooner than this counts as one that failed to start. */
const STABLE_UPTIME_MS = 60_000;
/** How long such a start isn't tried again with the same inputs, or it would go on without end. */
const RELAUNCH_HOLD_OFF_MS = 120_000;
/** FRICTION: OpenCode ends at once while another one has its database open, such as the last server on its way
 * out. A moment later it starts. */
const SECOND_TRY_MS = 1_000;

interface OpenCodeServeInputs extends ServeConfigInputs {
  enabled: boolean;
  /** The user's OpenCode API key, or an empty one. */
  apiKey: string;
}

export interface OpenCodeServeState {
  /** The server that's ready, or null. */
  serve: OpenCodeServe | null;
  /** The models OpenCode offers in the cloud, as the server listed them last. */
  cloudRoutes: RouteEntry[];
  /** The local model the ready server knows. */
  localEndpoint: string;
  localContextWindow: number | null;
  /** Why there's no server, in words for the user. Empty while there is one, or while nobody wants one. */
  issue: string;
}

const NO_LOCAL_MODEL: ServeConfigInputs = { localEndpoint: "", localContextWindow: null };

/**
 * This window's own `opencode serve`: starts it, tells it of a new config, starts it again and ends it. A new
 * config is loaded while it runs. Only a new API key needs another start, since it goes into the environment.
 */
export class OpenCodeServeManager {
  private child: ChildProcess | null = null;
  private serve: OpenCodeServe | null = null;
  private readySince = 0;
  private cloudRoutes: RouteEntry[] = [];
  private issue = "";
  private config = NO_LOCAL_MODEL;
  private apiKey = "";
  /** The inputs of a start that failed, and when they may be tried again. */
  private heldBack = { inputs: "", until: 0 };
  /** Counts the stops. Whatever was on its way at one ends right there. */
  private stops = 0;
  private isDisposed = false;
  private readonly listeners = new Set<() => void>();
  private readonly queue = createServeReconcileQueue<OpenCodeServeInputs>((inputs) => this.reconcileAndTell(inputs));

  constructor(private readonly logger: Pick<OutputChannelLogger, "info" | "warn" | "error">) {}

  /** Has the server run with these inputs, or not at all. It resolves once they, or newer ones, hold. */
  reconcile(inputs: OpenCodeServeInputs): Promise<void> {
    return this.isDisposed ? Promise.resolve() : this.queue.submit(inputs);
  }

  getState(): OpenCodeServeState {
    const config = this.serve === null ? NO_LOCAL_MODEL : this.config;
    return { serve: this.serve, cloudRoutes: this.cloudRoutes, ...config, issue: this.issue };
  }

  onStateChanged(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => void this.listeners.delete(listener) };
  }

  stop(): void {
    this.queue.dropWaiting();
    this.stops++;
    this.turnOff();
  }

  dispose(): void {
    this.isDisposed = true;
    this.listeners.clear();
    this.stop();
  }

  private async reconcileAndTell(inputs: OpenCodeServeInputs): Promise<void> {
    const before = JSON.stringify(this.getState());
    try {
      await this.reconcileNow(inputs);
    } catch (error) {
      this.logger.error(`opencode serve couldn't be brought up to date: ${errorText(error)}`);
    }
    if (JSON.stringify(this.getState()) !== before) this.tell();
  }

  private async reconcileNow(inputs: OpenCodeServeInputs): Promise<void> {
    if (!inputs.enabled) return this.turnOff();
    if (this.serve !== null && inputs.apiKey === this.apiKey) {
      if (await this.updateRunning(this.serve, inputs)) return;
      this.logger.warn("opencode serve didn't take its new config, so it starts again");
    }
    const { heldBack } = this;
    if (this.child === null && JSON.stringify(inputs) === heldBack.inputs && Date.now() < heldBack.until) return;
    this.kill();
    const { stops } = this;
    if ((await this.start(inputs)) !== "ended") return;
    await new Promise((done) => setTimeout(done, SECOND_TRY_MS));
    if (this.stops === stops) await this.start(inputs);
  }

  /** Brings a server up to date that has the right key. False when only a new start helps. */
  private async updateRunning(
    serve: OpenCodeServe,
    { localEndpoint, localContextWindow }: OpenCodeServeInputs
  ): Promise<boolean> {
    const { stops } = this;
    const config = { localEndpoint, localContextWindow };
    if (JSON.stringify(config) === JSON.stringify(this.config)) {
      const models = await listServeModels(serve);
      if (this.stops === stops) this.adoptCloudRoutes(models);
      return true;
    }
    if (!writeServeConfig(config)) {
      this.logger.warn("opencode.json couldn't be written, so opencode serve keeps its config until the next try");
      return true;
    }
    const isLoading = await reloadServeConfig(serve);
    if (this.stops !== stops) return true;
    const models = isLoading ? await waitForServeConfig(serve, localEndpoint !== "", CONFIG_TIMEOUT_MS) : null;
    if (this.stops !== stops) return true;
    if (models === null) return false;
    this.adopt(models, config);
    this.logger.info("opencode serve loaded its new config");
    return true;
  }

  /** `ended` when the process went away by itself before it was ready. */
  private async start(inputs: OpenCodeServeInputs): Promise<"ended" | "settled"> {
    const { localEndpoint, localContextWindow, apiKey } = inputs;
    const { stops } = this;
    const config = { localEndpoint, localContextWindow };
    let own: ChildProcess | null = null;
    // Before there's a process only a stop ends it, and after that the end of the process as well.
    const isAlive = (): boolean => this.stops === stops && this.child === own;
    const launch = await launchOpenCodeServe(config, {
      apiKey,
      refreshCli: this.issue !== "",
      onSpawned: (child) => {
        this.child = own = child;
        this.watch(child, inputs);
      },
      isAlive,
    });
    if (launch.state === "abandoned" || !isAlive()) return this.stops === stops ? "ended" : "settled";
    if (launch.state === "failed") {
      this.logger.warn(launch.reason);
      this.kill();
      this.issue = launch.reason;
      this.holdBack(inputs);
      return "settled";
    }
    this.adopt(launch.models, config);
    this.serve = launch.serve;
    this.apiKey = apiKey;
    this.readySince = Date.now();
    this.issue = "";
    this.logger.info(`${launch.description} is ready`);
    return "settled";
  }

  /** Notices when the process ends without anybody asking for it. */
  private watch(child: ChildProcess, inputs: OpenCodeServeInputs): void {
    const onGone = (how: string): void => {
      this.logger.info(`opencode serve ${how}`);
      if (this.child !== child) return;
      if (this.serve === null || Date.now() - this.readySince < STABLE_UPTIME_MS) this.holdBack(inputs);
      this.child = this.serve = null;
      this.issue = "opencode serve stopped unexpectedly.";
      // Otherwise the reconcile that's running tells it at its end.
      if (!this.queue.isRunning()) this.tell();
    };
    child.on("error", (error) => onGone(`failed: ${error.message}`));
    child.on("exit", (code) => onGone(`ended with code ${code}`));
  }

  private adopt(models: readonly ServeModel[], config: ServeConfigInputs): void {
    this.config = config;
    this.adoptCloudRoutes(models);
    // With another window OpenCode would compact a local session too late or too soon.
    const window = models.find(({ providerID }) => providerID === LOCAL_PROVIDER_ID)?.limit.context;
    const { localContextWindow } = config;
    if (window === undefined || localContextWindow === null || window === localContextWindow) return;
    this.logger.warn(`opencode serve gives the local model ${window} tokens, and llama-server has ${localContextWindow}`);
  }

  /** Without internet the server lists none, and then the ones known before stay. */
  private adoptCloudRoutes(models: readonly ServeModel[]): void {
    const routes = cloudRoutesFromModels(models);
    if (routes.length > 0) this.cloudRoutes = routes;
  }

  private holdBack(inputs: OpenCodeServeInputs): void {
    this.heldBack = { inputs: JSON.stringify(inputs), until: Date.now() + RELAUNCH_HOLD_OFF_MS };
  }

  private turnOff(): void {
    this.kill();
    this.issue = "";
    this.heldBack = { inputs: "", until: 0 };
  }

  /** At once, since the server has nothing to save. */
  private kill(): void {
    const { child } = this;
    this.child = this.serve = null;
    if (child === null) return;
    if (this.isDisposed) killCliProcessTreeAndWait(child);
    else killCliProcessTree(child);
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }
}
