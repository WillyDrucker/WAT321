# WAT321 Bridge - Inbox

Read once per session, before you call `wat321_bridge`.

## What lands there

Replies nobody was waiting for any more.

- From Codex after fire-and-forget, after a wait that ran out, and after
  a call the user cancelled.
- From OpenCode and the Local LLM only after fire-and-forget. A reply to
  a call that stopped waiting stays in its session. Read it with an empty
  `prompt` on that `session`.

Each workspace has an inbox of its own. A reply stays for a day, and one
that was collected is gone from it.

## Collecting

- `wat321_bridge()` hands over every reply, whichever backend it is from.
  Each one names its sender and the id of the prompt it answers.
- `wat321_bridge({reply_id: "..."})` hands over one. The id is the
  dispatch id a fire-and-forget call returned, or an id from the pages
  below.
- With nothing to collect it lists what is still in flight and whether
  anything looks stuck. Tell the user that, and do not guess.

Call it when the user asks for a reply, not on a timer.

The next `wat321_ask` to Codex brings along the Codex replies that are
still there. OpenCode's and the Local LLM's do not come along.

## Looking without collecting

`bridge://inbox/codex`, `bridge://inbox/opencode` and
`bridge://inbox/local` show what is there and how each reply begins.
Nothing is taken out.

## Never read the files yourself

A reply counts as pending for as long as its file is there. If you read
it with your own tools it stays, and you get it a second time later.

## When something restarts

- A new Claude session loses nothing that is in the inbox or on its way
  there. Those prompts run in VS Code, and their replies wait on disk.
- When VS Code closes, the running turn is over. A reply in the inbox says
  so. Some of the work may be done, so look before you send the prompt
  again.
