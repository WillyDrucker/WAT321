import { join } from "node:path";
import { createCliResolver, type ResolvedCli } from "../cliResolver";

/**
 * The Codex that runs: the one the ChatGPT extension brings along or the one on the PATH, whichever is
 * newer. FRICTION: an older one lists fewer models and refuses the new ones, and an extension that isn't
 * updated can bring a much older one than the user has.
 */
const resolver = createCliResolver({
  pathCommand: "codex",
  extensionId: "openai.chatgpt",
  compareVersions: compareCodexVersions,
  bundledRelPath: (platform) => {
    const mac = process.arch === "arm64" ? "darwin-arm64" : "darwin-x86_64";
    const folder = { win32: "windows-x86_64", linux: "linux-x86_64", darwin: mac }[platform as string];
    return folder === undefined ? null : join("bin", folder, platform === "win32" ? "codex.exe" : "codex");
  },
});

/** Positive when `a` is newer. A release is newer than its own test versions, and `alpha.10` than `alpha.2`.
 * One that names no version is older than any. */
function compareCodexVersions(a: string, b: string): number {
  const [[, numberA = "", testA = ""], [, numberB = "", testB = ""]] = [a, b].map(
    (line) => /(\d+\.\d+\.\d+)(?:-([0-9A-Za-z.-]+))?/.exec(line) ?? []
  );
  const byNumber = numberA.localeCompare(numberB, "en", { numeric: true });
  if (byNumber !== 0 || testA === testB) return byNumber;
  if (testA === "" || testB === "") return testA === "" ? 1 : -1;
  return testA.localeCompare(testB, "en", { numeric: true });
}

export const resolveCodexCli = resolver.resolve;

/** Null when there's none, and undefined while nobody has looked. */
export const peekResolvedCodexCli = resolver.peek;

/** For a Codex that was updated while VS Code is open. Asked where the user looks at Codex itself. */
export const forgetResolvedCodexCli = resolver.forget;

/** Two that are the same start the same program. */
export function codexCliIdentity(resolved: ResolvedCli): string {
  return `${resolved.command}@${resolved.version}`;
}
