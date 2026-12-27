import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../../engine/fs/atomicWrite";
import { readJsonObject } from "../../../engine/json";
import { WAT321_ROOT } from "../../../engine/wat321Paths";
import type { ResolvedCli } from "../cliResolver";
import type { CodexCatalog, CodexCatalogEntry, CodexModelUpgrade } from "./modelCatalog";

/**
 * The last list of models on disk, so a window that hasn't asked Codex yet has one to show. It only counts
 * for the Codex that gave it. A model can come without a new version, so its age is kept too.
 */

/** Reset WAT321 deletes it by this name. */
export const CODEX_MODEL_CATALOG_FILENAME = "codex-model-catalog.json";

const CATALOG_PATH = join(WAT321_ROOT, CODEX_MODEL_CATALOG_FILENAME);

interface StoredCatalog {
  binary: string;
  /** An update can keep the path. */
  version: string;
  fetchedAt: number;
  entries: CodexCatalogEntry[];
}

function upgradeOf(raw: Partial<CodexModelUpgrade> | null | undefined): CodexModelUpgrade | null {
  if (typeof raw?.model !== "string" || raw.model === "") return null;
  return { model: raw.model, retirementAtMs: raw.retirementAtMs ?? null };
}

export function readStoredCatalog(cli: ResolvedCli): CodexCatalog | null {
  const stored = readJsonObject(CATALOG_PATH) as Partial<StoredCatalog> | null;
  if (stored?.binary !== cli.command || stored.version !== cli.version) return null;
  if (!Array.isArray(stored.entries)) return null;
  const entries = stored.entries
    .filter((e) => typeof e?.slug === "string" && e.slug !== "")
    .map((e) => ({ ...e, upgrade: upgradeOf(e.upgrade), serviceTiers: e.serviceTiers ?? [] }));
  if (entries.length === 0) return null;
  return { entries, fetchedAt: Number(stored.fetchedAt) || 0 };
}

/** Without it the next window asks Codex itself. */
export function storeCatalog(cli: ResolvedCli, catalog: CodexCatalog): void {
  const stored: StoredCatalog = {
    binary: cli.command,
    version: cli.version,
    fetchedAt: catalog.fetchedAt,
    entries: [...catalog.entries],
  };
  try {
    mkdirSync(WAT321_ROOT, { recursive: true });
    writeFileAtomic(CATALOG_PATH, JSON.stringify(stored, null, 2));
  } catch {
    // It asks, then.
  }
}
