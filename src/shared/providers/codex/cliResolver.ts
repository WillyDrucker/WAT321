import { join } from "node:path";
import { createCliResolver, type ResolvedCli } from "../cliResolver";

/**
 * The Codex CLI: the binary the `openai.chatgpt` VS Code extension
 * bundles under `bin/<arch>/`, or `codex` on PATH, whichever is newer.
 * Constraint: which Codex runs decides which models exist. An older
 * binary lists fewer models and rejects the newer ones, and a ChatGPT
 * extension left from an earlier install can bundle one well behind
 * the user's own CLI.
 */

interface CodexVersion {
  major: number;
  minor: number;
  patch: number;
  /** Dot-separated prerelease identifiers, such as `alpha.4`. Null on a
   * release build, which sorts above any prerelease. */
  prerelease: string[] | null;
}

/** `0.144.0-alpha.4` out of `codex-cli 0.144.0-alpha.4`. Null when the
 * line carries no version, which sorts below any that does. */
function parseCodexVersion(raw: string): CodexVersion | null {
  const m = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(raw);
  if (m === null) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] === undefined ? null : m[4].split("."),
  };
}

/** Positive when `a` is newer, in semver's order as far as Codex's
 * numbering needs it. A release outranks any prerelease of its
 * version, and numeric prerelease identifiers compare as numbers, so
 * `alpha.10` outranks `alpha.2`. */
function compareCodexVersions(a: string, b: string): number {
  const va = parseCodexVersion(a);
  const vb = parseCodexVersion(b);
  if (va === null && vb === null) return 0;
  if (va === null) return -1;
  if (vb === null) return 1;

  if (va.major !== vb.major) return va.major - vb.major;
  if (va.minor !== vb.minor) return va.minor - vb.minor;
  if (va.patch !== vb.patch) return va.patch - vb.patch;

  if (va.prerelease === null && vb.prerelease === null) return 0;
  if (va.prerelease === null) return 1;
  if (vb.prerelease === null) return -1;

  const len = Math.max(va.prerelease.length, vb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const pa = va.prerelease[i];
    const pb = vb.prerelease[i];
    // A shorter identifier list sorts lower, per semver.
    if (pa === undefined) return -1;
    if (pb === undefined) return 1;
    const na = Number(pa);
    const nb = Number(pb);
    const bothNumeric = !Number.isNaN(na) && !Number.isNaN(nb);
    if (bothNumeric) {
      if (na !== nb) return na - nb;
    } else if (pa !== pb) {
      return pa < pb ? -1 : 1;
    }
  }
  return 0;
}

const resolver = createCliResolver({
  pathCommand: "codex",
  extensionId: "openai.chatgpt",
  compareVersions: compareCodexVersions,
  bundledRelPath: (platform) => {
    if (platform === "win32") return join("bin", "windows-x86_64", "codex.exe");
    if (platform === "linux") return join("bin", "linux-x86_64", "codex");
    if (platform === "darwin") {
      // An extension that ships one architecture only simply has no
      // folder for the other, which reads as no bundled binary.
      const arch = process.arch === "arm64" ? "darwin-arm64" : "darwin-x86_64";
      return join("bin", arch, "codex");
    }
    return null;
  },
});

/** The Codex CLI, or null when neither source has one that runs. */
export const resolveCodexCli = resolver.resolve;

/** The kept answer: null for a failed probe, undefined before any. */
export const peekResolvedCodexCli = resolver.peek;

/** Drops the kept answer, so the next resolve probes both sources
 * again. A Codex upgraded while VS Code stays open is when the answer
 * changes, and the newer binary is the one that lists the newer
 * models. Called where the user asks about Codex itself, never on a
 * hot path. */
export const forgetResolvedCodexCli = resolver.forget;

/** Which binary at which version. Two resolutions with one identity
 * spawn the same program. */
export function codexCliIdentity(resolved: ResolvedCli): string {
  return `${resolved.command}@${resolved.version}`;
}
