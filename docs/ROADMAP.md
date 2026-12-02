# ロードマップ

| バージョン | 対象                                                                                    |
| ---------- | --------------------------------------------------------------------------------------- |
| v0.1       | Editor Foundation。エクスプローラー、編集、保存、ウィンドウ、設定。                     |
| v0.2       | プロジェクト・ツール検出、実行管理、統合ターミナル、ローカル URL の既定ブラウザー連携。 |
| v0.3       | Web プレビューの拡張と独立 Chromium の検討。                                            |
| v0.4       | 環境管理とパッケージ操作。                                                              |
| v0.5       | LSP、Git、IDE 機能。                                                                    |
| v0.6       | カスタマイズ、ローカライズ拡充。                                                        |
| v0.9       | Beta、セキュリティ、性能計測、パッケージ検証と安全な更新。                              |
| v1.0       | 安定版。                                                                                |
| v2.x       | 独自の拡張 API。                                                                        |

## v0.2 の検証

実装済みの範囲は [製品要件](REQUIREMENTS.md) を参照。OS 別の配布物・実機動作と性能目標の確認には [実機チェックリスト](PLATFORM_COMPATIBILITY.md) と [測定手順](PERFORMANCE.md) を使う。

## 今後の構想

- **Run Manager** では、対応プロジェクト・カスタムコマンド・環境変数設定の拡張を検討する。
- **Integrated Terminal** ではターミナルの分割を検討する。
- **Web Preview** ではブラウザー選択を検討する。独立した Chromium のプレビューでは、必要時の起動、プロセスとデータの分離、終了時の解放、レスポンシブ表示、DevTools、HMR を検討する。OS 標準 WebView を使う場合は描画エンジンを明示する。
- **Environment Manager** は Node.js、npm、pnpm、Yarn、Bun、Git、Python、Rust、Docker の有無とバージョンを検出し、公式の導入方法を案内する。無断でランタイムをインストールしたりシステムを変更したりしない。
- **Package Manager** はパッケージ検索、依存関係一覧、バージョン指定、インストール、更新、削除、開発依存関係と npm scripts の操作を予定する。
- **Git** は Git CLI を通じて status、diff、stage / unstage、commit、push / pull / fetch、branch、clone、履歴、stash を扱う。
- **Language Support** は LSP による補完、診断、hover、定義・参照、整形、スニペットを予定する。検索には ripgrep の採用を検討する。
- **Customization** は組み込み Dark / Light、日本語・英語に加え、JSON テーマの入出力、キー設定、グローバルとワークスペースの設定、セッション復元、コマンドパレットを予定する。
- **Extension System / Updates** は独自の拡張 API と、任意の更新確認・インストールを予定する。更新では署名、完全性と配布経路を検証し、利用者の許可を求める。
