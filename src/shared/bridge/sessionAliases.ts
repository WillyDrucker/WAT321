import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BridgeTarget } from "../../engine/bridgeTypes";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { isJsonObject, objectIn, readJsonObject, textIn } from "../../engine/json";
import { workspaceFolders } from "../../engine/wat321Paths";

/**
 * A workspace's OpenCode and local sessions by their short names, S1, S2 and so on, and the one that takes
 * a prompt that names none. Windows and the bridge's server share the file.
 */

export type SessionTarget = Exclude<BridgeTarget, "codex">;

export interface AliasedSession {
  sessionId: string;
  /** The route it was made on, which it keeps. Early versions didn't write it down. */
  instanceId: string | null;
}

export type AliasMap = Record<SessionTarget, Record<string, AliasedSession>> & {
  /** Null starts a new session with the next prompt. */
  activeAliases: Record<SessionTarget, string | null>;
};

export function readAliases(workspaceId: string): AliasMap {
  const file = readJsonObject(aliasesPath(workspaceId));
  const opencode = sessionsIn(file?.opencode);
  const local = sessionsIn(file?.local);
  const active = objectIn(file, "activeAliases");
  const known = (sessions: Record<string, AliasedSession>, alias: string | null): string | null =>
    alias !== null && Object.hasOwn(sessions, alias) ? alias : null;
  return {
    opencode,
    local,
    activeAliases: { opencode: known(opencode, textIn(active, "opencode")), local: known(local, textIn(active, "local")) },
  };
}

function sessionsIn(value: unknown): Record<string, AliasedSession> {
  const entries = Object.entries(isJsonObject(value) ? value : {}).flatMap(([alias, session]) => {
    // Early versions wrote the bare id.
    const sessionId = typeof session === "string" ? session : isJsonObject(session) ? textIn(session, "sessionId") : null;
    const instanceId = isJsonObject(session) ? textIn(session, "instanceId") : null;
    return sessionId ? [[alias, { sessionId, instanceId }] as const] : [];
  });
  return Object.fromEntries(entries);
}

/** Changes the map as it is on disk now, since another process can have changed it while a menu was open.
 * False when it couldn't be saved. */
export function updateAliases(workspaceId: string, change: (map: AliasMap) => void): boolean {
  const map = readAliases(workspaceId);
  change(map);
  const path = aliasesPath(workspaceId);
  try {
    mkdirSync(dirname(path), { recursive: true });
  } catch {
    return false;
  }
  return writeFileAtomic(path, JSON.stringify(map, null, 2));
}

/** Gives a new session the next free name and makes it the active one. Null when that couldn't be saved. */
export function nameNewSession(workspaceId: string, target: SessionTarget, session: AliasedSession): string | null {
  let alias = "";
  const isSaved = updateAliases(workspaceId, (map) => {
    let number = 1;
    while (sessionNamed(map, target, `S${number}`)) number++;
    alias = `S${number}`;
    map[target][alias] = session;
    map.activeAliases[target] = alias;
  });
  return isSaved ? alias : null;
}

export function sessionNamed(map: AliasMap, target: SessionTarget, alias: string): AliasedSession | null {
  return Object.hasOwn(map[target], alias) ? map[target][alias] : null;
}

/** The session that takes a prompt that names none, or null when that starts a new one. */
export function activeSession(map: AliasMap, target: SessionTarget): AliasedSession | null {
  const alias = map.activeAliases[target];
  return alias === null ? null : sessionNamed(map, target, alias);
}

/** The session with this id under its name, or null when it has none. */
export function sessionById(map: AliasMap, sessionId: string): (AliasedSession & { target: SessionTarget; alias: string }) | null {
  for (const target of ["opencode", "local"] as const) {
    for (const [alias, session] of Object.entries(map[target])) {
      if (session.sessionId === sessionId) return { ...session, target, alias };
    }
  }
  return null;
}

/** The highest number given so far, such as S4, or null without a session. */
export function latestAlias(sessions: Record<string, AliasedSession>): string | null {
  const numbers = Object.keys(sessions).flatMap((alias) => /^S(\d+)$/.exec(alias)?.[1] ?? []);
  return numbers.length === 0 ? null : `S${Math.max(...numbers.map(Number))}`;
}

function aliasesPath(workspaceId: string): string {
  return join(workspaceFolders(workspaceId).bridge, "session-aliases.json");
}
