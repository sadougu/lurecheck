<div align="center">

# lurecheck

**Is that GitHub repo, agent skill or MCP server what it claims to be?**

Checks where code comes from *before* you or your coding agent clone, run or install it.

[![npm version](https://img.shields.io/npm/v/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![npm weekly downloads](https://img.shields.io/npm/dw/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![CI](https://img.shields.io/github/actions/workflow/status/sadougu/lurecheck/ci.yml?branch=main&label=CI)](https://github.com/sadougu/lurecheck/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/lurecheck)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/lurecheck)](LICENSE)

**English** · [简体中文](docs/readme/README.zh-CN.md) · [日本語](docs/readme/README.ja.md) · [한국어](docs/readme/README.ko.md) · [Español](docs/readme/README.es.md)

</div>

- **Stops your agent, not just you.** A hook for Claude Code, Cursor, Codex, GitHub Copilot and Gemini CLI checks install commands before they run.
- **Audits what is already there.** `lurecheck scan` checks the MCP servers and skills configured on your machine.
- **Explains every verdict.** You see which signals fired, the evidence and the points each one added.
- **Free and private.** No account, no telemetry, nothing to install besides Node.js 20+.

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

<sub>Shortened: the real output also prints the evidence under each line. [`lurecheck-demo-lure`](https://github.com/sadougu/lurecheck-demo-lure) is a harmless test repository; its zip contains only plain text.</sub>

## Why lurecheck?

In July 2026, Island Security Research documented [FakeGit](https://www.island.io/blog/agentbaiting-how-800-fake-ai-skills-and-mcp-servers-delivered-malware): about 7,600 malicious GitHub repositories, more than 800 of them posing as agent skills or MCP servers. Release files in roughly 200 of them had been downloaded over 14 million times. In Island's tests, Claude Code, Gemini and ChatGPT all surfaced these repositories without being shown a link.

Code scanners tend to miss them, because the source is often a copy of a real project and the malware sits in a zip that the README links to. What gives them away is their **provenance**:

- commit history copied from another project and published under an unrelated account
- a README whose links all lead to one archive, a file host or an obfuscated one-line command
- stars that arrive in one burst, with no forks or issues to match
- look-alike owner names, and npm or PyPI packages that claim someone else's repository

> [!IMPORTANT]
> lurecheck looks at provenance. It does **not** read the source code for malware, and "no lure signals found" is not a safety guarantee. For unfamiliar code, use it together with a code scanner or a sandbox.

## Quick start

```bash
# A GitHub repository
npx lurecheck check owner/repo

# The repository behind an npm or PyPI package
npx lurecheck check npm:some-mcp-server
npx lurecheck check pypi:some-mcp-server

# Every MCP server and skill already configured on this machine
npx lurecheck scan
```

**Set up a GitHub token.** One check usually takes 6–10 GitHub requests, and without a token GitHub allows only 60 an hour. If you have run `gh auth login`, lurecheck already uses that token. Otherwise set `GITHUB_TOKEN`; it needs no special permissions for public repositories, and the limit rises to 5,000 an hour.

## Protect your coding agent

### Claude Code

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

The plugin adds the hook, four [MCP tools](#mcp-server) and a skill that tells Claude to check a source before recommending it. The hook also covers `WebFetch`: when Claude opens the page of a suspicious repository, it gets a warning along with it.

**Check that it works:** ask Claude to run `git clone https://github.com/sadougu/lurecheck-demo-lure`. The command should be denied, with the reasons listed.

### Cursor *(experimental)*

Add this to `~/.cursor/hooks.json`, or to `.cursor/hooks.json` in a project:

```json
{
  "version": 1,
  "hooks": {
    "beforeShellExecution": [{ "command": "npx -y lurecheck hook --agent cursor", "timeout": 30 }]
  }
}
```

### Codex CLI *(experimental)*

Add this to `~/.codex/hooks.json`, or to `.codex/hooks.json` in a trusted project:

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

Then run `/hooks` in Codex and trust the new hook. Codex skips hooks that you have not reviewed.

### GitHub Copilot *(experimental)*

Add this to `.github/hooks/lurecheck.json` (Copilot CLI) or your VS Code Copilot hooks configuration:

```json
{
  "version": 1,
  "hooks": {
    "preToolUse": [
      {
        "type": "command",
        "bash": "npx -y lurecheck hook --agent copilot",
        "timeoutSec": 30
      }
    ],
    "sessionStart": [
      {
        "type": "command",
        "bash": "npx -y lurecheck hook --agent copilot",
        "timeoutSec": 30
      }
    ]
  }
}
```

When `--agent` is omitted, lurecheck auto-detects Copilot CLI payloads (`preToolUse` / `sessionStart` / `toolArgs`) and `COPILOT_CLI` / `AI_AGENT` environment markers.

### Gemini CLI *(experimental)*

Add this to `~/.gemini/settings.json`, or to `.gemini/settings.json` in a project:

```json
{
  "hooks": {
    "BeforeTool": [
      {
        "matcher": "run_shell_command",
        "hooks": [{ "type": "command", "command": "npx -y lurecheck hook --agent gemini", "timeout": 30000 }]
      }
    ],
    "SessionStart": [
      {
        "hooks": [{ "type": "command", "command": "npx -y lurecheck hook --agent gemini", "timeout": 30000 }]
      }
    ]
  }
}
```

### What the hook does

| Verdict | Claude Code | Cursor | Codex CLI | GitHub Copilot | Gemini CLI |
|---|---|---|---|---|---|
| `known-malicious` | Denies, always | Denies, always | Denies, always | Denies, always | Denies, always |
| `high` | Denies | Denies | Denies | Denies | Denies |
| `review` | Asks you | Asks you | Lets it through¹ | Asks you | Lets it through, with a warning² |
| `incomplete` | Lets it through, with a warning | Lets it through, with a warning | Lets it through, warning on stderr | Lets it through, with a warning | Lets it through, with a warning |
| `no-lure-signals`, `not-found` | Silent | Silent | Silent | Allows | Allows |

¹ Codex hooks can deny but not ask, so Codex's own approval settings decide.
² Gemini CLI `BeforeTool` hooks support `allow` or `deny` without `ask`; `review` is allowed with the warning in `reason`, unless targets were truncated.

To let one `high` target through, set `LURECHECK_ALLOW=owner/repo`. To be asked instead of blocked, set `LURECHECK_HIGH_ACTION=ask` (Claude Code, Cursor, and GitHub Copilot). Neither setting unblocks a `known-malicious` target.

If one command installs more than three things, lurecheck checks the first three and then asks you, or denies on Codex and Gemini CLI. If lurecheck itself fails or takes longer than 15 seconds, the command runs: a broken check never blocks your work.

When configured on `SessionStart` / `sessionStart`, lurecheck scans local MCP configs and skills and emits a non-blocking warning if any `high` or `known-malicious` target is found.

### Commands it inspects

| Source | Commands |
|---|---|
| **GitHub** | `git clone`, `git submodule add`, `gh repo clone`, `gh extension install`, `gh release download`, `curl` / `wget` / `iwr` / `irm` of GitHub URLs, `go install`, `cargo install --git`, `brew tap` |
| **npm** | `npx`, `bunx`, `pnpm dlx`, `yarn dlx`, `npm create` / `npm init <name>`, global installs, and GitHub specs such as `npm i name@github:owner/repo` |
| **PyPI** | `uvx`, `uv tool install`, `uv run --with`, `pipx`, and `git+https://github.com/…` installs with `pip` or `uv pip` |
| **Agent tools** | `claude mcp add`, `claude mcp add-json`, `claude plugin marketplace add`, `codex mcp add`, `gemini extensions install`, `npx skills add` |
| **Wrapped commands** | `sh -c`, `bash -lc`, `cmd /c`, `powershell -Command`, `eval`, `sudo`, and `"$(…)"` |

**Not inspected by the hook:** ordinary project dependencies (`npm install <pkg>`, `pip install <pkg>`, `uv add`), which are a package scanner's job; well-known tools such as `prettier` or `pytest`; container images; and scripts from other sites (`curl https://example.com/install.sh | sh`). Commands that install nothing are skipped without any network request.

Run `npx lurecheck parse "<command>"` to preview what the hook would inspect (pass `--all` to list all targets, including project dependencies and common tools).

### MCP server

For any other MCP client, or if you want the tools without the hook:

```bash
claude mcp add lurecheck -- npx -y lurecheck mcp
```

| Tool | Purpose |
|---|---|
| `check_repo` | Check one repository, URL, `npm:<package>` or `pypi:<package>` |
| `check_install_command` | Check up to five sources that a shell command would install |
| `rank_candidates` | Compare up to eight candidates, most trustworthy first |
| `scan_local_config` | Check the MCP servers and skills configured on this machine |

## Audit what you already installed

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

Without a path, `scan` looks in the usual places for these agents:

| Agent | MCP servers | Skills |
|---|:---:|:---:|
| Claude Code | ✓ | ✓ |
| Claude Desktop | ✓ | |
| Codex | ✓ | ✓ |
| Cursor | ✓ | ✓ |
| Gemini CLI | ✓ | ✓ |
| VS Code, VS Code Insiders | ✓ | |
| Windsurf | ✓ | ✓ |
| Shared `.agents/skills` | | ✓ |

Use `--scope user` or `--scope project` to narrow it down, or pass files and folders: `lurecheck scan ./skills .mcp.json`.

`scan` only reads files. It never starts an MCP server, and it leaves out `env` values, headers and any credentials in URLs.

## How the verdict is made

1. **Match.** The repository is compared with public lists of known-malicious repositories.
2. **Collect.** lurecheck reads its README, commits, file list, releases, stars and owner from the GitHub API, plus the npm, PyPI or MCP Registry entry.
3. **Score.** Each signal adds points and each sign of trust takes some away. One decisive rule is enough for `high`.
4. **Explain.** The result lists every signal with its evidence and points.

| Verdict | When | Exit code |
|---|---|---:|
| `no-lure-signals` | Score below 30 | `0` |
| `review` | Score 30–59 | `2` |
| `high` | Score 60 or more, or a decisive rule | `3` |
| `known-malicious` | Named in a public threat report or in your own blocklist | `3` |
| `incomplete` | Something could not be checked, for example a rate limit or a registry outage | `4` |
| `not-found`, `error` | No such repository or package, or an invalid target | `1` |

### Decisive rules

| Rule | What it detects |
|---|---|
| `IOC_KNOWN_MALICIOUS` | The repository is on a known-malicious list |
| `README_ARCHIVE_LURE` | Most README links, or three or more links to the same file, lead to an archive or executable |
| `OBFUSCATED_INSTALL_COMMAND` | The README tells you to run a base64-decoded script or an encoded PowerShell command |
| `CLONED_HISTORY_IMPERSONATION` | Shares commits with a far more popular project of the same name without being a fork, and only edits the README or adds an archive |

### Signals

<details>
<summary>All scoring and trust signals</summary>

| Category | Rules that add points |
|---|---|
| **Archives and links** | `ARCHIVE_DOWNLOAD_LINK`, `ARCHIVE_IN_REPO`, `LURE_STYLE_ARCHIVE_NAME` (`Software_v1.8.zip`), `FILEHOST_DOWNLOAD_LINK` (MediaFire, Mega, Gofile, link shorteners), `README_REDIRECTS_TO_OTHER_REPO`, `PAGES_DOWNLOAD_REDIRECT` |
| **Package and agent claims** | `NPM_REPOSITORY_MISMATCH`, `PYPI_REPOSITORY_MISMATCH` (the package claims a repository that never mentions it or, for npm, whose package has another name), `AGENT_ARTIFACT_AS_BINARY` (a "skill" or "MCP server" with no manifest that installs from an archive) |
| **History and identity** | `COPIED_HISTORY`, `LOOKALIKE_OWNER`, `SAME_NAME_AS_POPULAR`, `README_ONLY_ACTIVITY`, `NEW_ACCOUNT`, `THROWAWAY_ACCOUNT`, `GENERATED_USERNAME` |
| **Popularity and persuasion** | `STAR_BURST_THEN_FLAT`, `STARS_WITHOUT_ENGAGEMENT`, `FAKE_METRIC_BADGES`, `BYPASS_WARNINGS_COACHING`, `PIRACY_BAIT`, `ISSUES_DISABLED` |

| Rule that removes points | Meaning |
|---|---|
| `VERIFIED_ORGANIZATION` | Published by a GitHub organization with a verified domain |
| `OFFICIAL_MCP_REGISTRY` | Listed in the official MCP Registry; a vendor's own domain counts for more than `io.github.*` |
| `NPM_PROVENANCE` | The npm package has a provenance attestation (its presence is checked, not its signature) |
| `CI_BUILT_RELEASES` | Release files were uploaded by CI; checksums or signatures count extra |
| `ESTABLISHED_OWNER` | The account is at least three years old and has 100 or more followers |
| `ORGANIC_ENGAGEMENT` | People fork it, watch it and file issues |

Trust never cancels a decisive rule. It is also ignored when a package claims a repository that does not mention it, so a fake package cannot borrow a famous project's reputation.

</details>

## CLI reference

```text
lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc]
lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
lurecheck parse [--hook|--all] "<command>"    preview hook targets (default --hook; --all for all)
lurecheck hook [--agent claude|codex|cursor|copilot|gemini]  read an agent's hook input on stdin
lurecheck mcp                                 run the MCP server over stdio
lurecheck update-ioc                          refresh the known-malicious lists
```

**Targets:** `owner/repo`, any GitHub URL, `github:owner/repo`, `npm:<package>`, `pypi:<package>`, an npmjs.com or pypi.org package page, or a bare npm package name.

`--no-ioc` turns off the known-malicious lists. Output is JSON when it is piped, or with `--json`.

| Environment variable | Default | Purpose |
|---|---|---|
| `LURECHECK_GITHUB_TOKEN`, `GITHUB_TOKEN`, `GH_TOKEN` | `gh auth token` | GitHub token, first one found wins |
| `LURECHECK_ALLOW` | | Comma-separated targets that the hook lets through even when rated `high` |
| `LURECHECK_HIGH_ACTION` | `deny` | `ask` makes the hook ask about `high` targets instead of denying them |
| `LURECHECK_HOOK_TIMEOUT_MS` | `15000` | Time limit for a hook check |
| `LURECHECK_IOC_FILE` | | Your own blocklist, one `owner/repo` or URL per line |
| `LURECHECK_NO_IOC` | | `1` turns off the known-malicious lists, same as `--no-ioc` |
| `LURECHECK_NO_GH` | | `1` stops lurecheck from asking the `gh` CLI for a token |
| `LURECHECK_LANG` | System language | `en` or `zh` |
| `LURECHECK_CACHE_DIR` | `~/.cache/lurecheck` | Where responses are cached; readable only by you |

## Data sources and privacy

lurecheck has no server of its own and collects nothing. It contacts these services directly from your machine:

| Host | What it is asked for |
|---|---|
| `api.github.com` | Public data about the repository and its owner, sent with your GitHub token if there is one |
| `registry.npmjs.org`, `pypi.org` | Metadata of the package you check |
| `registry.modelcontextprotocol.io` | Whether the project is in the official MCP Registry |
| `raw.githubusercontent.com` | The known-malicious list, refreshed daily |

The list is [Island Security Research's AgentBaiting data](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting). It is downloaded rather than bundled because it carries no license, and it is matched on your machine.

## Evaluation

The known-malicious list was **switched off** for these runs, so they measure the heuristics alone. Each run used 200 FakeGit repositories that were still online and 89 legitimate repositories chosen to be difficult: desktop apps that ship `.exe` or `.zip` files, browser extensions, game mods and mirrors with Issues turned off. They are kept separate from the repositories the rules were tuned on.

| Run | Lures rated `high` | Lures rated `high` or `review` | Legitimate repositories flagged |
|---|---:|---:|---:|
| Version 0.1.6, December 27, 2026 | 93.5% | 99.5% | 0 / 89 |
| First run, rules frozen, November 18, 2026 | 96.0% | 99.5% | 1 / 89 |

GitHub keeps removing these repositories, so the two runs did not see the same 200 lures. The one false alarm in the first run, `jellyfin-media-player`, linked to its own nightly builds, and the rules were then changed to allow for that, so only the first run is strictly out of sample. The numbers apply to FakeGit-style lures, not to malware in general.

Summaries of all runs are in [`eval/summary/`](eval/summary).

<details>
<summary>Run the evaluation yourself (needs a GitHub token, takes about half an hour)</summary>

```bash
npm run build
node dist/eval.mjs sample --lures 200 --legit-file eval/legit.txt
node dist/eval.mjs sample --lures 200 --legit-file eval/legit-holdout.txt --seed 7 --exclude eval/samples.json --out eval/samples-holdout.json
node dist/eval.mjs run --samples eval/samples-holdout.json
```

</details>

## Limitations

- lurecheck recognizes FakeGit-style lures. A repository with malicious *source code*, such as a fake job-interview project, needs a code scanner.
- An npm package is rated `review` when nothing in the repository it names identifies it, or when that repository publishes it under another name, such as `@x/foo` instead of `foo`. That catches impostors, but it can still flag a genuine package. In a check of 218 real npm packages without provenance on December 27, 2026, 7 were rated `review`, and some of those are genuine. PyPI packages get a simpler check, which compares only the repository's name, README and file paths. The evaluation above covers repositories, not packages.
- The rules are public, so attackers can work around some of them. Verified organizations, registry entries and build provenance are much harder to fake.
- Lures whose download link appears only on an external website, not in the README, can be missed.
- The hook reads commands; it does not run them. A command that is built at run time, for example by decoding base64, is not recognized.

Found a false alarm or a lure that got through? Please [open an issue](https://github.com/sadougu/lurecheck/issues) with the repository name.

## Development

```bash
npm ci
npm test          # offline, uses recorded API responses
npm run lint
npm run typecheck
npm run build     # bundles dist/ and copies it to plugin/dist/
```

Commit the rebuilt `plugin/dist/` together with your change; [AGENTS.md](AGENTS.md) has the full checklist. To try the plugin from a checkout, run `claude --plugin-dir ./plugin`.

## License

[MIT](LICENSE)
