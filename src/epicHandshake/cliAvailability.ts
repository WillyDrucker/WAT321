import { resolveClaudeCli } from "../shared/providers/claude/cliResolver";
import { resolveCodexCli } from "../shared/providers/codex/cliResolver";
import {
  isSupportedOpenCodeVersion,
  resolveOpenCodeCli,
} from "../shared/providers/opencode/cliResolver";

/** Whether each CLI is there and new enough for the bridge. */

export async function isClaudeAvailable(): Promise<boolean> {
  return (await resolveClaudeCli()) !== null;
}

export async function isCodexAvailable(): Promise<boolean> {
  return (await resolveCodexCli()) !== null;
}

export async function isOpenCodeAvailable(): Promise<boolean> {
  const resolved = await resolveOpenCodeCli();
  return resolved !== null && isSupportedOpenCodeVersion(resolved.version);
}
