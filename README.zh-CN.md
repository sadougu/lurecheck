<div align="center">

# lurecheck

**这个 GitHub 仓库、Agent Skill 或 MCP Server，真的是它声称的那个吗？**

在你或你的 AI 编程助手克隆、运行或安装*之前*，先检查来源与诱饵特征。

[![npm version](https://img.shields.io/npm/v/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![npm weekly downloads](https://img.shields.io/npm/dw/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![CI](https://img.shields.io/github/actions/workflow/status/sadougu/lurecheck/ci.yml?branch=main&label=CI)](https://github.com/sadougu/lurecheck/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/lurecheck)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/lurecheck)](LICENSE)

[English](README.md) · **简体中文** · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md)

</div>

---

```text
$ npx lurecheck check sadougu/lurecheck-demo-lure --lang zh

lurecheck · sadougu/lurecheck-demo-lure
高风险 —— 不要安装   风险分 100/100

  ✖ README 把你引导去下载压缩包或可执行文件
    README 的 4 个链接里有 3 个指向同一个文件（…/assets/demo-mcp-v1.2-beta.1.zip）。
  ! 自称是 skill / MCP server / agent 插件，安装方式却是下载压缩包
  ! README 教你绕过安全警告
  ! 仓库里的压缩包命名方式和已知恶意包一致
  ! 仓库里直接提交了压缩包或可执行文件
  ! README 挂着手写的安装量/评分徽章
  ! 最近的提交全是改 README
  ! Issues 被关闭了
```

> [!TIP]
> [`sadougu/lurecheck-demo-lure`](https://github.com/sadougu/lurecheck-demo-lure) 是专门用于安全试用 `lurecheck` 的无害测试仓库（其中的 zip 仅包含纯文本占位文件）。

## 目录

- [为什么需要 lurecheck？](#为什么需要-lurecheck)
- [快速开始](#快速开始)
- [AI 编程助手集成](#ai-编程助手集成)
- [CLI 用法参考](#cli-用法参考)
- [检测规则](#检测规则)
- [隐私、网络与数据](#隐私网络与数据)
- [评测结果](#评测结果)
- [局限性](#局限性)
- [本地开发](#本地开发)
- [开源许可](#开源许可)

---

## 为什么需要 lurecheck？

2026 年 7 月，Island 安全团队披露了 **FakeGit / AgentBaiting** 攻击活动：约 7,600 个仿冒 GitHub 仓库（其中 800 多个伪装成 Agent Skill 和 MCP Server），累计下载超过 1,400 万次。被问到「找一个免费的 Walmart MCP Server」这类需求时，Claude Code、Gemini 和 ChatGPT 都曾把假仓库作为首选推荐。

传统代码扫描器很难发现这类诱饵：仓库里的源码通常是原封不动复制真实项目，真正的恶意载荷藏在 README 引导下载的压缩包里。真正暴露它们的是**来源（Provenance）**：

- 复制来的提交历史，却换了个无关账号重新发布（并非 GitHub fork）
- README 把几乎所有链接都引向单个压缩包、外部网盘或经过混淆的一行执行命令
- 短时间集中买星，之后毫无自然 fork 与互动
- 仿冒热门作者的用户名，或在 npm 的 `package.json` 中冒用知名仓库地址

> [!NOTE]
> `lurecheck` 检查的是**来源与诱饵信号**，**不扫描代码内容**。对不熟悉的代码，请配合内容扫描器或沙箱使用。

---

## 快速开始

需要 **Node.js 20+**。零运行时依赖，无需注册账号，无任何遥测。

```bash
# 检查 GitHub 仓库
npx lurecheck check owner/repo --lang zh

# 检查 npm 包背后的 GitHub 仓库
npx lurecheck check npm:some-mcp-server --lang zh

# 使用无害示例仓库体验
npx lurecheck check sadougu/lurecheck-demo-lure --lang zh
```

### 配置 GitHub API 额度（推荐）

单次检查大约消耗 **6–10 次请求**，响应会自动缓存到本地。GitHub token 可选，但配置后可将限额从 **60 次/小时提高到 5,000 次/小时**：

- `lurecheck` 会自动读取 `LURECHECK_GITHUB_TOKEN`、`GITHUB_TOKEN`、`GH_TOKEN`，或自动调用 `gh auth token`（需先执行 `gh auth login`）。

---

## AI 编程助手集成

### Claude Code 插件

安装后会自动启用 `PreToolUse` Hook、四个 MCP 工具（`check_repo`、`check_install_command`、`rank_candidates`、`scan_local_config`），以及一个提醒 Claude 在推荐/安装前先核验来源的 Skill。

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

也可以从本地源码目录直接加载试用：

```bash
claude --plugin-dir ./plugin
```

Hook 会自动检查 `git clone`、`gh repo clone`、`npx`/`bunx`/`pnpm dlx`、全局 `npm`/`pnpm`/`yarn`/`bun` 安装、直接指向 GitHub 的依赖（`npm install github:owner/repo`）、PyPI 工具（`uvx`、`uv tool`、`pipx`）、`uvx`/`pip` 的 `git+` 链接、从 GitHub 用 `curl`/`wget` 下载、`claude mcp add` / `add-json`、`brew tap`、`deno run npm:…` 以及嵌套的 `sh -c` / `bash -lc` 命令。

| 判定结果 | Hook 行为 |
|---|---|
| `known-malicious` | 始终拦截命令并说明原因（`LURECHECK_ALLOW` 和 `LURECHECK_HIGH_ACTION` 均不能放行） |
| `high` | 拦截命令并说明原因（设置 `LURECHECK_ALLOW=<目标>` 可放行指定目标，设置 `LURECHECK_HIGH_ACTION=ask` 可改为弹窗询问） |
| `review` | 列出命中的信号并请你确认是否继续 |
| `incomplete` | 放行命令，并向 Claude 补充说明本次检查未完成 |
| `no-lure-signals`、`not-found` | 保持静默 |

当 `lurecheck` 自身异常或超时（默认 `15 秒`，可用 `LURECHECK_HOOK_TIMEOUT_MS` 调整）时不会卡死命令。不涉及仓库或包的常规命令（`ls`、`npm test`、`npx tsc`）约 30 毫秒跳过。

### 仅使用 MCP Server

```bash
claude mcp add lurecheck -- npx -y lurecheck mcp
```

提供的工具：
- `check_repo` — 检查单个 GitHub 仓库、URL、`npm:<包名>` 或 `pypi:<包名>`
- `check_install_command` — 解析并检查一条 shell 命令将要安装的全部仓库/包
- `rank_candidates` — 并发检查最多 8 个候选仓库，按可信度从高到低排序
- `scan_local_config` — 审计本机的 MCP 配置和已安装的 skill 目录，不会暴露密钥

### Codex CLI 与 Cursor *（实验性，尚未完整实测）*

共用同一个 `lurecheck hook` 入口（具体配置文件格式请参考对应工具文档）：

- **Codex CLI**（Bash 的 `PreToolUse`；Codex 仅支持拒绝，因此 `review` 会放行）：`npx -y lurecheck hook --agent codex`
- **Cursor**（`.cursor/hooks.json` 的 `beforeShellExecution`；返回 `allow`、`ask` 或 `deny`）：`npx -y lurecheck hook --agent cursor`

---

## CLI 用法参考

```bash
lurecheck check <目标...> [--json] [--lang en|zh] [--no-ioc]
lurecheck scan [路径...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
lurecheck parse "<shell 命令>"   # 解析这条命令会拉取或安装哪些仓库/包
lurecheck hook [--agent claude|codex|cursor]
lurecheck mcp                    # 启动 stdio MCP Server
lurecheck update-ioc             # 刷新公开的已知恶意仓库清单
```

**支持的目标格式：** `owner/repo`、任意 GitHub 链接（含 `codeload.github.com`）、`github:owner/repo`、`gh:owner/repo`、`https://www.npmjs.com/package/<包名>`、`npm:<包名>`、`https://pypi.org/project/<包名>`、`pypi:<包名>` 或直接写 npm 包名。

当 stdout 不是终端时自动输出 JSON。

### 退出码

| 退出码 | 含义 |
|---:|---|
| `0` | `no-lure-signals`（未发现诱饵信号） |
| `1` | 出错、目标格式无效或仓库/包不存在 |
| `2` | `review`（需要人工核实） |
| `3` | `high` 或 `known-malicious`（高风险/已知恶意） |
| `4` | `incomplete`（数据不全，通常是 API 限额用完） |

### 环境变量

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `LURECHECK_GITHUB_TOKEN` / `GITHUB_TOKEN` / `GH_TOKEN` | `gh auth token` | GitHub API 认证（60 → 5,000 次/小时） |
| `LURECHECK_LANG` | 系统区域设置（`en` / `zh`） | CLI 与 Hook 输出语言（如 `zh`） |
| `LURECHECK_ALLOW` | *（无）* | 逗号分隔的目标（`owner/repo`、GitHub URL、npm 包或 `pypi:<包名>`），放行其启发式 `high` 拦截（对 `known-malicious` 无效） |
| `LURECHECK_HIGH_ACTION` | `deny` | 设为 `ask` 可在启发式 `high` 时改为询问而非直接拒绝（对 `known-malicious` 无效） |
| `LURECHECK_HOOK_TIMEOUT_MS` | `15000` | Hook 超时毫秒数，超时后放行 |
| `LURECHECK_CACHE_DIR` | `~/.cache/lurecheck` | HTTP 响应与 IOC 清单缓存目录 |
| `LURECHECK_IOC_FILE` | *（无）* | 自定义本地恶意清单（每行一个 `owner/repo` 或链接） |

---

## 检测规则

每条结论都会附上依据数据。除非公开威胁情报明确点名该仓库，否则措辞一律使用「信号」而非「恶意软件」。

### 决定性规则（命中任意一条 → `high` / `known-malicious`）

| 规则 | 检测内容 |
|---|---|
| `IOC_KNOWN_MALICIOUS` | 被公开威胁报告列为恶意仓库（运行时下载） |
| `README_ARCHIVE_LURE` | README 大部分可点击链接（或同一文件出现 3 次以上）指向压缩包/可执行文件（包含仓库内相对路径链接）；豁免由 CI 构建且带校验和的 Release 及作者自己的 CI 产物（`nightly.link`、Actions） |
| `OBFUSCATED_INSTALL_COMMAND` | README 引导执行经 base64 解码并管道给 shell 的命令，或编码后的 PowerShell 命令 |
| `CLONED_HISTORY_IMPERSONATION` | 非 fork 仓库却包含同名热门仓库（含组织仓库）的提交 SHA，且新作者只修改 README 或附带压缩包 |

### 计分信号（累计满 `30` → `review`，满 `60` → `high`）

| 分类 | 规则列表 |
|---|---|
| **压缩包与外链** | `ARCHIVE_DOWNLOAD_LINK`、`ARCHIVE_IN_REPO`、`LURE_STYLE_ARCHIVE_NAME`（如 `Software_v1.8.zip`、`v3.1-alpha.1.zip`）、`FILEHOST_DOWNLOAD_LINK`（MediaFire、Mega、Gofile、下载短链接）、`README_REDIRECTS_TO_OTHER_REPO`、`PAGES_DOWNLOAD_REDIRECT` |
| **Agent 与包声明** | `AGENT_ARTIFACT_AS_BINARY`（自称 skill/MCP 却无清单文件、靠下载压缩包安装）、`NPM_REPOSITORY_MISMATCH`（npm 包缺少来源证明且所声称的 GitHub 仓库未提及该包，防止冒用可信仓库） |
| **历史与身份** | `COPIED_HISTORY`、`LOOKALIKE_OWNER`（作者名与热门作者仅差 1–2 个字符）、`SAME_NAME_AS_POPULAR`、`README_ONLY_ACTIVITY`、`NEW_ACCOUNT`、`THROWAWAY_ACCOUNT`、`GENERATED_USERNAME` |
| **互动与社工话术** | `STAR_BURST_THEN_FLAT`（7 天内涨完 80%+ 星标后归零）、`STARS_WITHOUT_ENGAGEMENT`（300+ 星却 0 fork）、`PIRACY_BAIT`、`BYPASS_WARNINGS_COACHING`（引导用户跳过系统安全警告或关闭安全防护）、`FAKE_METRIC_BADGES`（手写静态安装量/评分徽章）、`ISSUES_DISABLED` |

### 可信信号（降低风险分，但不能抵消决定性规则）

- `VERIFIED_ORGANIZATION` — 已验证域名的 GitHub 组织
- `OFFICIAL_MCP_REGISTRY` — 登记在 `registry.modelcontextprotocol.io`（厂商域名命名空间权重高于 `io.github.*`）
- `CI_BUILT_RELEASES` — Release 文件由 CI 机器人上传（附带校验和或签名权重更高）
- `NPM_PROVENANCE` — npm 包存在来源证明*（检查存在性，未验证签名）*
- `ESTABLISHED_OWNER` — 注册 3 年以上且关注者 ≥ 100 的账号
- `ORGANIC_ENGAGEMENT` — 具备正常的 fork、关注者与未关闭 issue/PR

---

## 隐私、网络与数据

- **仅访问 4 个域名**：`api.github.com`、`registry.modelcontextprotocol.io`、`registry.npmjs.org` 以及用于拉取 IOC 清单的 `raw.githubusercontent.com`。
- **零遥测**：不收集任何使用统计，不需要注册账号。
- **IOC 清单运行时下载**：由于发布方未附带授权协议，清单不会打包进仓库或发行包。当前使用 [Island 安全团队的 AgentBaiting 清单](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting)（约 7,600 个仓库）。
- **汇总星标历史**：自 2026 年 7 月起 GitHub 仅向仓库管理员开放 stargazer 名单，因此 `lurecheck` 读取汇总星标趋势而非逐个检查点星用户。

---

## 评测结果

2026-11-18 对 FakeGit 清单中仍然存活的仓库进行实测，**关闭 IOC 规则**（仅评测启发式规则本身）。正常仓库为人工挑选的高难样本：发布 exe/zip 的桌面应用、分发 zip 的浏览器扩展、游戏 mod/补丁工具、仅发布构建产物的仓库以及关闭 Issues 的镜像仓库。

| 数据集 | 诱饵判为 `high` | 诱饵判为 `high` 或 `review` | 正常仓库误报 |
|---|---:|---:|---:|
| 留出集，规则冻结（200 诱饵 / 89 正常） | 96.0% | 99.5% | 1 / 89 |
| 留出集，最终规则 | 96.0% | 99.5% | 0 / 89 |
| 调参集，最终规则（200 诱饵 / 183 正常） | 95.0% | 100.0% | 0 / 183 |

第一行是严格的样本外结果，唯一的误报（`jellyfin-media-player`）源于其 README 链接了自身的 nightly CI 构建产物，最终规则据此豁免了同作者的 CI 产物。最终规则下，得分最高的正常仓库为 **25 分**，得分最低的已检出诱饵为 **35 分**，正好分布在 30 分审核线两侧。

各次评测的汇总结果见 [`eval/summary/`](eval/summary)（为避免重新分发无授权协议的 IOC 清单，不提交逐仓库明细）。

<details>
<summary>复现评测（需要 GitHub Token）</summary>

```bash
npm run build
node dist/eval.mjs sample --lures 200 --legit-file eval/legit.txt
node dist/eval.mjs sample --lures 200 --legit-file eval/legit-holdout.txt --seed 7 --exclude eval/samples.json --out eval/samples-holdout.json
node dist/eval.mjs run --samples eval/samples-holdout.json
```

</details>

---

## 局限性

- 启发式规则在公开后存在被绕过的可能；攻击者难以低成本伪造的是可信信号（已验证组织、官方注册表、构建来源证明）。
- 「未发现诱饵信号」**不等于**绝对安全。
- 只把下载链接放在外部 GitHub Pages 页面、README 中完全不出现的诱饵会被漏掉（留出集 200 个中漏 1 个）。
- 当前评测仅覆盖 FakeGit 类诱饵；源码本身包含恶意逻辑的仓库（如假面试题仓库）需要配合代码内容扫描器。

---

## 本地开发

```bash
npm ci
npm run typecheck
npm test          # 离线运行：录制的 API 夹具 + 规则、解析器、CLI、MCP 与 Hook 测试
npm run build     # 打包 dist/ 并同步至 plugin/dist/
```

录制新的离线测试夹具：

```bash
LURECHECK_RECORD_DIR=test/fixtures/owner_repo node dist/cli.mjs check owner/repo --no-ioc --json > test/fixtures/owner_repo.result.json
```

---

## 开源许可

[MIT](LICENSE)
