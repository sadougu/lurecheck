# lurecheck

**这个仓库、skill 或 MCP server，真的是它声称的那个吗？** lurecheck 会在你（或你的 AI 编程助手）克隆、安装之前，检查一个 GitHub 仓库（或 npm 包背后的仓库）有没有诱饵的特征。

[English](README.md)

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

> `sadougu/lurecheck-demo-lure` 是专门用于安全试用 `lurecheck` 的无害示例仓库（其中的 zip 只包含纯文本占位文件）。

## 为什么需要它

2026 年 7 月，Island 安全团队披露了 **FakeGit / AgentBaiting** 事件：约 7,600 个假 GitHub 仓库，其中 800 多个伪装成 agent skill 和 MCP server，累计下载超过 1,400 万次。在被问到"找一个免费的 Walmart MCP server"这类问题时，Claude Code、Gemini 和 ChatGPT 都把这些假仓库推荐成了首选。

这类仓库很难被代码扫描器发现：代码通常是从真实项目原样复制的，恶意载荷藏在 README 让你下载的 zip 里。真正露馅的是**来源**：复制来的提交历史、所有链接都指向同一个压缩包的 README、买来的星标、仿冒的作者名。lurecheck 检查的正是这些。

lurecheck **不扫描代码**。对不熟悉的代码，请搭配内容扫描器或沙箱使用。

## 安装

```bash
npx lurecheck check owner/repo --lang zh
```

需要 Node 20+。不用注册账号，没有遥测。GitHub token 可选但建议配置：lurecheck 会自动读取 `GITHUB_TOKEN`、`GH_TOKEN` 或 `gh auth token`，额度从每小时 60 次提高到 5,000 次。检查一次大约 8–10 次请求，结果会缓存。设置 `LURECHECK_LANG=zh` 后，所有输出（包括 hook 给 Claude 的理由）都用中文。

### Claude Code 插件

插件会加一个 hook，在执行以下命令前自动检查：`git clone`、`gh repo clone`、`npx`、全局 `npm install`、`uvx --from git+…`、`pip install git+…`、从 GitHub 用 `curl`/`wget` 下载、`claude mcp add … -- …`、`brew tap`。插件还提供 MCP 工具（`check_repo`、`check_install_command`、`rank_candidates`），以及一个让 Claude 在推荐来源前先做核查的 skill。

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

本地试用：`claude --plugin-dir ./plugin`。

| 判定 | hook 的行为 |
|---|---|
| `known-malicious`、`high` | 拒绝执行，并告诉 Claude 原因（设置 `LURECHECK_HIGH_ACTION=ask` 可改为询问你） |
| `review` | 列出信号，请你确认 |
| `incomplete` | 放行，并告诉 Claude 检查没能完成 |
| `no-lure-signals`、`not-found` | 不输出任何内容 |

lurecheck 自己出错或超时（15 秒，可用 `LURECHECK_HOOK_TIMEOUT_MS` 调整）时，命令照常执行。不涉及仓库或包的命令（`ls`、`npm test`、`npx tsc`）大约 30 毫秒就会跳过。

### 其他 agent（尚未实测）

共用同一个 `lurecheck hook` 入口，配置文件的具体格式请以你所用版本的文档为准。

- **Codex CLI**（Bash 的 `PreToolUse`；Codex 的 hook 只能拒绝，所以 `review` 结果会放行）：命令 `npx -y lurecheck hook --agent codex`。
- **Cursor**（`.cursor/hooks.json` 的 `beforeShellExecution`）：命令 `npx -y lurecheck hook --agent cursor`，返回 `allow`、`ask` 或 `deny`。

### 只用 MCP server

```bash
claude mcp add lurecheck -- npx -y lurecheck mcp
```

## 用法

```bash
lurecheck check <目标...> [--json] [--lang en|zh] [--no-ioc]
lurecheck parse "<shell 命令>"     # 这条命令会安装哪些仓库/包？
lurecheck update-ioc               # 刷新公开的恶意仓库清单
```

目标可以是 `owner/repo`、任意 GitHub 链接、`github:owner/repo`、`npm:<包名>` 或直接写包名。stdout 不是终端时输出 JSON。

| 退出码 | 含义 |
|---|---|
| 0 | 未发现诱饵信号 |
| 1 | 出错，或仓库/包不存在 |
| 2 | 需要核实 |
| 3 | 高风险或已知恶意 |
| 4 | 数据不全（通常是额度用完） |

## 检查项

**决定性规则**：命中任意一条即判"高风险"。

| 规则 | 信号 |
|---|---|
| `IOC_KNOWN_MALICIOUS` | 被公开的威胁报告列为恶意（运行时下载，见下文） |
| `README_ARCHIVE_LURE` | README 的大部分链接（或同一个压缩包出现 3 次以上）指向 zip/exe/cmd/msi（包含仓库内相对链接）；由 CI 构建且带校验和的 Release 下载、作者自己的 CI 构建产物（nightly.link、Actions）不算 |
| `OBFUSCATED_INSTALL_COMMAND` | README 引导执行经混淆的命令（如将 base64 解码后管道给 shell 执行，或 PowerShell `-EncodedCommand`） |
| `CLONED_HISTORY_IMPERSONATION` | 不是 fork，却包含另一个同名、星标多得多的仓库的提交，而且新作者只改 README 或附带压缩包 |

**信号**：分数累加，满 30 分判"需要核实"，满 60 分判"高风险"。

`NPM_REPOSITORY_MISMATCH`（npm 包缺少来源证明，且所声称的 GitHub 仓库未提及该包，防止通过 `package.json` 冒用可信仓库）· `FILEHOST_DOWNLOAD_LINK`（README 链接到 MediaFire/Mega/Gofile 等第三方网盘或下载短链接）· `README_REDIRECTS_TO_OTHER_REPO`（README 把你引到另一个仓库的 Releases 去下载；如果是老牌作者自己的兄弟仓库，权重小得多）· `LURE_STYLE_ARCHIVE_NAME`（仓库里的压缩包命名和 FakeGit 载荷一致，如 `Software_v1.8.zip`、`v3.1-alpha.1.zip`）· `STAR_BURST_THEN_FLAT`（80% 以上的星标集中在 7 天内，之后归零；数据来自 GitHub 的 star 历史接口）· `STARS_WITHOUT_ENGAGEMENT`（300+ 星却没有 fork）· `PIRACY_BAIT`（crack、keygen、激活器、"Pro 2026 安装包"）· `LOOKALIKE_OWNER`（作者名和热门同名仓库的作者只差一两个字符）· `AGENT_ARTIFACT_AS_BINARY`（自称 skill/MCP 却没有清单文件、靠压缩包安装）· `BYPASS_WARNINGS_COACHING`（"点更多信息 → 仍要运行"、"关闭杀毒软件"）· `FAKE_METRIC_BADGES`（静态的"安装量 3.4k"徽章）· `PAGES_DOWNLOAD_REDIRECT` · `ARCHIVE_DOWNLOAD_LINK` · `ARCHIVE_IN_REPO` · `COPIED_HISTORY` · `README_ONLY_ACTIVITY` · `ISSUES_DISABLED` · `NEW_ACCOUNT` · `THROWAWAY_ACCOUNT` · `GENERATED_USERNAME` · `SAME_NAME_AS_POPULAR`

**可信信号**：降低分数，但不能抵消决定性规则。

`VERIFIED_ORGANIZATION`（已验证域名的组织）· `OFFICIAL_MCP_REGISTRY`（登记在 registry.modelcontextprotocol.io；厂商域名命名空间比 `io.github.*` 更可信）· `CI_BUILT_RELEASES` · `NPM_PROVENANCE`（存在来源证明，未验证签名）· `ESTABLISHED_OWNER` · `ORGANIC_ENGAGEMENT`

每条结论都附带依据数据。措辞只说"信号"，不说"恶意软件"，除非威胁报告点名了该仓库。

## 网络与数据

lurecheck 只访问 `api.github.com`、`registry.modelcontextprotocol.io`、`registry.npmjs.org`，以及用于 IOC 清单的 `raw.githubusercontent.com`。响应缓存在 `~/.cache/lurecheck`（可用 `LURECHECK_CACHE_DIR` 修改）。

已知恶意清单在运行时下载，**不打包进发行包**，因为发布方没有附带授权协议。目前使用的是 [Island 安全团队的 AgentBaiting 清单](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting)（约 7,600 个仓库）。也可以用 `LURECHECK_IOC_FILE` 加入自己的清单，每行一个 `owner/repo` 或链接。

从 2026 年 7 月起，GitHub 只对仓库管理员开放 stargazer 名单，所以 lurecheck 读取的是汇总的星标历史，而不是逐个查看点星的账号。

## 评测

2026-11-18 用 FakeGit 清单里仍然存活的仓库实测，评测时关闭 IOC 规则，只看启发式规则本身。正常仓库是人工挑选的，刻意偏向难判的情况：发布 exe/zip 的应用、分发 zip 的浏览器扩展、游戏 mod 和补丁工具、只放发布文件的仓库，以及关闭了 Issues 的镜像仓库。

| 数据集 | 诱饵判为高风险 | 诱饵判为高风险或需核实 | 正常仓库被标记 |
|---|---|---|---|
| 留出集，规则冻结（200 个诱饵、89 个正常仓库） | 96.0% | 99.5% | 89 个里 1 个 |
| 留出集，最终规则 | 96.0% | 99.5% | 89 个里 0 个 |
| 调参集，最终规则（200 个诱饵、183 个正常仓库） | 95.0% | 100% | 183 个里 0 个 |

第一行是真正的样本外结果。它唯一的误报是 jellyfin-media-player：README 链接的是它自己的 nightly CI 构建。最终规则豁免了作者自己的 CI 构建产物，所以第二行已经不算严格的样本外结果。在最终规则下，分数最高的正常仓库是 25 分，分数最低的已识别诱饵是 35 分，正好分布在"需要核实"的 30 分线两侧。检查一次大约调用 8 次 GitHub API。

每次评测的汇总结果在 [`eval/summary/`](eval/summary)。逐个仓库的结果没有提交，因为那等于重新发布没有授权协议的 IOC 清单。

复现（需要 GitHub token）：

```bash
node dist/eval.mjs sample --lures 200 --legit-file eval/legit.txt
node dist/eval.mjs sample --lures 200 --legit-file eval/legit-holdout.txt --seed 7 --exclude eval/samples.json --out eval/samples-holdout.json
node dist/eval.mjs run --samples eval/samples-holdout.json
```

## 局限

- 启发式规则可以被绕过，规则公开后会更容易。攻击者难以低成本伪造的是可信信号（已验证组织、官方注册表、来源证明）。
- "未发现诱饵信号"不等于安全。
- 只把下载链接放在 GitHub Pages 网站上、README 里没有的诱饵会漏掉（留出集 200 个里有 1 个）。
- 评测只覆盖了一个攻击活动（FakeGit）。其他类型，比如代码里带恶意逻辑的假面试仓库，属于内容扫描器的范畴。

## 开发

```bash
npm install
npm test          # 离线运行：录制的 API 夹具 + 规则、命令解析和 hook 测试
npm run build     # 打包 dist/ 并复制到 plugin/dist
```

## 许可

MIT
