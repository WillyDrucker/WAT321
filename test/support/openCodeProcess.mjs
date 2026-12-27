// The `opencode serve` that WAT321 starts, as a small script that runs in its place. It reads the real config
// file, and `behavior.json` next to that says what else it does.
import { home } from "./extensionHost.mjs";
import { quiet } from "./codexAppServer.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { openCodeRoutesStateDir } from "../../out/engine/openWorkspace.js";
import { isPidAlive } from "../../out/engine/pidLiveness.js";
import { OpenCodeServeManager } from "../../out/openCodeRoutes/serve/openCodeServeManager.js";

/** How the manager finds the program. */
export const cli = createRequire(import.meta.url)("../../out/shared/providers/opencode/cliResolver.js");
const WORKDIR = join(openCodeRoutesStateDir(), "opencode-workdir");
const LOG = join(WORKDIR, "log.txt");
export const LOCAL = { localEndpoint: "http://127.0.0.1:1", localContextWindow: 40_000 };
export const ON = { enabled: true, apiKey: "", localEndpoint: "", localContextWindow: null };
assert.ok(WORKDIR.startsWith(home));

/** `log.txt` says what it was asked. */
const SERVER = `
const { appendFileSync, readFileSync } = require("node:fs");
const { createServer } = require("node:http");
const does = () => JSON.parse(readFileSync("behavior.json", "utf8"));
const note = (text) => appendFileSync("log.txt", text + "\\n");
const starts = () => readFileSync("log.txt", "utf8").split("start ").length - 1;
const readConfig = () => JSON.parse(readFileSync("opencode.json", "utf8"));
let config = readConfig();
note("start " + process.pid + " key=" + (process.env.OPENCODE_API_KEY ?? ""));
if (does().dies || (does().diesAtFirst && starts() === 1)) process.exit(1);
const model = (providerID, modelID, context) => ({ providerID, modelID, name: modelID, enabled: true, status: "active", limit: { context } });
const lists = {
  "/api/info": () => does().isOld ? null : ({ version: "2.3.4" }),
  "/api/location": () => ({}),
  "/api/location/reload": () => { note("reload"); if (does().refusesReload) return null; config = readConfig(); return {}; },
  "/api/agent": () => ({ data: Object.keys(config.agents ?? {}).map((id) => ({ id })) }),
  "/api/model": () => ({ data: [
    ...(does().isOffline ? [] : [model("opencode", does().cloudModel ?? "cloud-one", 200000)]),
    ...Object.entries(config.providers ?? {}).flatMap(([id, { models }]) => Object.entries(models ?? {}).map(([name, m]) => model(id, name, does().ownWindow ?? m.limit?.context ?? 8000))),
  ] }),
};
createServer((request, response) => {
  const right = request.headers.authorization === "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_PASSWORD).toString("base64");
  const answer = right ? lists[request.url]?.() : null;
  const ms = request.url.endsWith("/reload") ? does().reloadMs ?? 0 : 0;
  setTimeout(() => response.writeHead(answer ? 200 : 404).end(JSON.stringify(answer ?? {})), ms);
}).listen(Number(process.argv.at(-1)), "127.0.0.1");
`;

export const behave = (behavior) => writeFileSync(join(WORKDIR, "behavior.json"), JSON.stringify(behavior));
export const log = () => (existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean) : []);
export const starts = () => log().filter((line) => line.startsWith("start"));
export const pids = () => starts().map((line) => Number(line.split(" ")[1]));
export const until = async (isTrue, what) => {
  for (let i = 0; i < 200; i++) {
    if (isTrue()) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  assert.fail(`never happened: ${what}`);
};

/** For the start of each test: an empty folder, and a server that does as it should. */
export function installOpenCode(t) {
  rmSync(WORKDIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  mkdirSync(WORKDIR, { recursive: true });
  writeFileSync(join(WORKDIR, "serve"), SERVER);
  behave({});
  t.mock.method(cli, "resolveOpenCodeCli", async () => ({ command: process.execPath, needsShell: false, source: "path", version: "2.3.4" }));
}

export function manage(t) {
  const lines = [];
  const manager = new OpenCodeServeManager({ ...quiet, info: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) });
  let changes = 0;
  manager.onStateChanged(() => changes++);
  t.after(async () => {
    manager.dispose();
    await until(() => !pids().some(isPidAlive), "the last server ends");
  });
  return { manager, lines, changes: () => changes, state: () => manager.getState() };
}
