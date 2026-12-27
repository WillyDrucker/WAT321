import { isJsonObject, numberIn, objectIn, objectsIn, textIn, type JsonObject } from "../../../engine/json";
import type { ModelRef } from "./catalog";
import { WAT321_RESEARCH_AGENT } from "./configBuilder";
import { serveRequest, type OpenCodeServe, type ServeLimits, type ServeResult } from "./serveClient";
import { textOf, type SentPrompt } from "./serveTurnOutcome";

/** The sessions of the managed `opencode serve`. A session has the model and the agent, not the prompt. */

/** How far back to look for the newest answer that has what's asked for. */
const NEWEST_ANSWERS = 20;

/** Makes a session on `model`, or on OpenCode's own choice, and returns its id. */
export async function createServeSession(
  serve: OpenCodeServe,
  model: ModelRef | null,
  limits: ServeLimits
): Promise<ServeResult<string>> {
  const body = { agent: WAT321_RESEARCH_AGENT, ...(model && { model }) };
  const made = await serveRequest(serve, "POST", "/api/session", { ...limits, body });
  if (!made.ok) return made;
  const id = textIn(objectIn(made.data, "data"), "id");
  return id === null
    ? { ok: false, status: 200, error: "opencode serve made a session and gave no id for it" }
    : { ok: true, data: id };
}

/** Puts a session on its route's model and on our agent. One that is there already stays as it is. */
export async function bindServeSession(
  serve: OpenCodeServe,
  sessionId: string,
  model: ModelRef | null,
  limits: ServeLimits
): Promise<ServeResult<unknown>> {
  if (model !== null) {
    const switched = await serveRequest(serve, "POST", `/api/session/${sessionId}/model`, { ...limits, body: { model } });
    if (!switched.ok) return switched;
  }
  return serveRequest(serve, "POST", `/api/session/${sessionId}/agent`, { ...limits, body: { agent: WAT321_RESEARCH_AGENT } });
}

/** Whether a turn is running in a session. A server that doesn't know the question has no such list, and
 * then nothing is held back for it. */
export async function isServeSessionActive(
  serve: OpenCodeServe,
  sessionId: string,
  limits: ServeLimits
): Promise<ServeResult<boolean>> {
  const list = await serveRequest(serve, "GET", "/api/session/active", limits);
  if (!list.ok) return list.status === 404 ? { ok: true, data: false } : list;
  return { ok: true, data: Object.hasOwn(objectIn(list.data, "data") ?? {}, sessionId) };
}

/** Queues a prompt. The server takes it at once, and the answer comes later. */
export async function sendServePrompt(
  serve: OpenCodeServe,
  sessionId: string,
  text: string,
  limits: ServeLimits
): Promise<ServeResult<SentPrompt>> {
  const taken = await serveRequest(serve, "POST", `/api/session/${sessionId}/prompt`, { ...limits, body: { text } });
  if (!taken.ok) return taken;
  const message = objectIn(taken.data, "data");
  const sentAt = numberIn(objectIn(message, "time"), "created");
  return sentAt === null
    ? { ok: false, status: 200, error: "opencode serve took the prompt and gave no time for it" }
    : { ok: true, data: { id: textIn(message, "id"), sentAt } };
}

/** The newest answers of a session, the newest first. */
async function newestAnswers(serve: OpenCodeServe, sessionId: string, limits: ServeLimits): Promise<ServeResult<JsonObject[]>> {
  const path = `/api/session/${sessionId}/message?type=assistant&order=desc&limit=${NEWEST_ANSWERS}`;
  const page = await serveRequest(serve, "GET", path, limits);
  return page.ok ? { ok: true, data: objectsIn(page.data, "data") } : page;
}

/** The last answer that has any text, or null in a session without one. */
export async function readLatestReply(serve: OpenCodeServe, sessionId: string): Promise<ServeResult<string | null>> {
  const answers = await newestAnswers(serve, sessionId, {});
  return answers.ok ? { ok: true, data: answers.data.map(textOf).find((text) => text !== "") ?? null } : answers;
}

/** The tokens a session holds, counted the way OpenCode's own client does: all that the newest finished
 * step read and wrote. Zero before the first answer, and null when nobody knows. */
export async function readServeContextFill(serve: OpenCodeServe, sessionId: string, timeoutMs: number): Promise<number | null> {
  const answers = await newestAnswers(serve, sessionId, { timeoutMs });
  if (!answers.ok) return null;
  const tokens = answers.data.map((answer) => objectIn(answer, "tokens")).find((used) => (numberIn(used, "output") ?? 0) > 0);
  if (tokens === undefined) return 0;
  const cache = objectIn(tokens, "cache");
  const parts = [...["input", "output", "reasoning"].map((key) => numberIn(tokens, key)), numberIn(cache, "read"), numberIn(cache, "write")];
  return parts.reduce<number>((sum, part) => sum + (part ?? 0), 0);
}

export interface ServeSession {
  id: string;
  title: string | null;
  modelId: string | null;
  updatedAt: number | null;
}

/** The sessions the server still has of these. */
export async function readServeSessions(serve: OpenCodeServe, ids: readonly string[]): Promise<ServeSession[]> {
  const answers = await Promise.all(ids.map((id) => serveRequest(serve, "GET", `/api/session/${id}`)));
  return answers.flatMap((answer) => {
    const session = answer.ok ? answer.data.data : null;
    const id = isJsonObject(session) ? textIn(session, "id") : null;
    if (!isJsonObject(session) || id === null) return [];
    const time = objectIn(session, "time");
    return [
      {
        id,
        title: textIn(session, "title"),
        modelId: textIn(objectIn(session, "model"), "id"),
        updatedAt: numberIn(time, "updated") ?? numberIn(time, "created"),
      },
    ];
  });
}
