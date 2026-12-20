# WAT321 Bridge - Error recovery

Read this when a dispatch returns an error you don't immediately
understand. Each section names the error message, what caused it, and
how to recover without looping.

For wait-mode mechanics see `bridge://docs/dispatch`. For alias /
target / sticky-flag mechanics see `bridge://docs/dispatch/routing`.

## "adaptive is only supported for target='codex'"

You passed `adaptive: true` on an OpenCode or Local LLM call. Those
backends have no progress heartbeat for adaptive to extend against.

Recovery: nothing was sent, so send the prompt again without
`adaptive`, and with `timeout_sec` if you need a longer fixed wait.
Sending it again unchanged returns the same error.

## Sync timeout: "No reply from X within Ys"

The backend did not answer within `timeout_sec`. For Codex the message
says which case applies.

- "The turn is still running": the reply will land in the bridge inbox.
  Tell the user, and check `wat321_bridge()` when they ask for it. Do
  NOT send the prompt again, since a second copy queues behind the first
  and runs again. Next time pass a higher `timeout_sec` or
  `adaptive: true`.
- "queued behind another Codex turn": same as above. The prompt runs
  when the turn ahead of it ends.
- "it was withdrawn and nothing ran": no VS Code window started the
  prompt. The workspace has to be open in VS Code with Epic Handshake
  enabled. Tell the user, and send the prompt again once that is true.

For OpenCode and Local LLM the turn keeps running in its session, so
treat it as in flight, not failed. Usually a slow or cold-starting
Local LLM.
1. Do NOT re-send the prompt. A second copy lands in the same session
   behind the first.
2. Read the reply once it is there with an empty `prompt` on the same
   `session`. The error names the session, and the read costs no new
   generation.

## Adaptive abort (Codex, stale heartbeat)

When Codex stops emitting heartbeats during an adaptive wait, the MCP
tool aborts cleanly after ~120s (the stale threshold) and returns a
stale-heartbeat message in the tool response (NOT an inbox envelope).

Codex may still finish later. If it does, the reply lands in the bridge
inbox and is retrievable with `wat321_bridge()`. Surface the abort to
the user. Do NOT send the prompt again on your own: the turn may still
be running, and a second copy queues behind it. `wat321_bridge()` with
an empty inbox lists what is still in flight.

A wait that reaches its ceiling says the same three things a sync
timeout does (still running, queued, or withdrawn). Handle it the same
way.

## "A Codex dispatch is already in flight"

Another call is waiting on a Codex turn in this workspace, so nothing
was sent. Codex runs one turn at a time.

Recovery: wait for that turn. Do NOT retry in a loop. Its reply returns
to the call that is waiting on it, or lands in `wat321_bridge()` once
that wait has ended.

## "Target 'X' is not enabled"

The target is not turned on in WAT321 settings. The user has to enable
it via the Epic Handshake or OpenCode toggle and reload the window
before the tool can succeed.

Recovery: surface the message to the user verbatim. Do NOT attempt to
enable settings programmatically, since that takes the user's consent.

## "wat321_bridge: unknown action 'X'"

You passed an `action` field. The tool is single-purpose - it drains
the inbox - and takes no action.

Recovery: reissue without the action field.

## What NOT to do

- Do NOT read inbox files directly with Read or cat. Always use
  `wat321_bridge()`. Direct reads desync the bridge and the next
  consume double-injects the same reply.
- Do NOT repeat a call unchanged after a "nothing was sent" error. The
  dispatch did not occur, and the same call returns the same error. Fix
  what the message names, then send again.
- Do NOT answer a timeout or an abort by sending the same prompt again.
  The turn is usually still running, and the message says when it is
  not.
- Do NOT poll `wat321_ask` or `wat321_bridge` on a timer. The user
  controls cadence.
- Do NOT manually clear or move inbox files. The user has a Reset
  WAT321 command for that.

(For fire-and-forget specifically: do NOT say "still working", do NOT
offer to poll, do NOT call the tool again for the same prompt. The
FF return message explicitly says no wait was attempted - the
dispatch is complete from your perspective.)
