import { join } from "node:path";
import type { ProviderKey } from "../../engine/contracts";
import { clientStateDir } from "../../engine/openWorkspace";
import type { ServiceState } from "../../engine/serviceTypes";
import { logTransition, type TransitionReason } from "../../engine/usageTransitionLog";
import type { KickstartGate } from "./kickstartGate";

/** How the service stood at that moment. It explains later why an item was dimmed. */
export interface ServiceSnapshot {
  kickstart: ReturnType<KickstartGate["getDiagnostics"]>;
  consecutiveColdStartAbsorbs: number;
  idleForMs: number | null;
}

/** Writes down what a usage service goes through, for the health command. */
export class TransitionLogger {
  private readonly path: string;

  constructor(
    private readonly provider: ProviderKey,
    private readonly snapshot: () => ServiceSnapshot
  ) {
    this.path = join(clientStateDir(), `${provider}-usage-transitions.jsonl`);
  }

  /** `from` and `to` are the same for something that happened without a change. */
  log(
    from: ServiceState<unknown>,
    to: ServiceState<unknown>,
    reason: TransitionReason,
    more: { serverMessage?: string; cacheAgeMs?: number } = {}
  ): void {
    const { kickstart, ...rest } = this.snapshot();
    const { isColdStart, retryAfterMs, serverMessage } = to.status === "rate-limited" && from !== to ? to : {};
    logTransition(this.path, {
      at: Date.now(),
      provider: this.provider,
      from: from.status,
      to: to.status,
      reason,
      ...rest,
      consecutiveFailedKickstarts: kickstart.consecutiveFailedKickstarts,
      isColdStart,
      retryAfterMs,
      serverMessage,
      ...more,
    });
  }
}
