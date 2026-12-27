import * as vscode from "vscode";
import { PromptMailbox } from "../engine/mailbox/promptMailbox";
import { openCodeRoutesStateDir, openWorkspaceId, openWorkspacePath } from "../engine/openWorkspace";
import { createOutputChannelLogger } from "../engine/outputChannelLogger";
import { SETTING } from "../engine/settingsKeys";
import type { Envelope, PromptResult } from "../engine/mailbox/envelope";
import { askOpenCode } from "../shared/bridge/openCodeCall";
import { readRoutesConfig } from "../shared/bridge/routesConfig";
import type { SessionTarget } from "../shared/bridge/sessionAliases";
import { buildRoutesConfig, readRoutesSettings, writeRoutesConfig } from "./routesConfigFile";
import { peekLocalProps, readLocalProps } from "./serve/localModelProbe";
import {
  clearOpenCodeApiKey,
  forgetOpenCodeApiKey,
  OPENCODE_API_KEY_SECRET,
  promptAndStoreOpenCodeApiKey,
  readOpenCodeApiKey,
} from "./serve/openCodeApiKey";
import { OpenCodeServeManager } from "./serve/openCodeServeManager";
import { pickRoute } from "./statusBar/routePicker";
import { createOpenCodeRoutesStatusBarItem } from "./statusBar/statusBarItem";

/**
 * OpenCode Routes: it runs an `opencode serve` of its own and keeps the routes file right, which is all the
 * bridge's server knows. The file follows the settings, the API key, the picked route and the managed
 * server, and whatever changes one of them ends up in `apply`.
 */

/** For what changes without a word: OpenCode's list of models, and what llama-server has loaded. */
const REFRESH_INTERVAL_MS = 30_000;
/** For a prompt nobody waits for. A cold local model gets its answer out in that time, and one that hangs
 * still ends. */
const DETACHED_CALL_MS = 10 * 60_000;

interface OpenCodeRoutes extends vscode.Disposable {
  resetCleanup(): Promise<void>;
}

export function activateOpenCodeRoutes(context: vscode.ExtensionContext): OpenCodeRoutes {
  const logger = createOutputChannelLogger("WAT321: OpenCode Routes");
  const serveManager = new OpenCodeServeManager(logger);
  const mailboxes = openMailboxes(logger);
  /** Read once, and again when VS Code says it changed. */
  let apiKey: string | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  /** Counts the applies. One that a newer one overtook has settings that are gone by now, and stops. */
  let applies = 0;
  let areMailboxesOpen = false;
  let isDisposed = false;

  /** Made in one go out of what is true right now, so a slow apply never writes something older. */
  const writeConfig = (): void => {
    const settings = readRoutesSettings();
    const state = serveManager.getState();
    // The endpoint the running server knows. During a reload the new one would go with the wrong server.
    const localEndpoint = state.serve === null ? settings.localEndpoint : state.localEndpoint;
    const config = buildRoutesConfig({ ...settings, localEndpoint }, state, peekLocalProps(localEndpoint).modelDisplayName);
    if (!writeRoutesConfig(config)) logger.warn("the routes file couldn't be written, so the bridge goes by the last one");
  };

  const apply = async (): Promise<void> => {
    if (isDisposed) return;
    const number = ++applies;
    const settings = readRoutesSettings();
    if (settings.enabled) refreshTimer ??= setInterval(() => void apply(), REFRESH_INTERVAL_MS);
    else stopRefresh();
    const key = apiKey ?? (settings.enabled ? await readOpenCodeApiKey(context) : "");
    const localContextWindow = settings.enabled ? (await readLocalProps(settings.localEndpoint)).nCtx : null;
    if (number !== applies) return;
    if (settings.enabled) apiKey = key;
    await serveManager.reconcile({ ...settings, localContextWindow, apiKey: key });
    if (isDisposed) return;
    writeConfig();
    if (areMailboxesOpen) return;
    // Not sooner: a prompt that waits since the last session would go to the address of a server that's gone.
    areMailboxesOpen = true;
    for (const mailbox of mailboxes) mailbox.open();
  };

  const stopRefresh = (): void => {
    if (refreshTimer !== null) clearInterval(refreshTimer);
    refreshTimer = null;
  };
  /** Ends the applies that are still on their way too, so none starts the server again. */
  const halt = (): void => {
    applies++;
    stopRefresh();
  };

  const routesFiles = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(openCodeRoutesStateDir()), "{preferences,config}.json")
  );
  // The picked route lies in one of them. The other one changes when another window lets go of it, and then
  // this window's server takes its place.
  for (const on of [routesFiles.onDidChange, routesFiles.onDidCreate, routesFiles.onDidDelete]) on(writeConfig);

  context.subscriptions.push(
    routesFiles,
    createOpenCodeRoutesStatusBarItem(context, logger),
    { dispose: () => mailboxes.forEach((mailbox) => mailbox.close()) },
    // It crashed, started again, or lists other models.
    serveManager.onStateChanged(() => void apply()),
    vscode.workspace.onDidChangeConfiguration((change) => {
      const isOurs = [SETTING.enableOpenCode, SETTING.localEndpoint].some((key) => change.affectsConfiguration(`wat321.${key}`));
      if (isOurs) void apply();
    }),
    context.secrets.onDidChange(({ key }) => {
      if (key !== OPENCODE_API_KEY_SECRET) return;
      apiKey = null;
      void apply();
    }),
    // Both had another name for a while, and users' shortcuts can hold either.
    ...["setZenApiKey", "setOpenCodeApiKey"].map((name) =>
      vscode.commands.registerCommand(`wat321.modelBridge.${name}`, () => promptAndStoreOpenCodeApiKey(context))
    ),
    ...["clearZenApiKey", "clearOpenCodeApiKey"].map((name) =>
      vscode.commands.registerCommand(`wat321.modelBridge.${name}`, () => clearOpenCodeApiKey(context))
    ),
    // The bridge's session menu asks for it this way, since no feature imports another.
    vscode.commands.registerCommand("wat321.modelBridge.pickActiveInstance", pickRoute)
  );

  // Until the first apply is through, the file still has the address of the last session's server.
  writeConfig();
  void apply();

  return {
    async resetCleanup(): Promise<void> {
      await forgetOpenCodeApiKey(context);
      halt();
      serveManager.stop();
      writeConfig();
    },
    dispose(): void {
      isDisposed = true;
      halt();
      serveManager.dispose();
      // The bridge's server can outlive this window, and the address can't.
      writeConfig();
      logger.dispose();
    },
  };
}

/** For the prompts nobody waits for. The bridge's server leaves them here, since it ends with its session.
 * Without an open folder nobody has a mailbox. */
function openMailboxes(logger: ReturnType<typeof createOutputChannelLogger>): PromptMailbox[] {
  const workspacePath = openWorkspacePath();
  if (workspacePath === null) return [];
  return (["opencode", "local"] as const).map(
    (target) =>
      new PromptMailbox({ target, workspacePath, oneAtATime: false, run: (prompt, signal) => runDetached(target, prompt, signal), logger })
  );
}

function runDetached(target: SessionTarget, prompt: Envelope, signal: AbortSignal): Promise<PromptResult> {
  const routeId = prompt.instanceId ?? null;
  const call = {
    workspaceId: openWorkspaceId(),
    id: prompt.id,
    target,
    prompt: prompt.body,
    session: prompt.sessionAlias ?? null,
    routeId,
    // A prompt that names no model has the backend's own name in there.
    namedRouteId: prompt.alias === target ? null : routeId,
    waitMode: "fire-and-forget" as const,
    timeoutMs: DETACHED_CALL_MS,
    signal,
  };
  // The file can still name a server after OpenCode was turned off, if it couldn't be written.
  return askOpenCode(call, readRoutesSettings().enabled ? readRoutesConfig(call.workspaceId) : null);
}
