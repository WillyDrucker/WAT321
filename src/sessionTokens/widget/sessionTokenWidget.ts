import * as vscode from "vscode";
import type { BridgeStageReader, BridgeStageSnapshot } from "../../engine/bridgeTypes";
import { getSessionTokenDisplayMode, isHeatmapEnabled } from "../../engine/displayMode";
import { openWorkspaceId } from "../../engine/openWorkspace";
import { getWidgetPriority } from "../../engine/widgetCatalog";
import { readOpenCodeBeat } from "../../shared/bridge/openCodeBeat";
import { SQUARE_ORANGE } from "../../shared/ui/emojiSquares";
import { AMBER_WARNING, SESSION_TOKENS_WHITE, SESSION_TOKENS_YELLOW } from "../../shared/ui/hexColors";
import { StatusBarPainter } from "../../shared/ui/statusBarPainter";
import { formatPct, formatTokens, percentOfCeiling, tpsSuffix } from "../../shared/ui/tokenFormatters";
import { TpsThrottle } from "../../shared/ui/tpsThrottle";
import type { FollowedSession, SessionTokenState } from "../sessionTokenState";
import { CacheBanner } from "./cacheBanner";
import { buildSessionTokenTooltip } from "./sessionTokenTooltip";
import { isTurnLive, pickIcon } from "./turnIcon";

/** What sets one provider's item apart from the other's. */
export interface SessionTokenWidgetDescriptor {
  id: string;
  name: string;
  slot: number;
  provider: "Claude" | "Codex";
  /** Its logo, which shows while nothing happens. */
  icon: string;
  /** From how many percent on the text is white, and then yellow. */
  whitePct: number;
  yellowPct: number;
  /** How long a turn can go without a word in its file and still count as running, when there's no process to
   * ask. */
  silentTurnMs: number;
}

const FRAME_MS = 250;
/** The tooltip also shows what nobody reports, such as Codex's list of models. */
const TOOLTIP_REFRESH_MS = 1_000;
/** As wide as the bar of the usage items in their shortest form. */
const COMPACT_BAR = SQUARE_ORANGE.repeat(5);

/**
 * A provider's session on the status bar: its icon, how many tokens are in it, and how full that makes it.
 * While something moves it draws itself four times a second, and otherwise not at all.
 */
export class SessionTokenWidget implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly painter: StatusBarPainter;
  private readonly bridgeSubscription: { dispose(): void };
  private readonly banner = new CacheBanner();
  private readonly speed = new TpsThrottle();
  private state: SessionTokenState | null = null;
  private frames: ReturnType<typeof setInterval> | null = null;
  private sessionId = "";
  private tooltip = { madeOf: "", madeAt: 0 };

  constructor(
    private readonly descriptor: SessionTokenWidgetDescriptor,
    private readonly bridgeStage: BridgeStageReader
  ) {
    const priority = getWidgetPriority(descriptor.slot);
    this.item = vscode.window.createStatusBarItem(descriptor.id, vscode.StatusBarAlignment.Right, priority);
    this.item.name = descriptor.name;
    this.painter = new StatusBarPainter(this.item);
    this.bridgeSubscription = bridgeStage.onChange(() => this.refresh());
  }

  update(state: SessionTokenState): void {
    this.state = state;
    this.tooltip.madeAt = 0;
    this.refresh();
  }

  dispose(): void {
    if (this.frames !== null) clearInterval(this.frames);
    this.bridgeSubscription.dispose();
    this.item.dispose();
  }

  private refresh(): void {
    const isMoving = this.draw();
    if (isMoving) {
      this.frames ??= setInterval(() => this.refresh(), FRAME_MS);
    } else if (this.frames !== null) {
      clearInterval(this.frames);
      this.frames = null;
    }
  }

  /** True while something on it moves with the clock. */
  private draw(): boolean {
    const { state } = this;
    if (state === null || state.status === "not-installed") {
      this.painter.hide();
      return false;
    }
    const { provider, icon, silentTurnMs } = this.descriptor;
    const now = Date.now();
    const bridge = this.bridgeStage.snapshot();
    const waitsForOpenCode = provider === "Claude" && isHeldUpByOpenCode();
    const isLive = state.status !== "no-session" && isTurnLive(state.session, silentTurnMs, now);
    const shownIcon = pickIcon({ provider, icon, bridge, isTurnLive: isLive, waitsForOpenCode, now });
    const isMoving = isLive || waitsForOpenCode || bridge.phase !== "idle";
    if (state.status === "ok") return this.drawSession(state.session, shownIcon, bridge, now) || isMoving;

    const why = state.status === "waiting" ? `This ${provider} session has no token count yet` : `No active ${provider} session`;
    this.painter.paint(`${shownIcon} -`);
    this.painter.setTooltip(why);
    return isMoving;
  }

  private drawSession(session: FollowedSession, icon: string, bridge: BridgeStageSnapshot, now: number): boolean {
    this.banner.observe(session);
    if (session.sessionId !== this.sessionId) this.speed.reset();
    this.sessionId = session.sessionId;
    // It ends by the clock, and no state comes to say so.
    if (session.compactFlashUntil !== null && now < session.compactFlashUntil) {
      this.painter.paint(`${this.descriptor.icon} ${COMPACT_BAR} 100%`, AMBER_WARNING);
      this.painter.setTooltip(`${this.descriptor.provider} compact complete`);
      this.tooltip.madeAt = 0;
      return true;
    }
    const pct = percentOfCeiling(session.contextUsed, session.ceiling, session.baseline);
    const banner = this.banner.textAt(now);
    this.painter.paint(`${icon} ${banner ?? this.countText(session, pct)}`, this.colorAt(pct));
    this.refreshTooltip(session, bridge, now);
    return banner !== null || this.speed.isWaiting;
  }

  private countText(session: FollowedSession, pct: number): string {
    const mode = getSessionTokenDisplayMode();
    const used = formatTokens(session.contextUsed);
    const count = mode === "full" ? `${used} / ${formatTokens(session.ceiling)}` : used;
    return `${count} ${formatPct(pct)}${tpsSuffix(this.speed.next(session.tokensPerSecond), mode)}`;
  }

  private colorAt(pct: number): string | undefined {
    if (pct >= this.descriptor.yellowPct && isHeatmapEnabled()) return SESSION_TOKENS_YELLOW;
    return pct >= this.descriptor.whitePct ? SESSION_TOKENS_WHITE : undefined;
  }

  /** Not on every frame, since it asks for files. A new state and the bridge's changes show at once. */
  private refreshTooltip(session: FollowedSession, bridge: BridgeStageSnapshot, now: number): void {
    const madeOf = JSON.stringify([bridge.phase, bridge.waitInfo, bridge.codexEffort]);
    if (madeOf === this.tooltip.madeOf && now - this.tooltip.madeAt < TOOLTIP_REFRESH_MS) return;
    this.tooltip = { madeOf, madeAt: now };
    this.painter.setTooltip(buildSessionTokenTooltip(this.descriptor.provider, session, bridge));
  }
}

/** Whether Claude waits for OpenCode or the local model. */
function isHeldUpByOpenCode(): boolean {
  const call = readOpenCodeBeat(openWorkspaceId());
  return call !== null && call.waitMode !== "fire-and-forget";
}
