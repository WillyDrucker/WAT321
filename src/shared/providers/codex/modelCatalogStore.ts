import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../../engine/fs/atomicWrite";
import { WAT321_ROOT } from "../../../engine/wat321Paths";
import type { CodexCatalogEntry, CodexModelUpgrade } from "./modelCatalog";

/**
 * The live Codex model catalog on disk, so a window that has not
 * dispatched yet lists the models its own Codex reports. Constraint:
 * the file is keyed by the binary's command and `--version` line and
 * is never read for another binary. That key is not freshness: OpenAI
 * can enable a model under an unchanged binary, so the time of the
 * answer is stored and the picker asks again once it is old.
 */

/** The file's name. Reset WAT321 removes root files by name. */
export const CODEX_MODEL_CATALOG_FILENAME = "codex-model-catalog.json";

const CATALOG_PATH = join(WAT321_ROOT, CODEX_MODEL_CATALOG_FILENAME);

interface PersistedCatalog {
  /** The command the entries were read from. */
  binary: string;
  /** Its `--version` line, so a binary upgraded in place at the same
   * path no longer matches. */
  version: string;
  /** Epoch ms of the app-server's answer. */
  fetchedAt: number;
  entries: CodexCatalogEntry[];
}

interface PersistedCatalogRead {
  entries: CodexCatalogEntry[];
  /** 0 for a file with no stamp, which reads as an unknown age: the
   * next picker open asks again and stamps it. */
  fetchedAt: number;
}

/** The retirement pointer, with a missing or malformed one as null.
 * Readers test `=== null`, and a stored entry can lack the key. */
function normalizeUpgrade(raw: unknown): CodexModelUpgrade | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { model, retirementAtMs } = raw as {
    model?: unknown;
    retirementAtMs?: unknown;
  };
  if (typeof model !== "string" || model.length === 0) return null;
  return {
    model,
    retirementAtMs:
      typeof retirementAtMs === "number" && Number.isFinite(retirementAtMs)
        ? retirementAtMs
        : null,
  };
}

/** The stored catalog, or null when the file is missing, unreadable,
 * or was written for another binary or version. */
export function readPersistedCatalog(
  binary: string,
  version: string
): PersistedCatalogRead | null {
  try {
    const parsed = JSON.parse(
      readFileSync(CATALOG_PATH, "utf8")
    ) as Partial<PersistedCatalog>;
    if (parsed.binary !== binary || parsed.version !== version) return null;
    if (!Array.isArray(parsed.entries) || parsed.entries.length === 0) {
      return null;
    }
    // Every reader dereferences `slug`, so an entry without one is
    // dropped before it can reach the picker.
    const entries = parsed.entries
      .filter((e) => typeof e?.slug === "string" && e.slug.length > 0)
      .map((e) => ({
        ...e,
        upgrade: normalizeUpgrade(e.upgrade),
        // A stored entry can lack the key.
        serviceTiers: Array.isArray(e.serviceTiers) ? e.serviceTiers : [],
      }));
    if (entries.length === 0) return null;
    const fetchedAt =
      typeof parsed.fetchedAt === "number" &&
      Number.isFinite(parsed.fetchedAt) &&
      parsed.fetchedAt > 0
        ? parsed.fetchedAt
        : 0;
    return { entries, fetchedAt };
  } catch {
    return null;
  }
}

/** Stores the catalog under the binary that gave it and the time it
 * answered. A failed write costs the next window the stored copy and
 * nothing else. */
export function writePersistedCatalog(
  binary: string,
  version: string,
  entries: readonly CodexCatalogEntry[],
  fetchedAt: number
): void {
  if (entries.length === 0) return;
  const payload: PersistedCatalog = {
    binary,
    version,
    fetchedAt,
    entries: [...entries],
  };
  try {
    mkdirSync(WAT321_ROOT, { recursive: true });
    writeFileAtomic(CATALOG_PATH, JSON.stringify(payload, null, 2));
  } catch {
    // best-effort
  }
}
