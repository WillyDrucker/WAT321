import * as vscode from "vscode";
import { SETTING } from "../../engine/settingsKeys";
import type { OpenCodeBeat } from "../../shared/bridge/openCodeBeat";
import type { Route } from "../../shared/bridge/routesConfig";
import { formatPct } from "../../shared/ui/tokenFormatters";
import type { SessionFigures } from "./sessionFigures";

/** What there is to show: the call that's running, or else the route the next one takes. */
export interface ShownRoute {
  route: Route;
  call: OpenCodeBeat | null;
  /** Why OpenCode can't be reached, or empty. */
  serverIssue: string;
  /** The session's short name, such as S2. */
  alias: string | null;
  figures: SessionFigures | null;
}

/** `rate` is the call's tokens per second, held still for a second at a time. */
export function itemText({ route, call, serverIssue, figures }: ShownRoute, rate: number): string {
  if (call === null) {
    const icon = route.kind === "local" ? "$(wat321-llama)" : "$(wat321-opencode)";
    const usage = usageText(figures, 0);
    return [icon, route.alias, ...(usage ? [usage] : []), ...(serverIssue ? ["$(wat321-square-alert)"] : [])].join(" ");
  }
  // The icon every other widget blinks with while its model is at work.
  const icon = Math.floor(Date.now() / 1000) % 2 === 0 ? "$(comment)" : "$(comment-discussion-quote)";
  // The session's own count moves only at the end of a step, so what comes in meanwhile goes on top of it.
  const tokens = usageText(figures, call.tokens) || (call.tokens > 0 && `${formatRouteTokens(call.tokens)}t`);
  const seconds = `${Math.max(0, Math.floor((Date.now() - call.startedAtMs) / 1000))}s`;
  const speed = tokens && showsSpeed() && rate > 0 ? ` @ ${rate}/s` : "";
  return `${icon} ${call.alias || route.alias} ${tokens || seconds}${speed}`;
}

/** Empty for a session without any tokens yet. */
function usageText(figures: SessionFigures | null, more: number): string {
  if (figures === null || figures.used + more <= 0) return "";
  const used = figures.used + more;
  return figures.window ? `${formatRouteTokens(used)} ${formatPct(Math.min(100, (used / figures.window) * 100))}` : formatRouteTokens(used);
}

export function showsSpeed(): boolean {
  return vscode.workspace.getConfiguration("wat321").get<boolean>(SETTING.enableTokensPerSecondCounters, false);
}

/** Finer than what Claude and Codex show, since these sessions hold fewer tokens. */
function formatRouteTokens(tokens: number): string {
  if (tokens < 1000) return tokens.toLocaleString();
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
  return `${(tokens / 1_000_000).toFixed(2)}M`;
}
