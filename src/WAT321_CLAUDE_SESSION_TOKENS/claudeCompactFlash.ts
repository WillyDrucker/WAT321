import {
  CompactFlashMachine,
  type CompactFlashSnapshot,
} from "../shared/polling/compactFlashMachine";
import {
  jsonlEntriesNewestFirst,
  objectField,
} from "../shared/sessionTokens/jsonlEntries";

/**
 * Claude's side of the shared compact flash. Constraint: Claude Code
 * writes nothing while a compact runs. The `/compact` command entry is
 * held back until the compact ends, and an automatic one writes no
 * entry before it, so the one signal is the `compact_boundary` system
 * entry at the end and the display is a flash on a new boundary.
 */

/** Recent compacts averaged for the health command's estimate. */
const HISTORICAL_WINDOW = 3;
/** Flash hold after an automatic compact, which lands unannounced. */
const AUTO_COMPACT_FLASH_MS = 1_500;
/** Flash hold after `/compact`, longer because the user is watching. */
const MANUAL_COMPACT_FLASH_MS = 2_500;

/** A `{ type: "system", subtype: "compact_boundary" }` entry, which
 * carries a `timestamp` and `compactMetadata: { trigger, durationMs }`. */
interface CompactBoundary {
  /** The entry's `timestamp`, in epoch ms. */
  at: number;
  /** `manual` or `auto`. */
  trigger: string;
  durationMs: number;
}

/** The newest `limit` compact boundaries of a tail, oldest first. */
function parseRecentCompactBoundaries(tail: string, limit: number): CompactBoundary[] {
  const out: CompactBoundary[] = [];
  for (const entry of jsonlEntriesNewestFirst(tail)) {
    if (out.length >= limit) break;
    if (entry.type !== "system" || entry.subtype !== "compact_boundary") continue;
    const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
    const meta = objectField(entry, "compactMetadata");
    if (Number.isNaN(at) || !meta) continue;
    const durationMs = typeof meta.durationMs === "number" ? meta.durationMs : 0;
    if (durationMs <= 0) continue;
    out.unshift({
      at,
      trigger: typeof meta.trigger === "string" ? meta.trigger : "auto",
      durationMs,
    });
  }
  return out;
}

export class ClaudeCompactFlash {
  private readonly core = new CompactFlashMachine();

  /** Reads the tail's compact boundaries and folds them into the
   * shared machine. */
  sync(args: { tail: string; sessionId: string; now: number }): CompactFlashSnapshot {
    const { tail, sessionId, now } = args;
    const recent = parseRecentCompactBoundaries(tail, HISTORICAL_WINDOW);
    const newest = recent.length > 0 ? recent[recent.length - 1] : null;
    return this.core.sync({
      sessionId,
      now,
      observation: {
        newestBoundaryAt: newest ? newest.at : null,
        flashDurationMs:
          newest && newest.trigger === "manual"
            ? MANUAL_COMPACT_FLASH_MS
            : AUTO_COMPACT_FLASH_MS,
        recentDurationsMs: recent.map((b) => b.durationMs),
      },
    });
  }

  reset(): void {
    this.core.reset();
  }

  getDiagnostics(): ReturnType<CompactFlashMachine["getDiagnostics"]> {
    return this.core.getDiagnostics();
  }
}
