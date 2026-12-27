import type * as vscode from "vscode";

/** Writes to an item on the status bar only what's new. FRICTION: VS Code sends the whole item to the window,
 * its tooltip too, each time anything is set, and an item that moves would send it several times a second. */
export class StatusBarPainter {
  private text: string | undefined;
  private color: string | undefined;
  private tooltip: string | undefined;
  private isShown = false;

  constructor(private readonly item: vscode.StatusBarItem) {}

  /** Shows the item with this text. */
  paint(text: string, color?: string): void {
    if (text !== this.text) this.item.text = this.text = text;
    if (color !== this.color) this.item.color = this.color = color;
    if (this.isShown) return;
    this.isShown = true;
    this.item.show();
  }

  setTooltip(tooltip: vscode.MarkdownString | string): void {
    const text = typeof tooltip === "string" ? tooltip : tooltip.value;
    if (text === this.tooltip) return;
    this.tooltip = text;
    this.item.tooltip = tooltip;
  }

  hide(): void {
    if (this.isShown) this.item.hide();
    this.isShown = false;
  }
}
