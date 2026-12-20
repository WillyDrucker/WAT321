import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ProviderKey } from "../../engine/contracts";
import { writeFileAtomic } from "../../engine/fs/atomicWrite";
import type { ServiceState } from "../../engine/serviceTypes";
import { clientStateDir } from "../../engine/wat321Paths";

/**
 * The last good usage payload of each provider, one file per provider in
 * this window's state folder, so the bars survive a restart or a long
 * outage. The usage service saves and clears it as its state changes,
 * and a usage bar reads it on construction. A file of another schema
 * version, or one the provider's payload rule refuses, is ignored.
 */

const SNAPSHOT_VERSION = 1;

/** history: an earlier build kept both providers in this one file,
 * which a second window could rewrite with the other provider's new
 * payload gone. It is never read, and goes on the next save. */
const COMBINED_SNAPSHOT_FILENAME = "usage-snapshot.json";

interface SnapshotFile {
  version: number;
  payload: unknown;
  fetchedAt: number;
}

function snapshotPath(provider: ProviderKey): string {
  return join(clientStateDir(), `usage-snapshot.${provider}.json`);
}

function readSnapshotFile(provider: ProviderKey): SnapshotFile | null {
  try {
    const parsed = JSON.parse(readFileSync(snapshotPath(provider), "utf8")) as Partial<SnapshotFile>;
    if (parsed?.version !== SNAPSHOT_VERSION) return null;
    if (typeof parsed.fetchedAt !== "number" || !Number.isFinite(parsed.fetchedAt)) return null;
    return parsed as SnapshotFile;
  } catch {
    return null;
  }
}

/** A provider's saved payload and when it was fetched, or null when
 * nothing usable is on disk. A snapshot with no believable fetch time is
 * refused, so no tooltip dates it to now. */
export function loadSnapshot<TData>(
  provider: ProviderKey,
  parsePayload: (data: unknown) => TData | null
): { data: TData; fetchedAt: number } | null {
  const file = readSnapshotFile(provider);
  if (file === null || file.fetchedAt > Date.now()) return null;
  const data = parsePayload(file.payload);
  return data === null ? null : { data, fetchedAt: file.fetchedAt };
}

/** Saves a payload unless the file holds it or a newer one, so a second
 * window replaying an older state cannot write over a newer one. A file
 * dated past now, after the clock went back, no load accepts, so it is
 * replaced. Best-effort: a failed write never holds up a render. */
function saveSnapshot(provider: ProviderKey, payload: unknown, fetchedAt: number): void {
  const onDisk = readSnapshotFile(provider);
  if (onDisk !== null && onDisk.fetchedAt >= fetchedAt && onDisk.fetchedAt <= Date.now()) return;
  try {
    mkdirSync(clientStateDir(), { recursive: true });
    rmSync(join(clientStateDir(), COMBINED_SNAPSHOT_FILENAME), { force: true });
  } catch {
    return;
  }
  writeFileAtomic(snapshotPath(provider), JSON.stringify({ version: SNAPSHOT_VERSION, payload, fetchedAt }));
}

/** Keeps a provider's snapshot in step with its state: an ok payload is
 * saved, and a state after which a different account may follow removes
 * the file. Any other state leaves it, so an outage keeps the bars. */
export function persistUsageSnapshot(provider: ProviderKey, state: ServiceState<unknown>): void {
  if (state.status === "ok") {
    saveSnapshot(provider, state.data, state.fetchedAt);
  } else if (state.status === "not-connected" || state.status === "no-auth") {
    try {
      rmSync(snapshotPath(provider), { force: true });
    } catch {
      // best-effort
    }
  }
}
