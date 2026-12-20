import { serveRequest, type OpenCodeServe, type ServeResult } from "./serveClient";

/**
 * How the turn behind one prompt stands on the managed `opencode serve`.
 * A prompt returns once queued, so the caller polls `readTurnOutcome`
 * until its turn is over. The turn is found by the prompt's own message
 * id, read back through the session's messages page by page.
 */

/** A session message, narrowed to the fields WAT321 reads. */
export interface ServeMessage {
  id?: string;
  type: string;
  time: { created: number };
  /** On `idle`: how the turn ended. */
  outcome?: "succeeded" | "failed" | "interrupted";
  error?: { message?: string };
  /** On `assistant`: its text, reasoning, and tool parts. */
  content?: Array<{ type: string; text?: string }>;
  /** On `assistant`: why the step stopped. `tool-calls` means the turn
   * goes on to another step. */
  finish?: string;
  tokens?: {
    input?: number;
    output?: number;
    reasoning?: number;
    cache?: { read?: number; write?: number };
  };
}

/** A prompt the server took: its message id, null from a server that
 * names none, and the server's own clock at that moment. */
export interface SentPrompt {
  id: string | null;
  sentAt: number;
}

type TurnOutcome =
  | { state: "running" }
  | { state: "done"; text: string }
  | { state: "failed"; error: string };

/** One page of the message list. `cursor.next` continues a newest-first
 * list with older messages. */
interface MessagePage {
  data?: ServeMessage[];
  cursor?: { next?: string | null };
}

/** Messages on an outcome check's first page, and on each older page a
 * turn longer than that is followed back through. */
const TURN_PAGE_LIMIT = 20;
const BACK_PAGE_LIMIT = 100;
/** Older pages one check follows before it stops looking for the
 * prompt, which bounds a check at about two thousand messages. */
const MAX_BACK_PAGES = 20;
const EMPTY_REPLY = "(no assistant text in response)";
const FOLDED_TURN =
  "Another prompt reached this session while this one was still running, so OpenCode answered the two as one turn. The answer is in the session's latest reply.";
const UNMATCHED_TURN =
  "So many messages followed this prompt that its reply could not be told apart from later ones. An empty prompt on the same session reads back its latest reply.";

function assistantText(message: ServeMessage): string {
  return (message.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n\n");
}

/** How the turn that took `prompt` ended, from the session's messages
 * newest first, or null when they do not reach back to it yet. The turn
 * is found by its own prompt: over once an `idle` marker or a later
 * prompt follows, with the newest assistant text between as its reply.
 * `listEnds` says the messages run to the session's first. */
function turnOutcomeFrom(
  newestFirst: readonly ServeMessage[],
  prompt: { id: string; sentAt: number },
  listEnds: boolean
): TurnOutcome | null {
  let over = false;
  let idle: ServeMessage | null = null;
  let lastStep: ServeMessage | null = null;
  let text = "";
  let failure: string | undefined;
  for (const message of newestFirst) {
    if (message.id === prompt.id) {
      return over ? settledTurn(idle, lastStep, text, failure) : { state: "running" };
    }
    // Older than the prompt, so the prompt is not in the list yet: it
    // still waits in the inbox behind a running turn.
    if (message.time.created < prompt.sentAt) return { state: "running" };
    if (message.type === "user") {
      // A later prompt. What is newer belongs to its turn.
      over = true;
      idle = null;
      lastStep = null;
      text = "";
      failure = undefined;
    } else if (message.type === "idle") {
      over = true;
      idle = message;
      failure = message.error?.message;
    } else if (message.type === "assistant") {
      lastStep ??= message;
      if (text.length === 0) text = assistantText(message);
      failure ??= message.error?.message;
    }
  }
  // The whole session was read without it, so the prompt is still queued.
  return listEnds ? { state: "running" } : null;
}

function settledTurn(
  idle: ServeMessage | null,
  lastStep: ServeMessage | null,
  text: string,
  failure: string | undefined
): TurnOutcome {
  if (idle === null) {
    // A later prompt ended the turn. One that came while the turn was
    // still calling tools was folded into it, and the answer went there.
    const complete = lastStep !== null && lastStep.finish !== "tool-calls" && text.length > 0;
    return complete ? { state: "done", text } : { state: "failed", error: failure ?? FOLDED_TURN };
  }
  if (idle.outcome === "succeeded") {
    return { state: "done", text: text.length > 0 ? text : EMPTY_REPLY };
  }
  return { state: "failed", error: failure ?? `The turn ended ${idle.outcome ?? "early"}.` };
}

/** The reading by time alone, for a server that names no prompt id:
 * over once an `idle` marker newer than the prompt tops the list.
 * Constraint: it cannot tell a later prompt's turn from this one's. */
function outcomeByTime(newestFirst: readonly ServeMessage[], sentAt: number): TurnOutcome {
  const newest = newestFirst[0];
  if (!newest || newest.type !== "idle" || newest.time.created < sentAt) {
    return { state: "running" };
  }
  const succeeded = newest.outcome === "succeeded";
  let failure = newest.error?.message;
  for (const message of newestFirst) {
    if (message.time.created < sentAt) break;
    if (message.type !== "assistant") continue;
    const text = assistantText(message);
    if (succeeded && text.length > 0) return { state: "done", text };
    failure ??= message.error?.message;
  }
  if (succeeded) return { state: "done", text: EMPTY_REPLY };
  return { state: "failed", error: failure ?? `The turn ended ${newest.outcome ?? "early"}.` };
}

/** How the turn that took `prompt` stands, read back page by page until
 * the list reaches the prompt. Constraint: a cursor travels without
 * `order`, which the server refuses beside one. */
export async function readTurnOutcome(
  serve: OpenCodeServe,
  sessionId: string,
  prompt: SentPrompt,
  signal?: AbortSignal
): Promise<ServeResult<TurnOutcome>> {
  const newestFirst: ServeMessage[] = [];
  let limit = TURN_PAGE_LIMIT;
  let query = `order=desc&limit=${limit}`;
  for (let page = 0; page <= MAX_BACK_PAGES; page++) {
    const res = await serveRequest<MessagePage>(
      serve,
      "GET",
      `/api/session/${sessionId}/message?${query}`,
      { signal }
    );
    if (!res.ok) return res;
    const messages = res.data?.data ?? [];
    if (prompt.id === null) return { ok: true, data: outcomeByTime(messages, prompt.sentAt) };
    newestFirst.push(...messages);
    const outcome = turnOutcomeFrom(newestFirst, { id: prompt.id, sentAt: prompt.sentAt }, messages.length < limit);
    if (outcome !== null) return { ok: true, data: outcome };
    const next = res.data?.cursor?.next;
    if (typeof next === "string" && next.length > 0) {
      query = `limit=${BACK_PAGE_LIMIT}&cursor=${encodeURIComponent(next)}`;
    } else if (page === 0) {
      // A server that gives no cursor gets one wider read of the newest.
      newestFirst.length = 0;
      query = `order=desc&limit=${BACK_PAGE_LIMIT}`;
    } else {
      break;
    }
    limit = BACK_PAGE_LIMIT;
  }
  return { ok: true, data: { state: "failed", error: UNMATCHED_TURN } };
}
