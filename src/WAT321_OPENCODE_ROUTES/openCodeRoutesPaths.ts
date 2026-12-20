import { join } from "node:path";
import { openCodeRoutesStateDir } from "../engine/wat321Paths";

/**
 * Where OpenCode Routes keeps its state: one folder per workspace, so
 * two windows never share aliases, sessions, or the managed server's
 * address. The Routes config and the dispatch heartbeat have their
 * paths with their readers under `shared/bridge/`.
 */

export const OPENCODE_ROUTES_DIR = openCodeRoutesStateDir();

/** The route that last ran, written when a dispatch succeeds. The idle
 * widget shows it ahead of the picked route, which is only the default
 * for a prompt that names none. */
export const LAST_USED_PATH = join(OPENCODE_ROUTES_DIR, "last-used.json");

/** The picked route. The route picker is its only writer. */
export const PREFERENCES_PATH = join(OPENCODE_ROUTES_DIR, "preferences.json");
