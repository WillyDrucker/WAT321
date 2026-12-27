import { existsSync } from "node:fs";
import type { ProviderKey, UsageServiceDiagnostics } from "../../engine/contracts";
import type { ServiceState, StateListener } from "../../engine/serviceTypes";
import type { TransitionReason } from "../../engine/usageTransitionLog";
import { FetchCycle } from "./fetchCycle";
import { FetchFailures } from "./fetchFailures";
import { KickstartGate } from "./kickstartGate";
import { FETCH_COOLDOWN_MS, RECOVERY_CEILING_MS, STARTUP_JITTER_MS } from "./pollingTimings";
import { PollSchedule } from "./pollSchedule";
import { sharedForMs } from "./serviceStateRules";
import { isFresh, SharedUsage } from "./sharedUsage";
import { TransitionLogger } from "./transitionLogger";

const SHORTEST_START_MS = 1_000;

interface UsageServiceConfig {
  provider: ProviderKey;
  /** The CLI's folder. Without it nobody has used the CLI here. */
  homeDir: string;
  endpointUrl: string;
}

/**
 * Keeps an account's usage up to date: it waits for the CLI to be there, asks every two minutes, and knows
 * what to make of a failure. A provider says how to sign in and what's in the answer.
 */
export abstract class UsageServiceBase<TData> {
  private state: ServiceState<TData>;
  private isDisposed = false;
  private readonly listeners = new Set<StateListener<ServiceState<TData>>>();
  private readonly kickstart = new KickstartGate();
  private readonly schedule = new PollSchedule();
  private readonly shared: SharedUsage<TData>;
  private readonly log: TransitionLogger;
  private readonly failures: FetchFailures;
  private readonly fetchCycle: FetchCycle<TData>;

  constructor(private readonly config: UsageServiceConfig) {
    this.state = { status: existsSync(config.homeDir) ? "loading" : "not-connected" };
    this.shared = new SharedUsage(config.provider, (data) => this.parsePayload(data));
    this.log = new TransitionLogger(config.provider, () => ({
      kickstart: this.kickstart.getDiagnostics(),
      consecutiveColdStartAbsorbs: this.failures.getIdleRateLimits(),
      idleForMs: this.kickstart.idleForMs(),
    }));
    this.failures = new FetchFailures({
      getState: () => this.state,
      publish: (state, reason) => {
        this.setState(state, reason);
        this.shared.write(state);
      },
      showRetry: () => this.setState({ status: "loading" }, "fetch-429-strike-retry"),
      retryAfter: (ms) => this.retryAfter(ms),
      kickstart: this.kickstart,
      log: this.log,
    });
    this.fetchCycle = new FetchCycle<TData>({
      endpointUrl: config.endpointUrl,
      shared: this.shared,
      failures: this.failures,
      log: this.log,
      getState: () => this.state,
      setState: (state, reason, cacheAgeMs) => this.setState(state, reason, cacheAgeMs),
      isWaking: () => this.kickstart.isWaking(),
      retryAfter: (ms) => this.retryAfter(ms),
      authHeaders: () => this.authHeaders(),
      parsePayload: (data) => this.parsePayload(data),
    });
  }

  /** What the request carries of the CLI's sign-in, or null when there is none. */
  protected abstract authHeaders(): Record<string, string> | null;

  /** Only what's shown of an answer, or null when it's none. What another window shared goes through it too. */
  protected abstract parsePayload(data: unknown): TData | null;

  start(): void {
    if (!existsSync(this.config.homeDir)) return this.waitForCli();
    // An older reading can be another account's, and then the bars begin empty.
    const known = this.shared.readAgain();
    if (known !== null && isFresh(known)) this.setState(known.state);
    this.startPolling();
  }

  subscribe(listener: StateListener<ServiceState<TData>>): void {
    this.listeners.add(listener);
    listener(this.state);
  }

  unsubscribe(listener: StateListener<ServiceState<TData>>): void {
    this.listeners.delete(listener);
  }

  rebroadcast(): void {
    for (const listener of this.listeners) listener(this.state);
  }

  getState(): ServiceState<TData> {
    return this.state;
  }

  getDiagnostics(): UsageServiceDiagnostics {
    const limited = this.state.status === "rate-limited" ? this.state : null;
    return {
      ...this.kickstart.getDiagnostics(),
      rateLimitedAt: limited?.rateLimitedAt ?? null,
      retryAfterMs: limited?.retryAfterMs ?? null,
      consecutiveColdStartAbsorbs: this.failures.getIdleRateLimits(),
    };
  }

  setActivityProbe(probe: () => number | null): void {
    this.kickstart.setActivityProbe(probe);
  }

  resetKickstartEscalation(): void {
    this.kickstart.reset();
  }

  dispose(): void {
    this.isDisposed = true;
    this.schedule.dispose();
    this.fetchCycle.abort();
    this.listeners.clear();
  }

  private waitForCli(): void {
    this.setState({ status: "not-connected" });
    this.schedule.startDiscovery(this.config.homeDir, () => {
      this.setState({ status: "loading" }, "discovery-recovered");
      this.startPolling();
    });
  }

  private startPolling(): void {
    this.schedule.startPolling(
      this.firstPollAfterMs(),
      () => void this.refresh(),
      () => this.onMinute()
    );
  }

  private retryAfter(ms: number): void {
    this.schedule.after(ms, () => void this.refresh());
  }

  /** Once the last answer has run out, or soon without one, since the bars are empty until then. */
  private firstPollAfterMs(): number {
    const known = this.shared.read();
    const dueAt = known === null ? 0 : known.timestamp + (isFresh(known) ? sharedForMs(known.state) : FETCH_COOLDOWN_MS);
    return Math.max(SHORTEST_START_MS, dueAt - Date.now()) + Math.floor(Math.random() * STARTUP_JITTER_MS);
  }

  private async refresh(force = false): Promise<void> {
    if (this.isDisposed || this.fetchCycle.isInFlight()) return;
    if (!existsSync(this.config.homeDir)) {
      this.schedule.stop();
      this.setState({ status: "not-connected" }, "auth-dir-vanished");
      return this.waitForCli();
    }
    this.wakeIfActive();
    await this.fetchCycle.run(force);
  }

  /** What can't wait for the next poll, or that a poll wouldn't do. */
  private onMinute(): void {
    const { status } = this.state;
    if (this.wakeIfActive()) return void this.refresh();
    // The tooltip counts the minutes down.
    if (status === "rate-limited") this.rebroadcast();
    // The others ask with every poll, or have nothing to ask for.
    if (status === "ok" || status === "not-connected" || status === "no-auth" || this.fetchCycle.isInFlight()) return;
    if (Date.now() - this.fetchCycle.getLastFetchAttemptMs() < RECOVERY_CEILING_MS) return;
    this.log.log(this.state, this.state, "recovery-ceiling-hit");
    void this.refresh(true);
  }

  /** Ends a rate limit early because the user is back at work. */
  private wakeIfActive(): boolean {
    if (this.state.status !== "rate-limited" || !this.kickstart.shouldWake(this.state.rateLimitedAt)) return false;
    this.kickstart.onWake();
    this.setState({ status: "loading" }, "wake-from-park");
    return true;
  }

  /** `cacheAgeMs` is how old a state is that another window shared. */
  private setState(state: ServiceState<TData>, reason: TransitionReason | null = null, cacheAgeMs?: number): void {
    if (this.isDisposed || JSON.stringify(state) === JSON.stringify(this.state)) return;
    const before = this.state;
    this.state = state;
    this.rebroadcast();
    if (reason !== null && before.status !== state.status) this.log.log(before, state, reason, { cacheAgeMs });
  }
}
