# Noir

**No AI. No distractions. Just code.**

Noir は Web サイト、Web アプリ、デスクトップアプリの開発に向けた、ローカルファーストのコードエディターです。初期開発版は **v0.1.0** です。エクスプローラー、タブ付きエディター、複数ウィンドウ、英語・日本語、Noir Dark / Noir Light を利用できます。対象 OS は Linux、Windows、macOS です。

## 開発環境

Node.js 22.13 以降の 22.x 系、または 24.x 系と、pnpm 11.x が必要です。開発には Node.js 24 と、`package.json` に固定した pnpm 11.25.0 を使用できます。Linux で起動するには Electron のシステムライブラリ、X11 または Wayland セッション、Chromium のサンドボックスを利用できるホストが必要です。

```sh
pnpm install --frozen-lockfile
pnpm exec install-electron
pnpm dev
```

`install-electron` は、そのプラットフォームの Electron バイナリを取得するコマンドです。Electron 45 は初回起動時にも取得を試みます。依存関係と Electron の取得は開発環境のセットアップに限り、Noir でフォルダーを開いてもプロジェクトの依存関係はインストールされません。

| コマンド         | 用途                                              |
| ---------------- | ------------------------------------------------- |
| `pnpm dev`       | Electron と開発サーバーを起動                     |
| `pnpm build`     | Main、Preload、Renderer を `out/` にビルド        |
| `pnpm lint`      | ESLint                                            |
| `pnpm format`    | Prettier で整形                                   |
| `pnpm typecheck` | TypeScript strict の型チェック                    |
| `pnpm test`      | Vitest の単体テスト                               |
| `pnpm test:e2e`  | ビルド済みアプリを Playwright で起動して検証      |
| `pnpm package`   | 現在の OS 向けに配布用パッケージを `dist/` に生成 |

パッケージ形式は Linux が AppImage、Windows が NSIS、macOS が DMG です。公開用署名、macOS 公証、配布設定は別途必要です。Linux の Electron E2E は GUI セッションまたは仮想 X サーバーで実行します。通常のアプリ起動と E2E は Chromium のサンドボックスを有効にします。サンドボックスを利用できない隔離された CI では、テスト用の一時プロジェクトに限って `NOIR_E2E_NO_SANDBOX=1` で機能 E2E を実行できます。その実行は OS サンドボックスの検証範囲外です。

## 使い方

最初の画面からファイルまたはフォルダーを選べます。既にフォルダーが開いているウィンドウで別のプロジェクトを選ぶと、新しいウィンドウで開きます。ファイル操作はエクスプローラーの右クリックまたは Shift+F10 から利用できます。エディターごとのカーソル、選択範囲、Undo 履歴はタブを切り替えても保持されます。

ディスク上のファイルが変わると、編集中の内容を保持したまま通知します。必要に応じてディスクから再読み込みするか、名前を付けて別のファイルに保存できます。UTF-8 と UTF-8 BOM をサポートし、行末はファイルに即して表示します。1 ファイルあたりの上限は 8 MiB です。

開発状況は [要件](docs/REQUIREMENTS.md)、[ロードマップ](docs/ROADMAP.md) を参照してください。構成・操作・手動検証は [アーキテクチャ](docs/ARCHITECTURE.md)、[デザイン](docs/DESIGN.md)、[セキュリティ](docs/SECURITY.md) に記載しています。
