import { spawn, type ChildProcess } from "node:child_process";

/**
 * Warm PowerShell process that shows Windows toasts without a spawn per
 * notification. It loads WinRT once, resolves the host's AppUserModelID,
 * then shows one toast per stdin line. PowerShell buffers stdin while it
 * boots, so a toast sent during the bootstrap is shown once it finishes.
 *
 * Constraint: nothing from a transcript is ever placed in script text.
 * PowerShell closes a single-quoted string on a typographic apostrophe
 * as well as an ASCII one, so quoting cannot make such text safe. Toasts
 * travel as base64 and the host app name as an environment variable.
 */

/** Carries the host app name to the bootstrap. */
const HOST_APP_ENV = "WAT321_TOAST_HOST_APP";

/** Consecutive bootstrap failures before the loader parks itself, so a
 * PowerShell that is missing, blocked, or crashing on load is not
 * respawned on every notification. A good bootstrap clears the count. */
const MAX_BOOTSTRAP_FAILURES = 5;
const BOOTSTRAP_COOLDOWN_MS = 5 * 60_000;

/** Windows discards a toast whose notifier id is not registered to a
 * Start-menu shortcut. Each VS Code fork registers its own, found here
 * by app name. A failed lookup keeps PowerShell's id, which shows the
 * toast with a PowerShell origin chip. The loop ends when stdin closes. */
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

/** The host app name the next spawn looks up, `vscode.env.appName`. */
export function setHostAppName(name: string): void {
  if (typeof name === "string") hostAppName = name;
}

/** Ends a cooldown early. Called when the window regains focus, so a
 * breaker that tripped while the user was away does not silence the
 * next toast. A PowerShell that is still broken trips it again. */
export function resetBootstrapCircuit(): void {
  bootstrapFailures = 0;
  cooldownUntil = 0;
}

/** The notifier id the running process resolved, or `""` before the
 * first toast and off Windows. Shown by the health command. */
export function getAppUserModelID(): string {
  return discoveredAumid;
}

/** Text for an XML element. Only the characters XML 1.0 allows are
 * kept, since a single forbidden one fails the whole document. */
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

/** Reads the bootstrap's `AUMID:<value>` line. The stream has to keep
 * flowing afterwards or a full pipe would stall the process. */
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
    // stderr is ignored. Delivery is judged by the stdin write alone,
    // and PowerShell is noisy on stderr over harmless state.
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

    // A late event from a replaced process must not drop its successor.
    // Only an end before the AUMID line counts as a failed bootstrap.
    const release = (failedBootstrap: boolean): void => {
      if (proc !== child) return;
      if (failedBootstrap) recordBootstrapFailure();
      proc = null;
    };
    child.on("error", () => release(true));
    child.on("exit", () => release(!discoveredAumid));
    // Without this listener a write to a pipe that just closed is an
    // uncaught exception in the extension host.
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

/** Shows a three-line toast. True means the toast was handed to the
 * process, false that the process could not be reached. Nothing falls
 * back to another channel, since the user chose system notifications. */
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

/** Ends the warm process at deactivate. */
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
