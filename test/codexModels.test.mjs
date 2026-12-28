// Which model, effort and speed a Codex turn gets. The app-server that runs the turn decides, and what any
// other Codex on the machine lists only ever shows in the menus.
import { home, workspace } from "./support/extensionHost.mjs";
import { appServer, CODEX, model, quiet } from "./support/codexAppServer.mjs";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { CODEX_MODELS_CACHE_PATH } from "../out/shared/providers/codex/codexHome.js";
import { cacheFileSelectableModels } from "../out/shared/providers/codex/modelsCacheFile.js";
import { listCodexEffortLevels } from "../out/shared/providers/codex/models.js";

const load = createRequire(import.meta.url);
const catalog = load("../out/shared/providers/codex/modelCatalog.js");
const pins = load("../out/shared/providers/codex/unlistedModelPins.js");
const cli = load("../out/shared/providers/codex/cliResolver.js");
const bootstrap = load("../out/epicHandshake/appServer/appServerBootstrap.js");
const { AppServerLifecycle } = load("../out/epicHandshake/appServer/appServerLifecycle.js");
const { ensureCodexCatalog, showStoredCatalog } = load("../out/epicHandshake/codexSettings/codexCatalogRefresh.js");
const { askModelList } = load("../out/epicHandshake/codexSettings/codexModelList.js");
const { readSessionPin, writeSessionEffort, writeSessionModel, writeSessionServiceTier } = load("../out/epicHandshake/codexSettings/codexSessionPin.js");
const { spawnFreshThread } = load("../out/epicHandshake/codexThread/threadLifecycle.js");
const { ensureReadyThread } = load("../out/epicHandshake/codexThread/threadReadiness.js");
const record = load("../out/epicHandshake/codexThread/threadRecord.js");
const { buildTurnStartParams } = load("../out/epicHandshake/codexTurn/turnStartParams.js");

const FAST = { id: "priority", name: "Fast" };
const OWN = model("own-model", { isDefault: true, serviceTiers: [FAST] });
const storedList = join(home, ".wat321", "codex-model-catalog.json");
const shown = () => (catalog.getCodexCatalog()?.entries ?? []).map((e) => e.slug);

// Codex's cache file, which names a model that no app-server here lists.
mkdirSync(join(home, ".codex"));
writeFileSync(
  join(home, ".codex", "models_cache.json"),
  JSON.stringify({
    models: [
      { slug: "file-model", display_name: "File", visibility: "list", default_reasoning_level: "low", supported_reasoning_levels: [{ effort: "low" }] },
      { slug: "hidden-model", visibility: "hide", supported_reasoning_levels: [{ effort: "low" }, { effort: "max" }] },
    ],
  })
);

beforeEach(() => {
  catalog.clearCodexCatalog();
  rmSync(join(home, ".wat321"), { recursive: true, force: true });
});

/** Saves a session with these picks and says what its next turn asks this app-server for. */
async function turn(client, picks = {}) {
  record.saveBridgeThreadRecord({ ...record.loadBridgeThreadRecord(workspace), threadId: "t", ...record.NO_PICKS, ...picks });
  const { model: slug, effort, serviceTier } = await buildTurnStartParams({ client, threadId: "t", prompt: "hi", workspacePath: workspace, wsHash: "ws", logger: quiet });
  return [slug, effort, serviceTier];
}
/** Starts a session with these picks. */
async function born(client, picks = {}) {
  await spawnFreshThread({ client, record: { ...record.loadBridgeThreadRecord(workspace), ...picks }, workspacePath: workspace, logger: quiet });
  const { model: slug, effort } = record.loadBridgeThreadRecord(workspace);
  return { asked: client.asked("thread/start")[0].model, kept: [slug, effort] };
}

describe("without picks", () => {
  test("a session is born on what its own app-server recommends, and asks once", async () => {
    const client = appServer({ models: [model("other"), OWN] });
    assert.deepEqual(await born(client), { asked: "own-model", kept: ["own-model", "medium"] });
    assert.deepEqual(await turn(client), ["own-model", "medium", "default"]);
    assert.equal(client.asked("model/list").length, 1);
  });

  test("a list from another Codex decides nothing, and neither does the cache file", async () => {
    await askModelList(appServer({ models: [model("probe-model", { isDefault: true })] }), quiet);
    const silent = appServer();
    assert.deepEqual(await born(silent), { asked: undefined, kept: [null, null] });
    assert.deepEqual(await turn(silent, { serviceTier: "priority" }), [null, null, "default"]);
    assert.equal(readSessionPin(workspace).model, "probe-model", "the menus show the best there is");
    catalog.clearCodexCatalog();
    assert.equal(readSessionPin(workspace).model, "file-model");
  });

  test("an effort picked alone waits for a model that offers it", async () => {
    assert.deepEqual((await born(appServer(), { effort: "high" })).kept, [null, "high"]);
    assert.deepEqual(await turn(appServer(), { effort: "high" }), [null, null, "default"]);
    assert.deepEqual(await turn(appServer({ models: [OWN] }), { effort: "high" }), ["own-model", "high", "default"]);
    assert.deepEqual(await turn(appServer({ models: [OWN] }), { effort: "ultra" }), ["own-model", "medium", "default"]);
  });
});

describe("with picks", () => {
  const picks = { model: "own-model", effort: "high", serviceTier: "priority" };

  test("a turn goes out as picked, with nothing asked", async () => {
    const client = appServer({ models: [OWN] });
    assert.deepEqual(await turn(client, picks), ["own-model", "high", "priority"]);
    assert.equal(client.asked("model/list").length, 0);
    assert.equal((await born(client, picks)).asked, "own-model");
    assert.equal(client.asked("model/list").length, 0);
  });

  test("an effort or a speed gives way once the app-server says its model has none", async () => {
    const client = appServer({ models: [model("own-model")] });
    await askModelList(client, quiet);
    assert.deepEqual(await turn(client, picks), ["own-model", "high", "default"]);
    assert.deepEqual(await turn(client, { ...picks, effort: "ultra" }), ["own-model", "medium", "default"]);
    assert.deepEqual(await turn(client, { ...picks, model: "typed-by-hand" }), ["typed-by-hand", "high", "priority"]);
  });

  test("a model without an effort takes its own default", async () => {
    assert.deepEqual(await turn(appServer({ models: [OWN] }), { model: "own-model" }), ["own-model", "medium", "default"]);
  });

  test("a change of model takes along what the new one offers", async () => {
    await askModelList(appServer({ models: [OWN, model("plain", { supportedReasoningEfforts: [{ reasoningEffort: "medium" }] })] }), quiet);
    const picked = (slug) => {
      writeSessionModel(workspace, "own-model");
      writeSessionEffort(workspace, "high");
      writeSessionServiceTier(workspace, "priority");
      writeSessionModel(workspace, slug);
      const { model: kept, effort, serviceTier } = record.loadBridgeThreadRecord(workspace);
      return [kept, effort, serviceTier];
    };
    assert.deepEqual(picked("own-model"), ["own-model", "high", "priority"]);
    assert.deepEqual(picked("plain"), ["plain", "medium", null]);
    assert.deepEqual(picked("nobody-knows-it"), ["nobody-knows-it", null, null]);
  });
});

describe("a stored session's model", () => {
  const day = join(home, ".codex", "sessions", "2026", "01", "01");
  const resume = (client, slug) => {
    mkdirSync(day, { recursive: true });
    const threadId = `0000-${slug}`;
    writeFileSync(join(day, `rollout-2026-01-01T00-00-00-${threadId}.jsonl`), `${JSON.stringify({ type: "session_meta", payload: { model: slug } })}\n`);
    record.saveBridgeThreadRecord({ ...record.loadBridgeThreadRecord(workspace), threadId, consecutiveFailures: 0 });
    return ensureReadyThread({ client, workspacePath: workspace, logger: quiet });
  };

  test("is refused only when the app-server that would run it says so", async () => {
    const menusShow = (slug) => askModelList(appServer({ models: [model(slug)] }), quiet);
    const without = appServer({ models: [OWN] });
    await menusShow("other");
    await assert.rejects(resume(without, "rare"), /stores a model slug "rare" that the installed Codex does not recognize/);
    assert.equal(record.loadBridgeThreadRecord(workspace).consecutiveFailures, 1);
    assert.equal(without.asked("thread/resume").length, 0);
    for (const client of [appServer({ models: [model("rare")] }), appServer()]) {
      await menusShow("other");
      await resume(client, "rare");
      assert.equal(client.asked("thread/resume").length, 1);
    }
  });

  test("is asked about again, since OpenAI may have just switched it on", async () => {
    let models = [OWN];
    const client = appServer({ models: () => models });
    await askModelList(client, quiet);
    models = [OWN, model("rare")];
    await resume(client, "rare");
    assert.equal(client.asked("model/list").length, 2);
  });

  test("passes with nothing asked when it's listed or pinned", async () => {
    await askModelList(appServer({ models: [OWN] }), quiet);
    pins.rememberUnlistedPin("typed");
    const client = appServer();
    await resume(client, "own-model");
    await resume(client, "typed");
    assert.equal(client.asked("model/list").length, 0);
  });
});

describe("the list the menus show", () => {
  test("comes from the app-server that was asked last, and each keeps its own", async () => {
    const [slow, fast] = [Promise.withResolvers(), Promise.withResolvers()];
    const [first, second] = [appServer({ models: slow.promise }), appServer({ models: fast.promise })];
    pins.rememberUnlistedPin("late-model");
    const asks = [askModelList(first, quiet), askModelList(second, quiet)];
    fast.resolve([model("newer")]);
    await asks[1];
    slow.resolve([model("late-model", { isDefault: true })]);
    await asks[0];
    assert.deepEqual(shown(), ["newer"]);
    assert.deepEqual(JSON.parse(readFileSync(storedList, "utf8")).entries.map((e) => e.slug), ["newer"]);
    assert.deepEqual(pins.listUnlistedPins(), ["late-model"]);
    assert.equal((await turn(first))[0], "late-model");
  });

  test("has every effort there is, a hidden model's too, for a model that nobody describes", async () => {
    const efforts = () => listCodexEffortLevels().map(({ effort }) => effort);
    assert.deepEqual(efforts(), ["low", "max"], "from the cache file");
    const levels = (...names) => ({ supportedReasoningEfforts: names.map((reasoningEffort) => ({ reasoningEffort })) });
    await askModelList(appServer({ models: [model("own", levels("medium")), model("secret", { hidden: true, ...levels("medium", "ultra") })] }), quiet);
    assert.deepEqual(efforts(), ["medium", "ultra"]);
  });

  test("drops an answer that was on its way when it was cleared", async () => {
    const list = Promise.withResolvers();
    const ask = askModelList(appServer({ models: list.promise }), quiet);
    catalog.clearCodexCatalog();
    list.resolve([OWN]);
    await ask;
    assert.equal(catalog.getCodexCatalog(), null);
  });

  test("keeps what it had when Codex fails, names nothing or sends rubbish", async () => {
    await askModelList(appServer({ models: [OWN] }), quiet);
    for (const models of [null, [], [null, 7, { id: "" }]]) await askModelList(appServer({ models }), quiet);
    assert.deepEqual(shown(), ["own-model"]);
    await askModelList(appServer({ models: [{ id: "bare", supportedReasoningEfforts: [null, {}, { reasoningEffort: "low" }], serviceTiers: "x", upgradeInfo: { model: "next", retirementAt: 5 } }] }), quiet);
    assert.deepEqual(catalog.getCodexCatalog().entries[0], {
      slug: "bare", displayName: "bare", description: "", defaultEffort: null, supportedEfforts: [{ effort: "low", description: "" }],
      upgrade: { model: "next", retirementAtMs: 5_000 }, serviceTiers: [], hidden: false, isDefault: false,
    });
  });

  test("forgets a typed pin once Codex lists the model", async () => {
    pins.rememberUnlistedPin("own-model");
    await askModelList(appServer({ models: [OWN] }), quiet);
    assert.deepEqual(pins.listUnlistedPins(), []);
  });
});

describe("the stored list", () => {
  const NEWER = { ...CODEX, version: "codex-cli 2" };

  test("belongs to the Codex that gave it, though a newer one is there by now", async (t) => {
    t.mock.method(cli, "resolveCodexCli", async () => NEWER);
    await askModelList(appServer({ models: [OWN] }), quiet);
    catalog.clearCodexCatalog();
    await showStoredCatalog(quiet);
    assert.equal(catalog.getCodexCatalog(), null);
    cli.resolveCodexCli.mock.mockImplementation(async () => CODEX);
    await showStoredCatalog(quiet);
    assert.deepEqual(shown(), ["own-model"]);
  });

  test("never takes the place of a newer answer", async (t) => {
    t.mock.method(cli, "resolveCodexCli", async () => CODEX);
    await askModelList(appServer({ models: [OWN] }), quiet);
    catalog.showCodexCatalog({ entries: [{ slug: "newest" }], fetchedAt: Date.now() + 1_000 });
    await showStoredCatalog(quiet);
    assert.deepEqual(shown(), ["newest"]);
  });
});

test("broken rows in Codex's cache file are passed over", () => {
  const good = { slug: "gpt-good", visibility: "list", supported_reasoning_levels: [null, "high", { effort: 5 }, { effort: "low" }] };
  const rows = [null, "text", [], { slug: 5 }, { slug: "" }, { slug: "gpt-hidden" }, good];
  mkdirSync(dirname(CODEX_MODELS_CACHE_PATH), { recursive: true });
  for (const models of [rows, null, "none", {}]) {
    writeFileSync(CODEX_MODELS_CACHE_PATH, JSON.stringify({ models }));
    const expected = models === rows ? [["gpt-good", ["low"]]] : [];
    assert.deepEqual(cacheFileSelectableModels().map((m) => [m.slug, m.supportedEfforts.map((e) => e.effort)]), expected);
  }
  rmSync(CODEX_MODELS_CACHE_PATH);
});

test("the menus ask Codex itself only when their list is old, or when they're told to", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 5, 15) });
  t.mock.method(cli, "resolveCodexCli", async () => CODEX);
  const probes = [];
  t.mock.method(bootstrap, "spawnInitializedAppServer", async () => probes[probes.push(appServer({ models: [OWN] })) - 1]);
  await ensureCodexCatalog(quiet);
  await ensureCodexCatalog(quiet);
  assert.equal(probes.length, 1);
  t.mock.timers.tick(11 * 60_000);
  await ensureCodexCatalog(quiet);
  await ensureCodexCatalog(quiet, { force: true });
  assert.deepEqual(probes.map((p) => p.isAlive), [false, false, false]);
  bootstrap.spawnInitializedAppServer.mock.mockImplementation(async () => { throw new Error("no spawn"); });
  await ensureCodexCatalog(quiet, { force: true });
  assert.deepEqual(shown(), ["own-model"]);
});

test("an upgraded Codex gets a new app-server, and the old one's list is gone", async (t) => {
  let current = CODEX;
  t.mock.method(cli, "resolveCodexCli", async () => current);
  t.mock.method(cli, "peekResolvedCodexCli", () => current);
  const [late, next] = [Promise.withResolvers(), Promise.withResolvers()];
  const servers = [appServer({ models: late.promise }), appServer({ models: next.promise, cli: { ...CODEX, version: "codex-cli 2" } })];
  t.mock.method(bootstrap, "spawnInitializedAppServer", async () => servers[bootstrap.spawnInitializedAppServer.mock.callCount()]);
  const lifecycle = new AppServerLifecycle(quiet, () => false);
  t.after(() => lifecycle.stop());
  assert.equal(await lifecycle.ensureClient(), servers[0]);
  assert.equal(await lifecycle.ensureClient(), servers[0]);
  catalog.showCodexCatalog({ entries: [{ slug: "old-model" }], fetchedAt: Date.now() });
  current = servers[1].cli;
  assert.equal(await lifecycle.ensureClient(), servers[1]);
  assert.equal(servers[0].isAlive, false);
  assert.deepEqual(shown(), []);
  late.resolve([OWN]);
  await askModelList(servers[0], quiet);
  assert.deepEqual(shown(), []);
  next.resolve([model("new-model")]);
  await askModelList(servers[1], quiet);
  assert.deepEqual(shown(), ["new-model"]);
});
