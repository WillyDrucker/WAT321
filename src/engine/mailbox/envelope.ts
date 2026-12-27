import { randomUUID } from "node:crypto";
import type { BridgeTarget, BridgeWaitMode } from "../bridgeTypes";

/**
 * The file a prompt or its reply travels in: `key: value` lines between two `---`, then the text.
 * Codex's mail uses other keys than OpenCode's and the local model's, and here both become one shape.
 *
 * FRICTION: servers and windows of other versions read and write the same files. A key can come, and
 * none may go or change its meaning.
 */

export interface Envelope {
  id: string;
  /** `outbound` is a prompt on its way to a backend, `inbound` its reply. */
  kind: "outbound" | "inbound";
  target: BridgeTarget;
  createdAt: string;
  body: string;
  workspacePath?: string;
  /** The route's name, such as "Big Pickle". */
  alias?: string;

  /** Of a prompt: how its caller waits. */
  waitMode?: BridgeWaitMode;
  /** Of a prompt: `COMPACT_INTENT` when it asks for that and not for an answer. */
  intent?: string;
  /** Of a prompt: the session its caller named, such as "S2". */
  sessionAlias?: string;
  /** Of a prompt: the route a session made for it starts on. */
  instanceId?: string;
  /** Of a prompt: its first line, cut short. */
  promptPreview?: string;

  /** Of a reply: the prompt it answers. */
  replyToId?: string;
  /** Of a reply: true when there's no answer, and the text says why. */
  error?: boolean;
}

/** Asks for a compaction of the Codex session. It waits its turn like a prompt. */
export const COMPACT_INTENT = "compact";

/** What a prompt came to. */
export interface PromptResult {
  body: string;
  error?: boolean;
  /** The route that answered, when it isn't the one the prompt names. */
  alias?: string;
}

/** The envelope that answers a prompt. */
export function replyTo(prompt: Envelope, result: PromptResult): Envelope {
  return {
    id: randomUUID(),
    kind: "inbound",
    target: prompt.target,
    createdAt: new Date().toISOString(),
    body: result.body,
    workspacePath: prompt.workspacePath,
    alias: result.alias ?? prompt.alias,
    replyToId: prompt.id,
    error: result.error,
  };
}

type Field = [key: string, value: string | undefined];

export function serializeEnvelope(env: Envelope): string {
  const head = (env.target === "codex" ? codexFields(env) : routeFields(env)).flatMap(([key, value]) =>
    value === undefined ? [] : [`${key}: ${quoteIfNeeded(value)}`]
  );
  return ["---", ...head, "---", "", env.body, ""].join("\n");
}

/** Codex's mail names who writes and who reads. Windows of older versions leave a prompt alone that
 * lacks the chain, the fingerprint or the priority. */
function codexFields(env: Envelope): Field[] {
  const isReply = env.kind === "inbound";
  return [
    ["id", env.id],
    ["chain_id", env.replyToId ?? env.id],
    ["iteration", isReply ? "1" : "0"],
    ["source", isReply ? "codex" : "claude"],
    ["target", isReply ? "claude" : "codex"],
    ["source_session_fp", "none"],
    ["priority", "normal"],
    ["intent", isReply ? (env.error ? "blocker" : "assessment") : (env.intent ?? "question")],
    ["workspace_path", env.workspacePath ?? ""],
    ["created_at", env.createdAt],
    ["reply_to", env.replyToId],
    ["wait_mode", env.waitMode],
  ];
}

function routeFields(env: Envelope): Field[] {
  return [
    ["id", env.id],
    ["kind", env.kind],
    ["target", env.target],
    ["created_at", env.createdAt],
    ["workspace_path", env.workspacePath],
    ["alias", env.alias],
    ["wait_mode", env.waitMode],
    ["session_alias", env.sessionAlias],
    ["instance_id", env.instanceId],
    ["prompt_preview", env.promptPreview],
    ["reply_to_id", env.replyToId],
    ["error", env.error ? "true" : undefined],
  ];
}

/** Quotes what a reader wouldn't get back as it was written. */
function quoteIfNeeded(value: string): string {
  const readsBack = !/[\n\r]/.test(value) && value === value.trim() && value !== "null" && !value.startsWith('"');
  return readsBack ? value : JSON.stringify(value);
}

export function parseEnvelope(raw: string): Envelope | null {
  const split = /^---\r?\n([\s\S]*?)\r?\n---[^\n]*(?:\n|$)([\s\S]*)$/.exec(raw);
  if (split === null) return null;
  const fields = parseFields(split[1]);
  const { id, created_at: createdAt } = fields;
  const heading = headingOf(fields);
  if (!id || !createdAt || heading === null) return null;
  return {
    id,
    createdAt,
    ...heading,
    body: split[2].replace(/^\s*\n/, "").trimEnd(),
    workspacePath: fields.workspace_path,
    alias: fields.alias,
    waitMode: waitModeOf(fields.wait_mode),
    intent: fields.intent,
    sessionAlias: fields.session_alias,
    instanceId: fields.instance_id,
    promptPreview: fields.prompt_preview,
    replyToId: fields.reply_to_id ?? fields.reply_to,
    error: fields.error === "true" || fields.intent === "blocker",
  };
}

/** The values that are there. One that's empty or a bare `null` isn't. */
function parseFields(head: string): Partial<Record<string, string>> {
  const fields: Partial<Record<string, string>> = {};
  for (const line of head.split("\n")) {
    const [, key, text] = /^([a-z_]+):\s*(.*?)\s*$/.exec(line) ?? [];
    if (!key || text === "" || text === "null") continue;
    fields[key] = text;
    if (!text.startsWith('"')) continue;
    try {
      fields[key] = String(JSON.parse(text));
    } catch {
      // it stays as it's written
    }
  }
  return fields;
}

function headingOf({ kind, source, target }: Partial<Record<string, string>>): Pick<Envelope, "kind" | "target"> | null {
  if (kind === undefined && source !== undefined) {
    if (target === "claude") return { kind: "inbound", target: "codex" };
    return target === "codex" ? { kind: "outbound", target } : null;
  }
  if (target !== "codex" && target !== "opencode" && target !== "local") return null;
  return { kind: kind === "outbound" ? "outbound" : "inbound", target };
}

function waitModeOf(value: string | undefined): BridgeWaitMode | undefined {
  return value === "standard" || value === "adaptive" || value === "fire-and-forget" ? value : undefined;
}
