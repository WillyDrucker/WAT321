import * as vscode from "vscode";
import type { ProviderKey } from "../../engine/contracts";
import { getDisplayMode, type DisplayMode } from "../../engine/displayMode";
import { formatDuration } from "../../engine/durationFormat";
import type { ServiceState as GenericServiceState } from "../../engine/serviceTypes";
import { getWidgetPriority } from "../../engine/widgetCatalog";
import { refreshIncidentStatus } from "../incidentStatus";
import { loadSnapshot } from "../usage/snapshotStore";
import { IDLE_DIM_COLOR } from "./hexColors";
import { classifyUsageNonOk } from "./usageNonOkClassifier";

/**
 * A usage bar on the status bar, built from a descriptor. The bar is
 * always drawn: live data in the provider's color while the service is
 * ok, and the last known data or an empty scaffold in the dim color
 * otherwise. The state word lives on the sibling status label. A bar
 * hides only when its window does not exist. Uncertainty keeps it.
 */

export interface UsageWidgetDescriptor<TData> {
  id: string;
  name: string;
  slot: number;
  /** Display name used in non-ok tooltips ("Claude", "Codex"). */
  providerName: string;
  /** Keys the provider's saved snapshot and its incident status. */
  providerKey: ProviderKey;
  /** The provider's payload rule, which a saved snapshot is read
   * through. */
  parsePayload(data: unknown): TData | null;
  /** The percent the widget shows, in the user's usage style: used for
   * Claude and remaining for Codex under Auto. `renderBar` and
   * `getTextColor` receive this same value. Null when the payload holds
   * no reading for this bar, which draws as unknown. */
  getDisplayPct(data: TData): number | null;
  /** The bar at a given width. Constraint: at 0 percent, the case with
   * no data yet, it must be all empty cells. That is the scaffold. */
  renderBar(pct: number, width: number): string;
  /** The ok tooltip, footed with when the payload was fetched. It also
   * leads the non-ok tooltip while a payload is cached, so the last
   * known reset times stay visible. */
  buildTooltip(data: TData, fetchedAt: number): vscode.MarkdownString;
  /** The text color in the ok state. Non-ok states use the dim color. */
  getTextColor(mode: DisplayMode, pct: number): string | undefined;
  /** The status-bar text for a display mode, in every state. `pct` is
   * null for an unknown reading. `data` is the payload being drawn, or
   * null with none cached, so a caption can follow the data. */
  formatText(
    mode: DisplayMode,
    pct: number | null,
    bar5: string,
    bar10: string,
    data: TData | null
  ): string;
  /** Optional. True takes the widget off the status bar because the
   * provider no longer publishes its window. Called only with a payload
   * the provider returned, never on missing or unreadable data. */
  shouldHide?(data: TData): boolean;
  /** Optional. Consulted only while no payload is in hand. True only on
   * a positive signal outside the payload, such as the account's plan,
   * that the window does not exist. */
  shouldHideWithoutData?(): boolean;
}

/** A bar's percent as the status bar writes it, `--` when unknown. */
export function percentText(pct: number | null): string {
  return pct === null ? "--" : `${pct}%`;
}

/** What a provider supplies for both of its bars. Each widget adds its
 * catalog entry, its name, and its hide rules. */
export type UsageBarParts<TData> = Omit<
  UsageWidgetDescriptor<TData>,
  "id" | "name" | "slot" | "shouldHide" | "shouldHideWithoutData"
>;

export class UsageWidget<TData> implements vscode.Disposable {
  private item: vscode.StatusBarItem;
  private descriptor: UsageWidgetDescriptor<TData>;
  /** The last ok payload and when it was fetched, drawn dimmed while
   * the service is not ok. It is dropped on `not-connected` and
   * `no-auth`, after which a different account may follow. Constraint:
   * `token-expired` keeps it. The token rotates inside one account, and
   * the bars must stay up through the refresh. */
  private lastOk: { data: TData; fetchedAt: number } | null;

  constructor(descriptor: UsageWidgetDescriptor<TData>) {
    this.descriptor = descriptor;
    this.item = vscode.window.createStatusBarItem(
      descriptor.id,
      vscode.StatusBarAlignment.Right,
      getWidgetPriority(descriptor.slot)
    );
    try {
      this.item.name = descriptor.name;
      // Start from the saved payload, so a restart or a reload keeps the
      // bars the user last saw. Both bars of a provider read one
      // snapshot, because the payload carries both windows.
      this.lastOk = loadSnapshot(descriptor.providerKey, descriptor.parsePayload);
      // Paint at once, so the first frame is a bar and never empty text.
      this.renderNonOk(`Fetching ${descriptor.providerName} usage data.`);
    } catch (err) {
      // Nothing outside holds the widget yet, so its item goes here.
      this.item.dispose();
      throw err;
    }
  }

  /** Draws a state. The usage service saves and clears the snapshot,
   * so a bar only reads it. */
  update(state: GenericServiceState<TData>): void {
    const { providerName, providerKey } = this.descriptor;
    if (state.status === "ok") {
      this.lastOk = { data: state.data, fetchedAt: state.fetchedAt };
      this.renderOk(state.data, state.fetchedAt);
      return;
    }

    // A different account may follow these two states, so the cached
    // payload goes.
    if (state.status === "not-connected" || state.status === "no-auth") {
      this.lastOk = null;
    }

    // The status page is refreshed from here and not from the
    // classifier, so the sibling status label does not start a second
    // refresh for the same state.
    if (state.status === "rate-limited") refreshIncidentStatus(providerKey);

    this.renderNonOk(classifyUsageNonOk(state, providerName, providerKey).detail);
  }

  private renderOk(data: TData, fetchedAt: number): void {
    const d = this.descriptor;
    if (d.shouldHide?.(data) === true) {
      this.item.hide();
      return;
    }
    const mode = getDisplayMode();
    const pct = d.getDisplayPct(data);
    // An unknown reading draws the empty bar in the dim color.
    const barPct = pct ?? 0;
    this.item.text = d.formatText(mode, pct, d.renderBar(barPct, 5), d.renderBar(barPct, 10), data);
    this.item.tooltip = d.buildTooltip(data, fetchedAt);
    this.item.color = pct === null ? IDLE_DIM_COLOR : d.getTextColor(mode, pct);
    this.item.show();
  }

  /** Draws a non-ok state in the same bar layout: the cached payload,
   * or an empty scaffold, in the dim color. */
  private renderNonOk(detail: string): void {
    const d = this.descriptor;
    const data = this.lastOk?.data ?? null;
    // The last known hide decision holds through an outage, since a
    // retired window has not come back because the network dropped.
    // With nothing cached, only a positive plan signal hides the bar.
    const hide = data !== null
      ? d.shouldHide?.(data) === true
      : d.shouldHideWithoutData?.() === true;
    if (hide) {
      this.item.hide();
      return;
    }
    const mode = getDisplayMode();
    const pct = data !== null ? d.getDisplayPct(data) : 0;
    const barPct = pct ?? 0;
    this.item.text = d.formatText(mode, pct, d.renderBar(barPct, 5), d.renderBar(barPct, 10), data);
    this.item.tooltip = this.buildNonOkTooltip(detail);
    this.item.color = IDLE_DIM_COLOR;
    this.item.show();
  }

  /** The non-ok tooltip. With a cached payload the ok tooltip leads,
   * and the error detail and the payload's age close it. With none the
   * detail stands alone, so no reset time is shown that is not known. */
  private buildNonOkTooltip(detail: string): vscode.MarkdownString {
    if (this.lastOk === null) {
      const tip = new vscode.MarkdownString(detail);
      tip.isTrusted = false;
      return tip;
    }
    const tip = this.descriptor.buildTooltip(this.lastOk.data, this.lastOk.fetchedAt);
    const age = formatDuration(Date.now() - this.lastOk.fetchedAt);
    tip.appendMarkdown(`\n\n---\n\n${detail} Last updated ${age} ago.`);
    return tip;
  }

  dispose(): void {
    this.item.dispose();
  }
}
