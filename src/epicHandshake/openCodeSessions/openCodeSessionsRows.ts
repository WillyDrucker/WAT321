import * as vscode from "vscode";

/** The rows of the menu for OpenCode's and the local model's sessions, shaped like those of Codex's. */

export type SessionsAction = "back" | "model" | "current" | "reset" | "delete" | "delete-all" | "pause" | "resume" | "cancel";

/** QuickPick has its own `kind`, for separators. */
export interface SessionsRow extends vscode.QuickPickItem {
  rowKind: SessionsAction;
}

interface SessionsState {
  isLocal: boolean;
  /** The model new sessions start on. */
  model: string;
  activeAlias: string | null;
  count: number;
}

export function sessionRows({ isLocal, model, activeAlias, count }: SessionsState): SessionsRow[] {
  const backend = isLocal ? "Local" : "OpenCode";
  const title = isLocal ? "LOCAL LLM" : "OPENCODE";
  const row = (rowKind: SessionsAction, icon: string, label: string, description?: string, detail?: string): SessionsRow => ({
    rowKind,
    label,
    description,
    detail,
    iconPath: new vscode.ThemeIcon(icon),
  });
  return [
    // A local session runs whatever llama-server has loaded, so there's an address to set and no model to pick.
    isLocal
      ? row("model", "settings-gear", `LOCAL LLM MODEL SETTINGS: ${model}`, "Click to open Local Endpoint settings.")
      : row("model", "symbol-method", `OPENCODE MODEL: ${model}`, "Click to change model."),
    row(
      "current",
      "history",
      `${title} SESSION: ${activeAlias === null ? `Created on next prompt to ${backend}` : `Epic Handshake Claude-to-${backend} ${activeAlias}`}`
    ),
    row("reset", "refresh", `RESET ${title} SESSION`, "Fresh session on next prompt.", `Keeps past ${backend} sessions in the alias bucket.`),
    // It stays there without a session, so the menu keeps its shape.
    activeAlias === null
      ? row("delete", "trash", `DELETE ${title} SESSION`, "Remove the active session.")
      : row(
          "delete",
          "trash",
          `DELETE ${title} SESSION (${activeAlias})`,
          "Remove the active session.",
          'Deletes the currently active "Epic Handshake" session. Fresh session on next prompt.'
        ),
    count === 0
      ? row("delete-all", "trash", `DELETE ALL ${title} SESSIONS (0)`, "Nothing to clear right now.")
      : row(
          "delete-all",
          "trash",
          `DELETE ALL ${title} SESSIONS (${count})`,
          "Removes every bridge session for this workspace.",
          "Fresh session on next prompt."
        ),
  ];
}
