import { openWorkspaceId } from "../../engine/openWorkspace";
import { readOpenCodeBeat } from "../../shared/bridge/openCodeBeat";
import { findRoute, managedServe, readRoutesConfig, type RoutesConfig } from "../../shared/bridge/routesConfig";
import { activeSession, readAliases, sessionById, type AliasedSession, type SessionTarget } from "../../shared/bridge/sessionAliases";
import type { OpenCodeServe } from "../../shared/providers/opencode/serveClient";
import { readServeContextFill } from "../../shared/providers/opencode/serveSessions";

/** How full a session is. */
export interface SessionFigures {
  used: number;
  /** Null when nobody knows the route's window. Then there's no percentage and no bar. */
  window: number | null;
  /** Where OpenCode compacts the session. */
  autoCompactAt: number | null;
  /** What llama-server has loaded, in a local session. */
  loadedModel: string | null;
}

type WatchedSession = AliasedSession & { target: SessionTarget };

const READ_INTERVAL_MS = 3_000;
const READ_LIMIT_MS = 2_000;
/** The share of a window OpenCode keeps free. It doesn't say so anywhere, so this is a copy of its rule. */
const COMPACTION_RESERVE = 0.15;

/**
 * Keeps the figures of the sessions the item can show: the active ones, and the one a call runs in. The
 * item is drawn every second and never waits for the network, so it takes what is here.
 */
export class SessionFiguresReader {
  private readonly figures = new Map<string, SessionFigures>();
  private timer: ReturnType<typeof setInterval> | null = null;

  start(): void {
    this.timer ??= setInterval(() => void this.read(), READ_INTERVAL_MS);
    void this.read();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.figures.clear();
  }

  of(sessionId: string | null): SessionFigures | null {
    return (sessionId !== null && this.figures.get(sessionId)) || null;
  }

  private async read(): Promise<void> {
    const config = readRoutesConfig(openWorkspaceId());
    const serve = managedServe(config);
    if (serve === null) return;
    const sessions = watchedSessions();
    for (const id of this.figures.keys()) if (!sessions.some(({ sessionId }) => sessionId === id)) this.figures.delete(id);
    await Promise.all(sessions.map((session) => this.readOne(session, config, serve)));
  }

  private async readOne({ sessionId, instanceId, target }: WatchedSession, config: RoutesConfig | null, serve: OpenCodeServe): Promise<void> {
    const used = await readServeContextFill(serve, sessionId, READ_LIMIT_MS);
    // Without an answer the last figures stay, and nothing comes in once it's stopped.
    if (used === null || this.timer === null) return;
    const route = findRoute(config, instanceId, target);
    const window = route?.contextWindow ?? null;
    this.figures.set(sessionId, {
      used,
      window,
      autoCompactAt: window === null ? null : window - Math.floor(window * COMPACTION_RESERVE),
      loadedModel: route?.loadedModel ?? null,
    });
  }
}

function watchedSessions(): WatchedSession[] {
  const aliases = readAliases(openWorkspaceId());
  const active = (["opencode", "local"] as const).flatMap((target) => {
    const session = activeSession(aliases, target);
    return session === null ? [] : [{ ...session, target }];
  });
  const calledId = readOpenCodeBeat(openWorkspaceId())?.sessionId;
  const called = calledId ? sessionById(aliases, calledId) : null;
  return called === null || active.some(({ sessionId }) => sessionId === calledId) ? active : [...active, called];
}
