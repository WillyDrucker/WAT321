import { HEARTBEAT_STALE_MS } from "../../engine/turnHeartbeat";
import type { AppServerClient } from "../appServer/appServerClient";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import { UserCancelError } from "./failureClassifier";
import { consumeCancelFlag, writeInFlightFlag, writeSuppressCodexToast } from "./turnFlags";
import type { HeartbeatWriter } from "./turnHeartbeatWriter";
import type { TurnRollout } from "./turnRollout";

/** Twice before anybody takes the turn for dead, so one can come late. */
const KEEP_ALIVE_MS = HEARTBEAT_STALE_MS / 2;
/** A file that didn't change costs next to nothing, also in a turn that sleeps for hours. */
const ANSWER_LOOK_MS = 2_000;
const CANCEL_LOOK_MS = 500;

interface TurnWatcherDeps {
  envelopeId: string;
  workspacePath: string;
  logger: EpicHandshakeLogger;
  client: AppServerClient;
  /** Nothing else would notice that the app-server is gone. */
  isUntimed: boolean;
  heartbeat: HeartbeatWriter;
  rollout: TurnRollout;
  settle: (fn: () => void) => void;
  sendInterrupt: () => void;
  resolve: (text: string) => void;
  reject: (err: Error) => void;
}

/** Watches for what the app-server doesn't report: that it's gone itself, an answer that's only in the
 * session's file, and the user's cancel. Gives back how to stop. */
export function attachTurnWatchers(deps: TurnWatcherDeps): () => void {
  const watchers = [
    setInterval(() => keepAlive(deps), KEEP_ALIVE_MS),
    setInterval(() => lookForAnswer(deps), ANSWER_LOOK_MS),
    setInterval(() => lookForCancel(deps), CANCEL_LOOK_MS),
  ];
  return () => watchers.forEach(clearInterval);
}

function keepAlive({ client, isUntimed, logger, envelopeId, sendInterrupt, settle, reject, heartbeat, workspacePath }: TurnWatcherDeps): void {
  if (client.isAlive) {
    heartbeat.keepAlive();
    // It counts by its age, so that one from a crash runs out. A long turn needs it to be canceled.
    writeInFlightFlag(workspacePath);
    return;
  }
  if (!isUntimed) return;
  logger.warn(`[untimed-abort] app-server died mid-turn (envelope=${envelopeId}); rejecting so claim + flags release`);
  sendInterrupt();
  settle(() => reject(new Error("Codex app-server died mid-turn during an untimed dispatch")));
}

function lookForAnswer({ rollout, logger, workspacePath, settle, resolve }: TurnWatcherDeps): void {
  const reply = rollout.completedReply();
  if (reply === null) return;
  logger.info(`[recover] silent-completion watcher: rollout shows this turn complete (len=${reply.length}); delivering before stall window`);
  writeSuppressCodexToast(workspacePath);
  settle(() => resolve(reply));
}

function lookForCancel({ workspacePath, sendInterrupt, settle, reject }: TurnWatcherDeps): void {
  if (!consumeCancelFlag(workspacePath)) return;
  sendInterrupt();
  settle(() => reject(new UserCancelError()));
}
