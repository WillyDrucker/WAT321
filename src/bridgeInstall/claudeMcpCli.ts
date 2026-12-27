import type { ChildProcess } from "node:child_process";
import { errorText } from "../engine/errorText";
import type { OutputChannelLogger } from "../engine/outputChannelLogger";
import { resolveClaudeCli } from "../shared/providers/claude/cliResolver";
import { spawnCli } from "../shared/providers/cliProcess";
import { SERVER_NAME, type McpEntry } from "./mcpEntry";

/** `claude mcp`, for the entries WAT321 can't write itself. */

/** Adds the server for one project, or for every project when there's none. Throws with what the CLI said. */
export async function addServer(entry: McpEntry, workspacePath: string | null): Promise<void> {
  const scope = workspacePath === null ? "user" : "project";
  const env = Object.entries(entry.env).flatMap(([key, value]) => ["--env", `${key}=${value}`]);
  const result = await runClaude(["mcp", "add", "-s", scope, SERVER_NAME, ...env, "--", entry.command, ...entry.args], workspacePath);
  if (result.code !== 0) throw new Error(`claude mcp add failed (exit ${result.code}): ${result.output.trim()}`);
}

/** Removes the server for every project, and for one when it's given. An entry that isn't there is fine. */
export async function removeServer(logger: OutputChannelLogger, workspacePath: string | null = null): Promise<void> {
  for (const scope of workspacePath === null ? ["user"] : ["user", "project"]) {
    const { code } = await runClaude(["mcp", "remove", "-s", scope, SERVER_NAME], scope === "project" ? workspacePath : null);
    if (code === 0) logger.info(`removed the ${scope}'s ${SERVER_NAME} entry`);
  }
}

/** Runs the CLI in a project's folder, which is how it knows whose entries it changes. One that can't be
 * started counts as failed. */
async function runClaude(args: string[], cwd: string | null): Promise<{ code: number; output: string }> {
  const cli = await resolveClaudeCli();
  if (cli === null) {
    return { code: -1, output: "claude CLI not found on PATH or in the Claude Code VS Code extension" };
  }
  return new Promise((done) => {
    let child: ChildProcess;
    try {
      child = spawnCli(cli, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, cwd: cwd ?? undefined });
    } catch (err) {
      // The Windows shell would rewrite an argument, such as a path with a percent sign in it.
      done({ code: -1, output: errorText(err) });
      return;
    }
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding("utf8").on("data", (text: string) => (output += text));
    }
    child.on("error", (err) => done({ code: -1, output: err.message }));
    // `exit` can come before the last of the output.
    child.on("close", (code) => done({ code: code ?? -1, output }));
  });
}
