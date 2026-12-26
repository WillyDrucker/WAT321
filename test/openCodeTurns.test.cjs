// Turns on OpenCode, for the extension and for the bridge's server, against a
// stand-in for `opencode serve` that pages its messages the way OpenCode 2 does:
// each prompt gets its own answer however far back it is, a prompt waits for a
// running turn, a wait ends at its own deadline, and a cancelled call sends
// nothing. Takes about 35 seconds.
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { pathToFileURL } = require("node:url");

const repo = process.argv[2] ?? path.join(__dirname, "..");
const out = process.argv[3] ?? path.join(repo, "out");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "wat321-oc-turn-"));
process.env.USERPROFILE = home;
process.env.HOME = home;
const ws = path.join(home, "workspace");
fs.mkdirSync(ws, { recursive: true });

let failed = 0;
let passed = 0;
function check(name, ok, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n      ${detail}`}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (v, n = 140) => String(typeof v === "string" ? v : JSON.stringify(v)).replace(/\s+/g, " ").slice(0, n);

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "vscode") {
    return {
      workspace: {
        getConfiguration: () => ({ get: (_k, d) => d, has: () => false }),
        workspaceFolders: [{ uri: { fsPath: ws } }],
        onDidChangeConfiguration: () => ({ dispose() {} }),
      },
      window: { createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }) },
    };
  }
  return origLoad.call(this, request, ...rest);
};
const abs = (rel) => path.join(out, ...rel.split("/"));
const mjs = (rel) => import(pathToFileURL(abs(`WAT321_MCP_SERVER/bin/${rel}`)).href);
const requireFirst = (...rels) => {
  for (const rel of rels) if (fs.existsSync(abs(rel))) return require(abs(rel));
  throw new Error(`none of ${rels.join(", ")}`);
};

/** One page of a newest-first list the way OpenCode 2.6.4 serves it:
 * a first page by `order` and `limit`, and older pages by a cursor that
 * may not travel with `order`. */
function pageOf(list, url, noCursor) {
  const cursor = url.searchParams.get("cursor");
  const limit = Number(url.searchParams.get("limit") ?? 50);
  if (cursor !== null && url.searchParams.has("order")) return { status: 400, body: { message: "Cursor cannot be combined with order" } };
  let newestFirst = [...list];
  if (cursor === null && url.searchParams.get("order") !== "desc") newestFirst = [...list];
  else if (cursor === null) newestFirst = [...list].reverse();
  let start = 0;
  if (cursor !== null) {
    newestFirst = [...list].reverse();
    const after = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")).id;
    start = newestFirst.findIndex((m) => m.id === after) + 1;
  }
  const data = newestFirst.slice(start, start + limit);
  const token = (id) => Buffer.from(JSON.stringify({ id, order: "desc", direction: "next" })).toString("base64url");
  const body = { data };
  if (!noCursor && data.length > 0) body.cursor = { next: token(data.at(-1).id), previous: token(data[0].id) };
  return { status: 200, body };
}

// ---- a stand-in for `opencode serve`, with OpenCode's own turn shape:
// a prompt sent while the agent runs waits in the inbox and joins that
// turn, with one idle marker after the last of them.
function startFakeServe(options = {}) {
  let seq = 0;
  let clock = 0;
  const now = () => (clock = Math.max(clock + 1, Date.now()));
  const sessions = new Map();
  const stats = { requests: [], prompts: [], overlaps: [], creates: [], binds: [] };
  function deliver(s) {
    const item = s.inbox.shift();
    s.messages.push({ id: item.id, type: "user", time: { created: now() }, text: item.text });
    s.active = true;
    setTimeout(() => {
      const failedTurn = item.text.startsWith("FAIL");
      s.messages.push({
        id: `msg_${++seq}`,
        type: "assistant",
        time: { created: now(), completed: now() },
        finish: failedTurn ? "error" : "stop",
        content: failedTurn ? [] : [{ type: "text", text: `reply to: ${item.text}` }],
        ...(failedTurn ? { error: { message: "the model refused" } } : {}),
      });
      if (s.inbox.length > 0) return deliver(s);
      s.messages.push({ id: `msg_${++seq}`, type: "idle", time: { created: now() }, outcome: failedTurn ? "failed" : "succeeded" });
      s.active = false;
    }, s.turnMs);
  }
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      stats.requests.push(`${req.method} ${url.pathname}`);
      const body = raw.length > 0 ? JSON.parse(raw) : {};
      const send = (status, json) => {
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(json === undefined ? "" : JSON.stringify(json));
      };
      const m = /^\/api\/session\/([^/]+)(?:\/(\w+))?$/.exec(url.pathname);
      if (req.method === "POST" && url.pathname === "/api/session") {
        const id = `ses_${++seq}`;
        sessions.set(id, { messages: [], inbox: [], active: false, turnMs: options.turnMs ?? 300, promptDelayMs: 0 });
        stats.creates.push(body);
        return send(200, { data: { id } });
      }
      if (req.method === "GET" && url.pathname === "/api/session/active") {
        if (options.noActiveRoute) return send(404, { message: "no such route" });
        return send(200, { data: Object.fromEntries([...sessions].filter(([, s]) => s.active).map(([id]) => [id, {}])) });
      }
      const s = m ? sessions.get(m[1]) : null;
      if (!s) return send(404, { message: "not found" });
      if (req.method === "POST" && (m[2] === "model" || m[2] === "agent")) {
        if (m[2] === "model") stats.binds.push({ sessionId: m[1], ...body });
        return send(200, {});
      }
      if (req.method === "POST" && m[2] === "prompt") {
        const accept = () => {
          const item = { id: `msg_${++seq}`, sessionID: m[1], time: { created: now() }, type: "user", delivery: "steer", text: body.text };
          if (s.active) stats.overlaps.push(m[1]);
          stats.prompts.push({ sessionId: m[1], text: body.text });
          s.inbox.push(item);
          if (!s.active) deliver(s);
          const { text, id, ...rest } = item;
          send(200, { data: options.idless ? rest : { id, ...rest } });
        };
        if (s.promptDelayMs > 0) setTimeout(accept, s.promptDelayMs);
        else accept();
        return;
      }
      if (req.method === "GET" && m[2] === "message") {
        const type = url.searchParams.get("type");
        const list = type ? s.messages.filter((x) => x.type === type) : s.messages;
        const page = pageOf(list, url, options.noCursor);
        return send(page.status, page.body);
      }
      return send(404, { message: "not found" });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const serve = { url: `http://127.0.0.1:${server.address().port}`, password: "fake" };
      const rawCall = async (method, apiPath, body) => {
        const res = await fetch(`${serve.url}${apiPath}`, {
          method,
          headers: body ? { "Content-Type": "application/json" } : {},
          body: body ? JSON.stringify(body) : undefined,
        });
        return res.json();
      };
      resolve({
        serve,
        stats,
        sessions,
        newSession: async (turnMs) => {
          const id = (await rawCall("POST", "/api/session", {})).data.id;
          if (turnMs !== undefined) sessions.get(id).turnMs = turnMs;
          return id;
        },
        /** A session holding `messages` as its history, oldest first. */
        presetSession: async (messages) => {
          const id = (await rawCall("POST", "/api/session", {})).data.id;
          sessions.get(id).messages = messages;
          return id;
        },
        externalPrompt: (id, text) => rawCall("POST", `/api/session/${id}/prompt`, { text }),
        close: () => new Promise((r) => server.close(r)),
      });
      server.unref();
    });
  });
}

// ---- fixtures for the reader
let fx = 0;
const U = (id, at, text = "q") => ({ id, type: "user", time: { created: at }, text });
const A = (at, text, finish = "stop", error) => ({
  id: `a${++fx}`,
  type: "assistant",
  time: { created: at },
  finish,
  content: text === null ? [] : [{ type: "text", text }],
  ...(error ? { error: { message: error } } : {}),
});
const I = (at, outcome = "succeeded", error) => ({ id: `i${++fx}`, type: "idle", time: { created: at }, outcome, ...(error ? { error: { message: error } } : {}) });
const P = (id, sentAt) => ({ id, sentAt });
const steps = (n, from) => Array.from({ length: n }, (_, i) => A(from + i, `step ${i}`, "tool-calls"));

function fixtureCases() {
  return [
    ["the live order: two prompts, one idle marker", [U("p1", 100), A(110, "ONE"), U("p2", 120), A(130, "TWO"), I(140)], [
      [P("p1", 100), { state: "done", text: "ONE" }],
      [P("p2", 105), { state: "done", text: "TWO" }],
    ]],
    ["a turn still writing", [U("p1", 100), A(110, "partial")], [[P("p1", 100), { state: "running" }]]],
    ["a prompt still in the inbox behind a running turn", [U("p1", 100), A(110, "one"), A(130, "more", "tool-calls")], [[P("p2", 120), { state: "running" }]]],
    ["a prompt in the inbox when the earlier turn has ended", [U("p1", 100), A(110, "ONE"), I(130)], [[P("p2", 120), { state: "running" }]]],
    ["a prompt folded into a turn that was calling tools", [U("p1", 100), A(110, "let me look", "tool-calls"), U("p2", 120), A(130, "TWO"), I(140)], [
      [P("p1", 100), { state: "failed" }],
      [P("p2", 105), { state: "done", text: "TWO" }],
    ]],
    ["a turn the server ended as failed", [U("p1", 100), A(110, null, "error", "upstream said no"), I(120, "failed")], [[P("p1", 100), { state: "failed", error: "upstream said no" }]]],
    ["an interrupted turn", [U("p1", 100), I(120, "interrupted")], [[P("p1", 100), { state: "failed", error: "The turn ended interrupted." }]]],
    ["a turn that succeeded with no text", [U("p1", 100), A(110, null), I(120)], [[P("p1", 100), { state: "done", text: "(no assistant text in response)" }]]],
    ["the first prompt of a session, not listed yet", [], [[P("p1", 100), { state: "running" }]]],
    ["a multi-step turn takes its newest text", [U("p1", 100), A(110, "thinking", "tool-calls"), A(120, "FINAL"), I(130)], [[P("p1", 100), { state: "done", text: "FINAL" }]]],
    ["a newest step with no text falls back to the one before", [U("p1", 100), A(110, "ANSWER"), A(120, null), I(130)], [[P("p1", 100), { state: "done", text: "ANSWER" }]]],
    ["three prompts in one run of the agent", [U("p1", 100), A(110, "ONE"), U("p2", 120), A(130, "TWO"), U("p3", 140), A(150, "THREE"), I(160)], [
      [P("p1", 100), { state: "done", text: "ONE" }],
      [P("p2", 105), { state: "done", text: "TWO" }],
      [P("p3", 106), { state: "done", text: "THREE" }],
    ]],
    ["two separate turns", [U("p1", 100), A(110, "ONE"), I(120), U("p2", 130), A(140, "TWO"), I(150)], [
      [P("p1", 100), { state: "done", text: "ONE" }],
      [P("p2", 130), { state: "done", text: "TWO" }],
    ]],
    ["a running turn longer than the first page is read back to its prompt", [U("p1", 100), ...steps(40, 200)], [[P("p1", 100), { state: "running" }]]],
    ["a prompt 150 messages back keeps its own answer after a later prompt finished", [U("p1", 100), ...steps(149, 200), A(400, "FIRST"), I(401), U("p2", 500), A(510, "LATER"), I(520)], [
      [P("p1", 100), { state: "done", text: "FIRST" }],
      [P("p2", 500), { state: "done", text: "LATER" }],
    ]],
    ["a prompt past every page says its reply cannot be matched", [U("p1", 100), ...steps(2100, 200), A(9000, "FINAL"), I(9001)], [[P("p1", 100), { state: "failed", errorMatch: /could not be told apart/ }]]],
    ["a server that names no prompt id reads by time", [U("x", 100), A(110, "ONE"), I(120)], [
      [P(null, 100), { state: "done", text: "ONE" }],
      [P(null, 125), { state: "running" }],
    ]],
  ];
}

function sameOutcome(got, want) {
  if (got === null || got === undefined || got.state !== want.state) return false;
  if (want.text !== undefined && got.text !== want.text) return false;
  if (want.error !== undefined && got.error !== want.error) return false;
  if (want.errorMatch !== undefined && !want.errorMatch.test(got.error ?? "")) return false;
  return true;
}

(async () => {
  const tsReader = requireFirst("shared/providers/opencode/serveTurnOutcome.js", "shared/providers/opencode/serveSessions.js");
  const tsSessions = require(abs("shared/providers/opencode/serveSessions.js"));
  const { serveRequest } = require(abs("shared/providers/opencode/serveClient.js"));
  const tsTurn = require(abs("WAT321_OPENCODE_ROUTES/dispatch/openCodeSessionTurn.js"));
  const mjsApi = await mjs("opencode/serveApi.mjs");
  const mjsTurn = await mjs("opencode/sessionTurn.mjs");

  // ---- 1. the reader over HTTP, both implementations
  const pages = await startFakeServe();
  const noCursor = await startFakeServe({ noCursor: true });
  for (const [label, read] of [["extension", tsReader.readTurnOutcome], ["MCP runtime", mjsApi.readTurnOutcome]]) {
    for (const [name, oldestFirst, expectations] of fixtureCases()) {
      const sid = await pages.presetSession(oldestFirst);
      const results = [];
      for (const [prompt] of expectations) results.push((await read(pages.serve, sid, prompt))?.data ?? null);
      const ok = expectations.every(([, want], i) => sameOutcome(results[i], want));
      check(`${label} reader: ${name}`, ok, short(results));
    }
    const sid = await noCursor.presetSession([U("p1", 100), ...steps(30, 200), A(400, "FINAL"), I(401)]);
    const wide = (await read(noCursor.serve, sid, P("p1", 100)))?.data;
    check(`${label} reader: a server with no cursor still reaches a prompt 30 messages back`, sameOutcome(wide, { state: "done", text: "FINAL" }), short(wide));
    const far = await noCursor.presetSession([U("p1", 100), ...steps(150, 200), A(400, "FIRST"), I(401), U("p2", 500), A(510, "LATER"), I(520)]);
    const farOut = (await read(noCursor.serve, far, P("p1", 100)))?.data;
    check(`${label} reader: past its one wide read it never takes a later prompt's answer`, farOut?.state === "failed" && farOut?.text === undefined, short(farOut));
  }
  await noCursor.close();
  await pages.close();

  // ---- 2. transport: a signal that is already aborted sends nothing
  const fake = await startFakeServe();
  const dead = new AbortController();
  dead.abort();
  const before = fake.stats.requests.length;
  const refused = await serveRequest(fake.serve, "GET", "/api/session/active", { signal: dead.signal });
  check("an aborted signal fails the request at once", refused.ok === false && fake.stats.requests.length === before, short(refused));
  const refusedMjs = await mjsApi.isSessionActive(fake.serve, "ses_none", dead.signal);
  check("the MCP runtime's transport does the same", refusedMjs === false && fake.stats.requests.length === before, `requests=${fake.stats.requests.length - before}`);

  // ---- 3. runners on the stand-in server
  const tsRun = (sessionId, prompt, signal, stages = [], deadline = Date.now() + 60_000) =>
    tsTurn.runSessionTurn({
      target: "opencode",
      prompt,
      serve: fake.serve,
      session: { sessionId, route: null },
      alias: "Fake",
      deadline,
      signal: signal ?? new AbortController().signal,
      setStage: (s) => stages.push(s),
    });
  const mjsRun = (sessionId, prompt, { timeoutMs = 30_000, signal } = {}) =>
    mjsTurn.runSessionTurn({ serve: fake.serve, sessionId, model: null, prompt, timeoutMs, deadline: Date.now() + timeoutMs, onProgress: () => {}, signal });
  const promptsFor = (id) => fake.stats.prompts.filter((p) => p.sessionId === id).map((p) => p.text);
  const sent = (text) => fake.stats.prompts.some((p) => p.text === text);

  const [sA, sB, sC, sD, sE, sF, sG, sH, sI, sL] = await Promise.all(Array.from({ length: 10 }, () => fake.newSession(600)));
  const stages = [];
  const groupOne = await Promise.all([
    // two calls from one process on one session
    tsRun(sA, "one", undefined, stages),
    tsRun(sA, "two"),
    mjsRun(sB, "one"),
    mjsRun(sB, "two"),
    // the two processes on one session, the second a moment later
    tsRun(sC, "from the extension"),
    sleep(250).then(() => mjsRun(sC, "from the runtime")),
    // and both in the same instant, which no wait can keep apart
    tsRun(sL, "extension at once"),
    mjsRun(sL, "runtime at once"),
    // a turn someone else started is still running
    (async () => {
      await fake.externalPrompt(sD, "external");
      return tsRun(sD, "after external");
    })(),
    (async () => {
      await fake.externalPrompt(sE, "external");
      return mjsRun(sE, "after external");
    })(),
  ]);
  const [tsOne, tsTwo, mjsOne, mjsTwo, crossTs, crossMjs, onceTs, onceMjs, afterExtTs, afterExtMjs] = groupOne;
  check("extension: two prompts to one session each get their own answer", tsOne.body === "reply to: one" && tsTwo.body === "reply to: two", short([tsOne.body, tsTwo.body]));
  check("MCP runtime: two prompts to one session each get their own answer", mjsOne.text === "reply to: one" && mjsTwo.text === "reply to: two", short([mjsOne, mjsTwo]));
  check("the two processes on one session each get their own answer", crossTs.body === "reply to: from the extension" && crossMjs.text === "reply to: from the runtime", short([crossTs.body, crossMjs]));
  check("extension: a prompt waits for a turn someone else started", afterExtTs.body === "reply to: after external", short(afterExtTs));
  check("MCP runtime: a prompt waits for a turn someone else started", afterExtMjs.text === "reply to: after external", short(afterExtMjs));
  check("two processes starting in the same instant still each get their own answer", onceTs.body === "reply to: extension at once" && onceMjs.text === "reply to: runtime at once", short([onceTs.body, onceMjs]));
  const avoidable = fake.stats.overlaps.filter((id) => id !== sL);
  check("no prompt was sent into a turn already running", avoidable.length === 0, `overlaps=${avoidable.length}`);
  check("the stage walk goes received, working, writing", stages.join(",") === "received,working,writing" || stages.join(",") === "received,writing", stages.join(","));

  // ---- 4. the reader over HTTP when two prompts do overlap at the server
  await fake.newSession(500).then(async (sid) => {
    const first = await tsSessions.sendServePrompt(fake.serve, sid, "first");
    const second = await tsSessions.sendServePrompt(fake.serve, sid, "second");
    await sleep(1500);
    const r1 = await tsReader.readTurnOutcome(fake.serve, sid, first.data);
    const r2 = await tsReader.readTurnOutcome(fake.serve, sid, second.data);
    check("extension reader: overlapped prompts keep their own answers", r1.data?.text === "reply to: first" && r2.data?.text === "reply to: second", short([r1.data, r2.data]));
    const m1 = await mjsApi.readTurnOutcome(fake.serve, sid, first.data);
    const m2 = await mjsApi.readTurnOutcome(fake.serve, sid, second.data);
    check("MCP runtime reader: overlapped prompts keep their own answers", m1.data?.text === "reply to: first" && m2.data?.text === "reply to: second", short([m1.data, m2.data]));
  });

  // ---- 5. cancel, busy, and timeout
  const aborted = new AbortController();
  aborted.abort();
  const tsAborted = await tsRun(sF, "never sent", aborted.signal).then(() => "resolved", (e) => String(e.message));
  check("extension: a dispatch aborted before it starts sends nothing", /abort/i.test(tsAborted) && promptsFor(sF).length === 0, tsAborted);
  const mjsAborted = await mjsRun(sF, "never sent", { signal: aborted.signal });
  check("MCP runtime: a cancelled call sends nothing", mjsAborted.cancelled === true && mjsAborted.sent === false && promptsFor(sF).length === 0, short(mjsAborted));

  // A long external turn holds sG and sH busy.
  fake.sessions.get(sG).turnMs = 5000;
  fake.sessions.get(sH).turnMs = 5000;
  await Promise.all([fake.externalPrompt(sG, "long external"), fake.externalPrompt(sH, "long external")]);
  const waitAbort = new AbortController();
  setTimeout(() => waitAbort.abort(), 700);
  const startedWait = Date.now();
  const [tsWaitAbort, mjsBusy] = await Promise.all([
    tsRun(sG, "held back", waitAbort.signal).then(() => "resolved", (e) => String(e.message)),
    mjsRun(sH, "held back", { timeoutMs: 1200 }),
  ]);
  check("extension: an abort while waiting for the session sends nothing", /abort/i.test(tsWaitAbort) && !promptsFor(sG).includes("held back"), tsWaitAbort);
  check("MCP runtime: a session busy past the wait reports busy and sends nothing", mjsBusy.busy === true && !promptsFor(sH).includes("held back"), `${Date.now() - startedWait}ms ${short(mjsBusy)}`);

  fake.sessions.get(sI).turnMs = 4000;
  const midAbort = new AbortController();
  let abortedAt = 0;
  setTimeout(() => {
    abortedAt = Date.now();
    midAbort.abort();
  }, 2600);
  const mjsMid = await mjsRun(sI, "cancel me", { signal: midAbort.signal });
  check("MCP runtime: a call cancelled mid-turn returns at once and says the prompt went out", mjsMid.cancelled === true && mjsMid.sent === true && Date.now() - abortedAt < 600, `${Date.now() - abortedAt}ms ${short(mjsMid)}`);
  const sJ = await fake.newSession(4000);
  const mjsTimeout = await mjsRun(sJ, "slow", { timeoutMs: 1000 });
  check("MCP runtime: a turn longer than the wait reports a timeout", mjsTimeout.timedOut === true, short(mjsTimeout));
  const sK = await fake.newSession(300);
  const failedTurn = await tsRun(sK, "FAIL please");
  check("a failed turn carries the server's reason", failedTurn.error === true && /refused/.test(failedTurn.body), short(failedTurn));

  // ---- 6. a call queued in this process behind a longer one
  const [sM, sN, sO, sP] = await Promise.all(Array.from({ length: 4 }, () => fake.newSession(2500)));
  let started = Date.now();
  const [, mjsShort] = await Promise.all([mjsRun(sM, "mjs long"), mjsRun(sM, "mjs short", { timeoutMs: 700 })]);
  const mjsShortAt = mjsShort.at;
  check(
    "MCP runtime: a short call queued behind a longer one reports busy and sends nothing",
    mjsShort.busy === true && !sent("mjs short"),
    `${short(mjsShort)} sent=${sent("mjs short")}`
  );
  started = Date.now();
  let tsShortAt = 0;
  const [, tsShort] = await Promise.all([tsRun(sN, "ts long"), tsRun(sN, "ts short", undefined, [], Date.now() + 700).then((r) => ((tsShortAt = Date.now() - started), r))]);
  check(
    "extension: a short dispatch queued behind a longer one reports busy at its deadline and sends nothing",
    tsShort.error === true && /was still answering/.test(tsShort.body) && !sent("ts short") && tsShortAt < 1500,
    `${tsShortAt}ms ${short(tsShort)} sent=${sent("ts short")}`
  );
  void mjsShortAt;
  const queuedAbort = new AbortController();
  setTimeout(() => queuedAbort.abort(), 300);
  started = Date.now();
  let mjsQueuedAt = 0;
  const [, mjsQueued] = await Promise.all([
    mjsRun(sO, "mjs first"),
    mjsRun(sO, "mjs queued", { signal: queuedAbort.signal }).then((r) => ((mjsQueuedAt = Date.now() - started), r)),
  ]);
  check(
    "MCP runtime: a cancel while queued returns at once and sends nothing",
    mjsQueued.cancelled === true && mjsQueued.sent === false && !sent("mjs queued") && mjsQueuedAt < 900,
    `${mjsQueuedAt}ms ${short(mjsQueued)}`
  );
  const tsQueuedAbort = new AbortController();
  setTimeout(() => tsQueuedAbort.abort(), 300);
  started = Date.now();
  let tsQueuedAt = 0;
  const [, tsQueued] = await Promise.all([
    tsRun(sP, "ts first"),
    tsRun(sP, "ts queued", tsQueuedAbort.signal).then(
      () => "resolved",
      (e) => ((tsQueuedAt = Date.now() - started), String(e.message))
    ),
  ]);
  check("extension: an abort while queued ends the dispatch at once", /abort/i.test(tsQueued) && !sent("ts queued") && tsQueuedAt < 900, `${tsQueuedAt}ms ${tsQueued}`);

  // A cancel that lands while the prompt is on its way.
  const sQ = await fake.newSession(300);
  fake.sessions.get(sQ).promptDelayMs = 1500;
  const postAbort = new AbortController();
  let postAbortedAt = 0;
  setTimeout(() => {
    postAbortedAt = Date.now();
    postAbort.abort();
  }, 400);
  const inFlight = await mjsRun(sQ, "slow post", { signal: postAbort.signal });
  check(
    "MCP runtime: a cancel during the prompt's POST returns at once and says delivery is unknown",
    inFlight.cancelled === true && inFlight.sent === null && Date.now() - postAbortedAt < 600,
    `${Date.now() - postAbortedAt}ms ${short(inFlight)}`
  );
  check(
    "no held, queued, or cancelled prompt reached the server",
    !["never sent", "held back", "mjs short", "ts short", "mjs queued", "ts queued"].some(sent),
    short(fake.stats.prompts.map((p) => p.text))
  );
  await sleep(1700);
  await fake.close();

  // ---- 7. servers that lack a part of the API
  const idless = await startFakeServe({ idless: true, turnMs: 300 });
  const sid1 = await idless.newSession();
  const plain = await tsTurn.runSessionTurn({ target: "opencode", prompt: "hello", serve: idless.serve, session: { sessionId: sid1, route: null }, alias: "Fake", deadline: Date.now() + 30_000, signal: new AbortController().signal, setStage: () => {} });
  check("a server that names no prompt id still answers by time", plain.body === "reply to: hello", short(plain));
  await idless.close();
  const noActive = await startFakeServe({ noActiveRoute: true, turnMs: 300 });
  const sid2 = await noActive.newSession();
  const unheld = await mjsTurn.runSessionTurn({ serve: noActive.serve, sessionId: sid2, model: null, prompt: "hello", timeoutMs: 20_000, deadline: Date.now() + 20_000, onProgress: () => {} });
  check("a server without the active list never holds a prompt back", unheld.text === "reply to: hello", short(unheld));
  await noActive.close();

  fs.rmSync(home, { recursive: true, force: true });
  console.log(failed === 0 ? `ALL PASS (${passed})` : `${failed} FAILED, ${passed} passed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((err) => {
  console.log(`the test itself threw: ${err?.stack || err}`);
  process.exit(1);
});
