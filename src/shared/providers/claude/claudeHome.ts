import { homedir } from "node:os";
import { join } from "node:path";

/** Where Claude Code keeps its things. Only `settings.json` is ever written, for the bridge's tools. */

export const CLAUDE_HOME_DIR = join(homedir(), ".claude");
/** The sign-in, and the user's plan, which shows before any usage does. */
export const CLAUDE_CREDENTIALS_PATH = join(CLAUDE_HOME_DIR, ".credentials.json");
/** The user's settings: the limits for an automatic compaction, and which tools need no question. */
export const CLAUDE_SETTINGS_PATH = join(CLAUDE_HOME_DIR, "settings.json");
/** One file for each Claude Code that runs, with its folder and session. */
export const CLAUDE_SESSIONS_DIR = join(CLAUDE_HOME_DIR, "sessions");
/** The sessions, a folder for each project and a file for each one. */
export const CLAUDE_PROJECTS_DIR = join(CLAUDE_HOME_DIR, "projects");

/** The folder Claude Code makes for a project: everything but letters and digits is a dash, so
 * `c:\Dev\my_app` is `c--Dev-my-app`. FRICTION: it cuts a name at 200 characters and adds something of its
 * own, so a project with a path that long isn't found. */
export function claudeProjectKey(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}
