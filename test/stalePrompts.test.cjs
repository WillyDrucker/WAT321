// Prompts an earlier window left behind: at startup the Codex dispatcher answers
// an old one as abandoned and still runs a fresh one, and the engine's watcher
// sweeps only its own folders. No turn runs.
const Module = require("module");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { randomUUID } = require("crypto");

const repo = path.resolve(process.argv[2] ?? path.join(__dirname, ".."));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "wat321-stale-check-"));
process.env.USERPROFILE = home;
process.env.HOME = home;
const ws = path.join(home, "workspace");
fs.mkdirSync(ws, { recursive: true });

const vscodeStub = {
  workspace: {
    getConfiguration: () => ({ get: (_k, d) => d, has: () => false }),
    workspaceFolders: [{ uri: { fsPath: ws } }],
    onDidChangeConfiguration: () => ({ dispose() {} }),
  },
  window: { createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }) },
  extensions: { getExtension: () => undefined },
  commands: { executeCommand: async () => undefined },
};
const ran = [];
const origLoad = Module._load;
Module._load = function (request) {
  if (request === "vscode") return vscodeStub;
  // The turn itself is replaced, so no app-server starts.
  if (request === "./codexTurnDispatch") {
    return {
      dispatchTurn: async (_deps, env) => {
        ran.push(env.id);
        return `RAN ${env.id}`;
      },
    };
  }
  return origLoad.apply(this, arguments);
};

const out = path.join(repo, "out");
const { workspaceHash } = require(path.join(out, "engine", "workspaceHash.js"));
const { CodexDispatcher } = require(path.join(out, "WAT321_EPIC_HANDSHAKE", "codexTurn", "codexDispatcher.js"));
const { OutboundWatcher } = require(path.join(out, "engine", "dispatcher", "outboundWatcher.js"));

const wsHash = workspaceHash(ws);
const EH = path.join(home, ".wat321", "epic-handshake");
const inboxCodex = path.join(EH, "inbox", "codex", wsHash);
const inboxClaude = path.join(EH, "inbox", "claude", wsHash);
const sentCodex = path.join(EH, "sent", "codex", wsHash);
const bridgeDir = path.join(home, ".wat321", "clients", wsHash, "bridge");
const ocDispatch = path.join(bridgeDir, "dispatch", "opencode");
const ocInbox = path.join(bridgeDir, "inbox", "opencode");
for (const d of [inboxCodex, inboxClaude, ocDispatch, ocInbox]) fs.mkdirSync(d, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n      ${detail}`}`);
};
const logger = { info() {}, warn() {}, error() {}, show() {} };

function codexPrompt(ageMs) {
  const id = randomUUID();
  const file = path.join(inboxCodex, `${id}.md`);
  fs.writeFileSync(
    file,
    ["---", `id: ${id}`, `chain_id: ${id}`, "iteration: 0", "source: claude", "target: codex", "source_session_fp: check", "priority: normal", "intent: question", `workspace_path: ${ws}`, `created_at: ${new Date().toISOString()}`, "reply_to: null", "wait_mode: fire-and-forget", "---", "", "do the thing", ""].join("\n")
  );
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(file, when, when);
  return id;
}
function openCodePrompt(ageMs) {
  const id = randomUUID();
  const file = path.join(ocDispatch, `${id}.md`);
  fs.writeFileSync(
    file,
    ["---", `id: ${id}`, "kind: outbound", "target: opencode", `created_at: ${new Date().toISOString()}`, "alias: Big Pickle", "wait_mode: fire-and-forget", "prompt_preview: do the thing", "---", "", "do the thing", ""].join("\n")
  );
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(file, when, when);
  return id;
}
/** The text of the reply in `dir` that answers `promptId`, or null. */
function replyFor(dir, promptId) {
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".md"))) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    if (text.includes(`reply_to: ${promptId}`) || text.includes(`reply_to_id: ${promptId}`)) return text;
  }
  return null;
}

(async () => {
  // --- Codex dispatcher: an old prompt is abandoned, a fresh one runs
  const oldId = codexPrompt(10 * 60_000);
  const freshId = codexPrompt(30_000);
  const heldId = codexPrompt(10 * 60_000);
  fs.writeFileSync(path.join(inboxCodex, `${heldId}.md.claim`), JSON.stringify({ acquiredAt: Date.now() }));

  const dispatcher = new CodexDispatcher(ws, logger);
  dispatcher.start();
  await sleep(1500);

  const oldReply = replyFor(inboxClaude, oldId);
  check("old prompt is answered as abandoned", Boolean(oldReply) && /Abandoned\. This prompt was queued 10 minutes ago/.test(oldReply) && /^intent: blocker$/m.test(oldReply), oldReply ?? "no reply");
  check("old prompt never reached a turn", !ran.includes(oldId));
  check("old prompt left the inbox for sent", !fs.existsSync(path.join(inboxCodex, `${oldId}.md`)) && fs.existsSync(path.join(sentCodex, `${oldId}.md`)));
  const freshReply = replyFor(inboxClaude, freshId);
  check("fresh prompt ran", ran.includes(freshId) && Boolean(freshReply) && freshReply.includes(`RAN ${freshId}`), freshReply ?? "no reply");
  check("a prompt another window holds is left alone", fs.existsSync(path.join(inboxCodex, `${heldId}.md`)) && replyFor(inboxClaude, heldId) === null && !ran.includes(heldId));

  // A prompt that arrives after start runs, however it is dated later.
  const lateId = codexPrompt(0);
  await sleep(1500);
  check("a prompt that arrives after start runs", ran.includes(lateId) && Boolean(replyFor(inboxClaude, lateId)));
  check("no claim file is left behind", !fs.readdirSync(inboxCodex).some((f) => f.endsWith(".claim") && !f.startsWith(heldId)));
  await dispatcher.stop();
  fs.rmSync(path.join(inboxCodex, `${heldId}.md`), { force: true });
  fs.rmSync(path.join(inboxCodex, `${heldId}.md.claim`), { force: true });

  // --- Engine outbound watcher: sweeps its own folders only
  const codexStale = codexPrompt(10 * 60_000);
  const ocStale = openCodePrompt(10 * 60_000);
  const ocFresh = openCodePrompt(1_000);
  const repliesBefore = fs.readdirSync(inboxClaude).length;
  const watcher = new OutboundWatcher();
  const handled = [];
  watcher.register({
    target: "opencode",
    isAccepting: () => true,
    run: async (request) => {
      handled.push({ id: request.envelope.id, workspacePath: request.workspacePath });
      return { body: `RAN ${request.envelope.id}` };
    },
    shutdown: async () => {},
  });
  watcher.start();
  await sleep(800);

  const ocStaleReply = replyFor(ocInbox, ocStale);
  check("stale OpenCode prompt is answered as abandoned", Boolean(ocStaleReply) && /abandoned from previous session/.test(ocStaleReply), ocStaleReply ?? "no reply");
  check("stale OpenCode prompt was not run", !handled.some((h) => h.id === ocStale));
  check("fresh OpenCode prompt ran with the workspace path", handled.some((h) => h.id === ocFresh && h.workspacePath === ws) && Boolean(replyFor(ocInbox, ocFresh)));
  check("the watcher left the Codex inbox alone", fs.existsSync(path.join(inboxCodex, `${codexStale}.md`)) && fs.readdirSync(inboxClaude).length === repliesBefore);
  await watcher.dispose();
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
