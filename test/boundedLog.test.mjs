// The logs that would otherwise grow for as long as WAT321 is installed.
import { home } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { appendBoundedLog } from "../out/engine/fs/boundedLog.js";

test("a log keeps its newest whole lines and stays under its size", () => {
  const path = join(home, "logs", "x.log");
  const line = (i) => `${String(i).padStart(4, "0")} ${"éè中".repeat(6)}\n`;
  for (let i = 0; i < 400; i++) appendBoundedLog(path, line(i), 4_000);
  const bytes = readFileSync(path);
  assert.ok(bytes.length <= 4_000 && bytes.length > 1_500, String(bytes.length));
  const lines = bytes.toString("utf8").split(/(?<=\n)/);
  const first = Number(lines[0].slice(0, 4));
  assert.deepEqual(lines, Array.from({ length: 400 - first }, (_, i) => line(first + i)));
});
