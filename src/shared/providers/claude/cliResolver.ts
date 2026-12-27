import { join } from "node:path";
import { createCliResolver } from "../cliResolver";

/** The Claude Code that runs: the one its extension for VS Code brings along, or else the one on the PATH. */

const resolver = createCliResolver({
  pathCommand: "claude",
  extensionId: "anthropic.claude-code",
  bundledRelPath: (platform) =>
    join("resources", "native-binary", platform === "win32" ? "claude.exe" : "claude"),
});

export const resolveClaudeCli = resolver.resolve;

/** Null when there's none, and undefined while nobody has looked. */
export const peekResolvedClaudeCli = resolver.peek;
