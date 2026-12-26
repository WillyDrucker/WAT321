// 20,000 random groups of sessions through the ranking. The pick must not depend
// on the order they're listed in, must hold still while sessions only write, and
// must always be the best one.
const path = require("node:path"), { spawnSync } = require("node:child_process");
const { rankActiveSession } = require(path.resolve(process.argv[2] ?? path.join(__dirname, "..", "out"), "WAT321_CLAUDE_SESSION_TOKENS/sessionRanking.js"));
const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
let seed = 7; const r = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = (a) => a[Math.floor(r() * a.length)];
const now = Date.now(), ws = "C:\\Dev\\Proj";
const kinds = ["user", "assistant-pending", "assistant-done", "compact-end", "interrupted", "unknown"];
const session = (i) => ({ entry: { pid: r() < 0.1 ? dead : process.pid, sessionId: `s${i}`, cwd: pick([ws, "c:/dev/proj/", `${ws}\\sub`, "C:\\Dev"]), entrypoint: pick(["claude-vscode", "cli", undefined, "claude-desktop", "sdk-cli"]), ...(r() < 0.6 ? { promptedAt: now - Math.floor(r() * 9e6) } : {}) }, transcriptPath: "", mtime: now - Math.floor(r() * 6e5), turnState: pick(kinds), completedTurnAt: null });
const shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const inFolder = (c) => c.entry.cwd.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase() === "c:/dev/proj";
const app = (c) => [undefined, "claude-vscode", "cli"].includes(c.entry.entrypoint);
const key = (c) => [c.entry.pid === dead ? 0 : 1, inFolder(c) ? 1 : 0, app(c) ? 1 : 0, c.entry.promptedAt ?? 0];
const over = (a, b) => { for (let i = 0; i < 4; i++) if (key(a)[i] !== key(b)[i]) return key(a)[i] > key(b)[i]; return false; };
let order = 0, best = 0, moved = 0, typedGroups = 0;
for (let g = 0; g < 20000; g++) {
  const group = Array.from({ length: 1 + Math.floor(r() * 7) }, (_, i) => session(i));
  const p = rankActiveSession(group, ws, now);
  if (rankActiveSession(shuffle(group), ws, now) !== p) order++;
  if (group.some((c) => over(c, p))) best++;
  if (p.entry.promptedAt === undefined) continue;
  typedGroups++;
  for (const c of group) { c.mtime = now - Math.floor(r() * 5000); c.turnState = pick(kinds); }
  if (rankActiveSession(group, ws, now) !== p) moved++;
}
console.log(`20000 groups: ${order} changed with listing order, ${best} beaten by a better session, ${moved} of ${typedGroups} moved when sessions only wrote`);
const empty = rankActiveSession([], ws, now) === null, folderless = rankActiveSession([session(1)], "", now) !== null;
console.log(`no session gives none: ${empty}, a window with no folder follows one: ${folderless}`);
process.exit(order + best + moved === 0 && empty && folderless ? 0 : 1);
