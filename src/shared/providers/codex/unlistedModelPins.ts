import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../../engine/fs/atomicWrite";
import { readJsonObject } from "../../../engine/json";
import { WAT321_ROOT } from "../../../engine/wat321Paths";

/**
 * The models the user typed in because Codex doesn't list them, as on the day OpenAI turns one on for an
 * account. A typed one counts as known, so the next prompt goes out and the provider says whether it runs.
 */

/** Reset WAT321 deletes it by this name. */
export const CODEX_UNLISTED_PINS_FILENAME = "codex-unlisted-models.json";

const PINS_PATH = join(WAT321_ROOT, CODEX_UNLISTED_PINS_FILENAME);

/** The oldest first. */
export function listUnlistedPins(): string[] {
  const slugs: unknown = readJsonObject(PINS_PATH)?.slugs;
  return Array.isArray(slugs) ? slugs.filter((slug): slug is string => typeof slug === "string" && slug !== "") : [];
}

export function hasUnlistedPin(slug: string): boolean {
  return listUnlistedPins().includes(slug);
}

export function rememberUnlistedPin(slug: string): void {
  const pins = listUnlistedPins();
  if (!pins.includes(slug)) writePins([...pins, slug]);
}

/** For one that Codex lists by now. */
export function forgetUnlistedPin(slug: string): void {
  const pins = listUnlistedPins();
  if (pins.includes(slug)) writePins(pins.filter((pin) => pin !== slug));
}

function writePins(slugs: string[]): void {
  try {
    mkdirSync(WAT321_ROOT, { recursive: true });
    writeFileAtomic(PINS_PATH, JSON.stringify({ slugs }, null, 2));
  } catch {
    // The menu shows what's on disk, so the user sees that it isn't there.
  }
}
