import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../atomicWrite.mjs";
import { bridgeStateDir } from "../wat321Paths.mjs";

/**
 * The alias map for OpenCode and Local LLM sessions, on disk as
 * `{ opencode: { S1: { sessionId, instanceId } }, local: {...},
 * activeAliases: { opencode, local } }`. MJS counterpart to
 * `src/shared/bridge/sessionAliases.ts`, which the extension reads and
 * writes. `instanceId` is the route a session was created on, and an
 * entry stored as a bare session id reads as having none.
 */

const SESSION_ALIASES_PATH = join(bridgeStateDir(), "session-aliases.json");

function normalizeAliasBucket(raw) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  for (const [alias, value] of Object.entries(raw)) {
    if (typeof value === "string") {
      out[alias] = { sessionId: value, instanceId: null };
      continue;
    }
    if (value && typeof value === "object" && typeof value.sessionId === "string") {
      out[alias] = {
        sessionId: value.sessionId,
        instanceId:
          typeof value.instanceId === "string" && value.instanceId.length > 0
            ? value.instanceId
            : null,
      };
    }
  }
  return out;
}

function emptyAliasMap() {
  return {
    opencode: {},
    local: {},
    activeAliases: { opencode: null, local: null },
  };
}

function normalizeActiveAlias(raw, bucket) {
  if (typeof raw !== "string" || raw.length === 0) return null;
  return raw in bucket ? raw : null;
}

export function readAliases() {
  try {
    const parsed = JSON.parse(readFileSync(SESSION_ALIASES_PATH, "utf8"));
    const opencode = normalizeAliasBucket(parsed?.opencode);
    const local = normalizeAliasBucket(parsed?.local);
    return {
      opencode,
      local,
      activeAliases: {
        opencode: normalizeActiveAlias(parsed?.activeAliases?.opencode, opencode),
        local: normalizeActiveAlias(parsed?.activeAliases?.local, local),
      },
    };
  } catch {
    return emptyAliasMap();
  }
}

export function writeAliases(map) {
  writeFileAtomic(SESSION_ALIASES_PATH, JSON.stringify(map, null, 2));
}

/** The next free `S<n>` alias in a target's bucket. */
function nextAlias(map, target) {
  const taken = Object.keys(map[target] || {});
  let n = 1;
  while (taken.includes(`S${n}`)) n++;
  return `S${n}`;
}

/** Bind a new session to the next free alias and make it the active
 * one. The map is read here, after the caller's create settled, so a
 * write another dispatch made meanwhile is not overwritten. */
export function bindNewSession(target, sessionId, instanceId) {
  const map = readAliases();
  map[target] = map[target] || {};
  const alias = nextAlias(map, target);
  map[target][alias] = { sessionId, instanceId: instanceId ?? null };
  map.activeAliases = map.activeAliases || { opencode: null, local: null };
  map.activeAliases[target] = alias;
  writeAliases(map);
  return alias;
}
