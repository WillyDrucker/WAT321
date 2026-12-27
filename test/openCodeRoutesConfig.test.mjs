// The config that hands the managed OpenCode server's address to the bridge: which window may write
// it, in what order it lets go, and what it keeps when the local model's server doesn't answer.
import "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import fs, { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { beforeEach, test } from "node:test";
import { openWorkspaceId } from "../out/engine/openWorkspace.js";
import { buildRoutesConfig, writeRoutesConfig } from "../out/openCodeRoutes/routesConfigFile.js";
import { readLocalProps } from "../out/openCodeRoutes/serve/localModelProbe.js";
import { routesConfigPath } from "../out/shared/bridge/routesConfig.js";

const CONFIG = routesConfigPath(openWorkspaceId());
const CLAIM = `${CONFIG}.claim`;
const configWith = (url) =>
  buildRoutesConfig(
    { enabled: true, localEndpoint: "" },
    { serve: url ? { url, password: "example" } : null, cloudRoutes: [], localEndpoint: "", localContextWindow: null, issue: "" },
    null
  );
const publishedUrl = () => JSON.parse(readFileSync(CONFIG, "utf8")).openCodeServerUrl;
/** A claim held by another window that's alive: its process is this test's parent. */
const claimElsewhere = () =>
  writeFileSync(CLAIM, JSON.stringify({ acquiredAt: Date.now(), pid: process.ppid, host: hostname(), owner: "another window" }));

beforeEach(() => {
  rmSync(dirname(CONFIG), { recursive: true, force: true });
  mkdirSync(dirname(CONFIG), { recursive: true });
});

test("a window that stops blanks the address before it lets go of it", (t) => {
  const remove = fs.rmSync;
  writeRoutesConfig(configWith("http://127.0.0.1:1"));
  let addressAtRelease = null;
  t.mock.method(fs, "rmSync", (path, options) => {
    if (path === CLAIM) addressAtRelease = publishedUrl();
    remove(path, options);
  });
  writeRoutesConfig(configWith(""));
  assert.equal(addressAtRelease, "", "the claim went while the old address was still there");
  assert.equal(fs.existsSync(CLAIM), false);
});

test("a window with no server never blanks another window's address", () => {
  writeFileSync(CONFIG, JSON.stringify(configWith("http://127.0.0.1:2")));
  claimElsewhere();
  assert.equal(writeRoutesConfig(configWith("")), true);
  assert.equal(publishedUrl(), "http://127.0.0.1:2");
  assert.equal(fs.existsSync(CLAIM), true);
});

test("a window with no server still writes the routes when nobody publishes", () => {
  writeRoutesConfig(configWith(""));
  assert.equal(publishedUrl(), "");
  assert.equal(fs.existsSync(CLAIM), false, "and it leaves the claim free for a window that has one");
});

test("a local model that misses one question keeps the window it reported", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let answers = true;
  const server = createServer((_request, response) => {
    if (!answers) return response.writeHead(503).end();
    response.end(JSON.stringify({ default_generation_settings: { n_ctx: 32_768 }, model_alias: "Qwen3-8B" }));
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  t.after(() => server.close());
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const known = { nCtx: 32_768, modelDisplayName: "Qwen3-8B" };

  assert.deepEqual(await readLocalProps(endpoint), known);
  answers = false;
  t.mock.timers.setTime(Date.now() + 60_000);
  assert.deepEqual(await readLocalProps(endpoint), known);
  assert.deepEqual(await readLocalProps(`${endpoint}/other`), { nCtx: null, modelDisplayName: null }, "another address starts from nothing");
});
