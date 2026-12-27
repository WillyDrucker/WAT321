# WAT321 Bridge - Compact the Codex session

Read when the user asks you to compact the Codex session. Compacting is
not a prompt. Codex would read "compact" or "/compact" as a message and
answer it.

## Run this

```
{{COMPACT_COMMAND}}
```

Run it with your shell tool as it stands, in the foreground, with a
timeout of 7 minutes (420000 ms). It asks this workspace's VS Code window
to compact the active Codex session, and prints one line that says how it
went. Tell the user what it says.

## What it does

Codex puts its own summary in place of the session's history. The session
keeps its number, model and settings, and your next `wat321_ask` to Codex
goes on from the summary. The user can do the same from the status bar:
Epic Handshake, Manage Codex, Compact Codex Session.

## When nothing is compacted

The line says why, and the exit code is 1:

- There is no Codex session yet, or it is still empty.
- The bridge is paused. The user resumes it from the status bar.
- Codex was busy the whole time, so the request was withdrawn. Try again
  once that turn is over.
- No VS Code window has this workspace open with Epic Handshake enabled.
- Codex reported an error, which the line repeats.

Try once more after the cause is gone, not in a loop.
