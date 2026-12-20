import type { BridgeStage } from "../../engine/bridgeTypes";
import type { DispatchResult } from "../../engine/dispatcher/dispatcherTypes";
import type { SessionTarget } from "../../shared/bridge/sessionAliases";
import { modelRefForTarget } from "../../shared/providers/opencode/catalog";
import type { OpenCodeServe } from "../../shared/providers/opencode/serveClient";
import {
  bindServeSession,
  isServeSessionActive,
  sendServePrompt,
} from "../../shared/providers/opencode/serveSessions";
import { readTurnOutcome } from "../../shared/providers/opencode/serveTurnOutcome";
import type { DispatchSession } from "./openCodeDispatchSession";

/**
 * One prompt through an OpenCode session to its reply. OpenCode answers
 * a prompt as soon as it is queued, so the turn is followed by polling
 * the session until it is over. The stage walk (`received`, `working`,
 * `writing`) goes out through `setStage`, and the dispatcher pushes
 * `complete` once this returns.
 */

/** Outer bound on one fire-and-forget turn, its wait for the session
 * included: long enough for a cold local model, short enough that a
 * hung backend still ends in a reply. */
export const DISPATCH_TIMEOUT_MS = 10 * 60_000;
const OUTCOME_POLL_MS = 2_000;
/** Outcome reads that may fail in a row before the server counts as
 * gone, which a restart of the managed server looks like from here. */
const MAX_FAILED_READS = 3;

interface SessionTurnArgs {
  target: SessionTarget;
  prompt: string;
  serve: OpenCodeServe;
  session: DispatchSession;
  /** Name the reply is attributed to. */
  alias: string;
  /** When the dispatch gives up. Time queued behind an earlier turn
   * counts toward it, and nothing is sent once it has passed. */
  deadline: number;
  /** Aborted on shutdown. The turn then throws, and the outbound
   * watcher writes the cancelled-by-shutdown reply. */
  signal: AbortSignal;
  setStage: (stage: BridgeStage) => void;
}

/** The last turn this window started on each session. Constraint:
 * OpenCode folds a prompt sent during a turn into that turn, so a
 * second dispatch to a session waits here for the first to end. */
const turnTails = new Map<string, Promise<unknown>>();

const minutes = (ms: number): number => Math.round(ms / 60_000);

/** Wait `ms`, or reject as soon as `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("dispatch aborted"));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("dispatch aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** The reply for a prompt that was never sent because an earlier turn
 * held the session past the deadline. */
function busyResult(args: SessionTurnArgs): DispatchResult {
  return {
    body: `${args.alias} was still answering an earlier prompt in this session after ${minutes(DISPATCH_TIMEOUT_MS)} minutes, so this prompt was not sent.`,
    error: true,
    alias: args.alias,
  };
}

/** Null once this window's earlier turn on the session is over, a busy
 * result when the deadline comes first, and a rejection on abort. */
function waitForSession(prior: Promise<unknown>, args: SessionTurnArgs): Promise<DispatchResult | null> {
  const { signal, deadline } = args;
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("dispatch aborted"));
      return;
    }
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      settle();
    };
    const onAbort = (): void => finish(() => reject(new Error("dispatch aborted")));
    const timer = setTimeout(() => finish(() => resolve(busyResult(args))), Math.max(0, deadline - Date.now()));
    signal.addEventListener("abort", onAbort, { once: true });
    void prior.then(() => finish(() => resolve(null)));
  });
}

export function runSessionTurn(args: SessionTurnArgs): Promise<DispatchResult> {
  const sessionId = args.session.sessionId;
  const prior = turnTails.get(sessionId) ?? Promise.resolve();
  const turn = waitForSession(prior, args).then((early) => early ?? runTurnNow(args));
  // The next dispatch waits for every turn before it that actually ran,
  // whether or not this one gave up first.
  const tail = prior.then(() => turn).then(
    () => undefined,
    () => undefined
  );
  turnTails.set(sessionId, tail);
  void tail.then(() => {
    if (turnTails.get(sessionId) === tail) turnTails.delete(sessionId);
  });
  return turn;
}

async function runTurnNow(args: SessionTurnArgs): Promise<DispatchResult> {
  const { target, prompt, serve, session, alias, deadline, signal, setStage } = args;
  const failed = (body: string): DispatchResult => ({ body, error: true, alias });
  const stopIfAborted = (): void => {
    if (signal.aborted) throw new Error("dispatch aborted");
  };
  const pastDeadline = (): boolean => Date.now() >= deadline;

  // A turn another caller left running would take this prompt as its
  // own, so the prompt waits for the session's agent to stop.
  stopIfAborted();
  while (await isServeSessionActive(serve, session.sessionId, signal)) {
    if (pastDeadline()) return busyResult(args);
    await pause(OUTCOME_POLL_MS, signal);
  }
  stopIfAborted();
  if (pastDeadline()) return busyResult(args);

  const bound = await bindServeSession(
    serve,
    session.sessionId,
    modelRefForTarget(target, session.route),
    signal
  );
  stopIfAborted();
  if (!bound.ok) return failed(`Could not ready the session: ${bound.error}`);
  // Nothing is sent once the dispatch's time is up.
  if (pastDeadline()) return busyResult(args);

  const sent = await sendServePrompt(serve, session.sessionId, prompt, signal);
  stopIfAborted();
  if (!sent.ok) return failed(`opencode serve did not take the prompt: ${sent.error}`);
  setStage("received");

  let failedReads = 0;
  while (!pastDeadline()) {
    await pause(Math.min(OUTCOME_POLL_MS, Math.max(0, deadline - Date.now())), signal);
    if (pastDeadline()) break;
    const outcome = await readTurnOutcome(serve, session.sessionId, sent.data, signal);
    stopIfAborted();
    if (!outcome.ok) {
      if (++failedReads >= MAX_FAILED_READS) {
        return failed(`opencode serve stopped answering: ${outcome.error}`);
      }
      continue;
    }
    failedReads = 0;
    if (outcome.data.state === "running") {
      setStage("working");
      continue;
    }
    if (outcome.data.state === "failed") return failed(outcome.data.error);
    setStage("writing");
    return { body: outcome.data.text, alias };
  }
  return failed(
    `Dispatch to ${alias} passed the ${minutes(DISPATCH_TIMEOUT_MS)}-minute limit. ` +
      "The turn may still finish. An empty prompt on the same session reads back its latest reply."
  );
}
