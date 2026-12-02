# アーキテクチャ

```mermaid
flowchart LR
  UI["React / Zustand / CodeMirror"] --> Platform["TypeScript platform service"]
  Platform --> IPC["Tauri Command · Noir operation"]
  IPC --> Window["Rust · ウィンドウごとの権限と監視"]
  IPC --> Global["Rust · 共有設定"]
  Window --> OS["ファイル I/O / ネイティブダイアログ / ゴミ箱"]
  Global --> JSON["アプリ設定ディレクトリ / settings.json"]
  Window --> Events["対象ウィンドウへの Tauri IPC Channel"]
  Events --> Platform
```

- React コンポーネントは Tauri に直接依存しない。既存の要求・応答・イベントの型と `services/platform.ts` を経由する。各エディター WebView が自分の IPC チャンネルを登録してから、Rust に描画準備完了を通知する。
- Rust の `desktop` はウィンドウ、メニュー、ダイアログ、IPC を担当する。Rust は Serde で要求を検証し、実際の呼び出し元 WebView のラベルをホストと登録済みセッションに照合し、ローカル URL を検証してから操作を実行する。ファイル I/O とダイアログの待機はブロッキングワーカーに移す。
- `Scope` と `WorkspaceWatcher` はウィンドウに属する。React のストアと CodeMirror の `EditorState` も各 WebView で独立する。CodeMirror は最初のファイルを開くと読み込む。表示用 `EditorView` はタブを切り替えると保存済みの状態を交換し、ファイル形式に応じて言語を動的に読み込む。
- `Runner` と `Terminals` はウィンドウに属し、ウィンドウ終了時に管理対象のプロセスを終了する。ログと PTY 出力は上限付きのバッファーに保持し、IPC は出力または終了の通知を非同期に待つ。ブラウザーを開く場合は、Rust が実行中の Run セッションとループバック URL を検証して OS に渡す。
- ファイルツリーは階層単位で取得し、描画は表示領域の周囲に限定する。監視は展開済みディレクトリと編集中のファイルの親を非再帰で購読し、対象パスだけをまとめて通知する。
- 元バイト列の SHA-256 を保存直前に再確認する。CodeMirror 内では LF に統一し、保存時に UTF-8 BOM・改行種別を復元する。混在ファイルでは変更対象外の改行を保持する。
- 共有設定は単一アプリインスタンス内で順序付けする。新しい設定を同じディレクトリの一時ファイルに書いて同期し、公開後に全ウィンドウへ通知する。バージョン 1 ではグローバル設定と最近のプロジェクトを保存する。

## 検証

Rust テストは一時ディレクトリと実ファイルを使う。Playwright は公式 Tauri API のモックを介してフロントエンドを独立に検証する。ネイティブ起動と確認環境は [動作環境](PLATFORM_COMPATIBILITY.md) に記載する。

- [Tauri 2 のプロセスモデル](https://v2.tauri.app/concept/process-model/)
- [Tauri 2 WebDriver](https://v2.tauri.app/develop/tests/webdriver/)
