import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomic } from "../../../engine/fs/atomicWrite";
import { CLAUDE_SETTINGS_PATH } from "./claudeHome";

/**
 * Adds and removes MCP tool names in the `permissions.allow` list of
 * Claude's user settings, `~/.claude/settings.json`. Claude asks the
 * user to approve each new MCP tool on first use, and the user has just
 * chosen to install the server, so the installer seeds its tools and
 * the uninstall takes them out again. A settings file that will not
 * parse is left alone, and the user gets the normal prompt.
 */

interface MinimalLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

interface ClaudeSettings {
  permissions?: {
    allow?: string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/** Retired tool names a user's Claude settings can still hold. The
 * pre-allow only adds and the uninstall removes only current names, so
 * neither takes these out. A newly retired name is added here. */
const LEGACY_RETIRED_TOOLS = [
  "mcp__wat321__wat321_inbox",
  "mcp__wat321__wat321_list",
] as const;

/** Remove retired tool names from the allowlist. The installer runs it
 * on every install, which includes every activation while the bridge
 * is on, right after the pre-allow has reported a file it could not
 * read. Changes nothing when none is present. */
export function healLegacyAllowlistEntries(logger: MinimalLogger): void {
  removeAllowed(LEGACY_RETIRED_TOOLS, logger, false);
}

/** Add `toolNames` to `permissions.allow`, skipping any already there.
 * Does nothing when the file exists and will not parse. */
export function preAllowMcpTools(
  toolNames: readonly string[],
  logger: MinimalLogger
): void {
  let settings: ClaudeSettings = {};
  if (existsSync(CLAUDE_SETTINGS_PATH)) {
    try {
      settings = JSON.parse(
        readFileSync(CLAUDE_SETTINGS_PATH, "utf8")
      ) as ClaudeSettings;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(
        `~/.claude/settings.json parse skipped (${msg}); user will see one-time permission prompt on first call`
      );
      return;
    }
  }

  if (!settings.permissions) settings.permissions = {};
  if (!Array.isArray(settings.permissions.allow)) settings.permissions.allow = [];

  let added = 0;
  for (const tool of toolNames) {
    if (!settings.permissions.allow.includes(tool)) {
      settings.permissions.allow.push(tool);
      added++;
    }
  }
  if (added === 0) return;

  try {
    mkdirSync(dirname(CLAUDE_SETTINGS_PATH), { recursive: true });
  } catch {
    // the write below reports it
  }
  if (writeSettings(settings)) {
    logger.info(`pre-allowed ${added} MCP tool(s) in ~/.claude/settings.json`);
  } else {
    logger.warn(
      "~/.claude/settings.json could not be written; user will see one-time permission prompt on first call"
    );
  }
}

/** Remove `toolNames` from `permissions.allow`. Constraint: nothing
 * records which entries WAT321 added, so a matching entry the user
 * added by hand is removed too. */
export function unAllowMcpTools(
  toolNames: readonly string[],
  logger: MinimalLogger
): void {
  removeAllowed(toolNames, logger, true);
}

function removeAllowed(
  toolNames: readonly string[],
  logger: MinimalLogger,
  reportUnreadable: boolean
): void {
  if (!existsSync(CLAUDE_SETTINGS_PATH)) return;
  let settings: ClaudeSettings;
  try {
    settings = JSON.parse(
      readFileSync(CLAUDE_SETTINGS_PATH, "utf8")
    ) as ClaudeSettings;
  } catch (err) {
    if (reportUnreadable) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`~/.claude/settings.json parse skipped (${msg}); its MCP tool entries stay`);
    }
    return;
  }
  const allow = settings.permissions?.allow;
  if (!Array.isArray(allow)) return;
  const before = allow.length;
  const filtered = allow.filter(
    (t): t is string => typeof t === "string" && !toolNames.includes(t)
  );
  if (filtered.length === before) return;
  if (settings.permissions === undefined) return;
  settings.permissions.allow = filtered;
  const removed = before - filtered.length;
  if (writeSettings(settings)) {
    logger.info(`removed ${removed} MCP tool entry/entries from ~/.claude/settings.json`);
  } else {
    logger.warn(
      `~/.claude/settings.json could not be written; ${removed} MCP tool entry/entries stay`
    );
  }
}

function writeSettings(settings: ClaudeSettings): boolean {
  return writeFileAtomic(CLAUDE_SETTINGS_PATH, `${JSON.stringify(settings, null, 2)}\n`);
}
