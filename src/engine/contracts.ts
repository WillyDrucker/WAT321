import type * as vscode from "vscode";

/**
 * Core contracts for the WAT321 engine. Every interface here is a
 * seam between the engine (lifecycle, wiring, metadata) and the
 * tools (domain logic, rendering, provider-specific behavior).
 *
 * Tools depend on these interfaces. The engine provides implementations.
 * No tool ever imports another tool.
 */

/** Unique key identifying a provider. Used as the map key in the
 * registry and as the setting suffix in `wat321.enable{Key}`. */
export type ProviderKey = "claude" | "codex";

/** How a session-token service found its session: `live` from a CLI
 * process file, `lastKnown` from the newest transcript when no live
 * process matched. */
export type SessionSource = "live" | "lastKnown";

/** Known context window sizes mapped by model id pattern. The Claude
 * session token service resolves its display denominator from the
 * model id in the transcript. Codex reads its window from the rollout
 * and the models cache instead. */
interface ModelContextWindow {
  match: (modelId: string) => boolean;
  contextWindowSize: number;
  displayName: (modelId: string) => string;
}

/** Family and version digits of a Claude model id, ignoring a dated
 * snapshot suffix and the `[1m]` context marker Claude Code appends:
 * `claude-fable-5-1` and `claude-sonnet-4-5-20250929[1m]` both parse.
 * Null for ids that do not lead with a family name (legacy `claude-3-*`
 * ids fall through to the 200K default with their raw id). */
function claudeIdParts(
  id: string
): { family: string; version: number[] } | null {
  const m = /^claude-([a-z]+)((?:-\d+)+)/.exec(id);
  if (m === null) return null;
  const version = m[2]
    .split("-")
    .filter((p) => p.length > 0)
    .map(Number)
    .filter((n) => n < 1000);
  return { family: m[1], version };
}

function claudeDisplayName(id: string): string {
  const parts = claudeIdParts(id);
  if (parts === null || parts.version.length === 0) return id;
  const family = parts.family.charAt(0).toUpperCase() + parts.family.slice(1);
  return `${family} ${parts.version.join(".")}`;
}

/** Claude models that run at 1M in Claude Code with no variant to pick:
 * every Fable and Mythos, Opus from 4.7, Sonnet from 5, and Haiku from
 * 5.5. Everything else runs at 200K: Opus 4 through 4.5, Sonnet 4 and
 * 4.5 (their 1M beta is retired), Haiku 4.5 and older, and Opus 4.6 and
 * Sonnet 4.6 unless the user picked their `[1m]` variant. An id
 * carrying the `[1m]` marker is 1M whatever its family. The transcript
 * names the model but never its window, so this table is the main
 * source and a miss misreports by five times. */
function isMillionContextClaude(id: string): boolean {
  if (id.toLowerCase().endsWith("[1m]")) return true;
  const parts = claudeIdParts(id);
  if (parts === null) return false;
  if (parts.family === "fable" || parts.family === "mythos") return true;
  const [major = 0, minor = 0] = parts.version;
  if (parts.family === "opus") return major > 4 || (major === 4 && minor >= 7);
  if (parts.family === "sonnet") return major >= 5;
  if (parts.family === "haiku") return major > 5 || (major === 5 && minor >= 5);
  return false;
}

/** Opus 4.6 and Sonnet 4.6: 200K in Claude Code by default, 1M only on
 * their `[1m]` variant, and the transcript names both the same way. The
 * session token service settles which one a session runs from signals
 * outside the id. */
export function claudeReachesMillionOnVariant(id: string): boolean {
  const parts = claudeIdParts(id);
  if (parts === null) return false;
  const [major, minor] = parts.version;
  return (parts.family === "opus" || parts.family === "sonnet") && major === 4 && minor === 6;
}

/** Registry of known model context windows. Checked in order -
 * first match wins. A third provider adds entries here. */
const MODEL_CONTEXT_WINDOWS: readonly ModelContextWindow[] = [
  {
    match: isMillionContextClaude,
    contextWindowSize: 1_000_000,
    displayName: claudeDisplayName,
  },
  {
    match: (id) => id.startsWith("claude-"),
    contextWindowSize: 200_000,
    displayName: claudeDisplayName,
  },
];

/** Resolve context window size for a model slug. Returns the
 * default (200k) if no pattern matches. */
export function resolveContextWindow(modelId: string): number {
  const entry = MODEL_CONTEXT_WINDOWS.find((m) => m.match(modelId));
  return entry?.contextWindowSize ?? 200_000;
}

/** Format a model id into a human-readable display name. An id no
 * pattern matches shows raw, which is how Codex slugs show on purpose:
 * they are the user-facing identifier in Codex CLI, and a prettified
 * name would let an invalid slug read as plausible until a turn 404s. */
export function formatModelDisplayName(modelId: string): string {
  const entry = MODEL_CONTEXT_WINDOWS.find((m) => m.match(modelId));
  return entry?.displayName(modelId) ?? modelId;
}

/** Minimal contract for a service that emits typed state to
 * subscribers. Both usage services and session token services
 * satisfy this. The engine wires widgets to services through
 * this interface without knowing the concrete service class.
 *
 * `getState()` returns the current state snapshot without side
 * effects. Used by the health command for on-demand diagnostics
 * and by callers who need state at a specific moment rather than
 * waiting for the next emission. */
export interface Subscribable<TState> {
  subscribe(listener: (state: TState) => void): void;
  unsubscribe(listener: (state: TState) => void): void;
  rebroadcast(): void;
  getState(): TState;
  dispose(): void;
}

/** Diagnostic snapshot from a usage service. Consumed by the health
 * command. Never drives behavior - display only. */
export interface UsageServiceDiagnostics {
  /** Count of consecutive failed kickstart rounds. Zero means the
   * gate is at its most responsive setting. */
  consecutiveFailedKickstarts: number;
  /** Strikes remaining in the current post-wake window. Zero means
   * the next 429 re-parks instead of retrying. */
  postWakeStrikesRemaining: number;
  /** Most recent rate-limit park timestamp, or null if not currently
   * parked. */
  rateLimitedAt: number | null;
  /** Server-supplied retry-after in ms for the current park, or
   * null. */
  retryAfterMs: number | null;
  /** Count of consecutive cold-start 429s absorbed while showing prior
   * ok numbers. Resets on successful fetch. Useful for distinguishing
   * a widget that's been in absorption mode for a while from one that
   * just hit its first transient 429. */
  consecutiveColdStartAbsorbs: number;
}

/** Extended contract for usage services that support the
 * activity-driven kickstart and escalation reset. Session token
 * services do NOT implement these - they are the activity signal
 * source, not the consumer. */
interface UsageService<TState> extends Subscribable<TState> {
  start(): void;
  setActivityProbe(probe: () => number | null): void;
  resetKickstartEscalation(): void;
  getDiagnostics(): UsageServiceDiagnostics;
}

/** Contract for session token services that expose the activity
 * signal consumed by usage services via `setActivityProbe`. */
interface SessionTokenService<TState> extends Subscribable<TState> {
  start(): void;
  getLastActivityMs(): number | null;
  /** Current transcript / rollout path, or null if no session has
   * been resolved. Used by the notification bridge to read the
   * response preview and by the health command for diagnostics. */
  getActiveTranscriptPath(): string | null;
  /** Resolution-source diagnostics. Surfaces whether the current
   * tail came from a live CLI process (with PID) or the lastKnown
   * fallback. Health command surfaces this so cross-workspace
   * contamination (wrong tail + lastKnown source) is one glance away. */
  getActiveSessionDiagnostics(): {
    source: SessionSource | null;
    pid: number | null;
  };
  /** Compact-completion flash diagnostics. Both Claude and Codex
   * implement this (each over the shared `CompactFlashMachine`) - the
   * method stays optional so a future provider without a compact
   * concept can omit it. Health command renders `state`, current
   * `estimatedDurationMs`, and the rolling history when present. */
  getCompactDiagnostics?(): {
    state: "idle" | "flashing-completion";
    estimatedDurationMs: number;
    recentDurationsMs: readonly number[];
  };
  /** Clear all cached session state and drop to the idle state.
   * Called by Reset WAT321 so the widget goes blank immediately
   * instead of re-discovering old transcripts on the next poll. */
  reset(): void;
}

/** Static descriptor for a provider. Passed to the registry at
 * registration time. The registry uses this to manage lifecycle,
 * config detection, and display mode resolution. */
export interface ProviderDescriptor {
  key: ProviderKey;
  displayName: string;
  settingKey: string;
}

/** Static descriptor for a widget. The catalog uses this for
 * ID tracking, slot assignment, and Reset WAT321 visibility
 * restore. The widget class itself still creates and owns the
 * VS Code StatusBarItem. */
export interface WidgetDescriptor {
  id: string;
  name: string;
  provider: ProviderKey | "engine";
  slot: number;
}

/** A live provider group after activation. Holds the running
 * services and all disposables for teardown. The registry stores
 * one of these per active provider. */
export interface ProviderGroup {
  disposables: vscode.Disposable[];
  usageService: UsageService<{ status: string }>;
  tokenService: SessionTokenService<{ status: string }>;
}
