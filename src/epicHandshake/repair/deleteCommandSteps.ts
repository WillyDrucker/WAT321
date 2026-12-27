import { unlinkSync } from "node:fs";
import { basename } from "node:path";
import { errorText } from "../../engine/errorText";
import { rolloutPathFinder, walkRolloutFiles } from "../codexThread/rolloutFiles";
import { removeFromIndex } from "../../shared/codexSessions/sessionIndex";
import { nextCollisionFreeCounter } from "../codexThread/threadNaming";
import { type BridgeThreadRecord, NO_PICKS, saveBridgeThreadRecord } from "../codexThread/threadRecord";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/** The steps of a delete, for one session and for all. What fails is logged, and the rest still runs. */

/** Deletes the files of these sessions. The ones in `kept` are still there, since another program has them
 * open or they're read-only. They keep their line and their record too, so the menu can go back to them. */
export function deleteRolloutFiles(threadIds: Set<string>, logger: EpicHandshakeLogger): { removed: number; kept: Set<string> } {
  const kept = new Set<string>();
  let removed = 0;
  for (const file of walkRolloutFiles()) {
    const name = basename(file);
    const id = [...threadIds].find((threadId) => name.includes(threadId));
    if (id === undefined) continue;
    try {
      unlinkSync(file);
      removed++;
    } catch (err) {
      logger.warn(`${name} can't be deleted: ${errorText(err)}`);
      kept.add(id);
    }
  }
  return { removed, kept };
}

/** Takes these sessions out of Codex's list, and with `leftovers` also those of that name whose file is gone.
 * Codex never does, and a line keeps its number taken. */
export function removeIndexEntries(threadIds: Set<string>, leftovers: RegExp | null, logger: EpicHandshakeLogger): number {
  // Walked once for all, and after the files are deleted.
  let findRollout: ReturnType<typeof rolloutPathFinder> | null = null;
  try {
    return removeFromIndex(({ id, name }) => {
      if (id === null) return false;
      if (threadIds.has(id)) return true;
      if (!leftovers?.test(name)) return false;
      findRollout ??= rolloutPathFinder();
      return findRollout(id) === null;
    });
  } catch (err) {
    logger.warn(`Codex's list of sessions stays as it is: ${errorText(err)}`);
    return 0;
  }
}

/** Forgets the session and what was picked for it, as a reset does. Returns the number the next one gets, or
 * null when the record couldn't be written. */
export function clearBridgeThreadRecord(record: BridgeThreadRecord, logger: EpicHandshakeLogger): number | null {
  const sessionCounter = nextCollisionFreeCounter(record.workspacePath);
  const isSaved = saveBridgeThreadRecord({
    ...record,
    ...NO_PICKS,
    threadId: null,
    sessionCounter,
    lastResetAt: new Date().toISOString(),
    consecutiveFailures: 0,
    lastError: null,
    lastSuccessAt: null,
  });
  if (!isSaved) logger.warn("the record of the bridge's session can't be written");
  return isSaved ? sessionCounter : null;
}
