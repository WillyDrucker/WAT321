// Replies nobody waits for any more: they're counted, offered in the menu, taken by one reader only, and
// don't pile up.
import { home, standIn, vscode, workspace } from "./support/extensionHost.mjs";
import { mailOf, until } from "./support/mail.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { EventHub } from "../out/engine/eventHub.js";
import { takeReply } from "../out/engine/mailbox/lateReplies.js";
import { LateReplyCounter } from "../out/engine/mailbox/lateReplyCounter.js";
import { tidyReplies } from "../out/engine/mailbox/replyRetention.js";
import { EPIC_HANDSHAKE_DIR } from "../out/engine/wat321Paths.js";
import { workspaceHash } from "../out/engine/workspaceHash.js";
import { discardAllLateReplies, listOfferedLateReplies, showLateRepliesPicker } from "../out/epicHandshake/statusBar/lateReplyPickers.js";

const HOUR = 60 * 60_000;
const codex = mailOf("codex", workspace);
const openCode = mailOf("opencode", workspace);
const offered = () => listOfferedLateReplies(workspace);
const waitStatus = join(EPIC_HANDSHAKE_DIR, `wait-status.${workspaceHash(workspace)}.json`);

beforeEach(() => {
  for (const { folders } of [codex, openCode]) for (const dir of Object.values(folders)) rmSync(dir, { recursive: true, force: true });
  rmSync(waitStatus, { force: true });
  standIn.messages.length = 0;
  standIn.answers.length = 0;
});

describe("the count", () => {
  test("has every backend's, and none without a folder", (t) => {
    const counter = new LateReplyCounter(new EventHub());
    t.after(() => counter.dispose());
    assert.deepEqual(counter.look(), { workspacePath: workspace, pendingCount: 0, newestAgeMs: null });
    codex.leaveReply({ ageMs: 9_000 });
    openCode.leaveReply({ ageMs: 4_000 });
    const { pendingCount, newestAgeMs } = counter.look();
    assert.equal(pendingCount, 2);
    assert.ok(newestAgeMs >= 3_900 && newestAgeMs < 6_000, String(newestAgeMs));
    standIn.openFolders();
    t.after(() => standIn.openFolders(workspace));
    assert.deepEqual(counter.look(), { workspacePath: null, pendingCount: 0, newestAgeMs: null });
  });

  test("is announced when it changes, also after a folder came back", async (t) => {
    const events = new EventHub();
    const counts = [];
    events.on("inbox.countChanged", ({ from, to }) => counts.push([from, to]));
    codex.leaveReply();
    const counter = new LateReplyCounter(events);
    t.after(() => counter.dispose());
    counter.start();
    counter.look();
    rmSync(codex.folders.replies, { recursive: true });
    counter.look();
    const { path } = codex.leaveReply();
    counter.look();
    rmSync(path);
    await until(() => counts.length === 4);
    assert.deepEqual(counts, [[0, 1], [1, 0], [0, 1], [1, 0]]);
  });
});

describe("the menu", () => {
  /** Opens the menu and picks the reply at `path` in it, once `before` has run. */
  const pick = async (path, before = () => {}) => {
    const rows = [];
    vscode.window.showQuickPick = async (items) => {
      if (rows.push(...items.filter((item) => item.rowKind === "reply")) === 0 || rows.picked) return undefined;
      rows.picked = true;
      before();
      return rows.find((row) => row.reply.path === path);
    };
    await showLateRepliesPicker(offered(), false, async () => {});
    return rows;
  };
  let copied;
  beforeEach(() => {
    copied = [];
    vscode.env.clipboard.writeText = async (text) => void copied.push(text);
  });

  test("says who a reply is from and whether it failed, and copies the one that's picked", async () => {
    const { path, deliveredPath } = codex.leaveReply({ body: "42" });
    openCode.leaveReply({ alias: "Big Pickle", error: true, body: "no server" });
    const rows = await pick(path);
    assert.deepEqual(rows.slice(0, 2).map((row) => row.label), ["Codex (1 KB)", "Big Pickle failed (1 KB)"]);
    assert.deepEqual(copied, ["42"]);
    assert.ok(!existsSync(path) && existsSync(deliveredPath));
  });

  test("copies nothing that somebody else took meanwhile", async () => {
    const { path, deliveredPath } = codex.leaveReply();
    await pick(path, () => {
      codex.leaveReply();
      takeReply({ path, deliveredPath });
    });
    assert.deepEqual(copied, []);
    assert.match(standIn.messages.at(-1), /already taken/);
  });

  test("puts a reply back that the clipboard refused", async () => {
    vscode.env.clipboard.writeText = async () => { throw new Error("denied"); };
    const { path } = codex.leaveReply();
    await pick(path);
    assert.ok(existsSync(path));
    assert.match(standIn.messages.at(-1), /could not be copied/);
  });

  test("discards them all, and counts only what it took", async () => {
    codex.leaveReply();
    const other = openCode.leaveReply();
    const list = offered();
    takeReply(other);
    standIn.answers.push("Discard");
    await discardAllLateReplies(list);
    assert.equal(standIn.messages.at(-1), "Discarded 1 late reply.");
    assert.equal(offered().length, 0);
  });

  test("leaves out what a live wait is about to take", () => {
    const { envelope } = (codex.leaveReply({ to: "waited-for" }), offered()[0]);
    codex.leaveReply();
    const wait = (more) =>
      writeFileSync(waitStatus, JSON.stringify({ envelopeId: envelope.replyToId, workspaceHash: workspaceHash(workspace), target: "codex", timeoutSec: 600, startedAt: Date.now(), mode: "adaptive", host: hostname(), ...more }));
    wait({ pid: process.pid });
    assert.equal(offered().length, 1);
    wait({ pid: spawnSync(process.execPath, ["-e", ""]).pid });
    assert.equal(offered().length, 2, "its server has exited");
    wait({ pid: process.pid, startedAt: Date.now() - 700_000 });
    assert.equal(offered().length, 2, "its time is up");
  });
});

test("one reader gets a reply, also when several reach for it at once", (t) => {
  const remove = fs.rmSync;
  const { path, deliveredPath } = codex.leaveReply();
  writeFileSync(`${path}.taken`, "");
  assert.equal(takeReply({ path, deliveredPath }), false, "another one is at it");
  rmSync(`${path}.taken`);
  assert.deepEqual([takeReply({ path, deliveredPath }), takeReply({ path, deliveredPath })], [true, false]);
  // What can't be moved is deleted.
  const immovable = codex.leaveReply();
  writeFileSync(join(home, "a-file"), "");
  assert.equal(takeReply({ path: immovable.path, deliveredPath: join(home, "a-file", "x.md") }), true);
  assert.equal(existsSync(immovable.path), false);
  // And what can't even be deleted comes once, and isn't listed any more.
  const stuck = codex.leaveReply();
  t.mock.method(fs, "renameSync", () => { throw new Error("EBUSY"); });
  t.mock.method(fs, "rmSync", (target, options) => { if (target === stuck.path) throw new Error("EBUSY"); return remove(target, options); });
  assert.deepEqual([takeReply(stuck), takeReply(stuck), offered().length], [true, false, 0]);
});

test("a reply waits a day, and the newest 30 delivered ones are kept", () => {
  const recent = codex.leaveReply({ ageMs: 23 * HOUR });
  const old = codex.leaveReply({ ageMs: 25 * HOUR });
  tidyReplies(codex.folders);
  assert.deepEqual([existsSync(recent.path), existsSync(old.path), existsSync(old.deliveredPath)], [true, false, true]);
  for (let i = 0; i < 35; i++) {
    const { path, deliveredPath } = codex.leaveReply({ ageMs: i * 1_000 });
    renameSync(path, deliveredPath);
  }
  tidyReplies(codex.folders);
  assert.equal(codex.delivered().length, 30);
  assert.equal(existsSync(old.deliveredPath), false, "the oldest went");
  assert.ok(existsSync(dirname(old.deliveredPath)));
});
