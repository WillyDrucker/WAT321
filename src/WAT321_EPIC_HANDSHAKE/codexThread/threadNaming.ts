import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { CODEX_SESSION_INDEX_PATH } from "../../shared/providers/codex/codexHome";

/**
 * How bridge threads are named and numbered. The name is what Codex
 * shows in its own session picker, and the pattern that finds a
 * workspace's bridge sessions in Codex's session index. It carries only
 * the folder's base name, so two workspaces can share a pattern. A
 * caller that must not touch a sibling's sessions confirms each one
 * through `readRolloutCwd` in `rolloutFiles.ts`.
 */

const THREAD_NAME_INFIX = "Epic Handshake Claude-to-Codex S";

function projectLabel(workspacePath: string): string {
  return basename(workspacePath) || "Workspace";
}

/** The thread's display name: the project, the bridge label, S<N>. */
export function bridgeThreadDisplayName(
  workspacePath: string,
  sessionCounter: number
): string {
  return `${projectLabel(workspacePath)} ${THREAD_NAME_INFIX}${sessionCounter}`;
}

/** Matches a bridge thread name from ANY workspace. Capture group 1 is
 * the session counter. For diagnostics that explain why a sibling
 * workspace's sessions were left alone. */
export const ANY_WORKSPACE_THREAD_NAME = new RegExp(`${THREAD_NAME_INFIX}(\\d+)$`);

/** Regex matching every bridge thread name for this workspace.
 * Capture group 1 is the session counter as a decimal string. */
export function bridgeThreadNamePattern(workspacePath: string): RegExp {
  const escaped = projectLabel(workspacePath).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped} ${THREAD_NAME_INFIX}(\\d+)$`);
}

/** The session numbers this workspace's bridge threads hold in Codex's
 * session index. Empty when the index is missing or unreadable, so
 * numbering starts at 1. Read-only. */
function collectExistingSessionCounters(
  workspacePath: string
): Set<number> {
  const pattern = bridgeThreadNamePattern(workspacePath);
  const taken = new Set<number>();
  try {
    const raw = readFileSync(CODEX_SESSION_INDEX_PATH, "utf8");
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as { thread_name?: string };
        const m = pattern.exec(entry.thread_name ?? "");
        if (m !== null) {
          const n = parseInt(m[1], 10);
          if (Number.isFinite(n) && n > 0) taken.add(n);
        }
      } catch {
        // skip malformed line
      }
    }
  } catch {
    // best-effort
  }
  return taken;
}

/** The lowest session number no existing bridge thread of this
 * workspace holds. Filling gaps means a deleted S1 is reused instead of
 * the numbers climbing for good, the same policy the OpenCode sessions
 * follow. Codex's index decides: the counter on the bridge record is
 * for display. */
export function nextCollisionFreeCounter(workspacePath: string): number {
  const taken = collectExistingSessionCounters(workspacePath);
  let n = 1;
  while (taken.has(n)) n++;
  return n;
}
