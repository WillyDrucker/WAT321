import { basename } from "node:path";
import type { ProviderKey } from "../../engine/contracts";

/** The session's id in the name of its file. Claude's is all of the name. Codex puts the time before it, which
 * has six parts: `rollout-2026-01-31T10-00-00-<id>.jsonl`. */
export function sessionIdFromPath(provider: ProviderKey, path: string): string {
  const name = basename(path, ".jsonl");
  if (provider === "claude") return name;
  const parts = name.split("-");
  return parts.length > 6 ? parts.slice(6).join("-") : name;
}
