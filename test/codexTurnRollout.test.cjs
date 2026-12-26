// Following one Codex turn in its session file: a resumed session never shows
// the turn before, a new session's file is read from its start, an unchanged
// file isn't read again, and a turn longer than one read still reports its end.
const fs = require("fs");
const os = require("os");
const path = require("path");
const repo = path.resolve(process.argv[2] ?? path.join(__dirname, ".."));
const { openTurnRollout } = require(
  path.join(repo, "out", "WAT321_EPIC_HANDSHAKE", "codexTurn", "turnRollout.js")
);

let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wat321-turn-rollout-"));
let clock = Date.parse("2026-01-01T00:00:00Z");
const stamp = () => new Date((clock += 1000)).toISOString();
const line = (type, payload) => `${JSON.stringify({ timestamp: stamp(), type, payload })}\n`;
const ev = (type, extra = {}) => line("event_msg", { type, ...extra });
const answer = (text) => ev("agent_message", { message: text, phase: "final_answer" });
const call = (name, id) => line("response_item", { type: "function_call", name, call_id: id, arguments: "{}" });
const completeTurn = (text) => ev("task_started") + call("shell_command", "c1") + answer(text) + ev("task_complete");

/** Appends with a real mtime step, so a same-size rewrite is still seen. */
let mtime = Math.floor(Date.now() / 1000) - 1000;
function append(file, text) {
  fs.appendFileSync(file, text);
  mtime += 2;
  fs.utimesSync(file, mtime, mtime);
}

// ---- a resumed thread: the previous turn is never this one's
{
  const file = path.join(dir, "resumed.jsonl");
  append(file, line("session_meta", { cwd: "x" }) + completeTurn("previous answer"));
  const view = openTurnRollout(() => file);
  check("a resumed thread shows no stage before its turn starts", view.stage() === null);
  check("and no reply", view.completedReply() === null);

  append(file, ev("thread_settings_applied"));
  check("a write ahead of task_started is still not the turn", view.stage() === null && view.completedReply() === null);

  append(file, line("response_item", { type: "message", role: "user", content: [] }));
  check("nor is the user message", view.completedReply() === null);

  append(file, ev("task_started"));
  const started = view.stage();
  check("task_started brings the turn into view at received", started?.info.stage === "received", JSON.stringify(started?.info.stage));
  check("with no reply yet", view.completedReply() === null);

  append(file, call("shell_command", "c2"));
  const working = view.stage();
  check("a tool call moves it to working", working?.info.stage === "working" && working.info.activeTool?.name === "shell_command");
  check("and the version moved with the file", working.version > started.version, `${started.version} -> ${working?.version}`);

  append(file, answer("previous answer") + ev("task_complete"));
  check("a reply that reads exactly like the last one is still delivered", view.completedReply() === "previous answer", String(view.completedReply()));
  check("and the stage is complete", view.stage()?.info.stage === "complete");
}

// ---- the stat gate
{
  const file = path.join(dir, "gate.jsonl");
  append(file, line("session_meta", {}));
  const view = openTurnRollout(() => file);
  append(file, ev("task_started") + call("read_file", "c1"));
  const first = view.stage();
  const again = view.stage();
  check("an unchanged file keeps its version", first.version === again.version && first.info === again.info, `${first.version}/${again.version}`);
  const realRead = fs.readSync;
  let reads = 0;
  fs.readSync = (...args) => { reads++; return realRead(...args); };
  view.stage();
  view.completedReply();
  view.stage();
  fs.readSync = realRead;
  check("and is not read again", reads === 0, `${reads} reads`);
}

// ---- a fresh thread whose file appears after the dispatch
{
  const file = path.join(dir, "fresh.jsonl");
  let resolved = null;
  const view = openTurnRollout(() => resolved);
  check("no file yet reads as nothing", view.stage() === null && view.completedReply() === null);
  fs.writeFileSync(file, line("session_meta", {}) + ev("task_started") + answer("first answer") + ev("task_complete"));
  resolved = file;
  check("a file born after the dispatch is read from its start", view.completedReply() === "first answer", String(view.completedReply()));
}

// ---- an old file that was missed at dispatch counts as earlier
{
  const file = path.join(dir, "missed.jsonl");
  fs.writeFileSync(file, line("session_meta", {}) + completeTurn("stale answer"));
  const old = new Date(Date.now() - 3_600_000);
  fs.utimesSync(file, old, old);
  let resolved = null;
  const realStat = fs.statSync;
  // Birth time cannot be set from Node, so the stat is aged for this file.
  fs.statSync = (p, ...rest) => {
    const st = realStat(p, ...rest);
    if (p === file) Object.defineProperty(st, "birthtimeMs", { value: Date.now() - 3_600_000 });
    return st;
  };
  const view = openTurnRollout(() => resolved);
  resolved = file;
  check("an old file found late shows nothing it already held", view.completedReply() === null && view.stage() === null);
  fs.appendFileSync(file, completeTurn("new answer"));
  check("and shows the turn written after that", view.completedReply() === "new answer", String(view.completedReply()));
  fs.statSync = realStat;
}

// ---- a torn task_started line waits for its newline
{
  const file = path.join(dir, "torn.jsonl");
  append(file, line("session_meta", {}));
  const view = openTurnRollout(() => file);
  const whole = ev("task_started");
  append(file, whole.slice(0, 30));
  check("half a task_started line is not the turn", view.stage() === null);
  append(file, whole.slice(30));
  check("the rest of the line brings it into view", view.stage()?.info.stage === "received");
}

// ---- task_started named inside another line is not a start
{
  const file = path.join(dir, "mention.jsonl");
  append(file, line("session_meta", {}));
  const view = openTurnRollout(() => file);
  append(file, line("response_item", { type: "function_call_output", call_id: "c0", output: 'grep hit: {"type":"task_started"}' }));
  check("a mention of task_started in tool output starts nothing", view.stage() === null);
}

// ---- a turn longer than one read still reports its end
{
  const file = path.join(dir, "long.jsonl");
  append(file, line("session_meta", {}) + completeTurn("old"));
  const view = openTurnRollout(() => file);
  const filler = line("response_item", { type: "function_call_output", call_id: "c9", output: "x".repeat(4000) });
  let body = ev("task_started") + call("shell_command", "c9");
  for (let i = 0; i < 120; i++) body += filler;
  append(file, body);
  check("a long turn reads from its newest bytes", view.stage() !== null);
  append(file, answer("long answer") + ev("task_complete"));
  check("and delivers its reply", view.completedReply() === "long answer", String(view.completedReply()));
}

// ---- a second task in the same attempt narrows to the latest
{
  const file = path.join(dir, "second.jsonl");
  append(file, line("session_meta", {}));
  const view = openTurnRollout(() => file);
  append(file, completeTurn("first of two") + ev("task_started") + call("read_file", "c3"));
  check("a later task_started hides the task before it", view.completedReply() === null && view.stage()?.info.stage === "working");
}

// ---- a file rewritten shorter starts over from its end
{
  const file = path.join(dir, "rewritten.jsonl");
  append(file, line("session_meta", {}) + completeTurn("one") + completeTurn("two"));
  const view = openTurnRollout(() => file);
  fs.writeFileSync(file, line("session_meta", {}) + completeTurn("one"));
  mtime += 2;
  fs.utimesSync(file, mtime, mtime);
  check("a rewritten file shows nothing it holds", view.completedReply() === null && view.stage() === null);
  append(file, completeTurn("three"));
  check("and shows what is appended after", view.completedReply() === "three", String(view.completedReply()));
}

// ---- malformed lines never throw
{
  const file = path.join(dir, "malformed.jsonl");
  append(file, line("session_meta", {}));
  const view = openTurnRollout(() => file);
  append(file, ev("task_started") + "null\n" + "7\n" + '"text"\n' + "{broken\n" + line("response_item", { type: "function_call", name: "update_plan", call_id: "p1", arguments: "null" }) + line("response_item", { type: "function_call", name: "update_plan", call_id: "p2", arguments: JSON.stringify({ plan: [null, 3, { step: "a", status: "pending" }] }) }) + answer("survived") + ev("task_complete"));
  let threw = null;
  let reply = null;
  let plan = null;
  try {
    reply = view.completedReply();
    plan = view.stage()?.info.plan;
  } catch (err) {
    threw = err;
  }
  check("null, number, string, and broken lines are skipped", threw === null && reply === "survived", threw ? String(threw) : String(reply));
  check("a plan with null rows keeps its good row", plan?.totalSteps === 1 && plan.steps[0].step === "a", JSON.stringify(plan));
}

// ---- a finished turn with no message, read back past a null line
{
  const file = path.join(dir, "silent.jsonl");
  append(file, line("session_meta", {}));
  const view = openTurnRollout(() => file);
  append(file, ev("task_started") + "null\n" + ev("task_complete"));
  let threw = null;
  let reply = "unset";
  try {
    reply = view.completedReply();
  } catch (err) {
    threw = err;
  }
  check("a complete turn with no message has no reply, and a null line does not throw", threw === null && reply === null, threw ? String(threw) : String(reply));
}

// ---- a line longer than one search read is stepped over
{
  const file = path.join(dir, "giant.jsonl");
  append(file, line("session_meta", {}));
  const view = openTurnRollout(() => file);
  append(file, line("response_item", { type: "function_call_output", call_id: "g1", output: "y".repeat(1_300_000) }));
  check("a giant line alone is not the turn", view.stage() === null);
  append(file, ev("task_started") + answer("after the giant line") + ev("task_complete"));
  check("the turn after it is found", view.completedReply() === "after the giant line", String(view.completedReply()));
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail === 0 ? "ALL PASS" : `${fail} FAILED`} (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
