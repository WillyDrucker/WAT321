// Finding and stopping the CLIs, and the Codex model catalog, with Codex, the
// shell and VS Code stubbed: the search along PATH on macOS and Linux, a
// `taskkill` that fails, a session with no catalog yet, answers from an earlier
// client, and an allowlist that can't be written.
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");

const repo = process.argv[2] ?? path.join(__dirname, "..");
const out = process.argv[3] ? path.resolve(process.argv[3]) : path.join(repo, "out");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "wat321-providers-"));
process.env.USERPROFILE = home;
process.env.HOME = home;
const workspace = path.join(home, "ws");
fs.mkdirSync(workspace, { recursive: true });
console.log(`build under test: ${out}`);

let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const flush = () => new Promise((r) => setImmediate(r));
async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i++) await flush();
}

// ---- stubs -------------------------------------------------------
const abs = (rel) => path.join(out, ...rel.split("/"));
const vscodeStub = {
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: workspace }, name: "ws" }],
    getConfiguration: () => ({ get: (_k, fallback) => fallback, update: async () => {} }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
  },
  window: {
    createOutputChannel: () => ({ appendLine() {}, info() {}, warn() {}, error() {}, show() {}, dispose() {} }),
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
  },
  commands: { executeCommand: async () => undefined },
  extensions: { getExtension: () => undefined },
};
const spawns = [];
const bootstrapStub = {
  spawnInitializedAppServer: () =>
    new Promise((resolve) => {
      const client = fakeClient();
      spawns.push({ client, release: () => resolve(client) });
    }),
};
let resolvedCli = { command: "codex", needsShell: false, source: "path", version: "codex-cli 1" };
const resolverStub = {
  resolveCodexCli: async () => resolvedCli,
  peekResolvedCodexCli: () => resolvedCli,
  forgetResolvedCodexCli: () => {},
  codexCliIdentity: (r) => `${r.command}@${r.version}`,
};
const stubs = new Map([
  [abs("WAT321_EPIC_HANDSHAKE/appServer/appServerBootstrap.js"), bootstrapStub],
  [abs("shared/providers/codex/cliResolver.js"), resolverStub],
]);
const origLoad = Module._load;
Module._load = function (request, parent) {
  if (request === "vscode") return vscodeStub;
  if (request.startsWith(".") && parent?.filename) {
    const stub = stubs.get(`${path.resolve(path.dirname(parent.filename), request)}.js`);
    if (stub) return stub;
  }
  return origLoad.apply(this, arguments);
};
const load = (rel) => require(abs(rel));
const logger = {
  lines: [],
  info(m) { this.lines.push(`info ${m}`); },
  warn(m) { this.lines.push(`warn ${m}`); },
  error(m) { this.lines.push(`error ${m}`); },
  show() {},
};

/** A Codex client whose requests the test answers. `model/list` waits
 * for `answerList` unless `autoList` is set, and other methods answer
 * from `replies`. */
function fakeClient(opts = {}) {
  const client = {
    isAlive: true,
    killed: false,
    requests: [],
    pendingLists: [],
    autoList: opts.autoList ?? null,
    replies: opts.replies ?? {},
    forceKill() { this.killed = true; this.isAlive = false; },
    async shutdown() { this.isAlive = false; },
    sendRequest(method, params) {
      this.requests.push({ method, params });
      if (method === "model/list") {
        if (this.autoList === "fail") return Promise.reject(new Error("model/list timed out"));
        if (this.autoList !== null) return Promise.resolve(listAnswer(this.autoList));
        return new Promise((resolve, reject) => this.pendingLists.push({ resolve, reject }));
      }
      const reply = this.replies[method];
      return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply ?? {});
    },
    answerList(slugs) { this.pendingLists.shift().resolve(listAnswer(slugs)); },
  };
  return client;
}
function listAnswer(slugs) {
  return {
    data: slugs.map((slug, i) => ({
      id: slug,
      displayName: slug,
      description: "",
      hidden: false,
      isDefault: i === 0,
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }],
      serviceTiers: [],
    })),
    nextCursor: null,
  };
}
const threadReplies = () => ({
  "thread/start": { thread: { id: `thr-${Math.random().toString(36).slice(2, 8)}`, path: null, ephemeral: false } },
  "thread/name/set": {},
});

// The display fallback a session must never be born or run on.
fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
fs.writeFileSync(
  path.join(home, ".codex", "models_cache.json"),
  JSON.stringify({
    models: [
      {
        slug: "file-model",
        display_name: "File Model",
        visibility: "list",
        priority: 1,
        default_reasoning_level: "medium",
        supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }],
        service_tiers: [{ id: "fast", name: "Fast" }],
      },
    ],
  })
);

(async () => {
  // ---- the POSIX PATH search
  {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    const origSpawn = childProcess.spawn;
    const probed = [];
    childProcess.spawn = (command) => {
      probed.push(command);
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      setImmediate(() => {
        child.stdout.emit("data", Buffer.from("mytool 1.2.3\n"));
        child.emit("close", 0);
      });
      return child;
    };
    const origPath = process.env.PATH;
    const origCwd = process.cwd();
    const base = path.join(home, "posix");
    const relDir = path.join(base, "relbin");
    const dirOnly = path.join(base, "dironly");
    const realDir = path.join(base, "realbin");
    for (const d of [relDir, path.join(dirOnly, "mytool"), realDir]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(relDir, "mytool"), "#!/bin/sh\n");
    fs.writeFileSync(path.join(realDir, "mytool"), "#!/bin/sh\n");
    process.chdir(base);
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });
    try {
      const { createCliResolver } = load("shared/providers/cliResolver.js");
      const spec = { pathCommand: "mytool", extensionId: null, bundledRelPath: () => null };
      process.env.PATH = ["relbin", dirOnly, realDir].join(path.delimiter);
      const found = await createCliResolver(spec).resolve();
      check("POSIX: the command resolves to the absolute file on PATH", found?.command === path.join(realDir, "mytool"), found?.command);
      check("POSIX: a relative entry and a directory are passed over", probed.length === 1 && probed[0] === path.join(realDir, "mytool"), probed.join(" | "));
      probed.length = 0;
      process.env.PATH = ["relbin", dirOnly].join(path.delimiter);
      const none = await createCliResolver(spec).resolve();
      check("POSIX: no file on PATH resolves to nothing and spawns nothing", none === null && probed.length === 0, `${none?.command ?? "null"}, ${probed.length} spawns`);
    } finally {
      Object.defineProperty(process, "platform", platform);
      process.env.PATH = origPath;
      process.chdir(origCwd);
      childProcess.spawn = origSpawn;
    }
  }

  // ---- the taskkill fallback
  {
    const origSpawn = childProcess.spawn;
    const killers = [];
    childProcess.spawn = (command, args) => {
      const killer = new EventEmitter();
      killer.command = command;
      killer.args = args;
      killer.unref = () => {};
      killers.push(killer);
      return killer;
    };
    try {
      const { killCliProcessTree } = load("shared/providers/cliProcess.js");
      const run = (finish) => {
        const kills = [];
        killCliProcessTree({ pid: 4242, kill: (sig) => { kills.push(sig); return true; } });
        finish(killers[killers.length - 1]);
        return kills;
      };
      const ok = run((k) => k.emit("exit", 0, null));
      check("taskkill exiting 0 leaves the child alone", ok.length === 0, ok.join(","));
      const k = killers[killers.length - 1];
      check("taskkill is named in full and ends the tree", /taskkill\.exe$/i.test(k.command) && k.args.includes("/T") && k.args.includes("/F"));
      const failed = run((k2) => k2.emit("exit", 1, null));
      check("taskkill exiting with an error kills the child directly", failed.length === 1 && failed[0] === "SIGKILL", failed.join(","));
      const signalled = run((k2) => k2.emit("exit", null, "SIGTERM"));
      check("taskkill ended by a signal kills the child directly", signalled.length === 1 && signalled[0] === "SIGKILL", signalled.join(","));
      const errored = run((k2) => k2.emit("error", new Error("spawn failed")));
      check("taskkill that cannot start kills the child directly", errored.length === 1, errored.join(","));
    } finally {
      childProcess.spawn = origSpawn;
    }
  }

  // ---- a session pin with no live catalog
  const catalog = load("shared/providers/codex/modelCatalog.js");
  const { syncCodexCatalog } = load("WAT321_EPIC_HANDSHAKE/codexSettings/codexCatalogSync.js");
  const { freshenCodexCatalog } = load("WAT321_EPIC_HANDSHAKE/codexSettings/codexCatalogRefresh.js");
  const { spawnFreshThread } = load("WAT321_EPIC_HANDSHAKE/codexThread/threadLifecycle.js");
  const { buildTurnStartParams } = load("WAT321_EPIC_HANDSHAKE/codexTurn/turnStartParams.js");
  const { readSessionPin } = load("WAT321_EPIC_HANDSHAKE/codexSettings/codexSessionSettings.js");
  const records = load("WAT321_EPIC_HANDSHAKE/codexThread/threadRecord.js");
  const { workspaceHash } = load("engine/workspaceHash.js");
  const wsHash = workspaceHash(workspace);
  const slugs = () => (catalog.getCodexCatalog() ?? []).map((e) => e.slug);
  const freshRecord = (fields) => ({
    threadId: null,
    sessionCounter: 1,
    workspacePath: workspace,
    createdAt: new Date().toISOString(),
    lastResetAt: null,
    model: null,
    effort: null,
    serviceTier: null,
    pinResolved: true,
    ...fields,
  });
  const turnFor = (threadId) => buildTurnStartParams(threadId, { body: "hi" }, workspace, wsHash);
  {
    catalog.clearCodexCatalog();
    check("fixture: the menus fall back to the cache file", readSessionPin(workspace).model === "file-model", readSessionPin(workspace).model);

    records.saveBridgeThreadRecord(freshRecord({ serviceTier: "fast" }));
    const noList = fakeClient({ autoList: "fail", replies: threadReplies() });
    const born = await spawnFreshThread({ client: noList, record: records.loadBridgeThreadRecord(workspace), workspacePath: workspace, logger });
    const start = noList.requests.find((r) => r.method === "thread/start")?.params ?? {};
    check("no catalog: thread/start names no model", !("model" in start), String(start.model));
    check("no catalog: the record keeps no model", records.loadBridgeThreadRecord(workspace).model === null, String(records.loadBridgeThreadRecord(workspace).model));
    const turn = turnFor(born.threadId);
    check("no catalog: turn/start sends a null model and effort", turn.model === null && turn.effort === null, `${turn.model}/${turn.effort}`);
    check("no catalog: the speed tier falls to standard with no model to offer it", turn.serviceTier === "default", turn.serviceTier);
    check("no catalog: the menus still show the file's guess", readSessionPin(workspace).model === "file-model");

    catalog.clearCodexCatalog();
    records.saveBridgeThreadRecord(freshRecord({ effort: "high" }));
    const noList2 = fakeClient({ autoList: "fail", replies: threadReplies() });
    const born2 = await spawnFreshThread({ client: noList2, record: records.loadBridgeThreadRecord(workspace), workspacePath: workspace, logger });
    const kept = records.loadBridgeThreadRecord(workspace);
    check("an effort picked alone stays on the record of a session born with no catalog", kept.model === null && kept.effort === "high", `${kept.model}/${kept.effort}`);
    check("and is not sent while no model is known", turnFor(born2.threadId).effort === null, String(turnFor(born2.threadId).effort));
    await syncCodexCatalog(fakeClient({ autoList: ["live-model"] }), resolvedCli, logger);
    const later = turnFor(born2.threadId);
    check("once the catalog answers, the turn runs its recommendation with the picked effort", later.model === "live-model" && later.effort === "high", `${later.model}/${later.effort}`);

    catalog.clearCodexCatalog();
    const live = fakeClient({ autoList: ["live-model"], replies: threadReplies() });
    await syncCodexCatalog(live, resolvedCli, logger);
    records.saveBridgeThreadRecord(freshRecord({}));
    await spawnFreshThread({ client: live, record: records.loadBridgeThreadRecord(workspace), workspacePath: workspace, logger });
    const liveStart = live.requests.find((r) => r.method === "thread/start")?.params ?? {};
    const liveRec = records.loadBridgeThreadRecord(workspace);
    check("with a catalog a session is born on its recommendation", liveStart.model === "live-model" && liveRec.model === "live-model" && liveRec.effort === "medium", `${liveStart.model} ${liveRec.model}/${liveRec.effort}`);
    check("and its own fresh answer is not asked for again", live.requests.filter((r) => r.method === "model/list").length === 1);

    catalog.clearCodexCatalog();
    records.saveBridgeThreadRecord(freshRecord({ model: "pinned-model", effort: "low" }));
    const pinnedClient = fakeClient({ autoList: "fail", replies: threadReplies() });
    const born3 = await spawnFreshThread({ client: pinnedClient, record: records.loadBridgeThreadRecord(workspace), workspacePath: workspace, logger });
    const pinnedStart = pinnedClient.requests.find((r) => r.method === "thread/start")?.params ?? {};
    check("an explicit pin is born on its model with no catalog asked", pinnedStart.model === "pinned-model" && !pinnedClient.requests.some((r) => r.method === "model/list"));
    const pinnedTurn = turnFor(born3.threadId);
    check("and every turn sends it", pinnedTurn.model === "pinned-model" && pinnedTurn.effort === "low", `${pinnedTurn.model}/${pinnedTurn.effort}`);

    catalog.clearCodexCatalog();
    records.saveBridgeThreadRecord(freshRecord({ threadId: "thr-legacy", pinResolved: false }));
    const shown = readSessionPin(workspace);
    const migrated = records.loadBridgeThreadRecord(workspace);
    check("a legacy record migrated with no catalog saves no model", migrated.model === null && migrated.pinResolved === true, `${migrated.model}/${migrated.pinResolved}`);
    check("the menus show the file's guess for it", shown.model === "file-model", shown.model);
    check("and its turn sends a null model", turnFor("thr-legacy").model === null, String(turnFor("thr-legacy").model));
  }

  // ---- catalog answers belong to the client asked last
  {
    const { rememberUnlistedPin, listUnlistedPins } = load("shared/providers/codex/unlistedModelPins.js");
    const sidecar = path.join(home, ".wat321", "codex-model-catalog.json");
    const sidecarSlugs = () => {
      try { return JSON.parse(fs.readFileSync(sidecar, "utf8")).entries.map((e) => e.slug); } catch { return []; }
    };
    catalog.clearCodexCatalog();
    rememberUnlistedPin("a-model");
    const a = fakeClient();
    const b = fakeClient();
    const syncA = syncCodexCatalog(a, resolvedCli, logger);
    const syncB = syncCodexCatalog(b, resolvedCli, logger);
    await settle();
    b.answerList(["b-model"]);
    await syncB;
    a.answerList(["a-model"]);
    await syncA;
    check("a slower answer from an earlier client does not replace the newer one", slugs().join() === "b-model", slugs().join());
    check("nor overwrite the saved copy", sidecarSlugs().join() === "b-model", sidecarSlugs().join());
    check("nor drop a typed pin the newer answer does not list", listUnlistedPins().includes("a-model"), listUnlistedPins().join());

    const c = fakeClient();
    const syncC = syncCodexCatalog(c, resolvedCli, logger);
    await settle();
    catalog.clearCodexCatalog();
    c.answerList(["c-model"]);
    await syncC;
    check("an answer still on its way when the catalog is cleared is dropped", catalog.getCodexCatalog() === null, slugs().join());

    const probe = fakeClient({ autoList: ["probe-model"] });
    await syncCodexCatalog(probe, resolvedCli, logger);
    const dispatcher = fakeClient({ autoList: ["probe-model"] });
    await freshenCodexCatalog(dispatcher, logger);
    check("a dispatch asks its own client when the fresh answer is a probe's", dispatcher.requests.filter((r) => r.method === "model/list").length === 1);
    await freshenCodexCatalog(dispatcher, logger);
    check("and not again once its own answer is fresh", dispatcher.requests.filter((r) => r.method === "model/list").length === 1);
  }

  // ---- a binary change retires the warm client's catalog
  {
    catalog.clearCodexCatalog();
    const { AppServerLifecycle } = load("WAT321_EPIC_HANDSHAKE/appServer/appServerLifecycle.js");
    const life = new AppServerLifecycle(logger, () => false);
    const first = life.ensureClient();
    await settle();
    spawns[0].release();
    const oldClient = await first;
    await settle();
    oldClient.answerList(["old-model"]);
    await settle();
    check("fixture: the warm client's answer fills the catalog", slugs().join() === "old-model", slugs().join());
    const lateSync = syncCodexCatalog(oldClient, resolvedCli, logger);
    await settle();
    resolvedCli = { ...resolvedCli, version: "codex-cli 2" };
    const second = life.ensureClient();
    await settle();
    check("a binary change drops the old binary's catalog", catalog.getCodexCatalog() === null, slugs().join());
    oldClient.answerList(["old-model"]);
    await lateSync;
    check("and the retired client's late answer stays out", catalog.getCodexCatalog() === null, slugs().join());
    spawns[1].release();
    const newClient = await second;
    await settle();
    newClient.answerList(["new-model"]);
    await settle();
    check("the new client's answer fills it", slugs().join() === "new-model", slugs().join());
    await life.stop();
  }

  // ---- refused allowlist writes are reported
  {
    const allow = load("shared/providers/claude/mcpAllowlist.js");
    const settingsPath = path.join(home, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    const tool = "mcp__wat321__wat321_ask";
    const write = (obj) => fs.writeFileSync(settingsPath, JSON.stringify(obj));
    const origRename = fs.renameSync;
    const refuse = () => {
      fs.renameSync = (from, to) => {
        if (path.resolve(to) === path.resolve(settingsPath)) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        return origRename(from, to);
      };
    };
    try {
      write({ permissions: { allow: [tool, "Bash(ls)"] } });
      const before = fs.readFileSync(settingsPath, "utf8");
      refuse();
      logger.lines.length = 0;
      allow.unAllowMcpTools([tool], logger);
      fs.renameSync = origRename;
      check("a refused removal leaves the file as it was", fs.readFileSync(settingsPath, "utf8") === before);
      check("and is reported, not logged as removed", logger.lines.some((l) => l.startsWith("warn") && /could not be written/.test(l)) && !logger.lines.some((l) => /removed/.test(l)), logger.lines.join(" | "));

      write({ permissions: { allow: ["Bash(ls)"] } });
      refuse();
      logger.lines.length = 0;
      allow.preAllowMcpTools([tool], logger);
      fs.renameSync = origRename;
      check("a refused pre-allow is reported", logger.lines.some((l) => l.startsWith("warn") && /could not be written/.test(l)), logger.lines.join(" | "));

      fs.writeFileSync(settingsPath, "{ not json");
      logger.lines.length = 0;
      allow.unAllowMcpTools([tool], logger);
      check("an unreadable file at removal is reported and left alone", logger.lines.some((l) => l.startsWith("warn") && /parse skipped/.test(l)) && fs.readFileSync(settingsPath, "utf8") === "{ not json", logger.lines.join(" | "));
      logger.lines.length = 0;
      allow.healLegacyAllowlistEntries(logger);
      check("the heal stays quiet about it, since the pre-allow already said so", logger.lines.length === 0, logger.lines.join(" | "));

      write({ permissions: { allow: [tool, "Bash(ls)"] } });
      logger.lines.length = 0;
      allow.unAllowMcpTools([tool], logger);
      const after = JSON.parse(fs.readFileSync(settingsPath, "utf8")).permissions.allow;
      check("an accepted removal still removes and says so", after.join() === "Bash(ls)" && logger.lines.some((l) => /removed 1/.test(l)), logger.lines.join(" | "));
    } finally {
      fs.renameSync = origRename;
    }
  }

  Module._load = origLoad;
  console.log(`\n${pass} passed, ${fail} failed`);
  try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
  process.exit(fail === 0 ? 0 : 1);
})().catch((err) => {
  console.error("the test itself threw:", err);
  process.exit(2);
});
