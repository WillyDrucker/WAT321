import { requestedTimeoutSec, timeoutMsFor } from "../dispatchTimeout.mjs";
import { errorResult, textResult } from "../mcpResults.mjs";
import { findInstance, readServe } from "../routesConfig.mjs";
import { withOpenCodeHeartbeat } from "./heartbeat.mjs";
import { modelRefFor, readLatestReply } from "./serveApi.mjs";
import { readAliases } from "./sessionAliases.mjs";
import { createAliasedSession } from "./sessions.mjs";
import { runSessionTurn } from "./sessionTurn.mjs";

/**
 * `wat321_ask` handler for the opencode and local targets. A prompt
 * runs in a session: the alias the caller names, else the active alias
 * the EH menu tracks, else a session created on the spot. An empty
 * prompt with a session reads that session's latest reply back without
 * another generation. Every dispatch goes through a session, so the
 * reply keeps its conversation context and the widget shows the model
 * the session is bound to.
 */

function kindOf(target) {
  return target === "local" ? "local" : "remote";
}

/** Read the latest reply of a session without sending anything. */
async function retrieveLatestReply(target, sessionAlias) {
  const aliasEntry = readAliases()[target]?.[sessionAlias];
  if (!aliasEntry) {
    return errorResult(`Session alias '${sessionAlias}' not found for target=${target}.`);
  }
  const serve = readServe();
  if (serve.unavailable) return errorResult(serve.unavailable);
  const latest = await readLatestReply(serve, aliasEntry.sessionId);
  if (!latest.ok) return errorResult(`Could not read session ${sessionAlias}: ${latest.error}`);
  return textResult(latest.data ?? `Session ${sessionAlias} has no reply yet.`);
}

/** The alias to dispatch through: the explicit `session` arg, else
 * the active alias the EH menu tracks for this target. */
function resolveSessionAlias(target, sessionAlias) {
  if (sessionAlias !== null) return sessionAlias;
  const map = readAliases();
  const active = map.activeAliases?.[target] ?? null;
  return active && map[target]?.[active] ? active : null;
}

/** One line for the caller when the session its prompt runs in is
 * bound to a route other than the one it named, else empty. A session
 * keeps the route it was created on, so the named route does not
 * answer. `named_instance_id` is the route the alias router matched. */
export function boundRouteNote(target, args) {
  const namedId = typeof args?.named_instance_id === "string" ? args.named_instance_id : null;
  if (namedId === null) return "";
  const alias = resolveSessionAlias(target, typeof args?.session === "string" ? args.session : null);
  const entry = alias === null ? null : readAliases()[target]?.[alias];
  if (!entry) return "";
  const bound = findInstance(entry.instanceId, kindOf(target));
  const named = findInstance(namedId, kindOf(target));
  if (!bound || named?.id !== namedId || bound.id === namedId) return "";
  return (
    `Note: session ${alias} runs on ${bound.alias}, the route it was created on, so ${bound.alias} answers and not ${named.alias}. ` +
    `For ${named.alias}, start a session on it first: wat321_session({target:'${target}', action:'create', instance_id:'${named.id}'}).`
  );
}

function withNote(result, note) {
  if (note.length === 0 || result.content?.[0]?.type !== "text") return result;
  const [first, ...rest] = result.content;
  return { ...result, content: [{ ...first, text: `${first.text}\n\n${note}` }, ...rest] };
}

/** Run the prompt in the aliased session under the OpenCode heartbeat.
 * `deadline` is when the caller's wait ends, and `signal` aborts when
 * the caller drops the call. */
async function dispatchToSession(target, alias, prompt, { timeoutMs, deadline, signal }) {
  const aliasEntry = readAliases()[target]?.[alias];
  if (!aliasEntry) {
    return errorResult(
      `Session alias '${alias}' not found for target=${target}. Create it first via wat321_session({target:'${target}', action:'create'}).`
    );
  }
  const serve = readServe();
  if (serve.unavailable) return errorResult(serve.unavailable);
  // The route the session was created on, so it keeps its model when
  // the user's active route moves on.
  const instance = findInstance(aliasEntry.instanceId, kindOf(target));
  const meta = {
    alias: instance?.alias || (target === "local" ? "Local LLM" : "OpenCode"),
    // Null when no route resolved. The heartbeat writer then leaves
    // last-used.json alone and the widget keeps its prior entry.
    instanceId: instance?.id || null,
    sessionId: aliasEntry.sessionId,
    dataRetention: instance?.dataRetention || (target === "local" ? "local" : "retained"),
    model: instance?.model || "",
    timeoutMs,
    // The engine heartbeat the bridge stage coordinator walks needs both.
    target,
    waitMode: "standard",
  };
  const result = await withOpenCodeHeartbeat(meta, (updateProgress) =>
    runSessionTurn({
      serve,
      sessionId: aliasEntry.sessionId,
      model: modelRefFor(target, instance),
      prompt,
      deadline,
      onProgress: updateProgress,
      signal,
    })
  );
  if (result.ok) return textResult(result.text);
  const waitedSec = Math.round(timeoutMs / 1000);
  // A cancelled call's result reaches nobody, so it only records what
  // became of the prompt.
  if (result.cancelled) {
    if (result.sent === null) {
      return textResult(
        `Wait cancelled while the prompt was being sent, so it may have reached session ${alias}. If it did, its reply stays there.`
      );
    }
    return textResult(
      result.sent
        ? `Wait cancelled. The turn is still running in session ${alias}, and its reply stays there.`
        : "Wait cancelled. Nothing was sent."
    );
  }
  if (result.busy) {
    return errorResult(
      `${meta.alias} was still answering an earlier prompt in session ${alias} after ${waitedSec}s, so this prompt was not sent. ` +
        `Send it again once that turn ends, or start another session with wat321_session({target:'${target}', action:'create'}).`
    );
  }
  if (result.timedOut) {
    return errorResult(
      `No reply from ${meta.alias} within ${waitedSec}s. The turn is still running in session ${alias}. ` +
        `Read its reply later with wat321_ask({alias:'${meta.alias}', session:'${alias}', prompt:''}), and do not send the prompt again.`
    );
  }
  return errorResult(`Session dispatch failed: ${result.error}`);
}

/** `signal` aborts when the caller cancels the call. */
export async function handleAsk(args, signal) {
  const target = args?.target;
  const prompt = typeof args?.prompt === "string" ? args.prompt : "";
  const sessionAlias = typeof args?.session === "string" ? args.session : null;
  if (prompt.trim().length === 0) {
    if (sessionAlias === null) {
      return errorResult(
        `Expected a non-empty 'prompt' argument for target=${target}. (Empty prompt is only valid with session=<alias> for retrieving the latest reply.)`
      );
    }
    return retrieveLatestReply(target, sessionAlias);
  }

  // The wait is measured from here, so creating a session and queueing
  // behind an earlier turn both come out of the caller's budget.
  const timeoutMs = timeoutMsFor(requestedTimeoutSec(args));
  const deadline = Date.now() + timeoutMs;
  const instanceId = typeof args?.instance_id === "string" ? args.instance_id : null;
  // Read before a session is created: a new one starts on the named route.
  const note = boundRouteNote(target, args);

  let alias = resolveSessionAlias(target, sessionAlias);
  if (alias === null) {
    // No session named and none active, as after a RESET from the
    // menu: start one and make it the active alias.
    const created = await createAliasedSession(target, instanceId, { signal, deadline });
    if (created.cancelled) return textResult("Wait cancelled. Nothing was sent.");
    if (!created.ok) return errorResult(`Auto-create session failed: ${created.error}`);
    alias = created.alias;
  }

  return withNote(await dispatchToSession(target, alias, prompt, { timeoutMs, deadline, signal }), note);
}
