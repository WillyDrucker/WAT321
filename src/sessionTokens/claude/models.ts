/** What the id of a Claude model says: its name, and how much context Claude Code gives it. A session's file
 * names the model and never its window, and a wrong one is off by five times. */

export const CLAUDE_STANDARD_CONTEXT = 200_000;
export const CLAUDE_MILLION_CONTEXT = 1_000_000;

/** `claude-sonnet-4-5-20250929[1m]` is Sonnet 4.5: the date and the mark at the end don't count. Null for an
 * id that doesn't begin with a name, as the old `claude-3-*` ones. */
function partsOf(id: string): { family: string; version: number[] } | null {
  const match = /^claude-([a-z]+)((?:-\d+)+)/.exec(id);
  if (match === null) return null;
  const version = match[2].slice(1).split("-").map(Number).filter((number) => number < 1000);
  return { family: match[1], version };
}

/** "Opus 4.7" for `claude-opus-4-7`, or else the id as it is. */
export function claudeModelDisplayName(modelId: string): string {
  const parts = partsOf(modelId);
  if (parts === null || parts.version.length === 0) return modelId;
  return `${parts.family[0].toUpperCase()}${parts.family.slice(1)} ${parts.version.join(".")}`;
}

/** The first version of each family that has 1M with no variant to pick. */
const MILLION_SINCE: Record<string, [major: number, minor: number]> = {
  fable: [0, 0],
  mythos: [0, 0],
  opus: [4, 7],
  sonnet: [5, 0],
  haiku: [5, 5],
};

/** True for a model that Claude Code runs at 1M. All others run at 200K. */
export function claudeRunsAtMillion(modelId: string): boolean {
  if (modelId.toLowerCase().endsWith("[1m]")) return true;
  const parts = partsOf(modelId);
  const since = parts === null ? undefined : MILLION_SINCE[parts.family];
  if (parts === null || since === undefined) return false;
  const [major = 0, minor = 0] = parts.version;
  return major > since[0] || (major === since[0] && minor >= since[1]);
}

/** True for Opus 4.6 and Sonnet 4.6, which have 1M only as a variant. A session's file names both the same,
 * so something else has to tell. */
export function claudeReachesMillionOnVariant(modelId: string): boolean {
  const { family = "", version = [] } = partsOf(modelId) ?? {};
  return (family === "opus" || family === "sonnet") && version[0] === 4 && version[1] === 6;
}
