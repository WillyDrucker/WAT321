import * as vscode from "vscode";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { nextImagePath, saveClipboardImage } from "./clipboardImage";

/** The command for an image that goes into a prompt for Codex. The path is on the clipboard after it. */
export async function stageClipboardImageCommand(logger: EpicHandshakeLogger): Promise<void> {
  const path = nextImagePath();
  const problem = await saveClipboardImage(path);
  if (problem !== null) {
    logger.warn(`no image from the clipboard: ${problem}`);
    void vscode.window.showWarningMessage(
      "WAT321: no image found on the clipboard (or the platform's clipboard tool is missing). Copy a screenshot first, then run this command again."
    );
    return;
  }
  await vscode.env.clipboard.writeText(path);
  const choice = await vscode.window.showInformationMessage(
    "WAT321: clipboard image staged. Path copied to clipboard - reference it in your next Claude-to-Codex prompt.",
    "Show File",
    "Dismiss"
  );
  if (choice === "Show File") await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(path));
}
