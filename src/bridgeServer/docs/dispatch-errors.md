# WAT321 Bridge - Errors

Read this when a call returns something you do not understand. The rule
behind all of it: do not repeat a call unchanged. After "nothing was
sent" the same call fails the same way, and after a timeout the first
prompt is usually still running.

## "No reply from X within Ys"

For Codex, the message says which case it is.

- **The turn is still running**, or **queued behind another Codex turn**:
  the reply will land in the inbox. Tell the user, and call
  `wat321_bridge()` when they ask for it. Next time use a higher
  `timeout_sec` or `adaptive: true`.
- **It was withdrawn and nothing ran**: no VS Code window took it. The
  workspace has to be open there with Epic Handshake enabled. Tell the
  user, and send the prompt again once it is.

For OpenCode and the Local LLM the turn goes on in its session, often a
local model that is still loading. Read its reply later with an empty
`prompt` on the `session` the message names.

## "Adaptive wait aborted"

Codex showed no sign of life for two minutes. It may still finish, and
then its reply lands in the inbox. Tell the user. `wat321_bridge()` lists
what is still in flight.

## "A Codex dispatch is already in flight"

Another call waits for Codex in this workspace, so nothing was sent. Let
that turn end first. Its reply goes to the call that waits for it, or to
the inbox once nobody does.

## "adaptive is only supported for target='codex'"

Nothing was sent. Send the prompt without `adaptive`, and with
`timeout_sec` for a longer wait.

## "Target 'X' is not enabled", "Epic Handshake is paused", "needs a folder"

Something only the user can change: a setting, the pause on the status
bar, or a folder to open in VS Code. Tell them what the message says, and
do not change their settings yourself.

## "did not confirm the prompt"

The connection to OpenCode broke while the prompt was on its way, so it
may have arrived. Look for a reply with an empty `prompt` on that session
before you send it again.
