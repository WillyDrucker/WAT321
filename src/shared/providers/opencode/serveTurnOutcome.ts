import { numberIn, objectIn, objectsIn, textIn, type JsonObject } from "../../../engine/json";
import { serveRequest, type OpenCodeServe, type ServeLimits, type ServeResult } from "./serveClient";

/**
 * What became of one prompt in an OpenCode session. OpenCode never says so itself, so its messages are read
 * from the newest back to that prompt: once an idle marker or a later prompt follows, its turn is over, and
 * the newest text between is the answer.
 */

/** What the server gives for a prompt it takes. */
export interface SentPrompt {
  /** Its message, or null from a server that names none. */
  id: string | null;
  /** By the server's own clock. */
  sentAt: number;
}

type TurnOutcome = { state: "running" } | { state: "done"; text: string } | { state: "failed"; error: string };

const RUNNING: TurnOutcome = { state: "running" };
const FIRST_PAGE = 20;
const OLDER_PAGE = 100;
/** About two thousand messages. A prompt further back than that isn't looked for any more. */
const MOST_PAGES = 20;

const NO_TEXT = "(no assistant text in response)";
const FOLDED =
  "Another prompt reached this session while this one was still running, so OpenCode answered the two as one turn. The answer is in the session's latest reply.";
const OUT_OF_REACH =
  "So many messages followed this prompt that its reply could not be told apart from later ones. An empty prompt on the same session reads back its latest reply.";

/** The text of a message, without its reasoning and tool calls. */
export function textOf(message: JsonObject): string {
  return objectsIn(message, "content")
    .filter((part) => part.type === "text")
    .flatMap((part) => textIn(part, "text") ?? [])
    .join("\n\n");
}

export async function readTurnOutcome(
  serve: OpenCodeServe,
  sessionId: string,
  prompt: SentPrompt,
  limits: ServeLimits
): Promise<ServeResult<TurnOutcome>> {
  const newestFirst: JsonObject[] = [];
  let limit = FIRST_PAGE;
  let query = `order=desc&limit=${limit}`;
  for (let page = 0; page <= MOST_PAGES; page++) {
    const answer = await serveRequest(serve, "GET", `/api/session/${sessionId}/message?${query}`, limits);
    if (!answer.ok) return answer;
    const messages = objectsIn(answer.data, "data");
    if (prompt.id === null) return { ok: true, data: outcomeByTime(messages, prompt.sentAt) };
    newestFirst.push(...messages);
    const outcome = outcomeOf(prompt, newestFirst, messages.length < limit);
    if (outcome !== null) return { ok: true, data: outcome };
    const next = textIn(objectIn(answer.data, "cursor"), "next");
    if (next !== null) {
      // The server refuses a cursor that comes with an order.
      query = `limit=${OLDER_PAGE}&cursor=${encodeURIComponent(next)}`;
    } else if (page === 0) {
      // Without a cursor, one longer page is as far back as it goes.
      newestFirst.length = 0;
      query = `order=desc&limit=${OLDER_PAGE}`;
    } else {
      break;
    }
    limit = OLDER_PAGE;
  }
  return { ok: true, data: { state: "failed", error: OUT_OF_REACH } };
}

/** One without a time counts as new. */
function createdAt(message: JsonObject): number {
  return numberIn(objectIn(message, "time"), "created") ?? Infinity;
}

/** What is known of a turn while its messages are read, from the newest back. */
interface TurnSeen {
  isOver: boolean;
  /** The marker OpenCode ends a run of turns with. */
  idle: JsonObject | null;
  lastStep: JsonObject | null;
  text: string;
  error: string | null;
}

const NOTHING_SEEN: TurnSeen = { isOver: false, idle: null, lastStep: null, text: "", error: null };

/** Null when the messages don't reach back to the prompt. `isAll` says that there are no older ones. */
function outcomeOf(prompt: SentPrompt, newestFirst: JsonObject[], isAll: boolean): TurnOutcome | null {
  let seen = NOTHING_SEEN;
  for (const message of newestFirst) {
    if (message.id === prompt.id) return seen.isOver ? endOf(seen) : RUNNING;
    // Older than the prompt, which then still waits for a running turn.
    if (createdAt(message) < prompt.sentAt) return RUNNING;
    const error = textIn(objectIn(message, "error"), "message");
    if (message.type === "user") {
      // A later prompt. All that is newer belongs to it.
      seen = { ...NOTHING_SEEN, isOver: true };
    } else if (message.type === "idle") {
      seen = { ...seen, isOver: true, idle: message, error };
    } else if (message.type === "assistant") {
      seen = { ...seen, lastStep: seen.lastStep ?? message, text: seen.text || textOf(message), error: seen.error ?? error };
    }
  }
  return isAll ? RUNNING : null;
}

function endOf({ idle, lastStep, text, error }: TurnSeen): TurnOutcome {
  if (idle !== null) return endAt(idle, text, error);
  // A later prompt ended it. While this one was still calling tools, both got their answer together.
  const isComplete = lastStep !== null && lastStep.finish !== "tool-calls" && text !== "";
  return isComplete ? { state: "done", text } : { state: "failed", error: error ?? FOLDED };
}

function endAt(idle: JsonObject, text: string, error: string | null): TurnOutcome {
  if (idle.outcome === "succeeded") return { state: "done", text: text || NO_TEXT };
  return { state: "failed", error: error ?? `The turn ended ${textIn(idle, "outcome") ?? "early"}.` };
}

/** For a server that names no prompt. It can't tell a later prompt's turn from this one's. */
function outcomeByTime(newestFirst: JsonObject[], sentAt: number): TurnOutcome {
  const idle = newestFirst[0];
  if (idle?.type !== "idle" || createdAt(idle) < sentAt) return RUNNING;
  const answers = newestFirst.filter((message) => message.type === "assistant" && createdAt(message) >= sentAt);
  const errors = [idle, ...answers].map((message) => textIn(objectIn(message, "error"), "message"));
  return endAt(idle, answers.map(textOf).find((text) => text !== "") ?? "", errors.find((error) => error !== null) ?? null);
}
