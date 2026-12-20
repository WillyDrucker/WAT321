import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { bridgeStateDir } from "../../engine/wat321Paths";

/**
 * The OpenCode and Local LLM session aliases of one workspace, at
 * `<bridgeStateDir>/session-aliases.json`: per target, S1, S2, ... to
 * the OpenCode session and the route it was created on, plus the
 * active alias a `wat321_ask` without `session` resolves to. Shared
 * with the MCP runtime, whose twin is
 * `WAT321_MCP_SERVER/bin/opencode/sessionAliases.mjs`.
 */

const SESSION_ALIASES_PATH = join(bridgeStateDir(), "session-aliases.json");

export type SessionTarget = "opencode" | "local";

interface AliasEntry {
  sessionId: string;
  /** Route id the session was created on. Null on an entry stored as
   * a bare session id, the shape early installs wrote. */
  instanceId: string | null;
}

export interface AliasMap {
  opencode: Record<string, AliasEntry>;
  local: Record<string, AliasEntry>;
  /** Per-target active alias. Null means no active session: the next
   * dispatch creates one and marks it active. */
  activeAliases: { opencode: string | null; local: string | null };
}

function normalizeBucket(raw: unknown): Record<string, AliasEntry> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, AliasEntry> = {};
  for (const [alias, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string") {
      out[alias] = { sessionId: value, instanceId: null };
      continue;
    }
    if (value && typeof value === "object") {
      const v = value as { sessionId?: unknown; instanceId?: unknown };
      if (typeof v.sessionId === "string") {
        out[alias] = {
          sessionId: v.sessionId,
          instanceId:
            typeof v.instanceId === "string" && v.instanceId.length > 0
              ? v.instanceId
              : null,
        };
      }
    }
  }
  return out;
}

function emptyMap(): AliasMap {
  return {
    opencode: {},
    local: {},
    activeAliases: { opencode: null, local: null },
  };
}

/** An active alias its bucket no longer holds reads as none. */
function normalizeActive(
  raw: unknown,
  bucket: Record<string, AliasEntry>
): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  return raw in bucket ? raw : null;
}

export function readAliases(): AliasMap {
  try {
    const parsed = JSON.parse(readFileSync(SESSION_ALIASES_PATH, "utf8")) as {
      opencode?: unknown;
      local?: unknown;
      activeAliases?: { opencode?: unknown; local?: unknown };
    };
    const opencode = normalizeBucket(parsed.opencode);
    const local = normalizeBucket(parsed.local);
    return {
      opencode,
      local,
      activeAliases: {
        opencode: normalizeActive(parsed.activeAliases?.opencode, opencode),
        local: normalizeActive(parsed.activeAliases?.local, local),
      },
    };
  } catch {
    return emptyMap();
  }
}

function writeAliases(map: AliasMap): boolean {
  try {
    mkdirSync(dirname(SESSION_ALIASES_PATH), { recursive: true });
  } catch {
    return false;
  }
  return writeFileAtomic(SESSION_ALIASES_PATH, JSON.stringify(map, null, 2));
}

/** Apply one change to the map as it is on disk now, and report whether
 * it was saved. A menu reads the map before a dialog, and a dispatch
 * can bind a session meanwhile, so a copy held across that wait is
 * never written back. */
export function updateAliases(change: (map: AliasMap) => void): boolean {
  const map = readAliases();
  change(map);
  return writeAliases(map);
}

/** The session behind a target's active alias, or null when the target
 * has none. */
export function activeSessionOf(map: AliasMap, target: SessionTarget): AliasEntry | null {
  const active = map.activeAliases[target];
  return active === null ? null : map[target][active] ?? null;
}

/** Bind a freshly created session to the next free `S<n>` alias and
 * make it the active one. Reads the map fresh, after the caller's
 * async create, so an entry another writer added meanwhile survives.
 * Null when the map could not be saved, which leaves the session with
 * no alias to reach it by. */
export function bindNewSession(
  target: SessionTarget,
  sessionId: string,
  instanceId: string | null
): string | null {
  const map = readAliases();
  let n = 1;
  while (`S${n}` in map[target]) n++;
  const alias = `S${n}`;
  map[target][alias] = { sessionId, instanceId };
  map.activeAliases[target] = alias;
  return writeAliases(map) ? alias : null;
}

/** The alias entry that holds a session, in whichever target's bucket,
 * or null when no alias names it. */
export function sessionById(
  map: AliasMap,
  sessionId: string
): (AliasEntry & { target: SessionTarget; alias: string }) | null {
  for (const target of ["opencode", "local"] as const) {
    for (const [alias, entry] of Object.entries(map[target])) {
      if (entry.sessionId === sessionId) return { ...entry, target, alias };
    }
  }
  return null;
}

/** Highest S<n> alias by numeric suffix, or null when the bucket is
 * empty. Menus show the working session as "S<n>", not a count. */
export function latestAlias(bucket: Record<string, AliasEntry>): string | null {
  let bestNum = -1;
  let bestAlias: string | null = null;
  for (const alias of Object.keys(bucket)) {
    const m = /^S(\d+)$/.exec(alias);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (n > bestNum) {
      bestNum = n;
      bestAlias = alias;
    }
  }
  return bestAlias;
}
