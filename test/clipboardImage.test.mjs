// An image from the clipboard becomes a file for the next prompt: the tool of each system is asked, what it
// leaves behind is tidied up, and the script Claude runs says where the image is, or why there's none.
import { home } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, test } from "node:test";

const load = createRequire(import.meta.url);
const childProcess = load("node:child_process");
const { nextImagePath, removeImages, saveClipboardImage } = load("../out/epicHandshake/clipboard/clipboardImage.js");

/** Stands in for the system's tool, which writes this to the file and ends with this code. */
function tool(t, content, ended) {
  return t.mock.method(childProcess, "spawn", (command, args, { env }) => {
    const child = new EventEmitter();
    if (content !== null) writeFileSync(env.WAT321_CLIPBOARD_OUT, content);
    setImmediate(() => (ended instanceof Error ? child.emit("error", ended) : child.emit("exit", ended)));
    return child;
  });
}
function onSystem(t, platform) {
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...real, value: platform });
  t.after(() => Object.defineProperty(process, "platform", real));
}

beforeEach(() => rmSync(join(home, ".wat321"), { recursive: true, force: true }));

test("an image is there until the next one, for five minutes at least", async (t) => {
  onSystem(t, "win32");
  tool(t, "png", 0);
  const first = nextImagePath();
  assert.equal(await saveClipboardImage(first), null);
  assert.equal(existsSync(nextImagePath()), false);
  assert.ok(existsSync(first));
  const old = Date.now() / 1000 - 301;
  utimesSync(first, old, old);
  await saveClipboardImage(nextImagePath());
  assert.equal(existsSync(first), false);
  writeFileSync(first, "png");
  removeImages();
  assert.deepEqual(readdirSync(dirname(first)), []);
});

test("without an image there's a reason and no empty file", async (t) => {
  onSystem(t, "win32");
  for (const [content, ended, reason] of [["", 1, "no image on the clipboard"], ["", 0, "no image on the clipboard"], [null, 127, /xclip or wl-clipboard/], [null, new Error("ENOENT"), /didn't start: ENOENT/]]) {
    const spawned = tool(t, content, ended);
    const path = nextImagePath();
    const said = await saveClipboardImage(path);
    if (typeof reason === "string") assert.equal(said, reason);
    else assert.match(said, reason);
    assert.equal(existsSync(path), false);
    spawned.mock.restore();
  }
  onSystem(t, "sunos");
  assert.equal(await saveClipboardImage("x"), "unsupported platform sunos");
});

test("a path with a quote in it stays a path", async (t) => {
  const spawned = tool(t, null, 1);
  const nasty = `/home/o'brien/"a"\\b.png`;
  onSystem(t, "linux");
  await saveClipboardImage(nasty);
  onSystem(t, "darwin");
  await saveClipboardImage(nasty);
  const [linux, mac] = spawned.mock.calls.map((call) => call.arguments[1].at(-1));
  assert.ok(linux.includes(`> '/home/o'\\''brien/"a"\\b.png'`), linux);
  assert.ok(mac.includes(`POSIX file "/home/o'brien/\\"a\\"\\\\b.png" with`), mac);
});

test("the script that ships runs by itself, says what's wrong and tidies up, also with a path of its own", () => {
  const script = fileURLToPath(new URL("../dist/stage-clipboard.mjs", import.meta.url));
  for (const own of [[], [join(home, "own.png")]]) {
    const before = nextImagePath();
    writeFileSync(before, "png");
    utimesSync(before, 1, 1);
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...own], { env: { ...process.env, PATH: "", Path: "", USERPROFILE: home, HOME: home }, encoding: "utf8" });
    assert.deepEqual([status, stdout, existsSync(before)], [1, "", false], own[0]);
    assert.match(stderr, /^stage-clipboard: \S+ didn't start/);
  }
});
