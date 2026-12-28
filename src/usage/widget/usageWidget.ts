import * as vscode from "vscode";
import { getDisplayMode, type DisplayMode } from "../../engine/displayMode";
import { formatDuration } from "../../engine/durationFormat";
import type { ServiceState } from "../../engine/serviceTypes";
import { getWidgetPriority } from "../../engine/widgetCatalog";
import { IDLE_DIM_COLOR } from "../../shared/ui/hexColors";
import { StatusBarPainter } from "../../shared/ui/statusBarPainter";
import { emptyBar, usageBar } from "./usageBar";
import type { UsageBrand } from "./usageBrand";
import { usageStateText } from "./usageStateText";
import { shownPct, usageStyle } from "./usageStyle";

/** What a provider says about one of its bars. */
export interface UsageWidgetDescriptor<TUsage> {
  id: string;
  name: string;
  slot: number;
  brand: UsageBrand;
  /** The bar's caption. There's no answer yet when it gets null. */
  label: (usage: TUsage | null) => string;
  /** How much of its limit is used, or null when the answer doesn't say. */
  usedPct: (usage: TUsage) => number | null;
  /** True when the account doesn't have the bar's limit, which takes the bar away. There's no answer yet when
   * it gets null. */
  isMissing: (usage: TUsage | null) => boolean;
  /** The color of the text, or the theme's own. */
  textColor: (mode: DisplayMode, usedPct: number) => string | undefined;
  buildTooltip: (usage: TUsage, fetchedAt: number) => vscode.MarkdownString;
}

/** A bar for one limit. Without numbers it dims and keeps the last ones, and the tooltip says why. */
export class UsageWidget<TUsage> implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly painter: StatusBarPainter;
  private last: { usage: TUsage; fetchedAt: number } | null = null;

  constructor(private readonly descriptor: UsageWidgetDescriptor<TUsage>) {
    const { id, slot, name } = descriptor;
    this.item = vscode.window.createStatusBarItem(id, vscode.StatusBarAlignment.Right, getWidgetPriority(slot));
    this.painter = new StatusBarPainter(this.item);
    try {
      this.item.name = name;
      this.update({ status: "loading" });
    } catch (error) {
      // Nobody has the widget yet who could dispose of it.
      this.item.dispose();
      throw error;
    }
  }

  update(state: ServiceState<TUsage>): void {
    if (state.status === "ok") {
      this.last = { usage: state.data, fetchedAt: state.fetchedAt };
      this.painter.setTooltip(this.descriptor.buildTooltip(state.data, state.fetchedAt));
      this.draw(true);
      return;
    }
    // Somebody else may sign in next. A sign-in that only ran out is the same person's.
    if (state.status === "not-connected" || state.status === "no-auth") this.last = null;
    this.painter.setTooltip(this.tooltipWithout(usageStateText(state, this.descriptor.brand).detail));
    this.draw(false);
  }

  dispose(): void {
    this.item.dispose();
  }

  private draw(isLive: boolean): void {
    const { brand, label, usedPct, isMissing, textColor } = this.descriptor;
    const usage = this.last?.usage ?? null;
    // An outage doesn't bring a limit back, so the bar stays away through one.
    if (isMissing(usage)) return this.painter.hide();
    const mode = getDisplayMode();
    const style = usageStyle(brand.key);
    const used = usage && usedPct(usage);
    const percent = used === null ? "--" : `${shownPct(used, style)}%`;
    const width = mode === "compact" ? 5 : 10;
    const bar = used === null ? emptyBar(width) : usageBar(used, width, style, brand);
    this.painter.paint(
      `${brand.icon} ${label(usage)} ${mode === "minimal" ? `[${percent}]` : `${bar} ${percent}`}`,
      isLive && used !== null ? textColor(mode, used) : IDLE_DIM_COLOR
    );
  }

  /** The last numbers with the reason and their age below, or the reason alone. */
  private tooltipWithout(reason: string): vscode.MarkdownString {
    if (this.last === null) return new vscode.MarkdownString(reason);
    const { usage, fetchedAt } = this.last;
    const age = formatDuration(Date.now() - fetchedAt);
    return this.descriptor.buildTooltip(usage, fetchedAt).appendMarkdown(`\n\n---\n\n${reason} Last updated ${age} ago.`);
  }
}
