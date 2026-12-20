import { readFileSync } from "node:fs";
import type {
  OpenCodeRoutesConfigSnapshot,
  OpenCodeRoutesInstance,
} from "../../shared/bridge/openCodeRoutesConfigSnapshot";
import type { SessionTarget } from "../../shared/bridge/sessionAliases";
import { LAST_USED_PATH } from "../openCodeRoutesPaths";

/**
 * What the OpenCode Routes status-bar item shows beyond the shared
 * config and heartbeat readers: the last-used sidecar, the route the
 * widget displays, the bridge target that route maps to, and the
 * widget's token formatter. Readers are best-effort, so a malformed
 * sidecar never throws out of the 1Hz refresh.
 */

/** Last instance id with a successful dispatch this session. Null
 * otherwise. Drives display priority (the widget shows the most
 * recently used route, not necessarily the configured default). */
function readLastUsedInstanceId(): string | null {
  try {
    const raw = readFileSync(LAST_USED_PATH, "utf8");
    const parsed = JSON.parse(raw) as { instanceId?: unknown };
    return typeof parsed.instanceId === "string" && parsed.instanceId.length > 0
      ? parsed.instanceId
      : null;
  } catch {
    return null;
  }
}

/** Pick the instance the widget should currently render. Last-used
 * wins over the configured `activeInstanceId` for DISPLAY so the
 * widget reflects the most recent dispatch (e.g. user just ran Big
 * Pickle - widget shows Big Pickle even if their default routing is
 * local-llm). Routing decisions still consult `activeInstanceId` -
 * this only affects what label/stats render. */
export function activeInstanceFrom(
  snap: OpenCodeRoutesConfigSnapshot
): OpenCodeRoutesInstance | null {
  const lastUsedId = readLastUsedInstanceId();
  if (lastUsedId) {
    const lastUsed = snap.instances.find((i) => i.id === lastUsedId);
    if (lastUsed) return lastUsed;
  }
  const found = snap.instances.find((i) => i.id === snap.activeInstanceId);
  if (found) return found;
  return snap.instances[0] ?? null;
}

/** The bridge target a route belongs to, the bucket its sessions sit
 * under in the alias map. */
export function targetForInstance(instance: OpenCodeRoutesInstance): SessionTarget {
  return instance.kind === "local" ? "local" : "opencode";
}

/** Token formatter for the OpenCode Routes widget. Differs from
 * `shared/ui/tokenFormatters.formatTokens` in two ways:
 *   - sub-1k values render with locale thousand separators (e.g.
 *     "1,234") instead of bare integers
 *   - sub-10k values render with one decimal (`1.5k`) instead of
 *     rounded thousands (`2k`)
 * The Routes widget shows smaller token counts than the Claude /
 * Codex session-token widgets so the extra precision matters more
 * here. */
export function formatRouteTokens(n: number): string {
  if (n < 1000) return n.toLocaleString();
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}
