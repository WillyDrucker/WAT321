import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ProviderKey } from "../../engine/contracts";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import { releaseClaim, tryAcquireClaim } from "../../engine/fs/claimFile";
import { numberIn, readJsonObject } from "../../engine/json";
import type { ServiceState } from "../../engine/serviceTypes";
import { WAT321_ROOT } from "../../engine/wat321Paths";
import { CLAIM_TTL_MS } from "./pollingTimings";
import { parseServiceState, sharedForMs } from "./serviceStateRules";

/** How long a window goes by what it read last. */
const READ_EVERY_MS = 15_000;

export interface SharedState<TData> {
  timestamp: number;
  state: ServiceState<TData>;
}

/** The file's name in `~/.wat321`, which Reset WAT321 also goes by. */
export function sharedUsageFile(provider: ProviderKey): string {
  return `${provider}-usage.cache.json`;
}

/** A provider's usage as all windows share it: one of them asks, and the others read its answer from a file. */
export class SharedUsage<TData> {
  private readonly path: string;
  private readonly claimPath: string;
  private last: SharedState<TData> | null = null;
  private readAt = 0;

  constructor(
    provider: ProviderKey,
    private readonly parsePayload: (data: unknown) => TData | null
  ) {
    this.path = join(WAT321_ROOT, sharedUsageFile(provider));
    this.claimPath = join(WAT321_ROOT, `${provider}-usage.claim`);
  }

  read(): SharedState<TData> | null {
    const now = Date.now();
    if (this.last !== null && now - this.readAt < READ_EVERY_MS) return this.last;
    this.readAt = now;
    return (this.last = this.readFile(now));
  }

  /** Straight from the file. */
  readAgain(): SharedState<TData> | null {
    this.readAt = 0;
    return this.read();
  }

  write(state: ServiceState<TData>): void {
    try {
      mkdirSync(WAT321_ROOT, { recursive: true });
    } catch {
      return;
    }
    writeFileAtomic(this.path, JSON.stringify({ timestamp: Date.now(), state }));
    this.readAt = 0;
  }

  /** True when this window is the one to ask now. */
  tryClaim(): boolean {
    return tryAcquireClaim(this.claimPath, CLAIM_TTL_MS) !== null;
  }

  releaseClaim(): void {
    releaseClaim(this.claimPath);
  }

  private readFile(now: number): SharedState<TData> | null {
    const file = readJsonObject(this.path);
    const timestamp = numberIn(file, "timestamp");
    // One from the future would count forever.
    if (file === null || timestamp === null || timestamp > now) return null;
    const state = parseServiceState(file.state, this.parsePayload);
    return state === null ? null : { timestamp, state };
  }
}

export function isFresh({ timestamp, state }: SharedState<unknown>): boolean {
  return Date.now() - timestamp < sharedForMs(state);
}
