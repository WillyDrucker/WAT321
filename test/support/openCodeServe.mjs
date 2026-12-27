// A stand-in for `opencode serve` with the parts of OpenCode 2's API that WAT321 uses. A prompt is taken at
// once, and one that comes during a turn waits and joins it: one idle marker follows the last of them.
import { createServer } from "node:http";

/** Counted over all of them, since a session's id is its own on any server. */
let ids = 0;

/** @param t the test, which closes it at its end */
export async function startOpenCode(t, { turnMs = 50, hasCursor = true, namesPrompts = true, listsActive = true, hasEvents = true } = {}) {
  let clock = 0;
  let sessionDelayMs = 0;
  const now = () => (clock = Math.max(clock + 1, Date.now()));
  const nextId = (kind) => `${kind}_${++ids}`;
  const sessions = new Map();
  const listeners = new Set();
  const seen = { requests: [], prompts: [], overlaps: [], made: [], models: [] };
  const tell = (type, sessionID, data) =>
    listeners.forEach((listener) => listener.write(`event: x\r\ndata: ${JSON.stringify({ type, data: { sessionID, ...data } })}\r\n\r\n`));

  const newSession = (more) => {
    const session = { id: nextId("ses"), messages: [], waiting: [], isActive: false, turnMs, promptDelayMs: 0, ...more };
    sessions.set(session.id, session);
    return session;
  };
  function work(session) {
    const { id, text } = session.waiting.shift();
    session.messages.push({ id, type: "user", time: { created: now() }, text });
    session.isActive = true;
    setTimeout(() => {
      const fails = text.startsWith("FAIL");
      const answer = `reply to: ${text}`;
      if (!fails) tell("session.text.delta", session.id, { delta: answer });
      session.messages.push({
        id: nextId("msg"),
        type: "assistant",
        time: { created: now() },
        finish: fails ? "error" : "stop",
        content: fails ? [] : [{ type: "reasoning", text: "hm" }, { type: "text", text: answer }],
        tokens: { input: 1_000, output: 200, reasoning: 30, cache: { read: 4_000, write: 5 } },
        ...(fails && { error: { message: "the model refused" } }),
      });
      if (session.waiting.length > 0) return work(session);
      session.messages.push({ id: nextId("msg"), type: "idle", time: { created: now() }, outcome: fails ? "failed" : "succeeded" });
      session.isActive = false;
      tell(`session.execution.${fails ? "failed" : "succeeded"}`, session.id);
    }, session.turnMs);
  }
  function take(session, text) {
    const prompt = { id: nextId("msg"), text };
    if (session.isActive) seen.overlaps.push(text);
    seen.prompts.push(text);
    session.waiting.push(prompt);
    if (!session.isActive) work(session);
    return { ...(namesPrompts && { id: prompt.id }), time: { created: now() } };
  }

  /** Newest first by `order`, or on from a cursor, which can't come with one. */
  function pageOf(session, query) {
    const [limit, cursor, type] = [Number(query.get("limit") ?? 50), query.get("cursor"), query.get("type")];
    if (cursor !== null && query.has("order")) return [400, { message: "Cursor cannot be combined with order" }];
    const newestFirst = session.messages.filter((message) => type === null || message.type === type).reverse();
    const from = cursor === null ? 0 : newestFirst.findIndex(({ id }) => id === cursor) + 1;
    const data = newestFirst.slice(from, from + limit);
    return [200, { data, ...(hasCursor && data.length > 0 && { cursor: { next: data.at(-1).id } }) }];
  }

  const answer = (method, path, query, body) => {
    if (method === "POST" && path === "/api/session") {
      seen.made.push(body);
      return [200, { data: { id: newSession().id } }];
    }
    if (path === "/api/session/active") {
      const active = [...sessions.values()].filter(({ isActive }) => isActive).map(({ id }) => [id, {}]);
      return listsActive ? [200, { data: Object.fromEntries(active) }] : [404, { message: "no such route" }];
    }
    const [, id, what] = /^\/api\/session\/([^/]+)(?:\/(\w+))?$/.exec(path) ?? [];
    const session = sessions.get(id);
    if (session === undefined) return [404, { message: "not found" }];
    if (what === undefined) return [200, { data: { id, title: "t", model: { id: "m" }, time: { created: 1, updated: 2 } } }];
    if (what === "model") seen.models.push(body.model);
    if (what === "message") return pageOf(session, query);
    return what === "prompt" ? [200, { data: take(session, body.text) }] : [200, {}];
  };

  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://x");
    seen.requests.push(`${request.method} ${pathname}`);
    if (request.headers.authorization !== `Basic ${Buffer.from("opencode:secret").toString("base64")}`) return response.writeHead(401).end();
    if (pathname === "/api/event") {
      if (!hasEvents) return response.writeHead(404).end();
      response.writeHead(200, { "Content-Type": "text/event-stream" }).write(": hello\n\n");
      listeners.add(response);
      return request.once("close", () => listeners.delete(response));
    }
    const chunks = await request.toArray();
    const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks)) : {};
    const { promptDelayMs = 0 } = (pathname.endsWith("/prompt") && sessions.get(pathname.split("/")[3])) || {};
    const delayMs = pathname === "/api/session" ? sessionDelayMs : promptDelayMs;
    if (delayMs > 0) await new Promise((done) => setTimeout(done, delayMs));
    const [status, json] = answer(request.method, pathname, searchParams, body);
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(json));
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  const close = () => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  };
  t.after(close);
  return {
    serve: { url: `http://127.0.0.1:${server.address().port}`, password: "secret" },
    seen,
    newSession,
    /** A prompt from somebody else. */
    prompt: (session, text) => take(session, text),
    /** Whether any turn runs. */
    isActive: () => [...sessions.values()].some((session) => session.isActive),
    /** How long it takes to make a session from now on. */
    delaySessions: (ms) => (sessionDelayMs = ms),
    close,
  };
}
