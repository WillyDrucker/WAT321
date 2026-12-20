import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type * as vscode from "vscode";

/**
 * Copies the runtime packages the MCP server imports from the
 * extension's `node_modules` into the bridge's `bin/node_modules/`,
 * leaving the dev-only ones behind. The list is `out/prod-modules.json`,
 * written at build time from `package-lock.json`. A package already in
 * place at the shipped version is skipped, so a routine activation
 * copies nothing. Every open window runs this at the same moment, and
 * within one window the installer runs one install at a time.
 */

interface MinimalLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

const MANIFEST_RELATIVE_PATH = join("out", "prod-modules.json");
/** A new copy on its way in, and an old one on its way out. */
const SWAP_SUFFIXES = [".staging", ".retired"];
/** A swap folder older than this was left by an install that never
 * finished. One in use is seconds old. */
const STALE_SWAP_MS = 10 * 60_000;
/** Windows refuses a folder rename while any process has a file in it
 * open, which a virus scan or another window's version read does for a
 * moment. */
const SWAP_ATTEMPTS = 4;
const SWAP_RETRY_MS = 150;

/** The version a package folder declares, or null when it has none. */
function packageVersion(packageDir: string): string | null {
  try {
    const parsed = JSON.parse(
      readFileSync(join(packageDir, "package.json"), "utf8")
    ) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return null;
  }
}

/** The top-level package a manifest key sits in: `node_modules/<name>`
 * or `node_modules/@scope/<name>`. */
function topLevelKey(key: string): string {
  const parts = key.split("/");
  return parts.slice(0, parts[1]?.startsWith("@") ? 3 : 2).join("/");
}

/** Manifest keys grouped under the package that carries them. A nested
 * package is copied with its top-level one and never on its own, since
 * an install inside a folder another window is swapping would leave
 * that folder half-built. */
function groupByOwner(keys: string[]): Map<string, string[]> {
  const listed = new Set(keys);
  const groups = new Map<string, string[]>();
  for (const key of keys) {
    const top = topLevelKey(key);
    const owner = listed.has(top) ? top : key;
    groups.set(owner, [...(groups.get(owner) ?? []), key]);
  }
  return groups;
}

function remove(path: string): Promise<void> {
  return rm(path, { recursive: true, force: true });
}

/** Remove the swap folders an interrupted install left beside
 * `dstPath`. Another window's live ones are young and stay. */
async function sweepStaleSwapFolders(dstPath: string): Promise<void> {
  const parent = dirname(dstPath);
  const prefix = `${basename(dstPath)}.`;
  try {
    for (const name of await readdir(parent)) {
      if (!name.startsWith(prefix)) continue;
      if (!SWAP_SUFFIXES.some((suffix) => name.endsWith(suffix))) continue;
      const leftover = join(parent, name);
      if (Date.now() - (await stat(leftover)).mtimeMs > STALE_SWAP_MS) await remove(leftover);
    }
  } catch {
    // best-effort
  }
}

/** Put a package in place by renames alone: the new copy is built in a
 * staging folder, the old one is moved aside, and the new one moved in.
 * A reader finds a whole package or none, never a half-copied one that
 * reads as installed. The swap folders carry the process id, and a swap
 * another window won first counts as done. */
async function installPackage(
  srcPath: string,
  dstPath: string,
  upToDate: () => boolean
): Promise<void> {
  await mkdir(dirname(dstPath), { recursive: true });
  await sweepStaleSwapFolders(dstPath);
  const staging = `${dstPath}.${process.pid}.staging`;
  const retired = `${dstPath}.${process.pid}.retired`;
  try {
    await remove(staging);
    await cp(srcPath, staging, { recursive: true });
    for (let attempt = 1; ; attempt++) {
      if (upToDate()) return;
      try {
        if (existsSync(dstPath)) await rename(dstPath, retired);
        await rename(staging, dstPath);
        return;
      } catch (err) {
        // The old copy goes back when the new one could not go in.
        if (!existsSync(dstPath) && existsSync(retired)) {
          await rename(retired, dstPath).catch(() => undefined);
        }
        if (attempt === SWAP_ATTEMPTS) {
          if (upToDate()) return;
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, SWAP_RETRY_MS));
      }
    }
  } finally {
    await remove(staging);
    await remove(retired);
  }
}

/** Returns the packages that are absent after the copy, which the
 * server cannot start without. One left at an older version is not
 * listed: it was running before and still does. */
export async function copyProdModules(
  context: vscode.ExtensionContext,
  targetBinDir: string,
  logger: MinimalLogger
): Promise<string[]> {
  const manifestPath = join(context.extensionPath, MANIFEST_RELATIVE_PATH);
  if (!existsSync(manifestPath)) {
    logger.warn(
      `prod-modules.json not found at ${manifestPath}, so the bridge channel may fail to import`
    );
    return [];
  }
  let prodKeys: string[];
  try {
    prodKeys = JSON.parse(readFileSync(manifestPath, "utf8")) as string[];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(`prod-modules.json parse failed: ${msg}`);
    return [];
  }

  let copied = 0;
  let current = 0;
  const missing: string[] = [];
  for (const [owner, keys] of groupByOwner(prodKeys)) {
    const srcPath = join(context.extensionPath, owner);
    if (!existsSync(srcPath)) continue;
    // Current only when the package and every package nested in it
    // match what ships. A key with no source is an optional package
    // this platform does not install.
    const upToDate = (): boolean =>
      keys.every((key) => {
        const version = packageVersion(join(context.extensionPath, key));
        return version === null
          ? key !== owner
          : version === packageVersion(join(targetBinDir, key));
      });
    if (upToDate()) {
      current++;
      continue;
    }
    try {
      await installPackage(srcPath, join(targetBinDir, owner), upToDate);
      copied++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`copy failed for ${owner}: ${msg}`);
      if (!existsSync(join(targetBinDir, owner))) missing.push(owner);
    }
  }
  logger.info(
    `node_modules: ${copied} prod packages copied, ${current} already current`
  );
  return missing;
}
