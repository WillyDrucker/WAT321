import { randomUUID } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./atomicWrite.mjs";
import { escapeYaml, parseEnvelope } from "./envelopeText.mjs";
import { errorResult, textResult } from "./mcpResults.mjs";
import { bridgeStateDir, ensureDir } from "./wat321Paths.mjs";

/**
 * The fire-and-forget mailbox for the opencode and local targets, under
 * `<bridgeStateDir>/{dispatch,inbox,sent}/<target>/`. This runtime
 * writes a prompt envelope to `dispatch/` and returns at once. The
 * extension host runs it and writes the reply to `inbox/`, where
 * `wat321_bridge()` drains it into `sent/`. The run happens there and
 * not here because this process ends with its Claude session, which
 * would abort any call it was making.
 */

const NON_CODEX_TARGETS = ["opencode", "local"];

function dispatchDir(target) {
  return join(bridgeStateDir(), "dispatch", target);
}

function inboxDir(target) {
  return join(bridgeStateDir(), "inbox", target);
}

function sentDir(target) {
  return join(bridgeStateDir(), "sent", target);
}

function idOf(filename) {
  return filename.replace(/\.md$/, "");
}

function oneLine(text, max) {
  const flat = text.replace(/\n/g, " ");
  return flat.length > max ? `${flat.slice(0, max)}...` : flat;
}

/** Prompt envelope text. The keys MUST stay in step with the parser in
 * `src/engine/inbox/envelope.ts`: the extension host reads every
 * envelope written here, and a key renamed on one side alone strands
 * envelopes with no error. `session_alias` is the caller's `session`
 * argument, which pins the dispatch to that session, and `instance_id`
 * the route its alias resolved to, which a new session starts on. */
function serializeOutbound({ id, target, alias, prompt, sessionAlias, instanceId }) {
  const lines = ["---"];
  lines.push(`id: ${id}`);
  lines.push("kind: outbound");
  lines.push(`target: ${target}`);
  lines.push(`created_at: ${new Date().toISOString()}`);
  if (alias) lines.push(`alias: ${escapeYaml(alias)}`);
  lines.push("wait_mode: fire-and-forget");
  if (sessionAlias) lines.push(`session_alias: ${escapeYaml(sessionAlias)}`);
  if (instanceId) lines.push(`instance_id: ${escapeYaml(instanceId)}`);
  lines.push(`prompt_preview: ${escapeYaml(oneLine(prompt, 200))}`);
  lines.push("---", "", prompt, "");
  return lines.join("\n");
}

/** Queue a prompt for the extension host and return the fire-and-forget
 * confirmation at once. `routeNote` is appended when the session the
 * prompt will run in is bound to another route than the caller named. */
export function dispatchFireAndForget(target, args, routeNote = "") {
  if (!NON_CODEX_TARGETS.includes(target)) {
    throw new Error(`fire-and-forget expects a non-Codex target, got '${target}'`);
  }
  const id = randomUUID();
  const prompt = typeof args?.prompt === "string" ? args.prompt : "";
  const alias =
    typeof args?.alias === "string" && args.alias.length > 0 ? args.alias : target;
  const sessionAlias =
    typeof args?.session === "string" && args.session.length > 0
      ? args.session
      : null;
  const instanceId =
    typeof args?.instance_id === "string" && args.instance_id.length > 0
      ? args.instance_id
      : null;

  try {
    writeFileAtomic(
      join(dispatchDir(target), `${id}.md`),
      serializeOutbound({ id, target, alias, prompt, sessionAlias, instanceId })
    );
  } catch (err) {
    return errorResult(
      `Fire-and-forget dispatch could not be queued: ${err?.message || String(err)}. The bridge inbox directory may be unwritable. No reply will land, so reissue when the filesystem is healthy.`
    );
  }

  return textResult(
    `Fire-and-forget dispatch to ${alias} (target=${target}) accepted. Dispatch id: ${id}. ` +
      `The MCP tool returned immediately as intended - no wait attempted, no timeout. The extension-side dispatcher will run the call on its own schedule, and the reply lands in the bridge inbox when complete and is retrievable with \`wat321_bridge()\`. If VS Code is closed before the dispatch completes, a synthetic "cancelled by shutdown" envelope will land in its place so the outcome is always visible.\n\n` +
      "What to do next:\n" +
      "1. Return control to the user right now. Do not say \"still working\", do not offer to poll, do not call this tool again for this prompt.\n" +
      "2. When the user asks for the reply, retrieve it with `wat321_bridge()`.\n" +
      "3. Never read inbox files directly with Read or cat - that desyncs the bridge and the next consume will double-inject.\n\n" +
      `Dispatch summary: prompt="${oneLine(prompt, 80)}".` +
      (routeNote.length > 0 ? `\n\n${routeNote}` : "")
  );
}

function listMarkdown(dir) {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
}

/** Every readable envelope in `dir`. A file that is not an envelope
 * comes back with its whole text as the body. */
function readEnvelopes(dir) {
  const envelopes = [];
  for (const filename of listMarkdown(dir)) {
    const path = join(dir, filename);
    let raw;
    try {
      raw = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    const parsed = parseEnvelope(raw) ?? { fields: {}, body: raw.trim() };
    envelopes.push({ filename, path, ...parsed });
  }
  return envelopes;
}

/** Drain the replies waiting for every non-Codex target into `sent/`,
 * or only the one `replyId` names, by its own id or by the id of the
 * dispatch it answers. Returns the formatted text, empty when nothing
 * was drained, and then `pendingIds` lists the replies that stayed. A
 * reply another session moved first is left to that session. */
export function drainNonCodexReplies(replyId) {
  const blocks = [];
  const pendingIds = [];
  for (const target of NON_CODEX_TARGETS) {
    for (const reply of readEnvelopes(inboxDir(target))) {
      const id = idOf(reply.filename);
      const dispatchId = reply.fields.reply_to_id ?? null;
      if (replyId !== null && id !== replyId && dispatchId !== replyId) {
        pendingIds.push(id);
        continue;
      }
      try {
        ensureDir(sentDir(target));
        renameSync(reply.path, join(sentDir(target), reply.filename));
      } catch {
        // Gone means another session drained it. Still there means the
        // move failed, and the reply is delivered all the same.
        if (!existsSync(reply.path)) continue;
      }
      const from = reply.fields.alias || target;
      const dispatch = dispatchId ? `, dispatch ${dispatchId}` : "";
      blocks.push(
        `[Reply from ${from} (${target})${dispatch}, originally sent ${reply.fields.created_at || "earlier"}]\n${reply.body}`
      );
    }
  }
  if (blocks.length === 0) return { text: "", pendingIds };
  return { text: blocks.join("\n\n---\n\n"), pendingIds: [] };
}

/** The fire-and-forget dispatches the extension host has not finished,
 * oldest first, each with its id, target, alias, prompt preview, and
 * age. */
export function inFlightNonCodexSummary() {
  const inFlight = [];
  for (const target of NON_CODEX_TARGETS) {
    for (const prompt of readEnvelopes(dispatchDir(target))) {
      let mtimeMs;
      try {
        mtimeMs = statSync(prompt.path).mtimeMs;
      } catch {
        continue;
      }
      inFlight.push({
        id: idOf(prompt.filename),
        target,
        alias: prompt.fields.alias ?? null,
        promptPreview: prompt.fields.prompt_preview ?? null,
        ageSec: Math.max(0, Math.floor((Date.now() - mtimeMs) / 1000)),
      });
    }
  }
  inFlight.sort((a, b) => b.ageSec - a.ageSec);
  return inFlight;
}

/** Backs `bridge://inbox/{target}`. A read-only peek: nothing moves. */
export function listNonCodexInboxResource(target) {
  if (!NON_CODEX_TARGETS.includes(target)) return { inbox: [] };
  const dir = inboxDir(target);
  return {
    inbox: listMarkdown(dir).map((f) => {
      let completedAt = null;
      try {
        completedAt = new Date(statSync(join(dir, f)).mtimeMs).toISOString();
      } catch {
        completedAt = null;
      }
      return { id: idOf(f), target, completedAt };
    }),
  };
}
