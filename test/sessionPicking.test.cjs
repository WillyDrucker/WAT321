// Which session the widgets follow and what they show, from the compiled services
// and widgets in a throwaway home with a stand-in for the editor. Each check names
// what the user should see.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { spawnSync } = require("node:child_process");
const out = path.resolve(process.argv[2] ?? path.join(__dirname, "..", "out"));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "wat321-picking-"));
process.env.USERPROFILE = home;
process.env.HOME = home;

const items = {};
class MarkdownString { constructor() { this.value = ""; } appendMarkdown(t) { this.value += t; return this; } }
const vscode = {
  workspace: { workspaceFolders: [{ uri: { fsPath: path.join(home, "work"), scheme: "file" }, name: "work" }], getConfiguration: () => ({ get: (_k, d) => d, inspect: () => undefined }) },
  window: { createStatusBarItem: (id) => (items[id] = { id, text: "", tooltip: "", show() {}, hide() { this.text = "(hidden)"; }, dispose() {} }) },
  StatusBarAlignment: { Left: 1, Right: 2 }, MarkdownString, ThemeColor: class {}, Uri: { file: (p) => ({ fsPath: p }) },
  EventEmitter: class { event() {} fire() {} dispose() {} },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === "vscode" ? vscode : load.call(this, request, ...rest); };
const mod = (p) => require(path.join(out, p));
const { ClaudeSessionTokenService } = mod("WAT321_CLAUDE_SESSION_TOKENS/claudeSessionTokenService.js");
const { ClaudeSessionTokensWidget } = mod("WAT321_CLAUDE_SESSION_TOKENS/claudeSessionTokensWidget.js");
const { isClaudeTurnComplete, readClaudeTurn } = mod("WAT321_CLAUDE_SESSION_TOKENS/claudeTurnClassifier.js");
const { parseLastAssistantText } = mod("WAT321_CLAUDE_SESSION_TOKENS/transcriptParsers.js");
const { CodexSessionTokenService } = mod("WAT321_CODEX_SESSION_TOKENS/codexSessionTokenService.js");
const { CodexSessionTokensWidget } = mod("WAT321_CODEX_SESSION_TOKENS/codexSessionTokensWidget.js");
const { detectResponseComplete } = mod("engine/notifications/responseCompleteDetector.js");
const { EventHub } = mod("engine/eventHub.js");
const { readTail } = mod("engine/fs/fileReaders.js");

const claude = path.join(home, ".claude");
const procs = path.join(claude, "sessions");
fs.mkdirSync(procs, { recursive: true });
const DEAD_PID = spawnSync(process.execPath, ["-e", "0"]).pid;
const bridge = { phase: "idle", ceremonyActive: false, latchedStage: null, heartbeat: null, waitMode: "sync", waitInfo: null, codexEffort: null };
const bridgeStage = { snapshot: () => bridge, onChange: () => ({ dispose() {} }) };

class Window {
  constructor(name, { folder = path.join(home, "work", name) } = {}) {
    for (const f of fs.readdirSync(procs)) fs.rmSync(path.join(procs, f));
    this.ws = folder;
    this.texts = {};
    this.cwds = {};
    this.toasts = [];
    if (folder) fs.mkdirSync(folder, { recursive: true });
  }
  open() {
    this.svc = new ClaudeSessionTokenService(this.ws);
    this.widget = new ClaudeSessionTokensWidget(bridgeStage);
    this.item = Object.values(items).at(-1);
    this.svc.subscribe((s) => this.widget.update(s));
    const events = new EventHub();
    events.on("session.responseComplete", (e) => this.toasts.push(`${e.sessionId}@${e.completionMs}`));
    detectResponseComplete({ provider: "claude", displayName: "Claude", tokenService: this.svc, readTail, parseAssistantText: parseLastAssistantText, isTurnComplete: isClaudeTurnComplete, completedTurnAt: (t) => readClaudeTurn(t).completedAt, shouldParsePreview: () => true, events });
    return this;
  }
  close() { this.widget.dispose(); this.svc.dispose(); }
  /** A Claude process file. `typed` and `started` are seconds ago. */
  proc(id, { app = "claude-vscode", at = this.ws, typed, started = 3600, pid = process.pid, as = id } = {}) {
    this.cwds[id] = at;
    fs.mkdirSync(at, { recursive: true });
    const now = Date.now();
    fs.writeFileSync(path.join(procs, `${as}.json`), JSON.stringify({ pid, sessionId: id, cwd: at, startedAt: now - started * 1000, kind: "interactive", status: "idle", ...(app ? { entrypoint: app } : {}), ...(typed === undefined ? {} : { promptedAt: now - typed * 1000 }) }));
    return this;
  }
  exit(id) { fs.rmSync(path.join(procs, `${id}.json`)); return this; }
  write(id, entry, ago = 0) {
    const at = Date.now() - ago * 1000;
    const cwd = this.cwds[id];
    const dir = path.join(claude, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.jsonl`);
    fs.appendFileSync(file, JSON.stringify({ cwd, version: "2.1.357", timestamp: new Date(at).toISOString(), ...entry }) + "\n");
    fs.utimesSync(file, at / 1000, at / 1000);
    return this;
  }
  prompt(id, ago = 0, text = `title of ${id}`) { return this.write(id, { type: "user", message: { role: "user", content: text } }, ago); }
  result(id, ago = 0) { return this.write(id, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "x" }] } }, ago); }
  assistant(id, tokens, content, ago, model = "claude-opus-5-6") { return this.write(id, { type: "assistant", message: { role: "assistant", model, content, usage: { input_tokens: tokens ? 10 : 0, cache_creation_input_tokens: 0, cache_read_input_tokens: tokens ? tokens - 20 : 0, output_tokens: tokens ? 10 : 0 } } }, ago); }
  tool(id, tokens, ago = 0) { return this.assistant(id, tokens, [{ type: "tool_use", id: "t", name: "Bash", input: {} }], ago); }
  reply(id, tokens, ago = 0) { return this.assistant(id, tokens, [{ type: "text", text: "done" }], ago); }
  placeholder(id, ago = 0) { return this.assistant(id, 0, [{ type: "text", text: "API Error" }], ago, "<synthetic>"); }
  look() {
    this.svc.poll();
    const s = this.svc.getState();
    return { status: s.status, id: s.status === "no-session" ? null : path.basename(this.svc.getActiveTranscriptPath() ?? "", ".jsonl"), shownFrom: s.status === "ok" ? s.session.sessionId : null, tokens: s.status === "ok" ? s.session.contextUsed : null, total: s.status === "ok" ? s.session.workspaceSessionInventory.total : null, source: s.session?.source ?? null, text: this.item.text, tip: typeof this.item.tooltip === "string" ? this.item.tooltip : "(session)" };
  }
  toasted(id) { return new Set(this.toasts.filter((t) => t.startsWith(`${id}@`))).size; }
}

const rows = [];
const check = (group, what, got, want) => rows.push({ ok: JSON.stringify(got) === JSON.stringify(want), group, what, got: JSON.stringify(got), want: JSON.stringify(want) });
/** Two sessions at work: each poll one waits on a tool and the other has
 * just had a result, in turns. Returns how often the followed one moved. */
function bothBusy(w, a, b, rounds = 12) {
  const seen = [];
  for (let i = 0; i < rounds; i++) {
    if (i % 2) w.tool(a, 100000 + i).result(b); else w.result(a).tool(b, 300000 + i);
    seen.push(w.look().shownFrom);
  }
  return { last: seen.at(-1), moves: seen.filter((s, i) => i && s !== seen[i - 1]).length };
}

// --- who is followed -------------------------------------------------
{ const w = new Window("desktop-beside-editor");
  w.proc("editor", { typed: 600 }).prompt("editor", 600).reply("editor", 90000, 590);
  w.proc("desktop", { app: "claude-desktop", typed: 5 }).prompt("desktop", 5).tool("desktop", 300000, 4);
  w.open();
  check("follow", "Desktop at work and typed into last: the editor's session stays", bothBusy(w, "editor", "desktop"), { last: "editor", moves: 0 }); w.close(); }
{ const w = new Window("two-editor-tabs");
  w.proc("tabA", { typed: 600 }).prompt("tabA", 600).tool("tabA", 90000, 5);
  w.proc("tabB", { typed: 60 }).prompt("tabB", 60).tool("tabB", 40000, 5);
  w.open();
  check("follow", "two busy tabs: the one typed into last, with no jumping", bothBusy(w, "tabA", "tabB"), { last: "tabB", moves: 0 });
  w.proc("tabA", { typed: 0 }).prompt("tabA");
  check("follow", "typing in the other tab moves it there at the next look", w.look().shownFrom, "tabA");
  w.result("tabB").tool("tabB", 41000);
  check("follow", "and it stays there while the first keeps working", w.look().shownFrom, "tabA");
  w.exit("tabA");
  check("follow", "closing that tab moves back to the one still open", w.look().shownFrom, "tabB"); w.close(); }
{ const w = new Window("terminal");
  w.proc("editor", { typed: 600 }).prompt("editor", 600).reply("editor", 90000, 590);
  w.proc("term", { app: "cli", typed: 20 }).prompt("term", 20).reply("term", 30000, 10);
  w.open(); check("follow", "a terminal session typed into last is followed", w.look().shownFrom, "term"); w.close(); }
{ const w = new Window("throwaway");
  w.proc("own", { typed: 900 }).prompt("own", 900).reply("own", 90000, 880);
  w.proc("run", { at: path.join(w.ws, "TEMP", "a", "b"), typed: 3 }).prompt("run", 3).tool("run", 20000, 1);
  w.open(); check("follow", "a run in a subfolder never takes over from the project's own session", w.look().shownFrom, "own"); w.close(); }
for (const [label, app] of [["a scripted run", "sdk-cli"], ["a scripted run that inherits the editor's mark", "claude-vscode"]]) {
  const w = new Window(`headless-${app}`);
  w.proc("own", { typed: 900 }).prompt("own", 900).reply("own", 90000, 880);
  w.proc("script", { app, started: 3 }).prompt("script", 3).tool("script", 20000, 1);
  w.open(); check("follow", `${label} in the same folder does not take over`, w.look().shownFrom, "own"); w.close(); }
{ const w = new Window("only-desktop");
  w.proc("blank", { started: 30 }).proc("desktop", { app: "claude-desktop", typed: 60 }).prompt("desktop", 60).tool("desktop", 300000, 1);
  w.open(); check("follow", "Desktop shows when it is the only session, beside a blank tab", w.look().shownFrom, "desktop"); w.close(); }
{ const w = new Window("only-subfolder");
  w.proc("sub", { app: "cli", at: path.join(w.ws, "packages", "app"), typed: 60 }).prompt("sub", 60).reply("sub", 30000, 50);
  w.open(); check("follow", "a session in a subfolder shows when it is the only one", w.look().shownFrom, "sub"); w.close(); }
{ const w = new Window("parent-window");
  w.proc("projA", { at: path.join(w.ws, "a"), typed: 600 }).prompt("projA", 600).tool("projA", 90000, 5);
  w.proc("projB", { at: path.join(w.ws, "b"), typed: 60 }).prompt("projB", 60).tool("projB", 40000, 5);
  w.open(); check("follow", "a window on the parent folder: no jumping between two projects at work", bothBusy(w, "projA", "projB"), { last: "projB", moves: 0 }); w.close(); }
{ const w = new Window("folderless", { folder: "" });
  w.proc("far", { at: path.join(home, "work", "far"), typed: 600 }).prompt("far", 600).tool("far", 90000, 5);
  w.proc("near", { at: path.join(home, "work", "near"), app: "cli", typed: 60 }).prompt("near", 60).tool("near", 40000, 5);
  w.proc("dsk", { at: path.join(home, "work", "dsk"), app: "claude-desktop", typed: 1 }).prompt("dsk", 1).tool("dsk", 40000, 0);
  w.open(); check("follow", "a window with no folder: the last one typed into, Desktop after the rest", bothBusy(w, "far", "near"), { last: "near", moves: 0 }); w.close(); }
{ const w = new Window("older-release");
  w.proc("busy").prompt("busy", 40).tool("busy", 50000, 2);
  w.proc("idle").prompt("idle", 40).reply("idle", 90000, 2);
  w.open(); check("follow", "an older release with no prompt time: the session at work, as before", w.look().shownFrom, "busy"); w.close(); }
{ const w = new Window("reloaded");
  w.proc("older", { started: 20 }).prompt("older", 9000).reply("older", 50000, 8900);
  w.proc("newer", { started: 20 }).prompt("newer", 4000).reply("newer", 90000, 3900);
  w.open(); check("follow", "after a window reload: the session written last, until one is typed into", w.look().shownFrom, "newer"); w.close(); }
{ const w = new Window("crashed");
  w.proc("crashed", { typed: 60, pid: DEAD_PID }).prompt("crashed", 60).reply("crashed", 50000, 50);
  w.proc("running", { typed: 900 }).prompt("running", 900).reply("running", 90000, 880);
  w.open(); check("follow", "a process that died and left its file does not hold the widget", w.look().shownFrom, "running"); w.close(); }
{ const w = new Window("last-known");
  w.cwds.gone = w.ws; w.prompt("gone", 4000).reply("gone", 77000, 3900);
  w.open(); const l = w.look(); check("follow", "nothing open: the project's last session", [l.shownFrom, l.source, l.tokens], ["gone", "lastKnown", 77000]); w.close(); }

// --- what a new session shows ----------------------------------------
{ const w = new Window("fresh");
  w.proc("old", { typed: 600 }).prompt("old", 600).reply("old", 400000, 590).open();
  check("fresh", "before: the old session's own count", [w.look().shownFrom, w.look().tokens], ["old", 400000]);
  w.proc("blank", { started: 5 });
  check("fresh", "a blank tab changes nothing and is not counted", [w.look().shownFrom, w.look().total], ["old", 1]);
  w.proc("blank", { started: 9, typed: 0 });
  check("fresh", "first prompt sent, nothing on disk yet: waiting, no borrowed count", [w.look().status, w.look().tokens], ["waiting", null]);
  w.prompt("blank");
  let l = w.look();
  check("fresh", "prompt on disk, no reply yet: still waiting", [l.status, l.id, l.tokens], ["waiting", "blank", null]);
  check("fresh", "the widget shows a dash and a busy icon", [/ -$/.test(l.text), /comment/.test(l.text), l.tip], [true, true, "This Claude session has no token count yet"]);
  check("fresh", "the usage bars still see the user at work", w.svc.getLastActivityMs() !== null, true);
  w.tool("blank", 51000); l = w.look();
  check("fresh", "its first reply: its own count", [l.shownFrom, l.tokens], ["blank", 51000]);
  w.result("blank").reply("blank", 52000); w.look();
  check("fresh", "its finished turn is announced once", w.toasted("blank"), 1);
  check("fresh", "the old session is not announced", w.toasted("old"), 0); w.close(); }
{ const w = new Window("fresh-quick");
  w.proc("old", { typed: 600 }).prompt("old", 600).reply("old", 400000, 590).open(); w.look();
  w.proc("quick", { typed: 0 }).prompt("quick").reply("quick", 30000); w.look(); w.look();
  check("fresh", "a new session that answers within one look is announced once", w.toasted("quick"), 1); w.close(); }
{ const w = new Window("cleared");
  w.proc("other", { typed: 900 }).prompt("other", 900).reply("other", 120000, 880);
  w.proc("mine", { typed: 60 }).prompt("mine", 60).reply("mine", 400000, 50).open(); w.look();
  w.proc("cleared", { typed: 1, as: "mine" });
  check("fresh", "a cleared session waits and shows no other session's count", [w.look().status, w.look().tokens], ["waiting", null]); w.close(); }
{ const w = new Window("nothing"); w.proc("blank").open(); const l = w.look();
  check("fresh", "a project with only a blank tab: no session", [l.status, l.text, l.tip], ["no-session", "$(claude) -", "No active Claude session"]); w.close(); }
{ const w = new Window("aborted-first");
  w.proc("cut", { typed: 30 }).prompt("cut", 30).write("cut", { type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } }, 20).open();
  check("fresh", "a first turn that was stopped: a dash with the icon at rest", w.look().text, "$(claude) -"); w.close(); }

// --- odd counts -------------------------------------------------------
{ const w = new Window("api-error");
  w.proc("s", { typed: 60 }).prompt("s", 60).reply("s", 150000, 50).open(); w.look();
  w.proc("s", { typed: 1 }).prompt("s", 1); w.look();
  w.placeholder("s");
  check("count", "an API error keeps the count and does not drop it to 0", w.look().tokens, 150000);
  check("count", "and its finished turn is still announced", w.toasted("s"), 1); w.close(); }
{ const w = new Window("tally");
  w.proc("own", { typed: 60 }).prompt("own", 60).reply("own", 90000, 50);
  w.proc("desk", { app: "claude-desktop", typed: 90 }).prompt("desk", 90).reply("desk", 10000, 80);
  w.proc("blank1").proc("blank2").open();
  check("count", "the tooltip counts real sessions and leaves blank tabs out", w.look().total, 2); w.close(); }

// --- toasts -----------------------------------------------------------
{ const w = new Window("toasts");
  w.proc("own", { typed: 60 }).prompt("own", 60).reply("own", 90000, 50);
  w.proc("tab", { typed: 900 }).prompt("tab", 900).tool("tab", 40000, 2);
  w.proc("desk", { app: "claude-desktop", typed: 90 }).prompt("desk", 90).tool("desk", 10000, 2);
  w.proc("run", { at: path.join(w.ws, "TEMP", "x") }).prompt("run", 9).tool("run", 10000, 2);
  w.open(); w.look();
  w.result("tab").reply("tab", 41000).result("desk").reply("desk", 11000).result("run").reply("run", 11000); w.look(); w.look();
  check("toast", "another tab of this window finished: announced", w.toasted("tab"), 1);
  check("toast", "a Desktop session finished: left to Desktop", w.toasted("desk"), 0);
  check("toast", "a run in a subfolder finished: quiet", w.toasted("run"), 0); w.close(); }
{ const w = new Window("toast-desktop-followed");
  w.proc("desk", { app: "claude-desktop", typed: 20 }).prompt("desk", 20).tool("desk", 10000, 2).open(); w.look();
  w.result("desk").reply("desk", 12000); const l = w.look();
  check("toast", "Desktop followed and finished: its count shows, and no second toast", [l.shownFrom, l.tokens, w.toasted("desk")], ["desk", 12000, 0]);
  w.proc("ed", { typed: 0 }).prompt("ed"); w.look(); w.reply("ed", 30000); w.look();
  check("toast", "then the editor's own session is announced as usual", w.toasted("ed"), 1); w.close(); }
{ const w = new Window("toast-desktop-closing");
  w.proc("desk", { app: "claude-desktop", typed: 20 }).prompt("desk", 20).tool("desk", 10000, 2).open(); w.look();
  w.result("desk").reply("desk", 12000).exit("desk"); w.svc.transcripts.invalidate(); const l = w.look();
  check("toast", "a Desktop session that closes as it finishes: still no second toast", [l.source, l.tokens, w.toasted("desk")], ["lastKnown", 12000, 0]); w.close(); }
{ const w = new Window("toast-editor-closing");
  w.proc("ed", { typed: 20 }).prompt("ed", 20).tool("ed", 10000, 2).open(); w.look();
  w.result("ed").reply("ed", 12000).exit("ed"); w.svc.transcripts.invalidate(); w.look();
  check("toast", "the editor's session that closes as it finishes is announced", w.toasted("ed"), 1); w.close(); }
{ const w = new Window("toast-subfolder-followed");
  w.proc("sub", { app: "cli", at: path.join(w.ws, "app"), typed: 20 }).prompt("sub", 20).tool("sub", 10000, 2).open(); w.look();
  w.result("sub").reply("sub", 12000); w.look();
  check("toast", "a subfolder session the widget follows is announced", w.toasted("sub"), 1); w.close(); }

// --- Codex, which shares the waiting rule ------------------------------
{ const ws = path.join(home, "work", "codex"); fs.mkdirSync(ws, { recursive: true });
  const day = path.join(home, ".codex", "sessions", "2026", "12", "25"); fs.mkdirSync(day, { recursive: true });
  const ids = { old: "0199aaaa-0000-7000-8000-000000000001", fresh: "0199aaaa-0000-7000-8000-000000000002" };
  const file = (k) => path.join(day, `rollout-2026-12-25T10-00-0${k === "old" ? 1 : 2}-${ids[k]}.jsonl`);
  const add = (k, type, payload, ago) => { const at = Date.now() - ago * 1000; fs.appendFileSync(file(k), JSON.stringify({ timestamp: new Date(at).toISOString(), type, payload }) + "\n"); fs.utimesSync(file(k), at / 1000, at / 1000); };
  const count = (k, n, ago) => add(k, "event_msg", { type: "token_count", info: { last_token_usage: { total_tokens: n }, model_context_window: 258400 } }, ago);
  add("old", "session_meta", { id: ids.old, cwd: ws }, 600); add("old", "event_msg", { type: "user_message", message: "old" }, 600); count("old", 200000, 590); add("old", "event_msg", { type: "task_complete" }, 589);
  const svc = new CodexSessionTokenService(ws), widget = new CodexSessionTokensWidget(bridgeStage), item = Object.values(items).at(-1);
  svc.subscribe((s) => widget.update(s));
  const look = () => { svc.rollout.lastScan = 0; svc.poll(); const s = svc.getState(); return [s.status, s.status === "ok" ? s.session.contextUsed : null]; };
  check("codex", "the old session's own count", look(), ["ok", 200000]);
  add("fresh", "session_meta", { id: ids.fresh, cwd: ws }, 2); add("fresh", "event_msg", { type: "user_message", message: "new" }, 1);
  check("codex", "a new session with no count yet waits, no borrowed count", look(), ["waiting", null]);
  check("codex", "its first turn moves the icon", /comment.* -$/.test(item.text), true);
  Object.assign(bridge, { phase: "stage", latchedStage: "dispatched", heartbeat: { target: "codex", turnStartedAt: Date.now() } }); look(); widget.refresh();
  check("codex", "a bridge prompt still shows its connecting icon", /debug-(dis)?connect(ed)? -|debug-(dis)?connect(ed)?\) -$/.test(item.text), true);
  Object.assign(bridge, { phase: "idle", latchedStage: null, heartbeat: null });
  count("fresh", 15000, 0);
  check("codex", "its first count: its own", look(), ["ok", 15000]);
  widget.dispose(); svc.dispose(); }

const failed = rows.filter((r) => !r.ok);
for (const r of rows) console.log(`${r.ok ? "pass" : "FAIL"}  ${r.group.padEnd(6)} ${r.what}${r.ok ? "" : `\n              got ${r.got}  want ${r.want}`}`);
console.log(`\n${rows.length - failed.length} of ${rows.length} pass`);
fs.rmSync(home, { recursive: true, force: true });
process.exit(failed.length === 0 ? 0 : 1);
