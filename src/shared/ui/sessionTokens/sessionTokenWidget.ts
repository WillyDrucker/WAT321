import * as vscode from "vscode";
import type { BridgeStageReader, BridgeStageSnapshot } from "../../../engine/bridgeTypes";
import { getSessionTokenDisplayMode } from "../../../engine/displayMode";
import { getWidgetPriority } from "../../../engine/widgetCatalog";
import { isOpenCodeCallerWaiting } from "../../bridge/openCodeDispatchHeartbeat";
import { SQUARE_ORANGE_COMPACT } from "../heatmapPalette";
import { AMBER_WARNING } from "../hexColors";
import { StatusBarPainter } from "../statusBarPainter";
import { getSessionTokenColor } from "../textColors";
import { formatPct, formatTokens, percentOfCeiling, tpsSuffix } from "../tokenFormatters";
import { TpsThrottle } from "../tpsThrottle";
import { createCacheBannerLatch } from "./sessionTokenCacheBannerLatch";
import { effectiveActiveThresholdMs, isTurnLive, pickPrefix } from "./sessionTokenPrefix";
import { buildSessionTokenTooltip } from "./sessionTokenTooltip";
import type {
  SessionTokenRenderData,
  SessionTokenWidgetDescriptor,
  WaitingSession,
} from "./sessionTokenTypes";

/**
 * A session-token widget on the status bar, built from a descriptor:
 * the provider's icon, the token count against the auto-compact
 * ceiling, and a "thinking" indicator while a turn runs. A ticker
 * repaints it from the last state and the wall clock, and stops itself
 * when nothing on it moves, so an idle widget costs nothing.
 */

const TICK_MS = 250;

/** The longest a tooltip stands while the ticker runs before it is
 * built again. Some of what it shows changes with no new state, such
 * as the Codex model catalog. */
const TOOLTIP_REFRESH_MS = 1_000;

export class SessionTokenWidget<TState extends { status: string; session?: unknown }>
  implements vscode.Disposable
{
  private readonly item: vscode.StatusBarItem;
  private readonly painter: StatusBarPainter;
  private lastState: TState | null = null;
  /** Counts the states received, so a new one gets a new tooltip. */
  private stateSeq = 0;
  private tooltipKey = "";
  private tooltipBuiltAt = 0;
  private ticker: ReturnType<typeof setInterval> | null = null;
  /** Bridge phase and stage changes arrive as a push, so the first
   * dispatch after a cold launch animates at once and not at the next
   * service poll. */
  private readonly bridgeSub: { dispose(): void };
  private readonly tpsThrottle = new TpsThrottle();
  private readonly cacheBannerLatch = createCacheBannerLatch();

  constructor(
    private readonly descriptor: SessionTokenWidgetDescriptor<TState>,
    private readonly bridgeStage: BridgeStageReader
  ) {
    // The item starts hidden, and the first state paints it.
    this.item = vscode.window.createStatusBarItem(
      descriptor.id,
      vscode.StatusBarAlignment.Right,
      getWidgetPriority(descriptor.slot)
    );
    this.item.name = descriptor.name;
    this.painter = new StatusBarPainter(this.item);
    this.bridgeSub = bridgeStage.onChange(() => this.refresh());
  }

  update(state: TState): void {
    this.lastState = state;
    this.stateSeq++;
    this.refresh();
  }

  /** Repaints, then starts or stops the ticker to match. */
  private refresh(): void {
    const animating = this.render();
    if (animating && this.ticker === null) {
      this.ticker = setInterval(() => this.refresh(), TICK_MS);
    } else if (!animating && this.ticker !== null) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  /** Paints the current state. True when something on the widget moves
   * with the clock, which is what keeps the ticker running. */
  private render(): boolean {
    const state = this.lastState;
    const d = this.descriptor;
    if (state === null) return false;
    if (state.status === "not-installed") {
      this.painter.hide();
      return false;
    }
    const now = Date.now();
    const snapshot = this.bridgeStage.snapshot();
    const openCodeActive = d.provider === "Claude" && isOpenCodeCallerWaiting();
    if (state.status !== "ok") {
      const waiting = state.status === "waiting" ? (state.session as WaitingSession) : null;
      return this.renderNoCount(waiting, { snapshot, now, openCodeActive });
    }

    const data = d.getRenderData(state as TState & { status: "ok" });
    if (this.cacheBannerLatch.observe(data).sessionChanged) this.tpsThrottle.reset();

    // The flash ends by the clock, on the frame that passes
    // `flashUntil`, and not at the next service poll.
    const compact = data.compactState;
    if (
      compact.state === "flashing-completion" &&
      compact.flashUntil !== null &&
      now < compact.flashUntil
    ) {
      this.paintPlain(
        `${d.idlePrefix} ${SQUARE_ORANGE_COMPACT.repeat(compact.barsFilled)} ${compact.percent}%`,
        AMBER_WARNING,
        `${d.provider} compact complete`
      );
      return true;
    }

    const turnLive = isTurnLive(data, d, now);
    const pct = percentOfCeiling(data.contextUsed, data.ceiling, data.baselineTokens);
    const prefix = pickPrefix({ descriptor: d, snapshot, now, turnLive, openCodeActive });
    // A banner holds for its whole flash while the prefix keeps moving.
    const banner = this.cacheBannerLatch.bannerAt(now);
    this.painter.paint(
      `${prefix} ${banner ?? this.countText(data, pct)}`,
      getSessionTokenColor(pct, d.whitePct, d.yellowPct)
    );
    this.paintTooltip(data, snapshot, now);

    return (
      snapshot.phase !== "idle" ||
      openCodeActive ||
      banner !== null ||
      turnLive ||
      now - data.lastWriteMs < effectiveActiveThresholdMs(data.pid, d.activeThresholdMs)
    );
  }

  /** Paints a dash where the count goes, for no session or for one with
   * no count yet. The prefix still moves for a first turn and for the
   * bridge. True while it does. */
  private renderNoCount(
    waiting: WaitingSession | null,
    frame: { snapshot: BridgeStageSnapshot; now: number; openCodeActive: boolean }
  ): boolean {
    const d = this.descriptor;
    const turnLive =
      waiting !== null &&
      isTurnLive({ ...waiting, lastWriteMs: waiting.lastActiveAt }, d, frame.now);
    this.paintPlain(
      `${pickPrefix({ descriptor: d, turnLive, ...frame })} -`,
      undefined,
      waiting === null
        ? `No active ${d.provider} session`
        : `This ${d.provider} session has no token count yet`
    );
    return turnLive || frame.openCodeActive || frame.snapshot.phase !== "idle";
  }

  /** The token count, the percent, and the throughput suffix. Full mode
   * names the ceiling too. */
  private countText(data: SessionTokenRenderData, pct: number): string {
    const mode = getSessionTokenDisplayMode();
    const used = formatTokens(data.contextUsed);
    const count = mode === "full" ? `${used} / ${formatTokens(data.ceiling)}` : used;
    const tps = tpsSuffix(this.tpsThrottle.next(data.tokensPerSecond), mode);
    return `${count} ${formatPct(pct)}${tps}`;
  }

  /** Paints a state that has a fixed tooltip of its own. */
  private paintPlain(text: string, color: string | undefined, tooltip: string): void {
    this.painter.paint(text, color);
    this.painter.setTooltip(tooltip);
    this.tooltipKey = "";
  }

  /** Builds the session tooltip when what it reads has changed: a new
   * state, the bridge values it shows, or the whole minutes its
   * last-active line counts. */
  private paintTooltip(
    data: SessionTokenRenderData,
    snapshot: BridgeStageSnapshot,
    now: number
  ): void {
    const isClaude = this.descriptor.provider === "Claude";
    const bridgeActive = snapshot.phase !== "idle";
    const waitTimeoutSec = isClaude ? snapshot.waitInfo?.timeoutSec ?? null : null;
    const waitMode = isClaude ? snapshot.waitInfo?.mode ?? "sync" : "sync";
    const idleMinutes =
      data.lastActiveAt === undefined ? -1 : Math.floor((now - data.lastActiveAt) / 60_000);
    const key = `${this.stateSeq}|${bridgeActive}|${snapshot.codexEffort}|${waitTimeoutSec}|${waitMode}|${idleMinutes}`;
    if (key === this.tooltipKey && now - this.tooltipBuiltAt < TOOLTIP_REFRESH_MS) return;
    this.tooltipKey = key;
    this.tooltipBuiltAt = now;
    this.painter.setTooltip(
      buildSessionTokenTooltip({
        provider: this.descriptor.provider,
        data,
        codexEffort: snapshot.codexEffort,
        bridgeActive,
        bridgeWaitTimeoutSec: waitTimeoutSec,
        bridgeWaitMode: waitMode,
      })
    );
  }

  dispose(): void {
    if (this.ticker !== null) clearInterval(this.ticker);
    this.ticker = null;
    this.bridgeSub.dispose();
    this.item.dispose();
  }
}
