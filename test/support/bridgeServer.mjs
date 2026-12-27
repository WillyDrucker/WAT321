// The bridge's server in a process of its own, spoken to the way Claude Code does, on a throwaway home. The
// test plays the extension's side by hand: it answers prompts, shows a turn at work and leaves replies.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fastNow } from "./fastClock.mjs";

const root = join(import.meta.dirname, "..", "..");
/** The server under test. The proof of a package points this at the installed one. */
const SERVER = process.env.WAT321_SERVER ?? join(root, "dist", "bridge", "channel.mjs");
const WORKSPACE = "testws";
export const pause = (ms) => new Promise((done) => setTimeout(done, ms));
/** Waits for something to come true, for five seconds at the most. */
export async function until(isTrue, what) {
  for (const end = Date.now() + 5_000; !isTrue(); ) {
    if (Date.now() > end) throw new Error(`never came: ${what}`);
    await pause(5);
  }
}

/** Starts one server and says hello. */
export async function startServer(env, script = SERVER) {
  const args = env.FAST_TIMERS ? ["--import", new URL("fastClock.mjs", import.meta.url).href, script] : [script];
  const child = spawn(process.execPath, args, { env, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  let unread = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    const lines = (unread + chunk).split("\n");
    unread = lines.pop();
    for (const line of lines) {
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message.result ?? { error: message.error });
      waiting.delete(message.id);
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  let ids = 0;
  const start = (method, params) => {
    const id = ++ids;
    const result = new Promise((done) => waiting.set(id, done));
    send({ id, method, params });
    return { result, cancel: () => send({ method: "notifications/cancelled", params: { requestId: id, reason: "escape" } }) };
  };
  const server = {
    pid: child.pid,
    request: (method, params = {}) => start(method, params).result,
    /** Calls a tool. `result` holds its text once it's there, `cancel` gives the call up. */
    call(name, args = {}) {
      const { result, cancel } = start("tools/call", { name, arguments: args });
      return { cancel, result: result.then((r) => ({ text: r.content[0].text, isError: r.isError === true })) };
    },
    ask: (args) => server.call("wat321_ask", { alias: "Codex", ...args }),
    say: async (name, args) => (await server.call(name, args).result).text,
    /** Ends the line to it, as Claude does when its session is over. */
    hangUp: () => child.stdin.end(),
    stop: () => new Promise((done) => (child.exitCode === null ? child.once("exit", done) : done(), child.kill())),
  };
  await server.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
  send({ method: "notifications/initialized" });
  return server;
}

/** A home with `servers` of them on one workspace. Their polls come fast, and with `fastClock` time does. */
export async function openBridge(t, { enabled = { codex: true, opencode: true }, servers = 1, fastPolls = false, fastClock = false, workspace = WORKSPACE } = {}) {
  const home = mkdtempSync(join(tmpdir(), "wat321-bridge-"));
  const handshake = join(home, ".wat321", "epic-handshake");
  const client = join(home, ".wat321", "clients", workspace);
  const state = join(client, "bridge");
  const dirs = {
    prompts: join(handshake, "inbox", "codex", workspace),
    replies: join(handshake, "inbox", "claude", workspace),
    delivered: join(handshake, "sent", "claude", workspace),
    openCodePrompts: join(state, "dispatch", "opencode"),
    openCodeReplies: join(state, "inbox", "opencode"),
    routes: join(client, "model-bridge"),
  };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(state, "config.json"), JSON.stringify({ enabled: { codex: false, opencode: false, local: false, ...enabled }, projectName: "Test" }));

  const since = Date.now();
  const now = () => (fastClock ? fastNow(since) : Date.now());
  const env = { ...process.env, HOME: home, USERPROFILE: home, WAT321_WORKSPACE_ID: workspace, WAT321_WORKSPACE_PATH: "C:/test/workspace" };
  if (fastPolls || fastClock) env.FAST_TIMERS = "1";
  if (fastClock) env.FAST_CLOCK_SINCE = String(since);
  const running = await Promise.all(Array.from({ length: servers }, () => startServer(env)));
  t.after(async () => {
    await Promise.all(running.map((server) => server.stop()));
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });

  const idsIn = (dir) => readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3));
  const sidecar = join(handshake, `wait-status.${workspace}.json`);
  const seen = new Set();
  const write = (dir, id, fields, body, age = 0) => {
    const path = join(dir, `${id}.md`);
    writeFileSync(path, ["---", ...Object.entries({ id, created_at: new Date().toISOString(), ...fields }).map(([k, v]) => `${k}: ${v}`), "---", "", body, ""].join("\n"));
    if (age > 0) utimesSync(path, new Date(Date.now() - age), new Date(Date.now() - age));
    return id;
  };
  const bridge = {
    ...running[0],
    home, handshake, servers: running, now,
    prompts: () => idsIn(dirs.prompts),
    replies: () => idsIn(dirs.replies),
    delivered: () => idsIn(dirs.delivered),
    dirs,
    promptText: (id) => readFileSync(join(dirs.prompts, `${id}.md`), "utf8"),
    /** The id of the next prompt that arrives. */
    async nextPrompt() {
      const unseen = () => bridge.prompts().find((id) => !seen.has(id));
      await until(() => unseen() !== undefined, "a prompt");
      const id = unseen();
      seen.add(id);
      return id;
    },
    /** Leaves a reply to a dispatch, `age` ms ago. */
    leaveReply: (dispatchId, body, age = 0, more = {}) =>
      write(dirs.replies, randomUUID(), { chain_id: dispatchId, iteration: 1, source: "codex", target: "claude", source_session_fp: "x", priority: "normal", intent: "assessment", reply_to: dispatchId, ...more }, body, age),
    leaveOpenCodeReply: (dispatchId, body) =>
      write(dirs.openCodeReplies, randomUUID(), { kind: "inbound", target: "opencode", alias: "Big Pickle", reply_to_id: dispatchId }, body),
    /** What the extension does at the end of a turn. */
    answer(promptId, body, more) {
      const id = bridge.leaveReply(promptId, body, 0, more);
      bridge.dropPrompt(promptId);
      return id;
    },
    dropPrompt(id) {
      for (const name of [`${id}.md`, `${id}.md.claim`]) rmSync(join(dirs.prompts, name), { force: true });
    },
    queuePrompt: (id = randomUUID()) => (seen.add(id), write(dirs.prompts, id, {}, "queued")),
    claim: (id) => writeFileSync(join(dirs.prompts, `${id}.md.claim`), JSON.stringify({ acquiredAt: Date.now() })),
    /** Shows a Codex turn at work, or takes it away. */
    beat: (id, at = now()) =>
      writeFileSync(join(handshake, `turn-heartbeat.${id}.json`), JSON.stringify({ dispatchId: id, workspaceHash: workspace, target: "codex", stage: "working", activeTool: null, lastProgressAt: at, turnStartedAt: at - 1_000 })),
    stopBeat: (id) => rmSync(join(handshake, `turn-heartbeat.${id}.json`), { force: true }),
    /** The wait that holds the workspace, or null. */
    wait() {
      try {
        return JSON.parse(readFileSync(sidecar, "utf8"));
      } catch {
        return null;
      }
    },
    setWait: (fields) =>
      fields === null
        ? rmSync(sidecar, { force: true })
        : writeFileSync(sidecar, JSON.stringify({ workspaceHash: workspace, target: "codex", timeoutSec: 600, startedAt: now(), mode: "adaptive", ...fields })),
    waitLeftovers: () => readdirSync(handshake).filter((f) => f.startsWith(`wait-status.${workspace}.json.`)),
    raiseFlag: (name) => writeFileSync(join(handshake, `${name}.${workspace}.flag`), ""),
    dropFlag: (name) => rmSync(join(handshake, `${name}.${workspace}.flag`)),
    openCodePrompt: (id) => readFileSync(join(dirs.openCodePrompts, `${id}.md`), "utf8"),
    openCodePrompts: () => idsIn(dirs.openCodePrompts),
    /** What the extension writes about its routes and the server that runs them. */
    offerRoutes: (instances, serve = null, more = {}) =>
      writeFileSync(
        join(dirs.routes, "config.json"),
        JSON.stringify({ enabled: true, activeInstanceId: instances[0]?.id ?? "", openCodeServerUrl: serve?.url ?? "", openCodeServerPassword: serve?.password ?? "", openCodeServerIssue: "", instances, ...more })
      ),
    /** The files about OpenCode's calls, by name, or null. */
    routesFile(name) {
      try {
        return JSON.parse(readFileSync(join(dirs.routes, name), "utf8"));
      } catch {
        return null;
      }
    },
    heartbeats: () => readdirSync(handshake).filter((f) => /^turn-heartbeat\..*\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(handshake, f), "utf8"))),
    page: async (uri) => JSON.parse((await running[0].request("resources/read", { uri })).contents[0].text),
    /** Runs the script Claude starts from its shell to have Codex's session compacted. */
    compact(...args) {
      const script = join(dirname(SERVER), "codex", "compactSession.mjs");
      const node = env.FAST_TIMERS ? ["--import", new URL("fastClock.mjs", import.meta.url).href] : [];
      const child = spawn(process.execPath, [...node, script, ...args], { env: { ...env, WAT321_WORKSPACE_ID: "" } });
      t.after(() => child.kill());
      const said = Promise.all([child.stdout, child.stderr].map((stream) => stream.setEncoding("utf8").toArray()));
      return new Promise((done) => child.once("close", async (code) => done({ code, text: (await said).flat().join("") })));
    },
  };
  return bridge;
}

/** A wait held by the server process `pid` on this PC. */
export const heldBy = (pid, envelopeId = randomUUID()) => ({ envelopeId, pid, host: hostname() });
