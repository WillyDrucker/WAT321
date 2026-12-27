// The bridge's sessions in Codex: which ones belong to this project, what number the next one gets, and
// that a delete takes those and nothing else.
import { home, standIn, vscode, workspace } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { listRecoverableSessions } from "../out/epicHandshake/codexThread/sessionRecovery.js";
import { nextCollisionFreeCounter } from "../out/epicHandshake/codexThread/threadNaming.js";
import { loadBridgeThreadRecord, saveBridgeThreadRecord } from "../out/epicHandshake/codexThread/threadRecord.js";
import { deleteAllCodexSessions, deleteCurrentCodexSession } from "../out/epicHandshake/repair/deleteCommand.js";

const CODEX = join(home, ".codex");
const INDEX = join(CODEX, "session_index.jsonl");
const project = basename(workspace);
/** A folder of the same name somewhere else, so its sessions have the same names. */
const twin = join(dirname(workspace), "other", project);
const log = [];
const logger = { info: (text) => log.push(text), warn: (text) => log.push(`! ${text}`), error() {}, show: () => log.push("shown") };

const rollout = (id) => join(CODEX, "sessions", "2026", "06", "15", `rollout-2026-06-15T10-00-00-${id}.jsonl`);
const indexed = () => readFileSync(INDEX, "utf8").split("\n").filter(Boolean).map((line) => (line.startsWith("{") ? JSON.parse(line).id : line));

/** Puts a session in Codex's list, and its file on disk unless it has no folder. */
function session(id, number, cwd = workspace) {
  if (cwd !== null) writeFileSync(rollout(id), `${JSON.stringify({ type: "session_meta", payload: { id, cwd } })}\n`);
  writeFileSync(INDEX, `${JSON.stringify({ id, thread_name: `${project} Epic Handshake Claude-to-Codex S${number}`, updated_at: "2026-06-15T10:00:00Z" })}\n`, { flag: "a" });
}
const onRecord = (threadId, sessionCounter) =>
  saveBridgeThreadRecord({ ...loadBridgeThreadRecord(workspace), threadId, sessionCounter, model: "picked", consecutiveFailures: 2 });

beforeEach(() => {
  standIn.reset();
  standIn.openFolders(workspace);
  log.length = 0;
  for (const dir of [CODEX, join(home, ".wat321")]) rmSync(dir, { recursive: true, force: true });
  mkdirSync(dirname(rollout("x")), { recursive: true });
  writeFileSync(INDEX, "not json\n");
});

describe("the sessions of a project", () => {
  test("are those whose file says so, the newest number first", () => {
    session("aaa", 1);
    session("bbb", 3);
    session("twin", 2, twin);
    session("gone", 4, null);
    assert.deepEqual(listRecoverableSessions(workspace).map((s) => [s.threadId, s.sessionCounter, s.rolloutPath]), [["bbb", 3, rollout("bbb")], ["aaa", 1, rollout("aaa")]]);
  });

  test("get the lowest number that no name has", () => {
    assert.equal(nextCollisionFreeCounter(workspace), 1);
    for (const [id, number] of [["aaa", 1], ["ccc", 3], ["twin", 2]]) session(id, number, id === "twin" ? twin : workspace);
    assert.equal(nextCollisionFreeCounter(workspace), 4);
    rmSync(INDEX);
    assert.equal(nextCollisionFreeCounter(workspace), 1);
  });
});

describe("a delete of the current session", () => {
  test("takes its file, its line and the record of it, and the next one starts afresh", async () => {
    session("aaa", 1);
    session("bbb", 2);
    onRecord("bbb", 2);
    standIn.answers.push("Delete");
    await deleteCurrentCodexSession(logger);
    assert.deepEqual([existsSync(rollout("aaa")), existsSync(rollout("bbb")), indexed()], [true, false, ["not json", "aaa"]]);
    const { threadId, sessionCounter, model, consecutiveFailures } = loadBridgeThreadRecord(workspace);
    assert.deepEqual([threadId, sessionCounter, model, consecutiveFailures], [null, 2, null, 0]);
    assert.match(standIn.messages.at(-1), /S2 deleted.*spawns S2/);
  });

  test("does nothing without a yes, or when the session changed while it asked", async (t) => {
    session("aaa", 1);
    session("bbb", 2);
    onRecord("aaa", 1);
    standIn.answers.push("Cancel");
    await deleteCurrentCodexSession(logger);
    assert.equal(loadBridgeThreadRecord(workspace).threadId, "aaa");
    const asked = t.mock.method(vscode.window, "showWarningMessage", async () => (onRecord("bbb", 2), "Delete"));
    await deleteCurrentCodexSession(logger);
    assert.equal(asked.mock.callCount(), 1);
    assert.deepEqual([existsSync(rollout("aaa")), existsSync(rollout("bbb"))], [true, true]);
    assert.match(standIn.messages.at(-1), /changed while the confirmation was open/);
  });
});

describe("a delete of all sessions", () => {
  test("leaves those of a project with the same name, and takes lines whose file is gone", async () => {
    session("aaa", 1);
    session("bbb", 2);
    session("twin", 3, twin);
    session("gone", 4, null);
    onRecord("bbb", 2);
    standIn.answers.push("Delete All");
    await deleteAllCodexSessions(logger);
    assert.deepEqual(["aaa", "bbb", "twin"].map((id) => existsSync(rollout(id))), [false, false, true]);
    assert.deepEqual(indexed(), ["not json", "twin"]);
    assert.deepEqual([loadBridgeThreadRecord(workspace).threadId, loadBridgeThreadRecord(workspace).sessionCounter], [null, 1]);
  });

  test("keeps what it can't delete, with its line and its record", async (t) => {
    session("aaa", 1);
    session("bbb", 2);
    onRecord("bbb", 2);
    const fs = (await import("node:fs")).default;
    const { unlinkSync } = fs;
    t.mock.method(fs, "unlinkSync", (path) => {
      if (path === rollout("bbb")) throw new Error("EBUSY");
      unlinkSync(path);
    });
    standIn.answers.push("Delete All");
    await deleteAllCodexSessions(logger);
    assert.deepEqual([existsSync(rollout("aaa")), existsSync(rollout("bbb")), indexed()], [false, true, ["not json", "bbb"]]);
    assert.equal(loadBridgeThreadRecord(workspace).threadId, "bbb");
    assert.match(standIn.messages.at(-1), /deleted 1 of 2/);
  });

  test("says why when none of the names is this project's", async () => {
    session("twin", 1, twin);
    session("gone", 2, null);
    standIn.answers.push("View details");
    await deleteAllCodexSessions(logger);
    const said = log.join("\n");
    assert.match(said, /twin.*cwd is/);
    assert.match(said, /gone.*file missing/);
    assert.equal(log.at(-1), "shown");
    assert.equal(existsSync(rollout("twin")), true);
  });
});
