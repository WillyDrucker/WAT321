// The mailbox a backend's prompts wait in: each runs once and gets one reply, whatever goes wrong on the way.
import { home } from "./support/extensionHost.mjs";
import { claimFor, mailOf, until } from "./support/mail.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { PromptMailbox } from "../out/engine/mailbox/promptMailbox.js";
import { returningFlagPath } from "../out/engine/mailbox/returningFlag.js";
import { listSentPrompts } from "../out/engine/mailbox/sentPrompts.js";
import { workspaceHash } from "../out/engine/workspaceHash.js";

const MINUTE = 60_000;
let count = 0;

/** A mailbox, on a workspace of its own if none is given. `run` says what a prompt comes to. */
function mailbox(t, { target = "codex", oneAtATime = target === "codex", run = async (prompt) => ({ body: `ran ${prompt.id}` }), workspacePath = join(home, `mailbox-${++count}`) } = {}) {
  const mail = mailOf(target, workspacePath);
  const ran = [];
  const logged = [];
  const log = (text) => void logged.push(text);
  const box = new PromptMailbox({
    target,
    workspacePath,
    oneAtATime,
    run: (prompt, signal) => {
      ran.push(prompt.id);
      return run(prompt, signal);
    },
    logger: { info: log, warn: log, error: log },
  });
  t.after(() => box.close());
  return { box, mail, ran, logged, workspacePath, flag: returningFlagPath(workspaceHash(workspacePath)) };
}
const left = (mail) => readdirSync(mail.folders.prompts);

for (const target of ["codex", "opencode", "local"]) {
  test(`a prompt for ${target} runs once, gets its reply, and leaves the mailbox`, async (t) => {
    const { box, mail, ran, flag } = mailbox(t, { target });
    const waiting = mail.leavePrompt();
    box.open();
    await until(() => mail.repliesTo(waiting.id).length > 0);
    const later = mail.leavePrompt({ body: "later" });
    await until(() => mail.repliesTo(later.id).length > 0);
    assert.deepEqual(ran, [waiting.id, later.id]);
    const [reply] = mail.repliesTo(later.id);
    assert.deepEqual([reply.kind, reply.target, reply.body, reply.error], ["inbound", target, `ran ${later.id}`, false]);
    await until(() => left(mail).length === 0);
    assert.ok(existsSync(flag), "the status bar plays the way back");
  });
}

test("what a prompt failed with is its reply, and nothing plays the way back", async (t) => {
  const { box, mail, flag } = mailbox(t, { run: async () => { throw new Error("no such model"); } });
  const { id } = mail.leavePrompt();
  box.open();
  await until(() => mail.repliesTo(id).length > 0);
  const [reply] = mail.repliesTo(id);
  assert.deepEqual([reply.error, reply.body], [true, "[Dispatch failed: no such model]"]);
  assert.equal(existsSync(flag), false);
});

test("a prompt from an earlier session is answered without running, and one that queues for long runs", async (t) => {
  const { box, mail, ran } = mailbox(t);
  const old = mail.leavePrompt({ ageMs: 10 * MINUTE });
  const recent = mail.leavePrompt({ ageMs: 4 * MINUTE });
  box.open();
  await until(() => mail.repliesTo(recent.id).length > 0);
  const [reply] = mail.repliesTo(old.id);
  assert.match(reply.body, /^Abandoned\. This prompt was queued 10 minutes before/);
  assert.equal(reply.error, true);
  assert.deepEqual(ran, [recent.id]);
});

test("a prompt another window holds is left to it, and one that a window crashed on is answered and never runs again", async (t) => {
  const { box, mail, ran } = mailbox(t);
  const held = mail.leavePrompt();
  claimFor(held.path, process.ppid);
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  const orphans = [MINUTE, 10 * MINUTE].map((ageMs) => mail.leavePrompt({ ageMs }));
  for (const { path } of orphans) claimFor(path, gone);
  box.open();
  for (const { id } of orphans) {
    await until(() => mail.repliesTo(id).length > 0);
    const [reply] = mail.repliesTo(id);
    assert.equal(reply.error, true);
    assert.match(reply.body, /VS Code closed or reloaded while Codex was working on this prompt.*Some of the work may be done/s);
  }
  assert.deepEqual([ran, mail.prompts()], [[], [`${held.id}.md`]]);
});

test("a window that slept through the night still has its prompt", async (t) => {
  const { box, mail, ran } = mailbox(t);
  const { path } = mail.leavePrompt();
  claimFor(path, process.ppid, Date.now() - 9 * 60 * MINUTE);
  const other = mail.leavePrompt();
  box.open();
  await until(() => mail.repliesTo(other.id).length > 0);
  assert.deepEqual([ran, existsSync(path)], [[other.id], true]);
});

test("what is no prompt for this backend is removed, with a word in the log", async (t) => {
  const { box, mail, ran, logged } = mailbox(t, { target: "opencode" });
  mail.leavePrompt({ id: "junk", raw: "no envelope" });
  mail.leavePrompt({ target: "local" });
  mail.leavePrompt({ kind: "inbound" });
  box.open();
  await until(() => left(mail).length === 0);
  assert.deepEqual(ran, []);
  assert.equal(logged.filter((line) => /no prompt for opencode/.test(line)).length, 3);
});

describe("several prompts at once", () => {
  const slow = () => {
    const done = new Map();
    return { finish: (id) => done.get(id)({ body: "done" }), run: (prompt) => new Promise((resolve) => done.set(prompt.id, resolve)) };
  };

  test("run one after the other for Codex, the oldest first", async (t) => {
    const { finish, run } = slow();
    const { box, mail, ran } = mailbox(t, { run });
    const ids = [3_000, 1_000, 2_000].map((ageMs) => mail.leavePrompt({ ageMs }).id);
    const oldestFirst = [ids[0], ids[2], ids[1]];
    box.open();
    for (const [i, id] of oldestFirst.entries()) {
      await until(() => ran.length === i + 1);
      finish(id);
    }
    assert.deepEqual(ran, oldestFirst);
  });

  test("run side by side for the others", async (t) => {
    const { finish, run } = slow();
    const { box, mail, ran } = mailbox(t, { target: "opencode", run });
    const ids = [1, 2, 3].map(() => mail.leavePrompt().id);
    box.open();
    await until(() => ran.length === 3);
    for (const id of ids) finish(id);
  });

  test("wait while the backend does something else, which doesn't start beside a prompt", async (t) => {
    const { finish, run } = slow();
    const { box, mail, ran } = mailbox(t, { run });
    box.open();
    let compacted;
    const compaction = box.betweenPrompts(() => new Promise((resolve) => (compacted = resolve)));
    const { id } = mail.leavePrompt();
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual([ran, box.isBusy], [[], true]);
    compacted("compacted");
    assert.equal(await compaction, "compacted");
    await until(() => ran.length === 1);
    assert.equal(await box.betweenPrompts(async () => "never"), null);
    finish(id);
  });
});

describe("a prompt that was answered", () => {
  /** Another program holds the prompt open, so it can't be deleted. `also` names more that fails. */
  const locked = (t, path, also = () => false) => {
    const refuse = (method) => {
      const real = fs[method];
      return t.mock.method(fs, method, (target, ...rest) => {
        if (String(target) === path || also(String(target))) throw Object.assign(new Error("in use"), { code: "EPERM" });
        return real(target, ...rest);
      });
    };
    const mocks = [refuse("rmSync"), refuse("writeFileSync")];
    return () => mocks.forEach((mock) => mock.mock.restore());
  };

  test("never runs again, in no window, also when its file can't be deleted for a while", async (t) => {
    const wait = setTimeout;
    t.mock.method(globalThis, "setTimeout", (work, ms, ...rest) => wait(work, Math.min(ms, 50), ...rest));
    const first = mailbox(t);
    const { box, mail, ran } = mailbox(t, { workspacePath: first.workspacePath });
    const { id, path } = mail.leavePrompt();
    const unlock = locked(t, path);
    first.box.open();
    await until(() => existsSync(`${path}.done`));
    first.box.close();
    box.open();
    const other = mail.leavePrompt();
    await until(() => mail.repliesTo(other.id).length > 0 && mail.prompts().length === 1);
    assert.deepEqual([first.ran, ran, mail.repliesTo(id).length], [[id], [other.id], 1]);
    assert.ok(existsSync(`${path}.claim`), "an older window only goes by the claim");
    assert.deepEqual(listSentPrompts(workspaceHash(first.workspacePath)), [], "and it isn't on its way any more");
    unlock();
    await until(() => left(mail).length === 0);
    assert.equal(ran.length, 1);
  });

  test("goes with the next window when its own ends before the file could be deleted", async (t) => {
    const { box, mail, ran } = mailbox(t);
    const { path } = mail.leavePrompt();
    claimFor(path, spawnSync(process.execPath, ["-e", ""]).pid);
    writeFileSync(`${path}.done`, "");
    box.open();
    await until(() => left(mail).length === 0);
    assert.deepEqual([ran, mail.replies()], [[], []]);
  });

  test("stays claimed when not even that can be noted down, and never runs again without the claim", async (t) => {
    const { box, mail, ran } = mailbox(t);
    const { id, path } = mail.leavePrompt();
    locked(t, path, (target) => target.startsWith(`${path}.done`));
    box.open();
    await until(() => mail.repliesTo(id).length > 0);
    assert.ok(existsSync(`${path}.claim`) && !existsSync(`${path}.done`));
    fs.unlinkSync(`${path}.claim`);
    const other = mail.leavePrompt();
    await until(() => mail.repliesTo(other.id).length > 0);
    assert.deepEqual(ran, [id, other.id]);
  });
});

test("a reply that can't be written is tried again, and arrives once", async (t) => {
  const { box, mail, ran } = mailbox(t);
  mkdirSync(join(mail.folders.replies, ".."), { recursive: true });
  writeFileSync(mail.folders.replies, "in the way");
  const { id, path } = mail.leavePrompt();
  box.open();
  await until(() => ran.length === 1);
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(existsSync(path), "it stays until its reply is there");
  rmSync(mail.folders.replies);
  await until(() => mail.repliesTo(id).length === 1);
  await until(() => left(mail).length === 0);
  assert.equal(ran.length, 1);
});

test("closing answers what is running at once, and drops what still comes", async (t) => {
  let finish;
  let aborted = false;
  const run = (_prompt, signal) => {
    signal.addEventListener("abort", () => (aborted = true));
    return new Promise((resolve) => (finish = resolve));
  };
  const { box, mail, ran } = mailbox(t, { run });
  const { id } = mail.leavePrompt({ ageMs: 1_000 });
  const queued = mail.leavePrompt();
  box.open();
  await until(() => ran.length === 1);
  box.close();
  const [reply] = mail.repliesTo(id);
  assert.match(reply.body, /^\[Dispatch cancelled by VS Code shutdown\.\]\n\nVS Code closed or reloaded while Codex was working/);
  assert.deepEqual([aborted, reply.error, left(mail)], [true, true, [`${queued.id}.md`]]);
  finish({ body: "too late" });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([mail.repliesTo(id).length, ran.length], [1, 1]);
});

test("a folder that was removed is made and watched again", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { box, mail } = mailbox(t);
  box.open();
  rmSync(mail.folders.prompts, { recursive: true });
  t.mock.timers.tick(5_000);
  const { id } = mail.leavePrompt();
  await until(() => mail.repliesTo(id).length > 0);
});
