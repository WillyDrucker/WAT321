import * as vscode from "vscode";
import { createOutputChannelLogger } from "../engine/outputChannelLogger";
import { workspaceId } from "../engine/wat321Paths";
import {
  healLegacyAllowlistEntries,
  preAllowMcpTools,
  unAllowMcpTools,
} from "../shared/providers/claude/mcpAllowlist";
import {
  runClaudeCli,
  silentLogger,
  removeMcpEntries,
  sweepStaleClaudeJsonEntries,
  type UnifiedLogger,
} from "./installerClaudeCli";
import {
  hasUserEntry,
  isUserEntryCurrent,
  unifiedMcpEntry,
  writeProjectEntry,
} from "./installerMcpEntry";
import { copyProdModules } from "./installerProdModules";
import {
  BRIDGE_BIN_DIR,
  extractUnifiedScripts,
  UNIFIED_MCP_NAME,
} from "./installerScripts";

/**
 * Installs and removes the WAT321 MCP server in Claude. Epic Handshake's
 * toggle is the one switch: enabling runs `wat321.bridge.installUnified`
 * and disabling runs `wat321.bridge.uninstallUnified`, both internal
 * commands with no palette entry. The install also runs on every
 * activation while the bridge is on, so an upgrade lands its scripts
 * with no toggle. A run that finds everything current changes nothing.
 */

// The tool surface pre-allowed in Claude settings. Read-only state
// ships as MCP resources instead, which need no pre-allowance because
// `resources/read` is a different permission surface than tool calls.
const UNIFIED_ALLOWED_TOOLS = [
  "mcp__wat321__wat321_ask",
  "mcp__wat321__wat321_session",
  "mcp__wat321__wat321_bridge",
] as const;

/** Extract the scripts and their packages, register the MCP entry, and
 * pre-allow the tools. */
async function installUnifiedBridge(
  context: vscode.ExtensionContext,
  logger: UnifiedLogger = silentLogger
): Promise<{ ok: boolean; error?: string; scriptPath?: string }> {
  let scriptPath: string;
  try {
    scriptPath = extractUnifiedScripts(context);
    logger.info(`unified bridge scripts extracted to ${BRIDGE_BIN_DIR}`);
    const missing = await copyProdModules(context, BRIDGE_BIN_DIR, logger);
    if (missing.length > 0) {
      // Registered like this, Claude would start a server that cannot
      // import its packages.
      throw new Error(
        `${missing.length} runtime package${missing.length === 1 ? "" : "s"} could not be copied (${missing.slice(0, 3).join(", ")})`
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`extractUnifiedScripts failed: ${msg}`);
    return { ok: false, error: msg };
  }

  // With a folder open the entry lives in `<workspace>/.mcp.json` at
  // project scope. With no folder open it falls back to user scope in
  // `~/.claude.json` with the sentinel `default` wsId, so a folderless
  // window still gets a working bridge. Project scope wins once a folder
  // opens, and the leftover user-scope entry is swept on that install.
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  const workspaceCwd = workspaceFolder?.uri.fsPath;
  const wsId = workspaceId();
  const scope: "project" | "user" = workspaceCwd ? "project" : "user";
  const entry = unifiedMcpEntry(scriptPath, wsId, workspaceCwd);

  sweepStaleClaudeJsonEntries(logger);
  if (workspaceCwd) {
    const project = await writeProjectEntry(workspaceCwd, entry);
    if (project !== "failed") {
      logger.info(`${UNIFIED_MCP_NAME} entry in .mcp.json ${project} (wsId=${wsId})`);
      // The CLI is spawned only when a user-scope entry is there to
      // remove, which a routine activation never has.
      if (hasUserEntry()) await removeMcpEntries(logger);
      return finishInstall(scriptPath, logger);
    }
    logger.warn(".mcp.json is unreadable or locked, registering through the claude CLI");
  } else if (isUserEntryCurrent(entry)) {
    logger.info(`${UNIFIED_MCP_NAME} user-scope entry current (folderless wsId=${wsId})`);
    return finishInstall(scriptPath, logger);
  }

  // `claude mcp add` refuses a name that is already registered, so any
  // entry left at either scope is removed first.
  await removeMcpEntries(logger, workspaceCwd);
  const add = await runClaudeCli(
    [
      "mcp",
      "add",
      "-s",
      scope,
      UNIFIED_MCP_NAME,
      ...Object.entries(entry.env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
      "--",
      entry.command,
      ...entry.args,
    ],
    workspaceCwd
  );
  if (add.code !== 0) {
    const msg = `claude mcp add failed (exit ${add.code}): ${add.stderr.trim() || add.stdout.trim()}`;
    logger.error(msg);
    return { ok: false, error: msg };
  }
  logger.info(`claude mcp add ${UNIFIED_MCP_NAME} succeeded (${scope} scope, wsId=${wsId})`);
  return finishInstall(scriptPath, logger);
}

/** Pre-allow the tool surface, then heal allowlist entries for retired
 * bridge tools, which the additive pre-allow never removes. */
function finishInstall(
  scriptPath: string,
  logger: UnifiedLogger
): { ok: boolean; scriptPath: string } {
  preAllowMcpTools(UNIFIED_ALLOWED_TOOLS, logger);
  healLegacyAllowlistEntries(logger);
  return { ok: true, scriptPath };
}

/** Remove the bridge from Claude: the entry at project scope and at
 * user scope, and the pre-allowed tools. */
async function uninstallUnifiedBridge(
  logger: UnifiedLogger = silentLogger
): Promise<void> {
  await removeMcpEntries(
    logger,
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
  );
  unAllowMcpTools(UNIFIED_ALLOWED_TOOLS, logger);
}

/** Register the install and uninstall commands. Both are safe to run
 * twice in a row, and they run one at a time in the order they were
 * asked for: an install and an uninstall that overlapped would leave
 * whichever finished last, and two installs share their swap folders. */
export function registerUnifiedBridgeCommands(
  context: vscode.ExtensionContext
): void {
  const logger = createOutputChannelLogger("WAT321: Bridge");
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const next = last.then(run, run);
    last = next.catch(() => undefined);
    return next;
  };
  context.subscriptions.push(
    logger,
    vscode.commands.registerCommand("wat321.bridge.installUnified", () =>
      inTurn(async () => {
        const result = await installUnifiedBridge(context, logger);
        if (!result.ok) {
          throw new Error(result.error || "unified bridge install failed");
        }
      })
    ),
    vscode.commands.registerCommand("wat321.bridge.uninstallUnified", () =>
      inTurn(() => uninstallUnifiedBridge(logger))
    )
  );
}
