# 開発手順

## 製品と変更範囲

Noir は Linux、Windows、macOS 向けのローカルファーストなコードエディター。AI 機能や AI サービスへの誘導、広告、テレメトリー、追跡、アカウント登録を導入しない。LSP など従来の言語支援は [ロードマップ](ROADMAP.md) に従う。変更範囲は依頼と [要件](REQUIREMENTS.md) に合わせ、将来機能の依存関係やダミー UI を追加しない。ライセンスは所有者の決定を待つ。

## 実装

Rust が OS、ファイル、設定、ウィンドウを管理する。React、Zustand と CodeMirror の UI は型付き platform service を通じて Tauri と連携し、境界の型は Shared に置く。TypeScript strict を維持し、型アサーションや抽象化は必要な箇所に限定する。OS 固有処理は Rust に集約する。翻訳キーは英語・日本語の両方で整備し、色は CSS 変数を使う。詳細は [アーキテクチャ](ARCHITECTURE.md) と [デザイン](DESIGN.md) を参照。

IPC は Tauri の capabilities と Rust で送信元、引数、ウィンドウ権限を検証する。ファイル内容と名前を未信頼データとして扱い、CSP、ナビゲーション制限、OS WebView の既定の保護を維持する。パス検証や書き込みを変更した場合は [セキュリティ](SECURITY.md) とテストを合わせて更新する。

## 検証

pnpm と Cargo のロックファイルを使用する。変更後は Lint、型チェック、単体テスト、ビルド、Rust の fmt と Clippy を実行する。関連するテストを優先し、ユーザーファイルの代わりに一時ディレクトリを使う。GUI、IME、Wayland 等の検証結果は実行した環境と共に記載する。コマンドと実機確認は [README](../README.md) と [動作環境](PLATFORM_COMPATIBILITY.md) を参照。
