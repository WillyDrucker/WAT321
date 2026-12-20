import type { BridgeTarget } from "../bridgeTypes";
import type { Envelope } from "../inbox/envelope";

/**
 * The contract between the engine's outbound watcher and a tool tier's
 * dispatcher: given a prompt envelope, run the turn and return the
 * reply for the watcher to write. How a tier reaches its backend stays
 * inside the tier.
 */

export interface DispatchRequest {
  envelope: Envelope;
  /** The workspace the prompt was sent from. */
  workspacePath: string;
  /** Aborts when VS Code shuts down, so in-flight work stops promptly. */
  signal: AbortSignal;
}

export interface DispatchResult {
  /** Reply body for the inbound envelope. */
  body: string;
  /** True when the dispatch failed. The reply is still written, with
   * `body` holding a message the caller can read. */
  error?: boolean;
  /** Replaces the prompt's alias on the reply, for a tier that knows
   * which route actually answered. */
  alias?: string;
}

export interface BackendDispatcher {
  readonly target: BridgeTarget;
  /** False once shutdown began, so the watcher hands over no new work. */
  isAccepting(): boolean;
  run(request: DispatchRequest): Promise<DispatchResult>;
  /** Abort in-flight dispatches and stop accepting. Awaited on
   * deactivate. */
  shutdown(): Promise<void>;
}
