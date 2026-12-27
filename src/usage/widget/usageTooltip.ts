import * as vscode from "vscode";
import { getDisplayMode } from "../../engine/displayMode";
import { escapeHtml, escapeMarkdown } from "./tooltipEscape";
import { usageBar, usageBarColor } from "./usageBar";
import type { UsageBrand } from "./usageBrand";
import { shownPct, usageStyle } from "./usageStyle";

export interface TooltipLimit {
  title: string;
  usedPct: number;
  /** When the limit starts over. */
  note: string;
}

interface UsageTooltip {
  brand: UsageBrand;
  plan: string;
  limits: TooltipLimit[];
  footer?: string;
  fetchedAt: number;
}

const HOURGLASS = "\u{29D7}";
const DIVIDER = `<hr style="border:none;border-top:1px solid rgba(255,255,255,0.12);margin:8px 0;">`;

/** The account's limits with their bars, the same for both providers. A minimal status bar has no bars, so
 * then the tooltip shows those of emoji. All text is plain, and escaped in here. */
export function buildUsageTooltip(tooltip: UsageTooltip): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString(undefined, true);
  markdown.supportHtml = true;
  return markdown.appendMarkdown(getDisplayMode() === "minimal" ? inMarkdown(tooltip) : inHtml(tooltip));
}

/** What's on each line, whichever way it's drawn. */
function linesOf({ brand, plan, limits, footer, fetchedAt }: UsageTooltip) {
  const style = usageStyle(brand.key);
  return {
    heading: `${brand.name} usage limits`,
    plan,
    limits: limits.map(({ title, usedPct, note }) => {
      const shown = shownPct(usedPct, style);
      return { title, usedPct, shown, percent: `${shown}% ${style}`, note: `${HOURGLASS} ${note}` };
    }),
    // A heading alone would leave it open why there's nothing below.
    notes: [...(limits.length === 0 ? ["Usage data unavailable"] : []), ...(footer === undefined ? [] : [footer])],
    updated: `Updated ${new Date(fetchedAt).toLocaleTimeString()}`,
  };
}

/** FRICTION: the icon keeps the theme's color, whatever style it's given, and only `&nbsp;` keeps it apart
 * from the heading. */
function inHtml(tooltip: UsageTooltip): string {
  const { brand } = tooltip;
  const { heading, plan, limits, notes, updated } = linesOf(tooltip);
  const rows = limits.map(
    ({ title, usedPct, shown, percent, note }) => `
<div>
<div style="display:flex;justify-content:space-between;margin-bottom:4px;">
<strong style="font-size:11px;">${escapeHtml(title)}</strong>
<span style="font-size:11px;">${percent}</span>
</div>
<div style="width:100%;height:8px;border-radius:4px;background:rgba(255,255,255,0.13);overflow:hidden;">
<div style="width:${Math.min(100, shown)}%;height:100%;border-radius:4px;background:${usageBarColor(usedPct, brand)};"></div>
</div>
<div style="font-size:10px;opacity:0.6;margin-top:3px;">${escapeHtml(note)}</div>
</div>`
  );
  const footer = notes.map(escapeHtml).join("<br>");
  return `
<div style="min-width:280px;">
<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
<strong style="font-size:12px;">${brand.icon}&nbsp;&nbsp;${heading}</strong>
<span style="font-size:11px;opacity:0.7;">${escapeHtml(plan)}</span>
</div>
${rows.join(`\n${DIVIDER}\n`)}
${footer && `<div style="font-size:10px;opacity:0.6;margin-top:6px;">${footer}</div>`}
<div style="font-size:9px;opacity:0.4;margin-top:8px;">${updated}</div>
</div>
`;
}

function inMarkdown(tooltip: UsageTooltip): string {
  const { brand } = tooltip;
  const { heading, plan, limits, notes, updated } = linesOf(tooltip);
  return [
    `${brand.icon}&nbsp;&nbsp;**${heading}** ${escapeMarkdown(plan)}`,
    ...limits.map(({ title, usedPct, percent, note }) => {
      const bar = usageBar(usedPct, 10, usageStyle(brand.key), brand);
      return `**${escapeMarkdown(title)}** ${percent}  \n${bar}  \n${escapeMarkdown(note)}`;
    }),
    ...notes.map(escapeMarkdown),
    updated,
  ].join("\n\n");
}
