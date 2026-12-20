import { resolveClaudeCli } from "../shared/providers/claude/cliResolver";
import { resolveCodexCli } from "../shared/providers/codex/cliResolver";
import {
  isSupportedOpenCodeVersion,
  resolveOpenCodeCli,
} from "../shared/providers/opencode/cliResolver";

/**
 * Whether each CLI the Epic Handshake enable gate needs is installed
 * and usable, through the shared resolvers (PATH, then a bundled copy
 * where the provider's extension ships one). OpenCode counts only at a
 * version whose server API WAT321 speaks.
 */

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
