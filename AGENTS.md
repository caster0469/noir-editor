# Noir 開発ガイド

- Noir は Linux、Windows、macOS 向けのローカルファーストなコードエディター。AI 機能、AI サービスへの誘導、広告、テレメトリー、追跡、アカウント登録を導入しない。LSP など従来の言語支援はロードマップに従う。
- 変更範囲は依頼と [要件](docs/REQUIREMENTS.md) に合わせる。将来機能の依存関係やダミー UI を追加しない。ライセンスは所有者の決定を待つ。
- Rust が OS、ファイル、設定、ウィンドウを管理する。React、Zustand と CodeMirror の UI は型付き platform service を通じて Tauri と連携する。境界の型は Shared に置く。
- IPC は Tauri の capabilities と Rust で送信元、引数、ウィンドウ権限を検証する。ファイル内容と名前を未信頼データとして扱う。CSP、ナビゲーション制限、OS WebView の既定の保護を維持する。パス検証や書き込みを変更した場合は [セキュリティ](docs/SECURITY.md) とテストを合わせて更新する。
- TypeScript strict を維持し、型アサーションや抽象化は必要な箇所に限定する。OS 固有処理は Rust に集約する。翻訳キーを英語・日本語の両方で整備し、色は CSS 変数を使用する。
- pnpm と Cargo のロックファイルを使用し、変更後は Lint、型チェック、単体テスト、ビルド、Rust の fmt と Clippy を実行する。ユーザーファイルの代わりに一時ディレクトリを使う。GUI、IME、Wayland 等の検証結果は実行した環境と共に記載する。
- Push、PR 作成、マージ、公開は明示的に依頼された場合に限る。
