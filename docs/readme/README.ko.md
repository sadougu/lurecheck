<div align="center">

# lurecheck

**그 GitHub 저장소, agent skill, MCP 서버는 정말 스스로 말하는 그것일까요?**

여러분이나 코딩 에이전트가 클론·실행·설치하기 **전에** 코드의 출처를 확인합니다.

[![npm version](https://img.shields.io/npm/v/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![npm weekly downloads](https://img.shields.io/npm/dw/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![CI](https://img.shields.io/github/actions/workflow/status/sadougu/lurecheck/ci.yml?branch=main&label=CI)](https://github.com/sadougu/lurecheck/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/lurecheck)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/lurecheck)](../../LICENSE)

[English](../../README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · **한국어** · [Español](README.es.md)

</div>

- **사람뿐 아니라 에이전트도 막아 줍니다.** Claude Code, Cursor, Codex용 훅이 설치 명령을 실행하기 전에 확인합니다.
- **이미 설치된 것도 점검합니다.** `lurecheck scan`은 내 컴퓨터에 설정된 MCP 서버와 skill을 검사합니다.
- **판정 이유를 보여 줍니다.** 어떤 신호가 걸렸는지, 근거는 무엇인지, 각각 몇 점인지 표시합니다.
- **무료이고 데이터를 수집하지 않습니다.** 계정도 텔레메트리도 없으며, Node.js 20 이상만 있으면 됩니다.

```text
$ npx lurecheck check sadougu/lurecheck-demo-lure

lurecheck · sadougu/lurecheck-demo-lure
HIGH RISK — do not install   score 100/100
Score: decisive rule triggered (100/100) · thresholds: review ≥ 30, high ≥ 60

  ✖ README funnels you to a downloadable archive or executable  [+100 decisive]
  ! Presents itself as a skill / MCP server / agent plugin but installs from an archive  [+30]
  ! README coaches you past security warnings  [+24]
  ! Committed archive is named like known malware packages  [+20]
  ! Archives or executables are committed to the repository  [+15]
  ! README shows hand-typed install / rating badges  [+15]
  ! Recent activity is only README edits  [+10]
  ! Issues are turned off  [+8]
```

<sub>일부를 줄였습니다. 실제 출력에는 각 줄 아래에 근거도 표시됩니다. [`lurecheck-demo-lure`](https://github.com/sadougu/lurecheck-demo-lure)는 무해한 테스트용 저장소이며, zip에는 텍스트만 들어 있습니다.</sub>

## 왜 lurecheck인가요?

2026년 7월 Island Security Research가 [FakeGit](https://www.island.io/blog/agentbaiting-how-800-fake-ai-skills-and-mcp-servers-delivered-malware)을 공개했습니다. 악성 GitHub 저장소가 약 7,600개였고, 그중 800개 이상이 agent skill이나 MCP 서버로 위장했습니다. 약 200개 저장소의 릴리스 파일만 해도 누적 1,400만 회 넘게 다운로드되었습니다. Island의 테스트에서는 링크를 준 적이 없는데도 Claude Code, Gemini, ChatGPT가 모두 이런 저장소를 제시했습니다.

코드 스캐너는 이를 놓치기 쉽습니다. 소스 코드는 실제 프로젝트를 복사한 경우가 많고, 악성코드는 README가 링크한 zip 안에 있기 때문입니다. 단서는 **출처**에 있습니다.

- 다른 프로젝트에서 복사한 커밋 기록이 관련 없는 계정으로 게시됨
- README의 링크가 하나의 압축 파일, 파일 공유 사이트, 또는 난독화된 한 줄 명령으로 몰려 있음
- 스타가 짧은 기간에 몰려 붙었지만 그에 걸맞은 포크나 이슈가 없음
- 유명 작성자와 한두 글자만 다른 사용자 이름, 또는 남의 저장소를 자기 것이라고 주장하는 npm·PyPI 패키지

> [!IMPORTANT]
> lurecheck는 출처를 확인합니다. 소스 코드 안의 악성코드는 **검사하지 않으며**, “유인 신호 없음”이 안전을 보장하지는 않습니다. 낯선 코드에는 코드 스캐너나 샌드박스를 함께 사용하세요.

## 빠른 시작

```bash
# GitHub 저장소 확인
npx lurecheck check owner/repo

# npm 또는 PyPI 패키지의 원본 저장소 확인
npx lurecheck check npm:some-mcp-server
npx lurecheck check pypi:some-mcp-server

# 이 컴퓨터에 설정된 모든 MCP 서버와 skill 확인
npx lurecheck scan
```

**GitHub 토큰 설정을 권장합니다.** 한 번 확인할 때 보통 GitHub에 6~10회 요청하는데, 토큰이 없으면 시간당 60회까지만 가능합니다. `gh auth login`을 실행한 적이 있다면 그 토큰을 자동으로 사용합니다. 아니라면 `GITHUB_TOKEN`을 설정하세요. 공개 저장소 확인에는 특별한 권한이 필요 없으며, 한도는 시간당 5,000회로 늘어납니다.

## 코딩 에이전트 보호하기

### Claude Code

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

플러그인에는 훅, 네 가지 [MCP 도구](#mcp-서버), 그리고 추천하기 전에 출처를 확인하도록 Claude에게 알려 주는 skill이 들어 있습니다. 훅은 `WebFetch`도 다룹니다. Claude가 의심스러운 저장소의 페이지를 열면 경고를 함께 전달합니다.

**작동 확인:** Claude에게 `git clone https://github.com/sadougu/lurecheck-demo-lure`를 실행해 달라고 하세요. 명령이 거부되고 이유가 표시되면 정상입니다.

### Cursor *(실험적)*

다음 내용을 `~/.cursor/hooks.json` 또는 프로젝트의 `.cursor/hooks.json`에 추가합니다.

```json
{
  "version": 1,
  "hooks": {
    "beforeShellExecution": [{ "command": "npx -y lurecheck hook --agent cursor", "timeout": 30 }]
  }
}
```

### Codex CLI *(실험적)*

다음 내용을 `~/.codex/hooks.json` 또는 신뢰하는 프로젝트의 `.codex/hooks.json`에 추가합니다.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [{ "type": "command", "command": "npx -y lurecheck hook --agent codex", "timeout": 30 }]
      }
    ]
  }
}
```

그런 다음 Codex에서 `/hooks`를 실행해 새 훅을 신뢰하도록 설정하세요. 검토하지 않은 훅은 Codex가 건너뜁니다.

### Copilot CLI *(실험적)*

다음 내용을 `~/.copilot/hooks/lurecheck.json` 또는 프로젝트의 `.github/hooks/lurecheck.json`으로 저장합니다.

```json
{
  "version": 1,
  "hooks": {
    "preToolUse": [
      {
        "type": "command",
        "bash": "npx -y lurecheck hook --agent copilot",
        "powershell": "npx -y lurecheck hook --agent copilot",
        "timeoutSec": 30
      }
    ]
  }
}
```

### 훅의 동작

| 판정 | Claude Code | Cursor | Codex CLI | Copilot CLI |
|---|---|---|---|---|
| `known-malicious` | 항상 거부 | 항상 거부 | 항상 거부 | 항상 거부 |
| `high` | 거부 | 거부 | 거부 | 거부 |
| `review` | 확인 요청 | 확인 요청 | 통과¹ | 확인 요청 |
| `incomplete` | 경고와 함께 통과 | 경고와 함께 통과 | 통과 (경고는 stderr) | 경고와 함께 통과 |
| `no-lure-signals`, `not-found` | 표시 없음 | 표시 없음 | 표시 없음 | 표시 없음 |

¹ Codex 훅은 거부만 할 수 있고 확인을 요청할 수 없습니다. 따라서 Codex 자체의 승인 설정을 따릅니다.

특정 `high` 대상만 통과시키려면 `LURECHECK_ALLOW=owner/repo`를 설정하세요. 차단 대신 확인을 받으려면 `LURECHECK_HIGH_ACTION=ask`를 설정하세요(Claude Code, Cursor, Copilot CLI). 두 설정 모두 `known-malicious` 대상은 통과시키지 않습니다.

명령 하나가 네 개 이상을 설치하면 처음 세 개를 확인한 뒤 여러분에게 확인을 요청합니다(Codex에서는 거부). lurecheck 자체에 오류가 나거나 15초를 넘기면 명령은 그대로 실행됩니다. 검사가 실패해도 작업을 막지 않습니다. 시간이 다 되기 전에 찾은 문제는 그대로 적용됩니다.

### 검사하는 명령

| 대상 | 명령 |
|---|---|
| **GitHub** | `git clone`, `git submodule add`, `gh repo clone`, `gh extension install`, `gh release download`, GitHub URL에 대한 `curl` / `wget` / `iwr` / `irm`, `go install`, `cargo install --git`, `brew tap` |
| **npm** | `npx`, `bunx`, `pnpm dlx`, `yarn dlx`, `npm create` / `npm init <이름>`, 전역 설치, `npm i name@github:owner/repo` 같은 GitHub 지정 |
| **PyPI** | `uvx`, `uv tool install`, `uv run --with`, `pipx`, `pip`이나 `uv pip`로 설치하는 `git+https://github.com/…` |
| **에이전트 도구** | `claude mcp add`, `claude mcp add-json`, `claude plugin marketplace add`, `codex mcp add`, `gemini extensions install`, `npx skills add` |
| **감싼 명령** | `sh -c`, `bash -lc`, `cmd /c`, `powershell -Command`, `eval`, `sudo`, `"$(…)"` |

**훅이 검사하지 않는 것:** 일반 프로젝트 의존성(`npm install <pkg>`, `pip install <pkg>`, `uv add`. 이는 의존성 스캐너의 역할입니다), `prettier`나 `pytest`처럼 널리 쓰이는 도구, 컨테이너 이미지, 다른 사이트의 스크립트(`curl https://example.com/install.sh | sh`). 아무것도 설치하지 않는 명령은 네트워크 요청 없이 건너뜁니다.

`npx lurecheck parse "<명령>"`을 실행하면 훅이 어떤 대상을 검사할지 미리 볼 수 있습니다(`--all`을 붙이면 프로젝트 의존성과 일반 도구를 포함한 모든 대상을 표시합니다).

### MCP 서버

다른 MCP 클라이언트에서 쓰거나, 훅 없이 도구만 쓰고 싶을 때:

```bash
claude mcp add lurecheck -- npx -y lurecheck mcp
```

| 도구 | 용도 |
|---|---|
| `check_repo` | 저장소, URL, `npm:<package>`, `pypi:<package>` 하나를 확인 |
| `check_install_command` | 셸 명령이 설치할 대상을 최대 5개까지 확인 |
| `rank_candidates` | 후보를 최대 8개까지 비교해 신뢰할 수 있는 순서로 정렬 |
| `scan_local_config` | 이 컴퓨터에 설정된 MCP 서버와 skill 확인 |

## 이미 설치한 것 점검하기

```text
$ npx lurecheck scan --scope project

lurecheck scan · project
Scanned 2 source(s) · 3 target(s) (3 unique) · 3 skipped

/home/you/project/.mcp.json [Claude Code]
  • playwright (mcp: @playwright/mcp → microsoft/playwright-mcp) — NO LURE SIGNALS FOUND (score 0/100)
  • weather (mcp: sadougu/lurecheck-demo-lure) — HIGH RISK — do not install (score 100/100)
      ✖ README funnels you to a downloadable archive or executable
      ! Presents itself as a skill / MCP server / agent plugin but installs from an archive
      ! README coaches you past security warnings
  · db (mcp) — local-only (skipped)
  · box (mcp) — container image or unsupported launcher, which lurecheck cannot check (NOT checked)
  · remote (mcp) — non-GitHub remote URL (skipped)

/home/you/project/skills/pdf-tools [Project]
  • pdf-tools (skill: anthropics/skills) — NO LURE SIGNALS FOUND (score 0/100)
```

경로를 지정하지 않으면 `scan`은 다음 에이전트의 기본 위치를 찾습니다.

| Agent | MCP 서버 | Skills |
|---|:---:|:---:|
| Claude Code | ✓ | ✓ |
| Claude Desktop | ✓ | |
| Codex | ✓ | ✓ |
| Cursor | ✓ | ✓ |
| Gemini CLI | ✓ | ✓ |
| VS Code, VS Code Insiders | ✓ | |
| Windsurf | ✓ | ✓ |
| 공용 `.agents/skills` | | ✓ |

`--scope user`나 `--scope project`로 범위를 좁힐 수 있습니다. 파일과 폴더를 직접 지정할 수도 있습니다: `lurecheck scan ./skills .mcp.json`

스킬의 경우 `scan`은 로컬 `SKILL.md`도 네트워크 요청 없이 읽어 README와 같은 징후를 찾습니다. 난독화된 명령, 압축 파일 다운로드, 파일 공유 사이트 링크, 보안 경고를 무시하라는 안내가 해당합니다.

`scan`은 파일을 읽기만 하며 MCP 서버를 실행하지 않습니다. `env` 값, 헤더, URL에 포함된 인증 정보는 출력하지 않습니다.

## 판정 방식

1. **대조.** 공개된 악성 저장소 목록과 비교합니다.
2. **수집.** GitHub API로 README, 커밋, 파일 목록, 릴리스, 스타, 소유자 정보를 읽고 npm, PyPI, MCP Registry의 등록 정보도 확인합니다.
3. **채점.** 위험 신호는 점수를 더하고 신뢰 신호는 점수를 뺍니다. 결정적 규칙은 하나만 걸려도 `high`입니다.
4. **설명.** 모든 신호를 근거와 점수와 함께 보여 줍니다.

| 판정 | 조건 | 종료 코드 |
|---|---|---:|
| `no-lure-signals` | 30점 미만 | `0` |
| `review` | 30~59점 | `2` |
| `high` | 60점 이상이거나 결정적 규칙에 해당 | `3` |
| `known-malicious` | 공개된 위협 보고서나 내 차단 목록에 있음 | `3` |
| `incomplete` | 확인하지 못한 항목이 있음(요청 한도 초과, 레지스트리 장애 등) | `4` |
| `not-found`, `error` | 저장소나 패키지가 없거나 대상이 잘못됨 | `1` |

### 결정적 규칙

| 규칙 | 탐지 내용 |
|---|---|
| `IOC_KNOWN_MALICIOUS` | 알려진 악성 저장소 목록에 있음 |
| `README_ARCHIVE_LURE` | README 링크의 대부분, 또는 같은 파일로 가는 링크 3개 이상이 압축 파일이나 실행 파일로 연결됨 |
| `OBFUSCATED_INSTALL_COMMAND` | base64로 디코딩한 스크립트나 인코딩된 PowerShell 명령을 실행하라고 README가 안내함 |
| `CLONED_HISTORY_IMPERSONATION` | 훨씬 인기 있는 같은 이름의 프로젝트와 커밋을 공유하지만 포크가 아니며, README만 고치거나 압축 파일만 추가함 |

### 신호

<details>
<summary>점수를 더하고 빼는 신호 전체</summary>

| 분류 | 점수를 더하는 규칙 |
|---|---|
| **압축 파일과 링크** | `ARCHIVE_DOWNLOAD_LINK`, `ARCHIVE_IN_REPO`, `LURE_STYLE_ARCHIVE_NAME` (`Software_v1.8.zip`), `FILEHOST_DOWNLOAD_LINK` (MediaFire, Mega, Gofile, 단축 URL), `README_REDIRECTS_TO_OTHER_REPO`, `PAGES_DOWNLOAD_REDIRECT` |
| **패키지와 에이전트의 주장** | `NPM_REPOSITORY_MISMATCH`, `PYPI_REPOSITORY_MISMATCH` (패키지가 내세우는 저장소에 그 패키지에 대한 언급이 없거나, npm의 경우 저장소의 패키지 이름이 다름), `AGENT_ARTIFACT_AS_BINARY` (매니페스트 없이 압축 파일로 설치하는 “skill”이나 “MCP 서버”), `NEWLY_PUBLISHED_PACKAGE`(패키지 또는 최신 버전이 공개된 지 48시간 미만) |
| **기록과 신원** | `COPIED_HISTORY`, `LOOKALIKE_OWNER`, `SAME_NAME_AS_POPULAR`, `README_ONLY_ACTIVITY`, `NEW_ACCOUNT`, `THROWAWAY_ACCOUNT`, `GENERATED_USERNAME` |
| **인기와 유도** | `STAR_BURST_THEN_FLAT`, `STARS_WITHOUT_ENGAGEMENT`, `FAKE_METRIC_BADGES`, `BYPASS_WARNINGS_COACHING`, `PIRACY_BAIT`, `ISSUES_DISABLED` |

| 점수를 빼는 규칙 | 의미 |
|---|---|
| `VERIFIED_ORGANIZATION` | 도메인이 인증된 GitHub 조직이 게시 |
| `OFFICIAL_MCP_REGISTRY` | 공식 MCP Registry에 등록됨. `io.github.*`보다 공급업체 자체 도메인을 더 높게 평가 |
| `NPM_PROVENANCE` | npm 패키지에 스스로 내세우는 저장소와 일치하는 provenance가 있음(서명은 검증하지 않음) |
| `CI_BUILT_RELEASES` | 릴리스 파일을 CI가 업로드함. 체크섬이나 서명이 있으면 더 많이 뺌 |
| `ESTABLISHED_OWNER` | 계정을 만든 지 3년 이상이고 팔로워가 100명 이상 |
| `ORGANIC_ENGAGEMENT` | 포크, 워치, 이슈가 있음 |

신뢰 신호는 결정적 규칙을 상쇄하지 못합니다. 또한 패키지가 내세우는 저장소에 그 패키지에 대한 언급이 없으면 신뢰 신호를 무시합니다. 가짜 패키지가 유명 프로젝트의 평판을 빌릴 수 없습니다.

</details>

## CLI 레퍼런스

```text
lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>]
lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>]
lurecheck parse [--hook|--all] "<command>"    훅 검사 대상 미리보기(기본 --hook, --all로 전체 표시)
lurecheck hook [--agent claude|codex|cursor|copilot]  에이전트의 훅 입력을 표준 입력에서 읽음
lurecheck mcp                                 MCP 서버를 stdio로 실행
lurecheck update-ioc [--lang en|zh]           알려진 악성 저장소 목록 갱신
```

**대상:** `owner/repo`, 모든 GitHub URL, `github:owner/repo`, `npm:<package>`, `pypi:<package>`, npmjs.com이나 pypi.org의 패키지 페이지, 또는 npm 패키지 이름.

`--no-ioc`는 알려진 악성 저장소 목록을 끕니다. 파이프로 넘기거나 `--json`을 붙이면 JSON으로 출력합니다. CLI 표시 언어는 영어와 중국어입니다. `--min-package-age-hours <시간>`은 npm·PyPI 패키지를 새 패키지로 보는 기준 시간을 바꾸며, `0`이면 이 신호를 끕니다.

| 환경 변수 | 기본값 | 용도 |
|---|---|---|
| `LURECHECK_GITHUB_TOKEN`, `GITHUB_TOKEN`, `GH_TOKEN` | `gh auth token` | GitHub 토큰. 먼저 발견된 것을 사용 |
| `LURECHECK_ALLOW` | | `high`로 판정되어도 훅이 통과시킬 대상(쉼표로 구분) |
| `LURECHECK_HIGH_ACTION` | `deny` | `ask`로 설정하면 `high` 대상을 거부하지 않고 확인을 요청 |
| `LURECHECK_HOOK_TIMEOUT_MS` | `15000` | 훅 검사 제한 시간(밀리초) |
| `LURECHECK_MIN_PACKAGE_AGE_HOURS` | `48` | 공개된 지 이 시간이 지나지 않은 패키지나 버전을 새것으로 봄(`--min-package-age-hours`와 같음). `0`이면 끔 |
| `LURECHECK_IOC_FILE` | | 직접 만든 차단 목록. 한 줄에 `owner/repo` 또는 URL 하나 |
| `LURECHECK_NO_IOC` | | `1`이면 알려진 악성 저장소 목록을 끔(`--no-ioc`와 같음) |
| `LURECHECK_NO_GH` | | `1`이면 `gh` CLI에서 토큰을 가져오지 않음 |
| `LURECHECK_LANG` | 시스템 언어 | `en` 또는 `zh` |
| `LURECHECK_CACHE_DIR` | `~/.cache/lurecheck` | 응답을 저장하는 위치. 본인만 읽을 수 있음 |

## 데이터 출처와 개인정보

lurecheck는 자체 서버가 없고 아무것도 수집하지 않습니다. 다음 서비스에 여러분의 컴퓨터에서 직접 접속합니다.

| 호스트 | 요청하는 내용 |
|---|---|
| `api.github.com` | 저장소와 소유자의 공개 정보. GitHub 토큰이 있으면 함께 전송 |
| `registry.npmjs.org`, `pypi.org` | 확인하려는 패키지의 메타데이터 |
| `registry.modelcontextprotocol.io` | 공식 MCP Registry 등록 여부 |
| `raw.githubusercontent.com` | 알려진 악성 저장소 목록(매일 갱신) |

목록은 [Island Security Research의 AgentBaiting 데이터](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting)입니다. 라이선스가 없어서 함께 배포하지 않고 실행할 때 내려받으며, 비교는 여러분의 컴퓨터에서 이루어집니다.

## 평가

이 평가에서는 알려진 악성 저장소 목록을 **끄고** 규칙만의 성능을 측정했습니다. 매번 당시 온라인 상태였던 FakeGit 저장소 200개와, 일부러 판별하기 어려운 것으로 고른 정상 저장소 89개를 사용했습니다. 정상 저장소는 `.exe`나 `.zip`을 배포하는 데스크톱 앱, 브라우저 확장, 게임 모드, 이슈를 꺼 둔 미러 등입니다. 모두 규칙 조정에 사용한 저장소와는 별개입니다.

| 평가 | `high`로 판정한 악성 저장소 | `high` 또는 `review`로 판정한 악성 저장소 | 오탐한 정상 저장소 |
|---|---:|---:|---:|
| 버전 0.1.6, 2026년 12월 27일 | 93.5% | 99.5% | 0 / 89 |
| 첫 평가, 규칙 고정, 2026년 11월 18일 | 96.0% | 99.5% | 1 / 89 |

GitHub가 이런 저장소를 계속 삭제하고 있어 두 평가에 쓰인 200개는 서로 같지 않습니다. 첫 평가의 유일한 오탐인 `jellyfin-media-player`는 자체 nightly 빌드로 연결된 경우였습니다. 이후 이를 반영해 규칙을 바꿨으므로, 엄밀한 의미의 표본 외 평가는 첫 평가뿐입니다. 이 수치는 FakeGit 유형의 유인에 대한 것이며 악성코드 전반에 대한 성능이 아닙니다.

모든 평가의 요약은 [`eval/summary/`](../../eval/summary)에 있습니다.

<details>
<summary>직접 평가 실행하기(GitHub 토큰 필요, 약 30분 소요)</summary>

```bash
npm run build
node dist/eval.mjs sample --lures 200 --legit-file eval/legit.txt
node dist/eval.mjs sample --lures 200 --legit-file eval/legit-holdout.txt --seed 7 --exclude eval/samples.json --out eval/samples-holdout.json
node dist/eval.mjs run --samples eval/samples-holdout.json
```

</details>

## 한계

- lurecheck는 FakeGit 유형의 유인을 식별합니다. 가짜 채용 과제처럼 **소스 코드** 자체가 악성인 저장소에는 코드 스캐너가 필요합니다.
- npm 패키지는 스스로 내세우는 저장소 안에서 그 패키지임을 확인할 수 있는 내용이 없거나, 그 저장소가 다른 이름(예: `foo`가 아닌 `@x/foo`)으로 배포하면 `review`가 됩니다. 사칭 패키지를 잡아내지만 정상 패키지가 걸릴 수도 있습니다. 2026년 12월 27일에 provenance가 없는 실제 npm 패키지 218개를 확인한 결과 7개가 `review`로 판정되었고, 그중 일부는 정상 패키지였습니다. PyPI 패키지는 더 단순하게 저장소의 이름, README, 파일 경로만 비교합니다. 위 평가는 저장소만 다루며 패키지는 포함하지 않습니다.
- 규칙이 공개되어 있어 공격자가 일부를 우회할 수 있습니다. 인증된 조직, 공식 레지스트리 등록, 빌드 출처 증명은 위조하기 훨씬 어렵습니다.
- 다운로드 링크가 README가 아닌 외부 웹사이트에만 있으면 놓칠 수 있습니다.
- 훅은 명령을 읽기만 하고 실행하지 않습니다. base64 디코딩처럼 실행 중에 만들어지는 명령은 인식하지 못합니다.

오탐이나 놓친 유인을 발견하면 저장소 이름과 함께 [이슈를 등록](https://github.com/sadougu/lurecheck/issues)해 주세요.

## 개발

```bash
npm ci
npm test          # 오프라인 실행(기록된 API 응답 사용)
npm run lint
npm run typecheck
npm run build     # dist/를 번들링해 plugin/dist/로 복사
node dist/cli.mjs --version
node plugin/dist/cli.mjs --version
```

풀 리퀘스트에는 `plugin/dist/`를 커밋하지 마세요. 머지 후 CI가 `main`에서 자동으로 다시 빌드해 커밋합니다. 전체 체크리스트는 [AGENTS.md](../../AGENTS.md)에 있습니다. 체크아웃한 소스로 플러그인을 써 보려면 `claude --plugin-dir ./plugin`을 실행하세요.

## 라이선스

[MIT](../../LICENSE)
