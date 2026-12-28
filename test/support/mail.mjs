// A workspace's bridge mail for one backend: leaves prompts and replies in it, and reads what came back.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { parseEnvelope, replyTo, serializeEnvelope } from "../../out/engine/mailbox/envelope.js";
import { mailFolders } from "../../out/engine/mailbox/mailFolders.js";
import { workspaceHash } from "../../out/engine/workspaceHash.js";

export function mailOf(target, workspacePath) {
  const folders = mailFolders(target, workspaceHash(workspacePath));
  const names = (dir) => (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".md")) : []);
  const put = (dir, envelope, ageMs) => {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${envelope.id}.md`);
    writeFileSync(path, typeof envelope.raw === "string" ? envelope.raw : serializeEnvelope(envelope));
    const at = new Date(Date.now() - ageMs);
    utimesSync(path, at, at);
    return path;
  };
  const prompt = (more) => ({ id: randomUUID(), kind: "outbound", target, createdAt: new Date().toISOString(), body: "do it", ...more });
  return {
    folders,
    leavePrompt({ ageMs = 0, ...more } = {}) {
      const envelope = prompt(more);
      return { id: envelope.id, path: put(folders.prompts, envelope, ageMs) };
    },
    /** `to` is the id of the prompt it answers. */
    leaveReply({ to = randomUUID(), ageMs = 30_000, ...result } = {}) {
      const reply = replyTo(prompt({ id: to, alias: result.alias }), { body: "the answer", ...result });
      return { id: reply.id, path: put(folders.replies, reply, ageMs), deliveredPath: join(folders.delivered, `${reply.id}.md`) };
    },
    /** The replies to a prompt. */
    repliesTo: (id) =>
      names(folders.replies)
        .map((name) => parseEnvelope(readFileSync(join(folders.replies, name), "utf8")))
        .filter((reply) => reply.replyToId === id),
    prompts: () => names(folders.prompts),
    replies: () => names(folders.replies),
    delivered: () => names(folders.delivered),
  };
}

/** Claims a prompt for another window, one that is running or one that has exited. */
export function claimFor(path, pid, acquiredAt = Date.now()) {
  writeFileSync(`${path}.claim`, JSON.stringify({ acquiredAt, pid, host: hostname(), owner: "another window" }));
}

/** Waits for something to become true, five seconds at most. */
export async function until(isTrue, what = String(isTrue)) {
  for (const end = Date.now() + 5_000; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) if (isTrue()) return;
  throw new Error(`never came true: ${what}`);
}
