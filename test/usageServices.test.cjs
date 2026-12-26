// The usage bars, with clock, network and timers faked: when they fetch and when
// they wait after a 429, what they take over from the shared cache and the saved
// copy, how they name a window, and that a provider's text can't draw icons or
// links in a tooltip.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const root = process.argv[2] ?? path.join(__dirname, "..");
const outDir = path.resolve(process.argv[3] ?? path.join(root, "out"));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "wat321-usvc-"));
process.env.USERPROFILE = home;
process.env.HOME = home;

const RealDate = Date;
let now = RealDate.UTC(2026, 5, 15, 16, 20, 0);
global.Date = class extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(now);
    else super(...args);
  }
  static now() {
    return now;
  }
};
global.Date.prototype.toLocaleTimeString = function () {
  return this.toISOString().slice(11, 19);
};
const iso = (ms) => new RealDate(ms).toISOString();
const clock = (ms) => new RealDate(ms).toISOString().slice(11, 19);

const settings = { displayMode: "Full", usageDisplay: "Auto", enableHeatmap: true };
const items = [];
class MarkdownString {
  constructor(value = "") {
    this.value = value;
    this.isTrusted = false;
    this.supportHtml = false;
    this.supportThemeIcons = false;
  }
  appendMarkdown(text) {
    this.value += text;
    return this;
  }
  appendText(text) {
    this.value += text;
    return this;
  }
}
const vscodeStub = {
  MarkdownString,
  StatusBarAlignment: { Left: 1, Right: 2 },
  workspace: {
    getConfiguration: () => ({ get: (key, fallback) => (key in settings ? settings[key] : fallback) }),
    workspaceFolders: [{ uri: { fsPath: path.join(home, "workspace") } }],
  },
  window: {
    createStatusBarItem: (id, alignment, priority) => {
      const item = { id, alignment, priority, visible: false, text: "", color: undefined, tooltip: undefined };
      item.show = () => (item.visible = true);
      item.hide = () => (item.visible = false);
      item.dispose = () => undefined;
      items.push(item);
      return item;
    },
  },
};
const origLoad = Module._load;
Module._load = function (request) {
  if (request === "vscode") return vscodeStub;
  return origLoad.apply(this, arguments);
};

const load = (...rels) => {
  for (const rel of rels) {
    const file = path.join(outDir, rel);
    if (fs.existsSync(file)) return require(file);
  }
  throw new Error(`none of ${rels.join(", ")} under ${outDir}`);
};
const only = (mod) => Object.values(mod).find((v) => typeof v === "function");

// Every HTTP read goes to a queue the checks answer by hand.
const http = { usage: [], status: [] };
const httpClient = load("shared/polling/httpClient.js");
httpClient.httpGetJson = (options) =>
  new Promise((resolve, reject) => {
    const kind = options.url.includes("status.") ? "status" : "usage";
    http[kind].push({ options, resolve, reject });
  });
const flush = () => new Promise((r) => setImmediate(r));
const settleStatusReads = () => {
  for (const c of http.status.splice(0)) c.reject(new Error("unreachable"));
};

let passed = 0;
let failed = 0;
const check = (name, ok, detail) => {
  if (ok) {
    passed++;
  } else {
    failed++;
    console.log(`FAIL ${name}${detail === undefined ? "" : `: ${detail}`}`);
  }
};
const section = async (name, body) => {
  try {
    await body();
  } catch (error) {
    failed++;
    console.log(`FAIL ${name} threw: ${error && error.stack ? error.stack.split("\n").slice(0, 3).join(" | ") : error}`);
  }
};

const { setProviderActive } = load("engine/displayMode.js");
const { clientStateDir } = load("engine/wat321Paths.js");
const { HttpError } = load("shared/polling/httpError.js");
const ClaudeService = only(load("shared/claudeUsage/claudeUsageService.js"));
const CodexService = only(load("shared/codexUsage/codexUsageService.js"));
const incident = load("shared/incidentStatus.js");
const { resolveCodexWindows } = load("shared/codexUsage/codexUsageWindows.js");
const widgets = {
  claude5h: () => new (only(load("WAT321_CLAUDE_USAGE_5H/claudeUsage5hWidget.js")))(),
  codex5h: () => new (only(load("WAT321_CODEX_USAGE_5H/codexUsage5hWidget.js")))(),
  claudeStatus: () =>
    new (only(load("WAT321_CLAUDE_USAGE_STATUS/claudeUsageStatusWidget.js", "WAT321_CLAUDE_USAGE_ERROR/claudeUsageErrorWidget.js")))(),
};
const make = (name) => {
  const widget = widgets[name]();
  return { widget, item: items[items.length - 1] };
};

const wat = path.join(home, ".wat321");
const claudeCache = path.join(wat, "claude-usage.cache.json");
const codexCache = path.join(wat, "codex-usage.cache.json");
const snapshotFile = (provider) => path.join(clientStateDir(), `usage-snapshot.${provider}.json`);
const combinedSnapshot = () => path.join(clientStateDir(), "usage-snapshot.json");
const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);
const reset = () => {
  fs.rmSync(wat, { recursive: true, force: true });
  fs.mkdirSync(clientStateDir(), { recursive: true });
  http.usage.length = 0;
};
fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
fs.writeFileSync(path.join(home, ".claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "example-token" } }));
fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
fs.writeFileSync(path.join(home, ".codex", "auth.json"), JSON.stringify({ tokens: { access_token: "example-token" } }));
setProviderActive("claude", true);
setProviderActive("codex", true);

const claudePayload = (u = 40) => ({
  five_hour: { utilization: u, resets_at: iso(now + 3_600_000) },
  seven_day: { utilization: 20, resets_at: iso(now + 3 * 86_400_000) },
});
const win = (used, seconds, resetInMs) => ({
  used_percent: used,
  limit_window_seconds: seconds,
  reset_after_seconds: Math.round(resetInMs / 1000),
  reset_at: Math.round((now + resetInMs) / 1000),
});
const codexPayload = (primary, secondary, extra = {}) => ({
  plan_type: "plus",
  rate_limit: { allowed: true, limit_reached: false, primary_window: primary, secondary_window: secondary },
  credits: null,
  ...extra,
});
/** A service whose timers are recorders, so no real timer starts. */
const tamed = (Service) => {
  const svc = new Service();
  const intervals = [];
  svc.schedule.setPollInterval = (ms) => {
    intervals.push(ms);
    svc.schedule.pollIntervalMs = ms;
  };
  svc.schedule.schedule = () => undefined;
  svc.countdown.start = () => undefined;
  return { svc, intervals };
};

// A check that awaits a request nobody answers drains the event loop.
let finished = false;
process.on("beforeExit", () => {
  if (finished) return;
  console.log(`INCOMPLETE: a step never settled (${passed} passed, ${failed} failed so far)`);
  process.exit(2);
});

(async () => {
  // Incident status first: the widgets below start status reads of their own.
  await section("incident status", async () => {
    incident.refreshIncidentStatus("claude");
    check("a first read starts", http.status.length === 1, http.status.length);
    settleStatusReads();
    await flush();
    incident.refreshIncidentStatus("claude");
    check("a failed read holds the next one for the TTL", http.status.length === 0, `${http.status.length} new read(s)`);
    settleStatusReads();
    await flush();
    now += 300_001;
    incident.refreshIncidentStatus("claude");
    check("a read starts once the TTL is out", http.status.length === 1, http.status.length);
    http.status.splice(0).forEach((c) => c.resolve({ status: { indicator: "major", description: "Major [outage](https://example.invalid)" } }));
    await flush();
    const shown = incident.getIncidentStatus("claude");
    check("a good read shows", shown?.indicator === "major", JSON.stringify(shown));
    now += 300_001;
    incident.refreshIncidentStatus("claude");
    settleStatusReads();
    await flush();
    check("a good read outlives one failed read", incident.getIncidentStatus("claude")?.indicator === "major");
    now += 700_000;
    check("a good read too old to describe the page is hidden", incident.getIncidentStatus("claude") === null, JSON.stringify(incident.getIncidentStatus("claude")));
    now += 300_001;
    incident.refreshIncidentStatus("claude");
    http.status.splice(0).forEach((c) => c.resolve({ status: { indicator: "major", description: "Major [outage](https://example.invalid)" } }));
    await flush();
    // The incident text goes into the throttled tooltip as text.
    const { widget, item } = make("claudeStatus");
    widget.update({ status: "rate-limited", retryAfterMs: 600_000, rateLimitedAt: now - 60_000, isColdStart: false });
    settleStatusReads();
    const tip = item.tooltip?.value ?? "";
    check("incident text is Markdown-escaped", tip.includes("Major \\[outage\\]\\(https://example\\.invalid\\)"), tip.slice(-160));
  });

  await section("escaping", async () => {
    reset();
    const { widget, item } = make("claudeStatus");
    widget.update({
      status: "rate-limited",
      retryAfterMs: 600_000,
      rateLimitedAt: now - 60_000,
      serverMessage: "[x](https://e.example) $(alert) *b*",
      isColdStart: false,
    });
    settleStatusReads();
    const tip = item.tooltip?.value ?? "";
    check("server message is Markdown-escaped", tip.includes("\\[x\\]\\(https://e\\.example\\) &#36;\\(alert\\) \\*b\\*"), tip.slice(-200));
    for (const mode of ["Full", "Minimal"]) {
      settings.displayMode = mode;
      const bar = make("codex5h");
      bar.widget.update({
        status: "ok",
        data: codexPayload(win(30, 18_000, 3_600_000), win(30, 604_800, 86_400_000), {
          credits: { has_credits: true, unlimited: false, balance: "$(alert) [l](https://e.example)" },
        }),
        fetchedAt: now - 1000,
      });
      const value = bar.item.tooltip?.value ?? "";
      check(`${mode}: provider text cannot draw an icon`, !value.includes("$(alert)"), value.slice(-260));
      if (mode === "Minimal") check("Minimal: provider text cannot draw a link", !value.includes("[l](https://"), value.slice(-260));
    }
    settings.displayMode = "Full";
  });

  await section("park gate", async () => {
    reset();
    const { svc } = tamed(ClaudeService);
    svc.state = { status: "rate-limited", retryAfterMs: 600_000, rateLimitedAt: now - 60_000, isColdStart: false };
    const forced = svc.refresh(true);
    check("the watchdog's forced refresh waits out a park", http.usage.length === 0, `${http.usage.length} request(s)`);
    http.usage.splice(0).forEach((c) => c.resolve(claudePayload()));
    await forced;
    fs.rmSync(claudeCache, { force: true });
    svc.state = { status: "rate-limited", retryAfterMs: 600_000, rateLimitedAt: now - 60_000, isColdStart: false };
    const polled = svc.refresh(false);
    check("a poll with no cache waits out a park", http.usage.length === 0, `${http.usage.length} request(s)`);
    http.usage.splice(0).forEach((c) => c.resolve(claudePayload()));
    await polled;
    fs.rmSync(claudeCache, { force: true });
    svc.state = { status: "rate-limited", retryAfterMs: 600_000, rateLimitedAt: now - 600_001, isColdStart: false };
    const run = svc.refresh(false);
    check("a park past its deadline fetches", http.usage.length === 1, `${http.usage.length} request(s)`);
    http.usage.splice(0).forEach((c) => c.resolve(claudePayload()));
    await run;
    check("the fetch after a park lands", svc.getState().status === "ok", svc.getState().status);
    fs.rmSync(claudeCache, { force: true });
    svc.state ={ status: "rate-limited", retryAfterMs: 600_000, rateLimitedAt: now - 5_000, isColdStart: true };
    const cold = svc.refresh(false);
    check("a cold-start park still fetches", http.usage.length === 1, `${http.usage.length} request(s)`);
    http.usage.splice(0).forEach((c) => c.resolve(claudePayload()));
    await cold;
    svc.dispose();
  });

  await section("cadence per 429", async () => {
    reset();
    const { svc, intervals } = tamed(ClaudeService);
    svc.setActivityProbe(() => now);
    let run = svc.fetchCycle.run(true);
    http.usage.splice(0).forEach((c) => c.reject(new HttpError(429, "", 120_000)));
    await run;
    check("the first 429 sets the cadence", intervals.includes(120_000), JSON.stringify(intervals));
    now += 121_000;
    run = svc.fetchCycle.run(true);
    http.usage.splice(0).forEach((c) => c.reject(new HttpError(429, "", 300_000)));
    await run;
    check("a later 429 resets the cadence to its own wait", intervals.includes(300_000), JSON.stringify(intervals));
    svc.dispose();
  });

  await section("abort", async () => {
    reset();
    let { svc } = tamed(ClaudeService);
    let run = svc.refresh(false);
    const pending = http.usage.splice(0);
    svc.dispose();
    pending.forEach((c) => c.resolve(claudePayload()));
    await run;
    check("an answer after dispose is not shared", !fs.existsSync(claudeCache), JSON.stringify(readJson(claudeCache)));
    check("an answer after dispose is not saved", !fs.existsSync(snapshotFile("claude")));
    reset();
    ({ svc } = tamed(ClaudeService));
    svc.state = { status: "error", message: "HTTP 500" };
    run = svc.refresh(false);
    const second = http.usage.splice(0);
    svc.dispose();
    second.forEach((c) => c.reject(new Error("Aborted")));
    await run;
    check("an abort is not shared as an error", !fs.existsSync(claudeCache), JSON.stringify(readJson(claudeCache)));
  });

  await section("cache validation", async () => {
    const write = (body) => {
      reset();
      fs.writeFileSync(claudeCache, JSON.stringify(body));
    };
    const okState = { status: "ok", data: claudePayload(), fetchedAt: now - 1000 };
    const cases = [
      ["no timestamp", { state: okState }],
      ["NaN timestamp", { timestamp: null, state: okState }],
      ["text timestamp", { timestamp: String(now - 1000), state: okState }],
      ["future timestamp", { timestamp: now + 60_000, state: okState }],
      ["unknown status", { timestamp: now - 1000, state: { status: "bogus" } }],
      ["park with NaN numbers", { timestamp: now - 1000, state: { status: "rate-limited", retryAfterMs: null, rateLimitedAt: null } }],
      ["error with no message", { timestamp: now - 1000, state: { status: "error" } }],
      ["ok with NaN fetch time", { timestamp: now - 1000, state: { ...okState, fetchedAt: null } }],
      ["ok the payload rule refuses", { timestamp: now - 1000, state: { status: "ok", data: { five_hour: { utilization: "12", resets_at: "x" } }, fetchedAt: now - 1000 } }],
    ];
    for (const [name, body] of cases) {
      write(body);
      const { svc } = tamed(ClaudeService);
      check(`refused: ${name}`, svc.coordinator.readCacheFresh() === null, JSON.stringify(svc.coordinator.readCacheFresh()));
      const run = svc.refresh(false);
      check(`${name}: the window fetches instead of adopting`, http.usage.length === 1, `${http.usage.length} request(s), state ${svc.getState().status}`);
      http.usage.splice(0).forEach((c) => c.resolve(claudePayload()));
      await run;
      svc.dispose();
    }
    write({ timestamp: now - 1000, state: okState });
    const { svc } = tamed(ClaudeService);
    check("a good cache is read", svc.coordinator.readCacheFresh()?.state?.status === "ok");
    const run = svc.refresh(false);
    check("a good fresh cache is adopted", http.usage.length === 0 && svc.getState().status === "ok", `${http.usage.length} request(s)`);
    http.usage.splice(0).forEach((c) => c.resolve(claudePayload()));
    await run;
    svc.dispose();
  });

  await section("payload rule", async () => {
    reset();
    const { svc } = tamed(CodexService);
    const run = svc.refresh(false);
    http.usage.splice(0).forEach((c) =>
      c.resolve(codexPayload({ used_percent: null, limit_window_seconds: 18_000, reset_at: 1 }, win(20, 604_800, 86_400_000)))
    );
    await run;
    const state = svc.getState();
    check("an answer with a bad window is accepted", state.status === "ok", state.status);
    check("the bad window reads as none", state.data?.rate_limit?.primary_window === null, JSON.stringify(state.data?.rate_limit?.primary_window));
    check("the good window is kept", state.data?.rate_limit?.secondary_window?.used_percent === 20);
    const shared = readJson(codexCache);
    check("the shared cache holds the normalized payload", shared?.state?.data?.rate_limit?.primary_window === null, JSON.stringify(shared?.state?.data?.rate_limit));
    svc.dispose();
    reset();
    const coldText = make("codex5h").item.text;
    for (const [name, body] of [
      ["a payload the rule refuses", { version: 1, payload: { plan_type: 5 }, fetchedAt: now - 1000 }],
      ["a future fetch time", { version: 1, payload: codexPayload(win(30, 18_000, 3_600_000), null), fetchedAt: now + 60_000 }],
      ["no fetch time", { version: 1, payload: codexPayload(win(30, 18_000, 3_600_000), null) }],
    ]) {
      reset();
      fs.writeFileSync(snapshotFile("codex"), JSON.stringify(body));
      check(`snapshot refused: ${name}`, make("codex5h").item.text === coldText, make("codex5h").item.text);
    }
  });

  await section("no usable window", async () => {
    reset();
    for (const data of [codexPayload(null, null), { plan_type: "enterprise", rate_limit: null, credits: null }]) {
      const { widget, item } = make("codex5h");
      widget.update({ status: "ok", data, fetchedAt: now - 1000 });
      check("a payload with no window shows --", /--\]?$/.test(item.text), item.text);
    }
  });

  await section("snapshots", async () => {
    reset();
    const claude = tamed(ClaudeService).svc;
    const codex = tamed(CodexService).svc;
    claude.setState({ status: "ok", data: claudePayload(40), fetchedAt: now - 5000 });
    codex.setState({ status: "ok", data: codexPayload(win(30, 18_000, 3_600_000), null), fetchedAt: now - 4000 });
    check("the Claude service saves its own file", readJson(snapshotFile("claude"))?.fetchedAt === now - 5000, JSON.stringify(readJson(snapshotFile("claude"))));
    check("the Codex service saves its own file", readJson(snapshotFile("codex"))?.fetchedAt === now - 4000);
    claude.setState({ status: "ok", data: claudePayload(10), fetchedAt: now - 9000 });
    check("an older payload does not replace a newer one", readJson(snapshotFile("claude"))?.fetchedAt === now - 5000, JSON.stringify(readJson(snapshotFile("claude"))?.fetchedAt));
    const restarted = make("claude5h");
    check("a new bar starts from its provider's file", restarted.item.text.includes("40%"), restarted.item.text);
    claude.setState({ status: "not-connected" });
    check("a sign-out clears that provider's file", !fs.existsSync(snapshotFile("claude")));
    check("a sign-out leaves the other provider's file", fs.existsSync(snapshotFile("codex")));
    fs.writeFileSync(snapshotFile("claude"), JSON.stringify({ version: 1, payload: claudePayload(70), fetchedAt: now + 3_600_000 }));
    claude.setState({ status: "ok", data: claudePayload(41), fetchedAt: now - 1000 });
    check("a file dated past now is replaced", readJson(snapshotFile("claude"))?.fetchedAt === now - 1000, JSON.stringify(readJson(snapshotFile("claude"))?.fetchedAt));
    claude.dispose();
    codex.dispose();
    reset();
    fs.writeFileSync(combinedSnapshot(), JSON.stringify({ version: 1, claude: { payload: claudePayload(55), fetchedAt: now - 1000 } }));
    const cold = make("claude5h");
    check("the combined file of an older build is not read", !cold.item.text.includes("55%"), cold.item.text);
    const fresh = tamed(ClaudeService).svc;
    fresh.setState({ status: "ok", data: claudePayload(42), fetchedAt: now - 500 });
    check("the combined file goes on the next save", !fs.existsSync(combinedSnapshot()));
    fresh.dispose();
    reset();
    fs.rmSync(path.join(home, ".claude"), { recursive: true, force: true });
    fs.writeFileSync(snapshotFile("claude"), JSON.stringify({ version: 1, payload: claudePayload(60), fetchedAt: now - 1000 }));
    const gone = new ClaudeService();
    gone.start();
    check("a provider that starts disconnected leaves no payload", !fs.existsSync(snapshotFile("claude")));
    gone.dispose();
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "example-token" } }));
  });

  await section("fetch time", async () => {
    reset();
    const { svc } = tamed(ClaudeService);
    const seen = [];
    svc.subscribe((s) => seen.push(s));
    const data = claudePayload(40);
    svc.setState({ status: "ok", data, fetchedAt: now - 60_000 });
    svc.setState({ status: "ok", data: JSON.parse(JSON.stringify(data)), fetchedAt: now - 1000 });
    check("a refetch of the same payload reaches the bars", seen.filter((s) => s.status === "ok").length === 2, `${seen.length} state(s)`);
    svc.dispose();
    const { widget, item } = make("claude5h");
    widget.update({ status: "ok", data, fetchedAt: now - 300_000 });
    const tip = item.tooltip?.value ?? "";
    check("the tooltip dates the payload by its fetch", tip.includes(`Updated ${clock(now - 300_000)}`), (tip.match(/Updated [0-9:]+/) ?? ["none"])[0]);
  });

  await section("Codex windows", async () => {
    const label = (p, s) => {
      const r = resolveCodexWindows(codexPayload(p, s));
      return [r.primary?.label ?? null, r.secondary?.label ?? null, r.hideWeekly];
    };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    let got = label(win(10, 2_592_000, 9 * 86_400_000), null);
    check("a lone 30-day window is captioned 30d", same(got, ["30d", null, true]), JSON.stringify(got));
    got = label(null, win(10, 2_592_000, 9 * 86_400_000));
    check("a lone 30-day window in the trailing slot is captioned 30d", same(got, ["30d", null, true]), JSON.stringify(got));
    got = label(win(10, 604_800, 86_400_000), null);
    check("a lone 7-day window keeps 5h/Weekly", same(got, ["5h/Weekly", null, true]), JSON.stringify(got));
    got = label(win(10, 18_000, 3_600_000), null);
    check("a lone 5-hour window is 5h", same(got, ["5h", null, true]), JSON.stringify(got));
    got = label(win(10, 18_000, 3_600_000), win(10, 28_800, 3_600_000));
    check("two short windows both show", same(got, ["5h", "8h", false]), JSON.stringify(got));
    got = label(win(10, 604_800, 86_400_000), win(10, 2_592_000, 86_400_000));
    check("two long windows both show", same(got, ["Weekly", "30d", false]), JSON.stringify(got));
  });

  await section("heatmap off", async () => {
    reset();
    settings.enableHeatmap = false;
    for (const mode of ["Full", "Compact", "Minimal", "Full + Compact"]) {
      settings.displayMode = mode;
      const c = make("claude5h");
      c.widget.update({ status: "ok", data: claudePayload(92), fetchedAt: now - 1000 });
      const cColors = new Set((c.item.tooltip?.value ?? "").match(/background:#[0-9a-fA-F]{6}/g) ?? []);
      check(`${mode}: a Claude tooltip bar keeps the plain fill`, [...cColors].every((x) => x === "background:#3b82f6"), JSON.stringify([...cColors]));
      const x = make("codex5h");
      x.widget.update({ status: "ok", data: codexPayload(win(92, 18_000, 3_600_000), win(92, 604_800, 86_400_000)), fetchedAt: now - 1000 });
      const xColors = new Set((x.item.tooltip?.value ?? "").match(/background:#[0-9a-fA-F]{6}/g) ?? []);
      check(`${mode}: a Codex tooltip bar keeps the plain fill`, [...xColors].every((v) => v === "background:#22c55e"), JSON.stringify([...xColors]));
    }
    settings.enableHeatmap = true;
    settings.displayMode = "Full";
    const hot = make("claude5h");
    hot.widget.update({ status: "ok", data: claudePayload(92), fetchedAt: now - 1000 });
    const hotColors = (hot.item.tooltip?.value ?? "").match(/background:#[0-9a-fA-F]{6}/g) ?? [];
    check("with the heatmap on a hot bar is not the plain fill", hotColors.some((x) => x !== "background:#3b82f6"), JSON.stringify(hotColors));
  });

  settleStatusReads();
  finished = true;
  fs.rmSync(home, { recursive: true, force: true });
  console.log(`${passed} passed, ${failed} failed`);
  console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
  process.exit(failed === 0 ? 0 : 1);
})();
