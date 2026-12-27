// How a CLI is started and ended. On Windows npm installs one as a `.cmd` file, which only a shell can run:
// its words have to arrive as they are, and ending it has to end the program behind it.
import "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isPidAlive } from "../out/engine/pidLiveness.js";
import { killCliProcessTree, spawnCli } from "../out/shared/providers/cliProcess.js";

const isWindows = process.platform === "win32";
const folder = mkdtempSync(join(tmpdir(), "wat321 cli (test) "));
after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** A program that runs `code`, installed the way npm does it. */
function install(name, code) {
  writeFileSync(join(folder, `${name}.js`), code);
  if (!isWindows) return { cli: { command: process.execPath, needsShell: false }, first: [join(folder, `${name}.js`)] };
  writeFileSync(join(folder, `${name}.cmd`), `@ECHO off\r\nSETLOCAL\r\nnode "%~dp0\\${name}.js" %*\r\n`);
  return { cli: { command: join(folder, `${name}.cmd`), needsShell: true }, first: [] };
}

const firstLine = (child) =>
  new Promise((done) => {
    let text = "";
    child.stdout.on("data", (piece) => (text += piece).includes("\n") && done(text.split("\n")[0]));
  });

/** A program that never ends by itself. It says its own number first. */
const SERVER = "console.log(process.pid); setInterval(() => {}, 1000)";

async function isGoneSoon(pid) {
  for (let i = 0; i < 100 && isPidAlive(pid); i++) await new Promise((done) => setTimeout(done, 50));
  return !isPidAlive(pid);
}

test("every word arrives as it is", async () => {
  const words = ["plain", "two words", "amp&ersand", "C:\\dir with space\\", "C:\\none\\", "(paren)", "car^et", "a;b,c=d", "", "<lt>", "pi|pe", "--url=http://127.0.0.1:8080/v1", "tab\there", "it's"];
  const { cli, first } = install("echo", "console.log(JSON.stringify(process.argv.slice(2)))");
  const child = spawnCli(cli, [...first, ...words], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  assert.deepEqual(JSON.parse(await firstLine(child)), words);
});

test("a word the Windows shell would change is refused", () => {
  for (const word of ['quo"te', "per%PATH%cent", "bang!x!", "line\nbreak"]) {
    assert.throws(() => spawnCli({ command: "tool.cmd", needsShell: true }, [word], {}), /would rewrite/, word);
  }
});

test("ending it ends the program behind it too", async (t) => {
  const { cli, first } = install("sleep", SERVER);
  const child = spawnCli(cli, first, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const program = Number(await firstLine(child));
  t.after(() => isPidAlive(program) && process.kill(program));
  assert.ok(isPidAlive(program));
  killCliProcessTree(child);
  assert.ok(await isGoneSoon(program));
});

// What happens when VS Code closes: whatever is still under way ends with it, and the program would live on.
test("a program behind it is gone even if whoever started it ends in the same moment", async (t) => {
  const { cli, first } = install("server", SERVER);
  const host = `
    const { killCliProcessTreeAndWait, spawnCli } = require(${JSON.stringify(fileURLToPath(new URL("../out/shared/providers/cliProcess.js", import.meta.url)))});
    const child = spawnCli(${JSON.stringify(cli)}, ${JSON.stringify(first)}, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    child.stdout.once("data", (pid) => {
      require("node:fs").writeSync(1, pid);
      killCliProcessTreeAndWait(child);
      process.exit(0);
    });`;
  const { stdout } = await promisify(execFile)(process.execPath, ["-e", host]);
  const program = Number(stdout);
  assert.ok(program > 0, stdout);
  t.after(() => isPidAlive(program) && process.kill(program));
  assert.ok(await isGoneSoon(program));
});
