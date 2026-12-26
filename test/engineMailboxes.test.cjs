// The engine's mailboxes in a throwaway home, with VS Code stubbed: one window
// claims a prompt, each prompt gets one answer, a refused reply is held and
// delivered later, and a folder that was removed is watched again. Also the
// heartbeat reader, the size limit of the log, the envelope, and which toasts the
// bridge holds back.
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");

const repo = process.argv[2] ?? path.join(__dirname, "..");
const out = process.argv[3] ?? path.join(repo, "out");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "wat321-engine-x-"));
process.env.USERPROFILE = home;
process.env.HOME = home;
const ws = path.join(home, "workspace");
fs.mkdirSync(ws, { recursive: true });

let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n      ${detail}`}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(test, timeoutMs, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (test()) return true;
    await sleep(stepMs);
  }
  return test();
}
const abs = (rel) => path.join(out, ...rel.split("/"));
const has = (rel) => fs.existsSync(abs(rel));

const vscodeStub = {
  workspace: {
    getConfiguration: () => ({ get: (_k, d) => d, has: () => false }),
    workspaceFolders: [{ uri: { fsPath: ws } }],
    onDidChangeConfiguration: () => ({ dispose() {} }),
  },
  window: {
    state: { focused: true },
    createOutputChannel: () => ({ appendLine() {}, info() {}, warn() {}, error() {}, show() {}, dispose() {} }),
    showInformationMessage: async () => undefined,
  },
  extensions: { getExtension: () => undefined },
  commands: { executeCommand: async () => undefined },
};
const captured = { probes: null };
const notifierPath = abs("engine/notifications/toastNotifier.js");
const origLoad = Module._load;
Module._load = function (request, parent, ...rest) {
  if (request === "vscode") return vscodeStub;
  if (request.endsWith("toastNotifier")) {
    let resolved = null;
    try {
      resolved = Module._resolveFilename(request, parent);
    } catch {
      // not ours
    }
    if (resolved === notifierPath) return { setBridgeToastProbes: (p) => (captured.probes = p) };
  }
  return origLoad.call(this, request, parent, ...rest);
};

const { workspaceHash } = require(abs("engine/workspaceHash.js"));
const envelope = require(abs("engine/inbox/envelope.js"));
const { writeInbound } = require(abs("engine/inbox/inboxWriter.js"));
const inboxReader = require(abs("engine/inbox/inboxReader.js"));
const { InboxCoordinator } = require(abs("engine/inbox/inboxCoordinator.js"));
const { EventHub } = require(abs("engine/eventHub.js"));
const heartbeatReader = require(abs("engine/heartbeat/heartbeatReader.js"));
const { writeHeartbeat } = require(abs("engine/heartbeat/heartbeatWriter.js"));
const { appendBoundedLog } = require(abs("engine/fs/boundedLog.js"));
const { OutboundWatcher } = require(abs("engine/dispatcher/outboundWatcher.js"));

const wsHash = workspaceHash(ws);
const EH = path.join(home, ".wat321", "epic-handshake");
const bridgeDir = path.join(home, ".wat321", "clients", wsHash, "bridge");
const ocDispatch = path.join(bridgeDir, "dispatch", "opencode");
const ocInbox = path.join(bridgeDir, "inbox", "opencode");
const ocSent = path.join(bridgeDir, "sent", "opencode");
for (const d of [EH, ocDispatch, ocInbox, ocSent]) fs.mkdirSync(d, { recursive: true });

function openCodePrompt(ageMs = 0, name = null) {
  const id = randomUUID();
  const file = path.join(ocDispatch, `${name ?? id}.md`);
  fs.writeFileSync(
    file,
    ["---", `id: ${id}`, "kind: outbound", "target: opencode", `created_at: ${new Date().toISOString()}`, "alias: Big Pickle", "wait_mode: fire-and-forget", "prompt_preview: do the thing", "---", "", "do the thing", ""].join("\n")
  );
  if (ageMs > 0) {
    const when = new Date(Date.now() - ageMs);
    fs.utimesSync(file, when, when);
  }
  return id;
}
/** Every reply in the OpenCode inbox that answers `promptId`. */
function repliesFor(promptId) {
  if (!fs.existsSync(ocInbox) || !fs.statSync(ocInbox).isDirectory()) return [];
  return fs
    .readdirSync(ocInbox)
    .filter((n) => n.endsWith(".md"))
    .map((n) => fs.readFileSync(path.join(ocInbox, n), "utf8"))
    .filter((text) => text.includes(`reply_to_id: ${promptId}`));
}
function exitedPid() {
  return spawnSync(process.execPath, ["-e", ""]).pid;
}
const promptPath = (id) => path.join(ocDispatch, `${id}.md`);
const claimOf = (id) => `${promptPath(id)}.claim`;
const log = { warnings: [], errors: [] };
const logger = { info() {}, warn: (m) => log.warnings.push(m), error: (m) => log.errors.push(m), show() {}, dispose() {} };
function newWatcher(run) {
  const watcher = new OutboundWatcher(logger);
  watcher.register({ target: "opencode", isAccepting: () => true, run, shutdown: async () => {} });
  return watcher;
}

(async () => {
  // ---- envelope
  const built = envelope.buildInboundEnvelope({ target: "opencode", body: "the answer\n---\nwith a rule", replyToId: "p-1", workspacePath: ws, alias: " Big: Pickle ", error: true });
  const back = envelope.parseEnvelope(envelope.serializeEnvelope(built));
  check("an engine reply reads back as written", back !== null && back.alias === " Big: Pickle " && back.replyToId === "p-1" && back.error === true && back.kind === "inbound" && back.body === "the answer\n---\nwith a rule", JSON.stringify(back));
  const codexReply = ["---", "id: r-1", "chain_id: c-1", "iteration: 1", "source: codex", "target: claude", "source_session_fp: fp", "priority: normal", "intent: blocker", `workspace_path: ${ws}`, "created_at: 2026-01-01T00:00:00.000Z", "reply_to: p-9", "---", "", "body", ""].join("\n");
  const folded = envelope.parseEnvelope(codexReply);
  check("a Codex reply folds onto the engine shape", folded !== null && folded.target === "codex" && folded.kind === "inbound" && folded.replyToId === "p-9" && folded.intent === "blocker", JSON.stringify(folded));
  const codexPrompt = codexReply.replace("source: codex", "source: claude").replace("target: claude", "target: codex").replace("reply_to: p-9", "reply_to: null");
  const foldedPrompt = envelope.parseEnvelope(codexPrompt);
  check("a Codex prompt folds as outbound with no reply id", foldedPrompt !== null && foldedPrompt.kind === "outbound" && foldedPrompt.replyToId === undefined, JSON.stringify(foldedPrompt));
  check("the engine keeps no second envelope writer", envelope.writeEnvelopeAtomic === undefined);

  // ---- inbox writer and reader
  fs.rmSync(ocInbox, { recursive: true, force: true });
  const written = writeInbound(envelope.buildInboundEnvelope({ target: "opencode", body: "one", replyToId: "p-2" }), ws);
  check("a reply lands in an inbox folder that had gone missing", typeof written === "string" && fs.existsSync(written));
  fs.rmSync(ocInbox, { recursive: true, force: true });
  fs.writeFileSync(ocInbox, "not a folder");
  let refused;
  try {
    refused = writeInbound(envelope.buildInboundEnvelope({ target: "opencode", body: "two", replyToId: "p-3" }), ws);
  } catch (err) {
    refused = `threw ${err.code}`;
  }
  check("a reply the inbox refuses is reported", refused === null, String(refused));
  fs.rmSync(ocInbox, { force: true });
  fs.mkdirSync(ocInbox, { recursive: true });
  const lateFile = path.join(ocInbox, "late-1.md");
  fs.writeFileSync(lateFile, envelope.serializeEnvelope(envelope.buildInboundEnvelope({ target: "opencode", body: "late", replyToId: "p-4" })));
  fs.utimesSync(lateFile, new Date(Date.now() - 4_000), new Date(Date.now() - 4_000));
  fs.writeFileSync(path.join(ocInbox, "fresh-1.md"), "fresh");
  if (inboxReader.summarizeLateReplies) {
    const summary = inboxReader.summarizeLateReplies(ws);
    check("one walk gives the pending count and the newest age", summary.pendingCount === 1 && summary.newestAgeMs >= 3_500 && summary.newestAgeMs < 6_000, JSON.stringify(summary));
  } else {
    check("one walk gives the pending count and the newest age", false, "summarizeLateReplies is not exported");
  }
  fs.rmSync(path.join(ocInbox, "fresh-1.md"));

  // ---- inbox coordinator
  const hub = new EventHub();
  const counts = [];
  hub.on("inbox.countChanged", (p) => counts.push(p.to));
  const coordinator = new InboxCoordinator(hub);
  coordinator.start();
  check("the coordinator counts the waiting reply", coordinator.snapshot().pendingCount === 1 && counts.at(-1) === 1, JSON.stringify(counts));
  fs.rmSync(ocInbox, { recursive: true, force: true });
  await sleep(400);
  coordinator.tick();
  check("a removed inbox reads as empty", coordinator.snapshot().pendingCount === 0);
  fs.mkdirSync(ocInbox, { recursive: true });
  coordinator.tick();
  const again = path.join(ocInbox, "late-2.md");
  fs.writeFileSync(again, "late again");
  fs.utimesSync(again, new Date(Date.now() - 4_000), new Date(Date.now() - 4_000));
  const recounted = await until(() => coordinator.snapshot().pendingCount === 1, 2_000);
  check("an inbox made again is watched again, with no poll", recounted, `count ${coordinator.snapshot().pendingCount}`);
  coordinator.dispose();
  fs.rmSync(again, { force: true });

  // ---- heartbeat reader
  const beat = (id, hash, stage = "working") =>
    writeHeartbeat({ dispatchId: id, target: "opencode", workspaceHash: hash, stage, activeTool: null, lastProgressAt: Date.now() });
  beat("hb-old", wsHash);
  const oldBeat = path.join(EH, "turn-heartbeat.hb-old.json");
  fs.utimesSync(oldBeat, new Date(Date.now() - 30_000), new Date(Date.now() - 30_000));
  beat("hb-new", wsHash, "writing");
  beat("hb-other", "0000000000000000");
  fs.writeFileSync(path.join(EH, "turn-heartbeat.hb-null.json"), "null");
  const newest = heartbeatReader.readNewestHeartbeat(wsHash);
  check("the freshest heartbeat of the workspace wins, past a file that holds null", newest !== null && newest.dispatchId === "hb-new", JSON.stringify(newest));
  const realReaddir = fs.readdirSync;
  let scans = 0;
  fs.readdirSync = function (...args) {
    scans++;
    return realReaddir.apply(this, args);
  };
  const followed = heartbeatReader.readNewestHeartbeat(wsHash, "hb-old");
  fs.readdirSync = realReaddir;
  check("a followed turn is read by name, with no folder scan", followed !== null && followed.dispatchId === "hb-old" && scans === 0, `scans ${scans} got ${followed?.dispatchId}`);
  const fallback = heartbeatReader.readNewestHeartbeat(wsHash, "hb-gone");
  check("a followed turn that is gone falls back to the freshest", fallback !== null && fallback.dispatchId === "hb-new");
  check("another workspace's heartbeat is never returned", heartbeatReader.readNewestHeartbeat(wsHash, "hb-other")?.dispatchId === "hb-new");
  for (const f of fs.readdirSync(EH).filter((n) => n.startsWith("turn-heartbeat."))) fs.rmSync(path.join(EH, f));

  // ---- bounded log
  const logPath = path.join(home, "logs", "x.log");
  const CAP = 4_000;
  for (let i = 0; i < 400; i++) appendBoundedLog(logPath, `${String(i).padStart(4, "0")} ${"\u00e9\u00e8\u4e2d".repeat(6)}\n`, CAP);
  const bytes = fs.readFileSync(logPath);
  const text = bytes.toString("utf8");
  check("the log stays under its cap in bytes", bytes.length <= CAP, `${bytes.length} bytes`);
  check("a trimmed log starts on a whole line and ends on the last one", /^\d{4} /.test(text) && text.endsWith(`0399 ${"\u00e9\u00e8\u4e2d".repeat(6)}\n`) && !text.includes("\ufffd"));

  // ---- outbound watcher: claims and the startup sweep
  const stale = openCodePrompt(10 * 60_000);
  const staleHeld = openCodePrompt(10 * 60_000);
  fs.writeFileSync(claimOf(staleHeld), JSON.stringify({ acquiredAt: Date.now(), pid: process.ppid, host: os.hostname(), owner: "another-window" }));
  const fresh = openCodePrompt(1_000);
  const freshHeld = openCodePrompt(1_000);
  fs.writeFileSync(claimOf(freshHeld), JSON.stringify({ acquiredAt: Date.now(), pid: process.ppid, host: os.hostname(), owner: "another-window" }));
  const orphaned = openCodePrompt(1_000);
  fs.writeFileSync(claimOf(orphaned), JSON.stringify({ acquiredAt: Date.now(), pid: exitedPid(), host: os.hostname(), owner: "a-window-that-exited" }));
  fs.writeFileSync(path.join(ocDispatch, "junk.md"), "this is not an envelope");
  const ran = [];
  let watcher = newWatcher(async (request) => {
    ran.push(request.envelope.id);
    return { body: `RAN ${request.envelope.id}` };
  });
  watcher.start();
  await sleep(600);
  check("a stale prompt is answered as abandoned and not run", repliesFor(stale).length === 1 && /abandoned from previous session/.test(repliesFor(stale)[0]) && !ran.includes(stale));
  check("a stale prompt a live window holds is left to it", fs.existsSync(promptPath(staleHeld)) && repliesFor(staleHeld).length === 0 && !ran.includes(staleHeld));
  check("a fresh prompt runs and is answered once", ran.filter((id) => id === fresh).length === 1 && repliesFor(fresh).length === 1);
  check("a fresh prompt a live window holds is not run", !ran.includes(freshHeld) && fs.existsSync(promptPath(freshHeld)));
  check("a prompt whose window exited is picked up", ran.includes(orphaned) && repliesFor(orphaned).length === 1);
  check("a handled prompt is archived under its own name", fs.existsSync(path.join(ocSent, `outbound.${fresh}.md`)) && !fs.existsSync(promptPath(fresh)));
  check("a file that is no prompt is retired with a warning", !fs.existsSync(path.join(ocDispatch, "junk.md")) && log.warnings.length === 1, JSON.stringify(log.warnings));
  const leftClaims = fs.readdirSync(ocDispatch).filter((n) => n.endsWith(".claim")).sort();
  check("only the other window's claims remain", JSON.stringify(leftClaims) === JSON.stringify([`${staleHeld}.md.claim`, `${freshHeld}.md.claim`].sort()), leftClaims.join(" "));

  // ---- a removed dispatch folder is watched again
  fs.rmSync(ocDispatch, { recursive: true, force: true });
  await sleep(500);
  fs.mkdirSync(ocDispatch, { recursive: true });
  const afterRemoval = openCodePrompt(0);
  const recovered = await until(() => repliesFor(afterRemoval).length === 1, 8_000);
  check("a prompt in a dispatch folder made again still runs", recovered && ran.includes(afterRemoval));
  await watcher.dispose();

  // ---- a reply the inbox refuses is held and delivered once
  fs.rmSync(ocInbox, { recursive: true, force: true });
  fs.writeFileSync(ocInbox, "not a folder");
  const returning = path.join(EH, `returning.${wsHash}.flag`);
  fs.rmSync(returning, { force: true });
  watcher = newWatcher(async (request) => ({ body: `RAN ${request.envelope.id}` }));
  watcher.start();
  const held = openCodePrompt(0);
  await sleep(600);
  check("a refused reply plays no return beat and keeps its prompt", !fs.existsSync(returning) && fs.existsSync(promptPath(held)));
  fs.rmSync(ocInbox, { force: true });
  const deliveredLate = await until(() => repliesFor(held).length === 1, 4_000);
  check("the held reply is delivered on a later try", deliveredLate && /RAN /.test(repliesFor(held)[0] ?? ""));
  check("the return beat and the archive follow the delivery", fs.existsSync(returning) && !fs.existsSync(promptPath(held)) && !fs.existsSync(claimOf(held)));
  await sleep(1_200);
  check("the held reply is delivered once", repliesFor(held).length === 1);
  await watcher.dispose();

  // ---- a stale prompt's notice the inbox refused is retried, and the
  // prompt never runs
  fs.rmSync(ocInbox, { recursive: true, force: true });
  fs.writeFileSync(ocInbox, "not a folder");
  const staleRefused = openCodePrompt(10 * 60_000);
  const ranAfterSweep = [];
  watcher = newWatcher(async (request) => {
    ranAfterSweep.push(request.envelope.id);
    return { body: `RAN ${request.envelope.id}` };
  });
  watcher.start();
  await sleep(600);
  check("a stale prompt whose notice the inbox refused is retired, not run", !ranAfterSweep.includes(staleRefused) && !fs.existsSync(promptPath(staleRefused)));
  fs.rmSync(ocInbox, { force: true });
  const noticeLate = await until(() => repliesFor(staleRefused).length === 1, 8_000);
  check("its abandoned notice is delivered on a later try", noticeLate && /abandoned from previous session/.test(repliesFor(staleRefused)[0] ?? ""));
  await sleep(1_200);
  check("the notice is delivered once and the prompt never ran", repliesFor(staleRefused).length === 1 && !ranAfterSweep.includes(staleRefused));
  await watcher.dispose();

  // ---- shutdown answers an in-flight dispatch once
  watcher = newWatcher(
    (request) =>
      new Promise((resolve) => {
        request.signal.addEventListener("abort", () => resolve({ body: "[Dispatch aborted.]", error: true }));
      })
  );
  watcher.start();
  const inFlight = openCodePrompt(0);
  await until(() => fs.existsSync(claimOf(inFlight)), 2_000);
  await watcher.dispose();
  await sleep(300);
  const outcomes = repliesFor(inFlight);
  check("shutdown leaves one reply for an in-flight dispatch", outcomes.length === 1 && /cancelled by VS Code shutdown/.test(outcomes[0]), `${outcomes.length} replies`);
  check("shutdown archives the prompt and releases its claim", !fs.existsSync(promptPath(inFlight)) && !fs.existsSync(claimOf(inFlight)) && fs.existsSync(path.join(ocSent, `outbound.${inFlight}.md`)));

  // ---- toast probes
  if (has("WAT321_EPIC_HANDSHAKE/bridgeToastProbes.js")) {
    const { wireBridgeToastProbes } = require(abs("WAT321_EPIC_HANDSHAKE/bridgeToastProbes.js"));
    const record = require(abs("WAT321_EPIC_HANDSHAKE/codexThread/threadRecord.js"));
    const flags = require(abs("WAT321_EPIC_HANDSHAKE/codexTurn/turnFlags.js"));
    const ehPaths = require(abs("WAT321_EPIC_HANDSHAKE/epicHandshakePaths.js"));
    record.saveBridgeThreadRecord({ ...record.loadBridgeThreadRecord(ws), threadId: "bridge-thread" });
    const wired = wireBridgeToastProbes();
    const probes = captured.probes;
    flags.writeInFlightFlag(ws);
    check("a bridge turn holds its own session's Codex toast", probes.isActive("bridge-thread") === true);
    check("a Codex session beside the bridge keeps its toast", probes.isActive("some-other-session") === false);
    flags.clearInFlightFlag(ws);
    check("an idle bridge holds nothing", probes.isActive("bridge-thread") === false);
    flags.writeSuppressCodexToast(ws);
    check("another session does not use up the bridge's delivery mark", probes.consumeCompletion("some-other-session") === false && fs.existsSync(ehPaths.suppressCodexToastFlagPath(wsHash)));
    check("the bridge session's late completion is held once", probes.consumeCompletion("bridge-thread") === true && probes.consumeCompletion("bridge-thread") === false);
    wired.dispose();
  }
})()
  .catch((err) => {
    failed++;
    console.log(`FAIL  the test itself threw: ${err?.stack || err}`);
  })
  .finally(() => {
    fs.rmSync(home, { recursive: true, force: true });
    console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
    process.exit(failed === 0 ? 0 : 1);
  });
