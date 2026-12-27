// Claude Code's side of a session on disk: the process file and the transcript, in the shape it writes them.
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { home, workspace } from "./extensionHost.mjs";

const CLAUDE_HOME = join(home, ".claude");
export const line = (entry) => `${JSON.stringify(entry)}\n`;
const at = (ms) => new Date(ms).toISOString();

export const prompt = (text, when = Date.now(), cwd = workspace) =>
  line({ type: "user", timestamp: at(when), cwd, message: { role: "user", content: text } });

/** An answer. `used` is what it leaves in the context, and `written` how much of that is new in the cache. */
export const answer = (text, when = Date.now(), { used = 1_060, written = 0, model = "claude-opus-5", stop = "end_turn", content, id } = {}) =>
  line({
    type: "assistant",
    timestamp: at(when),
    cwd: workspace,
    message: {
      id,
      model,
      stop_reason: stop,
      usage: {
        input_tokens: used === 0 ? 0 : 10,
        cache_creation_input_tokens: written,
        cache_read_input_tokens: Math.max(0, used - written - 60),
        output_tokens: used === 0 ? 0 : 50,
      },
      content: content ?? [{ type: "text", text }],
    },
  });

/** What Claude Code writes at the end of a compaction: the mark, the summary, and `attached` bytes of files. */
export const compaction = (when = Date.now(), { trigger = "auto", attached = 0 } = {}) =>
  line({ type: "system", subtype: "compact_boundary", timestamp: at(when), compactMetadata: { trigger, durationMs: 90_000 } }) +
  line({ type: "user", isCompactSummary: true, timestamp: at(when - 5), cwd: workspace, message: { role: "user", content: "This session is being continued from a previous conversation" } }) +
  Array.from({ length: Math.ceil(attached / 50_000) }, () => line({ type: "attachment", timestamp: at(when), text: "x".repeat(50_000) })).join("");

/** Forgets every session and setting. */
export function freshClaudeHome() {
  rmSync(CLAUDE_HOME, { recursive: true, force: true });
  for (const folder of ["sessions", "projects"]) mkdirSync(join(CLAUDE_HOME, folder), { recursive: true });
}

/** Starts a session: its process file, and the path its transcript will have. `as` names the process, for one
 * that goes on with another session. */
export function openSession(pid, sessionId, { cwd = workspace, entrypoint = "cli", promptedAt, as = sessionId } = {}) {
  const processFile = join(CLAUDE_HOME, "sessions", `${as}.json`);
  writeFileSync(processFile, JSON.stringify({ pid, sessionId, cwd, entrypoint: entrypoint ?? undefined, startedAt: Date.now(), promptedAt }));
  const transcript = join(CLAUDE_HOME, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
  mkdirSync(dirname(transcript), { recursive: true });
  return { processFile, transcript };
}

export const claudeSettings = (settings) => writeFileSync(join(CLAUDE_HOME, "settings.json"), JSON.stringify(settings));
export const setFileTime = (path, ms) => utimesSync(path, new Date(ms), new Date(ms));
