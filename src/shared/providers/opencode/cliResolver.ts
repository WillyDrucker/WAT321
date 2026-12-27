import { createCliResolver } from "../cliResolver";

/** The OpenCode on the PATH. Its extension for VS Code only opens a terminal and brings none along. */

/** Older ones have another API. */
export const MIN_OPENCODE_MAJOR = 2;

const resolver = createCliResolver({
  pathCommand: "opencode",
  extensionId: null,
  bundledRelPath: () => null,
});

/** One that doesn't say its version passes, and its server tells later. */
export function isSupportedOpenCodeVersion(versionLine: string): boolean {
  const match = /(\d+)\.\d+\.\d+/.exec(versionLine);
  return match === null || Number(match[1]) >= MIN_OPENCODE_MAJOR;
}

export const resolveOpenCodeCli = resolver.resolve;

/** Null when there's none, and undefined while nobody has looked. */
export const peekResolvedOpenCodeCli = resolver.peek;

/** For another try, since it may have been installed or updated meanwhile. */
export const forgetResolvedOpenCodeCli = resolver.forget;
