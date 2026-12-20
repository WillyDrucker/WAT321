import type { ProviderKey } from "../../engine/contracts";
import type { ServiceState } from "../../engine/serviceTypes";
import type { KickstartGate } from "./kickstartGate";
import {
  logTransition,
  type TransitionReason,
  type TransitionStatus,
} from "../../engine/usageTransitionLog";

/**
 * Writes one usage service's records to its transition log. The log
 * path and provider are fixed at construction, and the evidence of the
 * moment (counters, idle gap, poll cadence) arrives as a
 * `TransitionSnapshot`, so the logger never reaches into the service.
 */

export interface TransitionSnapshot {
  kickstartDiagnostics: ReturnType<KickstartGate["getDiagnostics"]>;
  consecutiveColdStartAbsorbs: number;
  idleForMs: number | null;
  pollIntervalMs: number;
}

type TransitionRecord = Parameters<typeof logTransition>[1];

export class TransitionLogger {
  constructor(
    private readonly path: string,
    private readonly providerKey: ProviderKey
  ) {}

  /** A real change of status. A park's cold-start tag, retry-after, and
   * server message are recorded with it, and `cacheAgeMs` marks a state
   * adopted from the shared cache. */
  recordTransition(args: {
    from: TransitionStatus;
    to: TransitionStatus;
    reason: TransitionReason;
    nextState: ServiceState<unknown>;
    snapshot: TransitionSnapshot;
    cacheAgeMs?: number;
  }): void {
    const { from, to, reason, nextState, snapshot, cacheAgeMs } = args;
    const park = nextState.status === "rate-limited" ? nextState : null;
    this.write(from, to, reason, snapshot, {
      isColdStart: park?.isColdStart,
      retryAfterMs: park?.retryAfterMs,
      serverMessage: park?.serverMessage,
      cacheAgeMs,
    });
  }

  /** A record with no change of status, which shows polling went on
   * while the state stayed put. */
  recordHeartbeat(args: {
    status: TransitionStatus;
    reason: TransitionReason;
    snapshot: TransitionSnapshot;
  }): void {
    this.write(args.status, args.status, args.reason, args.snapshot);
  }

  /** A 429 absorbed while good numbers stayed on display. The absorb
   * count and the idle gap are what explain a widget that later went
   * idle. */
  recordAbsorbedRateLimit(args: {
    serverMessage?: string;
    snapshot: TransitionSnapshot;
  }): void {
    this.write("ok", "ok", "fetch-429-absorbed", args.snapshot, {
      serverMessage: args.serverMessage,
    });
  }

  private write(
    from: TransitionStatus,
    to: TransitionStatus,
    reason: TransitionReason,
    snapshot: TransitionSnapshot,
    extra: Partial<TransitionRecord> = {}
  ): void {
    logTransition(this.path, {
      at: Date.now(),
      provider: this.providerKey,
      from,
      to,
      reason,
      consecutiveColdStartAbsorbs: snapshot.consecutiveColdStartAbsorbs,
      consecutiveFailedKickstarts: snapshot.kickstartDiagnostics.consecutiveFailedKickstarts,
      idleForMs: snapshot.idleForMs,
      pollIntervalMs: snapshot.pollIntervalMs,
      ...extra,
    });
  }
}
