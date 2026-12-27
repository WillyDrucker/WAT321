// The one wait for Codex a workspace has: two sessions never both have it, whatever moment the second one
// comes at.
import { workspace } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { endWait, runningWait, takeWait } from "../out/engine/mailbox/replyWait.js";
import { EPIC_HANDSHAKE_DIR } from "../out/engine/wat321Paths.js";
import { workspaceHash } from "../out/engine/workspaceHash.js";

const here = workspaceHash(workspace);
const path = join(EPIC_HANDSHAKE_DIR, `wait-status.${here}.json`);
const NOBODY = 2 ** 30;
const waitOf = (envelopeId, pid) => JSON.stringify({ envelopeId, timeoutSec: 600, startedAt: Date.now(), mode: "sync", pid, host: hostname() });
const take = (promptId) => takeWait(here, { promptId, timeoutSec: 60, mode: "sync" });

test("a wait that another session makes at any moment is left alone", async (t) => {
  mkdirSync(EPIC_HANDSHAKE_DIR, { recursive: true });
  const [write, isThere, remove] = [fs.writeFileSync, fs.existsSync, fs.rmSync];
  let moment;
  let calls;
  let isClearedElsewhere;
  let isTheirs;
  for (const name of ["openSync", "readFileSync", "statSync", "existsSync", "rmSync"]) {
    const real = fs[name];
    t.mock.method(fs, name, (...args) => {
      try {
        return real(...args);
      } finally {
        if (args[0] === path) {
          calls++;
          if (calls === 1 && isClearedElsewhere) remove(path, { force: true });
          // It comes right after this look at the file, and finds none there.
          if (calls === moment && !isThere(path)) {
            write(path, waitOf("theirs", process.ppid));
            isTheirs = true;
          }
        }
      }
    });
  }
  const outcomes = [];
  for (moment = 1; moment <= 12; moment++) {
    // One is there whose server is gone, or a third session has just cleared that one, or none ever was.
    for (const before of ["dead", "just cleared", "none"]) {
      remove(path, { force: true });
      if (before !== "none") write(path, waitOf("dead", NOBODY));
      isClearedElsewhere = before === "just cleared";
      calls = 0;
      isTheirs = false;
      const inTheWay = await take("mine");
      const { envelopeId } = JSON.parse(readFileSync(path, "utf8"));
      assert.deepEqual([envelopeId, inTheWay === null], isTheirs ? ["theirs", false] : ["mine", true], `${before}, moment ${moment}`);
      outcomes.push(envelopeId);
      endWait(here, envelopeId);
    }
  }
  assert.ok(outcomes.includes("mine") && outcomes.includes("theirs"), outcomes.join());
});

test("a file that's no wait blocks for a moment only, and goes with the next one", async (t) => {
  writeFileSync(path, "");
  assert.equal((await take("mine")).promptId, "", "another session may be writing it right now");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 6_000 });
  assert.equal(await take("mine"), null);
  assert.equal(runningWait(here).promptId, "mine");
  endWait(here, "somebody else's");
  assert.ok(existsSync(path));
  endWait(here, "mine");
  assert.equal(existsSync(path), false);
});
