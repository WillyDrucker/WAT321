import * as vscode from "vscode";
import { SETTING } from "../engine/settingsKeys";

/** The setting that turns the bridge on, and the ones for the providers it needs. */

export const PROVIDER_SETTINGS = [SETTING.enableClaude, SETTING.enableCodex, SETTING.enableOpenCode];

export function isEpicHandshakeEnabled(): boolean {
  return vscode.workspace.getConfiguration("wat321").get<boolean>(SETTING.epicHandshakeEnabled, false);
}

export async function setEpicHandshakeEnabled(isEnabled: boolean): Promise<void> {
  await vscode.workspace
    .getConfiguration("wat321")
    .update(SETTING.epicHandshakeEnabled, isEnabled, vscode.ConfigurationTarget.Global);
}

/** Which providers are turned on in WAT321. Installed or not is another question. */
export function enabledProviders(): { claude: boolean; codex: boolean; openCode: boolean } {
  const config = vscode.workspace.getConfiguration("wat321");
  return {
    claude: config.get<boolean>(SETTING.enableClaude, true),
    codex: config.get<boolean>(SETTING.enableCodex, true),
    openCode: config.get<boolean>(SETTING.enableOpenCode, false),
  };
}

/** The bridge goes from Claude to Codex or OpenCode. */
export function hasProvidersForBridge(): boolean {
  const { claude, codex, openCode } = enabledProviders();
  return claude && (codex || openCode);
}
