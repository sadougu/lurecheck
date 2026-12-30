<div align="center">

# lurecheck

**その GitHub リポジトリ、agent skill、MCP サーバーは、本当に名乗っているとおりのものですか？**

あなたやコーディングエージェントがクローン・実行・インストールする**前に**、コードの出どころを確認します。

[![npm version](https://img.shields.io/npm/v/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![npm weekly downloads](https://img.shields.io/npm/dw/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![CI](https://img.shields.io/github/actions/workflow/status/sadougu/lurecheck/ci.yml?branch=main&label=CI)](https://github.com/sadougu/lurecheck/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/lurecheck)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/lurecheck)](../../LICENSE)

[English](../../README.md) · [简体中文](README.zh-CN.md) · **日本語** · [한국어](README.ko.md) · [Español](README.es.md)

</div>

- **人だけでなくエージェントも止めます。** Claude Code・Cursor・Codex 用のフックが、インストールコマンドの実行前に確認します。
- **すでに入っているものも点検します。** `lurecheck scan` は、手元の環境に設定済みの MCP サーバーと skill を調べます。
- **判定の理由を示します。** 該当したシグナル、その根拠、それぞれの加点を表示します。
- **無料で、データを集めません。** アカウント登録もテレメトリもなく、必要なのは Node.js 20 以上だけです。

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

<sub>一部省略しています。実際の出力では各行の下に根拠も表示されます。[`lurecheck-demo-lure`](https://github.com/sadougu/lurecheck-demo-lure) は無害なテスト用リポジトリで、zip の中身はテキストだけです。</sub>

## なぜ lurecheck なのか

2026 年 7 月、Island Security Research が [FakeGit](https://www.island.io/blog/agentbaiting-how-800-fake-ai-skills-and-mcp-servers-delivered-malware) を報告しました。悪意のある GitHub リポジトリは約 7,600 件で、うち 800 件以上が agent skill や MCP サーバーを装っていました。そのうち約 200 件のリリースファイルだけで、累計 1,400 万回以上ダウンロードされています。Island の検証では、リンクを渡していないのに、Claude Code・Gemini・ChatGPT のいずれもこれらのリポジトリを提示しました。

コードスキャナーでは見落としがちです。ソースコードは実在プロジェクトのコピーであることが多く、マルウェアは README からリンクされた zip の中にあるためです。手がかりになるのは**出どころ**です。

- 別プロジェクトからコピーしたコミット履歴が、無関係なアカウントで公開されている
- README のリンクが、1 つのアーカイブ、ファイル共有サイト、または難読化された 1 行コマンドに集中している
- スターが短期間に集中して付き、それに見合うフォークや Issue がない
- 有名な作者と 1〜2 文字違いのユーザー名、または他人のリポジトリを自分のものと称する npm・PyPI パッケージ

> [!IMPORTANT]
> lurecheck が調べるのは出どころです。ソースコード内のマルウェアは**検査しません**。「誘導の兆候なし」は安全の保証ではありません。よく知らないコードには、コードスキャナーやサンドボックスを併用してください。

## クイックスタート

```bash
# GitHub リポジトリを確認
npx lurecheck check owner/repo

# npm / PyPI パッケージの元リポジトリを確認
npx lurecheck check npm:some-mcp-server
npx lurecheck check pypi:some-mcp-server

# この環境に設定済みの MCP サーバーと skill をすべて確認
npx lurecheck scan
```

**GitHub トークンの設定をおすすめします。** 1 回の確認で通常 6〜10 回 GitHub にリクエストしますが、トークンなしでは 1 時間に 60 回までです。`gh auth login` を実行済みなら、そのトークンが自動で使われます。そうでなければ `GITHUB_TOKEN` を設定してください。公開リポジトリの確認に特別な権限は不要で、上限は 1 時間 5,000 回に上がります。

## コーディングエージェントを守る

### Claude Code

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

プラグインには、フック、4 つの [MCP ツール](#mcp-サーバー)、そして推薦する前に出どころを確認するよう Claude に促す skill が含まれます。フックは `WebFetch` にも対応し、Claude が疑わしいリポジトリのページを開くと警告も一緒に渡します。

**動作確認：** Claude に `git clone https://github.com/sadougu/lurecheck-demo-lure` の実行を頼んでください。コマンドが拒否され、理由が表示されれば正常です。

### Cursor *（試験的）*

次の内容を `~/.cursor/hooks.json`、またはプロジェクトの `.cursor/hooks.json` に追加します。

```json
{
  "version": 1,
  "hooks": {
    "beforeShellExecution": [{ "command": "npx -y lurecheck hook --agent cursor", "timeout": 30 }]
  }
}
```

### Codex CLI *（試験的）*

次の内容を `~/.codex/hooks.json`、または信頼済みプロジェクトの `.codex/hooks.json` に追加します。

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

その後、Codex で `/hooks` を実行し、新しいフックを信頼済みにしてください。確認していないフックは Codex にスキップされます。

### Copilot CLI *（試験的）*

次の内容を `~/.copilot/hooks/lurecheck.json`、またはプロジェクトの `.github/hooks/lurecheck.json` として保存します。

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

### フックの動作

| 判定 | Claude Code | Cursor | Codex CLI | Copilot CLI |
|---|---|---|---|---|
| `known-malicious` | 常に拒否 | 常に拒否 | 常に拒否 | 常に拒否 |
| `high` | 拒否 | 拒否 | 拒否 | 拒否 |
| `review` | 確認を求める | 確認を求める | 通す¹ | 確認を求める |
| `incomplete` | 警告付きで通す | 警告付きで通す | 通す（警告は stderr） | 警告付きで通す |
| `no-lure-signals`、`not-found` | 何も表示しない | 何も表示しない | 何も表示しない | 何も表示しない |

¹ Codex のフックは拒否のみ可能で、確認を求めることはできません。そのため Codex 自身の承認設定に従います。

特定の `high` 対象だけを通すには `LURECHECK_ALLOW=owner/repo` を設定します。拒否ではなく確認にしたい場合は `LURECHECK_HIGH_ACTION=ask` を設定します（Claude Code、Cursor、Copilot CLI）。どちらを設定しても `known-malicious` は通りません。

1 つのコマンドで 4 つ以上をインストールする場合、最初の 3 つを確認したうえであなたに確認を求めます（Codex では拒否します）。lurecheck 自体のエラーや 15 秒を超えた場合、コマンドはそのまま実行されます。確認の失敗で作業が止まることはありません。時間切れの前に見つかった問題は有効です。

### 確認するコマンド

| 対象 | コマンド |
|---|---|
| **GitHub** | `git clone`、`git submodule add`、`gh repo clone`、`gh extension install`、`gh release download`、GitHub の URL に対する `curl` / `wget` / `iwr` / `irm`、`go install`、`cargo install --git`、`brew tap` |
| **npm** | `npx`、`bunx`、`pnpm dlx`、`yarn dlx`、`npm create` / `npm init <名前>`、グローバルインストール、`npm i name@github:owner/repo` のような GitHub 指定 |
| **PyPI** | `uvx`、`uv tool install`、`uv run --with`、`pipx`、`pip` や `uv pip` による `git+https://github.com/…` のインストール |
| **エージェント用ツール** | `claude mcp add`、`claude mcp add-json`、`claude plugin marketplace add`、`codex mcp add`、`gemini extensions install`、`npx skills add` |
| **入れ子のコマンド** | `sh -c`、`bash -lc`、`cmd /c`、`powershell -Command`、`eval`、`sudo`、`"$(…)"` |

**フックが確認しないもの：** 通常のプロジェクト依存関係（`npm install <pkg>`、`pip install <pkg>`、`uv add`。これは依存関係スキャナーの役割です）、`prettier` や `pytest` のような広く使われているツール、コンテナイメージ、他サイトのスクリプト（`curl https://example.com/install.sh | sh`）。何もインストールしないコマンドは、ネットワーク通信なしでスキップします。

`npx lurecheck parse "<コマンド>"` で、フックが何を検査するかをプレビューできます（`--all` を付けるとプロジェクト依存関係や一般的なツールを含むすべての対象を表示します）。

### MCP サーバー

ほかの MCP クライアントで使う場合や、フックなしでツールだけ使いたい場合：

```bash
claude mcp add lurecheck -- npx -y lurecheck mcp
```

| ツール | 用途 |
|---|---|
| `check_repo` | リポジトリ、URL、`npm:<package>`、`pypi:<package>` を 1 つ確認 |
| `check_install_command` | シェルコマンドがインストールする対象を最大 5 つまで確認 |
| `rank_candidates` | 最大 8 つの候補を比較し、信頼できる順に並べる |
| `scan_local_config` | この環境に設定された MCP サーバーと skill を確認 |

## インストール済みのものを点検する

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

パスを指定しない場合、`scan` は次のエージェントの標準的な場所を調べます。

| Agent | MCP サーバー | Skills |
|---|:---:|:---:|
| Claude Code | ✓ | ✓ |
| Claude Desktop | ✓ | |
| Codex | ✓ | ✓ |
| Cursor | ✓ | ✓ |
| Gemini CLI | ✓ | ✓ |
| VS Code、VS Code Insiders | ✓ | |
| Windsurf | ✓ | ✓ |
| 共有の `.agents/skills` | | ✓ |

`--scope user` や `--scope project` で範囲を絞れます。ファイルやフォルダーの指定も可能です：`lurecheck scan ./skills .mcp.json`

スキルについては、ローカルの `SKILL.md` もネットワーク通信なしで読み取り、README と同じ兆候（難読化されたコマンド、アーカイブのダウンロード、ファイル共有サイトへのリンク、セキュリティ警告を無視させる説明）を探します。

`scan` はファイルを読むだけで、MCP サーバーを起動しません。`env` の値、ヘッダー、URL 内の認証情報は出力に含めません。

## 判定の仕組み

1. **照合。** 公開されている既知の悪性リポジトリ一覧と照合します。
2. **収集。** GitHub API から README、コミット、ファイル一覧、リリース、スター、所有者の情報を読み取り、npm・PyPI・MCP Registry の登録情報も確認します。
3. **採点。** リスクのシグナルで加点し、信頼のシグナルで減点します。決定的なルールは 1 つ該当するだけで `high` になります。
4. **説明。** すべてのシグナルを根拠と点数つきで表示します。

| 判定 | 条件 | 終了コード |
|---|---|---:|
| `no-lure-signals` | 30 点未満 | `0` |
| `review` | 30〜59 点 | `2` |
| `high` | 60 点以上、または決定的なルールに該当 | `3` |
| `known-malicious` | 公開された脅威レポート、または自分のブロックリストに掲載 | `3` |
| `incomplete` | 確認できない項目があった（レート制限、レジストリの障害など） | `4` |
| `not-found`、`error` | リポジトリやパッケージが存在しない、または対象の指定が無効 | `1` |

### 決定的なルール

| ルール | 検出する内容 |
|---|---|
| `IOC_KNOWN_MALICIOUS` | 既知の悪性リポジトリ一覧に載っている |
| `README_ARCHIVE_LURE` | README のリンクの大半、または同じファイルへの 3 つ以上のリンクが、アーカイブや実行ファイルにつながっている |
| `OBFUSCATED_INSTALL_COMMAND` | base64 でデコードしたスクリプトや、エンコードされた PowerShell コマンドを実行するよう README が指示している |
| `CLONED_HISTORY_IMPERSONATION` | はるかに人気のある同名プロジェクトとコミットを共有しているのにフォークではなく、README の編集やアーカイブの追加しかしていない |

### シグナル

<details>
<summary>加点・減点シグナルの一覧</summary>

| 分類 | 加点するルール |
|---|---|
| **アーカイブとリンク** | `ARCHIVE_DOWNLOAD_LINK`、`ARCHIVE_IN_REPO`、`LURE_STYLE_ARCHIVE_NAME`（`Software_v1.8.zip`）、`FILEHOST_DOWNLOAD_LINK`（MediaFire、Mega、Gofile、短縮 URL）、`README_REDIRECTS_TO_OTHER_REPO`、`PAGES_DOWNLOAD_REDIRECT` |
| **パッケージとエージェントの自称** | `NPM_REPOSITORY_MISMATCH`、`PYPI_REPOSITORY_MISMATCH`（パッケージが名乗るリポジトリに、そのパッケージへの言及がない。npm では、リポジトリ側のパッケージ名が異なる場合も含む）、`AGENT_ARTIFACT_AS_BINARY`（マニフェストがなく、アーカイブからインストールする「skill」や「MCP サーバー」）、`NEWLY_PUBLISHED_PACKAGE`（パッケージまたは最新バージョンの公開から 48 時間未満） |
| **履歴と身元** | `COPIED_HISTORY`、`LOOKALIKE_OWNER`、`SAME_NAME_AS_POPULAR`、`README_ONLY_ACTIVITY`、`NEW_ACCOUNT`、`THROWAWAY_ACCOUNT`、`GENERATED_USERNAME` |
| **人気と誘導** | `STAR_BURST_THEN_FLAT`、`STARS_WITHOUT_ENGAGEMENT`、`FAKE_METRIC_BADGES`、`BYPASS_WARNINGS_COACHING`、`PIRACY_BAIT`、`ISSUES_DISABLED` |

| 減点するルール | 意味 |
|---|---|
| `VERIFIED_ORGANIZATION` | ドメイン認証済みの GitHub 組織が公開 |
| `OFFICIAL_MCP_REGISTRY` | 公式 MCP Registry に登録済み。`io.github.*` よりベンダー自身のドメインを高く評価 |
| `NPM_PROVENANCE` | npm パッケージに、名乗っているリポジトリと一致する provenance がある（署名は検証しません） |
| `CI_BUILT_RELEASES` | リリースファイルを CI がアップロード。チェックサムや署名があればさらに減点 |
| `ESTABLISHED_OWNER` | アカウント作成から 3 年以上、かつフォロワー 100 人以上 |
| `ORGANIC_ENGAGEMENT` | フォーク、ウォッチ、Issue がある |

信頼のシグナルが決定的なルールを打ち消すことはありません。また、パッケージが名乗るリポジトリにそのパッケージへの言及がない場合、信頼のシグナルは無視されます。偽パッケージが有名プロジェクトの評判を借りることはできません。

</details>

## CLI リファレンス

```text
lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>]
lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc] [--min-package-age-hours <hours>]
lurecheck parse [--hook|--all] "<command>"    フックの検査対象をプレビュー（既定は --hook、`--all` で全対象）
lurecheck hook [--agent claude|codex|cursor|copilot]  エージェントのフック入力を標準入力から読む
lurecheck mcp                                 MCP サーバーを stdio で起動
lurecheck update-ioc [--lang en|zh]           既知の悪性リポジトリ一覧を更新
```

**対象：** `owner/repo`、任意の GitHub URL、`github:owner/repo`、`npm:<package>`、`pypi:<package>`、npmjs.com や pypi.org のパッケージページ、または npm パッケージ名のみ。

`--no-ioc` は既知の悪性リポジトリ一覧を無効にします。パイプに渡した場合や `--json` を付けた場合は JSON で出力します。CLI の表示言語は英語と中国語です。`--min-package-age-hours <時間>` で、npm・PyPI パッケージを新しいとみなす時間を変更できます。`0` でこのシグナルを無効にします。

| 環境変数 | 既定値 | 用途 |
|---|---|---|
| `LURECHECK_GITHUB_TOKEN`、`GITHUB_TOKEN`、`GH_TOKEN` | `gh auth token` | GitHub トークン。最初に見つかったものを使用 |
| `LURECHECK_ALLOW` | | `high` 判定でもフックが通す対象（カンマ区切り） |
| `LURECHECK_HIGH_ACTION` | `deny` | `ask` にすると、`high` の対象を拒否せず確認を求める |
| `LURECHECK_HOOK_TIMEOUT_MS` | `15000` | フックの確認の制限時間（ミリ秒） |
| `LURECHECK_MIN_PACKAGE_AGE_HOURS` | `48` | 公開からこの時間に満たないパッケージやバージョンを新しいとみなす（`--min-package-age-hours` と同じ）。`0` で無効 |
| `LURECHECK_IOC_FILE` | | 独自のブロックリスト。1 行に `owner/repo` か URL を 1 つ |
| `LURECHECK_NO_IOC` | | `1` で既知の悪性リポジトリ一覧を無効化（`--no-ioc` と同じ） |
| `LURECHECK_NO_GH` | | `1` で `gh` CLI からのトークン取得を無効化 |
| `LURECHECK_LANG` | システムの言語 | `en` または `zh` |
| `LURECHECK_CACHE_DIR` | `~/.cache/lurecheck` | レスポンスの保存先。自分だけが読み取り可能 |

## データの取得元とプライバシー

lurecheck は独自のサーバーを持たず、何も収集しません。次のサービスに、あなたの環境から直接アクセスします。

| ホスト | 取得する内容 |
|---|---|
| `api.github.com` | リポジトリと所有者の公開情報。GitHub トークンがあれば付けて送信 |
| `registry.npmjs.org`、`pypi.org` | 確認するパッケージのメタデータ |
| `registry.modelcontextprotocol.io` | 公式 MCP Registry に登録されているかどうか |
| `raw.githubusercontent.com` | 既知の悪性リポジトリ一覧（毎日更新） |

一覧は [Island Security Research の AgentBaiting データ](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting) です。ライセンスが付いていないため、同梱せず実行時にダウンロードします。照合は手元の環境で行います。

## 評価

この評価では既知の悪性リポジトリ一覧を**無効にし**、ルールだけの性能を測りました。各回とも、その時点で公開されていた FakeGit のリポジトリ 200 件と、判定が難しい正規リポジトリ 89 件を使っています。後者は、`.exe` や `.zip` を配布するデスクトップアプリ、ブラウザー拡張、ゲームの Mod、Issues を無効にしたミラーなどです。いずれも、ルールの調整に使ったリポジトリとは別のものです。

| 評価 | `high` と判定した悪性リポジトリ | `high` または `review` と判定した悪性リポジトリ | 誤検知した正規リポジトリ |
|---|---:|---:|---:|
| バージョン 0.1.6、2026 年 12 月 27 日 | 93.5% | 99.5% | 0 / 89 |
| 初回、ルール固定、2026 年 11 月 18 日 | 96.0% | 99.5% | 1 / 89 |

GitHub がこれらのリポジトリを順次削除しているため、2 回の評価で使った 200 件は同一ではありません。初回の唯一の誤検知である `jellyfin-media-player` は、自身の nightly ビルドにリンクしていたものです。その後これを考慮してルールを変更したため、厳密に未知のデータでの評価と言えるのは初回だけです。この数値は FakeGit 型の誘導に対するもので、マルウェア全般に対する性能ではありません。

すべての評価の集計は [`eval/summary/`](../../eval/summary) にあります。

<details>
<summary>自分で評価を実行する（GitHub トークンが必要、所要時間は約 30 分）</summary>

```bash
npm run build
node dist/eval.mjs sample --lures 200 --legit-file eval/legit.txt
node dist/eval.mjs sample --lures 200 --legit-file eval/legit-holdout.txt --seed 7 --exclude eval/samples.json --out eval/samples-holdout.json
node dist/eval.mjs run --samples eval/samples-holdout.json
```

</details>

## 制限事項

- 対象は FakeGit 型の誘導です。偽の採用課題のように**ソースコード**自体に悪意があるリポジトリには、コードスキャナーが必要です。
- npm パッケージは、名乗っているリポジトリの中にそのパッケージのものだと確認できる内容がない場合や、そのリポジトリが別の名前（`foo` ではなく `@x/foo` など）で公開している場合に `review` になります。なりすましを見つけられる一方、正規のパッケージが該当することもあります。2026 年 12 月 27 日に provenance のない実在の npm パッケージ 218 件を確認したところ、7 件が `review` となり、その一部は正規のものでした。PyPI パッケージの確認はより簡易で、リポジトリの名前、README、ファイルパスだけを照合します。上の評価の対象はリポジトリで、パッケージは含みません。
- ルールは公開されているため、一部は攻撃者に回避される可能性があります。認証済み組織、公式レジストリへの登録、ビルドの来歴証明は、偽装がはるかに困難です。
- ダウンロードリンクが README ではなく外部サイトにしかない場合、見逃すことがあります。
- フックはコマンドを読むだけで、実行はしません。base64 のデコードなど、実行時に組み立てられるコマンドは認識できません。

誤検知や見逃しを見つけたら、リポジトリ名を添えて [Issue を作成](https://github.com/sadougu/lurecheck/issues)してください。

## 開発

```bash
npm ci
npm test          # オフラインで実行（記録済みの API レスポンスを使用）
npm run lint
npm run typecheck
npm run build     # dist/ をバンドルし、plugin/dist/ にコピー
node dist/cli.mjs --version
node plugin/dist/cli.mjs --version
```

プルリクエストには `plugin/dist/` をコミットしないでください。マージ後に CI が `main` 上で自動的に再ビルドしてコミットします。詳しいチェックリストは [AGENTS.md](../../AGENTS.md) にあります。チェックアウトからプラグインを試すには `claude --plugin-dir ./plugin` を実行します。

## ライセンス

[MIT](../../LICENSE)
