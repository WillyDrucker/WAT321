import * as vscode from "vscode";
import { openWorkspaceId } from "../../engine/openWorkspace";
import { forgetLastRoute } from "../../shared/bridge/openCodeBeat";
import { readRoutesConfig, targetOf } from "../../shared/bridge/routesConfig";
import { activeSession, readAliases } from "../../shared/bridge/sessionAliases";
import { makeBackItem, makeSeparator } from "../../shared/ui/menuRows";
import { savePickedRouteId } from "../pickedRoute";

/** Lets the user pick the route new sessions start on, among those of one kind or among all. */
export async function pickRoute(kind?: "remote" | "local"): Promise<void> {
  const config = readRoutesConfig(openWorkspaceId());
  const routes = (config?.instances ?? []).filter((route) => kind === undefined || route.kind === kind);
  const rows = routes.map((route) => ({
    label: `${route.id === config?.activeInstanceId ? "✔️ " : ""}${route.alias}`,
    description: `${route.kind} - ${route.dataRetention}`,
    detail: route.kind === "local" ? route.endpoint : `model=${route.model}`,
    route,
  }));
  const row = await vscode.window.showQuickPick<vscode.QuickPickItem & Partial<(typeof rows)[number]>>(
    [makeBackItem(), makeSeparator(), ...rows],
    { title: "Active OpenCode instance", placeHolder: "Pick the route new sessions start on" }
  );
  const picked = row?.route;
  if (picked === undefined) return;
  if (!savePickedRouteId(picked.id)) {
    void vscode.window.showWarningMessage("OpenCode: the active instance could not be saved.");
    return;
  }
  // Otherwise the route that answered last would still go first.
  forgetLastRoute(openWorkspaceId());

  const target = targetOf(picked);
  const aliases = readAliases(openWorkspaceId());
  const session = activeSession(aliases, target);
  // One whose route is gone goes along with the pick.
  const its = config?.instances.find(({ id }) => id === session?.instanceId);
  const stays =
    its && its.id !== picked.id
      ? ` Session ${aliases.activeAliases[target]} stays on ${its.alias}. Start a new session to use ${picked.alias}.`
      : "";
  void vscode.window.showInformationMessage(`OpenCode: active instance set to ${picked.alias}.${stays}`);
}
