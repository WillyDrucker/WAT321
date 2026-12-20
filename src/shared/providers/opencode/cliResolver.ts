import { createCliResolver } from "../cliResolver";

/**
 * The OpenCode CLI, `opencode` on PATH, and the oldest one WAT321 can
 * use. The OpenCode VS Code extension is a terminal shortcut that
 * bundles no CLI, so PATH is the only source.
 */

/** The `opencode serve` API WAT321 speaks arrived with this major. */
export const MIN_OPENCODE_MAJOR = 2;

const resolver = createCliResolver({
  pathCommand: "opencode",
  extensionId: null,
  bundledRelPath: () => null,
});

/** False only for a `--version` line naming a major below the floor. A
 * line naming none passes, and the server's own answer decides later. */
export function isSupportedOpenCodeVersion(versionLine: string): boolean {
  const match = /(\d+)\.\d+\.\d+/.exec(versionLine);
  return match === null || Number(match[1]) >= MIN_OPENCODE_MAJOR;
}

/** The OpenCode CLI, or null when PATH has none that runs. */
export const resolveOpenCodeCli = resolver.resolve;

/** The kept answer: null for a failed probe, undefined before any. */
export const peekResolvedOpenCodeCli = resolver.peek;

/** Drops the kept answer, so the next resolve probes again. A retry of
 * a failed launch asks first, since the answer may predate an install
 * or an update. */
export const forgetResolvedOpenCodeCli = resolver.forget;
