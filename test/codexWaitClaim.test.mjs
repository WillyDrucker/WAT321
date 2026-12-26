// Several of the bridge's servers on one workspace, each in a process of its own:
// only one waits for Codex at a time, a reply another reader took isn't delivered
// twice, and a cancelled call puts back only what it moved. Takes about 20
// seconds.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const binDir = resolve(process.argv[2] ?? join(import.meta.dirname, "..", "src", "WAT321_MCP_SERVER", "bin"));
const home = mkdtempSync(join(tmpdir(), "wat321-wait-claim-"));
const WS = "claimws";
const EH = join(home, ".wat321", "epic-handshake");
for (const dir of ["inbox/codex", "inbox/claude", "sent/claude"]) {
  mkdirSync(join(EH, ...dir.split("/"), WS), { recursive: true });
}
const env = { ...process.env, USERPROFILE: home, HOME: home, WAT321_WORKSPACE_ID: WS };

let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
}

/** The prelude every child runs: the runtime's modules, loaded with the
 * throwaway home already in its environment. */
const PRELUDE = `
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  import { hostname } from "node:os";
  import { basename, dirname, join } from "node:path";
  import { pathToFileURL } from "node:url";
  const [binDir, ...rest] = process.argv.slice(1);
  const load = (rel) => import(pathToFileURL(join(binDir, rel)).href);
  const ws = await load("codex/waitStatus.mjs");
  const mb = await load("codex/mailbox.mjs");
  const paths = await load("epicHandshakePaths.mjs");
  const SIDECAR = paths.WAIT_STATUS_PATH;
  const sidecarOf = (envelopeId, pid) => JSON.stringify({ envelopeId, workspaceHash: paths.WORKSPACE_HASH, target: "codex", timeoutSec: 600, startedAt: Date.now(), mode: "sync", pid, host: hostname() });
  /** What the build does when a blocking call decides to wait. */
  function takeWait(id) {
    if (typeof ws.takeWaitStatus === "function") return ws.takeWaitStatus(id, 60, "sync") === null;
    if (ws.inFlightNudge() !== null) return false;
    fs.writeFileSync(join(paths.INBOX_CODEX_DIR, id + ".md"), "prompt");
    ws.writeWaitStatus(id, 60, "sync");
    return true;
  }
`;

function runChild(body, args = []) {
  return new Promise((resolveRun) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", PRELUDE + body, binDir, ...args], { env });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", () => resolveRun({ out, err }));
  });
}
const exitedPid = () => spawnSync(process.execPath, ["-e", ""]).pid;
const asides = () => readdirSync(EH).filter((n) => n.startsWith(`wait-status.${WS}.json.`));
function resetMailbox() {
  rmSync(join(EH, `wait-status.${WS}.json`), { force: true });
  for (const n of asides()) rmSync(join(EH, n), { force: true });
  for (const dir of ["inbox/codex", "inbox/claude", "sent/claude"]) {
    const d = join(EH, ...dir.split("/"), WS);
    for (const n of readdirSync(d)) rmSync(join(d, n), { force: true });
  }
}

async function race() {
  const racer = `
    const { randomUUID } = await import("node:crypto");
    const id = randomUUID();
    while (Date.now() < Number(rest[0])) {}
    const won = takeWait(id);
    if (won && typeof ws.takeWaitStatus === "function") fs.writeFileSync(join(paths.INBOX_CODEX_DIR, id + ".md"), "prompt");
    process.stdout.write(won ? "1" : "0");
    setTimeout(() => {}, 1500);
  `;
  const ROUNDS = 8;
  const RACERS = 6;
  const winners = [];
  for (let round = 0; round < ROUNDS; round++) {
    resetMailbox();
    const startAt = Date.now() + 900;
    const results = await Promise.all(Array.from({ length: RACERS }, () => runChild(racer, [String(startAt)])));
    winners.push(results.filter((r) => r.out === "1").length);
    const errors = results.filter((r) => r.err.trim().length > 0);
    if (errors.length > 0) console.log(`      racer stderr: ${errors[0].err.trim().split("\n")[0]}`);
  }
  check(`${RACERS} servers racing for one workspace's wait, ${ROUNDS} rounds: one wait each`, winners.every((w) => w === 1), `waits per round: ${winners.join(" ")}`);
  check("no moved sidecar is left behind", asides().length === 0, asides().join(","));
}

async function giveBack() {
  resetMailbox();
  const body = `
    fs.writeFileSync(SIDECAR, sidecarOf("ended-wait", Number(rest[0])));
    const realRename = fs.renameSync;
    let planted = false;
    fs.renameSync = function (from, to) {
      if (!planted) {
        planted = true;
        fs.unlinkSync(SIDECAR);
        fs.writeFileSync(SIDECAR, sidecarOf("other-session", process.ppid));
      }
      return realRename.call(fs, from, to);
    };
    syncBuiltinESMExports();
    const took = takeWait("this-session");
    fs.renameSync = realRename;
    syncBuiltinESMExports();
    const now = JSON.parse(fs.readFileSync(SIDECAR, "utf8")).envelopeId;
    process.stdout.write(JSON.stringify({ took, now, interleaved: planted }));
  `;
  const { out, err } = await runChild(body, [String(exitedPid())]);
  let r = {};
  try {
    r = JSON.parse(out);
  } catch {
    check("the give-back child ran", false, err.trim().split("\n").slice(0, 3).join(" | "));
    return;
  }
  check("the interleave ran", r.interleaved === true, out);
  check("a session that judged a sidecar ended stays out once another took the wait", r.took === false, out);
  check("and the other session's sidecar is still in place", r.now === "other-session", out);
  check("and nothing is left beside it", asides().length === 0, asides().join(","));
}

async function goneReply() {
  resetMailbox();
  const body = `
    const res = mb.consumeReplyAndFormat({ filename: "not-there.md", body: "BODY-TAKEN-ELSEWHERE", fields: {} }, "");
    process.stdout.write(JSON.stringify(res));
  `;
  const { out } = await runChild(body);
  check("a waited reply another reader took is not delivered a second time", !out.includes("BODY-TAKEN-ELSEWHERE") && /another reader took/.test(out), out.slice(0, 200));
}

async function restoreOwnOnly() {
  resetMailbox();
  const body = `
    const name = "locked-reply.md";
    const src = join(paths.INBOX_CLAUDE_DIR, name);
    fs.writeFileSync(src, "---\\nid: x\\nchain_id: p\\nreply_to: p\\n---\\n\\nbody\\n");
    const realRename = fs.renameSync;
    fs.renameSync = function (from, to) {
      if (from === src) { const e = new Error("EPERM: locked"); e.code = "EPERM"; throw e; }
      return realRename.call(fs, from, to);
    };
    syncBuiltinESMExports();
    const taken = mb.consumeLateReplyFiles([{ filename: name, sourcePath: src, body: "body", createdAt: "", dispatchId: "p" }]);
    fs.renameSync = realRename;
    syncBuiltinESMExports();
    // another reader archives it, then this call is cancelled
    realRename.call(fs, src, join(paths.SENT_CLAUDE_DIR, name));
    mb.restoreLateReplyFiles(taken);
    process.stdout.write(JSON.stringify({ taken: taken.length, backInInbox: fs.existsSync(src) }));
  `;
  const { out, err } = await runChild(body);
  let r = {};
  try {
    r = JSON.parse(out);
  } catch {
    check("the restore child ran", false, err.trim().split("\n").slice(0, 3).join(" | "));
    return;
  }
  check("a reply whose move failed is still handed over", r.taken === 1, out);
  check("a cancelled call does not put back a reply another reader archived", r.backInInbox === false, out);
}

try {
  await race();
  await giveBack();
  await goneReply();
  await restoreOwnOnly();
} catch (err) {
  failed++;
  console.log(`FAIL  the test itself threw: ${err?.stack || err}`);
} finally {
  rmSync(home, { recursive: true, force: true });
}
console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
