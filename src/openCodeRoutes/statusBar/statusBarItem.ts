import * as vscode from "vscode";
import { openWorkspaceId } from "../../engine/openWorkspace";
import type { OutputChannelLogger } from "../../engine/outputChannelLogger";
import { SETTING } from "../../engine/settingsKeys";
import { getWidgetPriority, WIDGET } from "../../engine/widgetCatalog";
import { readLastRouteId, readOpenCodeBeat } from "../../shared/bridge/openCodeBeat";
import { findRoute, readRoutesConfig, targetOf } from "../../shared/bridge/routesConfig";
import { activeSession, readAliases, sessionById } from "../../shared/bridge/sessionAliases";
import { TpsThrottle } from "../../shared/ui/tpsThrottle";
import { itemText, type ShownRoute } from "./itemText";
import { itemTooltip } from "./itemTooltip";
import { SessionFiguresReader } from "./sessionFigures";

/**
 * OpenCode's item on the status bar. It only shows, and has no menu of its own, since its sessions are
 * managed in the bridge's. While OpenCode is turned off nothing is read and no timer runs.
 */

const DRAW_INTERVAL_MS = 1_000;
/** A call's tokens change with every beat. The hover text follows at this pace, or it would flicker. */
const LIVE_TOOLTIP_MS = 5_000;
const NOTHING = { text: "", tooltip: "", routeId: "" };

export function createOpenCodeRoutesStatusBarItem(
  context: vscode.ExtensionContext,
  logger: Pick<OutputChannelLogger, "show">
): vscode.Disposable {
  const { id, slot } = WIDGET.openCodeRoutes;
  const item = vscode.window.createStatusBarItem(id, vscode.StatusBarAlignment.Right, getWidgetPriority(slot));
  item.name = "OpenCode Routes";
  const figures = new SessionFiguresReader();
  const speed = new TpsThrottle();
  /** What the item shows now. Only what changed is written, since VS Code sends each write to its window. */
  let drawn = NOTHING;
  let timer: ReturnType<typeof setInterval> | null = null;

  const hide = (): void => {
    if (drawn !== NOTHING) item.hide();
    drawn = NOTHING;
  };
  const draw = (): void => {
    const shown = shownRoute(figures);
    if (shown === null) return hide();
    // Another route's first reading counts at once.
    if (shown.route.id !== drawn.routeId) speed.reset();
    const text = itemText(shown, speed.next(shown.call?.tokensPerSec ?? 0) ?? 0);
    const tooltip = JSON.stringify({ ...shown, call: shown.call && [shown.call.startedAtMs, Math.floor(Date.now() / LIVE_TOOLTIP_MS)] });
    if (text !== drawn.text) item.text = text;
    if (tooltip !== drawn.tooltip) item.tooltip = itemTooltip(shown);
    if (drawn === NOTHING) item.show();
    drawn = { text, tooltip, routeId: shown.route.id };
  };

  const stop = (): void => {
    if (timer !== null) clearInterval(timer);
    timer = null;
    figures.stop();
    hide();
  };
  const followSetting = (): void => {
    const isOn = vscode.workspace.getConfiguration("wat321").get<boolean>(SETTING.enableOpenCode, false);
    if (!isOn) return stop();
    if (timer !== null) return;
    figures.start();
    draw();
    timer = setInterval(draw, DRAW_INTERVAL_MS);
  };
  followSetting();
  context.subscriptions.push(
    item,
    vscode.commands.registerCommand("wat321.modelBridge.show", () => logger.show()),
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (change.affectsConfiguration(`wat321.${SETTING.enableOpenCode}`)) followSetting();
    })
  );
  return { dispose: stop };
}

/** Null when there's nothing to show: OpenCode is off, or no window wrote its routes yet. */
function shownRoute(figures: SessionFiguresReader): ShownRoute | null {
  const workspaceId = openWorkspaceId();
  const config = readRoutesConfig(workspaceId);
  if (!config?.enabled) return null;
  const call = readOpenCodeBeat(workspaceId);
  // Between calls it's the one that answered last. The picked one is only where a new session starts.
  const wanted = [call?.instanceId, readLastRouteId(workspaceId), config.activeInstanceId];
  const found = wanted.map((id) => config.instances.find((each) => each.id === id)).find((each) => each) ?? config.instances.at(0);
  if (found === undefined) return null;

  const aliases = readAliases(workspaceId);
  const target = targetOf(found);
  const calledId = call?.sessionId ?? null;
  const session = activeSession(aliases, target);
  const sessionId = calledId ?? session?.sessionId ?? null;
  return {
    // The next prompt goes to the active session, and that one keeps the route it was made on.
    route: (call === null && session !== null && findRoute(config, session.instanceId ?? found.id, target)) || found,
    call,
    serverIssue: call === null ? config.openCodeServerIssue : "",
    alias: calledId === null ? aliases.activeAliases[target] : (sessionById(aliases, calledId)?.alias ?? null),
    figures: figures.of(sessionId),
  };
}
