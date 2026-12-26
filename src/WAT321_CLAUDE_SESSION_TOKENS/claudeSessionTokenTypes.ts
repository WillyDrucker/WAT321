import type { SessionSource } from "../engine/contracts";
import type { CompactFlashSnapshot } from "../shared/polling/compactFlashMachine";
import type { LastEntryKind } from "../shared/turnState";
import type { ClaudeTurnInfo, WaitingSession } from "../shared/ui/sessionTokens/sessionTokenTypes";

/** What is read of a live session's process file,
 * `~/.claude/sessions/<pid>.json`. */
export interface ClaudeSessionEntry {
  pid: number;
  sessionId: string;
  /** The folder the session started in. It stays when the session's
   * shell moves. */
  cwd: string;
  /** What runs the session, such as `claude-vscode` or `cli`. */
  entrypoint?: string;
  /** When the user last typed a prompt into this process, in ms. Absent
   * until they do, and in a scripted run, which has no typed prompt. */
  promptedAt?: number;
}

interface ClaudeResolvedSession {
  sessionId: string;
  /** The folder name of the session's cwd. */
  label: string;
  /** The first human prompt. */
  sessionTitle: string;
  /** The model id the transcript records. */
  modelId: string;
  /** Such as `xhigh`, or null when the transcript records none. */
  effort: string | null;
  /** Tokens in context now. */
  contextUsed: number;
  /** The window the session runs at, in tokens. */
  contextWindowSize: number;
  /** Where auto-compact fires, in tokens. The bar, the percent, and
   * the counts all measure against it. */
  autoCompactEffectiveTokens: number;
  source: SessionSource;
  /** True when the app the session runs in notifies the user of a
   * finished turn itself. */
  selfAnnounced: boolean;
  /** The transcript's file time, in ms. */
  lastActiveAt: number;
  /** How the transcript's last entry classifies, which drives the
   * activity indicator. */
  turnState: LastEntryKind;
  /** The Claude Code process of a live session. While it is alive, the
   * indicator rides through a long silent stretch. Undefined for a
   * last-known transcript, which has its file time alone. */
  pid?: number;
  /** The newest turn's usage, thinking, and cache facts. */
  turnInfo: ClaudeTurnInfo;
  /** Tokens per second over the context total. Null until a first
   * positive sample, and again after an idle gap. */
  tokensPerSecond: number | null;
  /** The compact flash. Always present, and idle outside a flash. */
  compactState: CompactFlashSnapshot;
  /** The workspace's open sessions and how many have a turn in flight,
   * for the tooltip line shown when there is more than one. */
  workspaceSessionInventory: { total: number; inProgress: number };
}

export type ClaudeTokenWidgetState =
  /** `~/.claude/` does not exist, and the widget hides. */
  | { status: "not-installed" }
  | { status: "no-session" }
  | { status: "waiting"; session: WaitingSession }
  | { status: "ok"; session: ClaudeResolvedSession };
