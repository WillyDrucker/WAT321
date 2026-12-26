// A packed .vsix in a real VS Code: installs it into a throwaway copy with a
// throwaway home, lets made-up sessions work side by side, and reads what the
// status bar shows. The window stays hidden. Windows only, about 80 seconds.
// Usage: node test/vscodeWindow.mjs <file.vsix> [screenshot.png]
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [, , vsixArg, shot] = process.argv;
const vsix = path.resolve(vsixArg);
const app = path.join(process.env.LOCALAPPDATA, "Programs", "Microsoft VS Code");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "window-check-"));
const at = (...parts) => path.join(root, ...parts);
const home = at("home");
const ws = path.join(home, "work", "project");
const procs = path.join(home, ".claude", "sessions");
const transcripts = path.join(home, ".claude", "projects", ws.replace(/[^a-zA-Z0-9]/g, "-"));
const today = new Date().toISOString().slice(0, 10);
const rollouts = path.join(home, ".codex", "sessions", ...today.split("-"));
for (const dir of [ws, procs, transcripts, rollouts, at("data", "User")]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(at("data", "User", "settings.json"), JSON.stringify({
  "telemetry.telemetryLevel": "off", "update.mode": "none", "extensions.autoUpdate": false, "extensions.autoCheckUpdates": false,
  "workbench.startupEditor": "none", "security.workspace.trust.enabled": false, "git.enabled": false, "chat.disableAIFeatures": true, "wat321.notifications.mode": "Off",
}));

// A window started from a session inside VS Code must not inherit its marks.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VSCODE|ELECTRON|CLAUDE)/i.test(k)));
Object.assign(env, { USERPROFILE: home, HOME: home });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const q = (s) => `"${s}"`;
const own = ["--user-data-dir", at("data"), "--extensions-dir", at("ext")];

// --- made-up sessions ---------------------------------------------------
const now = () => Date.now();
/** A process file. `typed` is seconds ago, and none means a blank tab. */
function proc(id, { entrypoint = "claude-vscode", typed } = {}) {
  fs.writeFileSync(path.join(procs, `${id}.json`), JSON.stringify({
    pid: process.pid, sessionId: id, cwd: ws, startedAt: now() - 3_600_000, kind: "interactive", entrypoint,
    ...(typed === undefined ? {} : { promptedAt: now() - typed * 1000 }),
  }));
}
const exit = (id) => fs.rmSync(path.join(procs, `${id}.json`), { force: true });
function write(id, entry) {
  const line = { cwd: ws, version: "2.1.357", timestamp: new Date().toISOString(), ...entry };
  fs.appendFileSync(path.join(transcripts, `${id}.jsonl`), `${JSON.stringify(line)}\n`);
}
const prompt = (id) => write(id, { type: "user", message: { role: "user", content: `title of ${id}` } });
const result = (id) => write(id, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "x" }] } });
function answer(id, tokens, model = "claude-opus-5-6") {
  const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: tokens, output_tokens: 0 };
  write(id, { type: "assistant", message: { role: "assistant", model, usage, content: [{ type: "tool_use", id: "t", name: "Bash", input: {} }] } });
}
function rollout(n, type, payload) {
  const id = `0199aaaa-0000-7000-8000-00000000000${n}`;
  fs.appendFileSync(path.join(rollouts, `rollout-${today}T10-00-0${n}-${id}.jsonl`), `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload: type === "session_meta" ? { id, cwd: ws } : payload })}\n`);
}
const codexCount = (n, tokens) => rollout(n, "event_msg", { type: "token_count", info: { last_token_usage: { total_tokens: tokens }, model_context_window: 258400 } });

// --- the window -----------------------------------------------------------
const install = spawnSync([path.join(app, "bin", "code.cmd"), ...own, "--install-extension", vsix].map(q).join(" "), { env, shell: true, encoding: "utf8" });
if (!/successfully installed/i.test(install.stdout)) throw new Error(`not installed: ${install.stdout}${install.stderr}`);
const port = 9300 + (process.pid % 500);
/** Hidden, so it takes nobody's focus. What the status bar holds is the same. */
const start = () => spawn(path.join(app, "Code.exe"), [...own, `--remote-debugging-port=${port}`, "--remote-allow-origins=*", "--skip-welcome", "--skip-release-notes", "--new-window", ws], { env, stdio: "ignore", windowsHide: true });

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error("no connection to the window")); });
  const waiting = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => { const m = JSON.parse(data); waiting.get(m.id)?.(m.result ?? m.error); waiting.delete(m.id); };
  return (method, params = {}) => Promise.race([
    new Promise((done) => { waiting.set(++id, done); socket.send(JSON.stringify({ id, method, params })); }),
    sleep(8000).then(() => null),
  ]);
}
async function workbench() {
  for (let i = 0; i < 80; i++) {
    const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json(), () => []);
    const page = pages.find((p) => p.type === "page" && /workbench/.test(p.url));
    if (page) return connect(page.webSocketDebuggerUrl);
    await sleep(500);
  }
  throw new Error("the window never came up");
}
const READ = `JSON.stringify([...document.querySelectorAll(".statusbar-item")].filter((e) => /wat321/i.test(e.id)).map((e) => ({ id: e.id, text: e.textContent.trim(), icons: [...e.querySelectorAll(".codicon")].map((i) => i.className.replace(/codicon-?/g, "").trim()).join(" ") })))`;
let page;
async function item(kind) {
  const all = JSON.parse((await page("Runtime.evaluate", { expression: READ }))?.result?.value ?? "[]");
  return all.find((e) => e.id.toLowerCase().includes(kind)) ?? { text: "(not there)", icons: "" };
}
const thousands = (text) => { const m = /(\d+(?:\.\d+)?)\s*([km])/i.exec(text); return m ? Number(m[1]) * (/m/i.test(m[2]) ? 1000 : 1) : null; };

const CLAUDE = "wat321.sessiontokens";
const CODEX = "wat321.codexsessiontokens";
const rows = [];
const check = (what, ok, seen) => rows.push({ ok, what, seen });
/** Looks four times a second while `step` runs once a second, and returns each different count in the order seen. */
async function watch(seconds, step = () => {}, kind = CLAUDE) {
  const seen = [];
  for (let i = 0; i < seconds * 4; i++) {
    if (i % 4 === 0) step(i / 4);
    const { text } = await item(kind);
    const n = thousands(text);
    const label = n === null ? text || "-" : n;
    if (label !== seen.at(-1)) seen.push(label);
    await sleep(250);
  }
  return seen;
}
async function until(test, seconds, kind = CLAUDE) {
  let last = null;
  for (let i = 0; i < seconds * 4; i++) { last = await item(kind); if (test(last)) return { ok: true, last }; await sleep(250); }
  return { ok: false, last };
}
const near = (n, base) => typeof n === "number" && Math.abs(n - base) < 20;
const bothWrite = (a, b, baseA, baseB) => (i) => { if (i % 2) { answer(a, (baseA + i) * 1000); result(b); } else { result(a); answer(b, (baseB + i) * 1000); } };

try {
  proc("mine", { typed: 600 }); prompt("mine"); answer("mine", 100_000);
  proc("desk", { entrypoint: "claude-desktop", typed: 5 }); prompt("desk"); answer("desk", 300_000);
  rollout(1, "session_meta"); rollout(1, "event_msg", { type: "user_message", message: "old" }); codexCount(1, 200_000); rollout(1, "event_msg", { type: "task_complete" });
  start();
  page = await workbench();
  const up = await until((e) => thousands(e.text) !== null, 60);
  check("the widget comes up in the window", up.ok, up.last.text);

  let seen = await watch(16, bothWrite("mine", "desk", 100, 300));
  check("editor and Desktop both at work: the count stays on the editor's session", seen.every((n) => near(n, 100)), seen);
  if (shot) { const png = await page("Page.captureScreenshot", { format: "png" }); if (png?.data) fs.writeFileSync(shot, Buffer.from(png.data, "base64")); }

  const codexBefore = await until((e) => near(thousands(e.text), 200), 5, CODEX);
  check("Codex shows its session's count", codexBefore.ok, codexBefore.last.text);
  rollout(2, "session_meta"); rollout(2, "event_msg", { type: "user_message", message: "new" });
  const codexSince = now();

  exit("mine"); exit("desk");
  proc("tabA", { typed: 600 }); prompt("tabA"); answer("tabA", 130_000);
  proc("tabB", { typed: 60 }); prompt("tabB"); answer("tabB", 220_000);
  await until((e) => near(thousands(e.text), 220), 6);
  seen = await watch(12, bothWrite("tabA", "tabB", 130, 220));
  check("two busy tabs: the one typed into last stays", seen.every((n) => near(n, 220)), seen);
  proc("tabA", { typed: 0 }); prompt("tabA");
  const moved = await until((e) => near(thousands(e.text), 130), 6);
  check("typing in the other tab moves the count there", moved.ok, moved.last.text);
  seen = await watch(8, bothWrite("tabA", "tabB", 130, 220));
  check("and it stays there", seen.every((n) => near(n, 130)), seen);

  proc("blank"); seen = await watch(4);
  check("a blank tab changes nothing", seen.every((n) => near(n, 130)), seen);
  proc("fresh", { typed: 0 }); prompt("fresh");
  const waits = await until((e) => thousands(e.text) === null, 6);
  check("a new session shows a dash and a busy icon, not another session's count", waits.ok && /comment/.test(waits.last.icons), `${waits.last.text} [${waits.last.icons}]`);
  seen = await watch(4, () => result("tabB"));
  check("it keeps the dash while the others write", seen.every((n) => n === "-"), seen);
  answer("fresh", 51_000);
  const first = await until((e) => near(thousands(e.text), 51), 6);
  check("its first reply brings its own count", first.ok, first.last.text);
  answer("fresh", 0, "<synthetic>"); seen = await watch(4);
  check("an API error keeps that count", seen.every((n) => n === 51), seen);

  const codexWaits = await until((e) => thousands(e.text) === null, Math.max(1, 58 - (now() - codexSince) / 1000), CODEX);
  check("a new Codex session shows a dash too", codexWaits.ok, codexWaits.last.text);
  codexCount(2, 15_000);
  const codexOwn = await until((e) => near(thousands(e.text), 15), 8, CODEX);
  check("and then its own count", codexOwn.ok, codexOwn.last.text);

  const logs = fs.readdirSync(at("data", "logs"), { recursive: true }).filter((f) => /exthost\.log$/.test(f)).map((f) => fs.readFileSync(at("data", "logs", f), "utf8")).join("\n");
  const errors = logs.split("\n").filter((l) => /\[error\]/i.test(l) && /wat321/i.test(l));
  check("the window's log names WAT321 and no error from it", /activate.*wat321/i.test(logs) && errors.length === 0, errors.slice(0, 3));
} catch (e) {
  check("the check ran to its end", false, e.message);
} finally {
  const browser = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json(), () => null);
  if (browser) await (await connect(browser.webSocketDebuggerUrl))("Browser.close");
  await sleep(3000);
  // Only processes that carry this run's own folder in their command line.
  const mine = `Get-CimInstance Win32_Process -Filter "Name='Code.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(root)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  spawnSync("powershell.exe", ["-NoProfile", "-Command", mine]);
  await sleep(1000);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
for (const r of rows) console.log(`${r.ok ? "pass" : "FAIL"}  ${r.what}\n        seen: ${JSON.stringify(r.seen)}`);
const good = rows.filter((r) => r.ok).length;
console.log(`\n${good} of ${rows.length} pass in ${path.basename(vsix)}, cleaned up: ${!fs.existsSync(root)}`);
process.exit(good === rows.length ? 0 : 1);
