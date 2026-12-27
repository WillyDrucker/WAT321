// A window on a project with Claude sessions in it, which a test opens, types into and closes. Every time is
// in seconds ago.
import { home } from "./extensionHost.mjs";
import { answer, freshClaudeHome, openSession, prompt, setFileTime } from "./claudeSessions.mjs";
import { openSessionWidget } from "./sessionWidget.mjs";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const ago = (seconds) => Date.now() - seconds * 1000;
const TOOL = [{ type: "tool_use", id: "t", name: "Bash", input: {} }];
const RESULT = [{ type: "tool_result", tool_use_id: "t", content: "x" }];

export class ClaudeWindow {
  /** `folder` is the project's, or "" for a window without one. */
  constructor(name, { folder = join(home, "work", name) } = {}) {
    freshClaudeHome();
    if (folder !== "") mkdirSync(folder, { recursive: true });
    this.folder = folder;
    this.sessions = {};
  }
  /** Shows it. What's called before is there already when the window opens. */
  open(t) {
    Object.assign(this, openSessionWidget(t, "claude", this.folder));
    return this;
  }
  /** Starts Claude Code with this session, or notes that the user typed into it. */
  start(id, { app = "claude-vscode", at = this.folder, typed, pid = process.pid, as = id } = {}) {
    mkdirSync(at, { recursive: true });
    const { transcript, processFile } = openSession(pid, id, { cwd: at, entrypoint: app, promptedAt: typed === undefined ? undefined : ago(typed), as });
    this.sessions[id] = { at, transcript, processFile };
    return this;
  }
  exit(id) {
    rmSync(this.sessions[id].processFile);
    return this;
  }
  write(id, seconds, line) {
    const { transcript } = this.sessions[id];
    appendFileSync(transcript, line);
    setFileTime(transcript, ago(seconds));
    return this;
  }
  prompt(id, seconds = 0, text = `title of ${id}`) {
    return this.write(id, seconds, prompt(text, ago(seconds), this.sessions[id].at));
  }
  result(id, seconds = 0) {
    return this.prompt(id, seconds, RESULT);
  }
  tool(id, used, seconds = 0) {
    return this.write(id, seconds, answer("", ago(seconds), { used, stop: "tool_use", content: TOOL }));
  }
  reply(id, used, seconds = 0, more = {}) {
    return this.write(id, seconds, answer("done", ago(seconds), { used, ...more }));
  }
  toasted(id) {
    return this.toasts.filter((toast) => toast.sessionId === id).length;
  }
  /** Both work, and at each look one waits for a tool and the other has just had a result. Says who's followed
   * at the end, and how often that changed. */
  bothBusy(a, b) {
    const seen = Array.from({ length: 12 }, (_, i) => {
      if (i % 2 === 1) this.tool(a, 100_000 + i).result(b);
      else this.result(a).tool(b, 300_000 + i);
      return this.look().id;
    });
    return { last: seen.at(-1), moves: seen.filter((id, i) => i > 0 && id !== seen[i - 1]).length };
  }
}
