import { log } from "../channelLog.mjs";
import { authHeader } from "./serveApi.mjs";

/**
 * Tap of the managed server's event stream for one session's turn. It
 * reports the characters streamed so far, the token proxy behind the
 * Routes widget's live count, and calls `onTurnEnd` the moment the
 * session's execution stops. Strictly a hint: OpenCode drops events for
 * a slow consumer and across a disconnect, so the caller's own poll
 * decides when a turn is over, and a failed tap changes nothing else.
 */

const HANDSHAKE_TIMEOUT_MS = 5_000;
/** Events a turn's text and reasoning arrive in, counted as progress. */
const DELTA_EVENTS = ["session.text.delta", "session.reasoning.delta"];
/** Events that close a session's execution. */
const TURN_END_EVENTS = [
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
];
/** OpenCode takes the filter as a repeated parameter, not a list. */
const EVENT_QUERY = [...DELTA_EVENTS, ...TURN_END_EVENTS].map((type) => `types=${type}`).join("&");

/** Split off complete SSE event blocks (blank-line framed, LF or
 * CRLF) from the front of `buffer`. Returns the blocks and the
 * unconsumed remainder. */
function takeEventBlocks(buffer) {
  const blocks = [];
  let rest = buffer;
  for (;;) {
    const lfIdx = rest.indexOf("\n\n");
    const crlfIdx = rest.indexOf("\r\n\r\n");
    if (lfIdx < 0 && crlfIdx < 0) break;
    const useCrlf = lfIdx < 0 || (crlfIdx >= 0 && crlfIdx < lfIdx);
    const boundary = useCrlf ? crlfIdx : lfIdx;
    blocks.push(rest.slice(0, boundary));
    rest = rest.slice(boundary + (useCrlf ? 4 : 2));
  }
  return { blocks, rest };
}

/** The JSON event a block carries, or null for a comment or keepalive. */
function parseEventBlock(block) {
  const dataLines = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""));
  if (dataLines.length === 0) return null;
  try {
    return JSON.parse(dataLines.join("\n"));
  } catch {
    return null;
  }
}

/** Open the tap. Resolves once the stream's headers are in, and the
 * caller must await that before sending its prompt: a fast local model
 * can otherwise finish before the tap is listening. Always resolves to
 * `{ stop }`, with a tap that reports nothing when the stream would not
 * open within the handshake limit. */
export async function tapSessionEvents(serve, sessionId, { onProgress, onTurnEnd }) {
  const ac = new AbortController();
  const stop = () => ac.abort();
  let res;
  const handshake = setTimeout(stop, HANDSHAKE_TIMEOUT_MS);
  try {
    res = await fetch(`${serve.url}/api/event?${EVENT_QUERY}`, {
      headers: { Accept: "text/event-stream", Authorization: authHeader(serve) },
      signal: ac.signal,
    });
  } catch (err) {
    log("events", `tap failed for ${sessionId}: ${err?.message || err}`);
    return { stop };
  } finally {
    clearTimeout(handshake);
  }
  if (!res.ok || !res.body) {
    log("events", `tap refused for ${sessionId}: status=${res.status}`);
    stop();
    return { stop };
  }

  let chars = 0;
  const handleEvent = (event) => {
    if (event?.data?.sessionID !== sessionId) return;
    if (DELTA_EVENTS.includes(event.type)) {
      if (typeof event.data.delta !== "string") return;
      chars += event.data.delta.length;
      onProgress(chars);
    } else if (TURN_END_EVENTS.includes(event.type)) {
      onTurnEnd();
    }
  };

  const reader = res.body.getReader();
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const taken = takeEventBlocks(buffer);
        buffer = taken.rest;
        for (const block of taken.blocks) {
          const event = parseEventBlock(block);
          if (event) handleEvent(event);
        }
      }
    } catch {
      // stream ended or aborted
    }
  })();

  return { stop };
}
