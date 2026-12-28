import { existsSync } from "node:fs";
import type { BridgeStage, BridgeStageReader, BridgeTarget, BridgeWaitMode } from "../../engine/bridgeTypes";
import type { LateReplyCounter } from "../../engine/mailbox/lateReplyCounter";
import { workspaceHash } from "../../engine/workspaceHash";
import { pickedWaitMode } from "../../shared/bridge/bridgeFlags";
import { readOpenCodeBeat } from "../../shared/bridge/openCodeBeat";
import { isBridgeBusy } from "../bridgeWindowState";
import { loadBridgeThreadRecordIfExists } from "../codexThread/threadRecord";
import { processingFlagPath } from "../epicHandshakePaths";
import { MailPulse } from "./mailPulse";
import { stageIcon } from "./stageIcon";
import { isWaitModeFlashActive } from "./waitModeFlash";

/** How long the tick shows once an answer is back. */
const DELIVERED_MS = 2_000;
/** A walk that ends counts as delivered when the turn ended well this recently. A long walk takes a while. */
const RECENT_SUCCESS_MS = 60_000;
/** A question is on its way for at least this long, or a fast answer would skip it. */
const SENDING_MS = 3_000;

const IDLE_ICON = "$(wat321-epic-handshake)";
const PAUSED_ICON = "$(wat321-square-pause)";

/** Picks the bridge's icon, once a second. What comes first wins, and what blinks goes by the clock. */
export class ItemIcon {
  private readonly mail = new MailPulse();
  private deliveredAt: number | null = null;
  private sendingSince: number | null = null;
  private wasWalking = false;

  constructor(
    private readonly bridgeStage: Pick<BridgeStageReader, "snapshot">,
    private readonly lateReplies: Pick<LateReplyCounter, "snapshot">
  ) {}

  /** An answer of Claude's is finished, which is a good moment to remind of a late reply. */
  onClaudeResponseComplete(): void {
    if (this.lateReplies.snapshot().pendingCount > 0) this.mail.pulseAgain(Date.now());
  }

  pick(workspacePath: string | null): string {
    const { paused, latchedStage, returning, waitMode, heartbeat } = this.bridgeStage.snapshot();
    // Without a folder there's no Codex, and OpenCode shows nothing here.
    if (workspacePath === null) return paused ? PAUSED_ICON : IDLE_ICON;
    const now = Date.now();
    const isFirstHalf = Math.floor(now / 1000) % 2 === 0;
    const blink = (icon: string): string => (isFirstHalf ? icon : "$(wat321-square)");

    const id = workspaceHash(workspacePath);
    const record = loadBridgeThreadRecordIfExists(workspacePath);
    const prefersWalk = pickedWaitMode(id) === "adaptive";
    const walks = walksStages(waitMode, heartbeat?.target ?? "codex", prefersWalk);
    const walkingStage = walks ? latchedStage : null;
    const isProcessing = existsSync(processingFlagPath(id));
    const isSending = this.isSending(isBridgeBusy(workspacePath), isProcessing, returning, now);
    const isDelivered = this.isDelivered(walkingStage !== null, record?.lastSuccessAt ?? null, now);
    const late = this.lateReplies.snapshot();
    if (late.pendingCount === 0) this.mail.reset();

    if (paused) return PAUSED_ICON;
    if (walkingStage !== null) return stageIcon(walkingStage, isFirstHalf, returning);
    // No heartbeat came yet, so a turn that walks begins with the first stage.
    if ((isSending || isProcessing) && walks) return stageIcon("dispatched", isFirstHalf, returning);
    if (isSending) return blink("$(wat321-square-arrow-right)");
    if (isProcessing) return blink("$(wat321-square-info)");
    // Before the way back, or a fast turn would show its arrow between the walk and the tick.
    if (isDelivered) return "$(wat321-square-check)";
    if (returning) return blink("$(wat321-square-arrow-left)");
    const call = readOpenCodeBeat(id);
    if (call !== null) {
      return walksStages(call.waitMode, "opencode", prefersWalk)
        ? stageIcon(stageAfter(now - call.startedAtMs), isFirstHalf, false)
        : blink("$(wat321-square-arrow-right)");
    }
    if (isWaitModeFlashActive(now, id)) return "$(wat321-square-bolt)";
    const mail = late.pendingCount > 0 ? this.mail.icon(now, late.newestAgeMs, isFirstHalf) : null;
    if (mail !== null) return mail;
    return (record?.consecutiveFailures ?? 0) > 0 ? "$(wat321-square-alert)" : IDLE_ICON;
  }

  private isSending(isBusy: boolean, isProcessing: boolean, returning: boolean, now: number): boolean {
    const isOnItsWay = isBusy && !isProcessing && !returning;
    if (isOnItsWay) this.sendingSince ??= now;
    else if (!isBusy && !isProcessing) this.sendingSince = null;
    const wasSentJustNow = this.sendingSince !== null && now - this.sendingSince < SENDING_MS;
    return isOnItsWay || (isProcessing && !returning && wasSentJustNow);
  }

  /** A turn that was cancelled or failed has no recent success, so it ends without a tick. */
  private isDelivered(isWalking: boolean, lastSuccessAt: string | null, now: number): boolean {
    const isSuccess = lastSuccessAt !== null && now - Date.parse(lastSuccessAt) < RECENT_SUCCESS_MS;
    if (this.wasWalking && !isWalking && isSuccess) this.deliveredAt = now;
    this.wasWalking = isWalking;
    return this.deliveredAt !== null && now - this.deliveredAt < DELIVERED_MS;
  }
}

/** Whether a call shows its stages by number. OpenCode and the local model have no adaptive way of their
 * own, so there it's up to what the user picked, as long as somebody waits for the answer. */
function walksStages(mode: BridgeWaitMode, target: BridgeTarget, prefersWalk: boolean): boolean {
  return target === "codex" ? mode === "adaptive" : prefersWalk && mode !== "fire-and-forget";
}

/** The stage of a call that has reported none, by its age. */
function stageAfter(elapsedMs: number): BridgeStage {
  if (elapsedMs < 3_000) return "dispatched";
  return elapsedMs < 8_000 ? "received" : "working";
}
