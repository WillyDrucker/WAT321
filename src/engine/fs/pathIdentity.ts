/**
 * When two paths mean the same folder. The CLIs write paths their own way, so finding a session is generous
 * about case. Deleting one isn't.
 */

export function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
}

/** True for the workspace's folder, one inside it and one above it. So a CLI started in `src` counts, and one
 * started above the folder that's open. Without a workspace every folder does. */
export function isSameWorkspaceTree(workspacePath: string, cwd: string): boolean {
  const ws = normalizePath(workspacePath);
  if (ws === "") return true;
  const c = normalizePath(cwd);
  return c === ws || ws.startsWith(`${c}/`) || c.startsWith(`${ws}/`);
}

/** Only the workspace's folder itself. Without a workspace every folder does. */
export function isWorkspaceFolder(workspacePath: string, cwd: string): boolean {
  const ws = normalizePath(workspacePath);
  return ws === "" || normalizePath(cwd) === ws;
}

/** Goes by case where the system does. It decides which files may be deleted, and on Linux `App` and `app`
 * are two folders. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
}
