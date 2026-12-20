import * as vscode from "vscode";
import type { ProviderKey } from "../../engine/contracts";
import type { ServiceState as GenericServiceState } from "../../engine/serviceTypes";
import { getWidgetPriority } from "../../engine/widgetCatalog";
import { IDLE_DIM_COLOR } from "./hexColors";
import { classifyUsageNonOk } from "./usageNonOkClassifier";

/**
 * A provider's usage status label, which sits between its two usage
 * bars. It is the only surface that carries the one-word state
 * ("Loading", "Refreshing", "Idle", "Offline"), and it is hidden while
 * the provider is ok, so a healthy status bar is bars only. Its tooltip
 * gives the same detail the bars' tooltips close with.
 */

export interface UsageStatusWidgetDescriptor {
  id: string;
  name: string;
  slot: number;
  providerName: string;
  providerKey: ProviderKey;
}

export class UsageStatusWidget<TData> implements vscode.Disposable {
  private item: vscode.StatusBarItem;
  private descriptor: UsageStatusWidgetDescriptor;

  constructor(descriptor: UsageStatusWidgetDescriptor) {
    this.descriptor = descriptor;
    // The item starts hidden, so it never paints before the first state.
    this.item = vscode.window.createStatusBarItem(
      descriptor.id,
      vscode.StatusBarAlignment.Right,
      getWidgetPriority(descriptor.slot)
    );
    this.item.name = descriptor.name;
  }

  update(state: GenericServiceState<TData>): void {
    if (state.status === "ok") {
      this.item.hide();
      return;
    }
    const { providerName, providerKey } = this.descriptor;
    const { label, detail } = classifyUsageNonOk(state, providerName, providerKey);
    const tip = new vscode.MarkdownString(`**${providerName} usage: ${label}**\n\n${detail}`);
    tip.isTrusted = false;
    this.item.text = label;
    this.item.tooltip = tip;
    this.item.color = IDLE_DIM_COLOR;
    this.item.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}
