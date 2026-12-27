import { spawn, type ChildProcess } from "node:child_process";

/**
 * A PowerShell that stays running and shows a toast for every line it gets, since starting one takes seconds.
 * FRICTION: no text of a session ever goes into the script. PowerShell also ends a quoted string at a
 * typographic apostrophe, so no quoting is safe. The text comes in as base64, and the editor's name in the
 * environment.
 */

const HOST_APP_ENV = "WAT321_TOAST_HOST_APP";

/** After this many failed starts in a row it's left alone for a while. */
const MAX_BOOTSTRAP_FAILURES = 5;
const BOOTSTRAP_COOLDOWN_MS = 5 * 60_000;

/** Windows drops a toast whose sender isn't in the start menu. Each editor made from VS Code has an entry of
 * its own, found by its name. Without one the toast comes from PowerShell. */
const BOOTSTRAP_SCRIPT = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime] | Out-Null
$aumid = 'powershell'
try {
  $app = $env:${HOST_APP_ENV}
  if ($app) {
    $match = Get-StartApps | Where-Object { $_.Name -eq $app } | Select-Object -First 1
    if ($match) { $aumid = $match.AppID }
  }
} catch {}
Write-Output ("AUMID:" + $aumid)
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $xml = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($line))
    $doc = New-Object Windows.Data.Xml.Dom.XmlDocument
    $doc.LoadXml($xml)
    $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid)
    $toast = New-Object Windows.UI.Notifications.ToastNotification($doc)
    $notifier.Show($toast)
  } catch {}
}
`.trim();

let hostAppName = "";
let discoveredAumid = "";
let stdoutBuffer = "";
let proc: ChildProcess | null = null;
let bootstrapFailures = 0;
let cooldownUntil = 0;

function recordBootstrapFailure(): void {
  bootstrapFailures++;
  if (bootstrapFailures >= MAX_BOOTSTRAP_FAILURES) {
    cooldownUntil = Date.now() + BOOTSTRAP_COOLDOWN_MS;
    bootstrapFailures = 0;
  }
}

export function setHostAppName(name: string): void {
  if (typeof name === "string") hostAppName = name;
}

/** For when the user is back at the window, so what failed meanwhile doesn't cost the next toast. */
export function resetBootstrapCircuit(): void {
  bootstrapFailures = 0;
  cooldownUntil = 0;
}

/** Who the toasts come from. Empty before the first one. */
export function getAppUserModelID(): string {
  return discoveredAumid;
}

/** XML forbids some characters altogether, and one of them would void the whole toast. */
function escapeXml(s: string): string {
  return s
    .replace(/[^\t\n\r\u0020-\uFFFD]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildToastXml(
  header: string,
  sessionLine: string,
  previewLine: string
): string {
  const lines = [header, sessionLine, previewLine]
    .map((line) => `<text>${escapeXml(line)}</text>`)
    .join("");
  return `<toast><visual><binding template="ToastGeneric">${lines}</binding></visual></toast>`;
}

/** Only the first line counts. The rest is still read, or a full pipe would stop the process. */
function onStdoutChunk(chunk: Buffer): void {
  if (discoveredAumid) return;
  stdoutBuffer += chunk.toString("utf8");
  const nl = stdoutBuffer.indexOf("\n");
  if (nl === -1) return;
  const firstLine = stdoutBuffer.slice(0, nl).trim();
  stdoutBuffer = "";
  if (firstLine.startsWith("AUMID:")) {
    discoveredAumid = firstLine.slice("AUMID:".length).trim();
    bootstrapFailures = 0;
  }
}

function ensureProcess(): ChildProcess | null {
  if (proc && !proc.killed && proc.stdin?.writable) return proc;
  if (Date.now() < cooldownUntil) return null;

  if (proc) {
    try { proc.kill(); } catch { /* already gone */ }
    proc = null;
  }
  discoveredAumid = "";
  stdoutBuffer = "";

  try {
    // It writes there about things that don't matter.
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", BOOTSTRAP_SCRIPT],
      {
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
        env: { ...process.env, [HOST_APP_ENV]: hostAppName },
      }
    );
    proc = child;

    // A process that was replaced can still have something to say. It has only failed if it never got ready.
    const release = (failedBootstrap: boolean): void => {
      if (proc !== child) return;
      if (failedBootstrap) recordBootstrapFailure();
      proc = null;
    };
    child.on("error", () => release(true));
    child.on("exit", () => release(!discoveredAumid));
    // Without this a write to a pipe that has just closed ends the whole extension host.
    child.stdin?.on("error", () => release(false));
    child.stdout?.on("data", (chunk: Buffer) => {
      if (proc === child) onStdoutChunk(chunk);
    });
    return child;
  } catch {
    recordBootstrapFailure();
    proc = null;
    return null;
  }
}

/** False when the process can't be reached. */
export function showToast(
  header: string,
  sessionLine: string,
  previewLine: string
): boolean {
  const child = ensureProcess();
  if (!child?.stdin?.writable) return false;

  const xml = buildToastXml(header, sessionLine, previewLine);
  try {
    child.stdin.write(`${Buffer.from(xml, "utf8").toString("base64")}\n`);
    return true;
  } catch {
    if (proc === child) proc = null;
    return false;
  }
}

export function dispose(): void {
  const child = proc;
  proc = null;
  if (!child) return;
  try {
    child.stdin?.end();
    child.kill();
  } catch {
    // already gone
  }
}
