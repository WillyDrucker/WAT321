import type * as vscode from "vscode";

/**
 * The seams between the engine, which owns lifecycle and wiring, and
 * the tools, which own domain logic and rendering. Tools depend on
 * these interfaces and never on each other.
 */

/** Names a provider: the registry's map key and the suffix of its
 * `wat321.enable{Key}` setting. */
export type ProviderKey = "claude" | "codex";

/** How a session-token service found its session: `live` from a CLI
 * process file, `lastKnown` from the newest transcript when no live
 * process matched. */
export type SessionSource = "live" | "lastKnown";

/** A service that emits typed state. Usage services and session token
 * services both satisfy it, so the engine wires a widget to either
 * without knowing the class. `getState` has no side effects. */
export interface Subscribable<TState> {
  subscribe(listener: (state: TState) => void): void;
  unsubscribe(listener: (state: TState) => void): void;
  rebroadcast(): void;
  getState(): TState;
  dispose(): void;
}

/** What a usage service reports to the health command. Display only. */
export interface UsageServiceDiagnostics {
  /** Failed kickstart rounds in a row. Zero is the most responsive
   * setting of the gate. */
  consecutiveFailedKickstarts: number;
  /** Strikes left in the post-wake window. At zero the next 429 parks
   * again instead of retrying. */
  postWakeStrikesRemaining: number;
  /** When the current park began, or null when not parked. */
  rateLimitedAt: number | null;
  /** The server's retry-after for the current park, or null. */
  retryAfterMs: number | null;
  /** Cold-start 429s absorbed in a row while the last good numbers
   * stayed up. A good fetch clears it. */
  consecutiveColdStartAbsorbs: number;
}

/** A usage service, which also takes the activity signal that drives
 * its kickstart. */
interface UsageService<TState> extends Subscribable<TState> {
  start(): void;
  setActivityProbe(probe: () => number | null): void;
  resetKickstartEscalation(): void;
  getDiagnostics(): UsageServiceDiagnostics;
}

/** A session token service, the source of that activity signal. */
interface SessionTokenService<TState> extends Subscribable<TState> {
  start(): void;
  getLastActivityMs(): number | null;
  /** The transcript or rollout being followed, or null with no session
   * resolved. The response-complete detector reads its preview here. */
  getActiveTranscriptPath(): string | null;
  /** Whether that path came from a live CLI process, with its pid, or
   * from the last-known fallback. */
  getActiveSessionDiagnostics(): {
    source: SessionSource | null;
    pid: number | null;
  };
  /** The compact-completion flash, for the health command. Optional so
   * a provider with no compaction can leave it out. */
  getCompactDiagnostics?(): {
    state: "idle" | "flashing-completion";
    estimatedDurationMs: number;
    recentDurationsMs: readonly number[];
  };
  /** Drops cached session state. Reset WAT321 calls it so the widget
   * blanks at once instead of rediscovering old transcripts. */
  reset(): void;
}

/** What the registry is told about a provider at registration. */
export interface ProviderDescriptor {
  key: ProviderKey;
  displayName: string;
}

/** A running provider: its services and everything to dispose. */
export interface ProviderGroup {
  disposables: vscode.Disposable[];
  usageService: UsageService<{ status: string }>;
  tokenService: SessionTokenService<{ status: string }>;
}
