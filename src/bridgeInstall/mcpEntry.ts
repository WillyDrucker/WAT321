import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, normalize } from "node:path";
import { writeFileAtomic } from "../engine/fs/atomicWrite";
import { isJsonObject, objectIn, readJsonObject } from "../engine/json";
import type { OutputChannelLogger } from "../engine/outputChannelLogger";
import { SERVER_PATH } from "./serverFiles";

/**
 * The server's entry in Claude's config, in the shape `claude mcp add` writes. A project's goes into its
 * `.mcp.json` in one rename. The CLI would take the old one out first, and a Claude session that starts in
 * between never gets the bridge.
 */

export const SERVER_NAME = "wat321";

export interface McpEntry {
  type: "stdio";
  command: string;
  args: string[];
  env: Record<string, string>;
}

const CLAUDE_CONFIG_PATH = join(homedir(), ".claude.json");
const WRITE_ATTEMPTS = 5;
const RETRY_MS = 50;

export function serverEntry(workspaceId: string, workspacePath: string | null): McpEntry {
  const env: Record<string, string> = { WAT321_WORKSPACE_ID: workspaceId };
  if (workspacePath !== null) env.WAT321_WORKSPACE_PATH = workspacePath;
  return { type: "stdio", command: "node", args: [SERVER_PATH], env };
}

/** Writes the entry beside the project's other servers. Failed means a `.mcp.json` that's no JSON object,
 * or one that can't be replaced. */
export async function writeProjectEntry(workspacePath: string, entry: McpEntry): Promise<"current" | "written" | "failed"> {
  const path = join(workspacePath, ".mcp.json");
  // Windows refuses to replace a file that's being read, as Claude does at its start. It's read again for
  // each attempt, since whoever held it may have saved a server of their own.
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    if (attempt > 0) await new Promise((done) => setTimeout(done, RETRY_MS));
    const config = existsSync(path) ? readJsonObject(path) : {};
    const servers = config?.mcpServers ?? {};
    if (config === null || !isJsonObject(servers)) return "failed";
    if (isSame(servers[SERVER_NAME], entry)) return "current";
    config.mcpServers = { ...servers, [SERVER_NAME]: entry };
    if (writeFileAtomic(path, JSON.stringify(config, null, 2))) return "written";
  }
  return "failed";
}

/** The entry for every project, which a window without a folder gets. */
function userEntry(): unknown {
  return objectIn(readJsonObject(CLAUDE_CONFIG_PATH), "mcpServers")?.[SERVER_NAME];
}

export function hasUserEntry(): boolean {
  return userEntry() !== undefined;
}

export function isUserEntryCurrent(entry: McpEntry): boolean {
  return isSame(userEntry(), entry);
}

/**
 * Takes out entries for a single project that name another script than ours. An early version kept them in
 * `~/.claude.json`, where they go before the project's own, and what they start is gone.
 */
export function removeDeadEntries(logger: OutputChannelLogger): void {
  const config = readJsonObject(CLAUDE_CONFIG_PATH);
  let removed = 0;
  for (const project of Object.values(objectIn(config, "projects") ?? {})) {
    const servers = isJsonObject(project) ? objectIn(project, "mcpServers") : null;
    const args = objectIn(servers, SERVER_NAME)?.args;
    if (servers === null || !Array.isArray(args) || args.length === 0 || startsServer(args[0])) continue;
    delete servers[SERVER_NAME];
    removed++;
  }
  if (removed > 0 && writeFileAtomic(CLAUDE_CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`)) {
    logger.info(`took ${removed} dead ${SERVER_NAME} entries out of ~/.claude.json`);
  }
}

function startsServer(script: unknown): boolean {
  return typeof script === "string" && normalize(script).toLowerCase() === SERVER_PATH.toLowerCase();
}

/** The order of the keys is the CLI's, so an entry it wrote counts as the same. */
function isSame(existing: unknown, entry: McpEntry): boolean {
  return JSON.stringify(existing) === JSON.stringify(entry);
}
