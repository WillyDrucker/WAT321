import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { BridgeTarget, BridgeWaitMode } from "../bridgeTypes";

/**
 * The envelope every bridge prompt and reply travels in: YAML
 * frontmatter over a markdown body, serialized here with no dependency.
 * OpenCode and local traffic is written in this shape. The Codex
 * mailbox is written in the Epic Handshake agent dialect, where
 * `target` names the agent a message heads to, and `parseEnvelope`
 * folds that dialect onto this shape so one reader serves every inbox.
 */

type EnvelopeKind = "outbound" | "inbound";

export interface Envelope {
  /** UUID for this envelope. Filename is `<id>.md`. */
  id: string;
  /** `outbound` is a prompt heading to a backend, `inbound` the reply
   * coming back. */
  kind: EnvelopeKind;
  /** Backend that ultimately handles (outbound) or produced (inbound)
   * the message. */
  target: BridgeTarget;
  /** ISO 8601 wall-clock stamp at write time. */
  createdAt: string;
  /** Markdown body. For outbound, the user prompt. For inbound, the
   * backend's response. */
  body: string;

  /** The workspace the dispatch came from. */
  workspacePath?: string;

  /** The route's display name, such as "Codex" or "Big Pickle". */
  alias?: string;

  /** The wait mode this call resolved, which wins over the sticky
   * flag. */
  waitMode?: BridgeWaitMode;

  /** The session the caller named, such as "S2". It pins a
   * fire-and-forget dispatch to that session instead of the active
   * one. */
  sessionAlias?: string;

  /** Outbound only: the id of the route the caller's alias resolved
   * to. A session the dispatch has to create starts on it. */
  instanceId?: string;

  /** Inbound only: the id of the prompt this answers. */
  replyToId?: string;

  /** Outbound only: the prompt's first line, cut short by the writer. */
  promptPreview?: string;

  /** Inbound only: true when the dispatch failed, with the message in
   * the body. */
  error?: boolean;

  /** Agent dialect only: what the message is for, such as `blocker`. */
  intent?: string;
}

/** Quote a value the parser below would not hand back as written.
 * Mirrors `escapeYaml` in `WAT321_MCP_SERVER/bin/envelopeText.mjs`. */
function esc(v: string): string {
  if (/[:#\n\r]/.test(v) || v !== v.trim() || v === "null" || v.startsWith('"')) {
    return JSON.stringify(v);
  }
  return v;
}

export function serializeEnvelope(env: Envelope): string {
  const lines: string[] = ["---"];
  lines.push(`id: ${env.id}`);
  lines.push(`kind: ${env.kind}`);
  lines.push(`target: ${env.target}`);
  lines.push(`created_at: ${env.createdAt}`);
  if (env.workspacePath) lines.push(`workspace_path: ${esc(env.workspacePath)}`);
  if (env.alias) lines.push(`alias: ${esc(env.alias)}`);
  if (env.waitMode) lines.push(`wait_mode: ${env.waitMode}`);
  if (env.sessionAlias) lines.push(`session_alias: ${env.sessionAlias}`);
  if (env.instanceId) lines.push(`instance_id: ${esc(env.instanceId)}`);
  if (env.replyToId) lines.push(`reply_to_id: ${env.replyToId}`);
  if (env.promptPreview) {
    lines.push(`prompt_preview: ${esc(env.promptPreview)}`);
  }
  if (env.error === true) lines.push(`error: true`);
  if (env.intent) lines.push(`intent: ${env.intent}`);

  lines.push("---", "");
  lines.push(env.body);
  lines.push("");
  return lines.join("\n");
}

export function parseEnvelope(raw: string): Envelope | null {
  if (!raw.startsWith("---")) return null;
  const sep = raw.indexOf("\n---", 3);
  if (sep === -1) return null;
  const frontmatter = raw.slice(3, sep).trim();
  const body = raw.slice(sep + 4).replace(/^\s*\n/, "").trimEnd();

  const fields: Record<string, string | null> = {};
  for (const line of frontmatter.split("\n")) {
    const m = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    let val: string | null = m[2].trim();
    if (val === "null") val = null;
    else if (val.startsWith('"')) {
      try {
        val = JSON.parse(val);
      } catch {
        // keep raw
      }
    }
    fields[key] = val;
  }

  if (!fields.id) return null;
  if (!fields.target) return null;
  if (!fields.created_at) return null;

  const rawWaitMode = fields.wait_mode;
  const waitMode: BridgeWaitMode | undefined =
    rawWaitMode === "standard" ||
    rawWaitMode === "adaptive" ||
    rawWaitMode === "fire-and-forget"
      ? rawWaitMode
      : undefined;

  // Two dialects share this frontmatter. The engine dialect names the
  // backend in `target` and always writes `kind`. The agent dialect
  // (`WAT321_MCP_SERVER/bin/codex/envelope.mjs`) writes no `kind`,
  // carries `source`, and names an agent in `target`. All of it is
  // Codex traffic, so it folds onto this shape with `kind` read off
  // which agent the message heads to and `reply_to` as the reply id.
  const rawTarget = fields.target;
  let kind: EnvelopeKind = "inbound";
  let target: BridgeTarget;
  const agentDialect =
    fields.kind === undefined &&
    fields.source !== undefined &&
    (rawTarget === "claude" || rawTarget === "codex");
  if (agentDialect) {
    target = "codex";
    kind = rawTarget === "claude" ? "inbound" : "outbound";
  } else if (
    rawTarget === "codex" ||
    rawTarget === "opencode" ||
    rawTarget === "local"
  ) {
    target = rawTarget;
    if (fields.kind === "outbound" || fields.kind === "inbound") {
      kind = fields.kind;
    }
  } else {
    return null;
  }

  return {
    id: fields.id,
    kind,
    target,
    createdAt: fields.created_at,
    body,
    workspacePath: fields.workspace_path || undefined,
    alias: fields.alias || undefined,
    waitMode,
    sessionAlias: fields.session_alias || undefined,
    instanceId: fields.instance_id || undefined,
    replyToId: fields.reply_to_id || fields.reply_to || undefined,
    promptPreview: fields.prompt_preview || undefined,
    error: fields.error === "true",
    intent: fields.intent || undefined,
  };
}

export function readEnvelope(path: string): Envelope | null {
  try {
    const raw = readFileSync(path, "utf8");
    return parseEnvelope(raw);
  } catch {
    return null;
  }
}

/** The envelope for a reply. `replyToId` is the id of the prompt it
 * answers, which the drain matches a `reply_id` against. */
export function buildInboundEnvelope(input: {
  target: BridgeTarget;
  body: string;
  replyToId?: string;
  workspacePath?: string;
  alias?: string;
  error?: boolean;
}): Envelope {
  return {
    id: randomUUID(),
    kind: "inbound",
    target: input.target,
    createdAt: new Date().toISOString(),
    body: input.body,
    workspacePath: input.workspacePath,
    alias: input.alias,
    replyToId: input.replyToId,
    error: input.error === true ? true : undefined,
  };
}
