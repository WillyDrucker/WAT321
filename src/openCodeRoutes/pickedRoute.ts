import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../engine/fs/atomicWrite";
import { readJsonObject, textIn } from "../engine/json";
import { openCodeRoutesStateDir } from "../engine/openWorkspace";

/** The route the user picked, for sessions that name none. It's the one choice OpenCode Routes keeps. */

const pickPath = (): string => join(openCodeRoutesStateDir(), "preferences.json");

/** Empty before the first pick. */
export function readPickedRouteId(): string {
  return textIn(readJsonObject(pickPath()), "activeInstanceId") ?? "";
}

/** False when it couldn't be saved. */
export function savePickedRouteId(id: string): boolean {
  try {
    mkdirSync(openCodeRoutesStateDir(), { recursive: true });
  } catch {
    return false;
  }
  return writeFileAtomic(pickPath(), `${JSON.stringify({ activeInstanceId: id }, null, 2)}\n`);
}
