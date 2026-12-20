import type { ModelRef } from "./catalog";
import { WAT321_RESEARCH_AGENT } from "./configBuilder";
import { serveRequest, type OpenCodeServe, type ServeResult } from "./serveClient";
import type { SentPrompt, ServeMessage } from "./serveTurnOutcome";

/**
 * Session calls against the managed `opencode serve`: create, bind to a
 * route, prompt, and read the figures the status bar shows. A prompt
 * returns once queued, and `serveTurnOutcome.ts` reads how its turn
 * ended. The session, not the prompt, carries the model and the agent.
 */

/** Assistant messages read to find the newest finished step. */
const FILL_PAGE_LIMIT = 20;

export interface ServeSession {
  id: string;
  title?: string;
  model?: { id?: string; providerID?: string };
  time?: { created?: number; updated?: number };
}

/** Create a session on `model` under the research agent. */
export async function createServeSession(
  serve: OpenCodeServe,
  model: ModelRef | null,
  signal?: AbortSignal
): Promise<ServeResult<string>> {
  const res = await serveRequest<{ data?: { id?: unknown } }>(serve, "POST", "/api/session", {
    body: { agent: WAT321_RESEARCH_AGENT, ...(model ? { model } : {}) },
    signal,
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
export async function bindServeSession(
  serve: OpenCodeServe,
  sessionId: string,
  model: ModelRef | null,
  signal?: AbortSignal
): Promise<ServeResult<null>> {
  if (model) {
    const switched = await serveRequest<null>(serve, "POST", `/api/session/${sessionId}/model`, {
      body: { model },
      signal,
    });
    if (!switched.ok) return switched;
  }
  return serveRequest<null>(serve, "POST", `/api/session/${sessionId}/agent`, {
    body: { agent: WAT321_RESEARCH_AGENT },
    signal,
  });
}

/** True while the session's agent is running. False when the server
 * cannot say, so one without the route never holds a prompt back. */
export async function isServeSessionActive(
  serve: OpenCodeServe,
  sessionId: string,
  signal?: AbortSignal
): Promise<boolean> {
  const res = await serveRequest<{ data?: unknown }>(serve, "GET", "/api/session/active", {
    signal,
  });
  const active = res.ok ? res.data?.data : null;
  return typeof active === "object" && active !== null && sessionId in active;
}

/** Queue a prompt. Constraint: one sent while the agent is running
 * waits in the session's inbox and joins that turn, with no `idle`
 * marker between the two. */
export async function sendServePrompt(
  serve: OpenCodeServe,
  sessionId: string,
  text: string,
  signal?: AbortSignal
): Promise<ServeResult<SentPrompt>> {
  const res = await serveRequest<{ data?: { id?: unknown; time?: { created?: unknown } } }>(
    serve,
    "POST",
    `/api/session/${sessionId}/prompt`,
    { body: { text }, signal }
  );
  if (!res.ok) return res;
  const sentAt = res.data?.data?.time?.created;
  if (typeof sentAt !== "number") {
    return { ok: false, status: 200, error: "opencode serve accepted the prompt without a timestamp" };
  }
  const id = res.data?.data?.id;
  return { ok: true, data: { id: typeof id === "string" ? id : null, sentAt } };
}

/** Tokens the session's context holds, the way OpenCode's own client
 * counts them: everything the newest finished assistant step read and
 * wrote. Zero before the first reply, null when the read failed. */
export async function readServeContextFill(
  serve: OpenCodeServe,
  sessionId: string,
  timeoutMs: number
): Promise<number | null> {
  const page = await serveRequest<{ data?: ServeMessage[] }>(
    serve,
    "GET",
    `/api/session/${sessionId}/message?type=assistant&order=desc&limit=${FILL_PAGE_LIMIT}`,
    { timeoutMs }
  );
  if (!page.ok) return null;
  for (const message of page.data?.data ?? []) {
    const t = message.tokens;
    if (!t || (t.output ?? 0) <= 0) continue;
    return (
      (t.input ?? 0) +
      (t.output ?? 0) +
      (t.reasoning ?? 0) +
      (t.cache?.read ?? 0) +
      (t.cache?.write ?? 0)
    );
  }
  return 0;
}

/** The sessions behind `ids`, skipping any the server no longer has. */
export async function readServeSessions(
  serve: OpenCodeServe,
  ids: readonly string[]
): Promise<ServeSession[]> {
  const found = await Promise.all(
    ids.map(async (id) => {
      const res = await serveRequest<{ data?: ServeSession }>(serve, "GET", `/api/session/${id}`);
      return res.ok && res.data?.data ? res.data.data : null;
    })
  );
  return found.filter((session): session is ServeSession => session !== null);
}
