import { spawn } from "node:child_process";
import * as vscode from "vscode";
import { showToast as showWindowsToast } from "./windowsToastProcess";

/**
 * Delivers one notification through the platform's own channel: the
 * warm toast process on Windows, `osascript` on macOS, `notify-send` on
 * Linux, or a VS Code message. Constraint: a true result means the
 * notification was handed over, not that the user saw it, since a
 * focus mode or a missing notification daemon is invisible from here.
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

/** Tools whose spawn failed. The failure arrives as an event after the
 * call has already returned true, so only the first call over-reports.
 * Entries last for the session. */
const failedTools = new Set<string>();

/** Starts a one-shot notifier that outlives this call. */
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

/** An AppleScript string literal, whose only escapes are the backslash
 * and the quote. */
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
      // `--` ends the options, so text that starts with a hyphen is
      // never read as a flag.
      return spawnNotifier("notify-send", ["--", header, body]);
    default:
      return false;
  }
}
