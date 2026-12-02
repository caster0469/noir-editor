# Noir

**No AI. No distractions. Just code.**

Noir は Web サイト、Web アプリ、デスクトップアプリの開発に向けた、ローカルファーストのコードエディターです。開発版 **v0.2.0** では、タブ付きエディター、複数ウィンドウ、英語・日本語、Noir Dark / Noir Light に加え、Run Manager と統合ターミナルを利用できます。対象 OS は Linux、Windows、macOS です。

## 開発環境

Rust stable、Cargo、Node.js 22.13 以降の 22.x または 24.x と、`package.json` に固定した pnpm 11.25.0 を使用します。

- **Ubuntu / Debian** は WebKitGTK 4.1、GTK、C コンパイラが必要です。X11、Wayland のいずれかのデスクトップセッションで実行します。
- **Windows** は Visual Studio Build Tools の「C++ によるデスクトップ開発」と、Microsoft Edge WebView2 Runtime が必要です。Rust の MSVC ターゲットを使用します。
- **macOS** は `xcode-select --install` で Command Line Tools を用意します。描画は macOS に付属する WKWebView を使用します。

```sh
# Ubuntu / Debian でシステム依存が不足している場合
sudo apt update
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev

rustup component add rustfmt clippy
pnpm install --frozen-lockfile
pnpm dev
```

| コマンド                                                                                  | 用途                                      |
| ----------------------------------------------------------------------------------------- | ----------------------------------------- |
| `pnpm dev` / `pnpm tauri dev`                                                             | Vite と Tauri アプリを開発モードで起動    |
| `pnpm dev:frontend`                                                                       | Vite 専用のループバックサーバー           |
| `pnpm build`                                                                              | フロントエンドを `dist/` にビルド         |
| `pnpm lint` / `pnpm typecheck` / `pnpm test`                                              | フロントエンドの検証                      |
| `pnpm exec playwright install chromium` / `pnpm test:e2e`                                 | Tauri API モックを使うブラウザーテスト    |
| `pnpm package` / `pnpm tauri build`                                                       | 現在の OS・アーキテクチャのバンドルを生成 |
| `cargo fmt --manifest-path src-tauri/Cargo.toml --check`                                  | Rust の整形検証                           |
| `cargo check --manifest-path src-tauri/Cargo.toml --locked`                               | Rust の型と依存関係を検証                 |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings` | Rust の静的解析                           |
| `cargo test --manifest-path src-tauri/Cargo.toml --locked`                                | Rust のサービス検証                       |

OS ごとのセットアップと配布要件は [Tauri 2 の開発要件](https://v2.tauri.app/start/prerequisites/) を参照してください。

## 使い方

最初の画面からファイルまたはフォルダーを選べます。既にフォルダーが開いているウィンドウで別のプロジェクトを選ぶと、新しいウィンドウで開きます。ファイル操作はエクスプローラーの右クリックまたは Shift+F10 から利用できます。エディターごとのカーソル、選択範囲、Undo 履歴はタブを切り替えても保持されます。

ディスク上のファイルが変わると、編集中の内容を保持したまま通知します。必要に応じてディスクから再読み込みするか、名前を付けて別のファイルに保存できます。UTF-8 と UTF-8 BOM をサポートし、行末はファイルに即して表示します。1 ファイルあたりの上限は 8 MiB です。

フォルダーを開いて **Run Manager** を選ぶと、プロジェクトの種類、パッケージマネージャー、必要ツールの検出結果が表示されます。`package.json` の `dev` / `start`、`build`、`test` が利用できる場合は、確認ダイアログで承認して実行できます。実行中の開発サーバーがログに出したローカル URL は、選択して既定のブラウザーで開くかコピーできます。

**ターミナル**では、プロジェクトルートを作業ディレクトリにして選択したシェルを起動できます。パネルを隠してもセッションは維持され、セッションやウィンドウを閉じると Noir の管理下にあるプロセスを終了します。OS ごとの実機チェック手順は [プラットフォーム互換性](docs/PLATFORM_COMPATIBILITY.md) を参照してください。

開発状況は [要件](docs/REQUIREMENTS.md)、[ロードマップ](docs/ROADMAP.md) を参照してください。構成・操作・手動検証は [アーキテクチャ](docs/ARCHITECTURE.md)、[デザイン](docs/DESIGN.md)、[セキュリティ](docs/SECURITY.md) に記載しています。

移行の詳細と検証環境は [移行ガイド](docs/MIGRATION_TO_TAURI.md)、[対応環境](docs/PLATFORM_COMPATIBILITY.md)、[性能目標](docs/PERFORMANCE.md) を参照してください。
