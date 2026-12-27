import * as vscode from "vscode";
import { formatRelativeTime } from "../../engine/durationFormat";
import { openWorkspaceId } from "../../engine/openWorkspace";
import type { RoutesConfig } from "../../shared/bridge/routesConfig";
import { sessionDisplayName } from "../../shared/bridge/serverSettings";
import type { AliasedSession, SessionTarget } from "../../shared/bridge/sessionAliases";
import type { ServeSession } from "../../shared/providers/opencode/serveSessions";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { isPaused, setPaused } from "../bridgeWindowState";
import { EPIC_HANDSHAKE_MENU_TEXT } from "../statusBar/menuActions";

type Choice = { alias: string } | "again" | "cancel-turn" | undefined;

/** Lists the sessions with their model and age, and returns the one that's picked. `again` goes back to the
 * menu it came from. */
export async function pickOtherSession(
  target: SessionTarget,
  sessions: Record<string, AliasedSession>,
  activeAlias: string | null,
  config: RoutesConfig | null,
  onServer: ServeSession[]
): Promise<Choice> {
  const sessionRows = Object.entries(sessions).map(([alias, { sessionId, instanceId }]) => {
    const route = config?.instances.find(({ id }) => id === instanceId);
    const known = onServer.find(({ id }) => id === sessionId);
    const age = known?.updatedAt ? [formatRelativeTime(known.updatedAt)] : [];
    return {
      label: `${alias === activeAlias ? "✔️ " : ""}${sessionDisplayName(openWorkspaceId(), target, alias)}`,
      description: [route?.alias ?? known?.modelId ?? "(no model)", ...age].join("  -  "),
      choice: { alias },
    };
  });
  const paused = makePauseResumeItem(isPaused(), EPIC_HANDSHAKE_MENU_TEXT);
  const rows = [
    { ...makeBackItem(), choice: "again" as const },
    ...sessionRows,
    { ...paused, choice: paused.action === "resume" ? ("again" as const) : undefined },
    { ...makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT), choice: "cancel-turn" as const },
  ];
  const picked = await vscode.window.showQuickPick(rows, {
    title: `Switch ${target === "local" ? "Local" : "OpenCode"} session`,
    placeHolder: "Pick a session to mark active",
  });
  if (picked !== undefined && "action" in picked && (picked.action === "pause" || picked.action === "resume")) {
    setPaused(picked.action === "pause");
  }
  return picked?.choice;
}
