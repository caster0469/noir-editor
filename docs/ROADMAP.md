# ロードマップ

| バージョン | 対象                                                                |
| ---------- | ------------------------------------------------------------------- |
| v0.1       | Editor Foundation。エクスプローラー、編集、保存、ウィンドウ、設定。 |
| v0.2       | 実行管理と統合ターミナル。                                          |
| v0.3       | Chromium Web プレビュー。                                           |
| v0.4       | 環境管理とパッケージ操作。                                          |
| v0.5       | LSP、Git、IDE 機能。                                                |
| v0.6       | カスタマイズ、ローカライズ拡充。                                    |
| v0.9       | Beta、セキュリティ、性能計測、パッケージ検証と安全な更新。          |
| v1.0       | 安定版。                                                            |
| v2.x       | 独自の拡張 API。                                                    |

## v0.2 以降の構想

- **Run Manager** は `package.json`、`packageManager` とロックファイルをもとに npm、pnpm、Yarn、Bun やフレームワークを検出する。コマンドを提案して確認を求め、Run、Stop、Restart、Build、Test、実行ログ、環境変数と OS ごとのプロセスツリー終了を扱う。想定するプロジェクトは静的 HTML/CSS/JS、React/Vite、Next.js、Vue、Svelte、Astro、Electron、Tauri、Node.js、Express、Cloudflare Workers、カスタムコマンド。
- **Integrated Terminal** は xterm.js、node-pty、OS 標準シェルを利用し、複数セッション、分割、ANSI 色、日本語入力、終了時のプロセス管理を扱う。
- **Web Preview** は WebContentsView と専用セッションでエディターから隔離し、Node.js とエディターの Preload API を公開しない。HMR、静的サイトの再読み込み、デスクトップ・タブレット・モバイルと任意サイズのビューポート、DevTools、コンソール、戻る・進む・更新、外部ブラウザ表示、スクリーンショット、別ウィンドウを予定する。Electron アプリは独立したプロセスとして実行する。
- **Environment Manager** は Node.js、npm、pnpm、Yarn、Bun、Git、Python、Rust、Docker の有無とバージョンを検出し、公式の導入方法を案内する。無断でランタイムをインストールしたりシステムを変更したりしない。
- **Package Manager** はパッケージ検索、依存関係一覧、バージョン指定、インストール、更新、削除、開発依存関係と npm scripts の操作を予定する。
- **Git** は Git CLI を通じて status、diff、stage / unstage、commit、push / pull / fetch、branch、clone、履歴、stash を扱う。
- **Language Support** は LSP による補完、診断、hover、定義・参照、整形、スニペットを予定する。検索には ripgrep の採用を検討する。
- **Customization** は組み込み Dark / Light、日本語・英語に加え、JSON テーマの入出力、キー設定、グローバルとワークスペースの設定、セッション復元、コマンドパレットを予定する。
- **Extension System / Updates** は独自の拡張 API と、任意の更新確認・インストールを予定する。更新では署名、完全性と配布経路を検証し、利用者の許可を求める。
