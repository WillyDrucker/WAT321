import { rmSync } from "node:fs";

/** Both say false when it's still there, as on Windows while another program has it open. */

export function removeFile(path: string): boolean {
  return isRemoved(path, false);
}

/** With all that's in it. */
export function removeFolder(path: string): boolean {
  return isRemoved(path, true);
}

function isRemoved(path: string, recursive: boolean): boolean {
  try {
    rmSync(path, { force: true, recursive });
    return true;
  } catch {
    return false;
  }
}
