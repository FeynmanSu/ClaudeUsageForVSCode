# Claude Code Usage Indicator for VS Code

**English** | [繁體中文](#繁體中文)

See your claude.ai plan usage in the VS Code status bar: the 5-hour and weekly limits, when they reset, how fast you are using them, and the Claude Code tokens behind them. A side panel lists every Claude Code session running on your machine.

```
5️⃣: 42% (2h13m) · 226k     📅: 30% (Mon 14:00)     🤖: 2 ⟳     🈚 Continue
```

> **Unofficial.** This is a community project. It is not made, endorsed or supported by Anthropic. It reads claude.ai's **undocumented** usage endpoint with your browser login, so it can break whenever claude.ai changes. Use it at your own risk.

## Contents

- [Features](#features)
- [Installation](#installation)
- [Getting started: set your session key](#getting-started-set-your-session-key)
- [Usage](#usage)
  - [Status bar](#status-bar)
  - [Token totals and burn rate](#token-totals-and-burn-rate)
  - [Per-model limits, usage credits and budgets](#per-model-limits-usage-credits-and-budgets)
  - [Auto Continue](#auto-continue)
  - [Claude Activity panel](#claude-activity-panel)
- [Commands](#commands)
- [Settings](#settings)
- [Language](#language)
- [Privacy and security](#privacy-and-security)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Building from source](#building-from-source)
- [License](#license)

## Features

- **5-hour and weekly usage in the status bar**: percentage used and time until reset. When the 5-hour limit is reached, the item shows the reset time instead, e.g. `5️⃣: 15:37 (1h23m)`.
- **Color warnings**: yellow at 80% or more, red at 90% or more. claude.ai's own `warning` / `critical` grading is also honored, whichever is worse.
- **Burn-rate forecast**: from your average pace in the current window, the tooltip says when you will hit 100% (and how long before the reset), or where you will be at reset. The item turns yellow early if the pace will exhaust the window before it resets.
- **Local Claude Code token totals**: the tokens Claude Code used on this machine in the current 5-hour window appear after the percentage. The tooltip breaks them down by input, output, cache writes and cache reads, with per-model totals, cache hit rate, tokens per hour and fast-mode usage.
- **Per-model weekly limits** (e.g. a model with its own weekly cap): listed in the weekly tooltip, and appended to the weekly item when one nears its cap.
- **Usage credits, spend budgets and one-time credits**: shown in the tooltip. Accounts that only have a spend budget (some usage-billed organization plans) get a budget item instead of a misleading `0%`.
- **Multi-organization accounts**: the organization that holds your plan's usage is picked automatically, or you can pin one.
- **Clear error states**: a rejected or expired session key shows `🔑 Claude: Session key rejected`; one click lets you paste a new one. Cloudflare blocks are reported as such, not as a key problem.
- **Raw response view**: one command opens the last API response as JSON (with the session key removed), for checking what your account actually reports.
- **Auto Continue**: arm it, and when the 5-hour limit resets it resumes a chosen Claude Code session in a terminal with `claude --resume <id> -p "continue"`.
- **Claude Activity panel**: a sidebar tree of every running Claude Code conversation and subagent on this machine (Project › Conversation › Agent): what each is doing, whether it is waiting for you, context size and tokens. A status bar item tells you when it is your turn.
- **English and Traditional Chinese**: the whole UI follows VS Code's display language.
- **Credential safety**: the session key lives in the OS keychain (VS Code SecretStorage), never in `settings.json`.
- **No API cost**: it reads the same usage numbers the claude.ai website shows. It does not use an Anthropic API key and spends no tokens.

## Installation

Requires **VS Code 1.117 or later** on Windows, macOS or Linux.

1. Download `claude-usage-for-vscode-1.0.0.vsix` from the [Releases](https://github.com/FeynmanSu/ClaudeUsageForVSCode/releases) page.
2. Install it in one of these ways:
   - In VS Code, open the **Extensions** view, click the `···` menu at the top, choose **Install from VSIX…** and pick the file.
   - From a terminal: `code --install-extension claude-usage-for-vscode-1.0.0.vsix`
3. Set your session key (next section).

To build the VSIX yourself, see [Building from source](#building-from-source).

## Getting started: set your session key

The extension reads your usage with your claude.ai browser login: the `sessionKey` cookie.

1. Sign in to [claude.ai](https://claude.ai/) in your browser.
2. Press `F12` to open the developer tools.
3. Open the **Application** tab (Chrome, Edge) or the **Storage** tab (Firefox).
4. Under **Cookies**, select `https://claude.ai`.
5. Find the cookie named `sessionKey` and copy its value. It starts with `sk-ant-sid`.
6. In VS Code, press `Ctrl+Shift+P` (`Cmd+Shift+P` on macOS) and run **Claude: Set Session Key**.
7. Paste the value and press Enter. Pasting `sessionKey=…`, a quoted value or a whole `Cookie` header also works: the value is extracted for you.

The status bar fills in within a few seconds.

> **Do not sign out of claude.ai in that browser.** Signing out invalidates the session key, and you would have to set a new one.

> 🔒 The session key is equivalent to your claude.ai login, so it is stored in the **OS keychain** (Windows Credential Manager, macOS Keychain, Linux libsecret) and never written to `settings.json`, which is plain text and may sync to the cloud with Settings Sync. Run **Claude: Clear Session Key** to remove it.

## Usage

### Status bar

| Item | Example | Meaning |
|------|---------|---------|
| 5-hour | `5️⃣: 42% (2h13m) · 226k` | 42% of the 5-hour limit used, resets in 2h13m; this machine's Claude Code used 226k tokens in this window (cache reads excluded). At 100% it shows the reset time: `5️⃣: 15:37 (1h23m)`. |
| Weekly | `📅: 30% (Mon 14:00)` | 30% of the weekly all-models limit used, resets Monday 14:00. A per-model limit near its cap is appended: `📅: 48% · Fable 81% (Thu 22:59)`. |
| Activity | `🤖: 2 ⟳` | Two Claude Code conversations are running. Green means one needs you. See [Claude Activity panel](#claude-activity-panel). |
| Auto Continue | `🈚 Continue` / `⏱️ Continue +30s` | Off / armed. Click it for the Auto Continue menu. |

- **Click** a usage item to refresh now. **Hover** it for the full breakdown.
- Usage is fetched from claude.ai every `updateIntervalMinutes` (default 5). Token totals and countdowns are recalculated locally every 60 seconds, without network access.
- Other states of the usage item:
  - `Claude: No session key`: no session key yet. Click to set one.
  - `🔑 Claude: Session key rejected`: claude.ai rejected the key (expired or signed out). Click to paste a new one.
  - `Claude: Failed to read usage`: the request failed. The tooltip gives the server's answer. Click to retry.
  - `Claude: No plan usage data`: the account reports no usage limits (for example, a free plan).
- You can hide any item by right-clicking the status bar.

### Token totals and burn rate

- The number after the 5-hour percentage (`· 226k`) is **input + output + cache writes** used by Claude Code on this machine in the current 5-hour window. Cache reads are left out: they are usually about 99% of the raw total and would hide any change.
- Hover the 5-hour or weekly item to see:
  - a table of input, output, cache writes, cache reads, the total without cache reads and the grand total;
  - number of responses, cache hit rate, tokens per hour, totals per model, and ⚡ fast-mode usage when there was any;
  - the **pace**: the average % per hour since the window started, and either "at this pace you reach 100% at about 14:55 (45m before the reset)" or "about 75% at the reset". No forecast is made in the first 10% of a window, when there is too little data.
- Windows match claude.ai: the 5-hour window is the 5 hours before its reset time, the weekly window the 7 days before its reset. An idle window (0%, no reset time yet) has not started, so tokens from the window that just ended are not counted in it.

> ℹ️ claude.ai reports percentages only, not tokens. Token totals come from your local Claude Code transcripts (`~/.claude/projects/**/*.jsonl`, subagents included). They **cover Claude Code on this machine only**: claude.ai on the web, the mobile apps and other computers are not counted, so the percentage and the token count are not proportional.
>
> ℹ️ Claude Code writes one transcript line per content block of a reply, and each line repeats the reply's full usage. The extension counts each reply once, using its final numbers.

### Per-model limits, usage credits and budgets

claude.ai's usage response has a `limits[]` list next to the older `five_hour` / `seven_day` fields. Some limits, such as a per-model weekly limit, exist only in `limits[]`. The extension reads both and prefers `limits[]`.

- **Per-model and per-feature weekly limits** are listed in the weekly tooltip. When one is near its cap, the weekly item shows it and changes color even if your overall weekly usage is low.
- **Colors** take the worse of claude.ai's severity (`warning` / `critical`) and the 80% / 90% thresholds.
- **Usage credits** (paid usage beyond your plan) are shown in the tooltip: amount used and the cap, uncapped spending, used up, or switched off with the reason. Amounts use the currency and decimal places the API reports.
- **One-time credits** and **this week's usage share** per product are shown when the API reports them.
- **Budget-only accounts** (no 5-hour or weekly limit, e.g. some usage-billed organization plans) get a budget item instead:
  - `💳: 9% ($46.31/$500)` while a spend budget is in use (only the amount spent when there is no cap);
  - `🎁: 39% ($395.17/$1,000)` when there is only a one-time credit;
  - `📊: <limit> <n>%` when the API reports another kind of limit (the one it marks as the main one, if any);
  - `💳: Not enabled (<reason>)` or `💳: Off (you switched it off)` when credits are set up but off.
- A `200 OK` response that actually carries an error is treated as a failure, not shown as `0%`.
- **Accounts with several organizations** (e.g. a personal org plus a Team org): organizations with a 5-hour or weekly limit come first, then organizations with only a budget. If an organization fails and no other one has data, the failure is shown rather than another organization's empty data. The tooltip footer names the organization shown and any that failed. To pin one, set `claudeUsage.organizationId`.

**Show the raw API response.** If the numbers look wrong, run **Claude: Show Raw Usage API Response**. It opens a JSON document with:

- the response body exactly as received, the time and the organization used;
- the organization-list request and each organization's usage request (HTTP status, whether it had data, the server's error if any);
- after a failure, the last successful response for comparison.

The session key is never included. You can attach this document to a bug report (remove organization names first if you prefer).

### Auto Continue

When you hit the 5-hour limit in the middle of a task, Auto Continue can resume that Claude Code session for you after the limit resets. **You arm it by hand. It is never armed automatically, and it is off again after every VS Code restart.**

Click the `🈚 Continue` status bar item to open its menu:

| Menu item | What it does |
|-----------|--------------|
| Enable / Disable Continue countdown | Arms or disarms Auto Continue. While armed the item shows `⏱️ Continue +30s` and, once scheduled, a countdown. |
| Pick Task ID (scan sessions) | Lists your recent Claude Code sessions from `~/.claude/projects` (this workspace's sessions first, with their first prompt and age). Picking one also sets its working directory. |
| Enter Task ID | Paste a session UUID. |
| Set delay in seconds | Seconds to wait after the reset before running (default 30). |
| Set continue prompt | The prompt sent to Claude (default `continue`). |
| Run now | Runs the continue command immediately. |

How it works:

1. Pick a session, then enable the countdown. (Enabling without a session opens the session picker first.)
2. When the 5-hour usage reaches 100%, the run is scheduled for the reset time plus the delay.
3. At that time a terminal named **Claude Continue** runs, in headless mode:
   ```
   claude --resume <session-id> -p "<prompt>"
   ```
4. Afterwards Auto Continue disarms itself and **clears the session ID and working directory**, so a stale session is never resumed by accident. Pick a session again to reuse it.

Why headless `-p`: an interactive `claude --resume <id>` only opens the conversation and waits for input. With `-p "<prompt>"` it sends the prompt and runs to completion, and it skips the workspace trust prompt, so it works unattended. The output stays in the terminal, and you can take over later with `claude --resume <id>`.

- The `claude` executable is found on `PATH`, or in a common install location when `claudeUsage.claudeCommand` is left at `claude`: `~/.local/bin/claude(.exe)`, `%APPDATA%\npm\claude.cmd` and `%LOCALAPPDATA%\Programs\claude\claude.exe` on Windows; `/usr/local/bin/claude` and `/opt/homebrew/bin/claude` on macOS and Linux.
- Arguments are quoted for your default terminal shell (PowerShell, cmd, or a POSIX shell such as bash or zsh), so the prompt is passed literally.

> ⚠️ A Claude Code session belongs to the directory it was created in. Picking the session from the menu sets the right directory. If you enter an ID by hand and the directory does not match, Claude reports `No conversation found with session ID`.
>
> ⚠️ Do not let Auto Continue and another terminal drive the same session at the same time. Leave the session idle before arming, and take over afterwards.

### Claude Activity panel

Click the robot icon in the Activity Bar to open **Claude Activity**. It reads your local `~/.claude` folder and shows the Claude Code conversations **currently running** on this machine. This is a different data source from the usage items: usage comes from claude.ai, activity from local files.

**Three levels**

- **Project**: conversations grouped by working directory. A collapsed project still shows its most important state (conversations waiting for you are always listed) and its total output tokens.
- **Conversation**: titled with its first prompt. The dim text shows what it is doing, how long ago, and the context size, e.g. `Edit extension.ts · 3s · ctx 180k`, plus `⚡` in fast mode. Hover for model, effort level, fast mode, context size and token breakdown.
- **Agent**: the conversation's subagents, with agent type and current action. Hover for spawn depth, run time and output tokens.

**States** (told apart by icon shape, so they work in grayscale and for color-blind users)

| Icon | State | Meaning |
|------|-------|---------|
| spinning `sync` | Running (writing) | The transcript was written in the last ~10 seconds. |
| filled dot | Running (quiet) | The process is working but not writing right now (e.g. waiting for the model). |
| bell, green | Waiting for you | Claude is blocked on you: a permission prompt, a question, a dialog. The reason is shown. |
| check, green | Your turn / done | The conversation finished its turn; a subagent finished. |
| hollow ring | Idle | The process is alive but has not done anything for a while. |

Recent Claude Code versions write their own state (`busy`, `shell`, `idle`, `waiting`) to `~/.claude/sessions/<pid>.json`, and the extension uses it. It falls back to the time of the last transcript write when the CLI does not write a state, or when both the state and the transcript have not changed for 12 hours (the file may be left over from a process that ended). Session files from before the last boot are ignored, because their process IDs may now belong to other programs.

**Status bar item.** `🤖: <count> <icon>` answers one question: does anything need me? Its only color, green, always means "your turn": Claude is waiting for you (🔔), or a conversation finished (✔). The count shows, in this order of priority: conversations waiting for you, conversations running, conversations ready for you. The item hides when only idle conversations remain. Hover it for a table of all conversations (state, project, activity, time, context, output tokens), most urgent first; click it to open the panel.

**Panel toolbar**: refresh, show or hide idle conversations, and collapse all.

**Row actions** (shown on hover):

- **Set as Auto Continue target** `$(debug-continue)`: makes this conversation the Auto Continue session, with its working directory.
- **Open transcript** `$(go-to-file)`: opens the conversation's `.jsonl` file.

> ℹ️ For CLIs that do not write a state, the state is inferred from write times and whether the process is alive, so a slow tool call can briefly show as idle or done. Claude Code does not report "efficiency" or "progress" percentages, so the panel never shows one.

## Commands

Run these from the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`).

| Command | What it does |
|---------|--------------|
| Claude: Force Update Status | Fetch usage from claude.ai now. |
| Claude: Set Session Key | Store your claude.ai `sessionKey` in the OS keychain. |
| Claude: Clear Session Key | Remove the stored session key. |
| Claude: Show Raw Usage API Response | Show the raw usage API response as JSON (session key removed). |
| Claude: Auto Continue Menu | Open the Auto Continue menu. |
| Claude: Toggle Auto Continue Countdown | Arm or disarm Auto Continue. |
| Claude: Pick Resume Task ID (Scan Sessions) | Pick the session to resume from a list of recent sessions. |
| Claude: Set Resume Task ID | Enter the session ID to resume by hand. |
| Claude: Run Auto Continue Now | Run the continue command immediately. |
| Claude: Refresh Running List | Refresh the Claude Activity panel. |
| Claude: Show/Hide Idle Conversations | Show or hide idle conversations in the panel. |
| Claude: Set as Auto Continue Target | (Panel row) Use this conversation as the Auto Continue session. |
| Claude: Open Conversation Transcript | (Panel row) Open this conversation's transcript. |

## Settings

All settings are under `claudeUsage.*`. Settings marked **machine** can only be set in your user settings, not in a workspace's `.vscode/settings.json`.

| Setting | Default | Description |
|---------|---------|-------------|
| `updateIntervalMinutes` | `5` | How often usage is fetched from claude.ai, in minutes (minimum 1). |
| `organizationId` (machine) | `""` | Organization UUID to read usage from. Leave empty to choose automatically; set it only if the wrong organization is shown. |
| `showTokenUsage` | `true` | Show local Claude Code token totals after the 5-hour percentage and in the tooltips. When off, `~/.claude/projects` is not scanned for token totals; percentages, forecasts and early warnings still work. |
| `showAgentActivity` | `true` | Show the Claude Activity panel and its status bar item. When off, `~/.claude` is not scanned for activity. |
| `agentActivityRefreshSeconds` | `4` | Refresh interval of the Claude Activity panel while it is visible, in seconds (minimum 2). While it is hidden, it refreshes every 30 seconds. |
| `showAutoContinue` | `true` | Show the Auto Continue status bar item. When off, Auto Continue never runs, even if armed. |
| `resumeTaskId` (machine) | `""` | The session ID Auto Continue resumes. Usually filled in by the session picker. |
| `autoContinueWorkingDirectory` (machine) | `""` | Directory the continue command runs in. Filled in by the session picker; empty means the first workspace folder. |
| `claudeCommand` (machine) | `"claude"` | The Claude Code CLI command or full path. At the default, common install locations are also searched. |
| `autoContinuePrompt` (machine) | `"continue"` | The prompt sent with `claude --resume <id> -p "<prompt>"`. |
| `autoContinuePermissionMode` (machine) | `"default"` | Permission mode for the headless run: `default`, `acceptEdits`, `bypassPermissions`, `plan` or `dontAsk`. `default` adds no `--permission-mode`, so actions that need approval may be skipped. |
| `autoContinueAfterResetSeconds` | `30` | Seconds to wait after the reset before running. |
| `autoContinueDelayMinutes` | `0` | Fallback countdown in minutes when claude.ai reports no reset time. `0` disables it. |

## Language

The extension follows VS Code's display language:

- **Traditional Chinese** when VS Code's display language is Traditional Chinese (`zh-tw`). This needs Microsoft's *Chinese (Traditional) Language Pack for Visual Studio Code*; then run **Configure Display Language** and pick `zh-tw`.
- **English** for every other language.

Translations live in `l10n/bundle.l10n.zh-tw.json` (runtime text) and `package.nls.zh-tw.json` (command titles and settings). To add a language, add the matching `bundle.l10n.<locale>.json` and `package.nls.<locale>.json`; the l10n test checks that every message is translated and keeps its `{0}` placeholders.

## Privacy and security

- **Network**: the extension only talks to `claude.ai`: `GET /api/organizations` and `GET /api/organizations/<id>/usage`, with your session key as a cookie. There is no telemetry and no other server.
- **Local files read**: `~/.claude/projects/**/*.jsonl` (token totals, session list), `~/.claude/sessions/*.json` and subagent files under `~/.claude/projects` (Claude Activity). They are only read, never modified or uploaded.
- **Session key**: stored with VS Code SecretStorage in the OS keychain. It is removed from error messages, tooltips and the raw response view.
- **Commands run**: only the Auto Continue command line, in a visible terminal, when you arm it or choose "Run now". The settings that build it are machine-scoped, so a workspace you open cannot change them, and every argument is quoted for your shell.

## Troubleshooting

**The status bar shows `🔑 Claude: Session key rejected` (HTTP 403).** claude.ai answered `403 permission_error · account_session_invalid`: the key expired, was revoked, or you signed out of claude.ai in that browser. Click the item and paste a fresh `sessionKey`. This is not an API format change.

**"Failed to read usage" mentioning Cloudflare.** Cloudflare stopped the request before it reached claude.ai. It is not a key problem and usually clears up by itself. If it keeps happening, your network (VPN or proxy) may be flagged.

**The numbers look wrong or belong to the wrong organization.** Run **Claude: Show Raw Usage API Response** to see what claude.ai returned and which organization was used. Pin the right one with `claudeUsage.organizationId`.

**There is no robot icon in the Activity Bar.**
- `claudeUsage.showAgentActivity` is off. This setting syncs with Settings Sync, so it may have been turned off on another machine.
- The icon was hidden or moved: right-click the Activity Bar to show it again, or run **View: Reset View Locations**. Clicking the `🤖:` status bar item also opens the panel.
- The whole Activity Bar is hidden (`workbench.activityBar.location` is `hidden`).

**The panel is empty, or there is no `🤖:` status bar item.**
- The `🤖:` item only appears while Claude Code is running or has just finished; it hides when everything is idle. Use the panel for the full list.
- Your Claude Code CLI does not write `~/.claude/sessions/<pid>.json`. Check that folder while Claude Code runs (`dir %USERPROFILE%\.claude\sessions` on Windows, `ls ~/.claude/sessions` on macOS and Linux). If it is missing, update Claude Code.
- Claude Code and the extension run in different environments (Remote SSH, WSL, Dev Containers, Codespaces). The extension reads `~/.claude` where the extension runs, and checks process IDs there. Run **Developer: Show Running Extensions** to see where it runs, and keep both on the same side. For example, if Claude Code runs locally, add this to your user `settings.json`:
  ```json
  "remote.extensionKind": { "FeynmanSu.claude-usage-for-vscode": ["ui"] }
  ```
- The item was hidden from the status bar (right-click the status bar to show it) or pushed into the overflow menu of a narrow window.

## Known limitations

- **Unofficial, undocumented API.** claude.ai can change or remove the usage endpoint at any time. Unknown limit types are shown with the server's own names, but a larger change needs an extension update.
- **Session keys expire.** You need to set a new one after it expires or after you sign out of claude.ai in that browser.
- **Two languages.** The UI is available in English and Traditional Chinese only; other display languages show English.
- **Token totals are local only.** They cover Claude Code on this machine; claude.ai on the web, the mobile apps, other computers and other tools sharing your plan are not counted.
- **Claude Activity reads local files.** It cannot see sessions on another machine, in another user account, or across a Remote / WSL / container boundary, and it depends on the files your Claude Code version writes. With older CLIs the state is inferred from write times and can briefly be wrong.
- **Each VS Code window works on its own.** Every open window fetches usage separately. Auto Continue is armed per window, and only the window where you armed it runs the command.
- **Auto Continue needs VS Code running.** If VS Code is closed or the computer is asleep at reset time, nothing runs. After the computer wakes, the run can happen late. The armed state is not kept across restarts.
- **Shell quoting.** Auto Continue quotes for PowerShell, cmd and POSIX shells. Other shells (e.g. fish, nushell) as the default terminal profile may need a different quoting.
- **Requires VS Code 1.117 or later.**

## Building from source

Requires [Node.js](https://nodejs.org/) 22 or later and Git. The steps are the same on Windows, macOS and Linux.

```sh
git clone https://github.com/FeynmanSu/ClaudeUsageForVSCode.git
cd ClaudeUsageForVSCode
npm ci
npm run compile     # TypeScript -> out/
npm run lint
npm run package     # creates claude-usage-for-vscode-<version>.vsix
```

Run the tests with `npm test`. It downloads a copy of VS Code into `.vscode-test/` and runs the test suite in it. On a Linux machine without a display, run `xvfb-run -a npm test`.

To debug, open the folder in VS Code and press `F5` (**Run Extension**). This compiles in watch mode and opens a new window with the extension loaded.

User-facing text is written in English and passed through `t()` from `src/i18n.ts`; add the Traditional Chinese translation to `l10n/bundle.l10n.zh-tw.json`, or the l10n test fails.

## License

[MIT](LICENSE) © FeynmanSu

---

<a id="繁體中文"></a>

# Claude Code Usage Indicator for VS Code（繁體中文）

[English](#claude-code-usage-indicator-for-vs-code) | **繁體中文**

在 VS Code 狀態列查看 claude.ai 方案用量：5 小時與每週限制、重置時間、耗用速度，以及背後的 Claude Code token 數。側邊面板會列出這台電腦上所有執行中的 Claude Code 對話。

```
5️⃣: 42% (2h13m) · 226k     📅: 30% (Mon 14:00)     🤖: 2 ⟳     🈚 Continue
```

> **非官方套件。** 這是社群專案，並非 Anthropic 製作、背書或提供支援。它以你的瀏覽器登入狀態讀取 claude.ai **未公開**的用量端點，claude.ai 一改就可能失效。使用風險請自行承擔。

> **介面語言。** 介面會跟隨 VS Code 的顯示語言：顯示語言是繁體中文時顯示中文，其他語言顯示英文。以下說明以繁中介面的文字為準，設定方式見〈介面語言〉。

## 功能

- **狀態列顯示 5 小時與每週用量**：已用百分比與距離重置的時間。5 小時用量達 100% 時改顯示重置時間，例如 `5️⃣: 15:37 (1h23m)`。
- **顏色警告**：≥80% 黃色、≥90% 紅色；同時參考 claude.ai 回報的 `warning`／`critical`，取較嚴重者。
- **耗用預測**：依目前視窗的平均速度，在 tooltip 顯示「約幾點達 100%（比重置早多久）」或「重置時約幾 %」。照目前速度會在重置前用完時，提早轉黃色。
- **本機 Claude Code token 數**：5 小時百分比後面顯示這台電腦的 Claude Code 在此視窗用掉的 token；tooltip 列出 Input／Output／快取寫入／快取讀取，以及依模型分項、快取命中率、每小時耗用與 fast mode 用量。
- **分模型每週限額**：列在每週 tooltip；某個模型接近上限時會附在 📅 文字後面。
- **Usage credits、花費預算與一次性額度**：顯示在 tooltip。只有花費預算的帳號（部分用量計費的組織方案）改顯示預算，不會顯示誤導的 `0%`。
- **多組織帳號**：自動挑選放有方案用量的組織，也可以手動指定。
- **清楚的錯誤狀態**：sessionKey 失效時顯示 `🔑 Claude: sessionKey 失效`，點一下即可重新貼上；被 Cloudflare 擋下會另外註明，不會誤判成 key 的問題。
- **原始回應檢視**：一個指令即可以 JSON 開啟最近一次 API 回應（已移除 sessionKey），確認帳號實際回報的內容。
- **自動續跑（Auto Continue）**：手動啟用後，5 小時限制重置時，在終端機以 `claude --resume <id> -p "continue"` 接續指定的 Claude Code 對話。
- **Claude Activity 面板**：側邊樹狀清單（專案 › 對話 › Agent）列出本機所有執行中的 Claude Code 對話與 subagent：正在做什麼、是否在等你、context 大小與 token。狀態列項目會在輪到你時提醒。
- **英文與繁體中文介面**：整個介面跟隨 VS Code 的顯示語言。
- **憑證安全**：sessionKey 存在 OS 安全儲存區（VS Code SecretStorage），不會寫進 `settings.json`。
- **不花 API 費用**：讀的是 claude.ai 網頁上同樣的用量數字，不使用 Anthropic API key，也不消耗 token。

## 安裝

需要 **VS Code 1.117 以上**，支援 Windows、macOS、Linux。

1. 到 [Releases](https://github.com/FeynmanSu/ClaudeUsageForVSCode/releases) 下載 `claude-usage-for-vscode-1.0.0.vsix`。
2. 用以下任一方式安裝：
   - 在 VS Code 開啟「擴充功能」檢視，點上方的 `···` 選單，選「從 VSIX 安裝…」，再選取檔案。
   - 在終端機執行：`code --install-extension claude-usage-for-vscode-1.0.0.vsix`
3. 設定 sessionKey（見下一節）。

要自行建置 VSIX，請見〈從原始碼建置〉。

## 開始使用：設定 sessionKey

套件透過你在瀏覽器登入 claude.ai 的 `sessionKey` cookie 讀取用量。

1. 在瀏覽器登入 [claude.ai](https://claude.ai/)。
2. 按 `F12` 開啟開發人員工具。
3. 切換到 **Application**（Chrome、Edge）或 **Storage**（Firefox）分頁。
4. 在左側 **Cookies** 底下點選 `https://claude.ai`。
5. 找到名稱為 `sessionKey` 的 cookie，複製它的值（以 `sk-ant-sid` 開頭）。
6. 回到 VS Code，按 `Ctrl+Shift+P`（macOS 為 `Cmd+Shift+P`），執行 **Claude: Set Session Key**。
7. 貼上並按 Enter。貼成 `sessionKey=…`、帶引號的值或整段 `Cookie` 標頭也可以，會自動取出值。

幾秒內狀態列就會顯示用量。

> **請不要在該瀏覽器登出 claude.ai。** 登出會讓這個 sessionKey 失效，需要重新設定。

> 🔒 sessionKey 等同你的 claude.ai 登入憑證，因此存放在 **OS 安全儲存區**（Windows 認證管理員、macOS 鑰匙圈、Linux libsecret），不會寫進 `settings.json`：設定檔是明文，還可能經由 Settings Sync 同步到雲端。要移除憑證請執行 **Claude: Clear Session Key**。

## 使用方式

### 狀態列

| 項目 | 範例 | 意義 |
|------|------|------|
| 5 小時 | `5️⃣: 42% (2h13m) · 226k` | 5 小時限制已用 42%，2h13m 後重置；這台電腦的 Claude Code 在此視窗用了 226k token（不含快取讀取）。達 100% 時改顯示重置時間：`5️⃣: 15:37 (1h23m)`。 |
| 每週 | `📅: 30% (Mon 14:00)` | 每週（全部模型）限制已用 30%，週一 14:00 重置。分模型限額接近上限時會附在後面：`📅: 48% · Fable 81% (Thu 22:59)`。 |
| Activity | `🤖: 2 ⟳` | 有兩個 Claude Code 對話正在執行。綠色代表有對話在等你。見〈Claude Activity 面板〉。 |
| Auto Continue | `🈚 Continue`／`⏱️ Continue +30s` | 未啟用／已啟用。點它開啟 Auto Continue 選單。 |

- **點擊**用量項目會立即更新；**滑鼠移上去**可看完整明細。
- 每 `updateIntervalMinutes` 分鐘（預設 5）向 claude.ai 讀取一次用量；token 數與倒數則每 60 秒在本機重算，不連網路。
- 用量項目的其他狀態：
  - `Claude: 未設定 Key`：尚未設定 sessionKey，點一下即可設定。
  - `🔑 Claude: sessionKey 失效`：claude.ai 不接受這個 key（過期或已登出），點一下貼上新的。
  - `Claude: 讀取失敗`：請求失敗，tooltip 會列出伺服器的回應，點一下重試。
  - `Claude: 無方案用量資料`：帳號沒有回報任何用量上限（例如免費方案）。
- 任何項目都可以在狀態列按右鍵隱藏。

### Token 數與耗用預測

- 5 小時百分比後面的數字（`· 226k`）是這台電腦的 Claude Code 在目前 5 小時視窗內的 **input + output + 快取寫入**。不計入快取讀取：它通常占原始總量 99% 左右，算進去會看不出變化。
- 滑鼠移到 5️⃣ 或 📅 上可看到：
  - Input／Output／快取寫入／快取讀取、「不含快取讀取」與「全部」兩種合計的表格；
  - 回應數、快取命中率、每小時耗用、依模型分項；有使用 fast mode 時另列 ⚡ 用量；
  - **耗用速度**：視窗開始以來平均每小時幾 %，以及「照目前速度，約 14:55 達 100%（比重置早 45m）」或「照目前速度，重置時約 75%」。視窗經過不到 10% 時資料太少，不做預測。
- 視窗範圍與 claude.ai 一致：5 小時視窗是重置時間往前 5 小時，每週視窗是重置時間往前 7 天。視窗閒置（0%、尚無重置時間）代表新視窗還沒開始，不會把剛結束那個視窗的 token 算進來。

> ℹ️ claude.ai 只提供百分比，不提供 token 數，所以 token 是讀本機 Claude Code 的 transcript（`~/.claude/projects/**/*.jsonl`，含 subagent）加總而來，**只涵蓋這台電腦上的 Claude Code**。claude.ai 網頁版、手機 App 與其他電腦都不會算進去，因此百分比與 token 數不成固定比例。
>
> ℹ️ Claude Code 會把一則回覆依內容區塊拆成好幾行寫入，每一行都帶著完整的 usage。本套件每則回覆只算一次，並採用最終數值。

### 分模型限額、Usage credits 與預算

claude.ai 的用量回應除了舊的 `five_hour`／`seven_day` 欄位，還有 `limits[]` 清單；有些限制（例如分模型的每週額度）只出現在 `limits[]`。本套件兩種都讀，以 `limits[]` 優先。

- **分模型／分功能的每週限額**列在每週 tooltip；某一項接近上限時，即使整體週用量還很低，📅 也會附上它並變色。
- **顏色**取 claude.ai 回報的嚴重度（`warning`／`critical`）與 80%／90% 門檻兩者中較嚴重者。
- **Usage credits**（超出方案用量時的付費額度）顯示在 tooltip：已用金額與上限、無上限的已花費金額、已用完，或已關閉與原因。金額依 API 提供的幣別與小數位數換算。
- **一次性額度**與**本週各產品用量占比**：API 有回報時才顯示。
- **只有預算的帳號**（沒有 5 小時／每週限制，例如部分用量計費的組織方案）改顯示預算：
  - 使用花費預算中：`💳: 9% ($46.31/$500)`（沒有上限時只顯示已花費金額）；
  - 只有一次性額度：`🎁: 39% ($395.17/$1,000)`；
  - API 回報其他種類的限制時（有標為主要的就用它）：`📊: <限制名稱> <n>%`；
  - 額度已設定但關閉：`💳: 未啟用（原因）` 或 `💳: 已關閉（你已手動停用）`。
- API 回傳 `200 OK` 但內容其實是錯誤時，當作讀取失敗處理，不會顯示成 `0%`。
- **多組織帳號**（例如個人組織加上 Team 組織）：有 5 小時／每週限制的組織優先，其次是只有預算的組織。某個組織讀取失敗、其他組織又都沒有資料時，會顯示讀取失敗，不會改用另一個組織的空資料。tooltip 底部會註明目前顯示的組織與讀取失敗的組織。要固定看某個組織，請設定 `claudeUsage.organizationId`。

**顯示原始回應。** 數字看起來不對時，執行 **Claude: 顯示用量 API 原始回應**，會開啟一份 JSON，內容包括：

- 原封不動的回應內容、讀取時間與實際使用的組織；
- 組織清單請求，以及每個組織的用量請求（HTTP 狀態、是否有資料、伺服器的錯誤）；
- 讀取失敗時，另附上一次成功的回應以便比對。

內容一律不含 sessionKey，回報問題時可以直接附上（介意的話可以先刪除組織名稱）。

### 自動續跑（Auto Continue）

工作做到一半撞上 5 小時上限時，Auto Continue 可以在限制重置後替你接續那個 Claude Code 對話。**它必須手動啟用，不會自動啟用；每次重新啟動 VS Code 後都會回到關閉狀態。**

點狀態列的 `🈚 Continue` 開啟選單：

| 選單項目 | 說明 |
|----------|------|
| 啟用 / 停用倒數 Continue | 啟用或停用。啟用後顯示 `⏱️ Continue +30s`，排程後附帶倒數。 |
| 選擇 Task ID（掃描 session） | 從 `~/.claude/projects` 列出最近的 Claude Code 對話（本工作區的優先，附第一句指令與時間）；選定後會一併帶入它的工作目錄。 |
| 手動輸入 Task ID | 直接貼上對話的 UUID。 |
| 設定延遲秒數 | 重置後額外等待幾秒再執行（預設 30）。 |
| 設定 continue 指令文字 | 送給 Claude 的 prompt（預設 `continue`）。 |
| 立即執行 | 馬上執行一次 continue。 |

運作流程：

1. 選擇對話，再啟用倒數。（尚未選擇對話就啟用時，會先開啟對話清單。）
2. 5 小時用量達到 100% 時，依「重置時間 + 延遲秒數」排程。
3. 時間到時，在名為 **Claude Continue** 的終端機以 headless 模式執行：
   ```
   claude --resume <session-id> -p "<prompt>"
   ```
4. 執行後會自動停用，並**清除對話 ID 與工作目錄**，避免下次誤接舊的對話。要再用時重新選擇對話即可。

為什麼用 headless `-p`：互動模式的 `claude --resume <id>` 只會打開對話、停在等待輸入；加上 `-p "<prompt>"` 才會送出 prompt 並跑到完成，而且會略過 workspace trust 對話框，適合無人值守。輸出留在終端機，之後可以用 `claude --resume <id>` 接手。

- `claudeUsage.claudeCommand` 維持預設 `claude` 時，除了 `PATH`，也會找常見的安裝位置：Windows 為 `~/.local/bin/claude.exe`、`%APPDATA%\npm\claude.cmd`、`%LOCALAPPDATA%\Programs\claude\claude.exe`；macOS／Linux 為 `~/.local/bin/claude`、`/usr/local/bin/claude`、`/opt/homebrew/bin/claude`。
- 參數會依預設終端機的 shell（PowerShell、cmd，或 bash、zsh 等 POSIX shell）加上引號，prompt 會原樣傳遞。

> ⚠️ Claude Code 的對話綁定建立時的工作目錄。從選單選擇對話會帶入正確目錄；手動輸入 ID 而目錄不符時，Claude 會回報 `No conversation found with session ID`。
>
> ⚠️ 不要讓 Auto Continue 與另一個終端機同時驅動同一個對話。啟用前先讓該對話處於閒置，事後再接手。

### Claude Activity 面板

點左側活動列的機器人圖示開啟 **Claude Activity**。它讀取本機的 `~/.claude` 資料夾，列出這台電腦上**正在執行**的 Claude Code 對話。資料來源與用量項目不同：用量來自 claude.ai，這裡讀本機檔案。

**三層結構**

- **專案**：依工作目錄分組。收合時仍顯示最需要注意的狀態（有對話在等你時一定會列出）與輸出 token 總和。
- **對話**：標題是該對話的第一句指令；右側暗字顯示正在做什麼、多久前、context 大小，例如 `Edit extension.ts · 3s · ctx 180k`，fast mode 時再加上 `⚡`。滑鼠移上去可看模型、effort 等級、fast mode、context 大小與 token 明細。
- **Agent**：該對話底下的 subagent，顯示 agent 類型與目前動作；滑鼠移上去可看 spawn 深度、運行時間與輸出 token。

**狀態**（以圖示形狀區分，灰階與色盲也分得出）

| 圖示 | 狀態 | 意義 |
|------|------|------|
| 轉圈 `sync` | 進行中（寫入） | 最近約 10 秒內 transcript 有寫入。 |
| 實心點 | 進行中（安靜） | 程序在跑，但這一刻沒有寫入（例如等模型回應）。 |
| 鈴鐺（綠） | 等待回應 | Claude 在等你：權限確認、提問、對話框等，會顯示等待原因。 |
| 打勾（綠） | 待接手／完成 | 對話告一段落、輪到你；subagent 已完成。 |
| 空心環 | 閒置 | 程序還在，但一段時間沒有動作。 |

較新版的 Claude Code 會在 `~/.claude/sessions/<pid>.json` 寫入自己的狀態（`busy`、`shell`、`idle`、`waiting`），本套件優先採用。以下情況改用最近一次寫入 transcript 的時間推斷：CLI 沒有寫入狀態，或狀態與 transcript 都已超過 12 小時沒有變動（那個檔案可能是已結束的程序留下的）。開機前就存在的 session 檔一律忽略，因為它們的 pid 可能已經被別的程式使用。

**狀態列項目。** `🤖: <數量> <圖示>` 只回答一個問題：有沒有事情在等我？它唯一的顏色（綠色）永遠代表「輪到你了」：Claude 在等你回應（🔔），或對話完成、等你接手（✔）。數字依「等待回應 > 進行中 > 待接手」的優先順序顯示；只剩閒置對話時項目會隱藏。滑鼠移上去會出現所有對話的表格（狀態、專案、正在做、時間、context、輸出 token），最需要處理的排在最前；點擊則開啟面板。

**面板工具列**：重新整理、顯示／隱藏閒置對話、全部收合。

**對話列動作**（滑鼠移上去時出現）：

- **設為 Auto Continue 目標** `$(debug-continue)`：把這個對話與它的工作目錄設成 Auto Continue 要接續的對象。
- **開啟 transcript** `$(go-to-file)`：開啟該對話的 `.jsonl` 紀錄檔。

> ℹ️ CLI 沒有寫入狀態時，狀態是依寫入時間與程序是否存活推斷的，慢速的工具呼叫可能短暫被判為閒置或完成。Claude Code 沒有提供「效率」或「進度」百分比，因此面板不會顯示這類數值。

## 指令

從命令面板（`Ctrl+Shift+P`／`Cmd+Shift+P`）執行。英文介面的名稱列在右欄，方便對照。

| 指令（繁中介面） | 英文介面 | 說明 |
|------------------|----------|------|
| Claude: Force Update Status | 相同 | 立即向 claude.ai 讀取用量。 |
| Claude: Set Session Key | 相同 | 把 claude.ai 的 `sessionKey` 存進 OS 安全儲存區。 |
| Claude: Clear Session Key | 相同 | 移除已儲存的 sessionKey。 |
| Claude: 顯示用量 API 原始回應 | Claude: Show Raw Usage API Response | 以 JSON 顯示用量 API 的原始回應（已移除 sessionKey）。 |
| Claude: Auto Continue 選單 | Claude: Auto Continue Menu | 開啟 Auto Continue 選單。 |
| Claude: 切換倒數 Continue | Claude: Toggle Auto Continue Countdown | 啟用或停用 Auto Continue。 |
| Claude: 選擇 Resume Task ID（掃描 session） | Claude: Pick Resume Task ID (Scan Sessions) | 從最近的對話清單選擇要接續的對話。 |
| Claude: Set Resume Task ID | 相同 | 手動輸入要接續的對話 ID。 |
| Claude: Run Auto Continue Now | 相同 | 立即執行 continue 指令。 |
| Claude: 重新整理執行中清單 | Claude: Refresh Running List | 重新整理 Claude Activity 面板。 |
| Claude: 顯示／隱藏閒置對話 | Claude: Show/Hide Idle Conversations | 在面板中顯示或隱藏閒置對話。 |
| Claude: 設為 Auto Continue 目標 | Claude: Set as Auto Continue Target | （面板對話列）把此對話設為 Auto Continue 的對象。 |
| Claude: 開啟對話 transcript | Claude: Open Conversation Transcript | （面板對話列）開啟此對話的 transcript。 |

## 設定

所有設定都在 `claudeUsage.*` 底下。標示 **machine** 的設定只能寫在使用者設定，不能由工作區的 `.vscode/settings.json` 設定。

| 設定 | 預設值 | 說明 |
|------|--------|------|
| `updateIntervalMinutes` | `5` | 多久向 claude.ai 讀取一次用量（分鐘，最少 1）。 |
| `organizationId`（machine） | `""` | 要讀取用量的組織 UUID。留空會自動挑選；只有顯示到錯誤的組織時才需要填。 |
| `showTokenUsage` | `true` | 在 5 小時百分比後面與 tooltip 顯示本機 Claude Code 的 token 數。關閉後不再為了 token 統計掃描 `~/.claude/projects`，百分比、預測與提早警告仍照常運作。 |
| `showAgentActivity` | `true` | 顯示 Claude Activity 面板與它的狀態列項目。關閉後不再掃描 `~/.claude`。 |
| `agentActivityRefreshSeconds` | `4` | Claude Activity 面板顯示時的更新間隔（秒，最少 2）；面板隱藏時改為每 30 秒一次。 |
| `showAutoContinue` | `true` | 顯示 Auto Continue 狀態列項目。關閉後即使已啟用也不會執行。 |
| `resumeTaskId`（machine） | `""` | Auto Continue 要接續的對話 ID，通常由對話清單自動填入。 |
| `autoContinueWorkingDirectory`（machine） | `""` | 執行 continue 的目錄，選擇對話時自動填入；留空則使用第一個工作區資料夾。 |
| `claudeCommand`（machine） | `"claude"` | Claude Code CLI 的指令或完整路徑。維持預設值時也會搜尋常見的安裝位置。 |
| `autoContinuePrompt`（machine） | `"continue"` | 以 `claude --resume <id> -p "<prompt>"` 送出的 prompt。 |
| `autoContinuePermissionMode`（machine） | `"default"` | headless 執行的權限模式：`default`、`acceptEdits`、`bypassPermissions`、`plan` 或 `dontAsk`。`default` 不附加 `--permission-mode`，需要授權的動作可能會被略過。 |
| `autoContinueAfterResetSeconds` | `30` | 重置後額外等待的秒數。 |
| `autoContinueDelayMinutes` | `0` | claude.ai 沒有提供重置時間時使用的固定倒數（分鐘）；`0` 表示停用。 |

## 介面語言

介面跟隨 VS Code 的顯示語言：

- **繁體中文**：VS Code 顯示語言為繁體中文（`zh-tw`）時。需要先安裝 Microsoft 的「Chinese (Traditional) Language Pack for Visual Studio Code」，再執行 **Configure Display Language**（設定顯示語言）並選擇 `zh-tw`。
- **英文**：其他所有語言。

翻譯放在 `l10n/bundle.l10n.zh-tw.json`（執行期文字）與 `package.nls.zh-tw.json`（指令標題與設定說明）。要新增語言，加上對應的 `bundle.l10n.<locale>.json` 與 `package.nls.<locale>.json` 即可；l10n 測試會檢查每則訊息都有翻譯，且 `{0}` 參數一致。

## 隱私與安全

- **網路**：只連線到 `claude.ai`：以 sessionKey 作為 cookie 呼叫 `GET /api/organizations` 與 `GET /api/organizations/<id>/usage`。沒有遙測，也不連線到其他伺服器。
- **讀取的本機檔案**：`~/.claude/projects/**/*.jsonl`（token 數、對話清單），以及 `~/.claude/sessions/*.json` 與 `~/.claude/projects` 底下的 subagent 檔案（Claude Activity）。只讀取，不會修改或上傳。
- **sessionKey**：透過 VS Code SecretStorage 存在 OS 安全儲存區；錯誤訊息、tooltip 與原始回應畫面都會把它移除。
- **執行的指令**：只有 Auto Continue 的指令，而且只在你啟用或選擇「立即執行」時，在看得到的終端機裡執行。組成這行指令的設定都是 machine 範圍，開啟的工作區無法更改，每個參數也都依你的 shell 加上引號。

## 疑難排解

**狀態列顯示 `🔑 Claude: sessionKey 失效`（HTTP 403）。** claude.ai 回應 `403 permission_error · account_session_invalid`：key 過期、被撤銷，或你在該瀏覽器登出了 claude.ai。點這個項目貼上新的 `sessionKey` 即可。這不是 API 格式改變。

**「讀取失敗」並註明 Cloudflare。** 請求在到達 claude.ai 之前就被 Cloudflare 擋下，與 key 無關，通常會自行恢復；若一直發生，可能是目前的網路（VPN 或代理）被判為可疑。

**數字不對，或顯示到錯誤的組織。** 執行 **Claude: 顯示用量 API 原始回應** 查看 claude.ai 實際回傳的內容與使用的組織，再用 `claudeUsage.organizationId` 指定正確的組織。

**活動列沒有機器人圖示。**
- `claudeUsage.showAgentActivity` 被關閉了。這個設定會隨 Settings Sync 同步，可能是在另一台電腦關掉的。
- 圖示被隱藏或移走：在活動列按右鍵重新勾選，或執行 **View: Reset View Locations**。點狀態列的 `🤖:` 項目也能開啟面板。
- 整條活動列被隱藏（`workbench.activityBar.location` 設為 `hidden`）。

**面板是空的，或狀態列沒有 `🤖:` 項目。**
- `🤖:` 只在 Claude Code 執行中或剛完成時出現，全部閒置時會隱藏；要看完整清單請用面板。
- 你的 Claude Code CLI 沒有寫入 `~/.claude/sessions/<pid>.json`。Claude Code 執行時檢查該資料夾（Windows：`dir %USERPROFILE%\.claude\sessions`；macOS／Linux：`ls ~/.claude/sessions`），若不存在請更新 Claude Code。
- Claude Code 與擴充套件跑在不同環境（Remote SSH、WSL、Dev Container、Codespaces）。套件讀的是「執行擴充套件那一端」的 `~/.claude`，也在那一端檢查 pid。用 **Developer: Show Running Extensions** 確認套件跑在哪一端，讓兩者在同一邊。例如 Claude Code 跑在本機時，在使用者 `settings.json` 加上：
  ```json
  "remote.extensionKind": { "FeynmanSu.claude-usage-for-vscode": ["ui"] }
  ```
- 狀態列項目被右鍵隱藏，或視窗太窄被收進溢位選單。

## 已知限制

- **非官方、未公開的 API**：claude.ai 隨時可能更改或移除用量端點。未知的限制種類會照伺服器給的名稱顯示，但較大的改變需要更新套件。
- **sessionKey 會過期**：過期或在該瀏覽器登出 claude.ai 後，需要重新設定。
- **只有兩種語言**：介面只有英文與繁體中文，其他顯示語言一律顯示英文。
- **token 數只涵蓋本機**：只統計這台電腦的 Claude Code；claude.ai 網頁版、手機 App、其他電腦，以及共用方案的其他工具都不計入。
- **Claude Activity 讀本機檔案**：看不到其他電腦、其他使用者帳號或跨 Remote／WSL／容器邊界的對話，也取決於你的 Claude Code 版本寫入哪些檔案。舊版 CLI 的狀態是推斷的，可能短暫不準。
- **每個 VS Code 視窗各自運作**：每個開著的視窗都會各自讀取用量；Auto Continue 是在單一視窗啟用，只有該視窗會執行。
- **Auto Continue 需要 VS Code 開著**：重置時若 VS Code 已關閉或電腦在睡眠，就不會執行；電腦喚醒後可能延遲執行。啟用狀態不會跨重新啟動保存。
- **Shell 引號**：Auto Continue 支援 PowerShell、cmd 與 POSIX shell 的引號規則；預設終端機若是其他 shell（例如 fish、nushell），可能需要不同的引號方式。
- **需要 VS Code 1.117 以上。**

## 從原始碼建置

需要 [Node.js](https://nodejs.org/) 22 以上與 Git。Windows、macOS、Linux 的步驟相同。

```sh
git clone https://github.com/FeynmanSu/ClaudeUsageForVSCode.git
cd ClaudeUsageForVSCode
npm ci
npm run compile     # TypeScript -> out/
npm run lint
npm run package     # 產生 claude-usage-for-vscode-<version>.vsix
```

執行 `npm test` 會下載一份 VS Code 到 `.vscode-test/` 並在其中執行測試。在沒有顯示器的 Linux 上請改用 `xvfb-run -a npm test`。

要除錯時，用 VS Code 開啟資料夾並按 `F5`（**Run Extension**），會以 watch 模式編譯並開啟載入此套件的新視窗。

介面文字一律以英文寫在程式中，並透過 `src/i18n.ts` 的 `t()` 輸出；新增文字時要把繁中翻譯加進 `l10n/bundle.l10n.zh-tw.json`，否則 l10n 測試會失敗。

## 授權

[MIT](LICENSE) © FeynmanSu
