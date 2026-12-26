import type { SessionSource } from "../../../engine/contracts";
import type { StageInfo } from "../../codexRollout/turnStageTypes";
import type { CompactFlashSnapshot } from "../../polling/compactFlashMachine";
import type { LastEntryKind } from "../../turnState";

/**
 * What the session-token widget draws and what each provider's widget
 * hands it. The types sit here, below the providers' own folders, so
 * the shared widget can name them.
 */

type CacheEventKind =
  | "HIT-clean"
  | "LOAD-compact"
  | "MISS-TTL"
  | "MISS-large-payload"
  | "MISS-unknown";

/** A classified cache event, for the Claude tooltip. */
export interface CacheEvent {
  kind: CacheEventKind;
  /** One line for the tooltip. */
  description: string;
  /** When the assistant turn that showed it happened, in ms, or null. */
  ts: number | null;
}

/** What the Claude transcript says about the latest turn. */
export interface ClaudeTurnInfo {
  /** True when a recent assistant entry holds a `thinking` block. */
  hasThinkingRecent: boolean;
  /** Output tokens of the latest assistant turn. */
  outputTokens: number;
  /** Its input, cache-creation, and cache-read tokens together. */
  totalInputTokens: number;
  /** Its `cache_read_input_tokens`. */
  cachedInputTokens: number;
  /** Its `cache_creation_input_tokens`. */
  cacheCreationTokens: number;
  /** When the compact summary sitting right before the latest turn was
   * written, in ms, or null when none sits there. A cache rebuild on
   * that turn is a deliberate LOAD and not a MISS. */
  lastCompactTimestamp: number | null;
  /** The newest classified cache event in the tail. Tooltip only: it
   * does not drive the banner. */
  mostRecentCacheEvent: CacheEvent | null;
}

/** A followed session with no token count yet: what both services know
 * of it, and enough for the widget to show that its first turn runs. */
export interface WaitingSession {
  sessionId: string;
  /** When the session file last grew, in ms. */
  lastActiveAt: number;
  turnState: LastEntryKind;
  source?: SessionSource;
  pid?: number;
}

export interface SessionTokenRenderData {
  /** Identifies the session. A change resets what the widget tracks
   * per session: the banner watermarks and the throughput display. */
  sessionId: string;
  sessionTitle: string;
  label: string;
  modelId: string;
  /** The effort the latest turn ran at, as the session file records
   * it, or null when it records none. */
  effort: string | null;
  contextUsed: number;
  contextWindowSize: number;
  ceiling: number;
  baselineTokens: number;
  /** When the session file last grew, in ms. The backstop for the
   * active indicator when no live process backs the session. */
  lastWriteMs: number;
  /** How the tail classifies. It drives the active indicator. */
  turnState: LastEntryKind;
  /** The CLI's process id, on a live Claude session only. While it is
   * alive the indicator stays on through a silent stretch. */
  pid?: number;
  /** Set only on a last-known session, which adds a "Last active" line
   * to the tooltip. */
  lastActiveAt?: number;
  /** Codex only: the stage, tool, plan, and token split of the turn. */
  stageInfo?: StageInfo;
  /** Claude only: the latest turn's tool, thinking, and cache facts. */
  claudeTurnInfo?: ClaudeTurnInfo;
  /** Where auto-compact fires, in tokens. Claude's equals `ceiling`,
   * and Codex's sits ahead of its usable-window ceiling. */
  autoCompactEffectiveTokens: number;
  /** When the newest compact in the tail happened, in ms, or null. It
   * drives the LOAD banner. */
  lastCompactTimestamp: number | null;
  /** Tokens per second from the latest growth of the session file, or
   * null with no recent sample. */
  tokensPerSecond: number | null;
  /** The compact-completion flash. While it runs, the widget shows a
   * full orange bar in place of the token count. */
  compactState: CompactFlashSnapshot;
  /** Open sessions of this provider in the workspace, and how many
   * have a turn in flight. More than one adds a tooltip line. */
  workspaceSessionInventory: { total: number; inProgress: number };
}

export interface SessionTokenWidgetDescriptor<TState extends { status: string }> {
  id: string;
  name: string;
  slot: number;
  provider: "Claude" | "Codex";
  /** Percent of the ceiling at which the text turns white, and yellow. */
  whitePct: number;
  yellowPct: number;
  /** Codicon shown while idle. */
  idlePrefix: string;
  /** Codicons cycled while a turn runs, one per `activeStepMs`. */
  activeFrames: readonly string[];
  activeStepMs: number;
  /** How long after the last write the widget counts as active while a
   * process backs the session. A provider with no process omits it. */
  activeThresholdMs?: number;
  /** How long a turn in progress may go without a write and still
   * count as alive, for a provider with no process to check.
   * Constraint: Codex reasons for tens of seconds with no rollout
   * write. The classifier ends the indicator on a real end state, so
   * this only has to outlast the longest silent gap. */
  silentTurnCeilingMs?: number;
  /** The render data of an ok state. */
  getRenderData(state: TState & { status: "ok" }): SessionTokenRenderData;
}
