# WAT321 Bridge - Routing

Read this when you are unsure whom a prompt goes to, or when the wait
mode surprises you. How a call waits is in `bridge://docs/dispatch`.

## Whom a prompt goes to

`alias` is a backend ("Codex", "OpenCode", "Local LLM") or the name of a
route in `bridge://instances`, such as "Big Pickle". Part of a name is
enough when only one matches.

Without an `alias` it goes to the route that answered last, then to the
one the user picked, then to Codex. So pass one whenever the user names
somebody.

## What each target can do

| Target | Fire-and-forget | Adaptive | Sessions |
|---|---|---|---|
| Codex | yes | yes | One per workspace. The user manages it from the status bar |
| OpenCode, with all its models | yes | no | `session: "S1"`, `"S2"` and so on |
| Local LLM | yes | no | `session: "S1"`, `"S2"` and so on |

## Sessions of OpenCode and the Local LLM

- Without a `session` a prompt goes to the active one, and without an
  active one it starts a new one.
- A session keeps the route it was made on. If you name another route,
  the session's own one answers, and the reply says so. For the other
  one, make a session on it with `wat321_session`.
- If OpenCode has dropped that route, the one the user picked takes over
  in the session, and the reply says that too.
- An empty `prompt` with a `session` reads back its last reply and costs
  no new turn.

## The wait mode on the status bar

The user picks Adaptive or Fire-and-Forget there, for this workspace and
for every target. It counts for each call that says nothing itself.

- Adaptive only means Codex. Calls to the others wait plainly.
- `fire_and_forget: true` and `adaptive: true` win over it.
- `false` on either one makes this one call a plain wait.

`bridge://status` shows what is picked and whether the bridge is paused.
