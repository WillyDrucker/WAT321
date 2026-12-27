import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileSizeOrZero } from "../../engine/fs/fileReaders";
import { removeFile } from "../../engine/fs/remove";
import { EPIC_HANDSHAKE_DIR } from "../../engine/wat321Paths";

/**
 * Saves the image on the clipboard as a file, so a prompt for Codex can name its path and the image itself
 * never goes through the conversation. A command of the extension uses it, and a script that Claude runs.
 */

const FOLDER = join(EPIC_HANDSHAKE_DIR, "attachments", "clipboard");
/** An image is for the next prompt. */
const KEEP_MS = 5 * 60_000;
/** How the shell on Linux says that it has no tool for this. */
const NO_TOOL = 127;

/** FRICTION: PowerShell also ends a quoted string at a curly apostrophe, so the path comes in a variable. */
const PATH_VARIABLE = "WAT321_CLIPBOARD_OUT";
const WINDOWS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$image = [System.Windows.Forms.Clipboard]::GetImage()
if ($null -eq $image) { exit 1 }
$image.Save($env:${PATH_VARIABLE}, [System.Drawing.Imaging.ImageFormat]::Png)
`.trim();

const macScript = (out: string): string =>
  `
on run
  try
    set pngData to the clipboard as «class PNGf»
    set f to open for access POSIX file "${out.replace(/[\\"]/g, "\\$&")}" with write permission
    write pngData to f
    close access f
  on error
    error number -128
  end try
end run
`.trim();

/** One is for Wayland and the other for X11. Both can be installed, so the first that finds an image wins. */
const linuxScript = (out: string): string => {
  const path = `'${out.replace(/'/g, `'\\''`)}'`;
  return [
    `command -v wl-paste >/dev/null 2>&1 || command -v xclip >/dev/null 2>&1 || exit ${NO_TOOL}`,
    `wl-paste --type image/png > ${path} || xclip -selection clipboard -t image/png -o > ${path} || exit 1`,
  ].join("\n");
};

function toolFor(out: string): { command: string; args: string[]; env?: NodeJS.ProcessEnv } | null {
  switch (process.platform) {
    case "win32":
      return {
        command: "powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT],
        env: { ...process.env, [PATH_VARIABLE]: out },
      };
    case "darwin":
      return { command: "osascript", args: ["-e", macScript(out)] };
    case "linux":
      return { command: "sh", args: ["-c", linuxScript(out)] };
    default:
      return null;
  }
}

/** A name for the next image. The ones from before are deleted, as their time is up. */
export function nextImagePath(): string {
  removeImages({ olderThanMs: KEEP_MS });
  mkdirSync(FOLDER, { recursive: true });
  return join(FOLDER, `clipboard-${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
}

/** Null once the image is in `out`, else why it isn't. An empty file that a tool left is taken away. */
export async function saveClipboardImage(out: string): Promise<string | null> {
  const tool = toolFor(out);
  if (tool === null) return `unsupported platform ${process.platform}`;
  const ended = await new Promise<number | string | null>((done) => {
    const child = spawn(tool.command, tool.args, { stdio: "ignore", windowsHide: true, env: tool.env });
    child.on("error", (err) => done(`${tool.command} didn't start: ${err.message}`));
    child.on("exit", done);
  });
  if (ended === 0 && fileSizeOrZero(out) > 0) return null;
  if (fileSizeOrZero(out) === 0) removeFile(out);
  if (typeof ended === "string") return ended;
  return ended === NO_TOOL ? "install xclip or wl-clipboard to extract clipboard images" : "no image on the clipboard";
}

/** All of them, or the old ones. One that another program has open stays until the next time. */
export function removeImages({ olderThanMs }: { olderThanMs?: number } = {}): void {
  let names: string[];
  try {
    names = readdirSync(FOLDER);
  } catch {
    return;
  }
  for (const path of names.map((name) => join(FOLDER, name))) {
    if (olderThanMs === undefined || Date.now() - modifiedAt(path) >= olderThanMs) removeFile(path);
  }
}

function modifiedAt(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return Infinity;
  }
}
