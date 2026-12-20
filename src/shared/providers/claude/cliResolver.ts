import { join } from "node:path";
import { createCliResolver } from "../cliResolver";

/**
 * The Claude Code CLI: the binary the `anthropic.claude-code` VS Code
 * extension bundles under `resources/native-binary/`, else `claude` on
 * PATH.
 */

const resolver = createCliResolver({
  pathCommand: "claude",
  extensionId: "anthropic.claude-code",
  bundledRelPath: (platform) =>
    join("resources", "native-binary", platform === "win32" ? "claude.exe" : "claude"),
});

/** The Claude Code CLI, or null when neither source has one that runs. */
export const resolveClaudeCli = resolver.resolve;

/** The kept answer: null for a failed probe, undefined before any. */
export const peekResolvedClaudeCli = resolver.peek;
