import { basename } from "node:path";
import { listIndexedSessions } from "../../shared/codexSessions/sessionIndex";

/**
 * The names of the bridge's sessions, which show in Codex's own list too. A name has the project's folder
 * in it but not where that is, so two projects can have the same ones. Whoever deletes checks the session's
 * file as well.
 */

const INFIX = "Epic Handshake Claude-to-Codex S";

export function projectLabel(workspacePath: string): string {
  return basename(workspacePath) || "Workspace";
}

export function bridgeThreadDisplayName(workspacePath: string, sessionCounter: number): string {
  return `${projectLabel(workspacePath)} ${INFIX}${sessionCounter}`;
}

/** The name of a bridge session of any project. The number is its first group, here and below. */
export const ANY_WORKSPACE_THREAD_NAME = new RegExp(`${INFIX}(\\d+)$`);

export function bridgeThreadNamePattern(workspacePath: string): RegExp {
  const escaped = projectLabel(workspacePath).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped} ${INFIX}(\\d+)$`);
}

/** The lowest number no session of this project has. So a deleted S1 is used again and the numbers stay low. */
export function nextCollisionFreeCounter(workspacePath: string): number {
  const pattern = bridgeThreadNamePattern(workspacePath);
  const taken = new Set(listIndexedSessions().map(({ name }) => Number(pattern.exec(name)?.[1])));
  let free = 1;
  while (taken.has(free)) free++;
  return free;
}
