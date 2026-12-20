import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { basename } from "node:path";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { CODEX_SESSION_INDEX_PATH } from "../../shared/providers/codex/codexHome";
import { rolloutPathFinder, walkRolloutFiles } from "../codexThread/rolloutFiles";
import { nextCollisionFreeCounter } from "../codexThread/threadNaming";
import {
  loadBridgeThreadRecordIfExists,
  saveBridgeThreadRecord,
  type BridgeThreadRecord,
} from "../codexThread/threadRecord";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * The three steps both deletes share: remove the rollout files, strip
 * the index entries, clear the bridge record. Each step catches its own
 * failure and warns through the logger. A session whose rollout would
 * not go keeps its index entry and its record, so it stays recoverable.
 */

interface RolloutDeleteResult {
  removed: number;
  /** Thread ids whose rollout is still on disk because the unlink was
   * refused, as it is for a read-only file. */
  kept: Set<string>;
}

/** Unlink every rollout whose file name carries one of the thread ids. */
export function deleteRolloutFilesByThreadId(
  threadIds: Set<string>,
  logger: EpicHandshakeLogger,
  warnLabel: string
): RolloutDeleteResult {
  const result: RolloutDeleteResult = { removed: 0, kept: new Set() };
  try {
    for (const file of walkRolloutFiles()) {
      const name = basename(file);
      for (const tid of threadIds) {
        if (!name.includes(tid)) continue;
        try {
          unlinkSync(file);
          result.removed++;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logger.warn(`${warnLabel}: ${name} not removed: ${msg}`);
          result.kept.add(tid);
        }
        break;
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn(`${warnLabel}: ${msg}`);
  }
  return result;
}

/** Strip the index entries for `threadIds`, and return how many lines
 * went, 0 when the index could not be written. With
 * `orphanSweepPattern`, entries whose name matches and whose rollout is
 * gone are stripped too: Codex never cleans its index when a rollout is
 * removed behind its back, and a leftover entry would keep its session
 * number taken. */
export function stripSessionIndexEntries(
  threadIds: Set<string>,
  orphanSweepPattern: RegExp | null,
  logger: EpicHandshakeLogger,
  warnLabel: string
): number {
  if (!existsSync(CODEX_SESSION_INDEX_PATH)) return 0;
  try {
    const raw = readFileSync(CODEX_SESSION_INDEX_PATH, "utf8");
    const lines = raw.split("\n");
    // One walk of the sessions folder serves the whole sweep, taken
    // after the rollout delete so it sees what is left.
    let findRollout: ((threadId: string) => string | null) | null = null;
    const kept = lines.filter((line) => {
      if (!line.trim()) return false;
      try {
        const obj = JSON.parse(line) as { id?: string; thread_name?: string };
        if (obj.id !== undefined && threadIds.has(obj.id)) return false;
        if (orphanSweepPattern !== null && obj.id !== undefined) {
          if (orphanSweepPattern.test(obj.thread_name ?? "")) {
            findRollout ??= rolloutPathFinder();
            if (findRollout(obj.id) === null) return false;
          }
        }
        return true;
      } catch {
        return true;
      }
    });
    const stripped = lines.filter((l) => l.trim()).length - kept.length;
    if (stripped === 0) return 0;
    if (!writeFileAtomic(CODEX_SESSION_INDEX_PATH, `${kept.join("\n")}\n`)) {
      logger.warn(`${warnLabel}: atomic write rejected`);
      return 0;
    }
    return stripped;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn(`${warnLabel}: ${msg}`);
    return 0;
  }
}

/** Clear the workspace's bridge record: no thread, the next free
 * session number, no failure state, and no pinned model, effort, or
 * speed. Returns that number, or null when there is no record or the
 * write fails. Clearing the pin is what makes a delete the way back to
 * Codex's own recommendation, as `resetBridgeThread` does for Reset. */
export function clearBridgeThreadRecord(
  workspacePath: string,
  knownRecord: BridgeThreadRecord | null,
  logger: EpicHandshakeLogger,
  warnLabel: string
): number | null {
  const record = knownRecord ?? loadBridgeThreadRecordIfExists(workspacePath);
  if (record === null) return null;
  const projectedNext = nextCollisionFreeCounter(workspacePath);
  const next: BridgeThreadRecord = {
    ...record,
    threadId: null,
    sessionCounter: projectedNext,
    lastResetAt: new Date().toISOString(),
    consecutiveFailures: 0,
    lastError: null,
    lastSuccessAt: null,
    model: null,
    effort: null,
    serviceTier: null,
    pinResolved: true,
  };
  if (!saveBridgeThreadRecord(next)) {
    logger.warn(`${warnLabel}: atomic write rejected`);
    return null;
  }
  return projectedNext;
}
