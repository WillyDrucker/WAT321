import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../engine/fs/atomicWrite";
import { isJsonObject, readJsonObject, type JsonObject } from "../engine/json";
import type { OutputChannelLogger } from "../engine/outputChannelLogger";
import { WAT321_ROOT } from "../engine/wat321Paths";
import { CLAUDE_SETTINGS_PATH } from "../shared/providers/claude/claudeHome";

/**
 * WAT321's MCP tools in the `permissions.allow` list of Claude's user settings. The user has just turned
 * the bridge on, so Claude doesn't have to ask about each tool again. What was added is on record, and
 * turning the bridge off takes only that out: an entry the user made stays.
 */

type Logger = Pick<OutputChannelLogger, "info" | "warn">;

const ADDED_TOOLS_PATH = join(WAT321_ROOT, "bridge", "allowed-tools.json");

/** Names of tools that are gone, which only an older version can have added. */
const RETIRED_TOOLS = ["mcp__wat321__wat321_inbox", "mcp__wat321__wat321_list"];

/** Adds the tools that aren't there yet, and takes out the retired ones. */
export function allowTools(tools: readonly string[], logger: Logger): void {
  const list = readAllowList();
  if (list === null) {
    logger.warn("~/.claude/settings.json isn't valid JSON, so Claude asks once about each bridge tool");
    return;
  }
  const added = tools.filter((tool) => !list.allow.includes(tool));
  const kept = list.allow.filter((entry) => !RETIRED_TOOLS.includes(String(entry)));
  // An older version kept no record, and it always added all of them. A single one is the user's own.
  if (added.length === 0 && !existsSync(ADDED_TOOLS_PATH)) recordAdded([...tools]);
  if (added.length === 0 && kept.length === list.allow.length) return;

  if (!writeAllowList(list, [...kept, ...added])) {
    logger.warn("~/.claude/settings.json could not be written, so Claude asks once about each bridge tool");
    return;
  }
  // After the settings: a tool on record that isn't in the list could be one the user adds later.
  if (added.length > 0) recordAdded([...readAdded(), ...added]);
  logger.info(`allowed ${added.length} bridge tool(s) in ~/.claude/settings.json`);
}

/** Takes out the tools on record. */
export function disallowAddedTools(logger: Logger): void {
  const added = readAdded();
  if (added.length === 0) return;
  const list = readAllowList();
  if (list === null) {
    logger.warn("~/.claude/settings.json isn't valid JSON, so its bridge tools stay");
    return;
  }
  const kept = list.allow.filter((entry) => !added.includes(String(entry)));
  if (kept.length < list.allow.length && !writeAllowList(list, kept)) {
    logger.warn("~/.claude/settings.json could not be written, so its bridge tools stay");
    return;
  }
  rmSync(ADDED_TOOLS_PATH, { force: true });
  logger.info(`took ${list.allow.length - kept.length} bridge tool(s) out of ~/.claude/settings.json`);
}

interface AllowList {
  settings: JsonObject;
  permissions: JsonObject;
  allow: unknown[];
}

/** The list in Claude's settings, empty when there's none yet. Null for a file that isn't ours to repair. */
function readAllowList(): AllowList | null {
  const settings = existsSync(CLAUDE_SETTINGS_PATH) ? readJsonObject(CLAUDE_SETTINGS_PATH) : {};
  const permissions = settings?.permissions ?? {};
  if (settings === null || !isJsonObject(permissions)) return null;
  const allow = permissions.allow ?? [];
  return Array.isArray(allow) ? { settings, permissions, allow } : null;
}

function writeAllowList({ settings, permissions }: AllowList, allow: unknown[]): boolean {
  try {
    mkdirSync(dirname(CLAUDE_SETTINGS_PATH), { recursive: true });
  } catch {
    return false;
  }
  const changed = { ...settings, permissions: { ...permissions, allow } };
  return writeFileAtomic(CLAUDE_SETTINGS_PATH, `${JSON.stringify(changed, null, 2)}\n`);
}

function readAdded(): string[] {
  const tools = readJsonObject(ADDED_TOOLS_PATH)?.tools;
  return Array.isArray(tools) ? tools.map(String) : [];
}

function recordAdded(tools: string[]): void {
  try {
    mkdirSync(dirname(ADDED_TOOLS_PATH), { recursive: true });
  } catch {
    return;
  }
  writeFileAtomic(ADDED_TOOLS_PATH, `${JSON.stringify({ tools: [...new Set(tools)] })}\n`);
}
