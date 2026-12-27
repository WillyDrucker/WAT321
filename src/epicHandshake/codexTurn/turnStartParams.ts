import { factsFrom } from "../../shared/providers/codex/models";
import type { AppServerClient } from "../appServer/appServerClient";
import type { TurnStartParams } from "../appServer/protocol";
import { freshModelListOf } from "../codexSettings/codexCatalogRefresh";
import { modelListOf } from "../codexSettings/codexModelList";
import { readCodexSandboxOverride } from "../codexSettings/codexSandboxOverride";
import { resolvePin } from "../codexSettings/codexSessionPin";
import { loadBridgeThreadRecord } from "../codexThread/threadRecord";
import type { EpicHandshakeLogger } from "../epicHandshakeLogger";

/**
 * What a turn is asked for with. Made anew each time, so a change in the menu holds from the next prompt on.
 * The app-server that runs the turn says what its models can do, and it's only waited for when the session
 * has no model or effort of its own.
 */
export async function buildTurnStartParams(args: {
  client: AppServerClient;
  threadId: string;
  prompt: string;
  workspacePath: string;
  wsHash: string;
  logger: EpicHandshakeLogger;
}): Promise<TurnStartParams> {
  const { client, threadId, prompt, workspacePath, wsHash, logger } = args;
  const record = loadBridgeThreadRecord(workspacePath);
  const needsList = record.model === null || record.effort === null;
  const list = needsList ? await freshModelListOf(client, logger) : modelListOf(client);
  const pin = resolvePin(record, factsFrom(list));
  return {
    threadId,
    input: [{ type: "text", text: prompt }],
    sandboxPolicy: {
      type: readCodexSandboxOverride(wsHash) === "full-access" ? "dangerFullAccess" : "readOnly",
    },
    // Nobody could answer a question in the middle of a turn.
    approvalPolicy: "never",
    model: pin.model,
    effort: pin.effort,
    serviceTier: pin.serviceTier,
  };
}
