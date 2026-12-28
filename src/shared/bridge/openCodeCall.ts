import type { BridgeWaitMode } from "../../engine/bridgeTypes";
import type { PromptResult } from "../../engine/mailbox/envelope";
import { modelRefForTarget } from "../providers/opencode/catalog";
import type { OpenCodeServe } from "../providers/opencode/serveClient";
import { createServeSession } from "../providers/opencode/serveSessions";
import { runSessionTurn, type TurnEnd } from "../providers/opencode/sessionTurn";
import { OpenCodeCallDisplay } from "./openCodeBeat";
import { findRoute, managedServe, type Route, type RoutesConfig } from "./routesConfig";
import { nameNewSession, readAliases, sessionNamed, type AliasedSession, type SessionTarget } from "./sessionAliases";

/**
 * One prompt to OpenCode or the local model: it finds the session or makes one, and brings back the answer
 * or why there's none. The bridge's server runs the ones somebody waits for. The others run in a window,
 * since the server ends with its Claude session.
 */
interface OpenCodeCall {
  workspaceId: string;
  id: string;
  target: SessionTarget;
  prompt: string;
  /** The session the caller named, such as S2. */
  session: string | null;
  /** The route a new session starts on. */
  routeId: string | null;
  /** The route the caller asked for by name, or null when it's only the usual one. */
  namedRouteId: string | null;
  waitMode: BridgeWaitMode;
  /** For all of it, making a session and waiting for an earlier turn too. */
  timeoutMs: number;
  signal: AbortSignal;
}

export const NO_SERVER =
  "opencode serve is not running. Open this workspace in VS Code with OpenCode enabled in WAT321 settings, then retry.";
const NO_ENDPOINT = "target=local needs a local endpoint. Set Local Endpoint in WAT321 settings, then retry.";

export async function askOpenCode(call: OpenCodeCall, config: RoutesConfig | null): Promise<PromptResult> {
  const { workspaceId, target, signal } = call;
  const deadline = Date.now() + call.timeoutMs;
  const failed = (body: string): PromptResult => ({ body, error: true });
  const serve = managedServe(config);
  if (serve === null) return failed(config?.openCodeServerIssue || NO_SERVER);
  const known = findSession(call);
  if (typeof known === "string") return failed(known);

  const name = findRoute(config, call.routeId, target)?.alias ?? (target === "local" ? "Local LLM" : "OpenCode");
  const display = new OpenCodeCallDisplay({ workspaceId, id: call.id, target, name, waitMode: call.waitMode, timeoutMs: call.timeoutMs });
  let isAnswered = false;
  try {
    const session = known ?? (await startSession(workspaceId, target, call.routeId, config, serve, { signal, deadline }));
    if (typeof session === "string") return failed(session);
    const route = findRoute(config, session.instanceId, target);
    display.showSession(session.sessionId, route);
    const turn = await runSessionTurn({
      serve,
      sessionId: session.sessionId,
      model: modelRefForTarget(target, route),
      prompt: call.prompt,
      deadline,
      signal,
      onStage: (stage) => display.showStage(stage),
      onText: (chars) => display.showText(chars),
    });
    isAnswered = turn.end === "answered";
    const note = otherRouteNote(route, call, session, config);
    const body = [wordsFor(turn, display.name, target, session.alias, call.timeoutMs), ...(note === null ? [] : [note])].join("\n\n");
    return { body, error: !isAnswered, alias: display.name };
  } finally {
    display.end(isAnswered);
  }
}

type NamedSession = AliasedSession & { alias: string };

/** The session of a call that has one already. Null when it needs a new one, and text when the one it
 * names isn't there. */
function findSession({ workspaceId, target, session }: Pick<OpenCodeCall, "workspaceId" | "target" | "session">): NamedSession | string | null {
  const aliases = readAliases(workspaceId);
  const alias = session ?? aliases.activeAliases[target];
  if (alias === null) return null;
  const found = sessionNamed(aliases, target, alias);
  if (found !== null) return { ...found, alias };
  return `Session alias '${alias}' not found for target=${target}. Create it first via wat321_session({target:'${target}', action:'create'}).`;
}

/** Makes a session on the named route, or else the picked one, and makes it the active one. Returns text
 * when it can't. A caller that has given up by then gets none, or its next prompt would land in there. */
export async function startSession(
  workspaceId: string,
  target: SessionTarget,
  routeId: string | null,
  config: RoutesConfig | null,
  serve: OpenCodeServe,
  { signal, deadline = Infinity }: { signal?: AbortSignal; deadline?: number } = {}
): Promise<NamedSession | string> {
  const route = findRoute(config, routeId, target);
  if (target === "local" && route === null) return NO_ENDPOINT;
  const made = await createServeSession(serve, modelRefForTarget(target, route), {
    signal,
    timeoutMs: Math.max(1, deadline - Date.now()),
  });
  // Asked first, since a request that ran out of time fails without saying why. A timer can come a moment early.
  if (signal?.aborted || Date.now() > deadline - 20) return "The time was up before the session was ready, so the prompt was not sent.";
  if (!made.ok) return `Could not create a session: ${made.error}`;
  const session = { sessionId: made.data, instanceId: route?.id ?? null };
  const alias = nameNewSession(workspaceId, target, session);
  return alias === null
    ? "A session was created but its alias could not be saved, so the prompt was not sent."
    : { ...session, alias };
}

/** What to tell a caller who gets an answer from another model than the one it asked for, or than the session
 * had so far. Null when it's the right one. A session keeps the route it was made on for as long as OpenCode has it. */
export function routeNote(call: Pick<OpenCodeCall, "workspaceId" | "target" | "session" | "namedRouteId">, config: RoutesConfig | null): string | null {
  const session = findSession(call);
  if (session === null || typeof session === "string") return null;
  return otherRouteNote(findRoute(config, session.instanceId, call.target), call, session, config);
}

function otherRouteNote(
  answers: Route | null,
  { target, namedRouteId }: Pick<OpenCodeCall, "target" | "namedRouteId">,
  { alias, instanceId }: NamedSession,
  config: RoutesConfig | null
): string | null {
  if (answers === null) return null;
  const isDropped = instanceId !== null && instanceId !== answers.id;
  const named = config?.instances.find(({ id }) => id === namedRouteId && id !== answers.id);
  if (!isDropped && named === undefined) return null;
  const why = isDropped
    ? `OpenCode no longer offers the route session ${alias} was created on (${instanceId})`
    : `session ${alias} runs on ${answers.alias}, the route it was created on`;
  if (named === undefined) return `Note: ${why}, so ${answers.alias} answers.`;
  return (
    `Note: ${why}, so ${answers.alias} answers and not ${named.alias}. ` +
    `For ${named.alias}, start a session on it first: wat321_session({target:'${target}', action:'create', instance_id:'${named.id}'}).`
  );
}

function wordsFor(turn: TurnEnd, name: string, target: SessionTarget, session: string, timeoutMs: number): string {
  const seconds = Math.round(timeoutMs / 1000);
  const readBack = `wat321_ask({alias:'${name}', session:'${session}', prompt:''})`;
  switch (turn.end) {
    case "answered":
      return turn.text;
    case "busy":
      return (
        `${name} was still answering an earlier prompt in session ${session} after ${seconds}s, so this prompt was not sent. ` +
        `Send it again once that turn ends, or start another session with wat321_session({target:'${target}', action:'create'}).`
      );
    case "unanswered":
      return (
        `No reply from ${name} within ${seconds}s. The turn is still running in session ${session}. ` +
        `Read its reply later with ${readBack}, and do not send the prompt again.`
      );
    case "unsure":
      return (
        `opencode serve did not confirm the prompt (${turn.reason}), so it may have been sent to session ${session} or not. ` +
        `Look for a reply with ${readBack} before you send it again.`
      );
    case "failed":
      return `Session dispatch failed: ${turn.reason}`;
    case "cancelled":
      return "The call was cancelled.";
  }
}
