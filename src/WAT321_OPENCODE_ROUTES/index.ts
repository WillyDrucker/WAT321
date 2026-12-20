import * as vscode from "vscode";
import { OutboundWatcher } from "../engine/dispatcher/outboundWatcher";
import { createOutputChannelLogger } from "../engine/outputChannelLogger";
import { SETTING } from "../engine/settingsKeys";
import { createOpenCodeDispatcher } from "./dispatch/openCodeDispatcher";
import { buildRoutesConfig, readRoutesSettings, writeRoutesConfig } from "./openCodeRoutesConfig";
import { OPENCODE_ROUTES_DIR } from "./openCodeRoutesPaths";
import { peekLocalProps, readLocalProps } from "./serve/localModelProbe";
import {
  clearOpenCodeApiKey,
  forgetOpenCodeApiKey,
  OPENCODE_API_KEY_SECRET,
  promptAndStoreOpenCodeApiKey,
  readOpenCodeApiKey,
} from "./serve/openCodeApiKey";
import { createOpenCodeServeManager } from "./serve/openCodeServeManager";
import { pickActiveInstance } from "./statusBar/activeInstancePicker";
import { createOpenCodeRoutesStatusBarItem } from "./statusBar/statusBarItem";

/**
 * OpenCode Routes tier entry. It keeps one thing true: the Routes
 * config on disk matches the settings, the stored API key, the picked
 * route, and the managed server's state, since that file is all the
 * MCP server sees. Every source of change funnels into
 * `applyCurrentConfig`, and a refresh timer covers what changes with
 * no event while the tier is enabled.
 */

/** How often an enabled tier re-reads what changes with no event:
 * llama-server's window and OpenCode's model list. */
const REFRESH_INTERVAL_MS = 30_000;

interface OpenCodeRoutesHandle {
  resetCleanup(): Promise<void>;
  dispose(): void;
}

export function activateOpenCodeRoutes(
  context: vscode.ExtensionContext
): OpenCodeRoutesHandle {
  const logger = createOutputChannelLogger("WAT321: OpenCode Routes");

  const statusBar = createOpenCodeRoutesStatusBarItem(context, logger);
  context.subscriptions.push({ dispose: () => statusBar.dispose() });

  const serveManager = createOpenCodeServeManager(logger);
  context.subscriptions.push({ dispose: () => serveManager.dispose() });

  // The watcher hands each outbound envelope the MCP server's
  // fire-and-forget path wrote to the matching dispatcher, and writes
  // the reply `wat321_bridge()` drains. Disposing it aborts every
  // in-flight dispatch and leaves a cancelled-by-shutdown reply, so a
  // reopened window shows an outcome instead of pending work forever.
  const outboundWatcher = new OutboundWatcher(logger);
  const opencodeDispatcher = createOpenCodeDispatcher("opencode");
  const localDispatcher = createOpenCodeDispatcher("local");
  outboundWatcher.register(opencodeDispatcher);
  outboundWatcher.register(localDispatcher);
  context.subscriptions.push(
    { dispose: () => void outboundWatcher.dispose() },
    opencodeDispatcher,
    localDispatcher
  );

  /** The stored key, read once and again after SecretStorage reports
   * a change. */
  let storedApiKey: string | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  /** Counts applies, so one that a newer apply overtook while it was
   * still collecting its inputs can tell and drop them. */
  let applySeq = 0;
  let watcherStarted = false;
  let disposed = false;

  /** Built from live values in one synchronous step, so a call that
   * finishes late can never write an older state over a newer one. The
   * local route carries the endpoint the running server was configured
   * with, so a reload in progress never pairs a new address with it. */
  const writeCurrentConfig = (): void => {
    const settings = readRoutesSettings();
    const state = serveManager.getState();
    const localEndpoint = state.serve !== null ? state.localEndpoint : settings.localEndpoint;
    const config = buildRoutesConfig(
      { ...settings, localEndpoint },
      state,
      peekLocalProps(localEndpoint).modelDisplayName
    );
    if (!writeRoutesConfig(config)) {
      logger.warn("config.json write failed, so the MCP server keeps the prior values");
    }
  };

  const applyCurrentConfig = async (): Promise<void> => {
    if (disposed) return;
    const seq = ++applySeq;
    const settings = readRoutesSettings();
    if (settings.enabled && refreshTimer === null) {
      refreshTimer = setInterval(() => void applyCurrentConfig(), REFRESH_INTERVAL_MS);
    } else if (!settings.enabled && refreshTimer !== null) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }

    // Constraint: the inputs take time to collect, and settings can
    // change meanwhile. An apply a newer one overtook stops here, or
    // it would bring the server back in line with settings long gone.
    let apiKey = "";
    let localContextWindow: number | null = null;
    if (settings.enabled) {
      if (storedApiKey === null) {
        const key = await readOpenCodeApiKey(context);
        if (seq !== applySeq) return;
        storedApiKey = key;
      }
      apiKey = storedApiKey;
      localContextWindow = (await readLocalProps(settings.localEndpoint)).nCtx;
      if (seq !== applySeq) return;
    }
    await serveManager.reconcile({ ...settings, localContextWindow, apiKey });
    if (disposed) return;
    writeCurrentConfig();
    // Dispatch waits for the first settled apply. A prompt an earlier
    // window left queued would otherwise run against the address of a
    // server that is gone.
    if (!watcherStarted) {
      watcherStarted = true;
      outboundWatcher.start();
    }
  };

  // A crash, a restart, or a changed model list reaches the config
  // through here. The apply also restarts a server that died.
  context.subscriptions.push(serveManager.onStateChanged(() => void applyCurrentConfig()));

  // Written before the first apply settles, so no reader is left on
  // the address of a server the previous window already took down.
  writeCurrentConfig();
  void applyCurrentConfig();

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration(`wat321.${SETTING.enableOpenCode}`) ||
        e.affectsConfiguration(`wat321.${SETTING.localEndpoint}`)
      ) {
        void applyCurrentConfig();
      }
    }),
    context.secrets.onDidChange((e) => {
      if (e.key !== OPENCODE_API_KEY_SECRET) return;
      storedApiKey = null;
      void applyCurrentConfig();
    })
  );

  // The picked route lives in preferences.json, which the click menu
  // writes, and a change there has to reach the config. The config is
  // watched too: when another window on the workspace stops publishing
  // its server, this window's takes its place at once.
  const stateWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(OPENCODE_ROUTES_DIR), "{preferences,config}.json")
  );
  stateWatcher.onDidChange(writeCurrentConfig);
  stateWatcher.onDidCreate(writeCurrentConfig);
  stateWatcher.onDidDelete(writeCurrentConfig);
  context.subscriptions.push(stateWatcher);

  context.subscriptions.push(
    vscode.commands.registerCommand("wat321.modelBridge.setOpenCodeApiKey", () =>
      promptAndStoreOpenCodeApiKey(context)
    ),
    vscode.commands.registerCommand("wat321.modelBridge.clearOpenCodeApiKey", () =>
      clearOpenCodeApiKey(context)
    ),
    // Cross-tier entry point: the Epic Handshake session menu's MODEL
    // row switches the active route through this command, since one
    // tool tier never imports another.
    vscode.commands.registerCommand(
      "wat321.modelBridge.pickActiveInstance",
      (kindFilter?: "remote" | "local") => pickActiveInstance(kindFilter)
    )
  );

  /** Stop the refresh and drop every apply still collecting its
   * inputs, so none of them starts the server again. */
  const haltApplies = (): void => {
    applySeq++;
    if (refreshTimer !== null) clearInterval(refreshTimer);
    refreshTimer = null;
  };

  return {
    /** The window lives on, so the server only stops and the next
     * settings change brings it back. */
    async resetCleanup(): Promise<void> {
      await forgetOpenCodeApiKey(context);
      haltApplies();
      serveManager.stop();
      writeCurrentConfig();
    },
    dispose(): void {
      disposed = true;
      haltApplies();
      serveManager.dispose();
      // An MCP server that outlives this window must not keep the address.
      writeCurrentConfig();
      logger.dispose();
    },
  };
}
