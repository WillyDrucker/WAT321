import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { log } from "./channelLog.mjs";
import { openCodeRoutesStateDir } from "./wat321Paths.mjs";

/**
 * Read-only accessors for the per-client OpenCode Routes config the
 * extension writes at activate and on every settings change. The
 * extension is the sole writer. This reader trusts whatever it finds
 * and returns empty fallbacks when the file is absent (OpenCode
 * disabled or first run). MJS counterpart to
 * `src/shared/bridge/openCodeRoutesConfigSnapshot.ts`.
 */

const OPENCODE_ROUTES_CONFIG_PATH = join(openCodeRoutesStateDir(), "config.json");
/** Sidecar the heartbeat writer persists on successful dispatch so
 * the widget and the default route keep pointing at the backend the
 * user actually used last. */
export const OPENCODE_LAST_USED_PATH = join(openCodeRoutesStateDir(), "last-used.json");

function readRoutesConfig() {
  try {
    if (!existsSync(OPENCODE_ROUTES_CONFIG_PATH)) return null;
    return JSON.parse(readFileSync(OPENCODE_ROUTES_CONFIG_PATH, "utf8"));
  } catch (err) {
    log("warn", `routes config unreadable: ${err?.message || String(err)}`);
    return null;
  }
}

/** The WAT321-managed `opencode serve` as `{ url, password }`. When
 * there is none, `{ unavailable }` carries the reply for the caller:
 * the reason the extension recorded, else the general hint. */
export function readServe() {
  const cfg = readRoutesConfig();
  const url = cfg?.openCodeServerUrl;
  if (typeof url === "string" && url.length > 0) {
    const password = cfg.openCodeServerPassword;
    return { url, password: typeof password === "string" ? password : "" };
  }
  const issue = cfg?.openCodeServerIssue;
  return {
    unavailable:
      typeof issue === "string" && issue.length > 0
        ? issue
        : "opencode serve is not running. Open this workspace in VS Code with OpenCode enabled in WAT321 settings, then retry.",
  };
}

/** The route list plus the user's active route, for the alias router
 * and the `bridge://instances` resource. */
export function readCatalog() {
  const cfg = readRoutesConfig();
  return {
    instances: Array.isArray(cfg?.instances) ? cfg.instances : [],
    activeInstanceId:
      typeof cfg?.activeInstanceId === "string" ? cfg.activeInstanceId : null,
  };
}

/** Resolve the route a dispatch or a new session uses, never one of
 * another kind: an id the config still lists, then the active route,
 * then the first of `kind`. A saved id whose route OpenCode has dropped
 * falls through the same way. Mirrors `findRoutesInstance` in
 * `src/shared/bridge/openCodeRoutesConfigSnapshot.ts` so both processes
 * resolve identically. */
export function findInstance(id, kind = null) {
  const { instances, activeInstanceId } = readCatalog();
  const ofKind = (i) => kind === null || i.kind === kind;
  for (const wanted of [id, activeInstanceId]) {
    if (!wanted) continue;
    const found = instances.find((i) => i.id === wanted && ofKind(i));
    if (found) return found;
  }
  return instances.find(ofKind) || null;
}

/** Best-effort read of the last-used sidecar. */
export function readLastUsedInstance() {
  try {
    return JSON.parse(readFileSync(OPENCODE_LAST_USED_PATH, "utf8"));
  } catch {
    return null;
  }
}
