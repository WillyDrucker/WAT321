import { mkdirSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { atomicCopy, sameBytes } from "../engine/fs/atomicCopy";
import { WAT321_ROOT } from "../engine/wat321Paths";

/**
 * The bridge's server where Claude starts it: `channel.mjs`, the pages it serves and the script Claude runs
 * to compact a Codex session. Every project's `.mcp.json` holds this path, so it never changes.
 */

const INSTALLED = join(WAT321_ROOT, "bridge", "bin");
const ENTRY = "channel.mjs";
export const SERVER_PATH = join(INSTALLED, ENTRY);

/** Copies what differs from what ships. The file Claude starts goes last, so all it reads is there by then. */
export function installServer(extensionPath: string): void {
  const shipped = shippedFolder(extensionPath);
  const besides = filesUnder(shipped).filter((file) => file !== ENTRY);
  for (const file of [...besides, ENTRY]) {
    const target = join(INSTALLED, file);
    mkdirSync(dirname(target), { recursive: true });
    atomicCopy(join(shipped, file), target);
  }
}

/**
 * Removes what earlier versions kept beside the server: its modules and a folder of packages. Whatever
 * something else holds open goes the next time. An older window can have put its own server back, and that
 * one needs them, so then they stay.
 */
export async function removeOldServerFiles(extensionPath: string): Promise<void> {
  const shipped = shippedFolder(extensionPath);
  const isOurs = (): boolean => sameBytes(join(shipped, ENTRY), SERVER_PATH);
  if (!isOurs()) return;
  await rm(join(INSTALLED, "node_modules"), { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  // That takes a while, so such a window can have started meanwhile.
  if (!isOurs()) return;
  removeOthers(INSTALLED, new Set(filesUnder(shipped).map((file) => join(INSTALLED, file))));
}

function shippedFolder(extensionPath: string): string {
  return join(extensionPath, "dist", "bridge");
}

function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)));
}

/** Only scripts and pages go, since another window can have a copy on its way in beside them. */
function removeOthers(folder: string, keep: Set<string>): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    // Another window can be at it too, so any of them can be gone by now.
    if (entry.isDirectory()) attempt(() => removeOthers(path, keep));
    else if (/\.(mjs|md)$/.test(entry.name) && !keep.has(path)) attempt(() => rmSync(path, { force: true }));
  }
  // It refuses a folder that still holds something.
  attempt(() => rmdirSync(folder));
}

function attempt(remove: () => void): void {
  try {
    remove();
  } catch {
    // it goes the next time
  }
}
