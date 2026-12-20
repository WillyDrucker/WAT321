import type { AppServerClient } from "../appServer/appServerClient";
import type { Envelope } from "./envelope";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";
import type { TurnInterruptParams, TurnStartResult } from "../appServer/protocol";

import {
  COMPLETED_TURN_RECOVERY_WINDOW,
  INTERRUPT_RECOVERY_WINDOW,
  LATE_DELIVERY_WINDOW,
  pollRolloutForReply,
  type RecoveryWindow,
} from "./rolloutRecovery";
import { accumulateDelta, assembleTurnReply, type TurnCompleted } from "./turnCompletion";
import { writeProcessingFlag, writeSuppressCodexToast } from "./turnFlags";
import { createHeartbeatWriter } from "./turnHeartbeatWriter";
import { TurnMonitor } from "./turnMonitor";
import type { RpcProgressKind } from "./turnMonitorOptions";
import { announcedSleepMs, completedItemKind } from "./turnMonitorStallWindow";
import { buildTurnStartParams } from "./turnStartParams";
import type { TurnRollout } from "./turnRollout";
import { attachTurnWatchers } from "./turnWatchers";
import { PERSISTENT_EFFORT } from "../codexSettings/codexSessionSettings";
import { HEARTBEAT_LINGER_MS, type BridgeWaitMode } from "../../engine/bridgeTypes";

/**
 * Runs one Codex turn to its reply. It wires the RPC progress stream
 * into a `TurnMonitor`, keeps the status-bar heartbeat fresh, and
 * settles exactly once: on `turn/completed`, on a reply recovered from
 * the rollout, on the user's cancel, or on a failure.
 *
 * Every rollout read goes through the attempt's own `TurnRollout`,
 * which shows nothing an earlier turn wrote, so a recovery can never
 * deliver the previous answer as this one's.
 */

/** Adaptive holds every stall window at or above this, so a reasoning
 * gap that writes nothing to the rollout is not read as a stall. */
const ADAPTIVE_STALL_FLOOR_MS = 120_000;
/** Adaptive extends while Codex makes progress. Mirrors the MCP-side
 * adaptive ceiling, so neither side cuts the turn before the other. */
const ADAPTIVE_HARD_CAP_MS = 30 * 60_000;

interface TurnRunnerOptions {
  client: AppServerClient;
  threadId: string;
  env: Envelope;
  workspacePath: string;
  wsHash: string;
  logger: EpicHandshakeLogger;
  /** Resolved at dispatch. Adaptive widens the monitor's timers and
   * Fire-and-Forget lifts them. */
  waitMode: BridgeWaitMode;
  /** This attempt's view of the rollout, opened before it runs. */
  rollout: TurnRollout;
}

export function runTurnOnce(opts: TurnRunnerOptions): Promise<string> {
  const { client, threadId, env, workspacePath, wsHash, logger, waitMode, rollout } = opts;
  return new Promise((resolve, reject) => {
    const itemText: Map<string, string> = new Map();
    const hb = createHeartbeatWriter({ envelopeId: env.id, wsHash, waitMode, logger });
    let settled = false;

    const cleanup = (): void => {
      deltaSub.dispose();
      completedSub.dispose();
      turnStartedSub.dispose();
      itemStartedSub.dispose();
      itemCompletedSub.dispose();
      disposeWatchers();
      monitor.stop();
      hb.scheduleCleanup(HEARTBEAT_LINGER_MS);
    };

    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      // However the turn ended, the status bar finishes its walk from
      // a `complete` heartbeat instead of waiting out an orphan grace.
      hb.write("complete");
      cleanup();
      fn();
    };

    // Codex refuses an interrupt that does not name the turn, so one
    // asked for before `turn/start` answers has nothing to send.
    let turnId: string | null = null;
    const sendInterrupt = (): void => {
      if (turnId === null) return;
      const interruptParams: TurnInterruptParams = { threadId, turnId };
      client.sendRequest("turn/interrupt", interruptParams).catch(() => {
        // best-effort
      });
    };

    /** Every recovery site polls the turn's rollout and delivers the
     * same way. Only the window, the log label, and the give-up path
     * differ. */
    const recoverFromRollout = (
      window: RecoveryWindow,
      logLabel: string,
      onTimeout: () => void
    ): void => {
      pollRolloutForReply({
        window,
        rollout,
        isSettled: () => settled,
        onRecovered: (text) => {
          logger.info(`${logLabel} (len=${text.length})`);
          writeSuppressCodexToast(workspacePath);
          settle(() => resolve(text));
        },
        onTimeout,
      });
    };

    /** After the first recovery gives up on a stall or hard cap, watch
     * longer in the background instead of rejecting. Codex often lands
     * a real reply after a perceived stall, and the caller's wait has
     * already returned, so a late reply simply arrives in the inbox.
     * The turn is rejected as stuck only when that window runs out. */
    const startLateDeliveryWatch = (rejectReason: string): void => {
      if (settled) return;
      logger.info(
        `[monitor] initial recovery exhausted, opening ${LATE_DELIVERY_WINDOW.deadlineMs / 60_000}-min late-delivery watch`
      );
      recoverFromRollout(LATE_DELIVERY_WINDOW, "[monitor] late delivery recovered", () =>
        settle(() => reject(new Error(rejectReason)))
      );
    };

    const turnParams = buildTurnStartParams(threadId, env, workspacePath, wsHash);
    // Fire-and-Forget asked for "the reply lands when it lands", and a
    // persistent turn sleeps between checks for longer than any stall
    // window, so a timer defeats either one.
    const untimed =
      waitMode === "fire-and-forget" || turnParams.effort === PERSISTENT_EFFORT;
    const isAdaptive = waitMode === "adaptive";

    const monitor = new TurnMonitor({
      rollout,
      logger,
      untimed,
      stallFloorMs: isAdaptive ? ADAPTIVE_STALL_FLOOR_MS : undefined,
      hardCapMs: isAdaptive ? ADAPTIVE_HARD_CAP_MS : undefined,
      onProgress: (stage, info) => hb.write(stage, info),
      onStall: (reason) => {
        sendInterrupt();
        recoverFromRollout(
          INTERRUPT_RECOVERY_WINDOW,
          "[monitor] stall recovered via rollout fallback",
          () => startLateDeliveryWatch(reason)
        );
      },
      onHardCap: () => {
        sendInterrupt();
        recoverFromRollout(
          INTERRUPT_RECOVERY_WINDOW,
          "[monitor] hard cap recovered via rollout fallback",
          () => startLateDeliveryWatch("Codex exceeded max turn duration")
        );
      },
    });
    monitor.start();
    // Shows the first stage at once, ahead of the first RPC signal.
    hb.write("dispatched");

    const observeRpc = (signal: RpcProgressKind): void => monitor.observeRpcProgress(signal);
    const turnStartedSub = client.onNotification("turn/started", () => observeRpc("turn-started"));
    // The app-server emits items only for the active turn.
    const itemStartedSub = client.onNotification("item/started", (params) => {
      monitor.observeSleep(announcedSleepMs(params));
      observeRpc("item-started");
    });
    const itemCompletedSub = client.onNotification("item/completed", (params) =>
      observeRpc(completedItemKind(params))
    );

    let processingSignaled = false;
    const deltaSub = client.onNotification("item/agentMessage/delta", (params) => {
      observeRpc("delta");
      if (!processingSignaled) {
        // The first delta means Codex is producing output, so the
        // status bar moves from sending to processing. The writing
        // stage is left to the rollout poll: Codex streams commentary
        // and the final answer alike, and a delta does not say which.
        writeProcessingFlag(workspacePath);
        processingSignaled = true;
      }
      accumulateDelta(itemText, params);
    });

    const completedSub = client.onNotification("turn/completed", (params) => {
      monitor.forceStage("complete");
      const outcome = assembleTurnReply(params as TurnCompleted, itemText);
      if (outcome.kind === "reply") {
        writeSuppressCodexToast(workspacePath);
        settle(() => resolve(outcome.text));
        return;
      }
      recoverFromRollout(
        COMPLETED_TURN_RECOVERY_WINDOW,
        `[recover] ${outcome.logLabel} but rollout has fresh reply`,
        () => settle(() => reject(outcome.failure))
      );
    });

    const disposeWatchers = attachTurnWatchers({
      envelopeId: env.id,
      workspacePath,
      logger,
      client,
      untimed,
      hb,
      rollout,
      isSettled: () => settled,
      settle,
      sendInterrupt,
      resolve,
      reject,
    });

    // The reply arrives through `turn/completed` above. A rejection
    // here means the turn never started, so its rollout view is empty
    // and no recovery has anything to deliver.
    client
      .sendRequest("turn/start", turnParams)
      .then((started) => {
        turnId = (started as TurnStartResult).turn?.id ?? null;
      })
      .catch((err) => {
        settle(() => reject(err));
      });
  });
}
