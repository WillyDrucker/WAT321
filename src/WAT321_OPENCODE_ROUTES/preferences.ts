import { mkdirSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "../engine/fs/atomicWrite";
import { OPENCODE_ROUTES_DIR, PREFERENCES_PATH } from "./openCodeRoutesPaths";

/**
 * The one choice OpenCode Routes stores for itself: which route takes a
 * prompt that names none. The route picker writes it, and the Routes
 * config carries it across to the MCP server.
 */

/** The picked route's id. Empty until the user picks and for a file
 * that cannot be read, and the config then falls back to the local
 * route, or to the first cloud route when no endpoint is set. */
export function readPickedInstanceId(): string {
  try {
    const parsed: unknown = JSON.parse(readFileSync(PREFERENCES_PATH, "utf8"));
    const picked = (parsed as { activeInstanceId?: unknown } | null)?.activeInstanceId;
    return typeof picked === "string" ? picked : "";
  } catch {
    return "";
  }
}

/** False when the pick could not be stored. */
export function writePickedInstanceId(id: string): boolean {
  try {
    mkdirSync(OPENCODE_ROUTES_DIR, { recursive: true });
  } catch {
    return false;
  }
  return writeFileAtomic(
    PREFERENCES_PATH,
    `${JSON.stringify({ activeInstanceId: id }, null, 2)}\n`
  );
}
