import * as vscode from "vscode";
import { workspaceFolders } from "./wat321Paths";
import { NO_FOLDER_ID, workspaceHash } from "./workspaceHash";

/** The folder that's open in this window, and where its state is kept. */

/** The first one of several. Null without any. */
export function openWorkspacePath(): string | null {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
}

/** The id its state is kept under. The bridge's server gets the same one as `WAT321_WORKSPACE_ID`. */
export function openWorkspaceId(): string {
  const path = openWorkspacePath();
  return path === null ? NO_FOLDER_ID : workspaceHash(path);
}

export function clientStateDir(): string {
  return workspaceFolders(openWorkspaceId()).state;
}

export function bridgeStateDir(): string {
  return workspaceFolders(openWorkspaceId()).bridge;
}

export function openCodeRoutesStateDir(): string {
  return workspaceFolders(openWorkspaceId()).openCodeRoutes;
}
