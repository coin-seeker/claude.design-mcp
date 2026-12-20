[English](README.md) | 한국어

# claude.design-mcp

이 stdio MCP 서버와 CLI는 전용 Google Chrome 프로필, Chrome DevTools Protocol(CDP), `playwright-core`를 통해 실제 Claude Design 웹 앱(claude.ai의 Design 아티팩트)을 조작합니다. 본인의 claude.ai 계정으로 로그인하세요. 디자인은 해당 계정에서 생성되며 사용량은 본인 요금제에 반영됩니다.

**비공식 프로젝트입니다.** Anthropic과 제휴 관계가 없으며 Anthropic의 보증을 받지 않습니다. 실제 웹 앱의 화면이 바뀌면 자동화가 작동하지 않을 수 있습니다. Anthropic의 약관을 준수하고 본인의 책임하에 사용하세요.

## 주요 기능

- 아티팩트를 만들고 후속 프롬프트로 수정하거나 여러 시안을 동시에 생성합니다.
- 본인의 디자인 시스템을 적용할 수 있습니다. `design_create`와 `design_variants`에는 `designSystem`과 `withoutDesignSystem: true` 중 하나만 반드시 지정하세요. `design_iterate`에서는 선택 메뉴가 있을 때 시스템을 다시 선택할 수 있습니다.
- `wait: false`로 요청한 뒤 `design_check`로 진행 상황을 조회하면 도구 호출을 계속 열어 둘 필요가 없습니다.
- 파일을 로컬에 내려받아 변경 이력을 보관하거나 헤드리스 모드로 PNG 미리보기를 만듭니다. [미리보기와 다운로드](docs/preview-and-pull.md)를 참고하세요.
- 디자인 시스템 패키지를 동기화하고 SHA-256으로 내용을 검증합니다.
- 새 작업에 사용할 계정을 남은 사용량에 따라 자동으로 선택하거나 직접 지정할 수 있습니다.
- MCP 클라이언트 없이도 CLI로 주요 작업을 실행할 수 있습니다.

## 요구 사항

- Node.js 22 이상, Git, Bun(`bun.lock` 포함, 권장) 또는 npm이 필요합니다.
- Google Chrome과 Design에 접근할 수 있는 claude.ai 계정이 필요합니다.
- macOS에서 테스트했습니다. Chrome 기본 경로는 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`입니다.
- Linux에서는 `CLAUDE_DESIGN_CHROME`에 Chrome 실행 파일 경로를 지정하세요. 디자인 시스템 동기화와 ZIP 다운로드에는 `/usr/bin/zip`이 필요합니다. Windows에서는 테스트하지 않았습니다.

## AI 에이전트로 설치하기

Claude Code, Codex, OpenCode, Cursor 등 코딩 에이전트에 아래 문구를 붙여 넣으세요. [설치 가이드](docs/llm-install.md)에 따라 로그인은 본인이 직접 진행합니다.

```text
다음 가이드를 순서대로 따라 claude.design-mcp MCP 서버를 설치해 주세요.
https://raw.githubusercontent.com/coin-seeker/claude.design-mcp/main/docs/llm-install.md
가이드에서 사람이 직접 해야 한다고 표시한 단계(claude.ai 로그인)에 들어가기 전에 제게 먼저 물어보세요.
```

## 직접 설치하기

```bash
git clone https://github.com/coin-seeker/claude.design-mcp.git ~/.local/share/mcp-servers/claude.design-mcp
cd ~/.local/share/mcp-servers/claude.design-mcp
bun install --frozen-lockfile
pwd -P
```

npm을 사용한다면 Bun 명령 대신 `npm install`을 실행하세요. `playwright-core`는 브라우저를 다운로드하지 않습니다.

`DIR="$(pwd -P)"`를 설정하고 [설치 가이드 4단계의 브라우저 없는 동작 검사](docs/llm-install.md)를 실행하세요. `claude.design-mcp: 17 tools`가 나오면 아래 설명에 따라 클라이언트에 서버를 등록하고 로그인하세요.

## 클라이언트 설정

`/ABS/PATH/claude.design-mcp`를 `pwd -P`로 확인한 절대 경로로 바꾸세요. 기존 설정에 항목을 추가한 뒤 클라이언트를 다시 시작하세요. Chrome 경로가 기본값과 다르면 [설치 가이드](docs/llm-install.md) 5단계를 참고하세요.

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

`opencode --version`으로 버전을 확인하세요. `~/.config/opencode/opencode.json` 또는 `opencode.jsonc`에 아래 형식 중 하나만 사용하세요.

V2(`mcp.servers`): 기본 실행 제한 시간은 12시간입니다. 아래 예시는 6분으로 설정합니다.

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

V1(이전 형식 `mcp.<name>`):

```json
{ "mcp": { "claude-design": { "type": "local", "command": ["node", "/ABS/PATH/claude.design-mcp/src/server.mjs"], "enabled": true, "timeout": 360000 } } }
```

### Cursor

`~/.cursor/mcp.json`:

```json
{ "mcpServers": { "claude-design": { "type": "stdio", "command": "node", "args": ["/ABS/PATH/claude.design-mcp/src/server.mjs"] } } }
```

### Claude Desktop

macOS에서 `~/Library/Application Support/Claude/claude_desktop_config.json`을 열거나 Settings > Developer > Edit Config를 선택하세요.

```json
{ "mcpServers": { "claude-design": { "command": "node", "args": ["/ABS/PATH/claude.design-mcp/src/server.mjs"] } } }
```

앱이 Node.js를 찾지 못하면 `node`를 `which node`로 확인한 절대 경로로 바꾸세요. 앱을 완전히 종료한 뒤 다시 실행하세요.

### 도구 호출 제한 시간

도구 호출당 최소 360초를 허용하세요. `design_login`은 로그인을 최대 290초까지 기다리며, `design_check`의 `waitSec`에는 최대 240초를 지정할 수 있습니다. 생성, 다운로드, 미리보기에도 60초 이상 걸릴 수 있습니다. 대부분의 클라이언트는 서버 시작 제한 시간을 별도로 설정합니다.

| 클라이언트 | 도구 호출 제한 시간 설정 | 기본값 | 할 일 |
|---|---|---|---|
| Claude Code | `MCP_TOOL_TIMEOUT`(밀리초). `claude` 프로세스의 환경 변수나 `~/.claude/settings.json`의 `env`에 지정 | 100,000,000밀리초 | 직접 낮추지 않았다면 그대로 두세요. 바꿨다면 `360000` 이상으로 설정하세요. |
| Codex CLI | 서버별 `tool_timeout_sec`(초) | 60초 | `tool_timeout_sec = 360`으로 설정하세요. |
| OpenCode V2 | 서버별 `timeout.execution` 또는 `mcp.timeout.execution`(밀리초) | 12시간 | 직접 낮추지 않았다면 그대로 두세요. |
| OpenCode V1 | 서버별 `timeout` 또는 `experimental.mcp_timeout`(밀리초) | 60,000밀리초 | `"timeout": 360000`으로 설정하세요. |
| Cursor | 공식 문서에 설정이 없음 | - | - |
| Claude Desktop | 공식 문서에 설정이 없음 | - | - |

## 처음 로그인하기

저장소에서 다음 명령을 실행하거나 클라이언트에서 `design_login`을 호출하세요.

```bash
node src/server.mjs login
```

전용 프로필이 로그아웃 상태일 때만 Chrome 창이 열립니다. 본인이 직접 claude.ai에 로그인하세요. 이후 서버는 기본적으로 같은 프로필을 헤드리스 모드에서 다시 사용합니다. 다른 계정을 추가하려면 `design_login({"account":"<name>"})`을 호출하세요.

**AI 에이전트는 로그인 정보나 인증 코드를 입력하거나, 쿠키를 읽거나, Chrome 프로필 디렉터리를 열어서는 안 됩니다.**

## 도구

| 도구 | 용도 |
|---|---|
| `design_login` | 필요할 때 사용자가 로그인할 창을 열고 계정 이메일의 일부를 가려 표시합니다. |
| `design_accounts` | 로그인 상태, 사용 한도, 사용이 제한된 계정과 추천 계정을 확인합니다. |
| `design_list` | 아티팩트 목록을 조회합니다. 파일 통계도 함께 요청할 수 있습니다. |
| `design_create` | 프롬프트와 선택적 첨부 파일로 아티팩트를 만들거나 기존 아티팩트를 사용합니다. |
| `design_variants` | 여러 시안을 비동기로 요청하며 동시에 최대 3개까지 생성합니다. |
| `design_iterate` | 기존 아티팩트에 후속 프롬프트를 보냅니다. |
| `design_pull` | 프로젝트 ID나 이름으로 파일을 내려받습니다. 기본 방식으로 받으면 변경 이력을 저장할 수 있습니다. |
| `design_preview` | 페이지 전체나 선택한 영역을 PNG로 렌더링합니다. |
| `design_get` | 아티팩트의 파일 하나를 읽습니다. |
| `design_status` | 대화 요약과 마지막으로 발언한 주체의 역할을 조회합니다. |
| `design_check` | 생성 진행 상황과 사용자 입력이 필요한지 확인합니다. |
| `design_edit` | 지정한 문자열을 파일에서 수정하고 결과를 검증합니다. 요금제 사용량에 반영됩니다. |
| `design_delete` | 원격 아티팩트를 삭제합니다. 사용자의 명시적인 요청과 `confirm: true`가 필요합니다. |
| `design_system_sync` | 패키지를 동기화하고 검증합니다. `verifyOnly: true`를 지정하면 검증만 합니다. |
| `design_system_list` | 계정의 디자인 시스템 목록을 조회합니다. |
| `design_history` | claude.ai에서 직접 입력한 내용까지 포함해 프롬프트별 내역과 비용을 확인합니다. |
| `design_usage` | 계정별로 오늘 아티팩트를 게시한 횟수와 남은 횟수를 확인합니다. |

### 일반적인 작업 순서

1. `design_create`에 `{"prompt":"Design a pricing card","withoutDesignSystem":true,"wait":false}`를 전달합니다. 응답의 `projectId`를 보관하세요.
2. 상태가 `generating`인 동안 해당 ID로 `design_check`를 호출합니다. `awaiting_input`이 나오면 사용자에게 답변을 요청하세요.
3. `done`이 되면 해당 ID로 `design_pull`을 호출해 로컬에서 파일을 확인합니다.
4. 같은 ID와 `wait: false`를 지정해 `design_iterate`로 수정 요청을 보내고 진행 상황을 다시 확인합니다.

## CLI

저장소에서 다음 명령을 실행하세요. 마지막 두 명령의 `<projectId>`는 실제 ID로 바꿔야 합니다.

```bash
node src/server.mjs list --details
node src/server.mjs list-systems
node src/server.mjs check <projectId>
node src/server.mjs pull <projectId>
```

## 주요 환경 변수

| 변수 | 기본값과 용도 |
|---|---|
| `CLAUDE_DESIGN_CHROME` | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, Chrome 실행 파일입니다. |
| `CLAUDE_DESIGN_PROFILE` | `~/.cache/claude-design-mcp/chrome-profile`, 기본 계정의 전용 프로필입니다. |
| `CLAUDE_DESIGN_CDP_PORT` | `9377`, 기본 계정의 디버깅 포트입니다. |
| `CLAUDE_DESIGN_STATE_DIR` | `~/.cache/claude-design-mcp`, 세션과 아티팩트 색인 및 사용량 캐시를 저장합니다. |
| `CLAUDE_DESIGN_DIR` | 현재 작업 디렉터리입니다. 다운로드 파일과 미리보기를 이 경로 아래에 저장합니다. |
| `CLAUDE_DESIGN_HEADLESS` | 기본으로 켜져 있습니다. `0`으로 설정하면 화면 밖에 Chrome 창을 엽니다. |
| `CLAUDE_DESIGN_IDLE_CLOSE_MS` | `1200000`(20분), MCP에만 적용됩니다. `0`으로 설정하면 Chrome을 계속 실행합니다. |
| `CLAUDE_DESIGN_HISTORY_DIR` | `~/.local/share/opencode-dashboard/claude-design-history`, 로컬 호출 기록을 저장합니다. |
| `CLAUDE_DESIGN_SELECTION_CONFIG` | `${XDG_DATA_HOME:-~/.local/share}/opencode-dashboard/auto-switch.json`, 계정 선택 규칙 파일입니다. |
| `CLAUDE_DESIGN_AUTO_APPROVE` | 기본으로 켜져 있습니다. `0`으로 설정하면 Cowork 도구 자동 승인과 `bypassPermissions` 전환을 끕니다. |

개발자의 `opencode-dashboard`와 연동하지 않아도 서버는 독립적으로 작동합니다. 설정 파일이 없으면 기본값을 사용하며 위 경로는 변경할 수 있습니다. 전체 변수와 옵션은 [운영 참고 문서](docs/reference.md)를 확인하세요.

## 데이터와 개인정보

Chrome 프로필에 로그인 세션이 저장됩니다. 계정 관련 도구는 쿠키나 가리지 않은 이메일 주소를 반환하지 않습니다. 호출 기록 디렉터리의 `events.ndjsonl`에는 프롬프트 원문이 기록되므로 프로필, 상태 디렉터리, 호출 기록을 공개하지 마세요.

다운로드한 파일과 미리보기는 기본적으로 `<CLAUDE_DESIGN_DIR>/<project>/`에 저장됩니다. 기본 방식으로 파일을 받으면 변경된 버전을 `<CLAUDE_DESIGN_DIR>/.revisions/<projectId>/<revisionId>/`에 보관합니다. `dir`을 지정하거나 ZIP을 요청하면 스냅샷을 저장하지 않습니다.

## 문제 해결

- **Chrome을 찾을 수 없음:** 서버 환경 변수 `CLAUDE_DESIGN_CHROME`에 실행 파일의 절대 경로를 지정하세요.
- **9377 포트 사용 중:** CLI와 클라이언트 양쪽에서 `CLAUDE_DESIGN_CDP_PORT`를 같은 빈 포트로 설정하세요.
- **로그아웃 또는 세션 만료:** `node src/server.mjs login`을 다시 실행하세요.
- **헤드리스 Chrome 접속 거부:** `CLAUDE_DESIGN_HEADLESS=0`으로 설정하고 클라이언트를 다시 시작하세요.
- **클라이언트 시간 초과:** 서버 시작뿐 아니라 도구 호출 제한 시간도 확인하세요. 오래 걸리는 생성 작업은 `wait: false`로 요청하고 `design_check`로 진행 상황을 조회하세요.

## 라이선스

[MIT](LICENSE)
