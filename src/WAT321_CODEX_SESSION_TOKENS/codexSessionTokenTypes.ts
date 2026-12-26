import type { StageInfo } from "../shared/codexRollout/turnStageTypes";
import type { CompactFlashSnapshot } from "../shared/polling/compactFlashMachine";
import type { LastEntryKind } from "../shared/turnState";
import type { WaitingSession } from "../shared/ui/sessionTokens/sessionTokenTypes";

interface CodexResolvedSession {
  sessionId: string;
  /** The folder name of the session's cwd. */
  label: string;
  /** The thread name, else the first user message. */
  sessionTitle: string;
  /** The model slug the rollout records. */
  modelSlug: string;
  /** The effort of the latest `turn_context`, null before a first turn. */
  effort: string | null;
  /** `last_token_usage.total_tokens`, the figure Codex's own hover shows. */
  contextUsed: number;
  /** The window the `token_count` event reports. */
  contextWindowSize: number;
  /** The usable window Codex's own hover shows, the widget's
   * denominator. */
  ceilingTokens: number;
  /** Where auto-compact fires, ahead of the ceiling. */
  autoCompactEffectiveTokens: number;
  /** When the rollout last grew, in ms. Constraint: this is the wall
   * clock of the poll that saw it grow and not the file time. Codex
   * holds the file open for the whole session and Windows flushes the
   * file time late on an open handle, so the file time can trail a live
   * turn by tens of seconds. */
  lastActiveAt: number;
  /** How the rollout's last entry classifies, which drives the
   * activity indicator. */
  turnState: LastEntryKind;
  /** The turn's stage, tool, plan, and token split, from the parser the
   * bridge's dispatcher shares. */
  stageInfo: StageInfo;
  /** When the newest compact in the tail happened, in ms, or null. It
   * drives the LOAD banner. */
  lastCompactTimestamp: number | null;
  /** Tokens per second over the context total. Null until a first
   * positive sample, and again after an idle gap. */
  tokensPerSecond: number | null;
  /** The compact flash. Always present, and idle outside a flash. */
  compactState: CompactFlashSnapshot;
  /** The workspace's open sessions and how many have a turn in flight,
   * for the tooltip line shown when there is more than one. A rollout
   * counts as open while it was written recently, since it stays on
   * disk after the CLI exits. */
  workspaceSessionInventory: { total: number; inProgress: number };
}

export type CodexTokenWidgetState =
  /** `~/.codex/` does not exist, and the widget hides. */
  | { status: "not-installed" }
  | { status: "no-session" }
  | { status: "waiting"; session: WaitingSession }
  | { status: "ok"; session: CodexResolvedSession };
