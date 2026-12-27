import { type JsonObject, jsonLines, jsonLinesNewestFirst, objectIn, objectsIn, textIn, timeIn } from "../../engine/json";

/**
 * A line of a Codex session file. FRICTION: Codex has changed how it writes messages, tools and compactions
 * more than once, and a PC has files of many versions. What means the same reads the same from here on.
 */
export interface RolloutEvent {
  /** Both types of the line, such as `event_msg/task_started`, or `item/UserMessage` for an item that's done. */
  kind: string;
  payload: JsonObject;
  /** When it was written, in ms. */
  at: number | null;
}

export function rolloutEvent(line: JsonObject): RolloutEvent {
  const payload = objectIn(line, "payload") ?? {};
  const item = payload.type === "item_completed" ? objectIn(payload, "item") : null;
  const types = item !== null ? ["item", item.type] : [line.type, payload.type];
  return {
    kind: types.filter((type) => typeof type === "string").join("/"),
    payload: item ?? payload,
    at: timeIn(line, "timestamp"),
  };
}

export function* eventsIn(text: string, maxLines?: number): Generator<RolloutEvent> {
  for (const line of jsonLines(text, maxLines)) yield rolloutEvent(line);
}

export function* eventsNewestFirst(text: string): Generator<RolloutEvent> {
  for (const line of jsonLinesNewestFirst(text)) yield rolloutEvent(line);
}

/** What Codex says in this line, or null. `isAnswer` tells its answer from a word in between, and is null for
 * a version that doesn't. */
export function messageIn({ kind, payload }: RolloutEvent): { text: string; isAnswer: boolean | null } | null {
  const isMessage = kind === "item/AgentMessage" || (kind === "response_item/message" && payload.role === "assistant");
  const text = kind === "event_msg/agent_message" ? textIn(payload, "message") : isMessage ? contentText(payload) : null;
  if (text === null) return null;
  return { text, isAnswer: payload.phase === "final_answer" ? true : payload.phase === "commentary" ? false : null };
}

export function isPrompt({ kind }: RolloutEvent): boolean {
  return kind === "event_msg/user_message" || kind === "item/UserMessage";
}

/** What the user asked in this line, or null. A prompt can also be an image without a word. */
export function promptIn(event: RolloutEvent): string | null {
  return isPrompt(event) ? (textIn(event.payload, "message") ?? contentText(event.payload)) : null;
}

/** The line that is written after a compaction, in any version. */
export function isCompaction({ kind }: RolloutEvent): boolean {
  return kind === "compacted" || kind === "event_msg/context_compacted" || kind === "item/ContextCompaction";
}

function contentText(payload: JsonObject): string | null {
  return objectsIn(payload, "content").flatMap((part) => textIn(part, "text") ?? []).at(0) ?? null;
}

/** What the newest turn ended with, from its lines with the newest first: Codex's answer, or what went wrong.
 * Null while it runs. */
export function endOfTurn(newestFirst: Iterable<RolloutEvent>): string | null {
  for (const event of newestFirst) {
    if (event.kind === "event_msg/task_started") break;
    const error = event.kind === "event_msg/task_complete" ? textIn(objectIn(event.payload, "error"), "message") : null;
    if (error !== null) return error;
    const message = messageIn(event);
    if (message !== null && message.isAnswer !== false) return message.text;
  }
  return null;
}
