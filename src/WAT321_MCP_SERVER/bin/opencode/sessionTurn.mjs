import { tapSessionEvents } from "./eventTap.mjs";
import { bindSession, isSessionActive, readTurnOutcome, sendPrompt } from "./serveApi.mjs";

/**
 * One prompt through an OpenCode session to its reply, for a sync
 * dispatch. OpenCode answers a prompt as soon as it is queued, so the
 * turn is followed by polling the session until it is over, with the
 * event tap cutting the wait short and feeding live progress. MJS
 * counterpart to
 * `src/WAT321_OPENCODE_ROUTES/dispatch/openCodeSessionTurn.ts`.
 */

const OUTCOME_POLL_MS = 2_000;
/** Outcome reads that may fail in a row before the server counts as
 * gone, which a restart of the managed server looks like from here. */
const MAX_FAILED_READS = 3;

/** The last turn this process started on each session. Constraint:
 * OpenCode folds a prompt sent during a turn into that turn, so a
 * second call to a session waits here for the first to end. */
const turnTails = new Map();

/** Resolves `{ ok: true, text }`, `{ ok: false, error }`, or one of
 * three ways a wait ends early. `timedOut`: the wait ran out with the
 * turn still going, and its reply stays in the session for a later
 * read. `busy`: an earlier turn outlasted the wait, so nothing was
 * sent. `cancelled`: the caller dropped the call, with `sent` true or
 * false for whether the prompt went out, and null when the cancel came
 * while the prompt was on its way. `deadline` is when the caller's wait
 * ends, and time queued behind an earlier turn counts toward it. */
export function runSessionTurn(args) {
  const prior = turnTails.get(args.sessionId) ?? Promise.resolve();
  const turn = waitForSession(prior, args).then((early) => early ?? runTurnNow(args));
  // The next call waits for every turn before it that actually ran,
  // whether or not this one gave up first.
  const tail = prior.then(() => turn).then(
    () => undefined,
    () => undefined
  );
  turnTails.set(args.sessionId, tail);
  void tail.then(() => {
    if (turnTails.get(args.sessionId) === tail) turnTails.delete(args.sessionId);
  });
  return turn;
}

/** Null once this process's earlier turn on the session is over, else
 * how the wait ended first: busy at the deadline, cancelled on abort. */
function waitForSession(prior, { deadline, signal }) {
  if (signal?.aborted) return Promise.resolve({ ok: false, cancelled: true, sent: false });
  return new Promise((resolve) => {
    const finish = (value) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => finish({ ok: false, cancelled: true, sent: false });
    const timer = setTimeout(() => finish({ ok: false, busy: true }), Math.max(0, deadline - Date.now()));
    signal?.addEventListener("abort", onAbort);
    void prior.then(() => finish(null));
  });
}

async function runTurnNow({ serve, sessionId, model, prompt, deadline, onProgress, signal }) {
  // Reassigned each wait, so a turn-end event or a cancel ends it.
  let wake = () => {};
  const onAbort = () => wake();
  signal?.addEventListener("abort", onAbort);
  const cancelled = () => signal?.aborted === true;
  const pastDeadline = () => Date.now() >= deadline;
  const waitUpTo = (ms) =>
    new Promise((resolve) => {
      wake = resolve;
      setTimeout(resolve, Math.max(0, Math.min(ms, deadline - Date.now())));
    });

  let tap = null;
  try {
    // A turn another caller left running would take this prompt as its
    // own, so the prompt waits for the session's agent to stop.
    while (!cancelled() && (await isSessionActive(serve, sessionId, signal))) {
      if (pastDeadline()) return { ok: false, busy: true };
      await waitUpTo(OUTCOME_POLL_MS);
    }
    if (cancelled()) return { ok: false, cancelled: true, sent: false };
    if (pastDeadline()) return { ok: false, busy: true };

    const bound = await bindSession(serve, sessionId, model, signal);
    if (cancelled()) return { ok: false, cancelled: true, sent: false };
    if (!bound.ok) return { ok: false, error: `Could not ready the session: ${bound.error}` };

    tap = await tapSessionEvents(serve, sessionId, { onProgress, onTurnEnd: () => wake() });
    if (cancelled()) return { ok: false, cancelled: true, sent: false };
    // Nothing is sent once the caller's wait is over.
    if (pastDeadline()) return { ok: false, busy: true };
    const sent = await sendPrompt(serve, sessionId, prompt, signal);
    if (cancelled()) return { ok: false, cancelled: true, sent: sent.ok ? true : null };
    if (!sent.ok) {
      return { ok: false, error: `opencode serve did not take the prompt: ${sent.error}` };
    }
    let failedReads = 0;
    while (!pastDeadline()) {
      await waitUpTo(OUTCOME_POLL_MS);
      if (cancelled()) return { ok: false, cancelled: true, sent: true };
      if (pastDeadline()) break;
      const outcome = await readTurnOutcome(serve, sessionId, sent.data, signal);
      if (cancelled()) return { ok: false, cancelled: true, sent: true };
      if (!outcome.ok) {
        if (++failedReads >= MAX_FAILED_READS) {
          return { ok: false, error: `opencode serve stopped answering: ${outcome.error}` };
        }
        continue;
      }
      failedReads = 0;
      if (outcome.data.state === "done") return { ok: true, text: outcome.data.text };
      if (outcome.data.state === "failed") return { ok: false, error: outcome.data.error };
    }
    return { ok: false, timedOut: true };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    tap?.stop();
  }
}
