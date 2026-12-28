import * as vscode from "vscode";
import { openWorkspaceId } from "../../engine/openWorkspace";
import { findRoute, managedServe, readRoutesConfig } from "../../shared/bridge/routesConfig";
import { sessionDisplayName } from "../../shared/bridge/serverSettings";
import { readAliases, sessionNamed, updateAliases, type AliasedSession, type AliasMap, type SessionTarget } from "../../shared/bridge/sessionAliases";
import { readServeSessions } from "../../shared/providers/opencode/serveSessions";
import { makeBackItem, makeCancelItem, makePauseResumeItem } from "../../shared/ui/menuRows";
import { isPaused, setPaused } from "../bridgeWindowState";
import { EPIC_HANDSHAKE_MENU_TEXT, warnNotSaved } from "../statusBar/menuActions";
import { sessionRows, type SessionsAction, type SessionsRow } from "./openCodeSessionsRows";
import { pickOtherSession } from "./otherSessionPicker";

/**
 * The menu for the sessions of OpenCode or of the local model. A prompt that names none runs in the active
 * one, and without an active one it starts a new one.
 */

/** Two rows are for the menu above: the way back, and cancelling the turn that runs. */
type Handover = "back" | "cancel-turn" | undefined;

const EMPTY_HINT: Record<SessionTarget, string> = {
  opencode: "No OpenCode sessions yet. The next prompt creates one.",
  local: "No Local LLM sessions yet. The next prompt creates one (requires Local Endpoint set in WAT321 settings).",
};

export async function showOpenCodeSessionsPicker(target: SessionTarget): Promise<Handover> {
  const aliases = readAliases(openWorkspaceId());
  const config = readRoutesConfig(openWorkspaceId());
  const serve = managedServe(config);
  const sessions = aliases[target];
  const onServer = serve === null ? [] : await readServeSessions(serve, Object.values(sessions).map(({ sessionId }) => sessionId));
  const menu = new SessionsMenu(target, aliases);

  const isLocal = target === "local";
  const route = findRoute(config, null, target);
  // llama-server knows best what it has loaded.
  const model = (isLocal && route?.loadedModel) || (route?.alias ?? (isLocal ? "Local LLM" : "(none)"));
  const paused = makePauseResumeItem(isPaused(), EPIC_HANDSHAKE_MENU_TEXT);
  const count = Object.keys(sessions).length;
  const rows: SessionsRow[] = [
    { ...makeBackItem(), rowKind: "back" },
    ...sessionRows({ isLocal, model, activeAlias: menu.activeAlias, count }),
    { ...paused, rowKind: paused.action },
    { ...makeCancelItem(EPIC_HANDSHAKE_MENU_TEXT), rowKind: "cancel" },
  ];
  const picked = await vscode.window.showQuickPick(rows, {
    title: isLocal ? "Manage Local LLM" : "Manage OpenCode",
    placeHolder: count === 0 ? EMPTY_HINT[target] : "Choose an action",
  });
  if (picked?.rowKind === "current" && count > 0) {
    const choice = await pickOtherSession(target, sessions, menu.activeAlias, config, onServer);
    if (choice === "cancel-turn" || choice === undefined) return choice;
    if (choice !== "again" && choice.alias !== menu.activeAlias) menu.activate(choice.alias);
    return showOpenCodeSessionsPicker(target);
  }
  const outcome = picked && (await menu.run(picked.rowKind));
  return outcome === "again" ? showOpenCodeSessionsPicker(target) : outcome;
}

/** What the rows do. `again` opens the menu once more. */
class SessionsMenu {
  readonly activeAlias: string | null;
  private readonly sessions: Record<string, AliasedSession>;
  private readonly backend: string;

  constructor(
    private readonly target: SessionTarget,
    aliases: AliasMap
  ) {
    this.activeAlias = aliases.activeAliases[target];
    this.sessions = aliases[target];
    this.backend = target === "local" ? "Local" : "OpenCode";
  }

  async run(action: SessionsAction): Promise<Handover | "again"> {
    switch (action) {
      case "back":
        return "back";
      case "cancel":
        return "cancel-turn";
      case "pause":
        setPaused(true);
        return undefined;
      case "resume":
        setPaused(false);
        return "again";
      case "model":
        return this.chooseModel();
      case "current":
        say(`No ${this.backend} sessions yet. The next prompt to ${this.backend} creates one automatically.`);
        return "again";
      case "reset":
        await this.reset();
        return "again";
      case "delete":
        await this.deleteActive();
        return "again";
      case "delete-all":
        await this.deleteAll();
        return "again";
    }
  }

  activate(alias: string): void {
    const name = sessionDisplayName(openWorkspaceId(), this.target, alias);
    this.change((map) => (map.activeAliases[this.target] = alias), `Active ${this.backend} session: ${name}.`);
  }

  private async chooseModel(): Promise<"again" | undefined> {
    if (this.target === "local") {
      await vscode.commands.executeCommand("workbench.action.openSettings", "@id:wat321.localEndpoint");
      return undefined;
    }
    await vscode.commands.executeCommand("wat321.modelBridge.pickActiveInstance", "remote");
    return "again";
  }

  private async reset(): Promise<void> {
    if (this.activeAlias === null) return say(`No active ${this.backend} session. The next prompt creates a fresh one.`);
    const question = `Reset ${this.backend} session? Next prompt starts fresh. The current alias (${this.activeAlias}) stays in the bucket and can be re-selected from CURRENT.`;
    if (!(await confirm(question, "Reset"))) return;
    this.change(
      (map) => (map.activeAliases[this.target] = null),
      `${this.backend}: active session cleared. Next prompt creates a fresh session.`
    );
  }

  private async deleteActive(): Promise<void> {
    const alias = this.activeAlias;
    if (alias === null) return say(`No active ${this.backend} session to delete. Use DELETE ALL to clear past sessions.`);
    const name = sessionDisplayName(openWorkspaceId(), this.target, alias);
    const question = `Delete ${this.backend} session "${name}"? Removes the alias entry for ${alias}. OpenCode keeps the underlying session for recovery.`;
    if (!(await confirm(question, "Delete"))) return;
    this.change((map) => this.takeOut(map, [alias]), `Deleted ${this.backend} session ${alias}.`);
  }

  private async deleteAll(): Promise<void> {
    const all = Object.keys(this.sessions);
    if (all.length === 0) return say(`No ${this.backend} sessions to delete.`);
    const s = all.length === 1 ? "" : "s";
    const question = `Delete ALL ${all.length} ${this.backend} session${s}? Clears every alias. OpenCode keeps the underlying sessions for recovery.`;
    if (!(await confirm(question, "Delete All"))) return;
    this.change((map) => this.takeOut(map, all), `${this.backend}: cleared ${all.length} session${s}.`);
  }

  /** Only the sessions that the question was about. A name can have gone to a new one meanwhile. */
  private takeOut(map: AliasMap, aliases: string[]): void {
    for (const alias of aliases) {
      if (sessionNamed(map, this.target, alias)?.sessionId !== this.sessions[alias].sessionId) continue;
      delete map[this.target][alias];
      if (map.activeAliases[this.target] === alias) map.activeAliases[this.target] = null;
    }
  }

  /** On the names as they are now. A prompt can have made a session while the dialog was open. */
  private change(change: (map: AliasMap) => void, done: string): void {
    if (updateAliases(openWorkspaceId(), change)) say(done);
    else warnNotSaved();
  }
}

function say(message: string): void {
  void vscode.window.showInformationMessage(message);
}

async function confirm(question: string, yes: string): Promise<boolean> {
  return (await vscode.window.showWarningMessage(question, yes, "Cancel")) === yes;
}
