// OpenCode's item on the status bar: which route it shows, a call while it runs, and how full its session is.
import { standIn, vscode } from "./support/extensionHost.mjs";
import { startOpenCode } from "./support/openCodeServe.mjs";
import { until } from "./support/mail.mjs";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { bridgeStateDir, openCodeRoutesStateDir } from "../out/engine/openWorkspace.js";
import { createOpenCodeRoutesStatusBarItem } from "../out/openCodeRoutes/statusBar/statusBarItem.js";

const PICKLE = { id: "big-pickle", alias: "Big Pickle", model: "big-pickle", kind: "remote", dataRetention: "retained", harnessProviderID: "opencode", contextWindow: 20_000 };
const OTHER = { ...PICKLE, id: "other", alias: "Other One", model: "other", contextWindow: undefined };
const LOCAL = { ...PICKLE, id: "local-llm", alias: "Local LLM", model: "", kind: "local", dataRetention: "local", harnessProviderID: "llama.cpp", contextWindow: 10_000, loadedModel: "Qwen3-8B", endpoint: "http://x" };

const save = (dir, name, value) => (mkdirSync(dir, { recursive: true }), writeFileSync(join(dir, name), JSON.stringify(value)));
const config = (more) => save(openCodeRoutesStateDir(), "config.json", { enabled: true, activeInstanceId: "big-pickle", openCodeServerUrl: "", openCodeServerPassword: "", openCodeServerIssue: "", instances: [LOCAL, PICKLE, OTHER], ...more });
const lastUsed = (instanceId) => save(openCodeRoutesStateDir(), "last-used.json", { instanceId });
const aliases = (map) => save(bridgeStateDir(), "session-aliases.json", { opencode: {}, local: {}, activeAliases: { opencode: null, local: null }, ...map });
const beat = (more) => save(openCodeRoutesStateDir(), "heartbeat.json", { phase: "calling", requestId: "r", startedAt: new Date(Date.now() - 7_000).toISOString(), alias: "Big Pickle", instanceId: "big-pickle", sessionId: null, model: "big-pickle", timeoutMs: 1, tokens: 0, tokensPerSec: 0, waitMode: "standard", ...more });

let item;
let close = () => {};
/** Starts the item anew and returns what it shows, without the icon a running call blinks with. */
const show = (t) => {
  close();
  const context = vscode.extensionContext();
  const made = createOpenCodeRoutesStatusBarItem(context, { show() {} });
  close = () => [made, ...context.subscriptions].forEach((each) => each.dispose());
  t.after(close);
  item = standIn.statusBarItems.at(-1);
  return text();
};
const text = () => item.text.replace(/\$\(comment(-discussion-quote)?\)/, "(busy)");
const hover = () => item.tooltip.value;

beforeEach(() => {
  standIn.reset();
  standIn.openFolders(join(process.env.HOME, "workspace"));
  standIn.settings.user = { "wat321.enableOpenCode": true };
  for (const dir of [openCodeRoutesStateDir(), bridgeStateDir()]) rmSync(dir, { recursive: true, force: true });
});

test("it's hidden without a config, and with OpenCode turned off", async (t) => {
  show(t);
  assert.equal(item.visible, false);
  config({ enabled: false });
  show(t);
  assert.equal(item.visible, false);
  config();
  assert.equal(show(t), "$(wat321-opencode) Big Pickle");
  assert.equal(item.visible, true);
  await vscode.workspace.getConfiguration("wat321").update("enableOpenCode", false, vscode.ConfigurationTarget.Global);
  assert.equal(item.visible, false);
});

test("it shows the route that answered last, else the picked one, and says when there's no server", (t) => {
  config({ openCodeServerIssue: "No CLI here." });
  assert.equal(show(t), "$(wat321-opencode) Big Pickle $(wat321-square-alert)");
  assert.match(hover(), /\*\*OpenCode session token context\*\*[^]*Model: Big Pickle \(20k context\)[^]*No CLI here\.[^]*RETENTION/);
  lastUsed("local-llm");
  assert.equal(show(t), "$(wat321-llama) Local LLM $(wat321-square-alert)");
  assert.match(hover(), /\*\*Local LLM session token context\*\*/);
  assert.doesNotMatch(hover(), /RETENTION/);
  lastUsed("gone");
  assert.match(show(t), /Big Pickle/);
});

test("a session shows the route it was made on, also after another one was picked", (t) => {
  config({ activeInstanceId: "other" });
  assert.match(show(t), /Other One/, "nobody has a session yet");
  aliases({ opencode: { S1: { sessionId: "one", instanceId: "big-pickle" } }, activeAliases: { opencode: "S1" } });
  assert.match(show(t), /Big Pickle/);
  assert.match(hover(), /S1[^]*Model: Big Pickle/);
  aliases({ opencode: { S1: "one" }, activeAliases: { opencode: "S1" } });
  assert.match(show(t), /Other One/, "an early version didn't write the route down");
  aliases({ opencode: { S1: { sessionId: "one", instanceId: "big-pickle" } }, activeAliases: { opencode: null } });
  assert.match(show(t), /Other One/, "the next prompt starts a new session");
});

test("a call shows its own route: the seconds first, then its tokens", async (t) => {
  config();
  beat({ alias: "Other One", instanceId: "other" });
  assert.equal(show(t), "(busy) Other One 7s");
  beat({ alias: "Other One", instanceId: "other", tokens: 1_234, tokensPerSec: 25 });
  assert.equal(show(t), "(busy) Other One 1.2kt");
  assert.match(hover(), /Generation: 1234 tokens$/m);
  standIn.settings.user["wat321.enableTokensPerSecondCounters"] = true;
  assert.equal(show(t), "(busy) Other One 1.2kt @ 25/s");
  assert.match(hover(), /Generation: 1234 tokens at 25 tok\/s$/m);
  const stale = new Date(Date.now() - 16_000);
  utimesSync(join(openCodeRoutesStateDir(), "heartbeat.json"), stale, stale);
  assert.equal(show(t), "$(wat321-opencode) Big Pickle", "a call that died");
});

test("it shows how full the session is, and that of a call in another session", async (t) => {
  const openCode = await startOpenCode(t);
  const [first, second] = [openCode.newSession(), openCode.newSession({ turnMs: 1 })];
  openCode.prompt(second, "x");
  config({ openCodeServerUrl: openCode.serve.url, openCodeServerPassword: openCode.serve.password });
  aliases({ opencode: { S1: { sessionId: first.id, instanceId: "other" }, S2: { sessionId: second.id, instanceId: "big-pickle" } }, activeAliases: { opencode: "S2" } });
  save(bridgeStateDir(), "config.json", { projectName: "Pickles" });
  show(t);
  await until(() => / \d/.test(text()), "the figures");
  // 5,235 of 20,000 tokens.
  assert.equal(text(), "$(wat321-opencode) Big Pickle 5.2k 26%");
  assert.match(hover(), /"Pickles Epic Handshake" {2}\n"Claude-to-OpenCode S2"/);
  assert.match(hover(), /Pickles 5k \/ 20k[^]*26% used[^]*Auto-Compact at ~17k/);
  beat({ sessionId: second.id, tokens: 1_000 });
  await until(() => /busy/.test(text()), "the call");
  assert.equal(text(), "(busy) Big Pickle 6.2k 31%");
});
