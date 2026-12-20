import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { BridgeWaitMode } from "../../engine/bridgeTypes";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";

/**
 * The Epic Handshake dialect of the mailbox envelope: YAML frontmatter
 * over a markdown body, where `source` and `target` name the agents in
 * the conversation. Mirror pair with
 * `WAT321_MCP_SERVER/bin/codex/envelope.mjs`, which writes the same
 * keys from the dispatch side.
 */

type EnvelopeAgent = "claude" | "codex";
type EnvelopePriority = "low" | "normal" | "high";

export interface Envelope {
  id: string;
  chainId: string;
  iteration: number;
  source: EnvelopeAgent;
  target: EnvelopeAgent;
  sourceSessionFp: string;
  priority: EnvelopePriority;
  intent: string;
  workspacePath: string;
  createdAt: string;
  replyTo: string | null;
  title?: string;
  /** The wait mode this call asked for, which wins over the sticky
   * flag. An envelope without it takes the flag's mode. */
  waitMode?: BridgeWaitMode;
  body: string;
}

/** `intent` of an envelope that asks for a compaction of the active
 * session instead of carrying a prompt. Must match the value the
 * compact script writes in `WAT321_MCP_SERVER/bin/codex/envelope.mjs`. */
export const COMPACT_INTENT = "compact";

/** The envelope that answers `original`: same chain, next iteration,
 * addressed from Codex back to Claude. */
export function replyEnvelopeFor(
  original: Envelope,
  reply: { body: string; intent: string }
): Envelope {
  return {
    id: randomUUID(),
    chainId: original.chainId,
    iteration: original.iteration + 1,
    source: "codex",
    target: "claude",
    sourceSessionFp: original.sourceSessionFp,
    priority: original.priority,
    intent: reply.intent,
    workspacePath: original.workspacePath,
    createdAt: new Date().toISOString(),
    replyTo: original.id,
    body: reply.body,
  };
}

/** Quote a value the parser below would not hand back as written.
 * Mirrors `escapeYaml` in `WAT321_MCP_SERVER/bin/envelopeText.mjs`. */
function esc(v: string): string {
  if (/[:#\n\r]/.test(v) || v !== v.trim() || v === "null" || v.startsWith('"')) {
    return JSON.stringify(v);
  }
  return v;
}

function serializeEnvelope(env: Envelope): string {
  const lines: string[] = ["---"];
  lines.push(`id: ${env.id}`);
  lines.push(`chain_id: ${env.chainId}`);
  lines.push(`iteration: ${env.iteration}`);
  lines.push(`source: ${env.source}`);
  lines.push(`target: ${env.target}`);
  lines.push(`source_session_fp: ${env.sourceSessionFp}`);
  lines.push(`priority: ${env.priority}`);
  lines.push(`intent: ${env.intent}`);
  lines.push(`workspace_path: ${env.workspacePath}`);
  lines.push(`created_at: ${env.createdAt}`);
  lines.push(`reply_to: ${env.replyTo === null ? "null" : env.replyTo}`);
  if (env.title) lines.push(`title: ${esc(env.title)}`);
  if (env.waitMode) lines.push(`wait_mode: ${env.waitMode}`);
  lines.push("---");
  lines.push("");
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

  const required = [
    "id",
    "chain_id",
    "iteration",
    "source",
    "target",
    "source_session_fp",
    "priority",
    "intent",
    "workspace_path",
    "created_at",
  ];
  for (const k of required) {
    if (fields[k] === undefined || fields[k] === null) return null;
  }

  const rawWaitMode = fields.wait_mode;
  const waitMode: BridgeWaitMode | undefined =
    rawWaitMode === "standard" ||
    rawWaitMode === "adaptive" ||
    rawWaitMode === "fire-and-forget"
      ? rawWaitMode
      : undefined;

  return {
    id: fields.id as string,
    chainId: fields.chain_id as string,
    iteration: Number(fields.iteration ?? "0"),
    source: fields.source as EnvelopeAgent,
    target: fields.target as EnvelopeAgent,
    sourceSessionFp: fields.source_session_fp as string,
    priority: (fields.priority as EnvelopePriority) ?? "normal",
    intent: fields.intent as string,
    workspacePath: fields.workspace_path as string,
    createdAt: fields.created_at as string,
    replyTo: fields.reply_to,
    title: (fields.title as string) || undefined,
    waitMode,
    body,
  };
}

/** False when the file could not be written. */
export function writeEnvelopeAtomic(path: string, env: Envelope): boolean {
  return writeFileAtomic(path, serializeEnvelope(env));
}

export function readEnvelope(path: string): Envelope | null {
  try {
    const raw = readFileSync(path, "utf8");
    return parseEnvelope(raw);
  } catch {
    return null;
  }
}
