// Token counts and finished turns, in a throwaway home on a fake clock: the
// Codex models cache and the compact limits that follow it, which turn a toast
// names, a session's fallback transcript, when a model counts as 1M, the cache
// banner, and how often a transcript is read.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const root = process.argv[2] ?? path.join(__dirname, "..");
const outDir = path.resolve(process.argv[3] ?? path.join(root, "out"));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "wat321-stc-"));
process.env.USERPROFILE = home;
process.env.HOME = home;
const ws = path.join(home, "work", "proj");
fs.mkdirSync(ws, { recursive: true });

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "vscode") return { workspace: { workspaceFolders: [{ uri: { fsPath: ws } }] } };
  return origLoad.call(this, request, ...rest);
};
fs.watch = () => ({ on() {}, close() {} });
const realNow = Date.now;
let clock = realNow();
Date.now = () => clock;
const iso = (ms = clock) => new Date(ms).toISOString();
const load = (rel) => require(path.join(outDir, rel));

let passed = 0;
let failed = 0;
function check(label, ok, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || detail === "" ? "" : `\n      ${detail}`}`);
}
function section(name, body) {
  console.log(`--- ${name}`);
  try {
    body();
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name} threw\n      ${String(error?.stack ?? error).split("\n").slice(0, 3).join(" | ")}`);
  }
}
const attempt = (fn) => {
  try {
    return { value: fn() };
  } catch (error) {
    return { error: String(error) };
  }
};

// Every tail read goes through here, so a poll's reads can be counted.
const fileReaders = load("engine/fs/fileReaders.js");
const realReadTail = fileReaders.readTail;
let tailReads = 0;
fileReaders.readTail = (...args) => {
  tailReads++;
  return realReadTail(...args);
};

const claudeHome = load("shared/providers/claude/claudeHome.js");
const codexHome = load("shared/providers/codex/codexHome.js");
const claudeClassifier = load("WAT321_CLAUDE_SESSION_TOKENS/claudeTurnClassifier.js");
const claudeParsers = load("WAT321_CLAUDE_SESSION_TOKENS/transcriptParsers.js");
const { detectResponseComplete } = load("engine/notifications/responseCompleteDetector.js");
const { ClaudeSessionTokenService } = load("WAT321_CLAUDE_SESSION_TOKENS/claudeSessionTokenService.js");
const { CodexSessionTokenService } = load("WAT321_CODEX_SESSION_TOKENS/codexSessionTokenService.js");
const claudeTurnAt = (tail) =>
  typeof claudeClassifier.readClaudeTurn === "function" ? claudeClassifier.readClaudeTurn(tail).completedAt : null;

const line = (entry) => `${JSON.stringify(entry)}\n`;
const userEntry = (text, at = clock, cwd = ws) => ({ type: "user", timestamp: iso(at), cwd, message: { role: "user", content: text } });
const assistantEntry = (text, at = clock, cacheRead = 1_000) => ({
  type: "assistant",
  timestamp: iso(at),
  cwd: ws,
  message: {
    model: "claude-opus-5",
    usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: cacheRead, output_tokens: 50 },
    content: [{ type: "text", text }],
  },
});
const setTime = (file, ms) => fs.utimesSync(file, new Date(ms), new Date(ms));
/** A clean Claude home with the sessions and projects folders. */
function freshClaude() {
  fs.rmSync(path.join(home, ".claude"), { recursive: true, force: true });
  fs.mkdirSync(claudeHome.CLAUDE_SESSIONS_DIR, { recursive: true });
  fs.mkdirSync(claudeHome.CLAUDE_PROJECTS_DIR, { recursive: true });
}
/** One live Claude session: its process file and transcript path. */
function claudeSession(pid, letter, cwd = ws) {
  const sessionId = `${letter.repeat(8)}-0000-4000-8000-${String(pid).padStart(12, "0")}`;
  const dir = path.join(claudeHome.CLAUDE_PROJECTS_DIR, claudeHome.claudeProjectKey(cwd));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(claudeHome.CLAUDE_SESSIONS_DIR, `${pid}.json`),
    JSON.stringify({ pid, sessionId, cwd, startedAt: clock, entrypoint: "cli" })
  );
  return path.join(dir, `${sessionId}.jsonl`);
}
let modelsPad = 0;
function writeModels(windows) {
  modelsPad++;
  fs.mkdirSync(path.dirname(codexHome.CODEX_MODELS_CACHE_PATH), { recursive: true });
  const models = Object.entries(windows).map(([slug, contextWindow]) => ({
    slug,
    context_window: contextWindow,
    effective_context_window_percent: 95,
    description: "x".repeat(modelsPad),
  }));
  fs.writeFileSync(codexHome.CODEX_MODELS_CACHE_PATH, JSON.stringify({ models }));
}

section("models cache boundary", () => {
  const file = load("shared/providers/codex/modelsCacheFile.js");
  const { resolveCompactLimits } = load("WAT321_CODEX_SESSION_TOKENS/compactLimits.js");
  fs.mkdirSync(path.dirname(codexHome.CODEX_MODELS_CACHE_PATH), { recursive: true });
  fs.writeFileSync(
    codexHome.CODEX_MODELS_CACHE_PATH,
    `{"models":[
      {"slug":"m-good","display_name":"Good","visibility":"list","priority":1,"supported_reasoning_levels":[null,{"effort":"low"},{"effort":5},{"effort":"high","description":"H"}],"service_tiers":[null,{"id":"fast"},{"id":3}],"context_window":400000,"effective_context_window_percent":95},
      {"slug":"m-shapes","visibility":"list","priority":2,"display_name":7,"supported_reasoning_levels":"high","service_tiers":{"id":"x"},"context_window":1e400},
      {"slug":"m-pct","context_window":200000,"effective_context_window_percent":250},
      null,
      "text"
    ]}`
  );
  let r = attempt(() => file.cacheFileModelInfo("m-good"));
  check(
    "a null or mistyped reasoning row and tier row are passed over, their siblings kept",
    !r.error && JSON.stringify(r.value.supportedEfforts.map((e) => e.effort)) === '["low","high"]' && JSON.stringify(r.value.serviceTiers.map((t) => t.id)) === '["fast"]',
    JSON.stringify(r)
  );
  r = attempt(() => file.cacheFileSelectableModels());
  check(
    "a list that is not a list reads as empty, and a text that is not text as absent",
    !r.error && r.value.length === 2 && r.value[1].supportedEfforts.length === 0 && r.value[1].serviceTiers.length === 0 && r.value[1].displayName === "m-shapes",
    JSON.stringify(r).slice(0, 300)
  );
  r = attempt(() => file.cacheFileEffortLevels());
  check("the effort levels skip bad rows", !r.error && JSON.stringify(r.value.map((e) => e.effort)) === '["low","high"]', JSON.stringify(r));
  r = attempt(() => file.cacheFileContextWindow("m-shapes"));
  check("an infinite window reads as none", !r.error && r.value === null, JSON.stringify(r));
  r = attempt(() => file.cacheFileContextWindow("m-pct"));
  check("a usable share over 100 reads as none", !r.error && r.value?.contextWindow === 200_000 && r.value?.effectivePct === null, JSON.stringify(r));
  r = attempt(() => resolveCompactLimits(258_400, "m-pct"));
  check("the ceiling then takes the default share", !r.error && r.value.ceilingTokens === 190_000, JSON.stringify(r));
});

section("compact limits follow the models cache", () => {
  const dayDir = path.join(codexHome.CODEX_SESSIONS_DIR, "2026", "12", "20");
  fs.mkdirSync(dayDir, { recursive: true });
  const id = "cccccccc-0000-4000-8000-00000000000c";
  const rollout = path.join(dayDir, `rollout-2026-12-20T10-00-00-${id}.jsonl`);
  const add = (type, payload) => fs.appendFileSync(rollout, line({ timestamp: iso(), type, payload }));
  const tokens = (n) => ({ type: "token_count", info: { last_token_usage: { total_tokens: n, input_tokens: n - 100 }, model_context_window: 258_400 } });
  writeModels({ "gpt-t4": 300_000 });
  add("session_meta", { id, cwd: ws, model: "gpt-t4" });
  add("event_msg", { type: "user_message", message: "t4" });
  add("turn_context", { model: "gpt-t4", effort: "high" });
  add("event_msg", tokens(20_000));
  const svc = new CodexSessionTokenService(ws);
  clock += 1_000;
  svc.triggerPoll();
  const ceiling = () => svc.getState().session?.ceilingTokens;
  check("the first read takes the cache's window", ceiling() === 285_000, String(ceiling()));
  writeModels({ "gpt-t4": 400_000 });
  clock += 3_000;
  svc.triggerPoll();
  check("a rewritten models cache shows with no rollout write", ceiling() === 380_000, String(ceiling()));
  writeModels({ "gpt-t4": 500_000 });
  add("event_msg", tokens(21_000));
  clock += 3_000;
  svc.triggerPoll();
  check("and on a rollout write for the same model", ceiling() === 475_000, String(ceiling()));

  // On the same rollout: a rebroadcast reads it in full and stamps
  // no activity.
  const first = svc.getState().session?.lastActiveAt;
  clock += 60_000;
  svc.rebroadcast();
  const before = tailReads;
  svc.triggerPoll();
  check("Codex: the poll after a rebroadcast reads the rollout in full", tailReads - before >= 1, `${tailReads - before} read(s)`);
  check(
    "Codex: an unchanged rollout is not stamped as fresh activity",
    svc.getState().session?.lastActiveAt === first && svc.getLastActivityMs() === first,
    `${first} became ${svc.getState().session?.lastActiveAt}, clock ${clock}`
  );
  svc.dispose();
});

section("tail reads per Claude poll, and a rebroadcast", () => {
  freshClaude();
  const paths = ["a", "b", "c"].map((letter, i) => claudeSession(5100 + i, letter));
  paths.forEach((p, i) => {
    fs.writeFileSync(p, line(userEntry(`prompt ${i}`, clock - 60_000)) + line(assistantEntry(`answer ${i}`, clock - 50_000)));
    setTime(p, clock - [1_000, 20_000, 30_000][i]);
  });
  const svc = new ClaudeSessionTokenService(ws);
  let before = tailReads;
  clock += 1_000;
  svc.triggerPoll();
  const poll1 = tailReads - before;
  check("the newest session is followed", svc.getActiveTranscriptPath() === paths[0] && svc.getState().status === "ok", svc.getState().status);
  before = tailReads;
  clock += 3_000;
  svc.triggerPoll();
  const poll2 = tailReads - before;
  check("a poll with nothing written reads no tail", poll2 === 0, `${poll2} read(s)`);
  fs.appendFileSync(paths[0], line(assistantEntry("more", clock, 2_000)));
  setTime(paths[0], clock - 500);
  before = tailReads;
  clock += 3_000;
  svc.triggerPoll();
  const poll3 = tailReads - before;
  check("a poll after one write reads that transcript once", poll3 === 1, `${poll3} read(s)`);
  console.log(`      tail reads with three sessions: first poll ${poll1}, idle poll ${poll2}, poll after one write ${poll3}`);
  const last = svc.getState().session?.lastActiveAt;
  svc.rebroadcast();
  before = tailReads;
  clock += 60_000;
  svc.triggerPoll();
  check("Claude: a rebroadcast still rereads the transcript", tailReads - before >= 1, `${tailReads - before} read(s)`);
  check("Claude: activity stays the file's own time", svc.getState().session?.lastActiveAt === last, `${last} became ${svc.getState().session?.lastActiveAt}`);
  svc.dispose();
});

section("another session's turn while the followed one waits", () => {
  freshClaude();
  const a = claudeSession(5201, "d");
  const b = claudeSession(5202, "e");
  fs.writeFileSync(a, line(userEntry("waiting for A", clock - 2_000)));
  fs.writeFileSync(b, line(userEntry("question for B", clock - 30_000)));
  setTime(a, clock - 1_000);
  setTime(b, clock - 25_000);
  const svc = new ClaudeSessionTokenService(ws);
  const events = [];
  const sub = detectResponseComplete({
    provider: "claude",
    displayName: "Claude",
    tokenService: svc,
    readTail: realReadTail,
    parseAssistantText: claudeParsers.parseLastAssistantText,
    isTurnComplete: claudeClassifier.isClaudeTurnComplete,
    completedTurnAt: claudeTurnAt,
    shouldParsePreview: () => true,
    events: { emit: (name, payload) => events.push(payload) },
  });
  clock += 1_000;
  svc.triggerPoll();
  check("the followed session waits for its first answer", svc.getActiveTranscriptPath() === a && svc.getState().status === "waiting", svc.getState().status);
  const answeredAt = clock - 500;
  fs.appendFileSync(b, line(assistantEntry("B is done", answeredAt)));
  setTime(b, clock - 10_000);
  setTime(a, clock - 1_000);
  clock += 3_000;
  svc.triggerPoll();
  check(
    "the other session's finished turn is announced while the followed one waits",
    events.length === 1 && events[0].sessionId === path.basename(b, ".jsonl") && events[0].responsePreview.includes("B is done"),
    JSON.stringify(events)
  );
  check("it carries the time of the entry that finished it", events[0]?.completionMs === answeredAt, `${events[0]?.completionMs} vs ${answeredAt}`);
  sub.dispose();
  svc.dispose();

  // A blank tab is no session, so the one in the subfolder is followed. It is not the window's own, so its
  // finished turns go out only through the widget that follows it.
  freshClaude();
  claudeSession(5301, "f");
  const sub2 = claudeSession(5302, "9", path.join(ws, "sub"));
  fs.writeFileSync(sub2, line(userEntry("long tool call", clock - 200_000, path.join(ws, "sub"))));
  setTime(sub2, clock - 120_000);
  const svc2 = new ClaudeSessionTokenService(ws);
  const calls = [];
  const tracker = svc2.nonActiveTracker;
  const observe = tracker.observe.bind(tracker);
  tracker.observe = (candidates, activeKey, now) => {
    calls.push({ n: candidates.length, activeKey });
    return observe(candidates, activeKey, now);
  };
  clock += 1_000;
  svc2.triggerPoll();
  check(
    "beside a blank tab, the only real session is followed",
    calls.length === 1 && calls[0].n === 0 && calls[0].activeKey === path.basename(sub2, ".jsonl"),
    JSON.stringify(calls)
  );
  svc2.dispose();
});

section("completed-turn identity", () => {
  const { NonActiveCompletionTracker } = load("shared/sessionTokens/nonActiveCompletionTracker.js");
  const tracker = new NonActiveCompletionTracker({
    freshWindowMs: 120_000,
    keyOf: (c) => c.key,
    turnStateOf: (c) => c.turnState,
    completedTurnAtOf: (c) => c.turnAt,
    mtimeOf: (c) => c.mtime,
    buildCompletion: (c, now) => ({ sessionId: c.key, transcriptPath: c.key, label: "b", sessionTitle: "B", completedAtMs: now }),
  });
  const look = (turnState, turnAt, mtime) => tracker.observe([{ key: "B", turnState, turnAt, mtime }], "A", clock);
  look("assistant-done", clock - 5_000, clock - 5_000);
  check("a session first seen finished fires nothing", tracker.drain().length === 0);
  clock += 50_000;
  const second = clock - 1_000;
  look("assistant-done", second, second);
  let out = tracker.drain();
  check("a turn finished between two looks, never seen running, is announced", out.length === 1 && out[0].completedTurnAt === second, JSON.stringify(out));
  clock += 5_000;
  look("assistant-done", second, clock);
  check("a write that finishes no turn fires nothing", tracker.drain().length === 0);
  clock += 1_000;
  look("unknown", null, clock);
  clock += 1_000;
  look("assistant-done", second, clock);
  out = tracker.drain();
  check("a tail read mid-write does not announce the same turn again", out.length === 0, JSON.stringify(out));

  const t1 = clock - 40_000;
  const t2 = clock - 20_000;
  const tail =
    line(userEntry("q1", t1 - 5_000)) +
    line(assistantEntry("first answer", t1)) +
    line(userEntry("q2", t2 - 5_000)) +
    line(assistantEntry("second answer", t2)) +
    line({ type: "system", subtype: "note", timestamp: iso(clock - 1_000) });
  let pending = [
    { sessionId: "B", transcriptPath: "/b.jsonl", label: "b", sessionTitle: "B", completedAtMs: clock, completedTurnAt: t1 },
    { sessionId: "B", transcriptPath: "/b.jsonl", label: "b", sessionTitle: "B", completedAtMs: clock, completedTurnAt: t2 },
  ];
  const listeners = new Set();
  const service = {
    subscribe: (fn) => listeners.add(fn),
    unsubscribe: (fn) => listeners.delete(fn),
    getActiveTranscriptPath: () => "/a.jsonl",
    consumeNonActiveCompletions: () => {
      const taken = pending;
      pending = [];
      return taken;
    },
  };
  const events = [];
  const sub = detectResponseComplete({
    provider: "claude",
    displayName: "Claude",
    tokenService: service,
    readTail: () => tail,
    parseAssistantText: claudeParsers.parseLastAssistantText,
    isTurnComplete: claudeClassifier.isClaudeTurnComplete,
    completedTurnAt: claudeTurnAt,
    shouldParsePreview: () => true,
    events: { emit: (name, payload) => events.push(payload) },
  });
  const emit = (contextUsed) =>
    listeners.forEach((fn) => fn({ status: "ok", session: { contextUsed, label: "a", sessionTitle: "A", lastActiveAt: clock } }));
  // The first emission also announces the followed session's own
  // finished turn, the detector's path-switch case, which is not B's.
  emit(100);
  const ofB = events.filter((e) => e.sessionId === "B");
  check(
    "two queued turns of one session each keep their own time",
    ofB.length === 2 && ofB[0].completionMs === t1 && ofB[1].completionMs === t2,
    JSON.stringify(ofB.map((e) => e.completionMs))
  );
  check(
    "a later turn's text never stands in for an earlier one",
    ofB[0]?.responsePreview === "" && String(ofB[1]?.responsePreview).includes("second answer"),
    JSON.stringify(ofB.map((e) => e.responsePreview))
  );
  events.length = 0;
  emit(200);
  check(
    "the followed session's completion is named by its turn, not its newest line",
    events.length === 1 && events[0].completionMs === t2,
    JSON.stringify(events.map((e) => e.completionMs))
  );
  sub.dispose();

  const codex = load("WAT321_CODEX_SESSION_TOKENS/codexTurnClassifier.js");
  const done = clock - 3_000;
  const rollout =
    line({ timestamp: iso(done - 1_000), type: "event_msg", payload: { type: "agent_message", phase: "final_answer", message: "x" } }) +
    line({ timestamp: iso(done), type: "event_msg", payload: { type: "task_complete" } }) +
    line({ timestamp: iso(clock), type: "event_msg", payload: { type: "token_count" } });
  const reading = attempt(() => codex.readCodexTurn(rollout));
  check("a Codex turn is named by its task_complete", !reading.error && reading.value.kind === "assistant-done" && reading.value.completedAt === done, JSON.stringify(reading));
});

section("the fallback transcript belongs to the workspace", () => {
  freshClaude();
  const { findLastKnownTranscript } = load("WAT321_CLAUDE_SESSION_TOKENS/lastKnownTranscriptScan.js");
  const ours = path.join(home, "work", "a-b");
  const theirs = path.join(home, "work", "a.b");
  const dir = path.join(claudeHome.CLAUDE_PROJECTS_DIR, claudeHome.claudeProjectKey(ours));
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, cwd, ageMs) => {
    const file = path.join(dir, `${name}.jsonl`);
    fs.writeFileSync(file, line(cwd === null ? { type: "summary", summary: "s" } : userEntry("hi", clock - ageMs, cwd)));
    setTime(file, clock - ageMs);
  };
  check("two workspaces share one folder key", claudeHome.claudeProjectKey(ours) === claudeHome.claudeProjectKey(theirs));
  write("t-ours", ours, 60_000);
  write("t-theirs", theirs, 10_000);
  check("another workspace's newer transcript under the same key is passed over", findLastKnownTranscript(ours)?.sessionId === "t-ours", findLastKnownTranscript(ours)?.sessionId);
  write("t-nocwd", null, 5_000);
  check("a transcript naming no cwd is passed over", findLastKnownTranscript(ours)?.sessionId === "t-ours", findLastKnownTranscript(ours)?.sessionId);
  check("the other workspace finds its own", findLastKnownTranscript(theirs)?.sessionId === "t-theirs", findLastKnownTranscript(theirs)?.sessionId);
  if (process.platform === "win32") {
    check("on Windows the cwd matches without regard to case", findLastKnownTranscript(ours.toUpperCase())?.sessionId === "t-ours");
  }
});

section("the 1M proof follows the model and the variant", () => {
  const { SessionContextWindow } = load("WAT321_CLAUDE_SESSION_TOKENS/sessionContextWindow.js");
  const setModel = (model) => {
    fs.mkdirSync(path.dirname(claudeHome.CLAUDE_SETTINGS_PATH), { recursive: true });
    fs.writeFileSync(claudeHome.CLAUDE_SETTINGS_PATH, JSON.stringify(model === null ? {} : { model }));
  };
  setModel(null);
  const w = new SessionContextWindow();
  check("more than 200K proves 1M", w.windowFor("s1", "claude-sonnet-4-6", 300_000) === 1_000_000);
  check("the proof outlives a compact", w.windowFor("s1", "claude-sonnet-4-6", 50_000) === 1_000_000);
  check("a switch to a smaller model drops the proof", w.windowFor("s1", "claude-haiku-4-5", 50_000) === 200_000);
  check("and switching back does not bring it back", w.windowFor("s1", "claude-sonnet-4-6", 50_000) === 200_000);
  setModel("claude-sonnet-4-6[1m]");
  check("the variant setting selects 1M", w.windowFor("s2", "claude-sonnet-4-6", 50_000) === 1_000_000);
  w.windowFor("s2", "claude-sonnet-4-6", 300_000);
  setModel("claude-sonnet-4-6");
  check("a change of the variant setting drops the proof", w.windowFor("s2", "claude-sonnet-4-6", 50_000) === 200_000);
  setModel(null);
});

section("a cache flash belongs to its session", () => {
  const { createCacheBannerLatch } = load("shared/ui/sessionTokens/sessionTokenCacheBannerLatch.js");
  const latch = createCacheBannerLatch();
  const info = (created, read) => ({ outputTokens: 10, totalInputTokens: 100 + created + read, cachedInputTokens: read, cacheCreationTokens: created });
  const data = (sessionId, turnInfo, compact = null) => ({ sessionId, lastCompactTimestamp: compact, claudeTurnInfo: turnInfo });
  latch.observe(data("A", info(0, 50_000)));
  latch.observe(data("A", info(40_000, 1_000)));
  check("a rebuild nobody asked for flashes MISS", /MISS/.test(latch.bannerAt(clock) ?? ""), String(latch.bannerAt(clock)));
  latch.observe(data("B", info(0, 60_000), clock - 3_600_000));
  check("a session change ends the other session's flash", latch.bannerAt(clock + 100) === null, String(latch.bannerAt(clock + 100)));
  latch.observe(data("B", info(0, 60_000), clock - 3_600_000));
  check("an old compact in the new session's tail does not flash", latch.bannerAt(clock + 200) === null, String(latch.bannerAt(clock + 200)));
});

Date.now = realNow;
fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
