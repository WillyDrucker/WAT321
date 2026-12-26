// The late-reply menus in a throwaway home, with VS Code stubbed: a reply is
// taken before it's copied, one that another reader took copies nothing, a copy
// that fails puts the reply back, discard counts what it moved, and a reply a
// running call waits for isn't offered.
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");

const repo = process.argv[2] ?? path.join(__dirname, "..");
const out = process.argv[3] ?? path.join(repo, "out");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "wat321-late-"));
process.env.USERPROFILE = home;
process.env.HOME = home;
const workspace = path.join(home, "ws");
fs.mkdirSync(workspace, { recursive: true });

let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
}

// ---- VS Code stub
const ui = { picks: [], clipboard: [], info: [], warnings: [], clipboardThrows: false, confirm: "Discard" };
class ThemeIcon {
  constructor(id) {
    this.id = id;
  }
}
const vscodeStub = {
  ThemeIcon,
  QuickPickItemKind: { Separator: -1 },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: workspace } }],
    getConfiguration: () => ({ get: (_key, fallback) => fallback }),
  },
  window: {
    showQuickPick: async (items) => {
      const next = ui.picks.shift();
      return next ? next(items) : undefined;
    },
    showInformationMessage: async (msg) => void ui.info.push(msg),
    showWarningMessage: async (msg) => {
      ui.warnings.push(msg);
      return ui.confirm;
    },
    showErrorMessage: async (msg) => void ui.warnings.push(msg),
  },
  env: {
    clipboard: {
      writeText: async (text) => {
        if (ui.clipboardThrows) throw new Error("clipboard refused");
        ui.clipboard.push(text);
      },
    },
  },
  commands: { executeCommand: async () => undefined },
};
const realLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "vscode") return vscodeStub;
  return realLoad.call(this, request, parent, isMain);
};

const pickers = require(path.join(out, "WAT321_EPIC_HANDSHAKE", "statusBar", "lateReplyPickers.js"));
const reader = require(path.join(out, "engine", "inbox", "inboxReader.js"));
const { workspaceHash } = require(path.join(out, "engine", "workspaceHash.js"));
const wsHash = workspaceHash(workspace);
const EH = path.join(home, ".wat321", "epic-handshake");
const inbox = path.join(EH, "inbox", "claude", wsHash);
const sent = path.join(EH, "sent", "claude", wsHash);
const sidecarPath = path.join(EH, `wait-status.${wsHash}.json`);
fs.mkdirSync(inbox, { recursive: true });

/** The offered list on a build that has one, else the plain listing the
 * menu used before. */
const offered = () =>
  typeof pickers.listOfferedLateReplies === "function"
    ? pickers.listOfferedLateReplies(workspace)
    : reader.listLateReplies(workspace);

/** A Codex reply to `promptId`, landed `ageMs` ago. Returns its file name. */
function codexReply(promptId, body, ageMs = 30_000) {
  const id = randomUUID();
  const file = path.join(inbox, `${id}.md`);
  fs.writeFileSync(
    file,
    ["---", `id: ${id}`, `chain_id: ${promptId}`, "iteration: 1", "source: codex", "target: claude", "source_session_fp: check", "priority: normal", "intent: assessment", `workspace_path: ${workspace}`, `created_at: ${new Date().toISOString()}`, `reply_to: ${promptId}`, "---", "", body, ""].join("\n")
  );
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(file, when, when);
  return `${id}.md`;
}
const inInbox = (name) => fs.existsSync(path.join(inbox, name));
const inSent = (name) => fs.existsSync(path.join(sent, name));
const rowFor = (items, name) => items.find((i) => i.rowKind === "reply" && i.reply.filename === name);
function clearInbox() {
  for (const dir of [inbox, sent]) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(inbox, { recursive: true });
  Object.assign(ui, { picks: [], clipboard: [], info: [], warnings: [], clipboardThrows: false });
}
function sidecar(promptId, extra = {}) {
  fs.mkdirSync(EH, { recursive: true });
  fs.writeFileSync(
    sidecarPath,
    JSON.stringify({ envelopeId: promptId, workspaceHash: wsHash, target: "codex", timeoutSec: 600, startedAt: Date.now(), mode: "adaptive", ...extra })
  );
}
const exitedPid = () => spawnSync(process.execPath, ["-e", ""]).pid;

(async () => {
  // ---- copy: the reply is taken first
  clearInbox();
  const plain = codexReply(randomUUID(), "PLAIN");
  ui.picks.push((items) => rowFor(items, plain));
  await pickers.showLateRepliesPicker(offered(), false, async () => {});
  check("a picked reply is copied", ui.clipboard.length === 1 && ui.clipboard[0] === "PLAIN", JSON.stringify(ui.clipboard));
  check("and moved to the sent archive", !inInbox(plain) && inSent(plain));

  // ---- a stale row another reader took copies nothing
  clearInbox();
  const stale = codexReply(randomUUID(), "TAKEN-ELSEWHERE");
  const list = offered();
  ui.picks.push((items) => {
    fs.mkdirSync(sent, { recursive: true });
    fs.renameSync(path.join(inbox, stale), path.join(sent, stale));
    return rowFor(items, stale);
  });
  await pickers.showLateRepliesPicker(list, false, async () => {});
  check("a row another reader took since the list was read copies nothing", ui.clipboard.length === 0, JSON.stringify(ui.clipboard));
  check("and says it was taken", ui.info.some((m) => /already taken/.test(m)), JSON.stringify(ui.info));

  // ---- a refused copy puts the reply back
  clearInbox();
  const refused = codexReply(randomUUID(), "REFUSED");
  ui.clipboardThrows = true;
  ui.picks.push((items) => rowFor(items, refused));
  let threw = null;
  try {
    await pickers.showLateRepliesPicker(offered(), false, async () => {});
  } catch (err) {
    threw = err;
  }
  check("a copy the clipboard refused does not escape the picker", threw === null, String(threw));
  check("and the reply stays in the inbox", inInbox(refused) && !inSent(refused));
  check("and the user is told", ui.warnings.some((m) => /could not be copied/.test(m)), JSON.stringify(ui.warnings));

  // ---- discard counts what it moved
  clearInbox();
  const keep = codexReply(randomUUID(), "D1");
  const gone = codexReply(randomUUID(), "D2");
  const discardList = offered();
  fs.mkdirSync(sent, { recursive: true });
  fs.renameSync(path.join(inbox, gone), path.join(sent, gone));
  await pickers.discardAllLateReplies(discardList);
  check("discard moves what is still there", !inInbox(keep) && inSent(keep));
  check("and counts only what it moved", ui.info.some((m) => m === "Discarded 1 late reply."), JSON.stringify(ui.info));

  // ---- the live-wait rule
  clearInbox();
  const waited = randomUUID();
  const held = codexReply(waited, "HELD", 30_000);
  const other = codexReply(randomUUID(), "OTHER", 30_000);
  sidecar(waited, { pid: process.pid, host: os.hostname() });
  let names = offered().map((r) => r.filename);
  check("a reply a running wait holds is not offered, however old", !names.includes(held) && names.includes(other), names.join(","));
  sidecar(waited, { pid: exitedPid(), host: os.hostname() });
  names = offered().map((r) => r.filename);
  check("a reply whose wait's server exited is offered", names.includes(held), names.join(","));
  sidecar(waited, { pid: process.pid, host: os.hostname(), startedAt: Date.now() - 700_000 });
  names = offered().map((r) => r.filename);
  check("a reply whose wait ran past its budget is offered", names.includes(held), names.join(","));
  sidecar(waited);
  names = offered().map((r) => r.filename);
  check("an older runtime's sidecar does not hold a reply past a few seconds", names.includes(held), names.join(","));
  const fresh = codexReply(waited, "FRESH", 2_000);
  names = offered().map((r) => r.filename);
  check("an older runtime's sidecar holds a reply seconds old", !names.includes(fresh), names.join(","));
  fs.rmSync(sidecarPath, { force: true });
  names = offered().map((r) => r.filename);
  check("with no wait every reply is offered", names.includes(held) && names.includes(fresh), names.join(","));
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
