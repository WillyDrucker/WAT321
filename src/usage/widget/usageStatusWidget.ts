import * as vscode from "vscode";
import type { ServiceState } from "../../engine/serviceTypes";
import { getWidgetPriority } from "../../engine/widgetCatalog";
import { IDLE_DIM_COLOR } from "../../shared/ui/hexColors";
import { StatusBarPainter } from "../../shared/ui/statusBarPainter";
import { refreshIncidentStatus } from "../service/incidentStatus";
import type { UsageBrand } from "./usageBrand";
import { usageStateText } from "./usageStateText";

export interface UsageStatusWidgetDescriptor {
  id: string;
  name: string;
  slot: number;
  brand: UsageBrand;
}

/** The word between a provider's two bars that says why they show no numbers. It's hidden while they do. */
export class UsageStatusWidget implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly painter: StatusBarPainter;

  constructor(private readonly descriptor: UsageStatusWidgetDescriptor) {
    const { id, slot, name } = descriptor;
    this.item = vscode.window.createStatusBarItem(id, vscode.StatusBarAlignment.Right, getWidgetPriority(slot));
    this.item.name = name;
    this.painter = new StatusBarPainter(this.item);
  }

  update(state: ServiceState<unknown>): void {
    if (state.status === "ok") return this.painter.hide();
    const { brand } = this.descriptor;
    if (state.status === "rate-limited") refreshIncidentStatus(brand.key);
    const { label, detail } = usageStateText(state, brand);
    this.painter.setTooltip(new vscode.MarkdownString(`**${brand.name} usage: ${label}**\n\n${detail}`));
    this.painter.paint(label, IDLE_DIM_COLOR);
  }

  dispose(): void {
    this.item.dispose();
  }
}
