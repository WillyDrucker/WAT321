/**
 * What a Claude model id says about the model: the name to show and the
 * context window Claude Code runs it at. The transcript names the model
 * and never its window, so this is the first source for the window, and
 * a wrong answer misreports usage by five times.
 */

export const CLAUDE_STANDARD_CONTEXT = 200_000;
export const CLAUDE_MILLION_CONTEXT = 1_000_000;

/** Family and version digits of a Claude model id, ignoring a dated
 * snapshot suffix and the `[1m]` marker Claude Code appends:
 * `claude-fable-5-1` and `claude-sonnet-4-5-20250929[1m]` both parse.
 * Null for an id that does not lead with a family name, such as the
 * legacy `claude-3-*` ids. */
function claudeIdParts(
  id: string
): { family: string; version: number[] } | null {
  const m = /^claude-([a-z]+)((?:-\d+)+)/.exec(id);
  if (m === null) return null;
  const version = m[2]
    .split("-")
    .filter((p) => p.length > 0)
    .map(Number)
    .filter((n) => n < 1000);
  return { family: m[1], version };
}

/** "Opus 4.7" for `claude-opus-4-7`. An id that does not parse shows
 * raw. */
export function claudeModelDisplayName(modelId: string): string {
  const parts = claudeIdParts(modelId);
  if (parts === null || parts.version.length === 0) return modelId;
  const family = parts.family.charAt(0).toUpperCase() + parts.family.slice(1);
  return `${family} ${parts.version.join(".")}`;
}

/** True for a model Claude Code runs at 1M with no variant to pick:
 * every Fable and Mythos, Opus from 4.7, Sonnet from 5, Haiku from 5.5,
 * and any id carrying the `[1m]` marker. Everything else runs at 200K,
 * including Sonnet 4 and 4.5, whose 1M beta is retired. */
export function claudeRunsAtMillion(modelId: string): boolean {
  if (modelId.toLowerCase().endsWith("[1m]")) return true;
  const parts = claudeIdParts(modelId);
  if (parts === null) return false;
  if (parts.family === "fable" || parts.family === "mythos") return true;
  const [major = 0, minor = 0] = parts.version;
  if (parts.family === "opus") return major > 4 || (major === 4 && minor >= 7);
  if (parts.family === "sonnet") return major >= 5;
  if (parts.family === "haiku") return major > 5 || (major === 5 && minor >= 5);
  return false;
}

/** True for Opus 4.6 and Sonnet 4.6, which run at 200K by default and
 * at 1M only on their `[1m]` variant. The transcript names both the
 * same way, so the session token service settles which from signals
 * outside the id. */
export function claudeReachesMillionOnVariant(modelId: string): boolean {
  const parts = claudeIdParts(modelId);
  if (parts === null) return false;
  const [major, minor] = parts.version;
  return (parts.family === "opus" || parts.family === "sonnet") && major === 4 && minor === 6;
}
