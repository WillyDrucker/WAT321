import * as vscode from "vscode";
import { errorText } from "../engine/errorText";
import { openWorkspaceId, openWorkspacePath } from "../engine/openWorkspace";
import { createOutputChannelLogger, type OutputChannelLogger } from "../engine/outputChannelLogger";
import { BRIDGE_TOOLS } from "../shared/bridge/bridgeTools";
import { allowTools, disallowAddedTools } from "./allowedTools";
import { addServer, removeServer } from "./claudeMcpCli";
import { hasUserEntry, isUserEntryCurrent, removeDeadEntries, serverEntry, writeProjectEntry } from "./mcpEntry";
import { installServer, removeOldServerFiles, SERVER_PATH } from "./serverFiles";

/**
 * Puts the bridge's server in place and tells Claude about it, or takes it back out. Epic Handshake's switch
 * runs both, and while it's on every start installs again, so an upgrade brings its own server. When all is
 * current, nothing gets written.
 */

/** Reading a page needs no permission in Claude, a tool does. */
const TOOLS = Object.values(BRIDGE_TOOLS).map((tool) => `mcp__wat321__${tool}`);

/** By then a Claude session that was just starting an older server has read all of its modules. */
const OLD_FILES_STAY_MS = 60_000;

export function registerBridgeInstall(context: vscode.ExtensionContext): void {
  const logger = createOutputChannelLogger("WAT321: Bridge");
  let cleanup: NodeJS.Timeout | undefined;
  const install = async (): Promise<void> => {
    try {
      installServer(context.extensionPath);
      await tellClaude(logger);
      allowTools(TOOLS, logger);
    } catch (err) {
      logger.error(`the bridge isn't installed: ${errorText(err)}`);
      throw err;
    }
    clearTimeout(cleanup);
    cleanup = setTimeout(() => void removeOldServerFiles(context.extensionPath), OLD_FILES_STAY_MS);
  };
  const uninstall = async (): Promise<void> => {
    await removeServer(logger, openWorkspacePath());
    disallowAddedTools(logger);
  };

  // One at a time, in the order they were asked for. Side by side, the last to finish would win.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = (run: () => Promise<void>) => (): Promise<void> => {
    const next = last.then(run, run);
    last = next.catch(() => undefined);
    return next;
  };
  context.subscriptions.push(
    logger,
    { dispose: () => clearTimeout(cleanup) },
    vscode.commands.registerCommand("wat321.bridge.installUnified", inTurn(install)),
    vscode.commands.registerCommand("wat321.bridge.uninstallUnified", inTurn(uninstall))
  );
}

/** An open folder has the entry in its own `.mcp.json`. A window without one gets it for every project, so
 * the bridge works there too, and that one goes again as soon as a project has its own. */
async function tellClaude(logger: OutputChannelLogger): Promise<void> {
  const project = openWorkspacePath();
  const entry = serverEntry(openWorkspaceId(), project);
  removeDeadEntries(logger);
  if (project === null) {
    if (isUserEntryCurrent(entry)) return;
  } else {
    const result = await writeProjectEntry(project, entry);
    if (result !== "failed") {
      logger.info(`the bridge's entry in .mcp.json is ${result} (${SERVER_PATH})`);
      if (hasUserEntry()) await removeServer(logger);
      return;
    }
    logger.warn(".mcp.json can't be read or is locked, so the claude CLI registers the bridge");
  }
  // The CLI refuses a name that's already there.
  await removeServer(logger, project);
  await addServer(entry, project);
  logger.info(`the claude CLI registered the bridge (${SERVER_PATH})`);
}
