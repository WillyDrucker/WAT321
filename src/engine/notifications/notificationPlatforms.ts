import { spawn } from "node:child_process";
import * as vscode from "vscode";
import { showToast as showWindowsToast } from "./windowsToastProcess";

/**
 * Shows a notification the way the system does. `true` says that it was handed over. Whether anybody saw it,
 * such as in a focus mode, can't be known.
 */

const FALLBACK_PREVIEW = "response complete";

export function showInAppNotification(
  header: string,
  title: string,
  preview: string
): void {
  const text = preview || FALLBACK_PREVIEW;
  const message = title ? `${header} "${title}": ${text}` : `${header}: ${text}`;
  void vscode.window.showInformationMessage(message);
}

/** Those that aren't there. The system says so after the call returned, so the first one counts as shown. */
const failedTools = new Set<string>();

function spawnNotifier(tool: string, args: string[]): boolean {
  if (failedTools.has(tool)) return false;
  try {
    const child = spawn(tool, args, { stdio: "ignore", detached: true });
    child.unref();
    child.on("error", () => failedTools.add(tool));
    return true;
  } catch {
    failedTools.add(tool);
    return false;
  }
}

function appleScriptString(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function showSystemNotification(
  header: string,
  title: string,
  preview: string
): boolean {
  const text = preview || FALLBACK_PREVIEW;
  const body = title ? `${title}: ${text}` : text;
  switch (process.platform) {
    case "win32":
      return showWindowsToast(header, title ? `\u201C${title}\u201D` : "", text);
    case "darwin":
      return spawnNotifier("osascript", [
        "-e",
        `display notification ${appleScriptString(body)} with title ${appleScriptString(header)}`,
      ]);
    case "linux":
      // After `--` nothing is an option any more, not even a text that begins with a hyphen.
      return spawnNotifier("notify-send", ["--", header, body]);
    default:
      return false;
  }
}
