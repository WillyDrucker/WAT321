import {
  findRoutesInstance,
  type OpenCodeRoutesConfigSnapshot,
  type OpenCodeRoutesInstance,
} from "../../shared/bridge/openCodeRoutesConfigSnapshot";
import type { SessionTarget } from "../../shared/bridge/sessionAliases";

/**
 * Per-target configuration of the OpenCode / Local-LLM "Manage
 * Sessions" submenu, and the route a target resolves to. Rows are
 * built in `openCodeSessionsRows.ts`, the picker shell lives in
 * `openCodeSessionsPicker.ts`, and the session display name comes from
 * `shared/bridge/bridgeConfig.ts`.
 */

interface TargetConfig {
  title: string;
  instanceKind: "local" | "remote";
  emptyHint: string;
}

export const TARGET_CONFIGS: Record<SessionTarget, TargetConfig> = {
  opencode: {
    title: "Manage OpenCode",
    instanceKind: "remote",
    emptyHint: "No OpenCode sessions yet. The next prompt creates one.",
  },
  local: {
    title: "Manage Local LLM",
    instanceKind: "local",
    emptyHint:
      "No Local LLM sessions yet. The next prompt creates one (requires Local Endpoint set in WAT321 settings).",
  },
};

/** The route a target's next session is created on: the active route
 * when it matches the target's kind, else the first of that kind. */
export function pickInstanceForTarget(
  opencodeCfg: OpenCodeRoutesConfigSnapshot | null,
  target: SessionTarget
): OpenCodeRoutesInstance | null {
  return findRoutesInstance(opencodeCfg, null, TARGET_CONFIGS[target].instanceKind);
}
