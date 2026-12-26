# WAT321

Purpose: Where every session starts. What this project is, what to read first, and what holds only here.

WAT321 (Willy's AI Tools) is a public VS Code extension. It shows Claude and Codex usage and session tokens on the status bar. With its bridge, Epic Handshake, a Claude session can ask Codex, OpenCode or a local model.

## Start

- Read AIDOCS/WAT321_SESSION.md for where things stand, and AIDOCS/WAT321_MEMORY.md for how it works.
- Run node AIDOCS/tools/engine.mjs context. It shows what was said since the notes were last updated.
- The other notes are in AIDOCS, and longer documents in WDDOCS. Open one when you need it.
- Each skill, such as /321-Update, is a folder in .claude/skills, and /321 lists them. If one is typed another way, start the one that's meant. If it doesn't start by itself, open the SKILL.md in its folder and follow it.
- In a clone from GitHub these folders are missing, since they stay on Will's PC. Start there with README.md and the comment at the top of each file.

## Permissions

- You have full access, so don't ask before ordinary work. Only commits, pushes, releases and live data wait for the user's yes.

## Rules

- The shared rules are in .claude/rules/321_STD, and this project's own are next to that folder. Claude loads them by itself, any other AI reads them first.
- If AGENTS.md or one of this project's own rules disagrees with a shared rule, follow the project's.

## Only here

- The repository is public. Never add AIDOCS, WDDOCS, TEMP or a rule with git add -f, and keep private names, paths and keys out of what ships.
- Try a change to the bridge in the test instance, after npm run package. F5 runs the old bridge.
- The extension and the bridge's server can't import each other, so some files exist twice. AIDOCS/WAT321_DEV-AUDIT.md lists them. Change both.
- Never rename a command id, a setting, a status-bar id or a folder in ~/.wat321. Users' own settings hang on them.
