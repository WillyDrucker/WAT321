// A packed .vsix in a real VS Code: made-up sessions work side by side, and the status bar has to follow the
// right one. About a minute.
// Usage: node test/window/sessions.mjs <file.vsix> [screenshot.png]
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { check, report } from "./checks.mjs";
import { HiddenWindow, sleep } from "./hiddenWindow.mjs";

const [, , vsix, screenshot] = process.argv;
const CLAUDE = "wat321.sessiontokens";
const CODEX = "wat321.codexsessiontokens";
const window = new HiddenWindow();
const { home, workspace } = window;
const processes = join(home, ".claude", "sessions");
const transcripts = join(home, ".claude", "projects", workspace.replace(/[^a-zA-Z0-9]/g, "-"));
const today = new Date().toISOString().slice(0, 10);
const rollouts = join(home, ".codex", "sessions", ...today.split("-"));
for (const folder of [processes, transcripts, rollouts]) mkdirSync(folder, { recursive: true });

/** A Claude process. `typed` is how many seconds ago somebody typed into it, and none means a blank tab. */
function claude(id, { entrypoint = "claude-vscode", typed } = {}) {
  const startedAt = Date.now() - 3_600_000;
  const promptedAt = typed === undefined ? undefined : Date.now() - typed * 1000;
  writeFileSync(
    join(processes, `${id}.json`),
    JSON.stringify({ pid: process.pid, sessionId: id, cwd: workspace, startedAt, kind: "interactive", entrypoint, promptedAt })
  );
}
const exit = (id) => rmSync(join(processes, `${id}.json`), { force: true });

function write(id, type, content, message = {}) {
  const entry = { type, cwd: workspace, version: "2.1.357", timestamp: new Date().toISOString(), message: { role: type, content, ...message } };
  appendFileSync(join(transcripts, `${id}.jsonl`), `${JSON.stringify(entry)}\n`);
}
const prompt = (id) => write(id, "user", `title of ${id}`);
const result = (id) => write(id, "user", [{ type: "tool_result", tool_use_id: "t", content: "x" }]);
function answer(id, tokens, model = "claude-opus-5-6") {
  const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: tokens, output_tokens: 0 };
  write(id, "assistant", [{ type: "tool_use", id: "t", name: "Bash", input: {} }], { model, usage });
}
/** Two sessions that take turns at work, one second each. */
const bothWork = (a, b, tokensA, tokensB) => (second) => {
  const [busy, waits, tokens] = second % 2 ? [a, b, tokensA] : [b, a, tokensB];
  answer(busy, (tokens + second) * 1000);
  result(waits);
};

function rollout(number, type, payload) {
  const id = `0199aaaa-0000-7000-8000-00000000000${number}`;
  const entry = { timestamp: new Date().toISOString(), type, payload: payload ?? { id, cwd: workspace } };
  appendFileSync(join(rollouts, `rollout-${today}T10-00-0${number}-${id}.jsonl`), `${JSON.stringify(entry)}\n`);
}
const codexCount = (number, tokens) =>
  rollout(number, "event_msg", { type: "token_count", info: { last_token_usage: { total_tokens: tokens }, model_context_window: 258400 } });

/** The count an item shows in thousands, or null for a dash. */
function thousands({ text }) {
  const [, number, unit] = /(\d+(?:\.\d+)?)\s*([km])/i.exec(text) ?? [];
  return number === undefined ? null : Number(number) * (/m/i.test(unit) ? 1000 : 1);
}
const near = (count, base) => typeof count === "number" && Math.abs(count - base) < 20;

/** Looks four times a second while `step` runs once a second. Returns each count it saw, in order. */
async function watch(seconds, step = () => {}) {
  const seen = [];
  for (let i = 0; i < seconds * 4; i++) {
    if (i % 4 === 0) step(i / 4);
    const item = await window.item(CLAUDE);
    const count = thousands(item) ?? (item.text || "-");
    if (count !== seen.at(-1)) seen.push(count);
    await sleep(250);
  }
  return seen;
}
async function until(isTrue, seconds, name = CLAUDE) {
  let last;
  for (let i = 0; i < seconds * 4; i++) {
    last = await window.item(name);
    if (isTrue(last)) return { ok: true, last };
    await sleep(250);
  }
  return { ok: false, last };
}

try {
  window.install(vsix);
  claude("mine", { typed: 600 });
  prompt("mine");
  answer("mine", 100_000);
  claude("desk", { entrypoint: "claude-desktop", typed: 5 });
  prompt("desk");
  answer("desk", 300_000);
  rollout(1, "session_meta");
  rollout(1, "event_msg", { type: "user_message", message: "old" });
  codexCount(1, 200_000);
  rollout(1, "event_msg", { type: "task_complete" });
  await window.open();
  const up = await until((item) => thousands(item) !== null, 60);
  check("the widget comes up in the window", up.ok, up.last.text);

  let seen = await watch(16, bothWork("mine", "desk", 100, 300));
  check("editor and Desktop both at work: the count stays on the editor's session", seen.every((n) => near(n, 100)), seen);
  if (screenshot) await window.screenshot(screenshot);

  const before = await until((item) => near(thousands(item), 200), 5, CODEX);
  check("Codex shows its session's count", before.ok, before.last.text);
  rollout(2, "session_meta");
  rollout(2, "event_msg", { type: "user_message", message: "new" });
  const codexSince = Date.now();

  exit("mine");
  exit("desk");
  claude("tabA", { typed: 600 });
  prompt("tabA");
  answer("tabA", 130_000);
  claude("tabB", { typed: 60 });
  prompt("tabB");
  answer("tabB", 220_000);
  await until((item) => near(thousands(item), 220), 6);
  seen = await watch(12, bothWork("tabA", "tabB", 130, 220));
  check("two busy tabs: the one typed into last stays", seen.every((n) => near(n, 220)), seen);
  claude("tabA", { typed: 0 });
  prompt("tabA");
  const moved = await until((item) => near(thousands(item), 130), 6);
  check("typing in the other tab moves the count there", moved.ok, moved.last.text);
  seen = await watch(8, bothWork("tabA", "tabB", 130, 220));
  check("and it stays there", seen.every((n) => near(n, 130)), seen);

  claude("blank");
  seen = await watch(4);
  check("a blank tab changes nothing", seen.every((n) => near(n, 130)), seen);
  claude("fresh", { typed: 0 });
  prompt("fresh");
  const waits = await until((item) => thousands(item) === null, 6);
  check("a new session shows a dash and a busy icon", waits.ok && /comment/.test(waits.last.icons), waits.last);
  seen = await watch(4, () => result("tabB"));
  check("it keeps the dash while the others write", seen.every((n) => n === "-"), seen);
  answer("fresh", 51_000);
  const first = await until((item) => near(thousands(item), 51), 6);
  check("its first reply brings its own count", first.ok, first.last.text);
  answer("fresh", 0, "<synthetic>");
  seen = await watch(4);
  check("an API error keeps that count", seen.every((n) => n === 51), seen);

  const codexWaits = await until((item) => thousands(item) === null, Math.max(1, 58 - (Date.now() - codexSince) / 1000), CODEX);
  check("a new Codex session shows a dash too", codexWaits.ok, codexWaits.last.text);
  codexCount(2, 15_000);
  const codexOwn = await until((item) => near(thousands(item), 15), 8, CODEX);
  check("and then its own count", codexOwn.ok, codexOwn.last.text);

  const log = window.log();
  const errors = log.filter((line) => /\[error\]/i.test(line));
  check("the window's log names WAT321 and no error from it", log.some((line) => /activate/i.test(line)) && errors.length === 0, errors);
} catch (error) {
  check("the script ran to its end", false, error.message);
}
check("nothing of the window is left", await window.remove());
report(`sessions in ${basename(vsix)}`);
