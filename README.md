# dot-connect

TODO とマイルストーンを管理し、TODO をそのまま [Rex](https://www.superlogical.com/rex) 上の
Claude Code / Codex CLI に任せられるローカルアプリです。ブラウザ版と
デスクトップ版(macOS / Windows)があります。

![スケジュール](docs/images/schedule.png)

## 使い方

1. **登録する** — 「＋ 新規TODO」で作るか、Claude Code の `/dot-connect` に依頼文を
   貼って TODO に分解してもらいます。GitHub Issue からも取り込めます。
2. **今日やることを選ぶ** — スケジュールでタイトルを入力して「追加」を押すか、
   候補の「＋」で足します。期日が今日の TODO は自動で入ります。
3. **内容を詰める** — 行の「プロンプトを作成」で Claude Code が質問してきます。
   固まったら「Grilled」を押すと、TODO のタイトルと説明が置き換わります。
4. **進める** — Rex に任せるなら「▶ 投入」、自分でやるなら「▶ 開始」。
   「自動投入」を有効にすると、上から順に確認しながら投入できます。
5. **完了にする** — ✔ を押します。タイムラインに実績(斜線)が、記録ページに
   週ごとの統計が残ります。

| TODO 一覧 | 自動投入の確認 |
| --- | --- |
| ![TODO一覧](docs/images/todos.png) | ![自動投入の確認](docs/images/auto-run.png) |

## はじめかた

### ブラウザ版

[Bun](https://bun.sh) が必要です。

```bash
bun install
bun run src/server.ts   # http://localhost:5757
```

Rex への投入には Rex と `claude`(任意で `codex`)、GitHub 連携には `gh` も使います。
無くても TODO 管理は動きます。投入は macOS のみ対応です。

### デスクトップ版

Rust(stable)と Xcode Command Line Tools も必要です。

```bash
(cd desktop && bun install)          # 初回のみ
./desktop/build-sidecars.sh
(cd desktop && bun x tauri build)
```

できた `desktop/src-tauri/target/release/bundle/macos/dot-connect.app` を
`/Applications` にコピーします。

## 詳しい説明

- [機能の一覧](docs/reference.md#主な機能)
- [スケジュール](docs/reference.md#スケジュール1日の予定)・[Google カレンダー](docs/reference.md#google-カレンダーの予定を重ねる)
- [プロンプトの作成(Grill)](docs/reference.md#grilltodoを対話で詰める)・[投入の worktree](docs/reference.md#投入の-worktree)
- [環境変数](docs/reference.md#環境変数)・[API トークン](docs/reference.md#外部からのapiアクセスapiトークン)
- [Claude Code スキル](docs/reference.md#claude-code-スキルdot-connect)・[MCP サーバー](docs/reference.md#mcpサーバー)
- [デスクトップ版](docs/reference.md#デスクトップアプリmacos--windows)・[Rex の対応版](docs/reference.md#rex-の対応版定期チェック)

## 開発

```bash
bun test
bun run typecheck
```

画像用のデモデータは、必ず普段と別の DB で起動して入れます。

```bash
DB_PATH=/tmp/dot-connect-demo.db PORT=5858 bun run src/server.ts
DOT_CONNECT_URL=http://127.0.0.1:5858 bun run scripts/seed-demo.ts   # 別のターミナルで
```

## 安全上の注意

- **投入は画面からだけできます。** 任意のディレクトリでエージェントを動かす操作なので、
  MCP と API トークンには公開していません。
- **TODO を完了にすると、その Rex セッションが閉じます。** MCP や API からの完了でも
  同じです。作業中・確認待ちのセッションは閉じません。
- テストは実際の `rex` / `claude` を実行しません。

## ライセンス

[MIT License](LICENSE)
