import type * as vscode from "vscode";

/**
 * Writes to a status-bar item only what changed. Constraint: VS Code
 * sends the whole item to the window, tooltip included, on every
 * property write and every `show()`, changed or not. A widget that
 * repaints on a timer would otherwise send it on every tick.
 */
export class StatusBarPainter {
  private text: string | undefined;
  private color: string | undefined;
  private tooltip: string | undefined;
  private visible = false;

  constructor(private readonly item: vscode.StatusBarItem) {}

  /** Shows the item with this text and color. */
  paint(text: string, color: string | undefined): void {
    if (text !== this.text) {
      this.item.text = text;
      this.text = text;
    }
    if (color !== this.color) {
      this.item.color = color;
      this.color = color;
    }
    if (!this.visible) {
      this.item.show();
      this.visible = true;
    }
  }

  /** Sets the tooltip, compared by its kind and its text. */
  setTooltip(tooltip: vscode.MarkdownString | string): void {
    const key = typeof tooltip === "string" ? `s${tooltip}` : `m${tooltip.value}`;
    if (key === this.tooltip) return;
    this.item.tooltip = tooltip;
    this.tooltip = key;
  }

  hide(): void {
    if (!this.visible) return;
    this.item.hide();
    this.visible = false;
  }
}
