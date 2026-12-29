<div align="center">

# lurecheck

**这个 GitHub 仓库、agent skill 或 MCP server，真的是它自称的那个吗？**

在你或你的编程助手克隆、运行、安装**之前**，先查清代码的来源。

[![npm version](https://img.shields.io/npm/v/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![npm weekly downloads](https://img.shields.io/npm/dw/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![CI](https://img.shields.io/github/actions/workflow/status/sadougu/lurecheck/ci.yml?branch=main&label=CI)](https://github.com/sadougu/lurecheck/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/lurecheck)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/lurecheck)](../../LICENSE)

[English](../../README.md) · **简体中文** · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md)

</div>

- **不只提醒你，也能拦住编程助手。** 支持 Claude Code、Cursor 和 Codex 的 hook，在安装命令执行前先检查。
- **检查已经装好的东西。** `lurecheck scan` 会检查本机配置的 MCP server 和 skill。
- **每个结论都有依据。** 会列出命中了哪些信号、证据是什么、各加了多少分。
- **免费，不收集数据。** 不用注册，没有遥测，只需要 Node.js 20+。

```text
$ npx lurecheck check sadougu/lurecheck-demo-lure --lang zh

lurecheck · sadougu/lurecheck-demo-lure
高风险 —— 不要安装   风险分 100/100
评分：命中决定性规则（100/100）· 阈值：核实 ≥ 30，高风险 ≥ 60

  ✖ README 把你引导去下载压缩包或可执行文件  [+100 决定性]
  ! 自称是 skill / MCP server / agent 插件，安装方式却是下载压缩包  [+30]
  ! README 教你绕过安全警告  [+24]
  ! 仓库里的压缩包命名方式和已知恶意包一致  [+20]
  ! 仓库里直接提交了压缩包或可执行文件  [+15]
  ! README 挂着手写的安装量/评分徽章  [+15]
  ! 最近的提交全是改 README  [+10]
  ! Issues 被关闭了  [+8]
```

<sub>有删节：实际输出还会在每条下面列出证据。[`lurecheck-demo-lure`](https://github.com/sadougu/lurecheck-demo-lure) 是无害的测试仓库，里面的 zip 只有纯文本。</sub>

## 为什么需要 lurecheck？

2026 年 7 月，Island 安全团队披露了 [FakeGit](https://www.island.io/blog/agentbaiting-how-800-fake-ai-skills-and-mcp-servers-delivered-malware)：约 7,600 个恶意 GitHub 仓库，其中 800 多个伪装成 agent skill 或 MCP server。仅其中约 200 个仓库的发布文件，累计下载就超过 1,400 万次。在 Island 的测试里，没有人提供链接，Claude Code、Gemini 和 ChatGPT 也都会自己找到并给出这些仓库。

代码扫描器往往发现不了它们，因为源码通常是从真实项目复制来的，恶意程序藏在 README 链接的压缩包里。露出马脚的是**来源**：

- 提交历史是从别的项目复制来的，却发布在一个毫不相干的账号下
- README 的链接几乎都指向同一个压缩包、网盘，或一行经过混淆的命令
- 星标在短时间内集中涨满，却没有相称的 fork 和 issue
- 用户名和知名作者只差一两个字符，或者 npm、PyPI 包冒用别人的仓库地址

> [!IMPORTANT]
> lurecheck 检查的是来源，**不会**在源码里查找恶意程序，“未发现诱饵信号”也不等于安全。遇到不熟悉的代码，请配合代码扫描器或沙箱使用。

## 快速开始

```bash
# 检查 GitHub 仓库
npx lurecheck check owner/repo

# 检查 npm 或 PyPI 包背后的仓库
npx lurecheck check npm:some-mcp-server
npx lurecheck check pypi:some-mcp-server

# 检查本机已配置的所有 MCP server 和 skill
npx lurecheck scan
```

系统语言是中文时会自动输出中文，也可以加 `--lang zh`。

**建议配置 GitHub token。** 检查一次通常要向 GitHub 发 6–10 个请求，而没有 token 时每小时只有 60 次额度。如果你已经用 `gh auth login` 登录过，lurecheck 会自动使用那个 token；否则请设置 `GITHUB_TOKEN`。检查公开仓库不需要给 token 任何特殊权限，额度会提高到每小时 5,000 次。

## 保护你的编程助手

### Claude Code

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

插件包含 hook、四个 [MCP 工具](#mcp-server)，以及一个提醒 Claude 先查来源再推荐的 skill。hook 也覆盖 `WebFetch`：Claude 打开可疑仓库的页面时，会同时收到警告。

**确认它在工作：** 让 Claude 执行 `git clone https://github.com/sadougu/lurecheck-demo-lure`，命令应该被拦下，并列出原因。

### Cursor *（实验性）*

```bash
npm install -g lurecheck   # 推荐全局安装，让钩子直接本地运行，避免 npx 启动延迟
lurecheck setup cursor     # 加 --mcp 同时注册 MCP 工具，加 --scope project 写入 .cursor/
lurecheck doctor           # 验证钩子语法、可执行文件路径、Token 与离线冒烟测试
```

`lurecheck setup cursor` 会将本地直接执行的钩子命令合并写入 `~/.cursor/hooks.json`（加 `--scope project` 时为 `.cursor/hooks.json`），同时保留其他已有钩子。可用 `--dry-run` 预览修改，或用 `--uninstall` 仅移除 lurecheck 条目。

### Codex CLI *（实验性）*

```bash
npm install -g lurecheck
lurecheck setup codex      # 加 --mcp 同时注册 MCP 工具，加 --scope project 写入 .codex/
lurecheck doctor
```

`lurecheck setup codex` 会将本地直接执行的 `PreToolUse` 钩子合并写入 `$CODEX_HOME/hooks.json`（默认 `~/.codex/hooks.json`，加 `--scope project` 时为 `.codex/hooks.json`），不影响其他钩子。然后在 Codex 里运行 `/hooks`，信任这个新 hook。没有经过你确认的 hook，Codex 会直接跳过。

### hook 会怎么处理

| 结论 | Claude Code | Cursor | Codex CLI |
|---|---|---|---|
| `known-malicious`（已知恶意） | 一律拦截 | 一律拦截 | 一律拦截 |
| `high`（高风险） | 拦截 | 拦截 | 拦截 |
| `review`（需要核实） | 询问你 | 询问你 | 放行¹ |
| `incomplete`（没查完） | 放行并警告 | 放行并警告 | 放行，警告写到 stderr |
| `no-lure-signals`、`not-found` | 不提示 | 不提示 | 不提示 |

¹ Codex 的 hook 只能拦截，不能询问，所以由 Codex 自己的审批设置决定。

要放行某个 `high` 目标，设置 `LURECHECK_ALLOW=owner/repo`。想改成询问而不是拦截，设置 `LURECHECK_HIGH_ACTION=ask`（适用于 Claude Code 和 Cursor）。这两个设置都不能放行 `known-malicious`。

**向钩子子进程传递环境变量：** 钩子子进程继承的是 Agent 进程的环境，Cursor 这类桌面应用未必会读取 `.bashrc` 或 `.zshrc` 里的 `export`。GitHub API 额度推荐直接用 `gh auth login`（所有 Agent 自动生效）；否则请在登录环境中导出 `GITHUB_TOKEN`、`LURECHECK_ALLOW` 或 `LURECHECK_HIGH_ACTION`（或从已设置环境变量的终端启动编辑器），或者直接在 `hooks.json` 的 `command` 前加上环境变量前缀（例如 `LURECHECK_HIGH_ACTION=ask LURECHECK_ALLOW=owner/repo lurecheck hook --agent cursor`）。运行 `lurecheck doctor` 可确认 Token 状态与当前生效的钩子环境变量。

如果一条命令要安装三个以上的东西，lurecheck 会先查前三个，然后询问你（在 Codex 上则是拦截）。如果 lurecheck 自己出错，或检查超过 15 秒，命令会照常执行，不会卡住你的工作。

### 会检查哪些命令

| 来源 | 命令 |
|---|---|
| **GitHub** | `git clone`、`git submodule add`、`gh repo clone`、`gh extension install`、`gh release download`，用 `curl` / `wget` / `iwr` / `irm` 下载 GitHub 链接，`go install`、`cargo install --git`、`brew tap` |
| **npm** | `npx`、`bunx`、`pnpm dlx`、`yarn dlx`、`npm create` / `npm init <名称>`、全局安装，以及 `npm i name@github:owner/repo` 这类 GitHub 写法 |
| **PyPI** | `uvx`、`uv tool install`、`uv run --with`、`pipx`，以及用 `pip` 或 `uv pip` 安装 `git+https://github.com/…` |
| **Agent 工具** | `claude mcp add`、`claude mcp add-json`、`claude plugin marketplace add`、`codex mcp add`、`gemini extensions install`、`npx skills add` |
| **包在里面的命令** | `sh -c`、`bash -lc`、`cmd /c`、`powershell -Command`、`eval`、`sudo` 和 `"$(…)"` |

**hook 不检查的：** 普通的项目依赖（`npm install <包>`、`pip install <包>`、`uv add`），那是依赖扫描器的工作；`prettier`、`pytest` 这类广泛使用的工具；容器镜像；以及来自其他网站的脚本（`curl https://example.com/install.sh | sh`）。不安装任何东西的命令会直接跳过，不产生网络请求。

运行 `npx lurecheck parse "<命令>"`，可以查看 lurecheck 从一条命令里识别出了什么。

### MCP server

适用于 Claude Code、Cursor、Codex 或其他 MCP 客户端：

```bash
# Claude Code
claude mcp add lurecheck -- npx -y lurecheck mcp

# Cursor（写入 ~/.cursor/mcp.json，加 --scope project 时为 .cursor/mcp.json）
lurecheck setup cursor --mcp

# Codex CLI（写入 $CODEX_HOME/config.toml，加 --scope project 时为 .codex/config.toml）
lurecheck setup codex --mcp
```

| 工具 | 用途 |
|---|---|
| `check_repo` | 检查一个仓库、链接、`npm:<包名>` 或 `pypi:<包名>` |
| `check_install_command` | 检查一条 shell 命令要安装的来源，最多五个 |
| `rank_candidates` | 比较最多八个候选，最可信的排在前面 |
| `scan_local_config` | 检查本机配置的 MCP server 和 skill |

## 检查已经装好的东西

```text
$ npx lurecheck scan --scope project --lang zh

lurecheck scan · project
发现 2 个配置/技能源 · 检查 3 个目标（去重后 3 个）· 跳过 3 个本地项

/home/you/project/.mcp.json [Claude Code]
  • playwright (mcp: @playwright/mcp → microsoft/playwright-mcp) — 未发现诱饵信号 (0/100)
  • weather (mcp: sadougu/lurecheck-demo-lure) — 高风险 —— 不要安装 (100/100)
      ✖ README 把你引导去下载压缩包或可执行文件
      ! 自称是 skill / MCP server / agent 插件，安装方式却是下载压缩包
      ! README 教你绕过安全警告
  · db (mcp) — 仅本地命令/目录（已跳过）
  · box (mcp) — 容器镜像或暂不支持的启动方式（未检查）
  · remote (mcp) — 非 GitHub 远程地址（已跳过）

/home/you/project/skills/pdf-tools [Project]
  • pdf-tools (技能: anthropics/skills) — 未发现诱饵信号 (0/100)
```

不写路径时，`scan` 会到这些 agent 的常用位置查找：

| Agent | MCP server | Skill |
|---|:---:|:---:|
| Claude Code | ✓ | ✓ |
| Claude Desktop | ✓ | |
| Codex | ✓ | ✓ |
| Cursor | ✓ | ✓ |
| Gemini CLI | ✓ | ✓ |
| VS Code、VS Code Insiders | ✓ | |
| Windsurf | ✓ | ✓ |
| 共用的 `.agents/skills` | | ✓ |

可以用 `--scope user` 或 `--scope project` 缩小范围，也可以直接给文件和文件夹：`lurecheck scan ./skills .mcp.json`。

`scan` 只读取文件，不会启动任何 MCP server，输出里也不含 `env` 的值、请求头和链接里的凭据。

## 结论是怎么得出的

1. **比对。** 先看仓库是否在公开的已知恶意名单里。
2. **收集。** 通过 GitHub API 读取 README、提交记录、文件列表、发布、星标和作者信息，再查 npm、PyPI 或 MCP Registry 的登记信息。
3. **打分。** 每个风险信号加分，每个可信信号减分。只要命中一条决定性规则，就是 `high`。
4. **说明。** 结果会列出每个信号的证据和分数。

| 结论 | 条件 | 退出码 |
|---|---|---:|
| `no-lure-signals` | 低于 30 分 | `0` |
| `review` | 30–59 分 | `2` |
| `high` | 60 分及以上，或命中决定性规则 | `3` |
| `known-malicious` | 出现在公开威胁报告或你自己的黑名单里 | `3` |
| `incomplete` | 有内容没能查到，例如额度用完或包仓库故障 | `4` |
| `not-found`、`error` | 仓库或包不存在，或目标写法无效 | `1` |

### 决定性规则

| 规则 | 检测什么 |
|---|---|
| `IOC_KNOWN_MALICIOUS` | 仓库在已知恶意名单里 |
| `README_ARCHIVE_LURE` | README 的大多数链接，或三个以上指向同一文件的链接，都通向压缩包或可执行文件 |
| `OBFUSCATED_INSTALL_COMMAND` | README 让你执行 base64 解码后的脚本，或经过编码的 PowerShell 命令 |
| `CLONED_HISTORY_IMPERSONATION` | 和一个热门得多的同名项目有相同的提交，却不是 fork，而且只改了 README 或加了压缩包 |

### 信号

<details>
<summary>全部加分信号和可信信号</summary>

| 类别 | 加分的规则 |
|---|---|
| **压缩包和链接** | `ARCHIVE_DOWNLOAD_LINK`、`ARCHIVE_IN_REPO`、`LURE_STYLE_ARCHIVE_NAME`（如 `Software_v1.8.zip`）、`FILEHOST_DOWNLOAD_LINK`（MediaFire、Mega、Gofile、短链接）、`README_REDIRECTS_TO_OTHER_REPO`、`PAGES_DOWNLOAD_REDIRECT` |
| **包和 agent 的自我描述** | `NPM_REPOSITORY_MISMATCH`、`PYPI_REPOSITORY_MISMATCH`（包声称属于某个仓库，那个仓库却从没提到它；对 npm 包，也包括仓库里的包用的是另一个名字）、`AGENT_ARTIFACT_AS_BINARY`（自称 skill 或 MCP server，却没有清单文件，要靠压缩包安装） |
| **历史和身份** | `COPIED_HISTORY`、`LOOKALIKE_OWNER`、`SAME_NAME_AS_POPULAR`、`README_ONLY_ACTIVITY`、`NEW_ACCOUNT`、`THROWAWAY_ACCOUNT`、`GENERATED_USERNAME` |
| **热度和话术** | `STAR_BURST_THEN_FLAT`、`STARS_WITHOUT_ENGAGEMENT`、`FAKE_METRIC_BADGES`、`BYPASS_WARNINGS_COACHING`、`PIRACY_BAIT`、`ISSUES_DISABLED` |

| 减分的规则 | 含义 |
|---|---|
| `VERIFIED_ORGANIZATION` | 由已验证域名的 GitHub 组织发布 |
| `OFFICIAL_MCP_REGISTRY` | 登记在官方 MCP Registry；厂商自己的域名比 `io.github.*` 更有分量 |
| `NPM_PROVENANCE` | npm 包带有来源证明（只检查有没有，不验证签名） |
| `CI_BUILT_RELEASES` | 发布文件由 CI 上传；带校验和或签名时减分更多 |
| `ESTABLISHED_OWNER` | 账号注册满三年，且有 100 个以上关注者 |
| `ORGANIC_ENGAGEMENT` | 有人 fork、关注和提 issue |

可信信号不能抵消决定性规则。如果一个包声称属于某个仓库，而那个仓库没有提到它，可信信号也不会生效，所以假包借不到知名项目的信誉。

</details>

## 命令参考

```text
lurecheck check <目标...> [--json] [--lang en|zh] [--no-ioc]
lurecheck scan [路径...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
lurecheck setup <cursor|codex|all> [--scope user|project] [--mcp] [--dry-run] [--uninstall] [--lang en|zh]
lurecheck doctor [--scope user|project|all] [--json] [--lang en|zh]
lurecheck parse "<shell 命令>"                显示一条命令会安装什么
lurecheck hook [--agent claude|codex|cursor]  从标准输入读取 agent 的 hook 数据
lurecheck mcp                                 启动 MCP server（stdio）
lurecheck update-ioc                          刷新已知恶意名单
```

**目标：** `owner/repo`、任意 GitHub 链接、`github:owner/repo`、`npm:<包名>`、`pypi:<包名>`、npmjs.com 或 pypi.org 的包页面，或者直接写 npm 包名。

`--no-ioc` 会关闭已知恶意名单。输出接到管道，或加上 `--json` 时，结果是 JSON。

| 环境变量 | 默认值 | 用途 |
|---|---|---|
| `LURECHECK_GITHUB_TOKEN`、`GITHUB_TOKEN`、`GH_TOKEN` | `gh auth token` | GitHub token，使用最先找到的那个 |
| `LURECHECK_ALLOW` | | 即使是 `high`，hook 也放行的目标，用逗号分隔 |
| `LURECHECK_HIGH_ACTION` | `deny` | 设为 `ask` 时，hook 对 `high` 目标改为询问 |
| `LURECHECK_HOOK_TIMEOUT_MS` | `15000` | hook 检查的时间上限（毫秒） |
| `LURECHECK_IOC_FILE` | | 你自己的黑名单，每行一个 `owner/repo` 或链接 |
| `LURECHECK_NO_IOC` | | 设为 `1` 关闭已知恶意名单，等同于 `--no-ioc` |
| `LURECHECK_NO_GH` | | 设为 `1` 时不向 `gh` 命令行索取 token |
| `LURECHECK_LANG` | 系统语言 | `en` 或 `zh` |
| `LURECHECK_CACHE_DIR` | `~/.cache/lurecheck` | 缓存目录，只有你自己可读 |

## 数据来源与隐私

lurecheck 没有自己的服务器，也不收集任何数据。它从你的电脑直接访问这些服务：

| 主机 | 查询什么 |
|---|---|
| `api.github.com` | 仓库和作者的公开信息；有 GitHub token 时会带上 |
| `registry.npmjs.org`、`pypi.org` | 你要检查的包的元数据 |
| `registry.modelcontextprotocol.io` | 项目是否登记在官方 MCP Registry |
| `raw.githubusercontent.com` | 已知恶意名单，每天刷新 |

名单来自 [Island 安全团队的 AgentBaiting 数据](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting)。它没有附带许可证，所以是运行时下载而不是随包分发；比对在你的电脑上完成。

## 评测

评测时**关闭了**已知恶意名单，所以测的只是规则本身。每次使用 200 个当时仍然在线的 FakeGit 仓库，以及 89 个特意挑选的、容易误判的正规仓库：发布 `.exe` 或 `.zip` 的桌面应用、浏览器扩展、游戏模组，以及关闭了 Issues 的镜像仓库。它们与调整规则时用的仓库是分开的。

| 评测 | 恶意仓库判为 `high` | 恶意仓库判为 `high` 或 `review` | 正规仓库被误报 |
|---|---:|---:|---:|
| 0.1.6 版，2026 年 12 月 27 日 | 93.5% | 99.5% | 0 / 89 |
| 首次评测，规则冻结，2026 年 11 月 18 日 | 96.0% | 99.5% | 1 / 89 |

GitHub 一直在清理这些仓库，所以两次用到的 200 个恶意仓库并不相同。首次评测唯一的误报是 `jellyfin-media-player`，它链接的是自己的每日构建；之后规则为此做了调整，所以严格来说只有首次评测完全没有受到调整的影响。这些数字只适用于 FakeGit 这类诱饵，不代表对所有恶意软件的效果。

所有评测的汇总都在 [`eval/summary/`](../../eval/summary)。

<details>
<summary>自己运行评测（需要 GitHub token，大约半小时）</summary>

```bash
npm run build
node dist/eval.mjs sample --lures 200 --legit-file eval/legit.txt
node dist/eval.mjs sample --lures 200 --legit-file eval/legit-holdout.txt --seed 7 --exclude eval/samples.json --out eval/samples-holdout.json
node dist/eval.mjs run --samples eval/samples-holdout.json
```

</details>

## 局限

- lurecheck 识别的是 FakeGit 这一类诱饵。如果恶意内容在**源码**里，例如假的面试项目，需要用代码扫描器。
- 如果在 npm 包声称的仓库里找不到能证明它的内容，或者那个仓库发布时用的是另一个名字（例如是 `@x/foo` 而不是 `foo`），就会判为 `review`。这能查出冒名的包，但仍可能误判正规包。2026 年 12 月 27 日检查了 218 个没有来源证明的真实 npm 包，有 7 个被判为 `review`，其中一部分是正规包。对 PyPI 包的检查更简单，只比对仓库的名称、README 和文件路径。上面的评测只针对仓库，不包括包。
- 规则是公开的，攻击者可以绕过其中一部分。已验证的组织、官方登记和构建来源证明要难伪造得多。
- 如果下载链接只出现在外部网站上，没有写进 README，可能会漏掉。
- hook 只读命令，不会执行命令。运行时才拼出来的命令，例如用 base64 解码得到的，识别不了。

遇到误报，或者有诱饵没拦住？请[提交 issue](https://github.com/sadougu/lurecheck/issues)，并附上仓库名。

## 开发

```bash
npm ci
npm test          # 离线运行，使用录制好的 API 响应
npm run lint
npm run typecheck
npm run build     # 打包 dist/，并复制到 plugin/dist/
```

请把重新构建的 `plugin/dist/` 和你的改动一起提交，完整清单见 [AGENTS.md](../../AGENTS.md)。想从源码试用插件，运行 `claude --plugin-dir ./plugin`。

## 许可证

[MIT](../../LICENSE)
