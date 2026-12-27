import { randomUUID } from "node:crypto";
import type { BridgeWaitMode } from "../../engine/bridgeTypes";
import { textIn, type JsonObject } from "../../engine/json";
import { raiseReturningFlag } from "../../engine/mailbox/returningFlag";
import { sendPrompt } from "../../engine/mailbox/sentPrompts";
import { isBridgePaused } from "../../shared/bridge/bridgeFlags";
import { askOpenCode, NO_SERVER, routeNote } from "../../shared/bridge/openCodeCall";
import { managedServe, readRoutesConfig } from "../../shared/bridge/routesConfig";
import { readAliases, sessionNamed, type SessionTarget } from "../../shared/bridge/sessionAliases";
import { isServeSessionActive, readLatestReply } from "../../shared/providers/opencode/serveSessions";
import type { AskTarget } from "../askTarget";
import { PAUSED } from "../codex/askCodex";
import { detachedReceipt } from "../detachedReceipt";
import { failed, type ToolResult } from "../toolResult";
import { timeLimitMs } from "../waiting";
import { HAS_FOLDER, NEEDS_FOLDER, WORKSPACE_ID, WORKSPACE_PATH } from "../workspace";

/** A question to OpenCode or the local model. It always runs in a session, so the model knows what was said
 * before. An empty one with a session reads back that session's last reply. */

const PREVIEW_LENGTH = 200;

export async function askRoute(
  target: SessionTarget,
  args: JsonObject,
  { routeId, isNamed }: AskTarget,
  waitMode: BridgeWaitMode,
  signal: AbortSignal
): Promise<ToolResult> {
  const prompt = textIn(args, "prompt") ?? "";
  const session = textIn(args, "session");
  if (prompt.trim() === "") {
    if (session !== null) return readBack(target, session);
    return failed(
      `Expected a non-empty 'prompt' argument for target=${target}. (Empty prompt is only valid with session=<alias> for retrieving the latest reply.)`
    );
  }
  if (isBridgePaused(WORKSPACE_ID)) return { body: PAUSED };

  const id = randomUUID();
  const config = readRoutesConfig(WORKSPACE_ID);
  const call = { workspaceId: WORKSPACE_ID, id, target, prompt, session, routeId, namedRouteId: isNamed ? routeId : null };
  if (waitMode !== "fire-and-forget") {
    // There's no adaptive wait here, so what the user picked for Codex is a plain one.
    const answer = await askOpenCode({ ...call, waitMode: "standard", timeoutMs: timeLimitMs(args), signal }, config);
    if (!answer.error) raiseReturningFlag(WORKSPACE_ID);
    return answer;
  }
  if (!HAS_FOLDER) return failed(NEEDS_FOLDER);
  const alias = textIn(args, "alias") ?? target;
  const isSent = sendPrompt(WORKSPACE_ID, {
    id,
    kind: "outbound",
    target,
    createdAt: new Date().toISOString(),
    body: prompt,
    workspacePath: WORKSPACE_PATH,
    alias,
    waitMode,
    sessionAlias: session ?? undefined,
    instanceId: routeId ?? undefined,
    promptPreview: prompt.replace(/\s+/g, " ").slice(0, PREVIEW_LENGTH),
  });
  if (!isSent) return failed("The bridge could not write to its folder, ~/.wat321, so nothing was sent and no reply will come.");
  const note = routeNote(call, config);
  return { body: [detachedReceipt(alias, id), ...(note === null ? [] : [note])].join("\n\n") };
}

async function readBack(target: SessionTarget, alias: string): Promise<ToolResult> {
  const session = sessionNamed(readAliases(WORKSPACE_ID), target, alias);
  if (session === null) return failed(`Session alias '${alias}' not found for target=${target}.`);
  const config = readRoutesConfig(WORKSPACE_ID);
  const serve = managedServe(config);
  if (serve === null) return failed(config?.openCodeServerIssue || NO_SERVER);
  const active = await isServeSessionActive(serve, session.sessionId, {});
  if (active.ok && active.data) {
    return { body: `Session ${alias} is still at work on a prompt, so its reply is not there yet. Read it the same way later, when the user asks for it.` };
  }
  const reply = await readLatestReply(serve, session.sessionId);
  if (!reply.ok) return failed(`Could not read session ${alias}: ${reply.error}`);
  return { body: reply.data ?? `Session ${alias} has no reply yet.` };
}
