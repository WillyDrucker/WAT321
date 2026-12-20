import { readCodexSandboxOverride } from "../codexSettings/codexSandboxOverride";
import { readDispatchPin } from "../codexSettings/codexSessionSettings";
import { readSessionServiceTier } from "../codexSettings/codexSessionSpeed";
import type { Envelope } from "./envelope";
import type { TurnStartParams } from "../appServer/protocol";

/**
 * The `turn/start` request body, rebuilt on every turn so a settings
 * change applies to the next prompt with no thread reset. Sandbox
 * belongs to the workspace, and model, effort, and speed to the
 * session. Approval stays `never`: the bridge has no way to relay an
 * approval prompt mid-turn.
 *
 * Sending the model every turn is what makes the pin hold. A thread
 * resumed cold reports the config.toml model, so without it a resumed
 * session would run a machine-wide preference, not the user's choice.
 * With no pin and no live catalog the model goes out null and Codex
 * chooses, since the cache file's guess may describe another binary.
 */
export function buildTurnStartParams(
  threadId: string,
  env: Envelope,
  workspacePath: string,
  wsHash: string
): TurnStartParams {
  const sandboxPolicy =
    readCodexSandboxOverride(wsHash) === "full-access"
      ? ({ type: "dangerFullAccess" } as const)
      : ({ type: "readOnly" } as const);
  const pin = readDispatchPin(workspacePath);
  return {
    threadId,
    input: [{ type: "text", text: env.body }],
    sandboxPolicy,
    approvalPolicy: "never",
    model: pin.model,
    effort: pin.effort,
    serviceTier: readSessionServiceTier(workspacePath, pin.model),
  };
}
