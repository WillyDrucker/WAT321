# WAT321 Bridge - Dispatch (core)

Read once per session, before your first `wat321_ask`. It covers how a
call waits and how you get replies back.

Read the others when you need them:
- `bridge://docs/dispatch/routing`: whom a prompt goes to, sessions, and
  what the status bar picks for you.
- `bridge://docs/dispatch/errors`: what an error means and what to do.
- `bridge://docs/inbox`: collecting replies.
- `bridge://docs/codex/compact`: compacting the Codex session. That is a
  command you run, not a prompt you send.

## Use the bridge, not the CLI

Reach these models through `wat321_ask`, never through a `codex` or
`opencode` command of your own. The bridge keeps the session, the
sandbox and the replies together, and a call beside it is lost to all
three. If the tool is not loaded, load it via tool search.

## How a call waits

- **Plain**, the base mode: it waits until the reply is there or
  `timeout_sec` is over (default 120).
- **`fire_and_forget: true`**: it returns at once, and the reply lands in
  the bridge inbox. Return control to the user. Do not say "still
  working", do not offer to poll, and do not send the prompt again.
- **`adaptive: true`**, Codex only: it waits for as long as Codex shows
  signs of life, and gives up about two minutes after the last one.
  `timeout_sec` is then the longest it may take (default 10 minutes, at
  most 30). Better than a long plain wait.

Pass one of the two flags or none, never both. Name no mode unless the
user did, since the status bar already holds what they picked. Send a
prompt with `fire_and_forget` on your own only when it plainly takes long
and the user is busy with something else.

## What to know about Codex

- It works in the same folder as you. Do not both write there at once.
  Let its turn end before you go on with the same files.
- It runs one turn at a time per workspace. While one is waited for, a
  second prompt is refused and nothing is sent.
- A wait that ends without a reply says where the prompt stands: still
  running, queued behind another turn, or withdrawn because no VS Code
  window started it. Only the last one calls for sending it again.
- The user can set a session to Persistent effort. Codex then works on a
  prompt for hours if it has to. Your wait still ends as usual, and the
  reply lands in the inbox. Tell the user that and stop.
- Two empty replies in a row usually mean that Codex is out of tokens.
  Tell the user, and do not ask a third time.

## Getting replies

Collect them with `wat321_bridge()`. Never read inbox files yourself: a
reply you only read stays there, and then comes a second time.

## Examples

- "Ask Codex": `alias: "Codex"`.
- "Ask Big Pickle": `alias: "Big Pickle"`, an OpenCode model.
- "Ask Codex, but don't wait": `alias: "Codex", fire_and_forget: true`.
- "This will take Codex a while": `alias: "Codex", adaptive: true`.
- "Is the reply there yet?": `wat321_bridge()`.
