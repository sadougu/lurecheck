# lurecheck

**Is this repo, skill or MCP server what it claims to be?** lurecheck checks a GitHub repository, or the repository behind an npm package, for the marks of a lure *before* you or your coding agent clone or install it.

[中文说明](README.zh-CN.md)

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

> `sadougu/lurecheck-demo-lure` is a harmless test fixture maintained for trying out `lurecheck` safely (its zip contains only plain text).

## Why

In July 2026 Island Security documented **FakeGit / AgentBaiting**: about 7,600 fake GitHub repositories, 800+ of them posing as agent skills and MCP servers, with over 14 million downloads. Asked for things like "a free Walmart MCP server", Claude Code, Gemini and ChatGPT each recommended one of them.

These repos are hard for code scanners to catch: the code is usually a verbatim copy of a real project, and the payload sits inside a zip that the README tells you to download. What gives them away is **provenance**: copied history, a README that funnels every link to one archive, bought stars, a look-alike owner. lurecheck looks at exactly that.

lurecheck does **not** scan code. Pair it with a content scanner or a sandbox for code you do not know.

## Install

```bash
npx lurecheck check owner/repo
```

Node 20+. No account, no telemetry. A GitHub token is optional but recommended: lurecheck picks up `GITHUB_TOKEN`, `GH_TOKEN` or `gh auth token` automatically, which raises the GitHub limit from 60 to 5,000 requests an hour. One check costs about 8–10 requests and results are cached.

### Claude Code plugin

The plugin adds a hook that checks every `git clone`, `gh repo clone`, `npx`, global `npm install`, `uvx --from git+…`, `pip install git+…`, `curl`/`wget` from GitHub, `claude mcp add … -- …` and `brew tap`. It also adds MCP tools (`check_repo`, `check_install_command`, `rank_candidates`) and a skill that tells Claude to vet sources before recommending them.

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

Or try it from a local checkout: `claude --plugin-dir ./plugin`.

| Verdict | What the hook does |
|---|---|
| `known-malicious`, `high` | denies the command and tells Claude why (set `LURECHECK_HIGH_ACTION=ask` to be asked instead) |
| `review` | asks you to confirm, showing the signals |
| `incomplete` | lets the command through and tells Claude the check could not finish |
| `no-lure-signals`, `not-found` | stays silent |

If lurecheck itself fails or times out (15 s, `LURECHECK_HOOK_TIMEOUT_MS`), the command goes ahead. Commands without a repo or package (`ls`, `npm test`, `npx tsc`) are skipped in about 30 ms.

### Other agents (not yet tested)

Both use the same `lurecheck hook` entry point; check your agent's hook docs for the exact file format of your version.

- **Codex CLI** (`PreToolUse` on Bash; Codex hooks can only deny, so `review` results pass through): command `npx -y lurecheck hook --agent codex`.
- **Cursor** (`.cursor/hooks.json`, `beforeShellExecution`): command `npx -y lurecheck hook --agent cursor`; returns `allow`, `ask` or `deny`.

### MCP server only

```bash
claude mcp add lurecheck -- npx -y lurecheck mcp
```

## Usage

```bash
lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc]
lurecheck parse "<shell command>"   # which repos/packages would this install?
lurecheck update-ioc                # refresh the public malicious-repo lists
```

Targets: `owner/repo`, any GitHub URL, `github:owner/repo`, `npm:<package>` or a bare package name. Output is JSON when stdout is not a terminal.

| Exit code | Meaning |
|---|---|
| 0 | no lure signals |
| 1 | error, or the repo/package does not exist |
| 2 | review |
| 3 | high risk or known malicious |
| 4 | incomplete (usually the rate limit) |

## What it checks

**Decisive**: any one of these means `high`.

| Rule | Signal |
|---|---|
| `IOC_KNOWN_MALICIOUS` | Listed in a public threat report (downloaded at runtime, see below) |
| `README_ARCHIVE_LURE` | Most README links, or the same archive 3+ times, point at a zip/exe/cmd/msi (including relative repo links). CI-built release downloads with checksums and the owner's own CI artifacts (nightly.link, Actions) don't count |
| `OBFUSCATED_INSTALL_COMMAND` | README instructs running a base64-decoded payload piped to a shell (`base64 -d \| sh`) or PowerShell `-EncodedCommand` |
| `CLONED_HISTORY_IMPERSONATION` | Not a fork, but contains a commit from a far more popular repo with the same name, and the new owner only edits the README or ships an archive |

**Signals**: these add up. A score of 30 or more means `review`, 60 or more means `high`.

`NPM_REPOSITORY_MISMATCH` (an npm package has no provenance and the claimed GitHub repo does not reference it; prevents spoofing a trusted repo in `package.json`) · `FILEHOST_DOWNLOAD_LINK` (README links to third-party file hosts like MediaFire/Mega/Gofile or download URL shorteners) · `README_REDIRECTS_TO_OTHER_REPO` (the README sends you to another repo's Releases to download; much weaker for a sibling repo of an established owner) · `LURE_STYLE_ARCHIVE_NAME` (a committed archive named like FakeGit payloads: `Software_v1.8.zip`, `v3.1-alpha.1.zip`) · `STAR_BURST_THEN_FLAT` (80%+ of stars inside 7 days, then nothing; read from GitHub's star-history endpoint) · `STARS_WITHOUT_ENGAGEMENT` (300+ stars, no forks) · `PIRACY_BAIT` (crack/keygen/activator, "Pro 2026 installer") · `LOOKALIKE_OWNER` (owner name 1–2 characters from a popular same-name repo's owner) · `AGENT_ARTIFACT_AS_BINARY` (a "skill" or "MCP server" with no manifest, installed from an archive) · `BYPASS_WARNINGS_COACHING` ("click More info → Run anyway", "disable your antivirus") · `FAKE_METRIC_BADGES` (static "installs 3.4k" badges) · `PAGES_DOWNLOAD_REDIRECT` · `ARCHIVE_DOWNLOAD_LINK` · `ARCHIVE_IN_REPO` · `COPIED_HISTORY` · `README_ONLY_ACTIVITY` · `ISSUES_DISABLED` · `NEW_ACCOUNT` · `THROWAWAY_ACCOUNT` · `GENERATED_USERNAME` · `SAME_NAME_AS_POPULAR`

**Trust**: these lower the score but never cancel a decisive rule.

`VERIFIED_ORGANIZATION` (org with a verified domain) · `OFFICIAL_MCP_REGISTRY` (listed in registry.modelcontextprotocol.io; a vendor-domain namespace counts more than `io.github.*`) · `CI_BUILT_RELEASES` · `NPM_PROVENANCE` (attestation present, signature not verified) · `ESTABLISHED_OWNER` · `ORGANIC_ENGAGEMENT`

Every finding comes with the data behind it, and the wording says "signal", not "malware", unless a threat report names the repo.

## Network and data

lurecheck only talks to `api.github.com`, `registry.modelcontextprotocol.io`, `registry.npmjs.org` and `raw.githubusercontent.com` (for the IOC list). Responses are cached in `~/.cache/lurecheck` (`LURECHECK_CACHE_DIR`).

Known-malicious lists are downloaded at runtime and **not bundled**, because their publishers have not attached a license. Today that is [Island Security Research's AgentBaiting list](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting) (about 7,600 repositories). You can add your own list with `LURECHECK_IOC_FILE`, one `owner/repo` or URL per line.

Since July 2026 GitHub shows stargazer lists only to repository admins, so lurecheck reads aggregate star history instead of looking at individual stargazers.

## Evaluation

Measured on 2026-11-18 against repositories from the FakeGit list that were still live, with the IOC rule switched off so only the heuristics count. Legit repos were hand-picked and lean toward hard cases: apps that ship exe/zip releases, browser extensions that distribute zips, mods and patchers, release-only repos, and mirrors with Issues off.

| Set | Lures rated high | Lures rated high or review | Legit repos flagged |
|---|---|---|---|
| Held-out, rules frozen (200 lures, 89 legit) | 96.0% | 99.5% | 1 of 89 |
| Held-out, final rules | 96.0% | 99.5% | 0 of 89 |
| Tuning set, final rules (200 lures, 183 legit) | 95.0% | 100% | 0 of 183 |

The first row is the honest out-of-sample number. Its one false positive, jellyfin-media-player, linked its nightly CI builds; the final rules exempt an owner's own CI artifacts, which is why the second row is no longer strictly out-of-sample. Under the final rules the highest-scoring legit repo sits at 25 and the lowest-scoring caught lure at 35, either side of the review line at 30. A check costs about 8 GitHub API calls.

The aggregate output of each run is in [`eval/summary/`](eval/summary). Per-repo results are not committed because they would republish the IOC list, which has no license.

Reproduce (needs a GitHub token):

```bash
node dist/eval.mjs sample --lures 200 --legit-file eval/legit.txt
node dist/eval.mjs sample --lures 200 --legit-file eval/legit-holdout.txt --seed 7 --exclude eval/samples.json --out eval/samples-holdout.json
node dist/eval.mjs run --samples eval/samples-holdout.json
```

## Limitations

- Heuristics can be evaded, and an open rulebook makes that easier. The trust signals (verified orgs, official registries, provenance) are the part attackers cannot fake cheaply.
- A `no-lure-signals` result is not a safety guarantee.
- Lures that put the download link only on their GitHub Pages site, not in the README, are missed (1 of 200 in the held-out set).
- The evaluation covers one campaign (FakeGit). Other campaigns, such as fake job-interview repos with malicious code, are a content scanner's job.

## Development

```bash
npm install
npm test          # offline: recorded API fixtures + rule, parser and hook tests
npm run build     # bundles dist/ and copies it into plugin/dist
```

Record a new fixture: `LURECHECK_RECORD_DIR=test/fixtures/owner_repo node dist/cli.mjs check owner/repo --no-ioc --json > test/fixtures/owner_repo.result.json`.

## License

MIT
