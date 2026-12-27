import type * as vscode from "vscode";

/**
 * What the engine and a provider have to know of each other. Providers stand on these and never on another
 * provider.
 */

/** Also the end of its setting's name, `wat321.enableClaude`. */
export type ProviderKey = "claude" | "codex";

/** `live` when a running CLI has the session open, `lastKnown` when none does and it's the newest one there. */
export type SessionSource = "live" | "lastKnown";

/** Something with a state that whoever subscribes gets, at once and on each change. */
export interface Subscribable<TState> {
  subscribe(listener: (state: TState) => void): void;
  unsubscribe(listener: (state: TState) => void): void;
  rebroadcast(): void;
  getState(): TState;
  dispose(): void;
}

/** For the health command only. */
export interface UsageServiceDiagnostics {
  /** Rounds of polls after a rate limit that brought nothing. */
  consecutiveFailedKickstarts: number;
  /** How often the next rate limit is tried again before the service waits it out. */
  postWakeStrikesRemaining: number;
  /** Since when it waits for a rate limit to pass. Null when it doesn't. */
  rateLimitedAt: number | null;
  /** How long the server asked it to wait. */
  retryAfterMs: number | null;
  /** Rate limits in a row that didn't replace the numbers on show. See `ServiceState`. */
  consecutiveColdStartAbsorbs: number;
}

/** Asks for the account's usage. When a session last wrote tells it whether asking more often is worth it. */
interface UsageService<TState> extends Subscribable<TState> {
  start(): void;
  setActivityProbe(probe: () => number | null): void;
  resetKickstartEscalation(): void;
  getDiagnostics(): UsageServiceDiagnostics;
}

/** Follows the session of this workspace. */
interface SessionTokenService<TState> extends Subscribable<TState> {
  start(): void;
  getLastActivityMs(): number | null;
  /** The file it follows, or null without a session. */
  getActiveTranscriptPath(): string | null;
  /** How it found that session. */
  getActiveSessionDiagnostics(): {
    source: SessionSource | null;
    pid: number | null;
  };
  /** Forgets every session, so the items go blank before a reset looks again. */
  reset(): void;
}

export interface ProviderDescriptor {
  key: ProviderKey;
  displayName: string;
}

/** A provider that runs, with all there is to dispose of. */
export interface ProviderGroup {
  disposables: vscode.Disposable[];
  usageService: UsageService<{ status: string }>;
  tokenService: SessionTokenService<{ status: string }>;
}
