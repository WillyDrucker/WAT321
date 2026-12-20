import { resolveAskTarget } from "./askRouter.mjs";
import { anyTargetEnabled } from "./bridgeConfig.mjs";
import { dispatchBridgeDrain } from "./bridgeDrain.mjs";
import * as codexDispatch from "./codex/dispatch.mjs";
import { errorResult } from "./mcpResults.mjs";
import { dispatchFireAndForget } from "./nonCodexMailbox.mjs";
import * as openCodeDispatch from "./opencode/dispatch.mjs";
import { handleSession } from "./opencode/sessions.mjs";
import { decorateAskResult } from "./replyDecorator.mjs";
import { resolveWaitMode } from "./waitMode.mjs";

/**
 * Routes a tool call to its handler. `wat321_ask` goes through the
 * alias router and the wait-mode gate, `wat321_bridge` drains every
 * inbox, and `wat321_session` passes through to the opencode and local
 * session lifecycle. `signal` aborts when the caller cancels the call.
 */

export async function dispatchCall(name, args, enabled, signal) {
  if (name === "wat321_ask") return dispatchAsk(args, enabled, signal);

  if (name === "wat321_bridge") {
    if (!anyTargetEnabled(enabled)) {
      return errorResult(
        "wat321_bridge requires at least one backend to be enabled. Turn on Epic Handshake or OpenCode in WAT321 settings and reload."
      );
    }
    return dispatchBridgeDrain(args);
  }

  if (name === "wat321_session") {
    const target = typeof args?.target === "string" ? args.target : null;
    if (target === null) {
      return errorResult("wat321_session requires a 'target' argument.");
    }
    if (target === "codex") {
      return errorResult(
        "wat321_session does not apply to target=codex. The user manages Codex sessions from the Epic Handshake status bar menu."
      );
    }
    if (!enabled[target]) {
      return errorResult(
        `Target '${target}' is not enabled. Enable OpenCode (and a local endpoint for target=local) before managing sessions.`
      );
    }
    return handleSession(args);
  }

  return errorResult(`Unknown tool '${name}'.`);
}

async function dispatchAsk(args, enabled, signal) {
  const resolved = resolveAskTarget(args, enabled);
  if (resolved.error) return resolved.error;
  const target = resolved.target;
  // A tool schema Claude cached can outlive the setting that turned a
  // target off, so the gate is checked again after the router resolves.
  if (!enabled[target]) {
    return errorResult(
      `Target '${target}' is not enabled. Turn on the corresponding WAT321 setting (Epic Handshake for codex; OpenCode for opencode/local) and reload.`
    );
  }

  const wait = resolveWaitMode(args);
  if (wait.error) return errorResult(wait.error);
  // Adaptive needs the progress heartbeat only a Codex turn refreshes.
  // An explicit request for it elsewhere is refused. The sticky flag is
  // not, and such a call runs as a plain wait.
  if (args?.adaptive === true && target !== "codex") {
    return errorResult(
      `adaptive is only supported for target='codex'. The ${target} backend has no progress heartbeat for adaptive to extend against. Reissue the same prompt without the adaptive parameter and use timeout_sec if you need a longer fixed wait (this is not a dispatch failure, and nothing was sent to ${target}).`
    );
  }

  // Each handler reads the resolved target and route from its args.
  // `named_instance_id` is set only for a route the caller asked for.
  const forwardArgs = {
    ...args,
    target,
    ...(resolved.instance_id ? { instance_id: resolved.instance_id } : {}),
    named_instance_id: resolved.named ? resolved.instance_id : undefined,
  };

  if (target === "codex") {
    const reply = await codexDispatch.handleAsk(forwardArgs, wait.mode, signal);
    return decorateAskResult(reply, args, target);
  }
  // A fire-and-forget call is queued for the extension host, which
  // outlives this process. Any other wait runs inline, and so does an
  // empty prompt: that is a read of a session's last reply or a
  // mistake, and neither is a generation to queue.
  const hasPrompt = typeof args?.prompt === "string" && args.prompt.trim().length > 0;
  if (wait.mode === "fire-and-forget" && hasPrompt) {
    return dispatchFireAndForget(
      target,
      forwardArgs,
      openCodeDispatch.boundRouteNote(target, forwardArgs)
    );
  }
  const reply = await openCodeDispatch.handleAsk(forwardArgs, signal);
  return decorateAskResult(reply, args, target);
}
