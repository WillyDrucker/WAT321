import { createHash } from "node:crypto";
import { normalizePath } from "./fs/pathIdentity";

const hashes = new Map<string, string>();

/**
 * A short, filename-safe id for a workspace path: 16 hex characters of
 * its SHA-256. Per-workspace state is keyed by it, so two workspaces
 * never share a file. Remembered per path, since the status bar asks
 * for the same one several times a second.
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
