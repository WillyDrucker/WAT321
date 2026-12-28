# WAT321 - Willy's AI Tools

### *Does manually refreshing AI usage limits give you anxiety?*

<img src="images/screenshots/AI_USAGE_LIMITS.png" alt="AI usage limits" width="50%">

## Now you can live in fear in real-time!

![Hero](images/screenshots/HERO_SHOT.png)

Claude and Codex usage bars built right into your IDE.

WAT321 ships with **six read-only widgets** - three for Claude, three for Codex - all enabled out of the box. They only read your existing CLI files and ask each provider for your own usage numbers. They never modify anything.

- 4 usage limit progress bars
- 2 real-time session token status bars
- System notifications when a response finishes
- Heatmap for progress bars
- Epic Handshake - ask Codex, OpenCode and Local LLM requests from Claude using natural language!
- Available on the VS Marketplace, Open VSX Registry, and as a direct `.vsix` download

*WAT321 is an independent project. It isn't made by or connected with Anthropic or OpenAI.*

---

## What's Included

### Claude Usage

Live progress bars showing your 5-hour session utilization and weekly limits. When your plan has no 5-hour limit, the weekly bar shows on its own. When a model has a weekly limit of its own, such as Fable, the tooltip shows that one too.

<p>
<img src="images/screenshots/CLAUDE_USAGE_TOOLTIP_HOVER.png" alt="Claude usage tooltip" width="190"><br>
<img src="images/screenshots/CLAUDE_USAGE.png" alt="Claude usage bars" width="549">
</p>

### Claude Session Tokens

Real-time token count for your active Claude Code session so you can see where you stand without running any commands. It follows the session you last typed in, with VS Code and terminal sessions ahead of Claude Desktop. Tooltip has the detailed breakdown.

<p>
<img src="images/screenshots/CLAUDE_SESSION_TOKENS.png" alt="Claude session tokens"><br>
<img src="images/screenshots/CLAUDE_SESSION_TOKENS_BUSY.png" alt="Claude session tokens busy state">
</p>

### Codex Usage

Same concept, **green** bars for Codex. Shows **remaining** capacity - the bars deplete as you use more. Each bar is named for its own limit, so a plan with a single 30-day limit shows one bar called `30d`. When Codex reports no limit at all, you see `--`.

<p>
<img src="images/screenshots/CODEX_USAGE_TOOLTIP_HOVER.png" alt="Codex usage tooltip" width="208"><br>
<img src="images/screenshots/CODEX_USAGE.png" alt="Codex usage bars" width="560">
</p>

### Codex Session Tokens

Real-time token count for your active Codex session. Same layout and activity indicator as Claude session tokens.

![Codex session tokens](images/screenshots/CODEX_SESSION_TOKENS.png)

### Notifications

Get notified when Claude or Codex finishes a response. Works on Windows, Linux, and macOS.

<img src="images/screenshots/NOTIFICATION_TOAST.png" alt="Notification toast" width="364">

### Epic Handshake *(opt-in)*

<img src="images/screenshots/EPIC_HANDSHAKE_STATUS_BAR.png" alt="Epic Handshake status bar" width="140">

Lets you say things like *"Ask Codex to review this..."*, *"Have Big Pickle take a swing at this"* (one of OpenCode's free models), or *"Find out what the local LLM thinks of..."* using natural language in any Claude session. The bridge picks the right backend by its name, sends the prompt, and the reply lands in the conversation alongside Claude's own answer - no Claude tokens consumed for the other model's work.

**To set it up,** turn on **Enable Epic Handshake** in the settings. It needs at least one of these:

- **Codex** - the Codex CLI or the ChatGPT extension, signed in.
- **OpenCode** - the OpenCode CLI, version 2 or newer, from https://opencode.ai. Turn on **Enable OpenCode** as well. Its free models work without an account. For others, use your OpenCode sign-in or run **WAT321: OpenCode Routes - Set OpenCode API Key**.
- **A local LLM** - it runs through OpenCode, so you need that too. Then set **Local Endpoint** to your server, such as `http://127.0.0.1:8080`.

The model you name is the one a new session starts on, and a running session keeps its own. You can also have Claude send a prompt without waiting for it. The reply is then kept for you, and Claude fetches it when you ask, or you pick it in the Epic Handshake menu.

---

## Installation

### From the VS Code Marketplace or Open VSX Registry

1. Open VS Code (or a fork like VSCodium, Cursor, Windsurf, Gitpod - these pull from Open VSX)
2. Go to Extensions (`Ctrl+Shift+X` / `Cmd+Shift+X`)
3. Search **"WAT321"**
4. Click **Install**

### From a .vsix file
1. `Ctrl+Shift+P` / `Cmd+Shift+P` then **Extensions: Install from VSIX**
2. Select the `.vsix` file
3. Reload window

**Where to find the files:**
- **VS Marketplace** - https://marketplace.visualstudio.com/publishers/WillyDrucker
- **Open VSX Registry** - https://open-vsx.org/extension/WillyDrucker/wat321
- **.vsix downloads** - every release is attached to its [GitHub Release](https://github.com/WillyDrucker/WAT321/releases) as a downloadable asset

---

## Provider Toggles

Claude and Codex widgets are both on by default. Until a provider's CLI has run on your computer, its usage bars show **Not Connected** and its session tokens stay hidden. To turn one off, open **Settings** (`Ctrl+,` / `Cmd+,`), search **"wat321"**, and uncheck **Enable Claude** or **Enable Codex** - widgets disappear immediately, no reload needed.

<p>
<img src="images/screenshots/ENABLE_CLAUDE_SETTINGS.png" alt="Enable Claude setting" width="684"><br>
<img src="images/screenshots/ENABLE_CODEX_SETTINGS.png" alt="Enable Codex setting" width="684">
</p>

## Display Modes

WAT321 supports four display densities. Search **"wat321"** in **Settings** and pick the one that fits how crowded you like your status bar.

- **Auto** (default) - automatically picks Full when only one provider is active, Compact when both are active
- **Full** - 10-block progress bars with all details
- **Full + Compact** - usage bars stay full size, session tokens shrink to save space
- **Compact** - 5-block progress bars, session tokens show text only
- **Minimal** - text-only, usage bars move to tooltips on hover

<p><img src="images/screenshots/DISPLAY_MODE_SETTINGS.png" alt="Display mode settings" width="320"></p>

<img src="images/screenshots/COMPACT_MODE_HEATMAP.png" alt="Compact Mode" width="768">

## Usage Display

Choose which way the usage bars and percentages count. **Auto** (default) matches each provider's website - or pick **Show Used** / **Show Remaining** to make both providers count the same way.

<p><img src="images/screenshots/USAGE_DISPLAY_SETTINGS.png" alt="Usage display settings" width="320"></p>

## Customize Visible Widgets

You can show or hide individual widgets by right-clicking the status bar or using the overflow menu (`>>`):

![Status bar button](images/screenshots/STATUS_BAR_BUTTON.png)

<img src="images/screenshots/STATUS_BAR_TOGGLE_MENU.png" alt="Status bar toggle menu" width="246">

---

## How It Works

- **Claude Usage / Codex Usage** ask each provider for your numbers about every 2 minutes, and wait out rate limits. However many windows you have open, one of them asks for all.
- **Session Tokens** read local CLI files only - no API calls, no network. Yellow `LOAD` flashes when Claude's prompt cache fills up again after a compaction. Red `MISS` flashes when it had to be filled again without one, such as after a pause of more than five minutes.
- What WAT321 keeps lies inside `~/.wat321/`: caches, logs, and the prompts and replies of Epic Handshake. What it writes anywhere else is listed below. Settings changes take effect immediately with no reload, apart from the status bar priority.
- **Epic Handshake** adds a widget between the Claude and Codex session token bars. With it on, Claude understands plain-language asks like *"ask Codex..."*, *"ask Big Pickle..."*, or *"ask the local LLM..."* - the bridge picks the right backend for you, sends the prompt over, and the reply lands right in your Claude conversation. Click the Epic Handshake widget anytime to open the dropdown menu. Manage sessions, models and effort as needed. The model and effort lists come straight from your installed Codex, so a new model shows up in the picker as soon as OpenAI enables it for your account.

## What It Doesn't Do

- **Doesn't use up your limits.** The usage widgets only ask how much is left, and the session token widgets only read local files.
- **Doesn't store or change your sign-in, and sends it to nobody but its own provider.** To ask for your usage, WAT321 sends the sign-in that Claude Code keeps on your computer to Anthropic, and the one that Codex keeps to OpenAI. An OpenCode API key, if you set one, stays in VS Code's secret storage and goes only to the OpenCode server that WAT321 starts on your computer.
- **Doesn't collect anything.** There's no telemetry and no account, and nothing is sent to us.
- **Doesn't change your other tools, with two exceptions you decide on.** While Epic Handshake is on, its server is listed in your project's `.mcp.json` (or in `~/.claude.json` without an open folder), and its tools are allowed in `~/.claude/settings.json`. Turning it off takes both out again, in another project the next time you open it, and leaves what you added yourself. And when you delete or repair Codex sessions in its menu, that changes Codex's own session files.

## Requirements

- VS Code 1.100.0 or later
- Claude widgets need an active Claude account with CLI credentials (`~/.claude/.credentials.json`)
- Codex widgets need Codex CLI credentials (`~/.codex/auth.json`)
- Session token widgets need an active session in the respective CLI tool
- Epic Handshake needs Claude Code, Node.js 20 or newer on your PATH, and at least one backend that's installed and turned on in WAT321's settings: the Codex CLI, or the OpenCode CLI 2 or newer (tested with 2.6.4)
- A local LLM needs OpenCode as well, and a server that speaks OpenAI's chat API (llama.cpp with `--jinja`, Ollama, vLLM, LM Studio)

## Supported Plans

| Provider | Plan | Status |
|----------|------|--------|
| Claude | Max / Ultra | Supported - plan detected automatically. The 5-hour bar hides on accounts without a 5-hour limit |
| Claude | Pro / Free | Supported |
| Claude | Team / Enterprise | Untested - see Known Issues |
| Codex | Plus / Pro / Team | Supported |

## Additional Settings

- **Notifications** - System notifications when a response completes. On by default. Choose Off, Auto, System Notifications, or In-App. Filter by provider.
- **Enable Heatmap** - Colors progress bars as you approach your limits, in every display mode. On by default. Turn off for plain solid bars.
- **Status Bar Priority** - Adjust widget ordering if WAT321 overlaps with other extensions in the status bar. Requires window reload.

## Reset WAT321

Need a clean slate? Open the command palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **WAT321: Reset WAT321**, or check the **Reset WAT321** box at the bottom of the WAT321 settings page. This restores WAT321 to its defaults and clears what it has stored for this project and what all projects share, such as the last usage numbers. What it has stored for your other projects stays. If any WAT321 tool appears unresponsive, this will reset all to a known-good state. A confirmation dialog will appear before resetting. If a settings file can't be changed, the message at the end names it. Widgets you hid from the status bar stay hidden, since VS Code remembers that itself.

## Known Issues

A few rough edges that are worth knowing about. None of them need any action on your part - they either self-heal or are waiting on upstream fixes.

- **Claude plan label can lag.** It follows the plan Claude Code stores with its login, so an upgrade shows once that record updates. Actual limits are still correct.
- **"Idle" means the usage endpoint throttled a cold poll.** Clears on Claude's next activity - no countdown, no wait. "Paused" with a countdown is a real rate limit and reconnects automatically.
- **On a Mac, Claude's usage bars can show "Signed Out" although you're signed in.** Claude Code keeps its sign-in in the Keychain there, and WAT321 only looks in `~/.claude/.credentials.json`. The session tokens work.
- **API-only Anthropic accounts show "Signed Out" too.** The usage bars need the sign-in of a Claude plan.
- **WAT321 is developed and tested on Windows.** macOS and Linux should work. Open an issue if something looks off.
- **Team and Enterprise Claude plans are untested.** Should work. Open an issue if something looks off.
- **Moved home folders aren't followed.** WAT321 looks in `~/.claude` and `~/.codex`, wherever `CLAUDE_CONFIG_DIR` and `CODEX_HOME` point.
- **OpenCode's free models have a usage limit of their own.** WAT321 doesn't show it.

## Issues & Feedback

Found a bug or have a feature request? [Open an issue on GitHub](https://github.com/WillyDrucker/WAT321/issues).

## License

[MIT](LICENSE)
