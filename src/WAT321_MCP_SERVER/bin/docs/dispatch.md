# WAT321 Bridge - Dispatch (core)

Read once per session before your first `wat321_ask`. Covers what the
tool does, the three wait modes, and the inbox-retrieval contract.

Sibling docs cover the rest:
- `bridge://docs/dispatch/routing` - alias resolution, target capability
  matrix, sticky wait mode mechanics. Read when you need to figure out
  WHO to dispatch to or how mode flags interact with the status bar.
- `bridge://docs/dispatch/errors` - error patterns and recovery. Read
  when a dispatch returns an error you don't immediately understand.
- `bridge://docs/dispatch/judgement` - optional. When the user didn't
  specify a wait mode and you're weighing whether to override sticky
  Adaptive with explicit `fire_and_forget: true` on your own read of
  intent. Skip unless that case comes up.
- `bridge://docs/codex/compact` - read when the user asks you to compact
  the Codex session. That is a command you run, not a prompt you send.

## What the bridge does

Routes a Claude-side prompt to an AI tool (Codex, OpenCode-aliased
models, Local LLM) running outside this session, then returns either
the reply (sync / adaptive) or a dispatch confirmation (fire-and-forget,
with the reply landing in the bridge inbox).

## Use the bridge, not the raw CLI

Always reach these models through `wat321_ask`, never a raw `codex` or
`opencode` CLI call. The bridge owns session sync, sandbox (read-only vs
full) enforcement, and reply delivery to your inbox. A raw CLI call
bypasses all of that, runs untracked, and its reply never reaches this
session. If `wat321_ask` is not loaded yet, load it via tool search
rather than falling back to a CLI.

## Wait modes

Three modes. The mode applies to all three targets equally - Codex,
OpenCode, and Local LLM all support sync and fire-and-forget. Adaptive
is Codex-only because it relies on Codex's progress heartbeats.

### Sync (base mode)

Blocks until the backend replies or `timeout_sec` elapses (default
120s). Reply returns in the tool response. Active when no sticky wait
mode is set and no `fire_and_forget` / `adaptive` arg is passed.

### Fire-and-forget (`fire_and_forget: true`)

Returns immediately after dispatching. The backend works on its own
schedule and the reply lands in the bridge inbox when it finishes.
Retrieve it with `wat321_bridge()` or (for Codex) rely on the
auto-preamble on the next `wat321_ask` to Codex.

After firing FF: return control to the user. Do NOT say "still working",
do NOT offer to poll, do NOT call wat321_ask again for this prompt. The
return message says "no wait attempted, not a timeout" - that is true
and load-bearing.

### Adaptive (`adaptive: true`, Codex only)

Extends the wait while Codex keeps emitting progress heartbeats. Aborts
cleanly when heartbeats stop for ~120s (the stale threshold). Better
than a flat long `timeout_sec` because it returns fast when Codex is
genuinely done OR hung, vs sitting on a 30-min timer. `timeout_sec`
becomes the hard ceiling under adaptive (default 10 min, max 30 min).

### Persistent effort (a Codex session setting, not a wait mode)

The user can set a Codex session to Persistent effort from the status
bar. Codex then works on one prompt for as long as it needs, which can
be hours, and sleeps between checks. Your wait still returns at its
usual ceiling while Codex carries on, and the reply lands in the bridge
inbox when it finishes. Tell the user that and stop: do not re-send the
prompt, since a second copy queues behind the first and runs again.

## Mutual exclusion

`fire_and_forget: true` and `adaptive: true` together is rejected. Pick
one or neither.

## One Codex turn at a time

Codex runs one turn at a time per workspace. While a wait on Codex is in
flight, a second `wat321_ask` to Codex is refused with a note saying so,
and nothing is sent. Wait for the first turn rather than sending again.

A wait that ends without a reply says which of three things happened:
the turn is still running, the prompt is queued behind another turn, or
no VS Code window started it and it was withdrawn. Only the last one
calls for sending the prompt again.

## Retrieval contract

The bridge tracks "pending" via file presence in the inbox directories.
Always use `wat321_bridge()` to drain replies - never read inbox files
directly with Read or cat. A direct read leaves the file in place, so
the next dispatch sees it as still pending and the auto-preamble (Codex)
or the next consume call injects the same content a second time. The
bridge looks broken to the user.

For a deeper walkthrough of consume semantics, see `bridge://docs/inbox`.

## Quick reference

- "Ask Codex" -> `alias: "Codex"`. Omit the mode unless the user asked
  for fire-and-forget or adaptive.
- "Ask Big Pickle" -> `alias: "Big Pickle"` (OpenCode-aliased target).
- "Fire-and-forget Codex" -> `alias: "Codex", fire_and_forget: true`.
- "Fire-and-forget Big Pickle" -> `alias: "Big Pickle", fire_and_forget: true`.
- "Wait longer, Codex is doing heavy work" -> `adaptive: true`.
- "Check if a reply landed yet" -> `wat321_bridge()`.
- "Compact the Codex session" -> not a `wat321_ask`. Read
  `bridge://docs/codex/compact` and run the command it gives.
