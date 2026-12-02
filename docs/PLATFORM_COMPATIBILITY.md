# プラットフォーム互換性

| OS      | WebView       | バンドル対象       |
| ------- | ------------- | ------------------ |
| Linux   | WebKitGTK 4.1 | AppImage、deb、rpm |
| Windows | WebView2      | NSIS、MSI          |
| macOS   | WKWebView     | app、dmg           |

CI は 3 OS で Rust / フロントエンドを検証する構成。手動実行の workflow は各ランナーのアーキテクチャで配布物を生成する。一般配布では Windows の署名と macOS の署名・公証、Linux の対象ディストリビューションでの依存関係確認が別途必要となる。

Playwright の Chromium テストは Tauri API モックでフロントエンドを確認する。v0.1.0 の作業時には Debian 13 x86-64、WebKitGTK 2.54.3、Xvfb と Openbox で開発起動、ネイティブスモークテスト、deb と rpm の生成、deb から展開した実行ファイルを検証した。v0.2.0 の実機確認には、対象 OS の標準 WebView と既定のセキュリティ設定を使う。

v0.1.0 の作業で生成した AppImage は、一時ディレクトリに展開した WebKitGTK を使用した環境で `WebKitNetworkProcess` を見つけられなかった。標準のシステムパッケージ導入済みホストで再生成と起動確認が必要。Windows、macOS、Linux Wayland および OS の実機 IME は未検証。

v0.2.0 は Debian 13 x86-64 で Rust テスト、バンドルなしのデバッグビルド、Chromium のモック E2E を確認した。Xvfb でのネイティブスモークテストは WebKitGTK のシステムパスに `WebKitNetworkProcess` がなく、起動時点で中断した。3 OS の配布物と実機動作の検証は残っている。

## v0.3 第1段階のプレビュー

Tauri 2.12.7 の `unstable` 機能で、専用ウィンドウに `Window::add_child` と `WebviewBuilder::auto_resize` を使用する。第1段階はプレビューに個別のネイティブウィンドウを割り当てる。描画には OS の WebView を使用する。

| 環境 | ストレージと利用条件 | 今回の検証 |
| --- | --- | --- |
| Linux x86-64 | WebKitGTK 4.1 の一時 WebContext | Debian 13、WebKitGTK 2.52.6、Xvfb、Openbox でネイティブスモークを実行。Wayland は未検証。 |
| Windows x64 | WebView2 の InPrivate モードと専用データディレクトリ。Runtime のメジャー版が 102 未満または取得不能なら外部ブラウザーを使う。 | Linux から Windows GNU ターゲットの `cargo check` を実行。実機未検証。 |
| macOS arm64 | WKWebView の非永続データストア。メディア権限とダウンロードの API が揃う macOS 12 以降で有効。 | Linux から Apple Silicon ターゲットの `cargo check` を実行。実機未検証。 |

下記のスモーク環境で `python3 tests/native/linux_smoke.py --preview-only src-tauri/target/debug/noir` を実行する。Node.js と npm を使う一時プロジェクトで、明示した Run と表示、再表示・リサイズ・再読み込み・破棄、IPC とストレージの分離、ポップアップと他オリジンへのリダイレクト、別エディターからの操作拒否、Run 停止時の解放を検査する。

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

### OS ごとの準備と配布物

共通の依存関係は [README](../README.md#開発環境) を参照。各 OS の端末で `pnpm install --frozen-lockfile` と `pnpm tauri build -- --locked` を実行する。OS、CPU アーキテクチャ、WebView の版、コミット、配布形式を記録し、`src-tauri/target/release/bundle/` の成果物を使って起動とアンインストールを確認する。

| OS      | 確認する項目                                                                                                                                                                                                                            |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux   | 対象ディストリビューションで AppImage を起動し、deb・rpm は対応する環境でインストールする。X11 と Wayland で、既定ブラウザーを開く操作とシェル（例 `/bin/sh`）を確認する。プロセスツリーは `ps -eo pid,ppid,pgid,sid,args` で比較する。 |
| Windows | WebView2 Runtime を使い、NSIS・MSI を検証する。PowerShell と `cmd.exe`、既定ブラウザーを確認する。プロセスはタスクマネージャー、または PowerShell の `Get-CimInstance Win32_Process` で PID と親 PID を比較する。                       |
| macOS   | WKWebView を使い、dmg から `.app` をインストールする。Dock からの再オープン、zsh、既定ブラウザーを確認する。プロセスはアクティビティモニタ、または `ps -axo pid,ppid,pgid,command` で比較する。                                         |

### 共通の操作

1. Native メニューとショートカット、フォーカス移動、2 ウィンドウ間の設定通知、未保存ファイルを持つ各ウィンドウの終了とキャンセルを確認する。
2. Ubuntu + Hyprland + Fcitx5 + Mozc および X11 と、Windows・macOS 上で日本語の未確定文字と候補が正しい位置に描画されることを確認する。入力中に Esc、Enter、矢印、保存ショートカットを操作し、変換を壊さないことを確認する。
3. 9 言語の表示、DPI とズーム、Flexbox / Grid、アクティブ行上の選択、長い行のスクロール、コンテキストメニュー、ネイティブメニューのコピー・ペースト、ドロップ時に外部ファイルへナビゲートしないことを確認する。
4. 一時フォルダーでフォルダー選択、Save As、新規と上書き、外部変更の競合、ゴミ箱と復元を試す。ファイルを閉じた後、監視通知が止まることを確認する。
5. Node.js と npm が入った実機で、空白と日本語を含む一時フォルダーに次の 2 ファイルを作る。Noir で開き、Run Manager に Node.js、npm、4 つのスクリプトが表示されることを確認する。検出の更新も試す。
6. Run の確認を一度キャンセルし、サーバーが起動しないことを確かめる。次に承認して、ログ、PID、URL のコピー、既定ブラウザーの表示を確認する。停止後は URL 操作が無効になり、再起動時は PID が変わることを確認する。Build と Test は終了コードと標準出力・標準エラーを確認する。
7. 複数のターミナルで作業ディレクトリ、日本語、ANSI 表示、リサイズ、タブ切り替えを確認する。パネルを隠して戻してもセッションが続くことを確認する。別ウィンドウのセッションと状態が混ざらないこと、ターミナル・ウィンドウ・アプリを閉じると管理対象の子プロセスと待ち受けポートが残らないことを、OS のプロセス一覧とブラウザーで確認する。

`package.json`

```json
{
  "packageManager": "npm@11.0.0",
  "scripts": {
    "dev": "node server.cjs",
    "start": "node server.cjs",
    "build": "node --check server.cjs",
    "test": "node -e \"console.log('stdout'); console.error('stderr'); process.exitCode = 7\""
  }
}
```

`server.cjs`

```js
require('node:http')
  .createServer((_request, response) => response.end('Noir smoke'))
  .listen(0, '127.0.0.1', function () {
    console.log(`http://127.0.0.1:${this.address().port}/`)
  })
```

同じ環境で起動とアイドル時のメモリ・CPU を記録する。設定と手順は [性能](PERFORMANCE.md) を参照。

## エディター内の子 WebView 基盤

Run Manager の「子プレビューをテスト」は、Windows の WebView2 Runtime 102 以降で右側に分割表示する。「テストプレビューを広げる」で幅を変えられる。Linux では Tauri の GTK コンテナーが子の座標を反映しないため、既存の独立ウィンドウを使う。macOS でもホスト内の配置とリサイズの実機確認が済むまで独立ウィンドウを使う。

Windows の実機では、ウィンドウをリサイズして境界を確認する。分割表示中に保存、別ウィンドウ作成、設定変更、終了確認を試す。プレビューの非表示・破棄と Run の停止でエディターが元の幅に戻ること、別エディターからプレビューを操作できないこと、プレビューページにエディター IPC の権限がないことを確認する。
