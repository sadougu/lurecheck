<div align="center">

# lurecheck

**그 GitHub 저장소, Agent Skill, MCP 서버는 정말 주장하는 그대로일까요?**

사용자나 코딩 에이전트가 클론·실행·설치하기 *전에* 출처(프로비넌스)와 미끼(lure) 징후를 먼저 검사합니다.

[![npm version](https://img.shields.io/npm/v/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![npm weekly downloads](https://img.shields.io/npm/dw/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![CI](https://img.shields.io/github/actions/workflow/status/sadougu/lurecheck/ci.yml?branch=main&label=CI)](https://github.com/sadougu/lurecheck/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/lurecheck)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/lurecheck)](LICENSE)

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · **한국어** · [Español](README.es.md)

</div>

---

```text
$ npx lurecheck check sadougu/lurecheck-demo-lure

lurecheck · sadougu/lurecheck-demo-lure
HIGH RISK — do not install   score 100/100

  ✖ README funnels you to a downloadable archive or executable
    3 of 4 links point to the same file (…/assets/demo-mcp-v1.2-beta.1.zip).
  ! Presents itself as a skill / MCP server / agent plugin but installs from an archive
  ! README coaches you past security warnings
  ! Committed archive is named like known malware packages
  ! Archives or executables are committed to the repository
  ! README shows hand-typed install / rating badges
  ! Recent activity is only README edits
  ! Issues are turned off
```

> [!TIP]
> [`sadougu/lurecheck-demo-lure`](https://github.com/sadougu/lurecheck-demo-lure)는 `lurecheck`를 안전하게 테스트하기 위한 무해한 데모 저장소입니다(zip 파일에는 일반 텍스트만 들어 있습니다).

## 목차

- [왜 lurecheck인가요?](#왜-lurecheck인가요)
- [빠른 시작](#빠른-시작)
- [에이전트 연동](#에이전트-연동)
- [CLI 레퍼런스](#cli-레퍼런스)
- [탐지 규칙](#탐지-규칙)
- [개인정보·네트워크·데이터](#개인정보네트워크데이터)
- [평가 결과](#평가-결과)
- [한계점](#한계점)
- [개발](#개발)
- [라이선스](#라이선스)

---

## 왜 lurecheck인가요?

2026년 7월, Island Security는 **FakeGit / AgentBaiting** 캠페인을 공개했습니다. 약 7,600개의 가짜 GitHub 저장소(그중 800개 이상이 Agent Skill 및 MCP 서버를 사칭)가 누적 1,400만 회 이상 다운로드되었고, *"무료 Walmart MCP 서버를 찾아줘"* 같은 질문에 Claude Code, Gemini, ChatGPT 모두 가짜 저장소를 추천했습니다.

이러한 미끼 저장소는 실제 프로젝트의 소스코드를 그대로 복사해 두고 악성 페이로드는 README에서 내려받도록 유도하는 압축 파일 안에 숨기기 때문에 일반 코드 스캐너로는 탐지하기 어렵습니다. 이를 드러내는 핵심은 **출처(Provenance)**입니다:

- GitHub 포크가 아니면서 복사된 커밋 이력을 다른 계정으로 재게시
- 대부분의 링크를 단일 압축/실행 파일, 외부 파일 호스트 또는 난독화된 셸 명령으로 유도하는 README
- 자연스러운 포크나 이슈 참여 없이 단기간에 급증한 스타
- 인기 프로젝트 소유자와 유사한 계정명, 또는 npm `package.json`의 허위 저장소 주소

> [!NOTE]
> `lurecheck`는 **출처와 미끼 신호**를 검사하며, 소스코드를 직접 스캔하지는 **않습니다**. 낯선 코드는 콘텐츠 스캐너나 샌드박스와 함께 사용하세요.

---

## 빠른 시작

**Node.js 20+**가 필요합니다. 런타임 의존성 없음, 계정 불필요, 텔레메트리 없음.

```bash
# GitHub 저장소 검사
npx lurecheck check owner/repo

# npm 패키지가 가리키는 GitHub 저장소 검사
npx lurecheck check npm:some-mcp-server

# 무해한 데모 미끼 저장소 테스트
npx lurecheck check sadougu/lurecheck-demo-lure
```

### GitHub API 할당량 (권장)

검사 1회당 약 **6–10회 요청**을 사용하며 응답은 로컬에 캐시됩니다. GitHub 토큰은 선택 사항이지만 설정 시 제한이 **시간당 60회 → 5,000회**로 늘어납니다:

- `LURECHECK_GITHUB_TOKEN`, `GITHUB_TOKEN`, `GH_TOKEN` 또는 `gh auth token`(`gh auth login`)을 자동으로 읽습니다.

---

## 에이전트 연동

### Claude Code 플러그인

`PreToolUse` 훅, MCP 도구 4종(`check_repo`, `check_install_command`, `rank_candidates`, `scan_local_config`), 그리고 Claude가 추천·설치 전에 출처를 검증하도록 안내하는 스킬을 추가합니다.

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

로컬 체크아웃에서 바로 시험하려면:

```bash
claude --plugin-dir ./plugin
```

훅은 `git clone`, `gh repo clone`, `npx`/`bunx`/`pnpm dlx`, 전역 `npm`/`pnpm`/`yarn`/`bun` 설치, GitHub 직접 지정 npm 설치(`npm install github:owner/repo`), PyPI 도구(`uvx`, `uv tool`, `pipx`), `uvx`/`pip` `git+` URL, GitHub `curl`/`wget` 다운로드, `claude mcp add` / `add-json`, `brew tap`, `deno run npm:…`, 중첩 `sh -c` / `bash -lc` 명령을 자동 검사합니다.

| 판정 | 훅 동작 |
|---|---|
| `known-malicious` | 항상 명령 실행을 차단하고 사유를 전달 (`LURECHECK_ALLOW`나 `LURECHECK_HIGH_ACTION`으로 우회 불가) |
| `high` | 명령 실행을 차단하고 사유를 전달 (`LURECHECK_ALLOW=<대상>`으로 특정 대상 허용, `LURECHECK_HIGH_ACTION=ask`로 확인 요청으로 변경 가능) |
| `review` | 탐지 신호를 표시하고 사용자 확인 요청 |
| `incomplete` | 명령을 통과시키고 검사가 완료되지 않았음을 안내 |
| `no-lure-signals`, `not-found` | 조용히 통과 |

`lurecheck` 오류 또는 타임아웃(기본 `15초`, `LURECHECK_HOOK_TIMEOUT_MS`) 시 명령을 막지 않고 진행합니다. 저장소·패키지가 없는 일반 명령(`ls`, `npm test`, `npx tsc`)은 약 30ms 내에 건너뜁니다.

### MCP 서버만 사용

```bash
claude mcp add lurecheck -- npx -y lurecheck mcp
```

제공 도구:
- `check_repo` — GitHub 저장소, URL, `npm:<package>` 또는 `pypi:<package>` 검사
- `check_install_command` — 셸 명령이 설치하려는 모든 저장소/패키지 추출 및 검사
- `rank_candidates` — 최대 8개 후보를 병렬 검사하여 신뢰도 순으로 정렬
- `scan_local_config` — 로컬 MCP 설정과 설치된 skill 디렉터리를 비밀 값 노출 없이 점검

### Codex CLI & Cursor *(실험적)*

동일한 `lurecheck hook` 진입점을 사용합니다(정확한 설정 형식은 각 에이전트 문서 참조):

- **Codex CLI** (`PreToolUse` Bash; 차단만 지원하므로 `review`는 통과): `npx -y lurecheck hook --agent codex`
- **Cursor** (`.cursor/hooks.json`, `beforeShellExecution`; `allow` / `ask` / `deny` 반환): `npx -y lurecheck hook --agent cursor`

---

## CLI 레퍼런스

```bash
lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc]
lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
lurecheck parse "<shell command>"   # 명령이 가져오거나 설치할 대상 출력
lurecheck hook [--agent claude|codex|cursor]
lurecheck mcp                       # stdio 기반 MCP 서버 실행
lurecheck update-ioc                # 공개 악성 저장소 목록 갱신
```

**지원 대상:** `owner/repo`, 모든 GitHub URL(`codeload.github.com` 포함), `github:owner/repo`, `gh:owner/repo`, `https://www.npmjs.com/package/<pkg>`, `npm:<package>`, `https://pypi.org/project/<pkg>`, `pypi:<package>`, 또는 npm 패키지명.

※ CLI `--lang` 출력 언어는 현재 `en`과 `zh`를 지원합니다. stdout이 터미널이 아니면 자동으로 JSON을 출력합니다.

### 종료 코드

| 코드 | 의미 |
|---:|---|
| `0` | `no-lure-signals` (미끼 신호 없음) |
| `1` | 오류, 잘못된 대상 또는 `not-found` |
| `2` | `review` (검토 필요) |
| `3` | `high` 또는 `known-malicious` (고위험 / 알려진 악성) |
| `4` | `incomplete` (데이터 부족, 주로 API 한도 초과) |

### 환경 변수

| 변수 | 기본값 | 설명 |
|---|---|---|
| `LURECHECK_GITHUB_TOKEN` / `GITHUB_TOKEN` / `GH_TOKEN` | `gh auth token` | GitHub API 인증 (시간당 60 → 5,000회) |
| `LURECHECK_LANG` | 시스템 로캘 (`en` / `zh`) | CLI 및 훅 출력 언어 |
| `LURECHECK_ALLOW` | *(없음)* | 쉼표로 구분한 대상 (`owner/repo`, GitHub URL, npm 패키지 또는 `pypi:<package>`). 휴리스틱 `high` 차단을 해제 (`known-malicious`에는 적용 안 됨) |
| `LURECHECK_HIGH_ACTION` | `deny` | `ask` 설정 시 휴리스틱 `high`에서 차단 대신 사용자 확인 (`known-malicious`에는 적용 안 됨) |
| `LURECHECK_HOOK_TIMEOUT_MS` | `15000` | 훅 타임아웃(ms) |
| `LURECHECK_CACHE_DIR` | `~/.cache/lurecheck` | HTTP 및 IOC 응답 캐시 디렉터리 |
| `LURECHECK_IOC_FILE` | *(없음)* | 사용자 정의 로컬 차단 목록(줄당 `owner/repo` 또는 URL) |

---

## 탐지 규칙

모든 결과에는 근거 데이터가 함께 제공되며, 공개 위협 보고서에 명시된 경우가 아니라면 "악성코드" 대신 "신호"로 표기합니다.

### 결정적 규칙 (1개라도 해당 시 → `high` / `known-malicious`)

| 규칙 | 탐지 내용 |
|---|---|
| `IOC_KNOWN_MALICIOUS` | 공개 위협 보고서에 등재된 악성 저장소 (런타임 다운로드) |
| `README_ARCHIVE_LURE` | README 링크 대부분(또는 동일 파일 3회 이상)이 압축/실행 파일을 가리킴(상대 경로 링크 포함). 체크섬이 있는 CI 릴리스 및 동일 소유자의 CI 아티팩트(`nightly.link`, Actions)는 제외 |
| `OBFUSCATED_INSTALL_COMMAND` | base64 디코딩 결과를 셸로 파이프하거나 인코딩된 PowerShell 명령 실행을 지시하는 README |
| `CLONED_HISTORY_IMPERSONATION` | 포크가 아니면서 훨씬 인기 있는 동명 저장소(조직 저장소 포함)의 커밋 SHA를 포함하고, 새 소유자가 README 수정이나 아카이브 첨부만 수행 |

### 점수 신호 (`30+` → `review`, `60+` → `high`)

| 분류 | 규칙 |
|---|---|
| **아카이브 및 링크** | `ARCHIVE_DOWNLOAD_LINK`, `ARCHIVE_IN_REPO`, `LURE_STYLE_ARCHIVE_NAME` (`Software_v1.8.zip` 등), `FILEHOST_DOWNLOAD_LINK` (MediaFire, Mega, Gofile, 단축 URL), `README_REDIRECTS_TO_OTHER_REPO`, `PAGES_DOWNLOAD_REDIRECT` |
| **에이전트 및 npm 주장** | `AGENT_ARTIFACT_AS_BINARY` (매니페스트 없이 아카이브로 설치하는 skill/MCP), `NPM_REPOSITORY_MISMATCH` (npm provenance가 없고 주장한 GitHub 저장소에 해당 패키지 언급이 없는 경우) |
| **이력 및 계정** | `COPIED_HISTORY`, `LOOKALIKE_OWNER` (인기 소유자와 1–2글자 차이), `SAME_NAME_AS_POPULAR`, `README_ONLY_ACTIVITY`, `NEW_ACCOUNT`, `THROWAWAY_ACCOUNT`, `GENERATED_USERNAME` |
| **참여도 및 사회공학** | `STAR_BURST_THEN_FLAT` (7일 내 80%+ 스타 급증 후 정지), `STARS_WITHOUT_ENGAGEMENT` (300+ 스타, 0 포크), `PIRACY_BAIT`, `BYPASS_WARNINGS_COACHING` (OS 보안 경고나 백신 우회 유도), `FAKE_METRIC_BADGES` (정적 가짜 설치 수/평점 배지), `ISSUES_DISABLED` |

### 신뢰 신호 (점수를 낮추되 결정적 규칙은 무효화하지 않음)

- `VERIFIED_ORGANIZATION` — 도메인이 인증된 GitHub 조직
- `OFFICIAL_MCP_REGISTRY` — `registry.modelcontextprotocol.io` 등재 (벤더 도메인 네임스페이스 가중치가 `io.github.*`보다 높음)
- `CI_BUILT_RELEASES` — CI 봇이 업로드한 릴리스 (체크섬/서명 포함 시 추가 가중치)
- `NPM_PROVENANCE` — npm provenance 증명 존재 *(존재 여부 확인, 서명 미검증)*
- `ESTABLISHED_OWNER` — 가입 3년 이상, 팔로워 100명 이상 계정
- `ORGANIC_ENGAGEMENT` — 자연스러운 포크·워처·이슈/PR 활동

---

## 개인정보·네트워크·데이터

- **접속 호스트:** `api.github.com`, `registry.modelcontextprotocol.io`, `registry.npmjs.org`, IOC 목록용 `raw.githubusercontent.com`만 사용합니다.
- **텔레메트리 없음:** 분석·추적·계정 등록 없음.
- **IOC 런타임 다운로드:** 발행처 라이선스가 명시되지 않아 패키지에 번들하지 않고 실행 시 받아옵니다. 현재 [Island Security Research의 AgentBaiting 목록](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting)(약 7,600개 저장소)을 사용합니다.
- **집계 스타 이력 사용:** 2026년 7월 이후 GitHub가 개별 stargazer 목록을 관리자 전용으로 제한함에 따라 집계된 스타 이력을 조회합니다.

---

## 평가 결과

**2026-11-18** 기준 살아 있는 FakeGit 저장소를 대상으로 **IOC 규칙을 끈 상태**(휴리스틱 단독)로 측정했습니다. 정상 저장소는 오탐이 나기 쉬운 사례(`.exe`/`.zip` 배포 앱, zip 배포 브라우저 확장, 게임 모드, 릴리스 전용 저장소, Issues 꺼진 미러 등) 위주로 수동 선별했습니다.

| 데이터셋 | `high` 탐지율 | `high` 또는 `review` 탐지율 | 정상 저장소 오탐 |
|---|---:|---:|---:|
| 홀드아웃, 동결 규칙 (미끼 200 / 정상 89) | 96.0% | 99.5% | 1 / 89 |
| 홀드아웃, 최종 규칙 | 96.0% | 99.5% | 0 / 89 |
| 튜닝 세트, 최종 규칙 (미끼 200 / 정상 183) | 95.0% | 100.0% | 0 / 183 |

첫 번째 행이 엄격한 표본 외(out-of-sample) 결과입니다. 유일한 오탐(`jellyfin-media-player`)은 자체 nightly CI 빌드 링크 때문이었으며, 최종 규칙에서 동일 소유자의 CI 아티팩트를 예외 처리했습니다. 집계 요약은 [`eval/summary/`](eval/summary)에 있습니다.

---

## 한계점

- 휴리스틱은 우회될 수 있으며, 공격자가 저비용으로 위조하기 어려운 요소는 신뢰 신호(인증 조직, 공식 레지스트리, 빌드 출처 증명)입니다.
- `no-lure-signals`는 안전 보장이 아닙니다.
- README가 아닌 외부 GitHub Pages 사이트에만 다운로드 링크를 두는 미끼는 탐지되지 않습니다(홀드아웃 200개 중 1개).
- 이 평가는 FakeGit 유형을 다루며, 악성 소스코드가 직접 포함된 저장소(가짜 채용 과제 등)는 콘텐츠 스캐너가 필요합니다.

---

## 개발

```bash
npm ci
npm run typecheck
npm test          # 오프라인 실행: 녹화된 API 픽스처 + 단위 테스트
npm run build     # dist/ 번들 및 plugin/dist/ 동기화
```

---

## 라이선스

[MIT](LICENSE)
