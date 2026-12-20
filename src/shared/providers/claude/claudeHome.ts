import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Claude Code's own state under `~/.claude/`. WAT321 reads these paths
 * on every poll and writes only `settings.json`, where the installer
 * pre-allows the bridge tools.
 */

export const CLAUDE_HOME_DIR = join(homedir(), ".claude");
/** OAuth block: the token the usage service sends to the Anthropic usage
 * endpoint, and the plan tier the 5-hour bar reads before any payload. */
export const CLAUDE_CREDENTIALS_PATH = join(CLAUDE_HOME_DIR, ".credentials.json");
/** User settings: the `env` block with the auto-compact overrides and
 * the `permissions.allow` list the installer maintains. */
export const CLAUDE_SETTINGS_PATH = join(CLAUDE_HOME_DIR, "settings.json");
/** One JSON file per live CLI process with its cwd and session id. */
export const CLAUDE_SESSIONS_DIR = join(CLAUDE_HOME_DIR, "sessions");
/** Transcripts, one `.jsonl` per session under the project key. */
export const CLAUDE_PROJECTS_DIR = join(CLAUDE_HOME_DIR, "projects");

/** The folder name Claude Code gives a working directory under
 * `projects/`: every character outside ASCII letters and digits is a
 * dash, so `c:\Dev\my_app` is `c--Dev-my-app` and `/srv/my.app` is
 * `-srv-my-app`. Constraint: Claude Code cuts a name past 200
 * characters and adds a suffix this does not reproduce, so a path that
 * long finds no transcript. */
export function claudeProjectKey(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}
