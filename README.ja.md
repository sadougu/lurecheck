<div align="center">

# lurecheck

**その GitHub リポジトリ、Agent Skill、MCP サーバーは本当に本物ですか？**

あなたやコーディングエージェントがクローン・実行・インストールする*前に*、出所（プロベナンス）と偽装の兆候をチェックします。

[![npm version](https://img.shields.io/npm/v/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![npm weekly downloads](https://img.shields.io/npm/dw/lurecheck)](https://www.npmjs.com/package/lurecheck)
[![CI](https://img.shields.io/github/actions/workflow/status/sadougu/lurecheck/ci.yml?branch=main&label=CI)](https://github.com/sadougu/lurecheck/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/lurecheck)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/lurecheck)](LICENSE)

[English](README.md) · [简体中文](README.zh-CN.md) · **日本語** · [한국어](README.ko.md) · [Español](README.es.md)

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
> [`sadougu/lurecheck-demo-lure`](https://github.com/sadougu/lurecheck-demo-lure) は `lurecheck` を安全に試すための無害なテスト用リポジトリです（zip 内にはプレーンテキストのみが含まれています）。

## 目次

- [なぜ lurecheck が必要か](#なぜ-lurecheck-が必要か)
- [クイックスタート](#クイックスタート)
- [エージェント連携](#エージェント連携)
- [CLI リファレンス](#cli-リファレンス)
- [検出ルール](#検出ルール)
- [プライバシー・通信・データ](#プライバシー通信データ)
- [評価結果](#評価結果)
- [制限事項](#制限事項)
- [開発](#開発)
- [ライセンス](#ライセンス)

---

## なぜ lurecheck が必要か

2026 年 7 月、Island Security は **FakeGit / AgentBaiting** キャンペーンを報告しました。約 7,600 個の偽 GitHub リポジトリ（うち 800 以上が Agent Skill や MCP サーバーを装う）が作成され、累計ダウンロード数は 1,400 万回を超えました。「無料の Walmart MCP サーバーを探して」といった質問に対し、Claude Code・Gemini・ChatGPT のいずれもが偽リポジトリを推奨してしまいました。

こうしたリポジトリは、ソースコード自体が正規プロジェクトの完全なコピーであり、ペイロードは README から誘導される圧縮ファイルの中に隠されているため、従来のコードスキャナーでは見抜きにくいのが特徴です。手がかりになるのは**出所（プロベナンス）**です：

- GitHub のフォークではないにもかかわらず、別アカウントで再公開されたコピー履歴
- ほとんどのリンクを単一の zip / 実行ファイル、外部ファイルホスト、または難読化されたシェルコマンドへ誘導する README
- 短期間に買い集められたスターの急増と、自然なフォークや議論の欠如
- 類似オーナー名や、npm の `package.json` による正規リポジトリのなりすまし

> [!NOTE]
> `lurecheck` が検査するのは**出所と誘引シグナル**であり、ソースコード自体はスキャン**しません**。未知のコードにはコンテンツスキャナーやサンドボックスと併用してください。

---

## クイックスタート

**Node.js 20+** が必要です。ランタイム依存なし・アカウント不要・テレメトリなし。

```bash
# GitHub リポジトリをチェック
npx lurecheck check owner/repo

# npm パッケージに紐づく GitHub リポジトリをチェック
npx lurecheck check npm:some-mcp-server

# 無害なデモ用リポジトリで試す
npx lurecheck check sadougu/lurecheck-demo-lure
```

### GitHub API レート制限（推奨）

1 回のチェックで約 **6〜10 リクエスト**を消費し、結果はローカルにキャッシュされます。GitHub トークンは必須ではありませんが、設定すると上限が **60 回/時 → 5,000 回/時** に引き上げられます：

- `LURECHECK_GITHUB_TOKEN`、`GITHUB_TOKEN`、`GH_TOKEN`、または `gh auth token`（`gh auth login` 済みの場合）を自動検出します。

---

## エージェント連携

### Claude Code プラグイン

`PreToolUse` フック、4 つの MCP ツール（`check_repo`、`check_install_command`、`rank_candidates`、`scan_local_config`）、および推奨・インストール前にソースを確認するよう促すスキルを導入します。

```text
/plugin marketplace add sadougu/lurecheck
/plugin install lurecheck@lurecheck
```

ローカルチェックアウトから試す場合：

```bash
claude --plugin-dir ./plugin
```

フックは `git clone`、`gh repo clone`、`npx`/`bunx`/`pnpm dlx`、グローバル `npm`/`pnpm`/`yarn`/`bun` インストール、GitHub 直接指定の npm インストール（`npm install github:owner/repo`）、PyPI ツール（`uvx`、`uv tool`、`pipx`）、`uvx`/`pip` の `git+` URL、GitHub からの `curl`/`wget`、`claude mcp add` / `add-json`、`brew tap`、`deno run npm:…`、さらにネストされた `sh -c` / `bash -lc` を自動で検査します。

| 判定 | フックの動作 |
|---|---|
| `known-malicious` | 常にコマンドを拒否し理由を通知（`LURECHECK_ALLOW` や `LURECHECK_HIGH_ACTION` では回避不可） |
| `high` | コマンドを拒否し理由を通知（`LURECHECK_ALLOW=<対象>` で特定の対象を許可、`LURECHECK_HIGH_ACTION=ask` で確認プロンプトに変更可） |
| `review` | 検出シグナルを表示してユーザーに確認を依頼 |
| `incomplete` | コマンドを通過させ、検査未完了であることを Claude に通知 |
| `no-lure-signals`、`not-found` | 無言で通過 |

`lurecheck` 自体が失敗またはタイムアウト（デフォルト `15 秒`、`LURECHECK_HOOK_TIMEOUT_MS`）した場合はコマンドを妨げません。リポジトリやパッケージを含まないコマンド（`ls`、`npm test`、`npx tsc`）は約 30 ms でスキップされます。

### MCP サーバーのみ利用

```bash
claude mcp add lurecheck -- npx -y lurecheck mcp
```

提供ツール：
- `check_repo` — GitHub リポジトリ、URL、`npm:<package>`、`pypi:<package>` を検査
- `check_install_command` — シェルコマンドに含まれる全リポジトリ／パッケージを抽出・検査
- `rank_candidates` — 最大 8 候補を並列検査し、信頼性の高い順に並べ替え
- `scan_local_config` — ローカルの MCP 設定とインストール済み skill ディレクトリを、秘密情報を出さずに監査

### Codex CLI & Cursor *（実験的）*

同じ `lurecheck hook` エントリーポイントを共有します（設定ファイル形式は各エージェントのドキュメントをご確認ください）：

- **Codex CLI**（Bash の `PreToolUse`；拒否のみ対応のため `review` は通過）：`npx -y lurecheck hook --agent codex`
- **Cursor**（`.cursor/hooks.json` の `beforeShellExecution`；`allow` / `ask` / `deny` を返却）：`npx -y lurecheck hook --agent cursor`

---

## CLI リファレンス

```bash
lurecheck check <target...> [--json] [--lang en|zh] [--no-ioc]
lurecheck scan [path...] [--scope user|project|all] [--json] [--lang en|zh] [--no-ioc]
lurecheck parse "<shell command>"   # コマンドが取得・インストールする対象を一覧表示
lurecheck hook [--agent claude|codex|cursor]
lurecheck mcp                       # stdio 経由で MCP サーバーを起動
lurecheck update-ioc                # 公開悪性リポジトリリストを更新
```

**対応ターゲット：** `owner/repo`、任意の GitHub URL（`codeload.github.com` 含む）、`github:owner/repo`、`gh:owner/repo`、`https://www.npmjs.com/package/<pkg>`、`npm:<package>`、`https://pypi.org/project/<pkg>`、`pypi:<package>`、または npm パッケージ名。

※ CLI 出力の `--lang` オプションは現在 `en` と `zh` に対応しています。stdout が端末でない場合は自動的に JSON を出力します。

### 終了コード

| コード | 意味 |
|---:|---|
| `0` | `no-lure-signals`（誘引シグナルなし） |
| `1` | エラー、不正なターゲット、または `not-found` |
| `2` | `review`（要確認） |
| `3` | `high` または `known-malicious`（高リスク／既知の悪性） |
| `4` | `incomplete`（データ不足・主にレート制限） |

### 環境変数

| 変数名 | デフォルト | 用途 |
|---|---|---|
| `LURECHECK_GITHUB_TOKEN` / `GITHUB_TOKEN` / `GH_TOKEN` | `gh auth token` | GitHub API 認証（60 → 5,000 回/時） |
| `LURECHECK_LANG` | システムロケール（`en` / `zh`） | CLI・フックの出力言語 |
| `LURECHECK_ALLOW` | *（なし）* | カンマ区切りの対象（`owner/repo`、GitHub URL、npm パッケージ、`pypi:<package>`）。ヒューリスティックな `high` のブロックを解除（`known-malicious` には無効） |
| `LURECHECK_HIGH_ACTION` | `deny` | `ask` にするとヒューリスティックな `high` で拒否せず確認プロンプト表示（`known-malicious` には無効） |
| `LURECHECK_HOOK_TIMEOUT_MS` | `15000` | フックのタイムアウト（ミリ秒） |
| `LURECHECK_CACHE_DIR` | `~/.cache/lurecheck` | HTTP レスポンスおよび IOC キャッシュの保存先 |
| `LURECHECK_IOC_FILE` | *（なし）* | 独自のローカルブロックリスト（1 行 1 件の `owner/repo` または URL） |

---

## 検出ルール

すべての検出結果には根拠データが添えられます。公開脅威レポートに明記されていない限り、「マルウェア」ではなく「シグナル」として表現します。

### 決定的ルール（いずれか 1 つ該当 → `high` / `known-malicious`）

| ルール | 検出内容 |
|---|---|
| `IOC_KNOWN_MALICIOUS` | 公開脅威レポートに掲載された既知の悪性リポジトリ（実行時に取得） |
| `README_ARCHIVE_LURE` | README の大半のリンク（または同一ファイルへの 3 回以上のリンク）がアーカイブ／実行ファイルを指す（相対リンク含む）。チェックサム付き CI リリースや同一オーナーの CI 成果物（`nightly.link`、Actions）は除外 |
| `OBFUSCATED_INSTALL_COMMAND` | base64 デコード出力をシェルにパイプするコマンドや、エンコード済み PowerShell コマンドの実行を指示する README |
| `CLONED_HISTORY_IMPERSONATION` | 非フォークでありながら同名の人気リポジトリ（組織リポジトリ含む）のコミット SHA を含み、新オーナーが README 編集やアーカイブ同梱のみ行っている |

### スコアリングシグナル（合計 `30` 以上 → `review`、`60` 以上 → `high`）

| カテゴリ | ルール一覧 |
|---|---|
| **アーカイブ・リンク** | `ARCHIVE_DOWNLOAD_LINK`、`ARCHIVE_IN_REPO`、`LURE_STYLE_ARCHIVE_NAME`（`Software_v1.8.zip` 等）、`FILEHOST_DOWNLOAD_LINK`（MediaFire・Mega・Gofile・短縮 URL）、`README_REDIRECTS_TO_OTHER_REPO`、`PAGES_DOWNLOAD_REDIRECT` |
| **エージェント・npm 主張** | `AGENT_ARTIFACT_AS_BINARY`（マニフェストなしでアーカイブ配布する skill/MCP）、`NPM_REPOSITORY_MISMATCH`（npm provenance がなく、主張先 GitHub リポジトリ側にも言及がない偽装リンク） |
| **履歴・アカウント** | `COPIED_HISTORY`、`LOOKALIKE_OWNER`（人気オーナーと 1〜2 文字違い）、`SAME_NAME_AS_POPULAR`、`README_ONLY_ACTIVITY`、`NEW_ACCOUNT`、`THROWAWAY_ACCOUNT`、`GENERATED_USERNAME` |
| **エンゲージメント・誘導** | `STAR_BURST_THEN_FLAT`（7 日間で 80% 以上のスター獲得後に停止）、`STARS_WITHOUT_ENGAGEMENT`（300+ スター・0 フォーク）、`PIRACY_BAIT`、`BYPASS_WARNINGS_COACHING`（OS 警告やセキュリティソフト回避を誘導）、`FAKE_METRIC_BADGES`（静的な偽インストール数／評価バッジ）、`ISSUES_DISABLED` |

### 信頼シグナル（スコアを軽減、ただし決定的ルールは打ち消さない）

- `VERIFIED_ORGANIZATION` — ドメイン認証済みの GitHub 組織
- `OFFICIAL_MCP_REGISTRY` — `registry.modelcontextprotocol.io` 登録済み（ベンダー独自ドメインは `io.github.*` より高評価）
- `CI_BUILT_RELEASES` — CI ボットがアップロードしたリリース（チェックサム／署名付きで加点）
- `NPM_PROVENANCE` — npm provenance アテステーションあり *（存在確認のみ、署名検証は未実施）*
- `ESTABLISHED_OWNER` — 作成 3 年以上・フォロワー 100 人以上のアカウント
- `ORGANIC_ENGAGEMENT` — 健全なフォーク数・ウォッチャー数・Issue/PR 活動

---

## プライバシー・通信・データ

- **通信先ホスト：** `api.github.com`、`registry.modelcontextprotocol.io`、`registry.npmjs.org`、および IOC リスト取得用の `raw.githubusercontent.com` のみ。
- **テレメトリなし：** 分析・追跡・アカウント登録は一切ありません。
- **IOC リストは実行時取得：** 公開元にライセンスが付与されていないため同梱していません。現在は [Island Security Research の AgentBaiting リスト](https://github.com/island-io/island-security-research-artifacts/tree/main/agentbaiting)（約 7,600 リポジトリ）を使用します。
- **スター履歴の集計利用：** 2026 年 7 月以降、GitHub は個別 stargazer 一覧を管理者に限定しているため、集計済みのスター履歴を使用します。

---

## 評価結果

**2026-11-18** 時点で稼働中だった FakeGit リポジトリに対し、**IOC ルールを無効化**（ヒューリスティックのみ）して計測しました。正規リポジトリは誤検知しやすいケース（`.exe`/`.zip` を配布するアプリ、zip 配布のブラウザ拡張、ゲーム MOD、リリース専用リポジトリ、Issues 無効のミラー等）を中心に手動選定しています。

| データセット | `high` 判定率 | `high` または `review` 判定率 | 正規リポジトリ誤検知 |
|---|---:|---:|---:|
| ホールドアウト・凍結ルール（誘餌 200 / 正規 89） | 96.0% | 99.5% | 1 / 89 |
| ホールドアウト・最終ルール | 96.0% | 99.5% | 0 / 89 |
| 調整セット・最終ルール（誘餌 200 / 正規 183） | 95.0% | 100.0% | 0 / 183 |

1 行目が厳密なサンプル外評価です。唯一の誤検知（`jellyfin-media-player`）は自身の nightly CI ビルドへのリンクだったため、最終ルールでは同一オーナーの CI 成果物を除外しました。集計結果は [`eval/summary/`](eval/summary) にあります。

---

## 制限事項

- ヒューリスティックは回避される可能性があります。攻撃者が低コストで偽装できないのは信頼シグナル（認証済み組織、公式レジストリ、ビルド出所証明）です。
- `no-lure-signals` は安全性を保証するものではありません。
- README ではなく外部の GitHub Pages サイトのみにダウンロードリンクを置く誘餌は検出できません（ホールドアウト 200 件中 1 件）。
- 本評価は FakeGit 型を対象としています。ソースコード自体に悪意ある処理を含むリポジトリ（偽の採用課題リポジトリなど）はコードスキャナーの領域です。

---

## 開発

```bash
npm ci
npm run typecheck
npm test          # オフライン実行：記録済み API フィクスチャ + 各単体テスト
npm run build     # dist/ をバンドルし plugin/dist/ に同期
```

---

## ライセンス

[MIT](LICENSE)
