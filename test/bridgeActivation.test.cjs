// What the extension does at activation, with VS Code and the CLIs stubbed: the
// bridge installs only once a provider is there, the health report shows this
// boot, turning the bridge on needs a backend that's on and new enough, and the
// bridge's icon follows each call's own way of waiting. Every scenario runs in a
// process of its own with a throwaway home.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const root = path.resolve(process.argv[2] ?? path.join(__dirname, ".."));
const outDir = process.argv[3] ? path.resolve(process.argv[3]) : path.join(root, "out");
const SCENARIOS = ["install-without-provider", "install-with-provider", "enable-gate", "opencode-version", "bridge-icon", "runtime-heartbeat"];

const scenario = process.env.TEST_SCENARIO;
if (!scenario) {
  console.log(`build under test: ${outDir}`);
  let pass = 0;
  let fail = 0;
  for (const s of SCENARIOS) {
    let text;
    try {
      text = execFileSync(process.execPath, [__filename, root, outDir], {
        env: { ...process.env, TEST_SCENARIO: s },
        encoding: "utf8",
        timeout: 120_000,
      });
    } catch (err) {
      text = `${err.stdout ?? ""}FAIL  scenario ${s} exited ${err.status}: ${String(err.stderr ?? "").split("\n").slice(0, 4).join(" | ")}\n`;
    }
    process.stdout.write(`-- ${s}\n${text}`);
    pass += (text.match(/^PASS/gm) ?? []).length;
    fail += (text.match(/^FAIL/gm) ?? []).length;
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

// ---- one scenario --------------------------------------------------
const home = fs.mkdtempSync(path.join(os.tmpdir(), `wat321-activation-${scenario}-`));
process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.PATH = [path.dirname(process.execPath), path.join(process.env.SystemRoot ?? "C:\\Windows", "System32")].join(path.delimiter);
const workspace = path.join(home, "workspace");
fs.mkdirSync(workspace, { recursive: true });
function check(label, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
}
async function settle(rounds = 12) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}
const abs = (rel) => path.join(outDir, ...rel.split("/"));
const load = (rel) => require(abs(rel));

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const declared = Object.assign({}, ...[].concat(pkg.contributes.configuration).map((s) => s.properties ?? {}));
const Target = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };
const disposable = () => ({ dispose() {} });
const stub = { values: {}, listeners: new Set(), commands: new Map(), executed: [], channels: [], info: [], warnings: [] };
const runCommands = new Set();
function fireConfig(fullKey) {
  const event = { affectsConfiguration: (q) => fullKey === q || fullKey.startsWith(`${q}.`) };
  for (const listener of [...stub.listeners]) listener(event);
}
async function userSets(fullKey, value) {
  stub.values[fullKey] = value;
  fireConfig(fullKey);
  await settle(30);
}
const vscodeStub = {
  ConfigurationTarget: Target,
  StatusBarAlignment: { Left: 1, Right: 2 },
  ProgressLocation: { Notification: 15, Window: 10 },
  QuickPickItemKind: { Separator: -1, Default: 0 },
  ThemeIcon: class { constructor(id) { this.id = id; } },
  MarkdownString: class {
    constructor(v = "") { this.value = v; }
    appendMarkdown(v) { this.value += v; return this; }
    appendText(v) { this.value += v; return this; }
  },
  RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } },
  Disposable: class { constructor(fn) { this.dispose = fn; } },
  Uri: { file: (p) => ({ fsPath: p, scheme: "file" }) },
  env: { appName: "Visual Studio Code", uriScheme: "vscode", clipboard: { writeText: async () => {} } },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: workspace, scheme: "file" }, name: "workspace", index: 0 }],
    getConfiguration: (section) => ({
      get: (key, fallback) => {
        const full = section ? `${section}.${key}` : key;
        if (full in stub.values) return stub.values[full];
        if (full in declared && "default" in declared[full]) return declared[full].default;
        return fallback;
      },
      has: (key) => `${section}.${key}` in declared,
      inspect: (key) => ({ globalValue: stub.values[`${section}.${key}`] }),
      update: async (key, value) => {
        const full = section ? `${section}.${key}` : key;
        const before = stub.values[full];
        stub.values[full] = value;
        if (before !== value) setImmediate(() => fireConfig(full));
      },
    }),
    onDidChangeConfiguration: (listener) => {
      stub.listeners.add(listener);
      return { dispose: () => stub.listeners.delete(listener) };
    },
    onDidChangeWorkspaceFolders: disposable,
    createFileSystemWatcher: () => ({ onDidChange: disposable, onDidCreate: disposable, onDidDelete: disposable, dispose() {} }),
  },
  window: {
    state: { focused: true },
    onDidChangeWindowState: disposable,
    createStatusBarItem: (id) => ({ id, text: "", show() {}, hide() {}, dispose() {} }),
    createOutputChannel: (name) => {
      const channel = { name, text: "" };
      for (const m of ["appendLine", "append", "info", "warn", "error", "debug", "trace", "show", "hide", "clear", "dispose"]) channel[m] = () => {};
      channel.replace = (t) => { channel.text = t; };
      stub.channels.push(channel);
      return channel;
    },
    showInformationMessage: async (t) => void stub.info.push(t),
    showWarningMessage: async (t) => void stub.warnings.push(t),
    showErrorMessage: async () => undefined,
    showQuickPick: async () => undefined,
    showInputBox: async () => undefined,
    withProgress: async (_o, task) => task({ report() {} }, { isCancellationRequested: false, onCancellationRequested: disposable }),
  },
  commands: {
    registerCommand: (id, fn) => {
      stub.commands.set(id, fn);
      return { dispose: () => stub.commands.delete(id) };
    },
    executeCommand: async (id, ...args) => {
      stub.executed.push(id);
      // The install and uninstall are recorded, never run: they would
      // copy the runtime and call the claude CLI.
      if (!runCommands.has(id)) return undefined;
      const fn = stub.commands.get(id);
      return fn ? fn(...args) : undefined;
    },
  },
  extensions: { getExtension: () => undefined },
};
const stubs = new Map();
const origLoad = Module._load;
Module._load = function (request, parent) {
  if (request === "vscode") return vscodeStub;
  if (request.startsWith(".") && parent?.filename) {
    const hit = stubs.get(`${path.resolve(path.dirname(parent.filename), request)}.js`);
    if (hit) return hit;
  }
  return origLoad.apply(this, arguments);
};
const context = {
  subscriptions: [],
  extensionPath: root,
  extensionUri: { fsPath: root },
  secrets: { get: async () => undefined, store: async () => {}, delete: async () => {}, onDidChange: disposable },
  globalState: { get: () => undefined, update: async () => {}, keys: () => [] },
  workspaceState: { get: () => undefined, update: async () => {}, keys: () => [] },
};
/** Waits until the clock is early in an even second, so one call that
 * reads the time sees the first frame of a blinking pair. */
async function evenSecond() {
  while (!(Math.floor(Date.now() / 1000) % 2 === 0 && Date.now() % 1000 < 600)) {
    await new Promise((r) => setTimeout(r, 20));
  }
}

(async () => {
  if (scenario === "install-without-provider" || scenario === "install-with-provider") {
    stub.values["wat321.epicHandshake.enabled"] = true;
    if (scenario === "install-without-provider") {
      stub.values["wat321.enableCodex"] = false;
      stub.values["wat321.enableOpenCode"] = false;
    }
    runCommands.add("wat321.showProviderHealth");
    const extension = require(path.join(outDir, "extension.js"));
    extension.activate(context);
    await settle(40);
    const installs = stub.executed.filter((id) => id === "wat321.bridge.installUnified").length;
    if (scenario === "install-without-provider") {
      check("bridge on with no backend turned on: the install is never asked for", installs === 0, `${installs} installs`);
      check("the setting is turned off with the reason", stub.values["wat321.epicHandshake.enabled"] === false && stub.warnings.some((w) => /needs Claude plus Codex/.test(w)), stub.warnings.join(" | "));
    } else {
      check("bridge on with its providers: the install refreshes once at activation", installs === 1, `${installs} installs`);
      await vscodeStub.commands.executeCommand("wat321.showProviderHealth");
      const report = stub.channels.find((c) => c.name === "WAT321 Health")?.text ?? "";
      check("the health report holds this boot's provider activations", /activated claude/.test(report) && /activated codex/.test(report), (report.split("Recent lifecycle transitions")[1] ?? "").split("\n").slice(1, 5).join(" / ").trim());
    }
    extension.deactivate();
  }

  if (scenario === "enable-gate") {
    const calls = { claude: 0, codex: 0, opencode: 0 };
    const avail = { claude: true, codex: false, opencode: true };
    stubs.set(abs("WAT321_EPIC_HANDSHAKE/cliAvailability.js"), {
      isClaudeAvailable: async () => (calls.claude++, avail.claude),
      isCodexAvailable: async () => (calls.codex++, avail.codex),
      isOpenCodeAvailable: async () => (calls.opencode++, avail.opencode),
    });
    const flow = load("WAT321_EPIC_HANDSHAKE/epicHandshakeEnableFlow.js");
    const seen = { start: 0, stop: 0 };
    const watch = flow.watchEnableSetting({
      logger: { info() {}, warn() {} },
      startBridge: async () => void seen.start++,
      stopBridge: async () => void seen.stop++,
    });
    stub.values["wat321.enableCodex"] = true;
    stub.values["wat321.enableOpenCode"] = false;
    await userSets("wat321.epicHandshake.enabled", true);
    check("OpenCode installed but turned off does not count as the backend", seen.start === 0 && stub.values["wat321.epicHandshake.enabled"] === false, `start=${seen.start} enabled=${stub.values["wat321.epicHandshake.enabled"]}`);
    check("and a backend that is turned off is not probed", calls.opencode === 0, `${calls.opencode} OpenCode probes`);
    check("the warning says a backend must be turned on and installed", stub.warnings.some((w) => /turned on in WAT321 settings and installed/.test(w)), stub.warnings.join(" | "));
    stub.values["wat321.enableOpenCode"] = true;
    await userSets("wat321.epicHandshake.enabled", true);
    check("turned on and installed, OpenCode is enough", seen.start === 1 && stub.executed.includes("wat321.bridge.installUnified"), `start=${seen.start}`);
    watch.dispose();
  }

  if (scenario === "opencode-version") {
    let version = "opencode 1.9.0";
    stubs.set(abs("shared/providers/cliResolver.js"), {
      createCliResolver: () => ({
        resolve: async () => ({ command: "opencode", needsShell: false, source: "path", version }),
        peek: () => undefined,
        forget: () => {},
      }),
      resetCliResolverCache: () => {},
    });
    const resolver = load("shared/providers/opencode/cliResolver.js");
    const supported = resolver.isSupportedOpenCodeVersion;
    check(
      "the shared resolver holds the floor: 1.x refused, 2.x and an unparseable line pass",
      typeof supported === "function" && !supported("opencode 1.9.0") && supported("2.6.4") && supported("opencode dev build"),
      typeof supported
    );
    const { isOpenCodeAvailable } = load("WAT321_EPIC_HANDSHAKE/cliAvailability.js");
    check("an OpenCode below 2 is not available to the enable gate", (await isOpenCodeAvailable()) === false);
    version = "2.6.4";
    check("OpenCode 2.6.4 is", (await isOpenCodeAvailable()) === true);
    version = "opencode 1.9.0";
    const { launchOpenCodeServe } = load("WAT321_OPENCODE_ROUTES/serve/openCodeServeLaunch.js");
    const launch = await launchOpenCodeServe({ localEndpoint: "", localContextWindow: null }, { apiKey: "", refreshCli: false, onSpawned() {}, alive: () => true });
    check("Routes still refuses it with the same reason", launch.state === "failed" && /OpenCode 2 or newer is needed and opencode 1\.9\.0 is installed/.test(launch.reason), launch.reason);
  }

  if (scenario === "bridge-icon") {
    const { refreshEpicHandshakeItem, createInitialRefreshState } = load("WAT321_EPIC_HANDSHAKE/statusBar/epicHandshakeStatusBarRefresh.js");
    const { applyWaitMode } = load("WAT321_EPIC_HANDSHAKE/codexTurn/waitMode.js");
    const { writeInFlightFlag, clearInFlightFlag } = load("WAT321_EPIC_HANDSHAKE/codexTurn/turnFlags.js");
    const beat = load("shared/bridge/openCodeDispatchHeartbeat.js");
    const item = { text: "", show() {}, hide() {} };
    const inbox = { snapshot: () => ({ pendingCount: 0, newestAgeMs: null }) };
    const latched = (waitMode) => ({
      workspacePath: workspace, phase: "stage", latchedStage: "working", msInStage: 0, ceremonyActive: false,
      returning: false, paused: false, waitMode, codexEffort: null, waitInfo: null,
      heartbeat: { dispatchId: "d1", target: "codex", workspaceHash: "x", stage: "working", activeTool: null, lastProgressAt: Date.now(), turnStartedAt: Date.now() - 60_000, waitMode },
    });
    const idle = (waitMode) => ({ workspacePath: workspace, phase: "idle", latchedStage: null, msInStage: 0, ceremonyActive: false, returning: false, paused: false, waitMode, codexEffort: null, waitInfo: null, heartbeat: null });
    const glyph = async (snap) => {
      await evenSecond();
      item.text = "";
      refreshEpicHandshakeItem(
        { item, bridgeStage: { snapshot: () => snap }, lateReplyInbox: inbox, state: createInitialRefreshState() },
        { enabled: true, workspacePath: workspace }
      );
      return item.text;
    };
    const writeOpenCodeBeat = (fields) => {
      fs.mkdirSync(path.dirname(beat.OPENCODE_HEARTBEAT_PATH), { recursive: true });
      fs.writeFileSync(beat.OPENCODE_HEARTBEAT_PATH, JSON.stringify({ phase: "calling", requestId: "r1", startedAt: new Date().toISOString(), alias: "Local LLM", model: "m", timeoutMs: 60_000, ...fields }));
    };

    applyWaitMode("adaptive", workspace);
    writeInFlightFlag(workspace);
    const standardUnderAdaptive = await glyph(latched("standard"));
    check("a standard Codex call shows the standard animation under an adaptive default", standardUnderAdaptive === "$(wat321-square-arrow-right)", standardUnderAdaptive);
    applyWaitMode("standard", workspace);
    const adaptiveUnderStandard = await glyph(latched("adaptive"));
    check("an adaptive Codex call walks its stages under a standard default", adaptiveUnderStandard === "$(wat321-square-three)", adaptiveUnderStandard);
    clearInFlightFlag(workspace);

    applyWaitMode("adaptive", workspace);
    writeOpenCodeBeat({ waitMode: "fire-and-forget" });
    const detached = await glyph(idle("adaptive"));
    check("a detached OpenCode call shows the standard animation, not the walk", detached === "$(wat321-square-arrow-right)", detached);
    writeOpenCodeBeat({ waitMode: "standard" });
    const waited = await glyph(idle("adaptive"));
    check("an OpenCode call its caller waits for still walks under the adaptive default", waited === "$(wat321-square-one)", waited);
    writeOpenCodeBeat({});
    const older = await glyph(idle("adaptive"));
    check("a heartbeat from an older runtime, with no mode, reads as a waited call", older === "$(wat321-square-one)", older);

    const waiting = beat.isOpenCodeCallerWaiting;
    let readings = "missing";
    if (typeof waiting === "function") {
      writeOpenCodeBeat({ waitMode: "fire-and-forget" });
      const f = waiting();
      writeOpenCodeBeat({ waitMode: "standard" });
      const s = waiting();
      writeOpenCodeBeat({});
      const o = waiting();
      fs.rmSync(beat.OPENCODE_HEARTBEAT_PATH);
      readings = `${f}/${s}/${o}/${waiting()}`;
    }
    check("Claude counts as waiting for a waited call or an older runtime's, not a detached one or none", readings === "false/true/true/false", readings);
  }

  if (scenario === "runtime-heartbeat") {
    process.env.WAT321_WORKSPACE_ID = "p6check";
    const { withOpenCodeHeartbeat } = await import(pathToFileURL(abs("WAT321_MCP_SERVER/bin/opencode/heartbeat.mjs")).href);
    const beatPath = path.join(home, ".wat321", "clients", "p6check", "model-bridge", "heartbeat.json");
    let seen = null;
    await withOpenCodeHeartbeat(
      { alias: "Local LLM", instanceId: null, sessionId: null, dataRetention: "local", model: "", timeoutMs: 1000, target: "local", waitMode: "standard" },
      async () => {
        try { seen = JSON.parse(fs.readFileSync(beatPath, "utf8")); } catch {}
        return { ok: false };
      }
    );
    check("the runtime's inline call writes its wait mode into the Routes heartbeat", seen?.waitMode === "standard", JSON.stringify(seen?.waitMode));
  }

  Module._load = origLoad;
  try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
  process.exit(0);
})().catch((err) => {
  console.log(`FAIL  scenario threw: ${String(err?.stack ?? err).split("\n").slice(0, 3).join(" | ")}`);
  process.exit(0);
});
