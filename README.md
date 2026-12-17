# claude.design-mcp

An MCP that drives the **real** [Claude Design](https://claude.ai/artifacts/design) web app from your
editor/agent — log in once, then **create**, **iterate on**, and **pull** designs that
Claude Design generates **on your own account** (not a local imitation).

## Migrating from standalone Claude Design (closes 2026-12-14)

Version **0.15.1** uses claude.ai **Design artifacts**, backed by a Cowork session or
Chat conversation, rather than the retiring standalone `claude.ai/design` service.
`projectId` is now the artifact UUID; old standalone ids are not interchangeable.
Legacy standalone projects remain available as **local pulls**, not automatically
converted artifacts. Only the `CLAUDE_DESIGN_BACKEND=standalone` rollback and legacy
`/design/p/` links still depend on that service.

The migration progressed in these releases:

- **0.7.0:** artifacts became the default backend. Six design systems were migrated
  on 2026-10-09, then re-synced through the artifacts-native path.
- **0.8.0:** `design_system_sync` attaches a package zip to a Design System Cowork
  session (now also Chat), publishes an artifact and verifies SHA-256 file hashes.
  No standalone upload, migration API or Claude Code `/design-sync` is involved.
  Preserve `.design-sync/config.json`: `artifactId` pins main and `artifactIds.sub`
  pins sub. Sync reads these pins but never writes them. A verified precheck skips
  the generation turn; see [Design-system sync](#design-system-sync).
- **0.8.1:** all generation paths default to **Opus 5.5 / extra**, including edit
  and design-system sync.
- **0.16.0:** any number of extra accounts — `design_login({account:"<new name>"})`
  registers one (own profile, CDP port from `9379`); `sub` is unchanged.
- **0.9.0:** optional `account: "main" | "sub"` isolates sub in `chrome-profile-sub`
  on CDP `9378`; project-id follow-ups resolve the account from the local index.
  Sub is opt-in (or chosen by the skill when `design_usage` shows main short of publishes). Chat surfaces (`/chat/<uuid>?artifact=<id>`) are also supported.
- **0.9.1:** Chat live status uses the conversation list's `workspace_session_id`
  to read the backing session; idle `review_ready` is a finished bucket alongside
  `completed` and `blocked`. Message-based checks remain the discovery-failure fallback.
- **0.9.2:** artifacts-only tool metadata is concise; standalone metadata is unchanged.
- **0.9.3:** the artifacts design-system picker re-reads the menu after every click, so a
  system other than the preselected one (and `withoutDesignSystem`) is applied reliably.
  A create that fails before sending also deletes its Cowork session, not just the artifact.
- **0.10.0:** `design_system_sync` accepts native Design System packages (bundle, list-shaped
  tokens, removals); see [Design-system sync](#design-system-sync).
- **0.11.0:** CLI calls are recorded, `design_history` reads artifact prompt turns, and
  `design_list` can include Design System artifacts.
- **0.12.0:** the session Chrome runs headless by default with the headed Chrome UA;
  `CLAUDE_DESIGN_HEADLESS=0` restores the off-screen window.
- **0.13.0:** the MCP server closes an idle session Chrome after 20 minutes
  (`CLAUDE_DESIGN_IDLE_CLOSE_MS`); the next call relaunches it headless.
- **0.14.0:** preview paths accept query/hash state and optional CSS-pixel `clip`;
  successful MCP pulls return their snapshot `revision` (string or null).
- **0.15.0:** artifacts `design_check` reads session first (no events while generating,
  newest-first events back to the latest prompt once idle) and retries one transient
  timeout; async create/iterate close the Cowork page after submit and a 30 s completion
  monitor on the shared RPC tab replaces the held page.
- **0.15.1:** pull/preview download uploaded blobs from the frame's versioned
  `/_f/<ver>/_blob/<id>` path (the bare `/_blob/<id>` answers 404 to the asset token), so
  pulled `.dc.html` images resolve to the local `_blob/` copies.
- **0.18.0:** Cowork tool permission prompts are auto-approved and the session switches to
  `bypassPermissions` right after submit (`CLAUDE_DESIGN_AUTO_APPROVE=0` opts out).
- **0.19.0:** create/iterate prompts end with a note asking Claude to batch Artifact publishes
  into one call (`CLAUDE_DESIGN_BATCH_PUBLISH=0` opts out), and `design_usage` reports today's
  publish count per account against the 200/day limit (UTC-midnight reset).
- **0.20.0:** every generation path (create, iterate, variants, edit, design-system sync)
  defaults to **Fable 5.2 / extra**; the composer menu no longer offers Fable 5.1.
- **0.21.0:** the default effort is **high** (was extra) on every generation path; the default
  model stays Fable 5.2. An iterate or edit that names no effort on a conversation without an
  effort control runs at that session's own effort instead of failing.
- **0.22.0:** design-system sync accepts `verifyOnly:true` / CLI `--verify-only` to compare
  published files without opening a chat, zipping, updating the local index or publishing.
  Standalone rejects this option.
- **0.23.4:** call history records the requested `effort` next to `model` (null when the call named none), so the dashboard can show which effort a draft was generated with.
- **0.23.3:** the `design_login` window starts without `--disable-blink-features=AutomationControlled`, and nothing attaches to it over CDP until the profile holds a claude.ai session cookie (read from the browser target, never from the sign-in page). Sign-in was refused in a login window that had the flag and an attached client.
- **0.23.2:** design-system sync counts a reopened Design System chat that is not persisted yet (404 `chat_conversation_not_found` before the first prompt) as zero prompts instead of failing.
- **0.23.1:** design-system sync to an existing Design System proceeds when its reopened chat composer has no effort control (the conversation keeps its own effort; result `effortApplied: false`). A new Design System still requires the effort control.
- **0.23.0:** every generation path defaults to **Opus 5.5 / extra** (was Fable 5.2 / high).

## Using it from OpenCode (claude-design skill)

The MCP supplies tools; the OpenCode `claude-design` skill supplies the workflow.
Load `~/.config/opencode/skills/claude-design/SKILL.md` and the references it directs
you to. The `claude-design-worker` subagent owns waiting generation/sync work and
returns a text report, leaving the parent free to continue other work.

**Design-system first:** discover a synced system before generating. `design_create`
and `design_variants` require exactly one of `designSystem` or
`withoutDesignSystem: true`; intentional opt-outs may include
`withoutDesignSystemReason`. Do not silently generate an ungrounded brand design.

Typical skill-driven flow:

1. Worker submits `design_create({prompt, designSystem, wait:false})`.
2. Worker polls `design_check({projectId})`; report permission/input requests rather
   than approving them automatically.
3. On `done`, call `design_pull({projectId})` **without `dir` or `zip`**. The skill's
   dashboard-registration gate uses this default pull's returned `revision` and history record.
4. Review locally, then `design_iterate({projectId, prompt, wait:false})`, check and
   default-pull again. This is the skill policy; raw MCP create/iterate default to `wait:true`.

Omit `account` on new artifacts creates/variants to auto-select a quota-safe account (main first). Subsequent
project-id calls inherit the indexed account, while name-based calls need an explicit
account for non-main accounts. Defaults are **Fable 5.2 / extra**. Generation consumes usage;
`design_edit` also runs a turn rather than a free file-write RPC, and sync consumes
a turn unless its precheck skips (a corrective sync turn consumes more usage).

## Backends

`CLAUDE_DESIGN_BACKEND=artifacts` is the default; `standalone` is the legacy rollback.
Tool names and structural input schemas are identical (descriptions differ);
the backend is selected on each call.
An invalid backend value rejects calls, but does not prevent initialization or tool listing.

For artifacts, `projectId` is the artifact UUID, `sessionId` is the Cowork `cse_…` id,
and results identify `backend: "artifacts"`. Listing and generation URLs use
`https://claude.ai/cowork/<sessionId>?artifact=<projectId>`; an artifact without a known
session links to `https://claude.ai/code/artifact/<projectId>`. Standalone project URLs
remain `https://claude.ai/design/p/<projectId>`; ids from one backend are not interchangeable.

`design_check` reads the Cowork session and artifact manifest through APIs, without
navigating the project page or automatically approving permission requests. While the
worker is active (or the session requires action) it reads no events at all; once the
worker is idle it reads events newest-first only back to the latest real prompt and the
result before it, so one check costs 1–3 requests instead of every event page. A transient
timeout (`TimeoutError`, `signal timed out`, `Timeout <n>ms exceeded`) is retried once after
2 s; HTTP and login errors are not retried. `lastMessageRole` is `null` while generating:

| Status | Artifacts meaning |
|---|---|
| `awaiting_input` | Session requires action that is not a tool permission prompt (`requiresAction`: `{ type, toolName?, fields }` — `type` falls back to `unknown`, `fields` lists key names only, values are never copied), or the turn ended in bucket `blocked` with no new output (`problem: "need_input: <Claude's question>"`) |
| `generating` + `autoApproved` | A Cowork tool permission prompt (Bash, Write, …) was answered with allow (session rule) and the session switched to `bypassPermissions`; the turn resumes. `AskUserQuestion` and tool-less confirms stay `awaiting_input`. Off with `CLAUDE_DESIGN_AUTO_APPROVE=0` |
| `done` | Successful result after the latest real prompt, with non-empty output changed from the submission baseline (or no known baseline); a `blocked` bucket adds `problem: "need_input: …"` |
| `no_output` | Successful result, but empty output or the same signature as the baseline |
| `interrupted` | Error/non-success result, or an idle completed worker with a prompt but no result |
| `generating` | Worker is active and its latest event is within the stall threshold |
| `stalled` | No real prompt, or active worker whose last event exceeds the stall threshold |

Artifacts checks return `checkPath: "artifacts"`, `answeredQuestions: false`, and never
auto-resume; `resume_exhausted` belongs only to the standalone backend. Tool-result user
events and composer echoes (`<local-command-stdout>Set model…`) are not real prompts; zero-turn
`result` events are session handshakes. A worker counts as finished when it is idle in bucket
`completed`, `blocked` or `review_ready`. `costUsd` is the turn's cost (session `total_cost_usd` delta). `CLAUDE_DESIGN_STALL_MS` defaults to `600000` (10 minutes).

Artifacts pulls strip the manifest's `project/` prefix, write the Design runtime as
`support.js` next to each `*.dc.html`, download referenced assets into `_blob/`, and rewrite
successful blob references to relative paths. Failed downloads are reported in `errors`
and keep their original references. Zip pulls archive the same layout. Default pulls
(no explicit `dir` or `zip`) still create revision snapshots, including runtime and blobs.
Signatures hash sorted, prefix-stripped `path:sha256` pairs for `project/` files only.
Non-zip pulls also render the representative document (`*.dc.html` > `index.html` > other
`.html`, the dashboard's rule) at 1280×800 into a JPEG `.thumbnail` and return its path as
`thumbnail`. It is best-effort (a failed render removes any stale `.thumbnail` and the pull
still succeeds) and is not listed in `files`, so it never mints a revision. Older pull
directories get one with `node scripts/backfill-thumbnails.mjs [designsRoot] [--dry-run]`.

**`design_edit`** has no artifacts file-write API. It runs an
instructed Cowork/chat turn in a background operation page, requires each old string to occur
exactly once, then re-reads the file to verify the literal edits. It is not a direct RPC edit.

The local artifact/session index is
`~/.cache/claude-design-mcp/artifacts-index.json`; override its directory with
`CLAUDE_DESIGN_STATE_DIR`. It records names, sessions and submission baselines; writes
are atomic with private directory/file permissions (`0700`/`0600`).

## Accounts & auto-selection

Every tool accepts optional `account` (string). New `design_create` / `design_variants`
requests without `account` or `projectId` auto-select an account. Other project tools
default to main or the indexed project's account. Non-main accounts require the artifacts
backend: standalone rejects them with `<name> account requires the artifacts backend`.

| Account | Chrome profile | CDP port | Overrides |
|---|---|---|---|
| `main` | `~/.cache/claude-design-mcp/chrome-profile` | `9377` | `CLAUDE_DESIGN_PROFILE`, `CLAUDE_DESIGN_CDP_PORT` |
| `sub` | `~/.cache/claude-design-mcp/chrome-profile-sub` | `9378` | `CLAUDE_DESIGN_SUB_PROFILE`, `CLAUDE_DESIGN_SUB_CDP_PORT` |
| added (0.16.0) | `<state dir>/chrome-profile-<name>` | first free port from `9379` | edit `<state dir>/accounts.json` |

**Adding accounts (0.16.0):** call `design_login({account:"<name>"})` with a new name
(`^[a-z][a-z0-9-]{0,31}$`, e.g. `sub2`, `team-b`). It registers the account in
`<state dir>/accounts.json` (`{"v":1,"accounts":{"<name>":{"profile","port"}}}`,
atomic write, `0600`) with its own Chrome profile and the lowest CDP port from `9379`
not used by main, sub or another registered account, then opens that profile for login.
Registration is idempotent. Every other tool rejects an unregistered name with
`Unknown account: <name>. Known: main, sub, …` and never launches a browser, so a typo
cannot create an empty profile. `main` and `sub` stay built in with their existing
profiles, ports, environment overrides, index entries and `artifactIds.sub` pins.

Calls run in isolated async account contexts and reuse a separate session cache per
account. Resolution is explicit `account` > the `projectId` index entry's account >
main. Old entries without an account belong to main. Thus `design_pull({projectId})`
automatically follows a sub artifact created by this server. Name reuse is scoped to
the selected account; **name-based pull/preview resolve to main unless account is
given**. Use `design_login({account:"<name>", timeoutSec:180})` to report that account's
masked email and org. Login timeout is clamped to 30–290 seconds.

Explicitly routed calls keep their existing result shapes. Auto-selected create/variants
results add `account` and `accountSelection: {auto:true, account, skipped:[{account,blocked}]}`.
Account is recorded at the top
level of history, after `sessionId`, and appears in login/status/sync results and each
design/design-system list item.

### Login status, quota and selection (0.24.0)

`design_accounts({account?, refresh?, model?})` reports `checkedAt`, the requested model
(default `fable-5.2`), resolved `thresholds` (including `autoSelect`), `recommended` and
`accounts`. Each account includes `chromeRunning`, `loginWindowOpen`, nullable `loggedIn`,
`expiresAt`, `emailMasked` (`abc•••@domain`), `tier`, `session`, `publish`, `blocked`,
`checkedAt`, `stale` and an optional `error`. `recommended` is the first registered account
with no block reasons, or null. Cookie values and raw emails are never returned or stored.
Last-known state is persisted privately in `<state dir>/account-status.json` (0600).

`session` has nullable `fiveHourPct`, `fiveHourResetsAt`, `weeklyPct`, `weeklyResetsAt`,
`fableWeeklyPct`, `fableWeeklyResetsAt`, `tier`, plus `checkedAt`. `publish` has `publishes`,
`remaining`, `limit`, `limitHit`, `checkedAt`, `stale`. A passive poll never launches a stopped
Chrome: it returns stale cached state. `refresh:true` or an explicit account permits
headless launch. An existing visible login window is checked only through browser-target
cookie metadata, never a page attachment or a session/usage launch.

Selection reads `claudeDesign` from `CLAUDE_DESIGN_SELECTION_CONFIG`, otherwise
`${XDG_DATA_HOME:-~/.local/share}/opencode-dashboard/auto-switch.json`:

```json
{"claudeDesign":{"autoSelect":true,"thresholds":{"publishPct":95,"fiveHourPct":95,"weeklyPct":95,"fableWeeklyPct":95}}}
```

Each missing/invalid field independently falls back to the default above. Thresholds are
integers from 1 to 100. Accounts are checked lazily, main first. Logged-out accounts block;
publish blocks on `limitHit`, utilization at/above the threshold, or fewer than `turns*10`
remaining publishes. Weekly and non-null 5-hour utilization at/above their thresholds block
every model. The Fable weekly threshold applies only to Fable. Reasons include measurements,
thresholds and reset times. Unknown quota on a logged-in account is a `quota unknown` note,
not a block. Variants reserve their clamped count (default 3, maximum 4); creates reserve 1.

If none qualifies, the error is:

```text
No Claude Design account is available for <family>: main — <reasons joined "; ">; sub — <…>. Publish limits reset at <resetsAt> (09:00 KST); thresholds are set in the dashboard auto-switch settings.
```

`autoSelect:false` uses main with no probes. Explicit `account` bypasses selection checks.
Existing-project iterate/edit/check routing is unchanged. Later auto-selected failures are
prefixed `[account auto-selected: <name>; skipped: <a(reasons)…|none>] ` and history still
records the selected account. No call migrates a project between accounts.

`design_usage` now counts chat-surface `publish_files` / `copy_file` as well as Cowork
`Artifact` publishes, deduping shared sessions account-wide. Each entry includes `session`
and `blocked`, the reasons the default model is unavailable. Both `design_usage` and
`design_accounts` report `blockedScope` per account: `none` means no block, `fable`
excludes only Fable from automatic selection (Opus, Sonnet and Haiku remain eligible),
and `all` excludes the account for every model. Mutations dirty the usage cache; terminal
checks and waited create/iterate calls queue a recount (at most one running and one queued
per account). Normal usage reads retain the five-minute TTL, but dirty entries recount.

**0.25.2:** `design_accounts({includeUsage:false})` checks login without fetching fresh
quotas, even with `refresh:true`. Usage remains enabled by default. Expired `sessionKey`
cookies no longer count. `design_login` saves the earliest valid expiry and closes the
visible login window on cancellation only if the account is still signed out.

**0.25.0:** `design_accounts` returns a top-level `serverVersion`. If it's absent,
treat the hub as older than 0.25.0. Session setup now reports a logged-out account after
two consecutive checks without a `sessionKey` cookie or two consecutive HTTP 401 probes
instead of waiting the full 45 seconds. Concurrent `ensureSession` calls share one
in-flight operation per account and visibility mode (singleflight).

Sync a package to another account with `node src/server.mjs sync <dir> --account <name>` or
`design_system_sync({dir:"<dir>", account:"<name>"})`. Main keeps the existing
`.design-sync/config.json` `artifactId` pin; any other account uses `artifactIds.<name>`
(e.g. `artifactIds.sub`). With no valid
pin, sync matches the title in that account or creates a new artifact. The server
never writes this config or the package directory. An already verified target returns
`ok:true, skipped:true, created:false` without opening an operation page or sending
a Cowork turn. Verification checks verbatim file hashes, README presence, index title,
list-shaped color tokens when required, and absence of index `editing`/`source` keys.
CLI result lines include `account` and `skipped`.

### Chat and Cowork surfaces

The artifacts backend detects the surface opened by claude.ai: Cowork uses
`/cowork/cse_…?artifact=<id>`, while Chat uses `/chat/<conversationUuid>?artifact=<id>`.
The local index stores `surface` and `chatId` so later iterate/check/status calls use
the same conversation. Chat message reads use the credentials-only conversation API.
Chat submissions are confirmed by increased human-message count; prep tool messages
before the first human do not count as a turn. Terminal `end_turn`/`stop_sequence`
messages produce done/no_output according to the artifact signature; `max_tokens` and
`refusal` are interrupted. Human senders are reported as `user`.

Chat checks discover and cache `workspaceSessionId` from up to four 50-item pages of
the credentials-only conversation list, then read that backing session through CCR.
An active session reports pending action types or generating/stalled using its latest
event and `CLAUDE_DESIGN_STALL_MS` (10 minutes by default); iterate also respects known
session activity. An idle finished session uses terminal chat messages, allowing 60 seconds
from the newer of its latest event and the prompt's creation time for a delayed reply,
then reporting `interrupted` with `problem: "idle_without_result"`. Discovery/read failures
fall back to messages and `CLAUDE_DESIGN_CHAT_STALL_MS` (30 minutes by default).

Chat results omit `sessionId` and `costUsd`; existing URL fields point at the Chat
conversation. No surface/chatId fields are added to strict tool results. Cowork
result contracts remain unchanged. If creation fails before sending a prompt, the
artifact id is recovered from the URL even if conversation navigation did not finish,
and the blank artifact and its local index entry are cleaned up.

## How it works

- It drives **your own logged-in Chrome** (a dedicated profile) over CDP with
  [`playwright-core`](https://www.npmjs.com/package/playwright-core), and talks to the real
  frame and Cowork session APIs as **you**, through your browser session. The selectable
  standalone backend uses the `claude.ai/design` "Omelette" API instead.
- **Generation is triggered the way the website does it** — your prompt is typed into the
  design composer and submitted; the tool then waits for the turn to finish (the
   Cowork session result + artifact signature; standalone uses `ReleaseTurn` and file-tree stability) and reports the files Claude Design
  wrote. Files are pulled back to local on request.
- Artifacts metadata and deletes use frame APIs; downloads use manifest file URLs.
  Standalone metadata, files, deletes, and direct file edits use the JSON RPCs
  (`CreateProject` / `ListFiles` / `GetFile` / `EditFile` / `DeleteProject`),
  run in-page so they share your session + Cloudflare clearance.
- Focus-free reads use an existing claude.ai page without navigating or focusing it. If none
  exists, CDP creates one background target; subsequent reads reuse that target.
- **Not a `claude -p` mimic.** Every design is produced by claude.ai itself.

## Official Design MCP and protocol verdict (2026-08-12)

This project is an independent CDP browser-automation MCP. It does not call the official
`api.anthropic.com/v1/design/mcp` endpoint. As described in [How it works](#how-it-works), it
uses `playwright-core` and CDP to drive a real Chrome session that is already logged into the
actual claude.ai web app. The dated export example below describes the standalone backend.

The claude.ai/design UI's **Create prompt for Claude Code** export message hands off a project
URL in the form `https://claude.ai/design/p/<projectId>`. For this server, the matching flow is
to extract `<projectId>` from that URL and call `design_pull`. The official Design MCP is not
needed to receive the generated files.

The MCP protocol revision discussed around 2026-07-28, including the stateless wire-protocol
change adopted by some MCP ecosystems, has no practical effect on the current OpenCode stdio
client integration or tool contract. This server responds to initialization with the fixed
`protocolVersion: "2024-11-05"` handshake.

Re-review this verdict if any of these conditions occurs:

1. The OpenCode MCP client drops support for the older handshake version this server returns.
2. The project decides to replace its CDP browser-automation approach with the official
   `api.anthropic.com/v1/design/mcp` endpoint.
3. claude.ai changes its authentication or session model in a way that affects the CDP-driven
   login flow.

## Tools

| Tool | Does |
|------|------|
| `design_login` | One-time: open Chrome to log into Claude Design (session persists) |
| `design_list` | List your Design artifacts (standalone: projects); `details?: true` includes file count, remote update time and signature; `includeDesignSystems?: true` appends Design System instances |
| `design_create` | Create a project and generate a design from a prompt — `prompt`, **`designSystem` XOR `withoutDesignSystem: true`** (+ `withoutDesignSystemReason?`), `name?`, `wait?`, `model?`, `fresh?`, `attachments?` (local file paths uploaded with the first prompt; CLI `--attach <path>` repeatable) |
| `design_variants` | Generate multiple design variants of one prompt in parallel — `prompt`, **`designSystem` XOR `withoutDesignSystem: true`** (+ `withoutDesignSystemReason?`), `count?`, `axis?`, `name?`, `preview?`, `model?` |
| `design_iterate` | Send a follow-up prompt to modify a design — `projectId`, `prompt`, `wait?`, `model?`, `designSystem?` |
| `design_pull` | Download a project's files to local — `projectId` or `name`, `dir?`, `zip?` |
| `design_preview` | Render project HTML to a PNG — `projectId` or `name`, `path?` (query/hash allowed), `dir?`, `width?`, `height?`, `clip?` |
| `design_get` | Read one file from a project — `projectId`, `path` |
| `design_status` | Report a project's chat/turn state — `projectId` |
| `design_check` | Poll by `projectId`. Artifacts use the status mapping above (session-first, 1 to 3 requests, one retry on transient timeout), `checkPath: "artifacts"`. Set `waitSec` (0 to 240, 0 checks once) to recheck every 15 seconds while `generating` and return immediately on any other status. Only calls with `waitSec` report `waitedSec` (seconds spent sleeping). `includeFiles` defaults to `true`; `false` omits `files` but keeps `fileCount` and `progress` (worker status, status bucket, last event time, elapsed seconds, change since submission and file count). Standalone may recover via `held`, `rpc`, or `ui` |
| `design_edit` | Verified literal file edits via a usage-consuming Cowork turn (standalone: direct RPC) — `projectId`, `path`, `edits` |
| `design_delete` | Delete a project — `projectId`, `confirm` (must be `true`; the call is rejected without it) |
| `design_system_sync` | Create or update a **Design System artifact** through a usage-consuming Cowork turn — `dir`, `model?`, `effort?`, `timeoutMs?` (standalone: Claude Code `/design-sync`) |
| `design_system_list` | List Design System instances (name + id + optional publication/default fields); standalone follows the project list |
| `design_history` | Read prompt turns, assistant replies and turn results for an artifact; artifacts backend only |
| `design_usage` | Today's Artifact publish count per account (limit 200, resets UTC midnight). `account?` counts that account and may launch its Chrome; `refresh?` forces a recount for eligible accounts. Without `account`, recounts run in parallel and overlapping polls with the same refresh mode share one recount. Accounts due for a recount whose Chrome is stopped or showing a login window return the cached count with `stale: true`. A `publish 429` seen today marks the account `limitHit`. For `blocked` and `blockedScope`, `loggedIn` comes from persisted account state, but a successful recount counts as signed in. Cached 5 min in memory and `~/.cache/claude-design-mcp/usage.json`; artifacts backend only |

Every tool also accepts an optional `caller` object — `{ directory, sessionID, agent, project? }` — that
the MCP client may inject to say who is calling. It is never a generation argument: the dispatcher strips
it before the handler runs and only records it in the call history.

## Call history

Every `tools/call` dispatch appends exactly one JSON line to
`~/.local/share/opencode-dashboard/claude-design-history/events.ndjsonl` (dir `0700`, file `0600`;
override the folder with `CLAUDE_DESIGN_HISTORY_DIR`), so a prompt history survives across MCP restarts.
A line carries `v`, `eventId`, `seq`, `ts`, `tool`, `durationMs`, `ok`, `error`, `projectId`, `projects`,
`projectName`, `prompt` (verbatim, never truncated), `model`, `effort` (requested, null when unnamed), `designSystem`, `withoutDesignSystem`,
`withoutDesignSystemReason`, `wait`, `attemptId`, `caller`, `pullKind`, `revision`, `backend`, `sessionId`, `account`, and a whitelisted `result` summary (counts, ids, file signature, and remote update time only — **never** file
contents, base64, or environment values). Recording is best-effort observability: a failed write only warns
on stderr and never turns a working tool call into an error. CLI `create`, `iterate`, `check`, `pull`,
`sync`, and `history` calls also record one line each. Their caller comes from the normalized
`CLAUDE_DESIGN_CALLER` JSON object, or defaults to `{ "agent": "cli" }`; set
`CLAUDE_DESIGN_CLI_HISTORY=0` to disable CLI recording. A sync result with `ok: false` is recorded
as a failed call, including its error.

### Revision snapshots

A successful plain `design_pull` (`pullKind: "default"` — no `dir`, no `zip`) also snapshots the pulled
manifest into `<CLAUDE_DESIGN_DIR>/.revisions/<projectId>/<revisionId>/`, outside the pulled tree, so a
design's edit history can be diffed later. `revisionId` is `<YYYYMMDDTHHmmssSSS>-<uuid8>` in UTC, so name
order is time order. Each folder carries a `.meta.json` with the per-file SHA-256 list, a total `hash`, and
`incomplete: true` when the pull reported partial file errors. The snapshot is staged in
`.staging-<revisionId>/` and atomically renamed, so listers only ever see finished revisions (skip any name
starting with `.`). A pull whose content hash and completeness both match the previous revision is skipped
and reports `revision: null`, meaning "unchanged — the previous revision is still current". Snapshot
failures are non-fatal in the same way: `revision: null` plus an stderr warning, pull success preserved.
Every successful MCP `design_pull` JSON response includes `revision` (string or null),
without changing the result recorded in history. Custom-dir and zip pulls return null;
null alone does not distinguish unchanged content, ineligible pulls or snapshot failures.

### Preview URL state and cropping

Both backends accept `path: "Stock Detail Tabs.html?stock=INTC&tab=earnings#B"`.
Only the bare file path is used for listing and asset lookup; the query/hash is appended
to the renderer's encoded local URL. The result's NFC-normalized `path` includes the
suffix, and the PNG name uses the bare path plus a sanitized, digest-tagged suffix so
different URL states do not overwrite each other. Unsuffixed filenames are unchanged.

Optional `clip: {x, y, width, height}` crops in document CSS pixels. All four values
must be finite numbers: x/y >= 0, width/height > 0, x + width <= 10000,
y + height <= 20000, and width * height <= 40M. Invalid clips fail before obtaining
a session or launching a renderer. Keep the requested rectangle inside the page;
`capturedSize` describes the requested crop, while `pageSize` remains the full page.
An intentional crop has `truncated:false`; without clip the existing automatic caps apply.
Preview owns a separate context and never navigates or closes the claude.ai session page.
See [preview and pull contracts](docs/preview-and-pull.md) for examples.

## Setup

### Focus-free reads

`design_list`, `design_pull`, `design_get`, `design_status`, `design_preview`, and
`design_system_list` run background APIs without focusing or navigating a visible tab.
`design_delete` uses the same background API path but **changes remote data**.
`design_edit` opens an operation page for a Cowork turn (standalone: focus-free RPC).
`design_preview` renders with a separate headless browser by default. Artifacts
`design_check` is API-only; standalone checks may use held pages or UI fallback.
Generation (`design_create`, `design_iterate`) uses its composer operation page.

### `design_list` details

Pass `{ "details": true }` (CLI: `list --details`) to receive `fileCount`,
`remoteUpdatedAt`, and `signature` for each ordinary project. Design systems do not
have these file stats. Artifacts signatures use sorted `path:sha256` pairs for project
files; standalone uses `path:version` pairs. Both match non-zip `design_pull` results.

`{ "limit": 20 }` (CLI: `list --limit 20`) reads only the first N projects —
standalone `ListProjects` returns favourites first, then the most recently viewed — so a limit of
20 costs one RPC. A limited read never replaces the cached full listing that
`design_pull` uses. With `details: true`, `{ "detailsFor": ["<projectId>", ...] }`
restricts the per-artifact manifests (standalone: `ListFiles`) to those ids; other items come back
without file stats.

```bash
bun install --frozen-lockfile  # installs playwright-core (NO browser download — uses your Chrome)
node --test test/               # full test suite (test/ is tracked)
node src/server.mjs login    # opens Chrome once; log into claude.ai (session is then reused, invisibly)
```

Register as a local MCP (opencode example):

```json
{ "mcp": { "claude-design": { "type": "local", "command": ["node", "/abs/path/claude.design-mcp/src/server.mjs"], "enabled": true } } }
```

## CLI

```bash
node src/server.mjs login
node src/server.mjs list
node src/server.mjs list --details
node src/server.mjs list --limit 20 --details
node src/server.mjs list --design-systems
node src/server.mjs list-systems
node src/server.mjs history <projectId>
node src/server.mjs create "simple pricing card" pricing --design-system "Frontend Design System"
node src/server.mjs create "minimal landing page for a coffee shop" coffee --model opus --without-design-system
node src/server.mjs iterate <projectId> "add a dark mode toggle to the header" --model sonnet
node src/server.mjs check <projectId>
node src/server.mjs pull <projectId|name>
node src/server.mjs preview <projectId|name> [outDir] [width]
node src/server.mjs delete <projectId>
node src/server.mjs sync <dir> [--account <name>] [--timeout-ms <ms>] [--verify-only]
```

CLI `list --design-systems` appends Design System instances to the project list. CLI
`history <projectId>` returns prompt turns for an artifacts project. Calls to `create`, `iterate`,
`check`, `pull`, `sync`, and `history` are recorded by default; set `CLAUDE_DESIGN_CLI_HISTORY=0`
to disable recording. Set `CLAUDE_DESIGN_CALLER` to a JSON caller object to override the default
`{ "agent": "cli" }` caller.

After the one-time `login`, reads reuse the Chrome session without changing the
frontmost tab. Generation still uses its composer page.

## Generation options

- `design_create`, `design_iterate`, and `design_variants` accept an optional `model`.
  Use a family (`opus`, `sonnet`, `haiku`, or `fable`) to select that family's newest
  version from the live composer menu. Pin a version with forms such as
  `fable-5.2`, `opus-5.5`, `opus-5`, `opus 5.0`, `claude-opus-5-5`, or
  `anthropic/claude-opus-5-5`. Without `model` the server defaults to `fable-5.2`.
  New family versions become available automatically when
  they appear in the site menu. If a requested version is unavailable, the error lists
  the live menu options. For CLI `create` and `iterate`, pass the same value to `--model`.
- `design_create` and `design_iterate` accept an optional `effort`: `low`, `medium`, `high`,
  `extra`, or `max`, matching the composer's Effort menu (`xhigh` is an alias of `extra`).
  Without `effort` every generation uses `extra`. If the composer cannot be set to the effort
  (explicit or default) the call fails before the prompt is sent, with the live options in the
  error. An existing conversation without an effort control runs at its session's effort: an
  iterate that names no effort uses it, and a named effort must match it. Effort is applied before submission. CLI: `--effort <value>`.
- `design_create`, `design_iterate`, and `design_variants` accept a `designSystem`
  (CLI `--design-system`), the name of one of the account design systems reported by
  `design_system_list`. It is matched case-insensitively, an unambiguous partial name works,
  and an unknown name errors with the list the composer offers. The chosen system replaces the
  org default rather than adding to it, and the result echoes the resolved name.
  Artifacts reselect the system on each requested turn, including iterate and name reuse;
  the call errors if no picker is shown. In the artifacts menu a click selects only that
  system and a click on the checked one clears it (trigger: `No design system`); a failed
  selection error lists every option with its checked state. The legacy standalone picker works only before
  a project has produced a design. `design_variants` grounds every variant in the same system.
- **Grounding is mandatory on `design_create` and `design_variants`.** Each call must carry
  exactly one of a non-blank `designSystem` or `withoutDesignSystem: true` (the boolean `true`,
  not `"true"` or `1`) — never both, never neither. A violation is refused with one fixed message
  that names `list_claude_synced_systems` / `design_system_list` as the way to discover the
  available names, and the refusal happens **before** a browser session, an operation page, or a
  project exists, so a rejected call leaves the account untouched. On `design_variants` the check
  runs above the fan-out, so a refused call creates zero projects instead of returning per-variant
  errors. An opt-out may carry a free-text `withoutDesignSystemReason`, which is only valid
  together with `withoutDesignSystem: true`; both are echoed in the result and recorded in the
  call history. The CLI equivalent is `create --without-design-system`; `iterate` rejects that
  flag as unknown. `design_iterate` is deliberately **not** grounding-gated.
- Artifacts `design_variants` submits every variant with
  `wait: false` and returns pending ids without previews — poll each with `design_check`.
- `design_variants` forces `fresh: true` on every project it creates. Each variant is named
  `<base>-v<N>`, and without `fresh` a rerun would reuse the same-named project from an earlier
  fan-out instead of producing independent variants.
- `design_create` and `design_iterate` accept `wait` (default `true`). Set `wait: false`
   to return after a confirmed Cowork submission (standalone: verified `Chat` POST and bounded question-form watch) with
  `{ submitted: true, pending: true }`; the CLI equivalent is `--no-wait`. A click or
   Enter press that does not confirm submission fails instead of reporting success.
- `design_create` with an explicit `name` is **find-or-create**: an existing project with
  that exact name is reused (newest wins on collisions) and the result carries
  `reused: true`, so repeated calls iterate one project instead of piling up duplicates.
  Pass `fresh: true` to force a new project. Without `name` (prompt-derived name), every
  call creates a new project as before.
- Poll with `design_check({projectId})` (CLI: `check <projectId>`). Artifacts use the
  API status mapping in [Backends](#backends). Tool permission prompts are auto-approved
  (create/iterate also switch the session to `bypassPermissions` right after submit);
  questions are never answered and turns are never auto-resumed.
  Legacy standalone may answer question forms, resume interruptions (up to three
  attempts, then `resume_exhausted`), or rerun failed verification checks (up to twice).

## Asynchronous workflow

```bash
# 1. Submit without waiting
node src/server.mjs create "카드 UI" my-card --no-wait --model opus --without-design-system
# → { projectId: "...", submitted: true, pending: true }

# 2. Continue with other work...

# 3. Call the MCP tool. Repeat sequentially while the status is generating.
# design_check({projectId, waitSec:180, includeFiles:false})
# → { status: "done", waitedSec: 15, fileCount: 1, progress: {...} }

# 4. Pull and preview the finished design
node src/server.mjs pull <projectId>
node src/server.mjs preview <projectId>
```

`notifications/cancelled` stops a `design_check` wait early. The shared hub can't
attribute an explicit cancellation to a single client, so the server still sends the
response and records the call in history.

## Requirements

- Node.js 22+ (uses built-in `fetch`/`WebSocket`; `playwright-core` is the only npm dependency)
- Google Chrome (the tools drive a dedicated Chrome profile)
- A claude.ai account with Design access (you log in once via `design_login`)

## Env

- `CLAUDE_DESIGN_BACKEND` — `artifacts` (default) or `standalone` (legacy service closes 2026-12-14)
- `CLAUDE_DESIGN_STATE_DIR` — artifact/session index directory (default `~/.cache/claude-design-mcp`)
- `CLAUDE_DESIGN_STALL_MS` — artifacts active-worker inactivity threshold (default `600000`)
- `CLAUDE_DESIGN_AUTO_APPROVE` — `0` disables auto-approving Cowork tool permission prompts and the post-submit `bypassPermissions` switch (default on)
- `CLAUDE_DESIGN_PROFILE` — dedicated Chrome profile dir (default `~/.cache/claude-design-mcp/chrome-profile`)
- `CLAUDE_DESIGN_CHROME` — path to Google Chrome (default: macOS Google Chrome)
- `CLAUDE_DESIGN_CDP_PORT` — remote-debugging port (default `9377`)
- `CLAUDE_DESIGN_DIR` — where `design_pull` / `design_preview` write, each into its own `<project>/` folder (default: the working folder); an explicit `dir` argument is used verbatim
- `CLAUDE_DESIGN_HISTORY_DIR` — where the `tools/call` history is appended (default `~/.local/share/opencode-dashboard/claude-design-history`, file `events.ndjsonl`)
- `CLAUDE_DESIGN_HEADLESS` — default: headless Chrome (`--headless=new`; no window, Dock icon or focus change). Set `0` (`false`/`off`/`no`) to use the legacy off-screen window. `design_login` still opens a visible window only when the profile is signed out, and the signed-in profile is relaunched headless once login completes. The login window carries no automation flag and no CDP client is attached to it until sign-in has finished. The mode in use is recorded in `<profile>/.claude-design-chrome-mode`
- `CLAUDE_DESIGN_USER_AGENT` — headless UA override. Default: the headed reduced UA of the installed Chrome major version (`Chrome/<major>.0.0.0`, read from the bundle `Info.plist` or `--version`), so headless Chrome never advertises `HeadlessChrome`. With a UA override Chrome leaves the high-entropy UA-CH values (`fullVersionList`, `platformVersion`) empty; if a site starts rejecting that, set `CLAUDE_DESIGN_HEADLESS=0`
- `CLAUDE_DESIGN_IDLE_CLOSE_MS` — MCP server only (never the CLI): gracefully closes an account's session Chrome after this many ms with no tool call in flight, no held standalone generation page and no running artifacts completion monitor (default `1200000`, 20 minutes; `0` keeps it running). Login cookies stay in the profile, so the next call simply relaunches it. Tabs this server does not own (operation pages or other sites, e.g. a CLI run on the same Chrome) defer the close by another idle period; a CLI RPC that only uses the home tab can still lose its Chrome at the exact close moment and should be retried
- `CLAUDE_DESIGN_TURN_TIMEOUT_MS` — hard cap per generation turn (create ~360s, iterate ~240s defaults)
- `CLAUDE_DESIGN_QUIET_MS` — how long the turn network must stay silent before a generation is judged complete (default `20000`)
- `CLAUDE_DESIGN_PAGE_LEASE_MS` — hard cap for a standalone held owner page and for the artifacts completion monitor (default `2700000`, 45 minutes)
- `CLAUDE_DESIGN_MONITOR_INTERVAL_MS` — artifacts completion monitor poll interval (default `30000`). After an async create/iterate submit is confirmed the Cowork page is closed; the monitor polls `design_check` on the shared RPC tab and only keeps the idle-close activity marker until the turn settles or the lease ends
- `CLAUDE_DESIGN_CLAUDE_BIN` — standalone-only Claude Code binary used by sync (default `claude`)
- `CLAUDE_DESIGN_SYNC_TIMEOUT_MS` — standalone-only hard cap for one `/design-sync` run (default `900000`, 15 minutes); artifacts uses `timeoutMs`

## Design-system sync

### Artifacts (default)

`design_system_sync({ dir, account?, model?, effort?, timeoutMs?, verifyOnly? })`
(CLI: `sync <dir> [--account <name>] [--timeout-ms <ms>] [--verify-only]`)
reads a materialized package with **package.json + styles.css** (or, for a native package,
**components/bundle.css**), snapshots its regular files,
attaches a zip to a background Cowork/chat session, and publishes a Design System artifact.
It does not modify the package directory or write a pin automatically.

For a publish-free check, pass `verifyOnly:true` (CLI: `--verify-only`, artifacts only).
It resolves the same account pin/exact title and compares the published manifest SHA-256
and existing verification requirements against the local package. It never opens a chat,
creates or retitles an artifact, zips or attaches files, sends a prompt, or updates the local
index. A completed check returns `ok:true, verifyOnly:true, exists:true, created:false`;
`skipped:true` means a match, while mismatches are reported in `verified.mismatched` with
`skipped:false` and no corrective turn. No target returns `exists:false, created:false,
skipped:false, verified:{files:0,mismatched:[]}, url:null`. The CLI result line adds boolean
`verifyOnly` and `exists` only when the flag is supplied. Check `exists` and `verified`, not
just exit 0 / `ok:true`, to determine sync level. Standalone refuses the option before sync.

- Lookup/create title: a description ending in `design system` becomes `<prefix> Design System`
  (preserving the prefix's case); otherwise the title is `<package.name> Design System`.
- Target resolution: a UUID in `.design-sync/config.json` (`artifactId` for main,
  `artifactIds.<name>` for other accounts) wins if present in
  `design_system_list`; otherwise use an exact title match. Multiple title matches refuse
  without opening an operation page; no match creates a new Design System artifact.
  **Existing artifacts keep their current list title**, including capitalization. A pinned
  `Frontend Design System` is never renamed to the package-derived `frontend Design System`.
- Pin future runs by preserving `.design-sync/config.json` and adding the returned id
  to the account's pin field;
  keep any existing standalone `projectId`. Stale pins fall back to title lookup.
- If the resolved target already passes verification, return `ok:true, skipped:true,
  created:false` without opening an operation page or submitting a turn.
- All dot-files/dot-directories, `node_modules/`, `ds-bundle/`, and symlinks are excluded.
  Package `manifest.json` becomes `project/docs/manifest.json`; `package.json` is not published.
  Both `readme.md` and `README.md` feed Claude's `project/README.md`.
- Claude follows the type's SKILL.md, publishes listed files byte-for-byte using Artifact
  `root`/`files` mapping, converts `tokens/tokens.json` to list-shaped `project/tokens.json`,
  and writes `project/design-system.json` last with the kept title and
  `lastChange.via: "opencode-dashboard sync"`. Migrated indexes finish migration by removing
  `editing` and `source`. Other existing files are kept; page-generated files are not written.
- **Native packages** (0.10.0) follow the type's file table so designs can mount real components:
  a root list-shaped `tokens.json` is published verbatim (no conversion), and
  `components/bundle.js` whose line 1 is `/* @ds-bundle: {"format":4,"namespace":"<Ns>",…} */`
  makes the index declare `namespace: "<Ns>"` and React/ReactDOM 18 `libraries` (verified after
  the turn). An optional `remove` array in `.design-sync/config.json` lists obsolete remote
  paths the turn deletes (`"project/<path>": null`); verification fails while any remains.
  Standalone-shaped packages produce exactly the same prompt as before.
- Verification compares the published manifest SHA-256 for every verbatim target, requires
  `project/README.md`, checks the index title, rejects leftover migration keys, and requires a
  non-empty `color.tokens` array when source colors exist. One mismatch triggers **at most one**
  corrective turn in the same session. A non-`done` turn or persistent mismatch is `ok: false`.
- Defaults: **Fable 5.2 / extra / 900000 ms per turn**. Model and effort are explicitly applied
  before submission. This consumes account usage and can take minutes; a corrective turn also
  consumes usage. `costUsd`, when available, sums the sync turns' costs.
- Results: `{ ok, dir, backend: "artifacts", systemName, artifactId, projectId: artifactId,
  sessionId, url, created, verified: { files, mismatched }, costUsd?, status?, error? }`.
  `verified.files` counts verbatim files whose SHA matched; `mismatched` names failed paths.
  Failures are returned rather than thrown. The temporary zip is always cleaned up.
- CLI emits JSON progress lines `{ type: "progress", stream: "claude", text }` and one result
  line including `ok`, `systemName`, `error`, `artifactId`, `sessionId`, `url`, `created`, and
  `verified`. Exit status is **0 only for `ok: true`, otherwise 1**; dashboard runners require
  both exit 0 and `ok: true`. No standalone upload or migration is involved.

### Standalone (unchanged rollback)

With `CLAUDE_DESIGN_BACKEND=standalone`, sync runs
`claude -p "/design-sync <pre-approval>" --dangerously-skip-permissions --output-format stream-json --verbose`
with the package folder as its working directory and reports what the sync uploaded. After a
successful tokens-only sync, it uses the logged-in Chrome/CDP session to replace the uploaded
`styles.css` import shim with the generated custom-property CSS from `ds-bundle/_ds_bundle.css`.

- The folder must already be a package (`package.json` + a CSS entry such as `styles.css`, plus
  `tokens/*.json`, `guidelines/*.md`, `README.md`). Components are optional — a tokens-only
  package is accepted. The tool refuses before spawning if `package.json` is missing.
- **Exit status is not the success signal.** A refused sync still exits `0` with
  `subtype: "success"`, so the result is only `ok: true` when the reply carries a real project
  link; otherwise you get `{ ok: false, error, raw }` with the full output for diagnosis.
- A first run creates the project and writes `.design-sync/config.json`, which **pins** later runs
  to the same project (an unchanged re-run is then a no-op instead of a duplicate). If your
  pipeline regenerates the folder, snapshot `.design-sync/` before replacing it and restore it
  afterwards — this tool never writes the package itself.
- **The prompt carries a pre-approval (`SYNC_ARGS` in `src/sync.mjs`), and it is load-bearing on a
  first run.** `/design-sync` asks for two `AskUserQuestion` confirmations when the folder has no
  pin — accept the time/cost, then confirm the new project's name before `create_project` — and
  `claude -p` has no `AskUserQuestion` tool, so the turn would end with the question and upload
  nothing (exit `0`, `subtype: "success"`, no project link). The skill's own escape hatch ("if their
  request already acknowledged the time/cost… continue without re-asking") is what the pre-approval
  invokes, and it names the fresh-project creation explicitly. A pinned re-sync never hits either
  gate, which is why this only ever surfaced on a first-time sync. Claude Code appends the text
  after the slash command to the skill body as a fenced `## Hint` block, so it must stay one
  positional string with no triple backtick in it.
- **A project link is necessary but not sufficient.** After the link, the tool reads the remote
  `manifest.json` (GetFile over the logged-in session) and compares `designSystemId`, `version` and
  the file `path`/`sha256` list with the local `manifest.json` (`generatedAt` is ignored). A
  mismatch, an unreadable remote, or a missing remote manifest on a `prebuilt-*` package turns the
  run into `ok: false` (`… — upload did not land`) and skips flatten. This exists because a re-sync
  once compared local files only with the local manifest, declared "already in sync", and left the
  remote a month behind.
- The result adds `verified: true | false | null`: `true` = remote manifest matches, `false` = the
  check failed (the run is `ok: false`), `null` = skipped — no local `manifest.json`, or a
  converter-shape package (`.design-sync/config.json` `shape` not `prebuilt-*`) whose remote has no
  manifest (GetFile returns empty content for a missing path, and converter uploads never carry one).
- Failures name their cause: a DesignSync authorization refusal anywhere in the transcript becomes
  `DesignSync authorization is missing — run /design-login once …`, and a non-zero exit or
  `is_error` result appends Claude's own result text (first 300 chars), e.g.
  `claude exited with non-zero status 1: API Error: 400 … Run 'claude update'`.
- A first sync takes ~10 minutes; unchanged re-runs take ~2. The CLI exits `1` on a failed sync.
- The result adds `flattened: true|false`. A package without `ds-bundle/styles.css` (prebuilt
  packages author a real root `styles.css`) skips flatten with no `flattenError`. A post-sync
  browser/write failure is reported as `flattenError` while the completed upload remains `ok: true`.

With artifacts, `design_system_list` (CLI: `list-systems`) reads Design System type instances
and returns `[{ name, id, publishedAt?, isDefault? }]`. With standalone, claude.ai has no
separate design-systems endpoint — design systems are returned by the ordinary project list RPC
tagged `PROJECT_TYPE_DESIGN_SYSTEM`, which pages 20 at a time, so the tool follows every page and
returns `[{ name, id, publishedAt?, viewedAt? }]` (`publishedAt` appears only once a system has
been published). Use it to confirm what `design_system_sync` actually landed on the account.
`scripts/probe-design-systems.mjs` re-captures that live shape if the API changes.

## When is a generation "done"?

For artifacts, use the Cowork result/signature mapping in [Backends](#backends).
The network quiet/stability behavior below applies **only to standalone**.

`claude.ai/design` drives generation as **turns**: your prompt streams in over a `Chat` RPC,
kept alive by `RenewTurn` keepalives (~every 10s) and ended by a `ReleaseTurn`. `design_create` /
`design_iterate` return once the **files have settled AND the turn network has gone quiet** for
`CLAUDE_DESIGN_QUIET_MS` — comfortably longer than the keepalive interval, so a generation is **never
cut off mid-write** (you always get a complete, coherent design, not a half-rendered one).

If a generation reaches its hard deadline before the quiet/stability checks complete, the result includes
`timedOut: true`. Normal completions omit the field entirely; treat its presence as a signal that the
returned files are the best available snapshot at the timeout rather than a fully quiet turn.

Note that claude.ai often runs an **automatic refine pass** that starts ~30s *after* the first design
settles, so the design keeps improving on the server after the tool has returned its first complete
version. To get the most-refined output, **`design_pull` / `design_preview` always fetch the latest
state**, or raise `CLAUDE_DESIGN_QUIET_MS` (e.g. `60000`) to make `create` wait through later refine
passes (at the cost of a longer wait).
