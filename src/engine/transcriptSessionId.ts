import { basename } from "node:path";
import type { ProviderKey } from "./contracts";

/** The session UUID a transcript or rollout path carries. Every
 * consumer derives it here, so the notification log, the
 * response-complete detector, and the Codex widgets agree on one
 * spelling.
 *
 *  - Claude: `~/.claude/projects/<projectKey>/<UUID>.jsonl`, the file
 *    name without its extension.
 *  - Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<UUID>.jsonl`.
 *    `<ts>` is six dash-separated parts, so the UUID is everything
 *    after the sixth dash. A name with no timestamp is used whole. */
export function sessionIdFromPath(
  provider: ProviderKey,
  path: string
): string {
  const file = basename(path, ".jsonl");
  if (provider === "claude") return file;
  const parts = file.split("-");
  return parts.length > 6 ? parts.slice(6).join("-") : file;
}
