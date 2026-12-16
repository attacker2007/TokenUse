# TokenUse

Vendor-agnostic AI token usage & approximate cost inspector — CLI, local HTTP API, and standalone interactive Web UI.

## Overview

TokenUse normalizes local AI agent session logs, CSV/JSON/JSONL exports, and remote usage APIs into a single deterministic schema with exact `BigInt` picodollar pricing, live file-watching, and an interactive web dashboard.

## Supported Agentic Applications

| Application | Source ID | Default Log Path | Format |
| --- | --- | --- | --- |
| **Antigravity App** | `antigravity-app` | `~/.gemini/antigravity/brain` (`*/.system_generated/logs/transcript.jsonl`) | `antigravity` |
| **Antigravity IDE** | `antigravity-ide` | `~/.gemini/antigravity-ide/brain` (`*/.system_generated/logs/transcript.jsonl`) | `antigravity` |
| **Antigravity CLI** | `antigravity-cli` | `~/.gemini/antigravity-cli/brain` (`*/.system_generated/logs/transcript.jsonl`) | `antigravity` |
| **Claude Code** | `claude-code` | `~/.claude/projects` (`**/*.jsonl`) | `claude` |
| **Codex CLI** | `codex-cli` | `~/.codex/sessions` (`**/*.jsonl`) | `codex` |
| **Hermes Agent** | `hermes-agent` | `~/.hermes/sessions` (`**/*.json*`) | `hermes` |
| **Gemini CLI** | `gemini-cli` | `~/.gemini/tmp` (`**/chats/*.json`) | `json` |

TokenUse also supports arbitrary **JSON / JSONL / CSV** files and declarative `CustomSourceConfig` mappings, including built-in HTTP API presets for `openai-usage`, `anthropic-usage`, `openrouter-usage`, `litellm-usage`, and `generic-json`.

## Features

- **One-Click Agentic App Selection (Web UI):**
  - **Quick App Switcher:** Filter pills in the Overview and Records views let you jump between individual agentic apps (Claude Code, Codex CLI, Hermes Agent, Antigravity, or custom sources) with a single click.
  - **Agentic Applications Selector:** In **Sources & Import**, TokenUse automatically detects which local agentic apps exist on your machine (with file counts) so you can enable detected apps in one click or select an app preset for manual local import.
- **Clean Model & Pricing Management:**
  - Filter the pricing catalog between **All Rules** and **Used in My Data** so unused default rules stay out of your way.
  - Clickable chips for unpriced models let you add custom rates for new or internal models directly from your dataset.
  - Deterministic `BigInt` picodollar arithmetic with model glob matching, custom pricing overrides, and source-reported cost overrides.
- **Live Web Dashboard (`tokenuse ui`):**
  - Continuous calendar time-series chart (auto-defaults to Tokens when most models are unpriced, or Cost when priced) with Day / Week / Month granularity.
  - Automatic live file watching (`--watch`, default on for `ui`), Server-Sent Events (`/api/events`), and manual **Refresh** button.
  - Multi-filter exploration (date range, source, provider, model, search), sortable model & source breakdowns, paginated record inspection, and CSV/JSON export.
  - Monthly USD budget bar, display currency switcher (`USD`, `EUR`, `GBP`, `JPY`), Light/Dark themes, mobile-responsive layout, and `en` / `es` / `ar` (RTL) localization.
- **CI Budget Gates:** Enforce cost (`--max-cost`) and token (`--max-tokens`) thresholds in scripts and pipelines (exits with code `3` when exceeded).

## Quickstart

```bash
npm install
npm run build
npm link --workspace=@tokenuse/cli
```

> **Note:** Linking `@tokenuse/cli` makes the `tokenuse` command available from any directory. From inside this repository, you can also run commands via `npm run tokenuse -- <args>` or `npm run ui -- <args>`. Avoid running `npx tokenuse` outside this repository, as `tokenuse` on the public npm registry is an unrelated package.

### 1. Initialize Configuration

Discover local AI tool logs and scaffold `sources.config.json` + `tokenuse.config.json`:

```bash
tokenuse init
```

### 2. Inspect Usage in CLI

```bash
# Overall KPI summary
tokenuse summary --config tokenuse.config.json

# Breakdown by model, source, provider, day, week, month, account, or project
tokenuse breakdown --config tokenuse.config.json --by model

# JSON / CSV output and CI budget gate (exit code 3 if exceeded)
tokenuse summary --config tokenuse.config.json --format json --max-cost 25.00
```

### 3. Launch the Live Web Dashboard

```bash
# Starts server with live file watching and opens your browser
tokenuse ui --config tokenuse.config.json --open
```

## Security Model

- Bound to `127.0.0.1` by default (`--host` / `HOST`) with `Host` header validation.
- Optional Bearer token protection for mutating endpoints (`--api-token <token>` / `TOKENUSE_API_TOKEN`), with an in-UI **API Token** unlock prompt.
- Non-loopback bindings disable local filesystem sources, local discovery (`/api/sources/discover`), `${ENV_VAR}` interpolation, and private-network/metadata SSRF targets unless `--allow-remote-config` is explicitly enabled.

See [SECURITY.md](SECURITY.md) for full details.

## Development & Verification

```bash
npm run build
npm run typecheck
npm test
npm run test:e2e
```

## License

[MIT](LICENSE) © 2026 attacker2007
