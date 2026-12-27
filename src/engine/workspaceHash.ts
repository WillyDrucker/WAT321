import { createHash } from "node:crypto";
import { normalizePath } from "./fs/pathIdentity";

/** The id that stands for no open folder. */
export const NO_FOLDER_ID = "default";

const hashes = new Map<string, string>();

/**
 * A workspace's id, short and safe in a file's name. All of its state is kept under it. Remembered, since the
 * status bar asks for it several times a second.
 */
export function workspaceHash(workspacePath: string): string {
  let hash = hashes.get(workspacePath);
  if (hash === undefined) {
    hash = createHash("sha256")
      .update(normalizePath(workspacePath), "utf8")
      .digest("hex")
      .slice(0, 16);
    hashes.set(workspacePath, hash);
  }
  return hash;
}
