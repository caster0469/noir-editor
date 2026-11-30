# プラットフォーム互換性

| OS      | WebView       | バンドル対象       |
| ------- | ------------- | ------------------ |
| Linux   | WebKitGTK 4.1 | AppImage、deb、rpm |
| Windows | WebView2      | NSIS、MSI          |
| macOS   | WKWebView     | app、dmg           |

CI は 3 OS で Rust / フロントエンドを検証する構成。手動実行の workflow は各ランナーのアーキテクチャで配布物を生成する。一般配布では Windows の署名と macOS の署名・公証、Linux の対象ディストリビューションでの依存関係確認が別途必要となる。

Playwright の Chromium テストは Tauri API モックでフロントエンドを確認する。Debian 13 x86-64、WebKitGTK 2.54.3、Xvfb と Openbox の組み合わせで、開発起動、リリースのネイティブスモークテスト、deb と rpm の生成、deb から展開した実行ファイルの動作を確認した。ローカルのスモークテストでは、一時ディレクトリへ展開した WebKitGTK を使用し、隔離環境内でのみ WebKit のサンドボックスを無効にした。

AppImage も生成したが、システムへ WebKitGTK をインストールできないこの検証環境では、同梱バイナリの起動時に WebKitNetworkProcess が見つからなかった。標準のシステムパッケージ導入済みホストで再生成と起動確認が必要。Windows、macOS、Linux Wayland および OS の実機 IME は未検証。CI 設定は追加済みで、リモートでの実行結果は未確認。

## Linux のネイティブスモークテスト

`tests/native/linux_smoke.py` は組み込みアセットで起動する実バイナリを WebKitWebDriver に接続する。実際の GTK フォルダー選択、Rust のファイル読み込み・保存、外部変更通知、競合保護、2 ウィンドウの権限分離と設定共有を検査する。`--check-window-close` を付けると、X11 のウィンドウマネージャー経由で未保存確認のキャンセルも検査する。

```sh
# システム依存に加えて WebKitWebDriver、xdotool、Python 3 が必要
cargo install tauri-driver --locked
pnpm tauri build --debug --no-bundle -- --locked

# 既存の Noir の設定に触れないよう、ドライバーごとテスト用プロファイルで実行
profile=$(mktemp -d)
export XDG_CONFIG_HOME="$profile/config"
export XDG_DATA_HOME="$profile/data"
export XDG_CACHE_HOME="$profile/cache"
dbus-run-session -- sh -c '
  tauri-driver &
  driver=$!
  trap "kill $driver 2>/dev/null || true" EXIT
  until curl -fsS http://127.0.0.1:4444/status >/dev/null; do sleep 0.2; done
  python3 tests/native/linux_smoke.py src-tauri/target/debug/noir
'
```

テスト中は実際の X11 キー入力を送る。CI は Xvfb と Openbox を使い、リリース実行バイナリでスモークテストを実行する。

## 実機チェックリスト

1. Native メニューとショートカット、フォーカス移動、2 ウィンドウ間の設定通知、未保存ファイルを持つ各ウィンドウの終了とキャンセルを確認する。
2. Ubuntu + Hyprland + Fcitx5 + Mozc および X11 と、Windows・macOS 上で日本語の未確定文字と候補が正しい位置に描画されることを確認する。入力中に Esc、Enter、矢印、保存ショートカットを操作し、変換を壊さないことを確認する。
3. 9 言語の表示、DPI とズーム、Flexbox / Grid、アクティブ行上の選択、長い行のスクロール、コンテキストメニュー、ネイティブメニューのコピー・ペースト、ドロップ時に外部ファイルへナビゲートしないことを確認する。
4. 一時フォルダーでフォルダー選択、Save As、新規と上書き、外部変更の競合、ゴミ箱と復元を試す。ファイルを閉じた後、監視通知が止まることを確認する。
