#!/usr/bin/env node
// WAT321 Epic Handshake - Stage Clipboard Image (cross-platform)
//
// Writes the image on the OS clipboard to a PNG under
// ~/.wat321/epic-handshake/attachments/clipboard/ and prints its
// absolute path. Exits 1 with a message on stderr when the clipboard
// holds no image or the platform tool is missing. Claude puts the path
// in a bridge prompt, so Codex reads the file from disk and the bytes
// never enter Claude's context.
//
// Usage: node ~/.wat321/epic-handshake/bin/stage-clipboard.mjs [out.png]
// Platform tools: PowerShell (Windows), osascript (macOS), wl-paste or
// xclip (Linux, installed separately). Staged files past their TTL are
// removed before the new one lands.

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const STAGING_TTL_MS = 5 * 60 * 1000;
const STAGING_DIR = join(
  homedir(),
  ".wat321",
  "epic-handshake",
  "attachments",
  "clipboard"
);

// Carries the output path to PowerShell. Constraint: PowerShell closes
// a single-quoted string on a typographic apostrophe as well as an
// ASCII one, so a path is never placed in its script text.
const OUT_PATH_ENV = "WAT321_CLIPBOARD_OUT";

const WINDOWS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$image = [System.Windows.Forms.Clipboard]::GetImage()
if ($null -eq $image) { exit 1 }
$image.Save($env:${OUT_PATH_ENV}, [System.Drawing.Imaging.ImageFormat]::Png)
`.trim();

function sweepStale() {
  const cutoff = Date.now() - STAGING_TTL_MS;
  let entries;
  try {
    entries = readdirSync(STAGING_DIR);
  } catch {
    return;
  }
  for (const name of entries) {
    const full = join(STAGING_DIR, name);
    try {
      if (statSync(full).mtimeMs < cutoff) unlinkSync(full);
    } catch {
      // held open or already gone
    }
  }
}

function defaultOutPath() {
  mkdirSync(STAGING_DIR, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  return join(STAGING_DIR, `clipboard-${ts}.png`);
}

function fail(message) {
  process.stderr.write(`stage-clipboard: ${message}\n`);
  process.exit(1);
}

// A word for `sh -c`. Single quotes take every character literally, so
// only the quote itself is closed, escaped, and reopened.
function shellWord(text) {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

// An AppleScript string literal, whose only escapes are the backslash
// and the quote.
function appleScriptString(text) {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function stageWindows(outPath) {
  const res = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT],
    {
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...process.env, [OUT_PATH_ENV]: outPath },
    }
  );
  return res.status === 0;
}

function stageMac(outPath) {
  const script = `
on run
  try
    set pngData to the clipboard as «class PNGf»
    set f to open for access POSIX file ${appleScriptString(outPath)} with write permission
    write pngData to f
    close access f
  on error
    error number -128
  end try
end run
`.trim();
  const res = spawnSync("osascript", ["-e", script], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  return res.status === 0;
}

function stageLinux(outPath) {
  // wl-paste covers Wayland and xclip covers X11. Presence alone cannot
  // tell them apart, since wl-clipboard installs on X11 too, so every
  // tool present runs in turn and the first capture that succeeds wins.
  const which = (cmd) => spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;
  const target = shellWord(outPath);
  const attempts = [];
  if (which("wl-paste")) attempts.push(`wl-paste --type image/png > ${target}`);
  if (which("xclip")) attempts.push(`xclip -selection clipboard -t image/png -o > ${target}`);
  if (attempts.length === 0) {
    fail("install xclip or wl-clipboard to extract clipboard images");
  }
  const res = spawnSync("sh", ["-c", attempts.join(" || ")], {
    stdio: ["ignore", "ignore", "ignore"],
  });
  return res.status === 0;
}

function fileSize(path) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function main() {
  sweepStale();

  const outPath = process.argv[2] || defaultOutPath();

  let ok = false;
  if (process.platform === "win32") {
    ok = stageWindows(outPath);
  } else if (process.platform === "darwin") {
    ok = stageMac(outPath);
  } else if (process.platform === "linux") {
    ok = stageLinux(outPath);
  } else {
    fail(`unsupported platform ${process.platform}`);
  }

  const size = fileSize(outPath);
  if (!ok || size === 0) {
    // Only an empty file is removed. A caller's own path may name a
    // file that was there before, which a failed capture leaves alone.
    if (size === 0) rmSync(outPath, { force: true });
    fail("no image on the clipboard");
  }

  process.stdout.write(`${outPath}\n`);
}

main();
