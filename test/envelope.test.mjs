// The files prompts and replies travel in. Servers and windows of other versions read them too.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { COMPACT_INTENT, parseEnvelope, replyTo, serializeEnvelope } from "../out/engine/mailbox/envelope.js";

const prompt = (target, more = {}) => ({
  id: "p-1", kind: "outbound", target, createdAt: "2026-01-01T00:00:00.000Z", body: "what is\n---\nthis?", ...more,
});
/** Reads an envelope back, without what isn't set. */
const roundTrip = (envelope) => {
  const read = parseEnvelope(serializeEnvelope(envelope));
  return JSON.parse(JSON.stringify(read));
};
const headOf = (envelope) => serializeEnvelope(envelope).split("\n---\n")[0].split("\n").slice(1);

describe("an envelope reads back as it was written", () => {
  const odd = ["Big: Pickle #1", " spaced ", "null", '"quoted"', "C:\\Dev\\a", "two\nlines"];

  test("a prompt and a reply of a route, whatever is in them", () => {
    for (const alias of odd) {
      const sent = prompt("opencode", { alias, sessionAlias: "S1: odd", instanceId: "zen/x", promptPreview: alias, waitMode: "fire-and-forget" });
      assert.deepEqual(roundTrip(sent), { ...sent, error: false });
      const { id, createdAt, ...reply } = roundTrip(replyTo(sent, { body: "it is", error: true }));
      assert.ok(id !== sent.id && createdAt > sent.createdAt);
      assert.deepEqual(reply, { kind: "inbound", target: "opencode", body: "it is", alias, replyToId: "p-1", error: true });
    }
  });

  test("a prompt and a reply of Codex", () => {
    const sent = prompt("codex", { workspacePath: "C:\\Dev\\x", intent: COMPACT_INTENT, waitMode: "adaptive" });
    assert.deepEqual(roundTrip(sent), { ...sent, error: false });
    for (const error of [false, true]) {
      const reply = roundTrip(replyTo(sent, { body: "done", error }));
      assert.deepEqual([reply.kind, reply.target, reply.replyToId, reply.error], ["inbound", "codex", "p-1", error]);
    }
  });
});

test("Codex's mail has every key that older windows ask for", () => {
  const keys = headOf(prompt("codex")).map((line) => line.split(":")[0]);
  const REQUIRED = ["id", "chain_id", "iteration", "source", "target", "source_session_fp", "priority", "intent", "workspace_path", "created_at"];
  assert.deepEqual(REQUIRED.filter((key) => !keys.includes(key)), []);
  // Older servers find a reply by either of these.
  const reply = headOf(replyTo(prompt("codex"), { body: "x", error: true }));
  for (const line of ["chain_id: p-1", "reply_to: p-1", "source: codex", "target: claude", "intent: blocker"]) assert.ok(reply.includes(line), line);
});

test("mail of other versions is read, with Windows line ends too", () => {
  const written = ["---", "id: r-1", "chain_id: p-9", "iteration: 1", "source: codex", "target: claude", "source_session_fp: x", "priority: normal", "intent: blocker", "workspace_path: C:\\Dev\\x", "created_at: 2026-01-01T00:00:00.000Z", "reply_to: null", "---", "", "body", ""];
  for (const end of ["\n", "\r\n"]) {
    const read = parseEnvelope(written.join(end));
    assert.deepEqual([read.workspacePath, read.replyToId, read.error, read.body], ["C:\\Dev\\x", undefined, true, "body"]);
  }
});

test("what is no envelope isn't taken for one", () => {
  const head = (lines) => ["---", ...lines, "---", "", "body"].join("\n");
  for (const raw of ["", "text", "---\nid: x", head(["id: x", "target: codex"]), head(["id: x", "created_at: y", "target: gemini"]), head(["id: x", "created_at: y", "source: claude", "target: gemini"])]) {
    assert.equal(parseEnvelope(raw), null, raw);
  }
});
