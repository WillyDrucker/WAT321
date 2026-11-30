# WAT321 Bridge - Compact the Codex session

Read when the user asks you to compact the Codex session. Compacting is
not a prompt. Never send "compact" or "/compact" through `wat321_ask`,
since Codex would read it as a message to answer.

## Run this

```
{{COMPACT_COMMAND}}
```

Run it with your shell tool, in the foreground, with a timeout of 7
minutes (420000 ms). It asks the bridge in this workspace's VS Code
window to compact the active Codex session, waits for it, and prints
one line with the result. Tell the user what that line says.

The command above is already filled in for this workspace. Use it as
written rather than building the path or the id yourself.

## What a compact does

Codex replaces the session's history with its own summary. The session
keeps its number, its model, and its settings, and the next `wat321_ask`
to Codex continues on the summary. Nothing is removed from Codex's own
history.

The user can do the same from the status bar: Epic Handshake widget,
Manage Codex, Compact Codex Session.

## When nothing is compacted

The printed line says which of these happened, and the exit code is 1.

- No Codex session yet. One starts on the next `wat321_ask` to Codex,
  and a new session has nothing to compact.
- Epic Handshake is paused. The user resumes it from the status bar.
- Codex is busy. The request waits behind a running turn, and if the
  turn outlasts the wait the request is withdrawn. Try again once the
  reply to that turn has arrived.
- No VS Code window answered. This workspace has to be open in VS Code
  with Epic Handshake enabled.
- Codex reported an error. The line carries Codex's own message.

Do not retry in a loop. One more attempt after the cause is cleared is
enough.
