import type { ModelRef } from "./catalog";
import type { OpenCodeServe, ServeLimits } from "./serveClient";
import { mayHaveArrived } from "./serveClient";
import { bindServeSession, isServeSessionActive, sendServePrompt } from "./serveSessions";
import { readTurnOutcome, type SentPrompt } from "./serveTurnOutcome";
import { followTurnEvents } from "./turnEvents";

/**
 * One prompt through an OpenCode session to its answer. OpenCode returns as soon as a prompt is queued, so
 * the session is asked again and again until the turn is over. Its events only cut the waiting short.
 */

const LOOK_INTERVAL_MS = 2_000;
/** A restart of the managed server looks like this many looks without an answer. */
const MOST_MISSES = 3;

export type TurnEnd =
  | { end: "answered"; text: string }
  | { end: "failed"; reason: string }
  /** An earlier turn had the session for all of the time, so nothing was sent. */
  | { end: "busy" }
  /** The server never said whether it took the prompt. */
  | { end: "unsure"; reason: string }
  /** The time was up first. The turn goes on, and its answer stays in the session. */
  | { end: "unanswered" }
  | { end: "cancelled" };

export interface TurnRequest {
  serve: OpenCodeServe;
  sessionId: string;
  /** Null leaves the session on the model it has. */
  model: ModelRef | null;
  prompt: string;
  /** When the caller stops waiting. Waiting for the session counts, and nothing is sent after it. */
  deadline: number;
  signal: AbortSignal;
  onStage: (stage: "received" | "working" | "writing") => void;
  onText: (chars: number) => void;
}

/** The last turn of each session that this process started. */
const lastTurns = new Map<string, Promise<unknown>>();

/** FRICTION: OpenCode answers a prompt that arrives during a turn together with that turn. So one waits
 * here for the earlier ones of this process, and then until the session is idle for anybody else's. */
export function runSessionTurn(request: TurnRequest): Promise<TurnEnd> {
  const { sessionId } = request;
  const earlier = lastTurns.get(sessionId) ?? Promise.resolve();
  const turn = isOverInTime(earlier, request).then((isFree) => (isFree ? sendAndFollow(request) : notSent(request)));
  // The next one waits for all that ran before it, also when this one gave up.
  const last = Promise.allSettled([earlier, turn]);
  lastTurns.set(sessionId, last);
  void last.then(() => {
    if (lastTurns.get(sessionId) === last) lastTurns.delete(sessionId);
  });
  return turn;
}

/** False when the deadline or the caller's cancel comes before the end of the earlier turns. */
function isOverInTime(earlier: Promise<unknown>, { deadline, signal }: TurnRequest): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const settle = (isFree: boolean): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", giveUp);
      resolve(isFree);
    };
    const giveUp = (): void => settle(false);
    const timer = setTimeout(giveUp, Math.max(0, deadline - Date.now()));
    signal.addEventListener("abort", giveUp);
    void earlier.then(() => settle(true));
  });
}

function notSent({ signal }: TurnRequest): TurnEnd {
  return signal.aborted ? { end: "cancelled" } : { end: "busy" };
}

async function sendAndFollow(request: TurnRequest): Promise<TurnEnd> {
  const { serve, sessionId, model, prompt, deadline, signal, onStage, onText } = request;
  const pause = new Pause(deadline, signal);
  const isTimeUp = (): boolean => signal.aborted || Date.now() >= deadline;
  const limits = (): ServeLimits => ({ signal, timeoutMs: Math.max(1, deadline - Date.now()) });

  for (let misses = 0; ; await pause.for(LOOK_INTERVAL_MS)) {
    if (isTimeUp()) return notSent(request);
    const active = await isServeSessionActive(serve, sessionId, limits());
    if (isTimeUp()) return notSent(request);
    if (active.ok && !active.data) break;
    misses = active.ok ? 0 : misses + 1;
    if (!active.ok && misses === MOST_MISSES) {
      return { end: "failed", reason: `opencode serve doesn't answer, so the prompt was not sent: ${active.error}` };
    }
  }
  const bound = await bindServeSession(serve, sessionId, model, limits());
  if (isTimeUp()) return notSent(request);
  if (!bound.ok) return { end: "failed", reason: `Could not ready the session, so the prompt was not sent: ${bound.error}` };

  const closeEvents = await followTurnEvents(serve, sessionId, { onText, onEnd: () => pause.end() }, deadline - Date.now());
  try {
    if (isTimeUp()) return notSent(request);
    const sent = await sendServePrompt(serve, sessionId, prompt, limits());
    if (signal.aborted) return { end: "cancelled" };
    if (!sent.ok) {
      return mayHaveArrived(sent)
        ? { end: "unsure", reason: sent.error }
        : { end: "failed", reason: `opencode serve did not take the prompt: ${sent.error}` };
    }
    onStage("received");
    return await follow(sent.data, request, pause, limits);
  } finally {
    closeEvents();
  }
}

async function follow(
  prompt: SentPrompt,
  { serve, sessionId, deadline, signal, onStage }: TurnRequest,
  pause: Pause,
  limits: () => ServeLimits
): Promise<TurnEnd> {
  for (let misses = 0; ; ) {
    await pause.for(LOOK_INTERVAL_MS);
    if (signal.aborted) return { end: "cancelled" };
    if (Date.now() >= deadline) return { end: "unanswered" };
    const outcome = await readTurnOutcome(serve, sessionId, prompt, limits());
    if (signal.aborted) return { end: "cancelled" };
    if (!outcome.ok) {
      if (++misses === MOST_MISSES) return { end: "failed", reason: `opencode serve stopped answering: ${outcome.error}` };
      continue;
    }
    misses = 0;
    if (outcome.data.state === "failed") return { end: "failed", reason: outcome.data.error };
    if (outcome.data.state === "done") {
      onStage("writing");
      return { end: "answered", text: outcome.data.text };
    }
    onStage("working");
  }
}

/** A wait that ends early once the turn is over or the caller gives up, and never outlasts the deadline. */
class Pause {
  private wake: (() => void) | null = null;
  /** The end came while nobody waited, so the next wait is none. */
  private isDue = false;

  constructor(
    private readonly deadline: number,
    signal: AbortSignal
  ) {
    signal.addEventListener("abort", () => this.end(), { once: true });
  }

  end(): void {
    if (this.wake === null) this.isDue = true;
    else this.wake();
  }

  async for(ms: number): Promise<void> {
    if (!this.isDue) {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, Math.max(0, Math.min(ms, this.deadline - Date.now())));
        this.wake = () => {
          clearTimeout(timer);
          done();
        };
      });
    }
    this.wake = null;
    this.isDue = false;
  }
}
