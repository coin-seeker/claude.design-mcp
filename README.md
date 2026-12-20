English | [한국어](README.ko.md)

# claude.design-mcp

This stdio MCP server and CLI drive the real Claude Design web app (Design artifacts on claude.ai) through a dedicated Google Chrome profile, the Chrome DevTools Protocol (CDP) and `playwright-core`. You sign in with your own claude.ai account. Generation runs on that account and counts against your plan's usage.

**Unofficial:** This project isn't affiliated with or endorsed by Anthropic. Changes to the live web app can break the automation. Follow Anthropic's terms and use it at your own risk.

## Features

- Create artifacts, refine them with follow-up prompts or generate several variants in parallel.
- Ground a design in your own design system. For `design_create` and `design_variants`, supply exactly one of `designSystem` or `withoutDesignSystem: true`. With `design_iterate`, you can reselect a system if the picker is available.
- Submit with `wait: false` and poll `design_check` instead of keeping a tool call open.
- Pull files locally with revision history or render a headless PNG preview. See [Preview and pull](docs/preview-and-pull.md).
- Sync a design-system package and verify its contents with SHA-256.
- Let the server choose an account based on available quota for new work, or specify an account yourself.
- Run common tasks from the CLI without an MCP client.

## Requirements

- Node.js 22+, Git and either Bun (recommended, `bun.lock` included) or npm.
- Google Chrome and a claude.ai account with Design access.
- Tested on macOS. The default Chrome path is `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
- On Linux, set `CLAUDE_DESIGN_CHROME` to the Chrome executable. Design-system sync and ZIP pulls require `/usr/bin/zip`. Windows is untested.

## Install with your AI agent

Paste this into Claude Code, Codex, OpenCode, Cursor or another coding agent. The [installation guide](docs/llm-install.md) leaves sign-in to you.

```text
Install the claude.design-mcp MCP server for me by following this guide step by step:
https://raw.githubusercontent.com/coin-seeker/claude.design-mcp/main/docs/llm-install.md
Ask me before any step the guide marks as a human step (signing in to claude.ai).
```

## Manual install

```bash
git clone https://github.com/coin-seeker/claude.design-mcp.git ~/.local/share/mcp-servers/claude.design-mcp
cd ~/.local/share/mcp-servers/claude.design-mcp
bun install --frozen-lockfile
pwd -P
```

If you use npm, substitute `npm install` for the Bun command. `playwright-core` doesn't download a browser.

Run the [browser-free smoke test in step 4](docs/llm-install.md) with `DIR="$(pwd -P)"`. Expect `claude.design-mcp: 17 tools`. Then register the server in your client and sign in as described below.

## Client configuration

Replace `/ABS/PATH/claude.design-mcp` with the absolute path printed by `pwd -P`. Merge the entry into your existing config, then restart the client. For a non-default Chrome path, see step 5 of the [installation guide](docs/llm-install.md).

### Claude Code

```bash
claude mcp add --scope user --transport stdio claude-design -- node /ABS/PATH/claude.design-mcp/src/server.mjs
claude mcp list
```

### Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.claude-design]
command = "node"
args = ["/ABS/PATH/claude.design-mcp/src/server.mjs"]
startup_timeout_sec = 30
tool_timeout_sec = 360
```

### OpenCode

Check `opencode --version`. Use one format in `~/.config/opencode/opencode.json` or `opencode.jsonc`.

V2 (`mcp.servers`): the default execution timeout is 12 hours. This example sets it to six minutes.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "claude-design": {
        "type": "local",
        "command": ["node", "/ABS/PATH/claude.design-mcp/src/server.mjs"],
        "timeout": { "execution": 360000 }
      }
    }
  }
}
```

V1 (legacy `mcp.<name>`):

```json
{ "mcp": { "claude-design": { "type": "local", "command": ["node", "/ABS/PATH/claude.design-mcp/src/server.mjs"], "enabled": true, "timeout": 360000 } } }
```

### Cursor

`~/.cursor/mcp.json`:

```json
{ "mcpServers": { "claude-design": { "type": "stdio", "command": "node", "args": ["/ABS/PATH/claude.design-mcp/src/server.mjs"] } } }
```

### Claude Desktop

On macOS, open `~/Library/Application Support/Claude/claude_desktop_config.json` or choose Settings > Developer > Edit Config.

```json
{ "mcpServers": { "claude-design": { "command": "node", "args": ["/ABS/PATH/claude.design-mcp/src/server.mjs"] } } }
```

If the app can't find Node.js, replace `node` with the absolute path from `which node`. Quit the app completely and relaunch it.

### Tool-call timeouts

Allow at least 360 seconds per tool call. `design_login` can wait up to 290 seconds for you to sign in, `design_check` accepts `waitSec` up to 240, and create, pull and preview can exceed 60 seconds. Startup timeouts are separate in most clients.

| Client | Tool-call timeout setting | Default | What to do |
|---|---|---|---|
| Claude Code | `MCP_TOOL_TIMEOUT` in ms, set for the `claude` process or in `~/.claude/settings.json` `env` | 100,000,000 ms | Nothing, unless you lowered it. Keep it at `360000` or more. |
| Codex CLI | `tool_timeout_sec` per server, in seconds | 60 s | Set `tool_timeout_sec = 360`. |
| OpenCode V2 | `timeout.execution` per server or `mcp.timeout.execution`, in ms | 12 hours | Nothing, unless you lowered it. |
| OpenCode V1 | Per-server `timeout` or `experimental.mcp_timeout`, in ms | 60,000 ms | Set `"timeout": 360000`. |
| Cursor | Not documented officially | - | - |
| Claude Desktop | Not documented officially | - | - |

## First sign-in

From the repository, run the following command or call `design_login` in your client:

```bash
node src/server.mjs login
```

A visible Chrome window opens only if the dedicated profile is signed out. Sign in to claude.ai yourself. The server then reuses the profile headlessly by default. To add another account, call `design_login({"account":"<name>"})`.

**AI agents must never enter credentials or verification codes, read cookies or open the Chrome profile directory.**

## Tools

| Tool | Purpose |
|---|---|
| `design_login` | Start human sign-in if needed and report the masked account email. |
| `design_accounts` | Check sign-in status, quota, blocked accounts and the recommended account. |
| `design_list` | List artifacts with optional file statistics. |
| `design_create` | Create or reuse an artifact with a prompt and optional attachments. |
| `design_variants` | Submit variants asynchronously, up to three at a time. |
| `design_iterate` | Send a follow-up prompt to an existing artifact. |
| `design_pull` | Download files by project ID or name. Plain pulls can save revisions. |
| `design_preview` | Render a PNG of a page or a selected region. |
| `design_get` | Read one artifact file. |
| `design_status` | Get a conversation summary and the last speaker's role. |
| `design_check` | Check generation progress and whether the project needs input. |
| `design_edit` | Apply and verify literal file edits in a turn that counts against usage. |
| `design_delete` | Delete a remote artifact. Requires an explicit user request and `confirm: true`. |
| `design_system_sync` | Sync and verify a package, or just check it with `verifyOnly: true`. |
| `design_system_list` | List the account's design systems. |
| `design_history` | Read prompt turns and costs, including prompts entered on claude.ai. |
| `design_usage` | Check today's artifact publish count and remaining allowance per account. |

### Typical workflow

1. Call `design_create` with `{"prompt":"Design a pricing card","withoutDesignSystem":true,"wait":false}`. Keep the returned `projectId`.
2. Call `design_check` with that ID while the status is `generating`. If it returns `awaiting_input`, ask the user for an answer.
3. Once the status is `done`, call `design_pull` with the ID to inspect the files locally.
4. Send feedback with `design_iterate` using the same ID and `wait: false`, then check again.

## CLI

Run these from the repository. Replace `<projectId>` with an actual ID before running the last two commands.

```bash
node src/server.mjs list --details
node src/server.mjs list-systems
node src/server.mjs check <projectId>
node src/server.mjs pull <projectId>
```

## Key environment variables

| Variable | Default and purpose |
|---|---|
| `CLAUDE_DESIGN_CHROME` | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, the executable. |
| `CLAUDE_DESIGN_PROFILE` | `~/.cache/claude-design-mcp/chrome-profile`, the main account's dedicated profile. |
| `CLAUDE_DESIGN_CDP_PORT` | `9377`, the main account's debugging port. |
| `CLAUDE_DESIGN_STATE_DIR` | `~/.cache/claude-design-mcp`, session and artifact indexes and quota cache. |
| `CLAUDE_DESIGN_DIR` | Current working directory, the output root for pulls and previews. |
| `CLAUDE_DESIGN_HEADLESS` | On. Set `0` to use an off-screen Chrome window. |
| `CLAUDE_DESIGN_IDLE_CLOSE_MS` | `1200000` (20 minutes), MCP only. Set `0` to keep Chrome running. |
| `CLAUDE_DESIGN_HISTORY_DIR` | `~/.local/share/opencode-dashboard/claude-design-history`, local call history. |
| `CLAUDE_DESIGN_SELECTION_CONFIG` | `${XDG_DATA_HOME:-~/.local/share}/opencode-dashboard/auto-switch.json`, account selection rules. |
| `CLAUDE_DESIGN_AUTO_APPROVE` | On. Set `0` to disable automatic Cowork tool approvals and the switch to `bypassPermissions`. |

The author's `opencode-dashboard` integration is optional. The server works independently, uses defaults for missing settings files and lets you override these paths. See the [full operator reference](docs/reference.md) for all variables and options.

## Data and privacy

The Chrome profile holds your sign-in session. Account tools never return cookies or raw email addresses. Keep the profile, state directory and call history private: `events.ndjsonl` in the history directory records prompts verbatim.

Pulled files and previews normally go under `<CLAUDE_DESIGN_DIR>/<project>/`. Plain pulls save changed revisions under `<CLAUDE_DESIGN_DIR>/.revisions/<projectId>/<revisionId>/`. Passing `dir` or requesting a ZIP skips the snapshot.

## Troubleshooting

- **Chrome not found:** Set `CLAUDE_DESIGN_CHROME` to the absolute executable path in the server environment.
- **Port 9377 in use:** Set `CLAUDE_DESIGN_CDP_PORT` to a free port for both the CLI and the client.
- **Signed out or session expired:** Run `node src/server.mjs login` again.
- **Headless Chrome rejected:** Set `CLAUDE_DESIGN_HEADLESS=0` and restart the client.
- **Client times out:** Check the tool-call timeout, not just startup. Use `wait: false` and poll `design_check` for long generations.

## License

[MIT](LICENSE)
