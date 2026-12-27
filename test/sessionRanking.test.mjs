// 5,000 random groups of sessions. Which one is followed never hangs on the order they're listed in, it holds
// still while sessions only write, and none that's closer to the window is passed over.
import "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { pickOpenSession } from "../out/sessionTokens/claude/sessionRanking.js";

const WINDOWS = process.platform === "win32";
const FOLDER = WINDOWS ? "C:\\Dev\\Proj" : "/dev/proj";
const FOLDERS = WINDOWS ? [FOLDER, "c:/dev/proj/", `${FOLDER}\\sub`, "C:\\Dev"] : [FOLDER, `${FOLDER}/`, `${FOLDER}/sub`, "/dev"];
const DEAD_PID = spawnSync(process.execPath, ["-e", "0"]).pid;
const NOW = Date.now();

let seed = 7;
const random = () => (seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff) / 0x7fffffff;
const oneOf = (list) => list[Math.floor(random() * list.length)];
const kind = () => oneOf(["user", "assistant-pending", "assistant-done", "compact-end", "interrupted", "unknown"]);
const session = (_, i) => ({
  pid: random() < 0.1 ? DEAD_PID : process.pid,
  sessionId: `s${i}`,
  cwd: oneOf(FOLDERS),
  entrypoint: oneOf(["claude-vscode", "cli", null, "claude-desktop", "sdk-cli"]),
  promptedAt: random() < 0.6 ? NOW - Math.floor(random() * 9e6) : 0,
  transcriptPath: "",
  mtime: NOW - Math.floor(random() * 6e5),
  turn: { kind: kind(), completedAt: null },
});
const shuffled = (list) => list.map((item) => [random(), item]).sort(([a], [b]) => a - b).map(([, item]) => item);

/** How close it is to the window, the first difference counts. */
const closeness = ({ pid, cwd, entrypoint, promptedAt }) => [
  Number(pid !== DEAD_PID),
  Number(FOLDERS.indexOf(cwd) < 2),
  Number(entrypoint === null || entrypoint === "claude-vscode" || entrypoint === "cli"),
  promptedAt,
];
function isCloser(a, b) {
  const [x, y] = [closeness(a), closeness(b)];
  const at = x.findIndex((value, i) => value !== y[i]);
  return at !== -1 && x[at] > y[at];
}

test("random groups of sessions", () => {
  for (let round = 0; round < 5_000; round++) {
    const group = Array.from({ length: 1 + Math.floor(random() * 7) }, session);
    const picked = pickOpenSession(group, FOLDER, NOW);
    assert.equal(pickOpenSession(shuffled(group), FOLDER, NOW), picked);
    assert.ok(!group.some((other) => isCloser(other, picked)));
    if (picked.promptedAt === 0) continue;
    for (const other of group) Object.assign(other, { mtime: NOW - Math.floor(random() * 5_000), turn: { kind: kind(), completedAt: null } });
    assert.equal(pickOpenSession(group, FOLDER, NOW), picked, "after they wrote");
  }
});

test("no session gives none, and a window without a folder follows any", () => {
  assert.equal(pickOpenSession([], FOLDER, NOW), null);
  assert.notEqual(pickOpenSession([session(null, 1)], "", NOW), null);
});
