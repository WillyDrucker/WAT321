import { objectIn, parseJsonObject, textIn, type JsonObject } from "../../../engine/json";
import { authorizationOf, type OpenCodeServe } from "./serveClient";

/**
 * OpenCode's event stream, for one session: how much text has come so far, and the moment its turn ends.
 * Only a hint. OpenCode drops events for a slow reader and while it's disconnected, so whoever follows a
 * turn asks for itself whether it's over, and a stream that never opens changes nothing else.
 */

const OPEN_LIMIT_MS = 5_000;
const TEXT = ["session.text.delta", "session.reasoning.delta"];
const END = ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"];
/** OpenCode takes the filter as a parameter for each type, not as one list. */
const FILTER = [...TEXT, ...END].map((type) => `types=${type}`).join("&");

interface TurnListener {
  /** The characters that have come since the stream was opened. */
  onText: (chars: number) => void;
  onEnd: () => void;
}

/** Resolves once the stream is open, or won't be. Send the prompt after that, since a fast local model can
 * be done before anybody listens. Returns what closes it. */
export async function followTurnEvents(
  serve: OpenCodeServe,
  sessionId: string,
  listener: TurnListener,
  timeoutMs: number
): Promise<() => void> {
  const controller = new AbortController();
  const close = (): void => controller.abort();
  const limit = setTimeout(close, Math.min(timeoutMs, OPEN_LIMIT_MS));
  try {
    const response = await fetch(`${serve.url}/api/event?${FILTER}`, {
      headers: { Accept: "text/event-stream", Authorization: authorizationOf(serve) },
      signal: controller.signal,
    });
    if (response.ok && response.body !== null) void report(response.body, sessionId, listener);
    else close();
  } catch {
    // no stream, then
  } finally {
    clearTimeout(limit);
  }
  return close;
}

async function report(body: AsyncIterable<Uint8Array>, sessionId: string, { onText, onEnd }: TurnListener): Promise<void> {
  let chars = 0;
  try {
    for await (const event of eventsIn(body)) {
      const data = objectIn(event, "data");
      if (textIn(data, "sessionID") !== sessionId) continue;
      const type = textIn(event, "type") ?? "";
      if (TEXT.includes(type)) onText((chars += textIn(data, "delta")?.length ?? 0));
      else if (END.includes(type)) onEnd();
    }
  } catch {
    // closed, by either side
  }
}

/** An event is the `data:` lines up to the next empty one. A chunk can end anywhere, also in a line. */
async function* eventsIn(body: AsyncIterable<Uint8Array>): AsyncGenerator<JsonObject> {
  const decoder = new TextDecoder();
  let unread = "";
  let data: string[] = [];
  for await (const chunk of body) {
    const lines = (unread + decoder.decode(chunk, { stream: true })).split("\n");
    unread = lines.pop() ?? "";
    for (const line of lines.map((text) => text.replace(/\r$/, ""))) {
      if (line.startsWith("data:")) data.push(line.slice(5));
      if (line !== "") continue;
      const event = parseJsonObject(data.join("\n"));
      data = [];
      if (event !== null) yield event;
    }
  }
}
