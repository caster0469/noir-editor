# Tauri 2 への移行

Noir の編集 UI を維持し、配布物に Chromium と Node.js を含める必要をなくすため、OS の WebView と Rust に移行した。対応する OS の WebView によって表示、IME、ブラウザー API の挙動に差がある。測定条件と目標は [性能](PERFORMANCE.md) に記載する。

| Electron 版                            | Tauri 版                                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------- |
| BrowserWindow とアプリメニュー         | Rust の WebviewWindow、OS メニュー、ウィンドウ別セッション                              |
| Preload、contextBridge、IPC ハンドラー | 型付き platform service、Tauri Command / IPC Channel、Rust の Serde 検証                |
| Node.js のファイル操作                 | Rust のファイルサービス、SHA-256 による競合検査、原子的置換                             |
| Electron のダイアログとゴミ箱          | Rust からのみ利用する公式 Dialog プラグインと OS のゴミ箱                               |
| Chokidar                               | notify による非再帰監視                                                                 |
| userData の共通設定                    | Tauri の設定ディレクトリのバージョン付き JSON                                           |
| electron-vite / electron-builder       | Vite / Tauri CLI と Bundler                                                             |
| Playwright の Electron API             | Tauri API をモックしたブラウザーフロー、Rust のファイル・監視テスト、ネイティブ起動確認 |

既存の React コンポーネント、Zustand ストア、エクスプローラーの仮想化、CodeMirror のタブ状態・テーマ・言語モード、英語と日本語の翻訳は再利用した。

最初の起動時に、標準の OS 設定ディレクトリ下にある `Noir/settings.json` または `noir-editor/settings.json` から有効な設定をコピーする。カスタムプロファイルは自動検索しない。Electron の元ファイルは読み取り専用で扱う。Tauri 版の壊れた設定は同じフォルダーに退避する。

通常の名前変更と Save As を移植した。独立したフォルダー間移動・汎用コピー UI、ウィンドウ内のワークスペース切り離し、プロジェクト別の設定上書きは既存 UI に無かったため今回の提供機能に含まれない。ワークスペースを切り替えると既存と同様に新しいウィンドウを開く。既存ファイルへの Save As では保存直前にも明示確認を表示するため、OS によっては二度確認する。

Electron 版のソースと履歴は移行元のコミット `e49d30d`に残る。別の Git worktree にそのコミットをチェックアウトすると、Tauri 版の作業を保ったまま Electron 版を参照できる。

## 主な依存関係

初回の移行では Rust stable 1.100.1、Tauri 2.12.7、Tauri API 2.12.5、Tauri CLI 2.13.0、公式 Dialog 2.8.4 と Single Instance 2.5.5、notify 8.2.2、Serde 1.0.229、serde_json 1.0.154、thiserror 2.0.21、tracing 0.1.44、trash 5.4.0 を使用した。依存関係の正確な解決結果は `Cargo.lock` と `pnpm-lock.yaml` を参照。

実行管理、ターミナル、プレビュー、LSP、各 OS での配布検証は [ロードマップ](ROADMAP.md) を参照。
