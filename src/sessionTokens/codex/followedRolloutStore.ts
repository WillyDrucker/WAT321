import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { readJsonObject, textIn } from "../../engine/json";
import { clientStateDir } from "../../engine/openWorkspace";

/** The session this window followed last. A session stays in the folder of the day it began, so one that's
 * open for weeks is too old for the search, and the next start only finds it here. */

function storePath(): string {
  return join(clientStateDir(), "codex-active-rollout.json");
}

export function readFollowedRollout(): string | null {
  return textIn(readJsonObject(storePath()), "rolloutPath");
}

export function storeFollowedRollout(rolloutPath: string | null): void {
  try {
    mkdirSync(clientStateDir(), { recursive: true });
  } catch {
    return;
  }
  writeFileAtomic(storePath(), JSON.stringify({ rolloutPath }));
}
