# Install claude.design-mcp as a coding agent

## Rules for the agent

- Never enter credentials or two-factor codes. Never read cookies or open, list or copy `chrome-profile*` directories. Ask before the human step. Don't run generation tools to test installation.
- Back up each existing client config before changing it, including through a CLI. Merge only the `claude-design` entry. Keep other servers, comments and formatting intact. Don't print config contents or secrets.
- Stop and report missing prerequisites or failed checks. Ask the user which clients to configure if more than one is present, and ask about any unclear install path. Don't guess or overwrite conflicting entries.
- Don't run `npm publish`. Install from the repository. Use the same shell throughout or restore the absolute paths between steps.

## 1. Check prerequisites

```bash
uname -s
node --version
command -v node
bun --version || npm --version
git --version
DEFAULT_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
CHROME="${CLAUDE_DESIGN_CHROME:-$DEFAULT_CHROME}"
if [ ! -x "$CHROME" ]; then CHROME=$(command -v google-chrome || command -v google-chrome-stable); fi
test -f "$CHROME" && test -x "$CHROME" && printf 'Chrome: %s\n' "$CHROME"
```

Expect Node.js v22 or later, Bun or npm, Git and an absolute Chrome executable path. If Chrome isn't found, ask for its location and verify it with `test -x` before continuing. Record a non-default path for `CLAUDE_DESIGN_CHROME`. Don't launch Chrome. Confirm the user has claude.ai Design access.

These shell commands target macOS (`Darwin`, tested) and Linux (`Linux`, set the Chrome path). Check `test -x /usr/bin/zip` if the user needs design-system sync or ZIP pulls. Stop on other systems. Windows is untested.

## 2. Choose the install directory

Use the user's chosen absolute directory if supplied. Otherwise use:

```bash
DIR="$HOME/.local/share/mcp-servers/claude.design-mcp"
REPO='https://github.com/coin-seeker/claude.design-mcp.git'
if [ -e "$DIR" ]; then
  git -C "$DIR" rev-parse --show-toplevel
  git -C "$DIR" remote get-url origin
  git -C "$DIR" status --short --branch
fi
```

Expect no output for a new directory. For an existing one, verify the repository root is exactly the chosen path, `origin` points to `coin-seeker/claude.design-mcp` on GitHub and the clean `main` branch tracks `origin/main`. Stop on a mismatch or local changes. Never delete or reset an existing directory.

## 3. Clone or update and install dependencies

```bash
if [ -d "$DIR" ]; then
  git -C "$DIR" pull --ff-only
else
  git clone "$REPO" "$DIR"
fi
```

Only after success, run:

```bash
cd "$DIR" && DIR="$(pwd -P)" && test -f src/server.mjs && printf 'Install: %s\n' "$DIR"
```

Expect the absolute checkout path. Install with Bun if available, otherwise npm:

```bash
if command -v bun >/dev/null; then bun install --frozen-lockfile; else npm install; fi
```

Expect exit code 0. `playwright-core` uses installed Chrome. Don't install a separate browser.

## 4. Smoke test without a browser

Use the absolute `DIR` from step 3. This sends only `initialize`, `notifications/initialized` and `tools/list` over stdio. It doesn't call a tool or require login.

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}' '{"jsonrpc":"2.0","method":"notifications/initialized"}' '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' | node "$DIR/src/server.mjs" | node -e 'const rows=require("node:fs").readFileSync(0,"utf8").trim().split("\n").map(JSON.parse); const name=rows.find(r=>r.id===1)?.result?.serverInfo?.name, tools=rows.find(r=>r.id===2)?.result?.tools; if(name!=="claude.design-mcp" || !Array.isArray(tools) || tools.length!==17) throw Error("Unexpected MCP response"); console.log(`${name}: ${tools.length} tools`)'
```

Expect `claude.design-mcp ready (stdio)` on stderr, `claude.design-mcp: 17 tools` on stdout and exit code 0. Stop if the name or count differs. This checks discovery, not account access.

## 5. Register the server

Identify installed clients from the commands and configuration paths below. Ask which to use if the choice isn't unique. Don't assume that the agent running this guide is the target client.

```bash
for client in claude codex opencode cursor; do command -v "$client"; done
```

Before **each** edit, set `FILE` to the absolute config path for that client, expanding `~` with `$HOME`. For Claude Code user scope, check the active user config (normally `$HOME/.claude.json`). If the path is uncertain, stop and ask. Back up existing files first:

```bash
if [ -f "$FILE" ]; then
  BACKUP="$FILE.bak.$(date -u +%Y%m%dT%H%M%SZ)"
  test ! -e "$BACKUP" && cp -p "$FILE" "$BACKUP" && printf 'Backup: %s\n' "$BACKUP"
else
  mkdir -p "$(dirname "$FILE")"
fi
```

Expect a backup path for an existing file. Stop on failure. Record new files separately. Skip unchanged entries. Replace `/ABS/PATH/claude.design-mcp` with the actual value of `DIR`, not a literal variable or `~`. Use `command -v node` for the absolute executable if a client lacks the shell's PATH.

The examples assume the default macOS Chrome path. **Only if `CHROME` differs**, use the alternate Claude Code command or add the indicated environment field inside the server entry, replacing `/ABS/CHROME` with the verified path.

### Claude Code

Run exactly one add command:

```bash
claude mcp add --scope user --transport stdio claude-design -- node "$DIR/src/server.mjs"
```

For non-default Chrome instead:

```bash
claude mcp add --scope user -e CLAUDE_DESIGN_CHROME="$CHROME" --transport stdio claude-design -- node "$DIR/src/server.mjs"
```

Expect `claude mcp list` to include `claude-design`. The default tool-call timeout is sufficient. If overridden, allow at least `360000` ms via `MCP_TOOL_TIMEOUT` in the `claude` process, not the server.

### Codex CLI

Merge into `~/.codex/config.toml`. For non-default Chrome add `env = { CLAUDE_DESIGN_CHROME = "/ABS/CHROME" }` in this table.

```toml
[mcp_servers.claude-design]
command = "node"
args = ["/ABS/PATH/claude.design-mcp/src/server.mjs"]
startup_timeout_sec = 30
tool_timeout_sec = 360
```

### OpenCode

Check `opencode --version` and the active schema in `~/.config/opencode/opencode.json` or `opencode.jsonc`. Choose only one format. For non-default Chrome add `"environment": { "CLAUDE_DESIGN_CHROME": "/ABS/CHROME" }` alongside `command`.

V2 uses `mcp.servers`. Its 12-hour execution default is enough. The example sets six minutes explicitly:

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

V1 uses the legacy `mcp.<name>` form. Raise the timeout to `360000` ms:

```json
{ "mcp": { "claude-design": { "type": "local", "command": ["node", "/ABS/PATH/claude.design-mcp/src/server.mjs"], "enabled": true, "timeout": 360000 } } }
```

### Cursor

Merge into `~/.cursor/mcp.json`. For non-default Chrome add `"env": { "CLAUDE_DESIGN_CHROME": "/ABS/CHROME" }` alongside `args`.

```json
{ "mcpServers": { "claude-design": { "type": "stdio", "command": "node", "args": ["/ABS/PATH/claude.design-mcp/src/server.mjs"] } } }
```

### Claude Desktop

On macOS use `~/Library/Application Support/Claude/claude_desktop_config.json` (Settings > Developer > Edit Config). Prefer the absolute Node.js path from `which node`. For non-default Chrome add `"env": { "CLAUDE_DESIGN_CHROME": "/ABS/CHROME" }` alongside `args`.

```json
{ "mcpServers": { "claude-design": { "command": "node", "args": ["/ABS/PATH/claude.design-mcp/src/server.mjs"] } } }
```

### Check the registration

Validate the edited config in its original format. Expect one `claude-design` entry per selected client and no unrelated changes. Official documentation hasn't confirmed timeout settings for Cursor or Claude Desktop. Don't add speculative keys.

Tell the user to restart their client (fully quit and reopen Claude Desktop) and look for `claude-design` and its tools. Don't restart a running client yourself.

## 6. Human step: sign in to claude.ai

Pause and ask the user to sign in personally. Give them this command with the real absolute path. For non-default Chrome, prefix it with `CLAUDE_DESIGN_CHROME="/ABS/CHROME"` using the actual executable path.

```bash
node "/ABS/PATH/claude.design-mcp/src/server.mjs" login
```

Alternatively, ask for explicit permission to call `design_login` from the configured client. It opens a visible window only if signed out and waits for the human. Leave all sign-in and verification to the user. Expect a masked account email on success. The server reuses the signed-in profile headlessly by default.

## 7. Report the result

Distinguish verified steps from pending user actions. Don't claim sign-in or generation worked based on the smoke test.

```text
Install path:
OS, Node.js, Bun or npm, Git versions and Chrome path:
Clients and versions:
Config files changed or created and corresponding backup paths:
Smoke result (server name, tool count, exit code):
Client discovery and sign-in status (verified or pending):
Next user action (restart client, sign in, or resolve a blocker):
```

See the [README](../README.md), [operator reference](reference.md), [preview and pull guide](preview-and-pull.md) and [MIT license](../LICENSE).
