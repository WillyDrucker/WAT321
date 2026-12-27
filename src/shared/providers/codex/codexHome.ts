import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Where Codex keeps its things. Nothing here is written, but for two things the user has to confirm: deleting
 * a session and repairing its model.
 */

export const CODEX_HOME_DIR = join(homedir(), ".codex");
/** The sign-in. */
export const CODEX_AUTH_PATH = join(CODEX_HOME_DIR, "auth.json");
/** The sessions, a file for each one in a folder for each day. */
export const CODEX_SESSIONS_DIR = join(CODEX_HOME_DIR, "sessions");
/** Their names. Codex never takes a deleted one out, so its file has to be there too. */
export const CODEX_SESSION_INDEX_PATH = join(CODEX_HOME_DIR, "session_index.jsonl");
/** The models that the last Codex to run was told of. */
export const CODEX_MODELS_CACHE_PATH = join(CODEX_HOME_DIR, "models_cache.json");
