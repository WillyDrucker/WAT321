/**
 * OpenCode 2 client for the WAT321-managed `opencode serve`, which sits
 * behind HTTP Basic auth as user `opencode`: transport, session calls,
 * and how a turn's end is read. MJS counterpart to `serveClient.ts`,
 * `serveSessions.ts`, and `serveTurnOutcome.ts` in
 * `src/shared/providers/opencode/`, which this process cannot import.
 * Every call resolves `{ ok: true, data }` or `{ ok: false, status,
 * error }`, never throws.
 */

/** Agent every WAT321 dispatch runs under. The managed `opencode.json`
 * declares it under the same id, written by `configBuilder.ts` in the
 * extension, so a rename on one side alone breaks dispatch. */
const WAT321_RESEARCH_AGENT = "wat321-research";
/** The one model the managed config declares for llama.cpp. */
const LOCAL_MODEL_REF = { id: "local", providerID: "llama.cpp" };

const REQUEST_TIMEOUT_MS = 30_000;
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

export function authHeader(serve) {
  return `Basic ${Buffer.from(`opencode:${serve.password}`).toString("base64")}`;
}

/** The `message` of an OpenCode error body, else the raw text. */
function errorTextOf(body, status) {
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed?.message === "string" && parsed.message.length > 0) return parsed.message;
  } catch {
    // not JSON
  }
  return body.length > 0 ? body.slice(0, 500) : `opencode serve returned ${status}`;
}

/** `options.signal` aborts the call from outside, on top of its own
 * timeout. */
async function serveRequest(serve, method, path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const onOuterAbort = () => controller.abort();
  // A signal that aborted before this call never fires its event.
  if (options.signal?.aborted) controller.abort();
  options.signal?.addEventListener("abort", onOuterAbort);
  try {
    const res = await fetch(`${serve.url}${path}`, {
      method,
      headers: {
        Authorization: authHeader(serve),
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, error: errorTextOf(text, res.status) };
    if (text.length === 0) return { ok: true, data: null };
    try {
      return { ok: true, data: JSON.parse(text) };
    } catch {
      // A 2xx that is not JSON is some other server on the port.
      return { ok: false, status: res.status, error: "opencode serve answered without JSON" };
    }
  } catch (err) {
    return { ok: false, status: 0, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onOuterAbort);
  }
}

/** The model a target's sessions run on. A local session always runs
 * the local provider's one model. A cloud session runs its route's
 * model, and null leaves the session on the model it already has. */
export function modelRefFor(target, instance) {
  if (target === "local") return LOCAL_MODEL_REF;
  return instance?.model
    ? { id: instance.model, providerID: instance.harnessProviderID }
    : null;
}

/** Create a session on `model` under the research agent. Resolves the
 * new session id. `options` takes a `signal` and a `timeoutMs`. */
export async function createSession(serve, model, options = {}) {
  const res = await serveRequest(serve, "POST", "/api/session", {
    body: { agent: WAT321_RESEARCH_AGENT, ...(model ? { model } : {}) },
    signal: options.signal,
    timeoutMs: options.timeoutMs,
  });
  if (!res.ok) return res;
  const id = res.data?.data?.id;
  return typeof id === "string"
    ? { ok: true, data: id }
    : { ok: false, status: 200, error: "opencode serve created a session without an id" };
}

/** Put a session on the route's model and the research agent before a
 * prompt. Both calls change nothing when the session already matches,
 * so a session born under another route follows the one it is bound to. */
export async function bindSession(serve, sessionId, model, signal) {
  if (model) {
    const switched = await serveRequest(serve, "POST", `/api/session/${sessionId}/model`, {
      body: { model },
      signal,
    });
    if (!switched.ok) return switched;
  }
  return serveRequest(serve, "POST", `/api/session/${sessionId}/agent`, {
    body: { agent: WAT321_RESEARCH_AGENT },
    signal,
  });
}

/** True while the session's agent is running. False when the server
 * cannot say, so one without the route never holds a prompt back. */
export async function isSessionActive(serve, sessionId, signal) {
  const res = await serveRequest(serve, "GET", "/api/session/active", { signal });
  const active = res.ok ? res.data?.data : null;
  return typeof active === "object" && active !== null && sessionId in active;
}

/** Queue a prompt. Resolves `{ id, sentAt }`: the prompt's message id,
 * null from a server that names none, and the server's own clock at
 * that moment. Constraint: a prompt sent while the agent is running
 * waits in the session's inbox and joins that turn, with no `idle`
 * marker between the two. */
export async function sendPrompt(serve, sessionId, text, signal) {
  const res = await serveRequest(serve, "POST", `/api/session/${sessionId}/prompt`, {
    body: { text },
    signal,
  });
  if (!res.ok) return res;
  const sentAt = res.data?.data?.time?.created;
  if (typeof sentAt !== "number") {
    return { ok: false, status: 200, error: "opencode serve accepted the prompt without a timestamp" };
  }
  const id = res.data?.data?.id;
  return { ok: true, data: { id: typeof id === "string" ? id : null, sentAt } };
}

function assistantText(message) {
  return (Array.isArray(message?.content) ? message.content : [])
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n\n");
}

/** How the turn that took `prompt` ended, from the session's messages
 * newest first: `{ state: "running" | "done" | "failed" }` with `text`
 * or `error`, or null when they do not reach back to it yet. The turn
 * is over once an `idle` marker or a later prompt follows. `listEnds`
 * says the messages run to the session's first. */
function turnOutcomeFrom(newestFirst, prompt, listEnds) {
  let over = false;
  let idle = null;
  let lastStep = null;
  let text = "";
  let failure;
  for (const message of newestFirst) {
    if (message?.id === prompt.id) {
      return over ? settledTurn(idle, lastStep, text, failure) : { state: "running" };
    }
    // Older than the prompt, so the prompt is not in the list yet: it
    // still waits in the inbox behind a running turn.
    if (message?.time?.created < prompt.sentAt) return { state: "running" };
    if (message?.type === "user") {
      // A later prompt. What is newer belongs to its turn.
      over = true;
      idle = null;
      lastStep = null;
      text = "";
      failure = undefined;
    } else if (message?.type === "idle") {
      over = true;
      idle = message;
      failure = message.error?.message;
    } else if (message?.type === "assistant") {
      lastStep ??= message;
      if (text.length === 0) text = assistantText(message);
      failure ??= message.error?.message;
    }
  }
  // The whole session was read without it, so the prompt is still queued.
  return listEnds ? { state: "running" } : null;
}

function settledTurn(idle, lastStep, text, failure) {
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
function outcomeByTime(newestFirst, sentAt) {
  const newest = newestFirst[0];
  if (newest?.type !== "idle" || newest.time?.created < sentAt) {
    return { state: "running" };
  }
  const succeeded = newest.outcome === "succeeded";
  let failure = newest.error?.message;
  for (const message of newestFirst) {
    if (message.time?.created < sentAt) break;
    if (message.type !== "assistant") continue;
    const text = assistantText(message);
    if (succeeded && text.length > 0) return { state: "done", text };
    failure ??= message.error?.message;
  }
  if (succeeded) return { state: "done", text: EMPTY_REPLY };
  return { state: "failed", error: failure ?? `The turn ended ${newest.outcome ?? "early"}.` };
}

async function readNewestMessages(serve, sessionId, limit, query = "") {
  const page = await serveRequest(
    serve,
    "GET",
    `/api/session/${sessionId}/message?order=desc&limit=${limit}${query}`
  );
  if (!page.ok) return page;
  return { ok: true, data: Array.isArray(page.data?.data) ? page.data.data : [] };
}

/** How the turn that took `prompt` stands, read back page by page until
 * the list reaches the prompt. Constraint: a cursor travels without
 * `order`, which the server refuses beside one. */
export async function readTurnOutcome(serve, sessionId, prompt, signal) {
  const newestFirst = [];
  let limit = TURN_PAGE_LIMIT;
  let query = `order=desc&limit=${limit}`;
  for (let page = 0; page <= MAX_BACK_PAGES; page++) {
    const res = await serveRequest(serve, "GET", `/api/session/${sessionId}/message?${query}`, { signal });
    if (!res.ok) return res;
    const messages = Array.isArray(res.data?.data) ? res.data.data : [];
    if (prompt.id === null) return { ok: true, data: outcomeByTime(messages, prompt.sentAt) };
    newestFirst.push(...messages);
    const outcome = turnOutcomeFrom(newestFirst, prompt, messages.length < limit);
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

/** The text of the session's newest assistant reply that has any,
 * without sending a prompt. Null when the session holds none yet. */
export async function readLatestReply(serve, sessionId) {
  const page = await readNewestMessages(serve, sessionId, TURN_PAGE_LIMIT, "&type=assistant");
  if (!page.ok) return page;
  for (const message of page.data) {
    const text = assistantText(message);
    if (text.length > 0) return { ok: true, data: text };
  }
  return { ok: true, data: null };
}
