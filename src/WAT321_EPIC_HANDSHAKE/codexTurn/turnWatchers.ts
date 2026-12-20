import type { AppServerClient } from "../appServer/appServerClient";
import { UserCancelError } from "./failureClassifier";
import { consumeCancelFlag, writeInFlightFlag, writeSuppressCodexToast } from "./turnFlags";
import type { HeartbeatWriter } from "./turnHeartbeatWriter";
import type { TurnRollout } from "./turnRollout";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * Three polls that settle a turn on conditions the RPC stream cannot
 * report. Liveness keeps the heartbeat and the in-flight flag fresh
 * while Codex is alive but quiet, and rejects an untimed turn whose
 * app-server died. Silent completion delivers the reply once the turn's
 * rollout shows it complete, ahead of `turn/completed`. Cancel takes
 * the user's cancel sentinel.
 */

/** Half the MCP server's stale window (`ADAPTIVE_STALE_MS` in
 * `WAT321_MCP_SERVER/bin/codex/waitTimings.mjs`), so one late tick does
 * not read there as a dead turn. */
const LIVENESS_HEARTBEAT_MS = 60_000;
/** An unchanged rollout costs one stat, so this can run through a
 * persistent turn's hours of sleep. */
const SILENT_COMPLETION_POLL_MS = 2_000;
const CANCEL_POLL_MS = 500;

interface TurnWatcherDeps {
  envelopeId: string;
  workspacePath: string;
  logger: EpicHandshakeLogger;
  client: AppServerClient;
  /** The turn runs with no stall or hard-cap timer, so nothing else
   * would notice the app-server dying under it. */
  untimed: boolean;
  hb: HeartbeatWriter;
  rollout: TurnRollout;
  isSettled: () => boolean;
  settle: (fn: () => void) => void;
  sendInterrupt: () => void;
  resolve: (text: string) => void;
  reject: (err: Error) => void;
}

/** Start the three watchers. The returned disposer clears them all. */
export function attachTurnWatchers(deps: TurnWatcherDeps): () => void {
  const liveness = startLivenessHeartbeat(deps);
  const silent = startSilentCompletionWatcher(deps);
  const cancel = startCancelWatcher(deps);
  return () => {
    clearInterval(liveness);
    clearInterval(silent);
    clearInterval(cancel);
  };
}

function startLivenessHeartbeat(deps: TurnWatcherDeps): ReturnType<typeof setInterval> {
  const t = setInterval(() => {
    if (deps.isSettled()) return;
    if (!deps.client.isAlive) {
      if (deps.untimed) {
        deps.logger.warn(
          `[untimed-abort] app-server died mid-turn (envelope=${deps.envelopeId}); rejecting so claim + flags release`
        );
        deps.sendInterrupt();
        deps.settle(() =>
          deps.reject(new Error("Codex app-server died mid-turn during an untimed dispatch"))
        );
      }
      return;
    }
    deps.hb.keepAlive();
    // The busy check reads the in-flight flag by age, so that a flag a
    // crash left behind expires. A live turn restamps it, or Cancel and
    // the mid-turn locks would lapse on a long turn.
    writeInFlightFlag(deps.workspacePath);
  }, LIVENESS_HEARTBEAT_MS);
  t.unref?.();
  return t;
}

function startSilentCompletionWatcher(deps: TurnWatcherDeps): ReturnType<typeof setInterval> {
  const t = setInterval(() => {
    if (deps.isSettled()) return;
    const reply = deps.rollout.completedReply();
    if (reply === null) return;
    deps.logger.info(
      `[recover] silent-completion watcher: rollout shows this turn complete (len=${reply.length}); delivering before stall window`
    );
    writeSuppressCodexToast(deps.workspacePath);
    deps.settle(() => deps.resolve(reply));
  }, SILENT_COMPLETION_POLL_MS);
  t.unref?.();
  return t;
}

function startCancelWatcher(deps: TurnWatcherDeps): ReturnType<typeof setInterval> {
  return setInterval(() => {
    if (!consumeCancelFlag(deps.workspacePath)) return;
    deps.sendInterrupt();
    deps.settle(() => deps.reject(new UserCancelError()));
  }, CANCEL_POLL_MS);
}
