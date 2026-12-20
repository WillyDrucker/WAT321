import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../../engine/fs/atomicWrite";
import { WAT321_ROOT } from "../../../engine/wat321Paths";

/**
 * Model slugs the user typed while no app-server listed them: a model
 * OpenAI enabled for the account that Codex keeps out of its picker or
 * has not sent to this machine yet. A pin makes the slug count as
 * known, so the turn reaches the API and the API gives the real
 * answer. Machine-wide, because whether an account can run a model is
 * not a property of a folder.
 */

/** The file's name. Reset WAT321 removes root files by name. */
export const CODEX_UNLISTED_PINS_FILENAME = "codex-unlisted-models.json";

const PINS_PATH = join(WAT321_ROOT, CODEX_UNLISTED_PINS_FILENAME);

interface PinsFile {
  slugs: string[];
}

function readPins(): string[] {
  try {
    const parsed = JSON.parse(readFileSync(PINS_PATH, "utf8")) as Partial<PinsFile>;
    if (!Array.isArray(parsed.slugs)) return [];
    return parsed.slugs.filter(
      (s): s is string => typeof s === "string" && s.length > 0
    );
  } catch {
    return [];
  }
}

function writePins(slugs: string[]): void {
  const payload: PinsFile = { slugs };
  try {
    mkdirSync(WAT321_ROOT, { recursive: true });
    writeFileAtomic(PINS_PATH, JSON.stringify(payload, null, 2));
  } catch {
    // best-effort
  }
}

/** Every slug the user has pinned by hand, oldest first. */
export function listUnlistedPins(): string[] {
  return readPins();
}

export function hasUnlistedPin(slug: string): boolean {
  return readPins().includes(slug);
}

/** Idempotent. Re-pinning a slug keeps its place in the list. */
export function rememberUnlistedPin(slug: string): void {
  const pins = readPins();
  if (pins.includes(slug)) return;
  writePins([...pins, slug]);
}

/** Called once a catalog lists the slug, which then vouches for it. */
export function forgetUnlistedPin(slug: string): void {
  const pins = readPins();
  if (!pins.includes(slug)) return;
  writePins(pins.filter((s) => s !== slug));
}
