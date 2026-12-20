import * as vscode from "vscode";
import { getDisplayMode } from "../../engine/displayMode";
import { escapeHtml, escapeMarkdown } from "./tooltipEscape";

/**
 * The tooltip both usage providers share, so the two stay
 * pixel-consistent: an HTML layout for the full and compact display
 * modes, and an emoji-bar markdown layout for minimal mode. Every text
 * field is plain text, escaped here for the layout it lands in, because
 * a plan name, a balance, or a caption can come from a provider.
 */

/** One usage window in the tooltip. */
interface UsageTooltipRow {
  title: string;
  valueLabel: string;
  resetLine: string;
  /** The bar as text, the same emoji bar the status bar shows. Minimal
   * mode draws it, so the heatmap rules are the same in both places. */
  bar: string;
  /** 0 to 100, the filled width of the bar the other modes draw. */
  barFillPct: number;
  /** Hex color of that filled part. */
  barColor: string;
}

interface UsageTooltipInput {
  /** Heading text, such as "Claude usage limits". */
  heading: string;
  /** Codicon token drawn left of the heading, such as `$(claude)`.
   * Constraint: it takes the theme's color, because VS Code's codicon
   * CSS overrides inline styles in a MarkdownString tooltip. */
  headingIcon: string;
  /** The account's plan, such as "Ultra" or "Plus". */
  planLabel: string;
  rows: UsageTooltipRow[];
  /** Footer notes, one line each. */
  notes?: string[];
  /** When the payload was fetched, which the footer's time shows. */
  fetchedAt: number;
}

const HOURGLASS = "\u{29D7}";
const ROW_DIVIDER = `\n<hr style="border:none;border-top:1px solid rgba(255,255,255,0.12);margin:8px 0;">\n`;

export function buildUsageTooltip(input: UsageTooltipInput): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.isTrusted = false;
  // HTML carries the drawn layout, and the `&nbsp;` spacing in minimal
  // mode. Theme icons draw the heading's brand glyph.
  md.supportHtml = true;
  md.supportThemeIcons = true;
  md.appendMarkdown(getDisplayMode() === "minimal" ? minimalLayout(input) : htmlLayout(input));
  return md;
}

function htmlRow(row: UsageTooltipRow): string {
  const fill = Math.min(100, Math.max(0, row.barFillPct));
  return `
<div>
<div style="display:flex;justify-content:space-between;margin-bottom:4px;">
<strong style="font-size:11px;">${escapeHtml(row.title)}</strong>
<span style="font-size:11px;">${escapeHtml(row.valueLabel)}</span>
</div>
<div style="width:100%;height:8px;border-radius:4px;background:rgba(255,255,255,0.13);overflow:hidden;">
<div style="width:${fill}%;height:100%;border-radius:4px;background:${row.barColor};"></div>
</div>
<div style="font-size:10px;opacity:0.6;margin-top:3px;">${HOURGLASS} ${escapeHtml(row.resetLine)}</div>
</div>`;
}

function htmlLayout(input: UsageTooltipInput): string {
  const notes = input.notes ?? [];
  const footer =
    notes.length > 0
      ? `\n<div style="font-size:10px;opacity:0.6;margin-top:6px;">${notes.map(escapeHtml).join("<br>")}</div>\n`
      : "";
  // Constraint: `&nbsp;&nbsp;` spaces the icon from the heading. Plain
  // whitespace collapses in markdown, and a margin on a wrapping span
  // is unreliable in MarkdownString HTML.
  return `
<div style="min-width:280px;">
<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
<strong style="font-size:12px;">${input.headingIcon}&nbsp;&nbsp;${escapeHtml(input.heading)}</strong>
<span style="font-size:11px;opacity:0.7;">${escapeHtml(input.planLabel)}</span>
</div>
${input.rows.map(htmlRow).join(ROW_DIVIDER)}
${footer}
<div style="font-size:9px;opacity:0.4;margin-top:8px;">Updated ${new Date(input.fetchedAt).toLocaleTimeString()}</div>
</div>
`;
}

function minimalLayout(input: UsageTooltipInput): string {
  const rows = input.rows.map(
    (row) =>
      `**${escapeMarkdown(row.title)}** ${escapeMarkdown(row.valueLabel)}  \n` +
      `${row.bar}  \n` +
      `${HOURGLASS} ${escapeMarkdown(row.resetLine)}\n\n`
  );
  const notes = (input.notes ?? []).map((note) => `${escapeMarkdown(note)}\n\n`);
  return (
    `${input.headingIcon}&nbsp;&nbsp;**${escapeMarkdown(input.heading)}** ${escapeMarkdown(input.planLabel)}\n\n` +
    rows.join("") +
    notes.join("") +
    `Updated ${new Date(input.fetchedAt).toLocaleTimeString()}`
  );
}
