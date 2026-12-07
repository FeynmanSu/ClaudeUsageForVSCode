# Changelog

All notable changes to this project are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-07

First public release.

### Added
- Status bar items for the claude.ai 5-hour and weekly usage limits, with reset countdowns and 80% / 90% color warnings.
- Burn-rate forecast in the tooltips, with an early warning when the current pace would use up a window before it resets.
- Local Claude Code token totals per usage window, read from `~/.claude/projects`, with a breakdown by token type, model and fast mode.
- Support for the `limits[]` usage format: per-model weekly limits, usage credits, spend budgets, one-time credits and the weekly usage share.
- Automatic organization selection for accounts with several organizations, and the `organizationId` setting to pin one.
- Clear error states for a rejected session key, Cloudflare blocks and other API failures, plus a command that shows the raw API response with the session key removed.
- Session key storage in the OS keychain (VS Code SecretStorage), never in `settings.json`.
- Auto Continue: resumes a chosen Claude Code session with `claude --resume <id> -p "<prompt>"` after the 5-hour limit resets. Every argument is quoted for the terminal's shell, and the settings that build the command can only be set in user settings.
- Claude Activity panel and status bar item listing the Claude Code conversations and subagents running on this machine.
- English and Traditional Chinese UI, following VS Code's display language.

[1.0.0]: https://github.com/FeynmanSu/ClaudeUsageForVSCode/releases/tag/v1.0.0
