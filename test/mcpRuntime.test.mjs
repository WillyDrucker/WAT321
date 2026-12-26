// The bridge's server over stdio with a throwaway home. The test plays Codex's
// side by hand, so waiting, refusing, cancelling and collecting replies are
// checked without spending a turn. Takes about 20 seconds. With `slow` it also
// waits two minutes behind another turn.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const slow = process.argv.includes("slow");
const binDir = resolve(import.meta.dirname, "..", "src", "WAT321_MCP_SERVER", "bin");
const entry = join(binDir, "channel.mjs");

const home = mkdtempSync(join(tmpdir(), "wat321-mcp-check-"));
const WS = "testws";
const EH = join(home, ".wat321", "epic-handshake");
const inboxClaude = join(EH, "inbox", "claude", WS);
const inboxCodex = join(EH, "inbox", "codex", WS);
const sentClaude = join(EH, "sent", "claude", WS);
const bridgeDir = join(home, ".wat321", "clients", WS, "bridge");
const waitStatusPath = join(EH, `wait-status.${WS}.json`);
for (const dir of [inboxClaude, inboxCodex, sentClaude, bridgeDir]) {
  mkdirSync(dir, { recursive: true });
}
writeFileSync(
  join(bridgeDir, "config.json"),
  JSON.stringify({ enabled: { codex: true, opencode: true, local: false }, projectName: "Check" })
);

const child = spawn(process.execPath, [entry], {
  env: {
    ...process.env,
    USERPROFILE: home,
    HOME: home,
    WAT321_WORKSPACE_ID: WS,
    WAT321_WORKSPACE_PATH: "C:/check/workspace",
  },
  stdio: ["pipe", "pipe", "pipe"],
});
let stderr = "";
child.stderr.on("data", (d) => (stderr += d));

let nextId = 1;
const waiting = new Map();
let buffered = "";
child.stdout.on("data", (chunk) => {
  buffered += chunk;
  let nl;
  while ((nl = buffered.indexOf("\n")) >= 0) {
    const line = buffered.slice(0, nl).trim();
    buffered = buffered.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
    }
  }
});

function send(obj) {
  child.stdin.write(`${JSON.stringify(obj)}\n`);
}
function request(method, params) {
  const id = nextId++;
  const promise = new Promise((res) => waiting.set(id, res));
  send({ jsonrpc: "2.0", id, method, params });
  return { id, promise };
}
function call(name, args) {
  const r = request("tools/call", { name, arguments: args });
  return { id: r.id, promise: r.promise.then((m) => m.result) };
}
const textOf = (result) => result?.content?.[0]?.text ?? "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function check(label, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : `\n      ${detail}`}`);
}

const mdIn = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")) : []);

/** Wait for a prompt file that is not in `known`, and return its id. */
async function nextPrompt(known) {
  for (let i = 0; i < 100; i++) {
    const fresh = mdIn(inboxCodex).find((f) => !known.has(f));
    if (fresh) return fresh.replace(/\.md$/, "");
    await sleep(50);
  }
  throw new Error("no prompt appeared in the Codex inbox");
}

function codexReply(promptId, body) {
  const id = randomUUID();
  writeFileSync(
    join(inboxClaude, `${id}.md`),
    [
      "---",
      `id: ${id}`,
      `chain_id: ${promptId}`,
      "iteration: 1",
      "source: codex",
      "target: claude",
      "source_session_fp: check",
      "priority: normal",
      "intent: assessment",
      "workspace_path: C:/check/workspace",
      `created_at: ${new Date().toISOString()}`,
      `reply_to: ${promptId}`,
      "---",
      "",
      body,
      "",
    ].join("\n")
  );
  return id;
}

/** What the dispatcher does when a turn ends: answer, then retire the prompt. */
function finishTurn(promptId, body) {
  const replyId = codexReply(promptId, body);
  rmSync(join(inboxCodex, `${promptId}.md`), { force: true });
  rmSync(join(inboxCodex, `${promptId}.md.claim`), { force: true });
  return replyId;
}

function backdate(path, ms) {
  const when = new Date(Date.now() - ms);
  utimesSync(path, when, when);
}

function heartbeat(dispatchId, lastProgressAt = Date.now()) {
  writeFileSync(
    join(EH, `turn-heartbeat.${dispatchId}.json`),
    JSON.stringify({
      dispatchId,
      workspaceHash: WS,
      target: "codex",
      stage: "working",
      activeTool: null,
      lastProgressAt,
      turnStartedAt: lastProgressAt - 1000,
    })
  );
}
const dropHeartbeat = (id) => rmSync(join(EH, `turn-heartbeat.${id}.json`), { force: true });

async function main() {
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-runtime-check", version: "0" },
  }).promise;
  send({ jsonrpc: "2.0", method: "notifications/initialized" });

  // --- tool and resource surface
  const tools = (await request("tools/list", {}).promise).result.tools;
  const ask = tools.find((t) => t.name === "wat321_ask");
  check("three tools are offered", tools.length === 3, tools.map((t) => t.name).join(","));
  check("wat321_ask has no thread_name", ask && !("thread_name" in ask.inputSchema.properties));
  const resources = (await request("resources/list", {}).promise).result.resources;
  const status = resources.find((r) => r.uri === "bridge://status");
  check("bridge://status describes what it carries", status?.description === "Enabled backends and the last-used route.");
  check("local resources are hidden while local is off", !resources.some((r) => r.uri.includes("/local")));
  const session = textOf(await call("wat321_session", { target: "codex", action: "create" }).promise);
  check("wat321_session refuses codex without naming thread_name", /status bar/.test(session) && !/thread_name/.test(session), session);

  // --- sync round trip
  let known = new Set(mdIn(inboxCodex));
  const a = call("wat321_ask", { alias: "Codex", prompt: "hello there", timeout_sec: 30 });
  const aId = await nextPrompt(known);
  const aText = readFileSync(join(inboxCodex, `${aId}.md`), "utf8");
  check("prompt envelope carries wait_mode standard", /^wait_mode: standard$/m.test(aText));
  await sleep(200);
  const sidecar = JSON.parse(readFileSync(waitStatusPath, "utf8"));
  check("wait status sidecar names the prompt", sidecar.envelopeId === aId && sidecar.mode === "sync");
  check("and the server process that waits", sidecar.pid === child.pid && sidecar.host === hostname(), JSON.stringify(sidecar));
  const aReplyId = finishTurn(aId, "REPLY-A");
  const aResult = textOf(await a.promise);
  check("sync wait returns the reply under the quoted prompt", aResult.includes("REPLY-A") && aResult.includes("> **Codex:** hello there"), aResult);
  check("delivered reply moved to sent", existsSync(join(sentClaude, `${aReplyId}.md`)) && !existsSync(join(inboxClaude, `${aReplyId}.md`)));
  check("wait status cleared", !existsSync(waitStatusPath));

  // --- overlap guard holds while the turn is alive, past the stale window
  known = new Set(mdIn(inboxCodex));
  const b = call("wat321_ask", { alias: "Codex", prompt: "long job", adaptive: true, timeout_sec: 600 });
  const bId = await nextPrompt(known);
  writeFileSync(join(inboxCodex, `${bId}.md.claim`), JSON.stringify({ acquiredAt: Date.now() }));
  heartbeat(bId);
  await sleep(300);
  const live = JSON.parse(readFileSync(waitStatusPath, "utf8"));
  writeFileSync(waitStatusPath, JSON.stringify({ ...live, startedAt: Date.now() - 5 * 60_000 }));
  const before = mdIn(inboxCodex).length;
  const nudge = textOf(await call("wat321_ask", { alias: "Codex", prompt: "second" }).promise);
  check("second ask is refused five minutes into a live wait", /already in flight/.test(nudge), nudge);
  check("the refused ask wrote no prompt", mdIn(inboxCodex).length === before);
  const bReplyId = finishTurn(bId, "REPLY-B");
  dropHeartbeat(bId);
  check("adaptive wait returns the reply", textOf(await b.promise).includes("REPLY-B"));
  check("adaptive reply moved to sent", existsSync(join(sentClaude, `${bReplyId}.md`)));

  // --- a sidecar a dead server left behind blocks nothing
  writeFileSync(
    waitStatusPath,
    JSON.stringify({ envelopeId: randomUUID(), workspaceHash: WS, target: "codex", timeoutSec: 600, startedAt: Date.now(), mode: "adaptive" })
  );
  const ffAfterDead = textOf(await call("wat321_ask", { alias: "Codex", prompt: "after a dead wait", fire_and_forget: true }).promise);
  check("a sidecar whose prompt is gone does not block", /Fire-and-forget dispatch complete/.test(ffAfterDead), ffAfterDead);
  const queuedId = mdIn(inboxCodex)[0].replace(/\.md$/, "");
  writeFileSync(
    waitStatusPath,
    JSON.stringify({ envelopeId: queuedId, workspaceHash: WS, target: "codex", timeoutSec: 600, startedAt: Date.now() - 5 * 60_000, mode: "adaptive" })
  );
  const ffAfterQuiet = textOf(await call("wat321_ask", { alias: "Codex", prompt: "after a quiet wait", fire_and_forget: true }).promise);
  check("a sidecar whose turn went quiet does not block", /Fire-and-forget dispatch complete/.test(ffAfterQuiet), ffAfterQuiet);
  rmSync(waitStatusPath, { force: true });
  for (const f of mdIn(inboxCodex)) unlinkSync(join(inboxCodex, f));

  // --- a sidecar that names its server is judged by that server
  const stampedSidecar = (envelopeId, pid) =>
    writeFileSync(
      waitStatusPath,
      JSON.stringify({ envelopeId, workspaceHash: WS, target: "codex", timeoutSec: 600, startedAt: Date.now(), mode: "adaptive", pid, host: hostname() })
    );
  stampedSidecar(randomUUID(), process.pid);
  const promptsBefore = mdIn(inboxCodex).length;
  const heldBlocking = textOf(await call("wat321_ask", { alias: "Codex", prompt: "while another server waits", timeout_sec: 5 }).promise);
  check("a live server's wait refuses a blocking call even once its prompt is gone", /already in flight/.test(heldBlocking), heldBlocking);
  const heldFf = textOf(await call("wat321_ask", { alias: "Codex", prompt: "detached while another server waits", fire_and_forget: true }).promise);
  check("and a fire-and-forget call", /already in flight/.test(heldFf), heldFf);
  check("and neither wrote a prompt", mdIn(inboxCodex).length === promptsBefore);
  const exitedId = randomUUID();
  writeFileSync(join(inboxCodex, `${exitedId}.md`), "queued");
  heartbeat(exitedId);
  stampedSidecar(exitedId, spawnSync(process.execPath, ["-e", ""]).pid);
  known = new Set(mdIn(inboxCodex));
  const n = call("wat321_ask", { alias: "Codex", prompt: "after an exited server", timeout_sec: 5 });
  const nId = await nextPrompt(known);
  await sleep(200);
  const nSidecar = JSON.parse(readFileSync(waitStatusPath, "utf8"));
  check("a wait whose server exited is replaced by the next, even with its turn alive", nSidecar.envelopeId === nId && nSidecar.pid === child.pid, JSON.stringify(nSidecar));
  check("and nothing is left beside the sidecar", readdirSync(EH).filter((f) => f.startsWith(`wait-status.${WS}.json.`)).length === 0);
  finishTurn(nId, "REPLY-N");
  check("and the new wait gets its reply", textOf(await n.promise).includes("REPLY-N"));
  dropHeartbeat(exitedId);
  rmSync(join(inboxCodex, `${exitedId}.md`), { force: true });
  const heldFor = randomUUID();
  const heldReply = codexReply(heldFor, "HELD-REPLY");
  backdate(join(inboxClaude, `${heldReply}.md`), 30_000);
  stampedSidecar(heldFor, process.pid);
  const drainWhileHeld = textOf(await call("wat321_bridge", {}).promise);
  check("a drain leaves a live wait's reply, however long it has sat", !drainWhileHeld.includes("HELD-REPLY"), drainWhileHeld);
  rmSync(waitStatusPath, { force: true });
  const drainAfter = textOf(await call("wat321_bridge", {}).promise);
  check("and takes it once that wait is gone", drainAfter.includes("HELD-REPLY"), drainAfter);
  for (const f of mdIn(inboxCodex)) unlinkSync(join(inboxCodex, f));

  // --- a cancelled wait takes nothing
  const lateId = codexReply(randomUUID(), "LATE-REPLY");
  backdate(join(inboxClaude, `${lateId}.md`), 60_000);
  known = new Set(mdIn(inboxCodex));
  const d = call("wat321_ask", { alias: "Codex", prompt: "cancel me", timeout_sec: 60 });
  let dAnswered = false;
  d.promise.then(() => (dAnswered = true));
  const dId = await nextPrompt(known);
  await sleep(300);
  check("the late reply left the inbox for this call's preamble", !existsSync(join(inboxClaude, `${lateId}.md`)));
  send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: d.id, reason: "user pressed escape" } });
  await sleep(1200);
  const dReplyId = finishTurn(dId, "REPLY-D");
  await sleep(1500);
  check("cancelled call got no response", dAnswered === false);
  check("its reply stayed in the inbox", existsSync(join(inboxClaude, `${dReplyId}.md`)));
  check("the late reply went back to the inbox", existsSync(join(inboxClaude, `${lateId}.md`)));
  check("wait status cleared after cancel", !existsSync(waitStatusPath));
  backdate(join(inboxClaude, `${dReplyId}.md`), 60_000);
  const drained = textOf(await call("wat321_bridge", {}).promise);
  check("drain returns both, each named by dispatch", drained.includes("REPLY-D") && drained.includes("LATE-REPLY") && drained.includes(`dispatch ${dId}`), drained);

  // --- reply_id reaches every inbox
  const ff = textOf(await call("wat321_ask", { alias: "opencode", prompt: "detached", fire_and_forget: true, session: "S1: odd" }).promise);
  const dispatchId = /Dispatch id: ([0-9a-f-]{36})/.exec(ff)?.[1];
  check("non-Codex fire-and-forget is queued", Boolean(dispatchId), ff);
  const outbound = readFileSync(join(bridgeDir, "dispatch", "opencode", `${dispatchId}.md`), "utf8");
  check("session alias is quoted in the envelope", outbound.includes('session_alias: "S1: odd"'), outbound);
  check("no workspace_path line is written", !/^workspace_path:/m.test(outbound));
  const ocReplyId = randomUUID();
  mkdirSync(join(bridgeDir, "inbox", "opencode"), { recursive: true });
  writeFileSync(
    join(bridgeDir, "inbox", "opencode", `${ocReplyId}.md`),
    ["---", `id: ${ocReplyId}`, "kind: inbound", "target: opencode", `created_at: ${new Date().toISOString()}`, "alias: Big Pickle", `reply_to_id: ${dispatchId}`, "---", "", "REPLY-OC", ""].join("\n")
  );
  const otherCodex = codexReply(randomUUID(), "OTHER-CODEX");
  backdate(join(inboxClaude, `${otherCodex}.md`), 60_000);
  const byId = await call("wat321_bridge", { reply_id: dispatchId }).promise;
  check("reply_id finds the OpenCode reply by dispatch id", !byId.isError && textOf(byId).includes("REPLY-OC") && textOf(byId).includes("Reply from Big Pickle (opencode)"), textOf(byId));
  check("the Codex reply was left alone", existsSync(join(inboxClaude, `${otherCodex}.md`)) && !textOf(byId).includes("OTHER-CODEX"));
  const miss = await call("wat321_bridge", { reply_id: "nope" }).promise;
  check("an unknown reply_id lists what is pending", miss.isError === true && textOf(miss).includes(otherCodex), textOf(miss));
  const badAction = await call("wat321_bridge", { action: "status" }).promise;
  check("an invented action is refused", badAction.isError === true && existsSync(join(inboxClaude, `${otherCodex}.md`)));
  check("plain drain takes the rest", textOf(await call("wat321_bridge", {}).promise).includes("OTHER-CODEX"));
  const empty = textOf(await call("wat321_bridge", {}).promise);
  check("empty drain reports the dispatch still in flight", empty.includes(dispatchId), empty);
  rmSync(join(bridgeDir, "dispatch"), { recursive: true, force: true });

  // --- a wait that ends unanswered says where the prompt stands
  known = new Set(mdIn(inboxCodex));
  const e = call("wat321_ask", { alias: "Codex", prompt: "nobody home", timeout_sec: 5 });
  const eId = await nextPrompt(known);
  const eText = textOf(await e.promise);
  check("an unclaimed prompt is withdrawn", /withdrawn and nothing ran/.test(eText) && !existsSync(join(inboxCodex, `${eId}.md`)), eText);

  const aheadId = randomUUID();
  heartbeat(aheadId);
  known = new Set(mdIn(inboxCodex));
  const f = call("wat321_ask", { alias: "Codex", prompt: "behind a turn", timeout_sec: 5 });
  const fId = await nextPrompt(known);
  const fText = textOf(await f.promise);
  check("a prompt behind a live turn stays queued", /queued behind another Codex turn/.test(fText) && existsSync(join(inboxCodex, `${fId}.md`)), fText);
  dropHeartbeat(aheadId);
  unlinkSync(join(inboxCodex, `${fId}.md`));

  known = new Set(mdIn(inboxCodex));
  const h = call("wat321_ask", { alias: "Codex", prompt: "claimed", timeout_sec: 5 });
  const hId = await nextPrompt(known);
  writeFileSync(join(inboxCodex, `${hId}.md.claim`), JSON.stringify({ acquiredAt: Date.now() }));
  const hText = textOf(await h.promise);
  check("a claimed prompt reads as still running", /The turn is still running/.test(hText) && existsSync(join(inboxCodex, `${hId}.md`)), hText);
  rmSync(join(inboxCodex, `${hId}.md`), { force: true });
  rmSync(join(inboxCodex, `${hId}.md.claim`), { force: true });

  // --- wait mode resolution
  const both = await call("wat321_ask", { alias: "Codex", prompt: "x", fire_and_forget: true, adaptive: true }).promise;
  check("both modes at once is refused", both.isError === true && /mutually exclusive/.test(textOf(both)));
  const stickyFlag = join(EH, `fire-and-forget.${WS}.flag`);
  writeFileSync(stickyFlag, new Date().toISOString());
  const sticky = textOf(await call("wat321_ask", { alias: "Codex", prompt: "sticky" }).promise);
  check("sticky fire-and-forget applies with no argument", /Fire-and-forget dispatch complete/.test(sticky), sticky);
  const optOut = await call("wat321_ask", { alias: "opencode", prompt: "opt out", adaptive: false }).promise;
  check("an explicit false sets the sticky mode aside for a non-Codex call", !/Fire-and-forget dispatch to/.test(textOf(optOut)), textOf(optOut));
  rmSync(stickyFlag, { force: true });
  for (const fname of mdIn(inboxCodex)) unlinkSync(join(inboxCodex, fname));

  const pausedFlag = join(EH, `paused.${WS}.flag`);
  writeFileSync(pausedFlag, new Date().toISOString());
  const paused = textOf(await call("wat321_ask", { alias: "Codex", prompt: "while paused" }).promise);
  check("a paused bridge sends nothing", /paused/.test(paused) && mdIn(inboxCodex).length === 0, paused);
  rmSync(pausedFlag, { force: true });

  if (slow) {
    // --- an adaptive wait behind another live turn outlasts the stale window
    const turnAhead = randomUUID();
    heartbeat(turnAhead);
    const keepAlive = setInterval(() => heartbeat(turnAhead), 20_000);
    known = new Set(mdIn(inboxCodex));
    const startedAt = Date.now();
    const g = call("wat321_ask", { alias: "Codex", prompt: "queued and adaptive", adaptive: true, timeout_sec: 600 });
    const gId = await nextPrompt(known);
    await sleep(135_000);
    clearInterval(keepAlive);
    dropHeartbeat(turnAhead);
    finishTurn(gId, "REPLY-G");
    const gText = textOf(await g.promise);
    check(`adaptive wait survived ${Math.round((Date.now() - startedAt) / 1000)}s queued behind a live turn`, gText.includes("REPLY-G"), gText);
  }
}

try {
  await main();
} catch (err) {
  failures++;
  console.log(`FAIL  the test itself threw: ${err?.stack || err}`);
  if (stderr) console.log(`server stderr:\n${stderr}`);
} finally {
  child.kill();
  rmSync(home, { recursive: true, force: true });
}
console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
