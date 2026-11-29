# アーキテクチャ

```mermaid
flowchart LR
  UI["Renderer · React / Zustand / CodeMirror"] --> Bridge["Preload · contextBridge"]
  Bridge --> IPC["Main · 送信元と Zod を検証"]
  IPC --> Window["ウィンドウごとの権限と監視"]
  IPC --> Global["グローバル設定"]
  Window --> OS["ファイルシステム / OS のダイアログ / ゴミ箱"]
  Global --> JSON["userData/settings.json"]
```

- **Main** が BrowserWindow とアプリ終了、ネイティブメニュー、ダイアログ、ファイル I/O を担当する。`WindowSession` は個別ファイル、ワークスペース、監視、ウィンドウ終了要求を管理する。別プロジェクトを選ぶと新しいウィンドウが開く。
- **Preload** はメソッドごとに固定された型付き IPC と許可リスト内のイベント購読を公開する。購読は解除関数を返す。
- **Renderer** の Zustand は画面とタブのメタデータを保持する。CodeMirror の `EditorState` はタブに対応し、表示用 `EditorView` はタブ切り替えで状態を交換する。言語モードはファイルの拡張子に応じて動的 import する。
- **Shared** は Zod スキーマ、要求・応答・イベント型、基本設定とネイティブ UI 文言を保持する。ファイル操作の失敗は安定したエラーコードで返し、Renderer が翻訳する。

ファイルツリーは階層単位で取得し、表示領域の周囲に限定して行を描画する。Chokidar は展開済みディレクトリの直下と開いているファイルを監視する。`node_modules`、`.git`、`dist` 等は親から再帰的に監視せず、明示的に展開した場合にその直下を監視する。

読み込み時に元バイト列の SHA-256 を記録する。保存直前にリビジョンを再計算し、競合の場合は編集内容を保持する。ディスクから自動で読み直すのは未編集のタブで、編集中のタブは明示操作を待つ。改行はエディター内で LF に正規化し、保存時に UTF-8 BOM と改行種別を復元する。混在ファイルでは変更されていない行の区切りを保持し、新規の区切りにはファイルの最初の区切りを用いる。改行がなかったファイルの新しい改行には LF を用いる。

同じプロファイルの Noir は単一アプリインスタンスで動作する。設定更新は Main で順序付けし、同じディレクトリに一時ファイルを作って同期後に置換する。無効な設定ファイルは `settings.json.corrupt-<UUID>` に退避し、既定値を作る。全ウィンドウが保存済み設定を受け取る。

## 検証

GitHub Actions は Linux、Windows、macOS で Lint、型チェック、単体テスト、ビルドを行う。Playwright は一時プロジェクトと一時プロファイルで、起動、編集、保存、未保存保護、ウィンドウ分離を検証する。OS ダイアログはテスト内で応答を置き換える。実際のダイアログや IME は [手動手順](DESIGN.md#手動検証) を利用する。

## 参照

- [Electron のプロセスと Preload の規約](https://electron-vite.org/guide/dev)
- [Electron のセキュリティガイド](https://www.electronjs.org/docs/latest/tutorial/security)
- [Playwright の Electron API](https://playwright.dev/docs/api/class-electron)
