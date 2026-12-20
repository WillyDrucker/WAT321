import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, normalize } from "node:path";
import { writeFileAtomic } from "../engine/fs/atomicWrite";
import { resolveClaudeCli } from "../shared/providers/claude/cliResolver";
import { spawnCli } from "../shared/providers/cliProcess";
import { BRIDGE_BIN_DIR, UNIFIED_MCP_NAME } from "./installerScripts";

/**
 * The Claude CLI side of the bridge installer: the `claude mcp ...`
 * subprocess wrapper, the removal of the bridge's entries, and the
 * sweep of entries an earlier registration mechanism left in
 * `~/.claude.json`. Nothing here throws. A failed step logs and
 * returns, so an install or uninstall keeps going.
 */

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface UnifiedLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

/** Default for callers without an output channel. */
export const silentLogger: UnifiedLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** Run the Claude CLI with `args`. A project-scope operation passes
 * `cwd`, which is how the CLI knows whose project it is changing. */
export async function runClaudeCli(
  args: string[],
  cwd?: string
): Promise<CliResult> {
  const resolved = await resolveClaudeCli();
  if (resolved === null) {
    return {
      code: -1,
      stdout: "",
      stderr:
        "claude CLI not found on PATH or in the Claude Code VS Code extension",
    };
  }
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawnCli(resolved, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, cwd });
    } catch (err) {
      // An argument the Windows shell would rewrite, such as a path
      // holding a percent sign. Refused, never passed on altered.
      resolve({ code: -1, stdout: "", stderr: err instanceof Error ? err.message : String(err) });
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (c: string) => {
      stdout += c;
    });
    child.stderr?.on("data", (c: string) => {
      stderr += c;
    });
    child.on("error", (err) => {
      resolve({ code: -1, stdout, stderr: err.message });
    });
    // `close`, not `exit`: the last of the output can arrive after the exit.
    child.on("close", (code) => {
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

/** Strip the dormant `wat321` entries an earlier registration mechanism
 * left under `projects.<path>.mcpServers` in `~/.claude.json`, where
 * they point at a script path that no longer exists. Claude reads
 * project-scope servers from each workspace's `.mcp.json`, so these are
 * inert, and an entry that names the current script is left alone. */
export function sweepStaleClaudeJsonEntries(logger: UnifiedLogger): void {
  const claudeJsonPath = join(homedir(), ".claude.json");
  if (!existsSync(claudeJsonPath)) return;
  let raw: string;
  try {
    raw = readFileSync(claudeJsonPath, "utf8");
  } catch {
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null) return;
  const expected = normalize(join(BRIDGE_BIN_DIR, "channel.mjs")).toLowerCase();

  const root = parsed as { projects?: Record<string, unknown> };
  const projects = root.projects;
  if (typeof projects !== "object" || projects === null) return;

  let stripped = 0;
  for (const projectKey of Object.keys(projects)) {
    const project = projects[projectKey];
    if (typeof project !== "object" || project === null) continue;
    const servers = (project as { mcpServers?: Record<string, unknown> })
      .mcpServers;
    if (typeof servers !== "object" || servers === null) continue;
    const entry = servers[UNIFIED_MCP_NAME];
    if (typeof entry !== "object" || entry === null) continue;
    const args = (entry as { args?: unknown }).args;
    if (!Array.isArray(args) || args.length === 0) continue;
    const arg0 = typeof args[0] === "string" ? args[0] : "";
    if (normalize(arg0).toLowerCase() === expected) continue;
    delete servers[UNIFIED_MCP_NAME];
    stripped++;
  }

  if (stripped === 0) return;
  try {
    writeFileAtomic(claudeJsonPath, `${JSON.stringify(parsed, null, 2)}\n`);
    logger.info(
      `swept ${stripped} stale wat321 entry/entries from ~/.claude.json projects tree`
    );
  } catch {
    // dormant entries are inert - next install retries
  }
}

/** Remove the bridge's entry at user scope, and at project scope when a
 * workspace is given. A non-zero exit is normal: the entry was simply
 * not registered there. */
export async function removeMcpEntries(
  logger: UnifiedLogger,
  workspaceCwd?: string
): Promise<void> {
  const user = await runClaudeCli(["mcp", "remove", "-s", "user", UNIFIED_MCP_NAME]);
  if (user.code === 0) {
    logger.info(`removed user-scope MCP entry '${UNIFIED_MCP_NAME}'`);
  }
  if (workspaceCwd) {
    const project = await runClaudeCli(
      ["mcp", "remove", "-s", "project", UNIFIED_MCP_NAME],
      workspaceCwd
    );
    if (project.code === 0) {
      logger.info(`removed project-scope MCP entry '${UNIFIED_MCP_NAME}'`);
    }
  }
}
