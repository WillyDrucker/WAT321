/**
 * Path identity for workspace matching. `normalizePath` folds case on
 * every platform because the widgets' workspace match is best-effort
 * and a case-only mismatch between a CLI cwd and the VS Code folder
 * must not hide a live session. `samePath` folds case only on Windows
 * because it gates destructive deletes.
 */

/** Backslashes to forward slashes, trailing slash stripped, lowercased. */
export function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
}

/** True when `cwd` is the workspace folder, a folder inside it, or a
 * folder above it. A workspace opened at `c:\Dev\WAT321` must adopt a
 * CLI launched from `c:\Dev\WAT321\src`, and the reverse: VS Code open
 * on the subfolder, CLI launched at the root. An empty workspace path
 * matches everything. */
export function isSameWorkspaceTree(workspacePath: string, cwd: string): boolean {
  const ws = normalizePath(workspacePath);
  if (ws === "") return true;
  const c = normalizePath(cwd);
  return c === ws || ws.startsWith(`${c}/`) || c.startsWith(`${ws}/`);
}

/** True when `cwd` is the workspace folder itself, by the same
 * best-effort match. An empty workspace path matches everything. */
export function isWorkspaceFolder(workspacePath: string, cwd: string): boolean {
  const ws = normalizePath(workspacePath);
  return ws === "" || normalizePath(cwd) === ws;
}

/** True when two paths name the same folder: separators and a trailing
 * slash are ignored, and case only on Windows. This gate proves a
 * rollout's ownership before a delete, so two Linux folders that
 * differ by case must not match. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
}
