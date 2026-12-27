// A session file that can't be read for a moment, as while Windows holds it, is read again at the next
// poll. It may not grow for a while, and until then the widget would wait for nothing.
import { home, workspace } from "./support/extensionHost.mjs";
import { answer, freshClaudeHome, openSession, prompt } from "./support/claudeSessions.mjs";
import { event, sessionMeta } from "./support/rollout.mjs";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

const load = createRequire(import.meta.url);
const readers = load("../out/engine/fs/fileReaders.js");
const { ClaudeSessionTokenService } = load("../out/sessionTokens/claude/claudeSessionTokenService.js");
const { CodexSessionTokenService } = load("../out/sessionTokens/codex/codexSessionTokenService.js");

const codexTokens = (used) =>
  event("task_started") + event("token_count", { info: { last_token_usage: { input_tokens: used, output_tokens: 0, total_tokens: used }, model_context_window: 200_000 } });
const files = {
  Claude: () => {
    freshClaudeHome();
    const { transcript: path } = openSession(process.pid, "a");
    writeFileSync(path, prompt("q") + answer("a", Date.now(), { used: 1_000 }));
    return { path, more: answer("b", Date.now(), { used: 2_000 }), service: new ClaudeSessionTokenService(workspace) };
  },
  Codex: () => {
    const day = join(home, ".codex", "sessions", "2026", "06", "15");
    mkdirSync(day, { recursive: true });
    const path = join(day, "rollout-2026-06-15T00-00-00-0199aaaa-0000-7000-8000-000000000001.jsonl");
    writeFileSync(path, sessionMeta({ cwd: workspace }) + codexTokens(1_000));
    return { path, more: codexTokens(2_000), service: new CodexSessionTokenService(workspace) };
  },
};

for (const [provider, open] of Object.entries(files)) {
  test(`${provider}: a failed read is made up for at the next poll`, (t) => {
    const { path, more, service } = open();
    t.after(() => service.dispose());
    const used = () => service.getState().session?.contextUsed;
    service.poll();
    assert.equal(used(), 1_000);
    appendFileSync(path, more);
    const read = t.mock.method(readers, "readNewTail", () => null);
    service.poll();
    assert.ok(read.mock.callCount() > 0);
    read.mock.restore();
    service.poll();
    assert.equal(used(), 2_000);
  });
}
