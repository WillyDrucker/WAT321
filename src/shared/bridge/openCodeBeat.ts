import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BridgeStage, BridgeWaitMode } from "../../engine/bridgeTypes";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { removeFile } from "../../engine/fs/remove";
import { numberIn, readJsonObject, textIn } from "../../engine/json";
import { TokenRate } from "../../engine/tokenRate";
import { deleteHeartbeat, retireHeartbeat, writeHeartbeat } from "../../engine/turnHeartbeat";
import { workspaceFolders } from "../../engine/wat321Paths";
import type { Route } from "./routesConfig";
import type { SessionTarget } from "./sessionAliases";

/**
 * A call to OpenCode or the local model as the status bar shows it: a small file, written again every few
 * seconds while the call runs. A workspace has one for all its calls, so the last one to start has it.
 */
export interface OpenCodeBeat {
  startedAtMs: number;
  alias: string;
  instanceId: string | null;
  /** Null until the call has its session. */
  sessionId: string | null;
  timeoutMs: number;
  tokens: number;
  tokensPerSec: number;
  waitMode: BridgeWaitMode;
}

const BEAT_INTERVAL_MS = 5_000;
/** Two beats missed, and some room for a slow disk. */
const STALE_MS = 15_000;
const CHARS_PER_TOKEN = 4;

function beatPath(workspaceId: string): string {
  return join(workspaceFolders(workspaceId).openCodeRoutes, "heartbeat.json");
}

/** The one of a call that's running, or null. */
export function readOpenCodeBeat(workspaceId: string): OpenCodeBeat | null {
  const path = beatPath(workspaceId);
  try {
    // The status bar asks on every frame, so the file is only read while there's a call.
    if (Date.now() - statSync(path).mtimeMs >= STALE_MS) return null;
  } catch {
    return null;
  }
  const file = readJsonObject(path);
  const startedAtMs = Date.parse(textIn(file, "startedAt") ?? "");
  if (file === null || !Number.isFinite(startedAtMs)) return null;
  const { waitMode } = file;
  return {
    startedAtMs,
    alias: textIn(file, "alias") ?? "",
    instanceId: textIn(file, "instanceId"),
    sessionId: textIn(file, "sessionId"),
    timeoutMs: numberIn(file, "timeoutMs") ?? 0,
    tokens: numberIn(file, "tokens") ?? 0,
    tokensPerSec: numberIn(file, "tokensPerSec") ?? 0,
    waitMode: waitMode === "adaptive" || waitMode === "fire-and-forget" ? waitMode : "standard",
  };
}

interface ShownCall {
  workspaceId: string;
  /** Names the call, in both of its files. */
  id: string;
  target: SessionTarget;
  /** What the model is called until the call has its route. */
  name: string;
  waitMode: BridgeWaitMode;
  timeoutMs: number;
}

/** Shows a call on the status bar for as long as it runs: its stage on the bridge's item, and its route,
 * time and tokens on OpenCode's. */
export class OpenCodeCallDisplay {
  private readonly startedAt = Date.now();
  private readonly timer = setInterval(() => this.beat(), BEAT_INTERVAL_MS);
  private readonly rate = new TokenRate();
  private stage: BridgeStage = "dispatched";
  private sessionId: string | null = null;
  private route: Route | null = null;
  private tokens = 0;
  private tokensPerSec = 0;

  constructor(private readonly call: ShownCall) {
    this.beat();
  }

  /** The route that answers, which can be another one than the caller named. */
  get name(): string {
    return this.route?.alias ?? this.call.name;
  }

  showSession(sessionId: string, route: Route | null): void {
    this.sessionId = sessionId;
    this.route = route;
    this.beat();
  }

  showStage(stage: BridgeStage): void {
    if (stage === this.stage) return;
    this.stage = stage;
    this.beatStage();
  }

  showText(chars: number): void {
    this.tokens = Math.round(chars / CHARS_PER_TOKEN);
    this.tokensPerSec = Math.round(this.rate.add(this.call.id, Date.now(), this.tokens) ?? 0);
    this.stage = "working";
    this.beat();
  }

  /** The status bar plays the way back only from a heartbeat it has read at `complete`, so that one stays
   * for a while. The route that answered is the one it goes on showing. */
  end(isAnswered: boolean): void {
    clearInterval(this.timer);
    const { workspaceId, id } = this.call;
    if (isAnswered) {
      this.showStage("complete");
      retireHeartbeat(id);
      if (this.route !== null) writeLastRoute(workspaceId, this.route);
    } else {
      deleteHeartbeat(id);
    }
    // A call that started later has the file by now, and keeps it.
    if (textIn(readJsonObject(beatPath(workspaceId)), "requestId") === id) removeFile(beatPath(workspaceId));
  }

  private beat(): void {
    this.beatStage();
    const { workspaceId, id, waitMode, timeoutMs } = this.call;
    write(workspaceId, beatPath(workspaceId), {
      phase: "calling",
      requestId: id,
      startedAt: new Date(this.startedAt).toISOString(),
      alias: this.name,
      instanceId: this.route?.id ?? null,
      sessionId: this.sessionId,
      dataRetention: this.route?.dataRetention ?? null,
      model: this.route?.model ?? "",
      timeoutMs,
      tokens: this.tokens,
      tokensPerSec: this.tokensPerSec,
      waitMode,
    });
  }

  private beatStage(): void {
    writeHeartbeat({
      dispatchId: this.call.id,
      target: this.call.target,
      workspaceHash: this.call.workspaceId,
      stage: this.stage,
      activeTool: null,
      lastProgressAt: Date.now(),
      turnStartedAt: this.startedAt,
      waitMode: this.call.waitMode,
    });
  }
}

/** The route that answered last. The status bar shows it, and a prompt that names none goes there. */
export function readLastRouteId(workspaceId: string): string | null {
  return textIn(readJsonObject(lastRoutePath(workspaceId)), "instanceId");
}

function writeLastRoute(workspaceId: string, { id, alias, dataRetention, model }: Route): void {
  write(workspaceId, lastRoutePath(workspaceId), { instanceId: id, alias, dataRetention, model, at: new Date().toISOString() });
}

export function forgetLastRoute(workspaceId: string): void {
  removeFile(lastRoutePath(workspaceId));
}

function lastRoutePath(workspaceId: string): string {
  return join(workspaceFolders(workspaceId).openCodeRoutes, "last-used.json");
}

function write(workspaceId: string, path: string, value: object): void {
  try {
    mkdirSync(workspaceFolders(workspaceId).openCodeRoutes, { recursive: true });
  } catch {
    return;
  }
  writeFileAtomic(path, `${JSON.stringify(value)}\n`);
}
