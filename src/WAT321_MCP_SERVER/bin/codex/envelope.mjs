import { escapeYaml } from "../envelopeText.mjs";

/**
 * Writer for the Epic Handshake dialect of the envelope, where `source`
 * and `target` name the agents in the conversation. The keys MUST stay
 * in step with the parser in
 * `src/WAT321_EPIC_HANDSHAKE/codexTurn/envelope.ts`: the extension host
 * reads every envelope written here, and a key renamed on one side
 * alone strands envelopes in the inbox with no error.
 */

/** `intent` of an envelope that asks the dispatcher to compact the
 * active session instead of running a prompt. Must match
 * `COMPACT_INTENT` in the extension's envelope parser. */
export const COMPACT_INTENT = "compact";

export function buildEnvelope(fields) {
  const now = new Date().toISOString();
  const lines = ["---"];
  lines.push(`id: ${fields.id}`);
  lines.push(`chain_id: ${fields.chainId}`);
  lines.push(`iteration: ${fields.iteration}`);
  lines.push(`source: ${fields.source}`);
  lines.push(`target: ${fields.target}`);
  lines.push(`source_session_fp: ${fields.sourceSessionFp}`);
  lines.push(`priority: ${fields.priority}`);
  lines.push(`intent: ${fields.intent}`);
  lines.push(`workspace_path: ${fields.workspacePath}`);
  lines.push(`created_at: ${now}`);
  lines.push(`reply_to: ${fields.replyTo === null ? "null" : fields.replyTo}`);
  if (fields.title) lines.push(`title: ${escapeYaml(fields.title)}`);
  // The mode this call resolved, per-call arguments included. An
  // envelope without it takes the sticky flag's mode at the dispatcher.
  if (fields.waitMode) lines.push(`wait_mode: ${fields.waitMode}`);
  lines.push("---");
  lines.push("");
  lines.push(fields.body || "");
  lines.push("");
  return lines.join("\n");
}
