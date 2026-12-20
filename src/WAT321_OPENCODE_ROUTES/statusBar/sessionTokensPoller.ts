import { readOpenCodeDispatchHeartbeat } from "../../shared/bridge/openCodeDispatchHeartbeat";
import {
  findRoutesInstance,
  managedServeOf,
  readOpenCodeRoutesConfigSnapshot,
} from "../../shared/bridge/openCodeRoutesConfigSnapshot";
import {
  activeSessionOf,
  readAliases,
  sessionById,
  type SessionTarget,
} from "../../shared/bridge/sessionAliases";
import { readServeContextFill } from "../../shared/providers/opencode/serveSessions";

/**
 * Background poller behind the Routes widget's token figures. Every
 * few seconds it reads the context fill of each target's active
 * session, and of the session a dispatch in flight runs in, from the
 * managed server. The 1Hz render is synchronous and never waits on the
 * network, so it reads what this keeps.
 */

const POLL_INTERVAL_MS = 3_000;
const FETCH_TIMEOUT_MS = 2_000;
/** Share of a model's window OpenCode holds back, compacting once the
 * rest is full. Copied from what OpenCode does, not read from it, so
 * the Auto-Compact figure is off if OpenCode changes the rule. */
const COMPACTION_RESERVE = 0.15;
const TARGETS: readonly SessionTarget[] = ["opencode", "local"];

export interface BridgeSessionTokens {
  sessionId: string;
  /** Tokens the session's context holds after its latest reply. */
  contextUsed: number;
  /** Window of the route the session runs on. Null when unknown, which
   * renders the token count without a percentage or bar. */
  contextWindow: number | null;
  /** Where OpenCode compacts the session. Null with an unknown window. */
  autoCompactTokens: number | null;
  /** The model llama-server has loaded, on a local session whose server
   * named one. Null leaves the route's own name as the display name. */
  modelDisplayName: string | null;
}

export class BridgeSessionTokensPoller {
  private timer: ReturnType<typeof setInterval> | null = null;
  private cache = new Map<string, BridgeSessionTokens>();

  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => void this.tick(), POLL_INTERVAL_MS);
    void this.tick();
  }

  stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
    this.cache.clear();
  }

  /** The figures for a session, or null before the first read of it. */
  figuresFor(sessionId: string): BridgeSessionTokens | null {
    return this.cache.get(sessionId) ?? null;
  }

  private async tick(): Promise<void> {
    const cfg = readOpenCodeRoutesConfigSnapshot();
    const serve = managedServeOf(cfg);
    if (serve === null) return;
    const aliases = readAliases();

    // Each target's active session, plus the one a dispatch in flight
    // runs in, which a caller can name apart from the active one.
    const watched = new Map<string, { target: SessionTarget; instanceId: string | null }>();
    for (const target of TARGETS) {
      const session = activeSessionOf(aliases, target);
      if (session !== null) watched.set(session.sessionId, { target, instanceId: session.instanceId });
    }
    const liveSessionId = readOpenCodeDispatchHeartbeat()?.sessionId;
    const live = liveSessionId ? sessionById(aliases, liveSessionId) : null;
    if (live !== null) watched.set(live.sessionId, live);

    for (const [sessionId, { target, instanceId }] of watched) {
      const contextUsed = await readServeContextFill(serve, sessionId, FETCH_TIMEOUT_MS);
      // Stopped while the read was out: nothing may land in the cache.
      if (this.timer === null) return;
      // A failed read keeps the last figures on screen.
      if (contextUsed === null) continue;
      // The route the session was created on, not the first of its
      // kind: two cloud routes rarely share a window.
      const route = findRoutesInstance(cfg, instanceId, target === "local" ? "local" : "remote");
      const contextWindow = route?.contextWindow ?? null;
      this.cache.set(sessionId, {
        sessionId,
        contextUsed,
        contextWindow,
        autoCompactTokens:
          contextWindow === null
            ? null
            : contextWindow - Math.floor(contextWindow * COMPACTION_RESERVE),
        modelDisplayName: target === "local" ? route?.loadedModel ?? null : null,
      });
    }

    // Sessions no longer watched would otherwise pile up here.
    for (const sessionId of this.cache.keys()) {
      if (!watched.has(sessionId)) this.cache.delete(sessionId);
    }
  }
}
