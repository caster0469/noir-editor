---
name: noir-rust
description: Noir の Rust、Tauri、IPC、ファイルやウィンドウの処理を変更するときに使う。
---

- `src-tauri/src/`、`src/shared/ipc.ts`、`src/renderer/src/services/platform.ts` の関連する境界を確認する。
- [アーキテクチャ](../../../docs/ARCHITECTURE.md) と [セキュリティ](../../../docs/SECURITY.md) に従い、関連する Rust・IPC テストを実行する。
- 実装完了後は AGENTS.md に従い作業ブランチから main 向け PR を作成し、変更内容、テスト結果、未解決の問題を記載する。
