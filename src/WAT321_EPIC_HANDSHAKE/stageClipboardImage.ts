import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { fileSizeOrZero } from "../engine/fs/fileReaders";
import { EPIC_HANDSHAKE_DIR } from "../engine/wat321Paths";
import type { EpicHandshakeLogger } from "./epicHandshakeLogger";

/**
 * Stages the image on the OS clipboard as a file under the Epic
 * Handshake folder, so the user can paste its path into a prompt for
 * Codex. Only the path enters the conversation, never the bytes. Each
 * platform reads its clipboard with its own tool, and on Linux that
 * tool is installed separately. A missing image or tool is a toast.
 */

const CLIPBOARD_STAGING_DIR = join(EPIC_HANDSHAKE_DIR, "attachments", "clipboard");
/** A staged image is for the next prompt only. The helper script that
 * Claude runs holds the same window. */
const STAGING_TTL_MS = 5 * 60 * 1000;

/** Carries the output path to PowerShell. Constraint: PowerShell closes
 * a single-quoted string on a typographic apostrophe as well as an
 * ASCII one, so a path is never placed in its script text. */
const OUT_PATH_ENV = "WAT321_CLIPBOARD_OUT";

const WINDOWS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$image = [System.Windows.Forms.Clipboard]::GetImage()
if ($null -eq $image) { exit 1 }
$image.Save($env:${OUT_PATH_ENV}, [System.Drawing.Imaging.ImageFormat]::Png)
`.trim();

/** Removes staged images past their TTL. */
export function sweepStaleClipboardStages(logger: EpicHandshakeLogger): void {
  const cutoff = Date.now() - STAGING_TTL_MS;
  const removed = removeStaged((full) => statSync(full).mtimeMs < cutoff);
  if (removed > 0) {
    logger.info(`[clipboard-stage] swept ${removed} stale staged image(s)`);
  }
}

/** Removes every staged image, for Reset WAT321. */
export function clearClipboardStaging(): void {
  removeStaged(() => true);
}

function removeStaged(shouldRemove: (full: string) => boolean): number {
  let removed = 0;
  try {
    for (const name of readdirSync(CLIPBOARD_STAGING_DIR)) {
      const full = join(CLIPBOARD_STAGING_DIR, name);
      try {
        if (!shouldRemove(full)) continue;
        unlinkSync(full);
        removed++;
      } catch {
        // held open or already gone
      }
    }
  } catch {
    // no staging folder yet
  }
  return removed;
}

function targetPath(): string {
  mkdirSync(CLIPBOARD_STAGING_DIR, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  return join(CLIPBOARD_STAGING_DIR, `clipboard-${ts}.png`);
}

/** A word for `sh -c`. Single quotes take every character literally, so
 * only the quote itself is closed, escaped, and reopened. */
function shellWord(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** An AppleScript string literal, whose only escapes are the backslash
 * and the quote. */
function appleScriptString(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

interface ClipboardTool {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

/** The command that writes the clipboard image to `out` on this
 * platform, or null where there is none. */
function clipboardTool(out: string): ClipboardTool | null {
  switch (process.platform) {
    case "win32":
      return {
        command: "powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT],
        env: { ...process.env, [OUT_PATH_ENV]: out },
      };
    case "darwin": {
      const script = `
on run
  try
    set pngData to the clipboard as «class PNGf»
    set f to open for access POSIX file ${appleScriptString(out)} with write permission
    write pngData to f
    close access f
  on error
    error number -128
  end try
end run
`.trim();
      return { command: "osascript", args: ["-e", script] };
    }
    case "linux": {
      // wl-paste covers Wayland and xclip covers X11. Presence alone
      // cannot tell them apart, since wl-clipboard installs on X11 too,
      // so a failed wl-paste falls through to xclip.
      const target = shellWord(out);
      const chain = `{ command -v wl-paste >/dev/null 2>&1 && wl-paste --type image/png > ${target}; } || xclip -selection clipboard -t image/png -o > ${target}`;
      return { command: "sh", args: ["-c", chain] };
    }
    default:
      return null;
  }
}

/** Resolves true when the platform tool left a non-empty image at
 * `out`. */
function extractClipboardImage(
  out: string,
  logger: EpicHandshakeLogger
): Promise<boolean> {
  const tool = clipboardTool(out);
  if (tool === null) {
    logger.warn(`[clipboard-stage] platform ${process.platform} not supported`);
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const child = spawn(tool.command, tool.args, {
      stdio: "ignore",
      windowsHide: true,
      env: tool.env,
    });
    child.on("error", (err) => {
      logger.warn(`[clipboard-stage] ${tool.command} spawn failed: ${err.message}`);
      resolve(false);
    });
    child.on("exit", (code) => resolve(code === 0 && fileSizeOrZero(out) > 0));
  });
}

/** Stages the clipboard image, puts its path on the clipboard for the
 * next prompt, and offers to reveal the file. */
export async function stageClipboardImageCommand(
  logger: EpicHandshakeLogger
): Promise<void> {
  sweepStaleClipboardStages(logger);
  const out = targetPath();
  if (!(await extractClipboardImage(out, logger))) {
    // A tool that failed can leave an empty or partial file behind.
    try {
      unlinkSync(out);
    } catch {
      // nothing was written
    }
    void vscode.window.showWarningMessage(
      "WAT321: no image found on the clipboard (or the platform's clipboard tool is missing). Copy a screenshot first, then run this command again."
    );
    return;
  }
  logger.info(`[clipboard-stage] wrote ${out}`);
  await vscode.env.clipboard.writeText(out);
  const choice = await vscode.window.showInformationMessage(
    `WAT321: clipboard image staged. Path copied to clipboard - reference it in your next Claude-to-Codex prompt.`,
    "Show File",
    "Dismiss"
  );
  if (choice !== "Show File") return;
  try {
    await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(out));
  } catch {
    void vscode.window.showInformationMessage(`Path: ${out}`);
  }
}
