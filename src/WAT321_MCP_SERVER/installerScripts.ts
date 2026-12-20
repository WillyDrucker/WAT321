import { existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import * as vscode from "vscode";
import { atomicCopy } from "../engine/fs/atomicCopy";

/**
 * Where the MCP server is installed, and the step that extracts its
 * scripts there. The runtime ships as plain `.mjs` files with
 * `channel.mjs` as the entry, plus the markdown it serves as MCP
 * resources. Extraction mirrors the whole `bin/` tree, so a new runtime
 * file needs no list edited anywhere.
 */

const BRIDGE_INSTALL_DIR = join(homedir(), ".wat321", "bridge");
export const BRIDGE_BIN_DIR = join(BRIDGE_INSTALL_DIR, "bin");
export const UNIFIED_MCP_NAME = "wat321";
const ENTRY_SCRIPT = "channel.mjs";
const SHIPPED_EXTENSIONS = [".mjs", ".md"];
/** Folders the walk never enters. `bin/node_modules` holds the MCP SDK
 * the installer fetches separately, and its packages ship their own
 * `.mjs` and `.md` files that the stale-file sweep must not touch. */
const UNWALKED_DIRS = new Set(["node_modules"]);

function isShipped(name: string): boolean {
  return SHIPPED_EXTENSIONS.some((ext) => name.endsWith(ext));
}

/** Every shipped file under `root`, as paths relative to it. Read from
 * the directory entries alone, so another window's temp file vanishing
 * mid-walk cannot fail it. */
function listShipped(root: string, dir = root, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (UNWALKED_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) listShipped(root, full, out);
    else if (isShipped(entry.name)) out.push(relative(root, full));
  }
  return out;
}

/** The bundled `bin/` tree: `out/` on an installed build, `src/` when
 * running from source. */
function bundledBinDir(context: vscode.ExtensionContext): string {
  for (const subdir of ["out", "src"]) {
    const candidate = join(context.extensionPath, subdir, "WAT321_MCP_SERVER", "bin");
    if (existsSync(join(candidate, ENTRY_SCRIPT))) return candidate;
  }
  throw new Error("unified bridge scripts not found in extension bundle");
}

/** Extract the runtime to `~/.wat321/bridge/bin/` and return the entry
 * script's path. Each file is copied atomically, and only when it
 * differs, so a Claude session starting the server mid-extract never
 * reads a torn file. Files left by an earlier version are removed. */
export function extractUnifiedScripts(
  context: vscode.ExtensionContext
): string {
  const source = bundledBinDir(context);
  const shipped = listShipped(source);
  for (const rel of shipped) {
    const dest = join(BRIDGE_BIN_DIR, rel);
    mkdirSync(dirname(dest), { recursive: true });
    atomicCopy(join(source, rel), dest);
  }
  const keep = new Set(shipped);
  for (const rel of listShipped(BRIDGE_BIN_DIR)) {
    if (keep.has(rel)) continue;
    try {
      unlinkSync(join(BRIDGE_BIN_DIR, rel));
    } catch {
      // best-effort
    }
  }
  return join(BRIDGE_BIN_DIR, ENTRY_SCRIPT);
}
