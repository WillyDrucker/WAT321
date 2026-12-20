/**
 * The most recent assistant text in a Codex rollout tail, or "". The
 * tail is walked backwards. Constraint: the rollout format changes
 * between CLI versions, so every shape known to carry a final answer is
 * matched: an `agent_message` event, an assistant `message` as a
 * response item or an event, and `response.output_text.done`.
 */
export function parseLastAssistantText(tail: string): string {
  const lines = tail.trimEnd().split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line) continue;

    let entry: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      // A line can hold valid JSON that is no object, such as `null`.
      if (typeof parsed !== "object" || parsed === null) continue;
      entry = parsed as Record<string, unknown>;
    } catch {
      continue;
    }

    const payload = entry.payload as Record<string, unknown> | undefined;

    if (entry.type === "event_msg" && payload?.type === "agent_message") {
      const msg = payload.message;
      if (typeof msg === "string" && msg.length > 0) return msg;
    }

    if (entry.type === "response_item" && payload?.type === "message" && payload.role === "assistant") {
      const text = extractOutputText(payload.content);
      if (text) return text;
    }

    if (entry.type === "response.output_text.done") {
      const text = typeof payload?.text === "string" ? payload.text
        : typeof entry.text === "string" ? entry.text
        : null;
      if (text && text.length > 0) return text;
    }

    if (entry.type === "message" && payload?.role === "assistant") {
      const text = extractOutputText(payload.content);
      if (text) return text;
      if (typeof payload.content === "string" && payload.content.length > 0) {
        return payload.content;
      }
    }
  }
  return "";
}

/** The first text part of a content array, which several event shapes
 * share. */
function extractOutputText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    if (typeof part !== "object" || part === null) continue;
    const p = part as Record<string, unknown>;
    if (p.type === "output_text" && typeof p.text === "string" && p.text.length > 0) {
      return p.text;
    }
    if (p.type === "text" && typeof p.text === "string" && p.text.length > 0) {
      return p.text;
    }
  }
  return null;
}
