<div align="center">

# lurecheck

**Is that GitHub repo, agent skill, or MCP server what it claims to be?**

Check provenance *before* you or your coding agent clone, run, or install it.

[![npm version](https://img.shields.io/npm/v/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![npm weekly downloads](https://img.shields.io/npm/dw/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![CI](https://img.shields.io/github/actions/workflow/status/sadougu/lurecheck/ci.yml?branch=main&label=CI)](https://github.com/sadougu/lurecheck/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/lurecheck)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/lurecheck)](LICENSE)

**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md)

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
> [`sadougu/lurecheck-demo-lure`](https://github.com/sadougu/lurecheck-demo-lure) is a harmless test fixture maintained for trying out `lurecheck` safely (its zip contains only plain text).

## Contents

- [Why lurecheck?](#why-lurecheck)
- [Quick Start](#quick-start)
- [Agent Integrations](#agent-integrations)
- [CLI Reference](#cli-reference)
- [Detection Rules](#detection-rules)
- [Privacy, Network & Data](#privacy-network--data)
- [Evaluation](#evaluation)
- [Limitations](#limitations)
- [Development](#development)
- [License](#license)

---

## Why lurecheck?

In July 2026, Island Security documented **FakeGit / AgentBaiting**: roughly 7,600 fake GitHub repositories—800+ posing as agent skills and MCP servers—accumulating over 14 million downloads. When asked for something like *"a free Walmart MCP server"*, Claude Code, Gemini, and ChatGPT each recommended one of them.

Traditional code scanners struggle with these lures because the source tree is often a verbatim copy of a real project while the payload sits inside a downloadable archive linked from the README. What exposes them is **provenance**:

- Copied commit history re-published under an unrelated account
- READMEs that funnel links to a single archive, external file host, or obfuscated shell one-liner
- Bought star bursts without organic forks or engagement
- Look-alike owner names and spoofed npm `repository` claims

> [!NOTE]
> `lurecheck` inspects **provenance and lure signals**—it does **not** scan source code. Pair it with a content scanner or sandbox for unfamiliar code.

---

## Quick Start

Requires **Node.js 20+**. Zero runtime dependencies, no account, no telemetry.

```bash
# Check a GitHub repository
npx lurecheck check owner/repo

# Check the repository behind an npm package
npx lurecheck check npm:some-mcp-server

# Try the harmless demo lure
npx lurecheck check sadougu/lurecheck-demo-lure
```

### GitHub API Quota (Recommended)

A single check makes about **6–10 requests** and caches responses locally. A GitHub token is optional, but setting one raises your rate limit from **60 to 5,000 requests/hour**:

- `lurecheck` automatically reads `LURECHECK_GITHUB_TOKEN`, `GITHUB_TOKEN`, `GH_TOKEN`, or `gh auth token` (from `gh auth login`).

---

## Agent Integrations

### Claude Code Plugin

Installs a `PreToolUse` hook, four MCP tools (`check_repo`, `check_install_command`, `rank_candidates`, `scan_local_config`), and a vetting skill that prompts Claude to verify sources before recommending or installing them.

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

Or test directly from a local checkout:

```bash
claude --plugin-dir ./plugin
```

The hook automatically inspects `git clone`, `gh repo clone`, `npx`/`bunx`/`pnpm dlx`, global `npm`/`pnpm`/`yarn`/`bun` installs, direct GitHub npm specs (`npm install github:owner/repo`), PyPI tools (`uvx`, `uv tool`, `pipx`), `uvx`/`pip` `git+` URLs, `curl`/`wget` GitHub downloads, `claude mcp add` / `add-json`, `brew tap`, `deno run npm:…`, and nested `sh -c` / `bash -lc` commands.

| Verdict | Hook behavior |
|---|---|
| `known-malicious` | Always denies the command and explains why (cannot be bypassed with `LURECHECK_ALLOW` or `LURECHECK_HIGH_ACTION`) |
| `high` | Denies the command and explains why (set `LURECHECK_ALLOW=<target>` to allow specific targets, or `LURECHECK_HIGH_ACTION=ask` to prompt instead) |
| `review` | Prompts you to confirm and displays the triggered signals |
| `incomplete` | Lets the command through and adds context explaining the check could not finish |
| `no-lure-signals`, `not-found` | Stays silent |

If `lurecheck` errors or times out (`15 s` default, `LURECHECK_HOOK_TIMEOUT_MS`), the command proceeds without blocking. Unrelated shell commands (`ls`, `npm test`, `npx tsc`) are skipped in ~30 ms.

### MCP Server Only

```bash
claude mcp add lurecheck -- npx -y lurecheck mcp
```

Exposed tools:
- `check_repo` — vet a GitHub repo, URL, `npm:<package>`, or `pypi:<package>`
- `check_install_command` — extract and check every repo/package in a shell command
- `rank_candidates` — check up to 8 candidates concurrently and order them from most to least trustworthy
- `scan_local_config` — audit local MCP configs and installed skill directories without exposing secrets

### Hook Setup for Claude Code, Cursor & Codex CLI

Use `lurecheck setup` to register `lurecheck hook` automatically with atomic backups and idempotent JSON merging, or `lurecheck uninstall` to remove only `lurecheck`-managed entries while leaving all other hooks untouched:

```bash
# Configure a single agent (default scope: user)
npx lurecheck setup cursor
npx lurecheck setup codex
npx lurecheck setup claude

# Configure all supported agents and run an offline synthetic hook verification
npx lurecheck setup all --verify

# Preview exact planned changes without touching disk
npx lurecheck setup cursor --dry-run

# Write repository-local configs (e.g. .cursor/hooks.json, .codex/hooks.json, .claude/settings.json)
npx lurecheck setup cursor --scope project

# Override the default `npx -y lurecheck` command for a global or local binary
npx lurecheck setup all --command lurecheck

# Remove only lurecheck-managed hook entries
npx lurecheck uninstall cursor
npx lurecheck uninstall all --scope project
```

Supported hook targets and config files:

- **Claude Code** (`~/.claude/settings.json` or `.claude/settings.json`, `PreToolUse` on `Bash` and `WebFetch`): `npx -y lurecheck hook --agent claude`
- **Codex CLI** (`~/.codex/hooks.json` / `$CODEX_HOME/hooks.json` or `.codex/hooks.json`, `PreToolUse` on `Bash`; supports deny-only so `review` passes through): `npx -y lurecheck hook --agent codex`
- **Cursor** (`~/.cursor/hooks.json` or `.cursor/hooks.json`, `beforeShellExecution`; returns `allow`, `ask`, or `deny`): `npx -y lurecheck hook --agent cursor`

---

## CLI Reference

```bash
lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc]
lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
lurecheck setup [claude|cursor|codex|all] [--scope user|project] [--command <cmd>] [--dry-run] [--verify] [--json] [--lang en|zh]
lurecheck uninstall [claude|cursor|codex|all] [--scope user|project] [--command <cmd>] [--dry-run] [--json] [--lang en|zh]
lurecheck parse "<shell command>"   # list repos/packages a command would fetch or install
lurecheck hook [--agent claude|codex|cursor]
lurecheck mcp                       # run the MCP server over stdio
lurecheck update-ioc                # refresh public known-malicious lists
```

**Supported targets:** `owner/repo`, any GitHub URL (including `codeload.github.com`), `github:owner/repo`, `gh:owner/repo`, `https://www.npmjs.com/package/<pkg>`, `npm:<package>`, `https://pypi.org/project/<pkg>`, `pypi:<package>`, or a bare npm package name.

Output automatically switches to JSON when stdout is not a TTY.

### Exit Codes

| Code | Meaning |
|---:|---|
| `0` | `no-lure-signals` |
| `1` | Error, invalid target, or `not-found` |
| `2` | `review` |
| `3` | `high` or `known-malicious` |
| `4` | `incomplete` (e.g., GitHub API rate limit) |

### Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `LURECHECK_GITHUB_TOKEN` / `GITHUB_TOKEN` / `GH_TOKEN` | `gh auth token` | GitHub API authentication (60 → 5,000 req/hr) |
| `LURECHECK_LANG` | System locale (`en` / `zh`) | Output language for CLI and hook messages |
| `LURECHECK_ALLOW` | *(none)* | Comma-separated list of targets (`owner/repo`, GitHub URL, npm package, or `pypi:<package>`) to bypass heuristic `high` hook blocks (never bypasses `known-malicious`) |
| `LURECHECK_HIGH_ACTION` | `deny` | Set to `ask` to prompt instead of blocking on heuristic `high` (never downgrades `known-malicious`) |
| `LURECHECK_HOOK_TIMEOUT_MS` | `15000` | Hook timeout in milliseconds before failing open |
| `LURECHECK_CACHE_DIR` | `~/.cache/lurecheck` | Directory for cached HTTP & IOC responses |
| `LURECHECK_IOC_FILE` | *(none)* | Optional local blocklist (one `owner/repo` or URL per line) |

---

## Detection Rules

Every finding includes the underlying evidence data. Wording reports **signals**, not "malware", unless a public threat report explicitly lists the repository.

### Decisive Rules (any one → `high` / `known-malicious`)

| Rule | What it detects |
|---|---|
| `IOC_KNOWN_MALICIOUS` | Listed in a public threat report (downloaded at runtime) |
| `README_ARCHIVE_LURE` | Most clickable README links (or 3+ links to the same file) point to an archive/executable (including relative repo links); exempts CI-built releases with checksums and same-owner CI artifacts (`nightly.link`, Actions) |
| `OBFUSCATED_INSTALL_COMMAND` | README instructs running a base64-decoded payload piped into a shell or an encoded PowerShell command |
| `CLONED_HISTORY_IMPERSONATION` | Non-fork repo sharing a commit SHA with a far more popular same-name repo (including org-owned originals) while the copier only edits the README or ships an archive |

### Scoring Signals (`30+` → `review`, `60+` → `high`)

| Category | Rules |
|---|---|
| **Archives & Links** | `ARCHIVE_DOWNLOAD_LINK`, `ARCHIVE_IN_REPO`, `LURE_STYLE_ARCHIVE_NAME` (`Software_v1.8.zip`, `v3.1-alpha.1.zip`), `FILEHOST_DOWNLOAD_LINK` (MediaFire, Mega, Gofile, download shorteners), `README_REDIRECTS_TO_OTHER_REPO`, `PAGES_DOWNLOAD_REDIRECT` |
| **Agent & Package Claims** | `AGENT_ARTIFACT_AS_BINARY` ("skill"/"MCP" with no manifest, installed via archive), `NPM_REPOSITORY_MISMATCH` (npm package with no provenance whose claimed GitHub repo does not reference it—prevents spoofing trusted repos) |
| **History & Identity** | `COPIED_HISTORY`, `LOOKALIKE_OWNER` (1–2 edits from a popular owner), `SAME_NAME_AS_POPULAR`, `README_ONLY_ACTIVITY`, `NEW_ACCOUNT`, `THROWAWAY_ACCOUNT`, `GENERATED_USERNAME` |
| **Engagement & Social Engineering** | `STAR_BURST_THEN_FLAT` (80%+ of stars in 7 days, then flat), `STARS_WITHOUT_ENGAGEMENT` (300+ stars, 0 forks), `PIRACY_BAIT`, `BYPASS_WARNINGS_COACHING` (coaches users past OS warnings or security software), `FAKE_METRIC_BADGES` (static install/rating badges), `ISSUES_DISABLED` |

### Trust Signals (reduce score, never override decisive rules)

- `VERIFIED_ORGANIZATION` — GitHub org with a verified domain
- `OFFICIAL_MCP_REGISTRY` — listed in `registry.modelcontextprotocol.io` (vendor domains weigh more than `io.github.*`)
- `CI_BUILT_RELEASES` — release assets uploaded by CI bots (extra weight with checksums/signatures)
- `NPM_PROVENANCE` — npm provenance attestation present *(presence checked, signature not verified)*
- `ESTABLISHED_OWNER` — 3+ year old account with 100+ followers
- `ORGANIC_ENGAGEMENT` — healthy forks, watchers, and open issues/PRs

---

## Privacy, Network & Data

- **Hosts contacted:** strictly `api.github.com`, `registry.modelcontextprotocol.io`, `registry.npmjs.org`, and `raw.githubusercontent.com` (for the IOC list).
- **No telemetry:** zero analytics, zero tracking, zero account required.
- **IOC lists downloaded at runtime:** not bundled in the repository or npm package because publishers have not attached a license. Currently uses [Island Security Research's AgentBaiting list](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting) (~7,600 repos).
- **Aggregate star history:** since July 2026 GitHub restricts individual stargazer lists to repo admins, so `lurecheck` uses aggregate star-history time series.

---

## Evaluation

Measured on **2026-11-18** against still-live FakeGit repositories with **IOC matching disabled** (heuristics only). Legitimate repositories were hand-picked to stress-test hard cases: desktop apps shipping `.exe`/`.zip` releases, browser extensions distributing zips, game mods/patchers, release-only repos, and mirrors with Issues turned off.

| Dataset | Lures rated `high` | Lures rated `high` or `review` | Legit repos flagged |
|---|---:|---:|---:|
| Held-out, rules frozen (200 lures, 89 legit) | 96.0% | 99.5% | 1 / 89 |
| Held-out, final rules | 96.0% | 99.5% | 0 / 89 |
| Tuning set, final rules (200 lures, 183 legit) | 95.0% | 100.0% | 0 / 183 |

The first row is the strictly out-of-sample result; its single false positive (`jellyfin-media-player`) linked its own nightly CI builds, which led to exempting same-owner CI artifacts in the final rules. Under the final rules, the highest-scoring legitimate repo scores **25** and the lowest-scoring caught lure scores **35** (straddling the `review` threshold of 30).

Aggregate summaries live in [`eval/summary/`](eval/summary) (per-repo results are omitted to avoid redistributing the unlicensed IOC list).

<details>
<summary>Reproduce the evaluation (requires a GitHub token)</summary>

```bash
npm run build
node dist/eval.mjs sample --lures 200 --legit-file eval/legit.txt
node dist/eval.mjs sample --lures 200 --legit-file eval/legit-holdout.txt --seed 7 --exclude eval/samples.json --out eval/samples-holdout.json
node dist/eval.mjs run --samples eval/samples-holdout.json
```

</details>

---

## Limitations

- Open heuristics can be evaded over time; trust signals (verified orgs, official registries, build provenance) are the signals attackers cannot fake cheaply.
- `no-lure-signals` is **not** a safety guarantee.
- Lures that place download links exclusively on an external GitHub Pages site (not in the README) are missed (1 of 200 in the held-out set).
- The evaluation measures FakeGit-style lures; repositories with malicious source code (e.g., fake coding-interview repos) require a content scanner.

---

## Development

```bash
npm ci
npm run typecheck
npm test          # offline: recorded API fixtures + rule, parser, CLI, MCP, and hook tests
npm run build     # bundles dist/ and syncs plugin/dist/
```

Record a new offline test fixture:

```bash
LURECHECK_RECORD_DIR=test/fixtures/owner_repo node dist/cli.mjs check owner/repo --no-ioc --json > test/fixtures/owner_repo.result.json
```

---

## License

[MIT](LICENSE)
