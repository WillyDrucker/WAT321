// WAT321's tools in Claude's allow list: it adds its own, takes only those out again, and never
// quotes a settings file in the log, since tokens can stand in there.
import { home } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import fs, { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { allowTools, disallowAddedTools } from "../out/bridgeInstall/allowedTools.js";

const SETTINGS = join(home, ".claude", "settings.json");
const ASK = "mcp__wat321__wat321_ask";
const BRIDGE = "mcp__wat321__wat321_bridge";

const log = { lines: [], info: (text) => log.lines.push(text), warn: (text) => log.lines.push(`warning: ${text}`) };
const save = (settings) => writeFileSync(SETTINGS, typeof settings === "string" ? settings : JSON.stringify(settings));
const allowed = () => JSON.parse(readFileSync(SETTINGS, "utf8")).permissions?.allow;
const refuseWrites = (t) => {
  const rename = fs.renameSync;
  return t.mock.method(fs, "renameSync", (from, to) => {
    if (to === SETTINGS) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    rename(from, to);
  });
};

beforeEach(() => {
  for (const folder of [dirname(SETTINGS), join(home, ".wat321")]) rmSync(folder, { recursive: true, force: true });
  mkdirSync(dirname(SETTINGS));
  log.lines.length = 0;
});

test("the tools go in once, beside what's there", () => {
  save({ model: "opus", permissions: { allow: ["Bash(ls)"], deny: ["Bash(rm)"] } });
  allowTools([ASK, BRIDGE], log);
  allowTools([ASK, BRIDGE], log);
  const settings = JSON.parse(readFileSync(SETTINGS, "utf8"));
  assert.deepEqual(settings, { model: "opus", permissions: { allow: ["Bash(ls)", ASK, BRIDGE], deny: ["Bash(rm)"] } });
});

test("a first install makes the file", () => {
  allowTools([ASK], log);
  assert.deepEqual(allowed(), [ASK]);
});

test("turning the bridge off leaves an entry the user made", () => {
  save({ permissions: { allow: [ASK] } });
  allowTools([ASK, BRIDGE], log);
  disallowAddedTools(log);
  assert.deepEqual(allowed(), [ASK]);
});

test("what an older version added goes too, although it kept no record", () => {
  save({ permissions: { allow: [ASK, "Bash(ls)", BRIDGE] } });
  allowTools([ASK, BRIDGE], log);
  disallowAddedTools(log);
  assert.deepEqual(allowed(), ["Bash(ls)"]);
});

test("tools whose record couldn't be written go all the same", (t) => {
  const rename = fs.renameSync;
  const refusal = t.mock.method(fs, "renameSync", (from, to) => {
    if (/allowed-tools\.json$/.test(to)) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    rename(from, to);
  });
  allowTools([ASK, BRIDGE], log);
  refusal.mock.restore();
  allowTools([ASK, BRIDGE], log);
  disallowAddedTools(log);
  assert.deepEqual(allowed(), []);
});

test("an entry from before there was a record stays", () => {
  save({ permissions: { allow: [ASK, "Bash(ls)"] } });
  disallowAddedTools(log);
  assert.deepEqual(allowed(), [ASK, "Bash(ls)"]);
});

test("names of tools that are gone get taken out", () => {
  save({ permissions: { allow: ["mcp__wat321__wat321_inbox", "Bash(ls)", ASK] } });
  allowTools([ASK], log);
  assert.deepEqual(allowed(), ["Bash(ls)", ASK]);
});

test("a refused write is reported, and the next try still knows what to take out", (t) => {
  allowTools([ASK], log);
  const refusal = refuseWrites(t);
  log.lines.length = 0;
  disallowAddedTools(log);
  assert.match(log.lines.join(), /^warning: .*could not be written, so its bridge tools stay$/);
  assert.deepEqual(allowed(), [ASK]);
  refusal.mock.restore();
  disallowAddedTools(log);
  assert.deepEqual(allowed(), []);
});

test("a refused add isn't recorded, so an entry the user makes later stays", (t) => {
  save({});
  const refusal = refuseWrites(t);
  allowTools([ASK], log);
  assert.match(log.lines.join(), /^warning: .*could not be written/);
  refusal.mock.restore();
  save({ permissions: { allow: [ASK] } });
  disallowAddedTools(log);
  assert.deepEqual(allowed(), [ASK]);
});

test("a file that isn't valid is left alone, and none of it reaches the log", () => {
  allowTools([ASK], log);
  for (const broken of [`{ "env": { "TOKEN": example-secret } }`, `{ "permissions": "example-secret" }`, `["example-secret"]`]) {
    save(broken);
    log.lines.length = 0;
    allowTools([ASK], log);
    disallowAddedTools(log);
    assert.equal(readFileSync(SETTINGS, "utf8"), broken);
    assert.equal(log.lines.length, 2);
    assert.doesNotMatch(log.lines.join(), /example/);
  }
});
