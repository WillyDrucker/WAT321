import { existsSync } from "node:fs";
import { clearFlag, setFlag } from "../../engine/fs/flagFile";
import { codexSandboxFlagPath, codexSandboxTouchedFlagPath } from "../epicHandshakePaths";

export type CodexSandboxState = "full-access" | "read-only";

/** What Codex may do in this workspace. It's the folder's and not the session's, so all its windows go by it.
 * When the file can't be read, Codex may only read. */
export function readCodexSandboxOverride(wsHash: string): CodexSandboxState {
  return existsSync(codexSandboxFlagPath(wsHash)) ? "full-access" : "read-only";
}

/** False when it couldn't be saved. */
export function writeCodexSandboxOverride(wsHash: string, state: CodexSandboxState): boolean {
  const path = codexSandboxFlagPath(wsHash);
  if (state === "full-access") setFlag(path);
  else clearFlag(path);
  const touched = codexSandboxTouchedFlagPath(wsHash);
  if (!existsSync(touched)) setFlag(touched);
  return readCodexSandboxOverride(wsHash) === state;
}

/** True once the user picked either of them, so the menu doesn't call it the default any more. */
export function sandboxHasBeenTouched(wsHash: string): boolean {
  return existsSync(codexSandboxTouchedFlagPath(wsHash));
}
