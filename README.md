# NoirCodeEditor

**No AI. No distractions. Just code.**

NoirCodeEditor は Web サイト、Web アプリ、デスクトップアプリの開発に向けた、ローカルファーストのコードエディターです。開発版 **v0.2.0** では、タブ付きエディター、複数ウィンドウ、英語・日本語、Noir Dark / Noir Light に加え、Run Manager と統合ターミナルを利用できます。対象 OS は Linux、Windows、macOS です。

## 開発環境

NoirCodeEditor はフロントエンド（React / TypeScript / Vite）とバックエンド（Rust / Tauri）で構成されています。初めて環境構築する場合は、以下の手順を上から順に進めてください。

### 必要なツール（全 OS 共通）

| ツール | バージョン要件 | 用途 |
| --- | --- | --- |
| **Git** | 最新版 | ソースコードの取得・バージョン管理 |
| **Rust / Cargo** | `stable`（Edition 2024 対応の 1.85 以降）＋ `rustfmt` / `clippy` | デスクトップアプリ本体（Tauri / Rust）のビルドとテスト |
| **Node.js** | `22.13.0` 以降の 22.x または `24.x` | フロントエンドのビルドと実行 |
| **pnpm** | `11.25.0`（`package.json` で固定） | JavaScript パッケージ管理と開発コマンドの実行 |

---

### 手順 1: OS ごとのセットアップ

使用している OS の手順に沿って、必要なツールをインストールしてください。

#### Windows

Visual Studio Build Tools の「C++ によるデスクトップ開発」、Microsoft Edge WebView2 Runtime（102 以降）、Rust の MSVC ターゲット、Node.js（22.13.0 以降の 22.x または 24.x）が必要です。PowerShell を開いて次を実行します。

```powershell
# 1. 基本ツールを winget でインストール
winget install -e --id Git.Git
winget install -e --id Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
winget install -e --id Microsoft.EdgeWebView2Runtime
winget install -e --id Rustlang.Rustup
```

> - すでに Visual Studio 2022 や Build Tools がインストールされている場合、上の `winget` コマンドは `Found an existing package already installed` / `No available upgrade found` と表示して終了し、`--override` によるコンポーネント追加は実行されません。その場合はスタートメニューから **Visual Studio Installer** を開き、該当製品の **「変更」** から **「C++ によるデスクトップ開発」** が入っているか確認してください（すでにチェックが入っていればそのまま次へ進めます）。
> - Windows 11 では WebView2 Runtime が標準搭載されていることが多く、既に導入済みの場合はスキップされます。
> - `Rustlang.Rustup` の途中でセットアップの選択画面が出た場合は、既定のオプション（`1`）で進めてください。

次に **Node.js（24.x 推奨、または 22.13.0 以降の 22.x）** を導入します。`winget` の `OpenJS.NodeJS` / `OpenJS.NodeJS.LTS` は要件外の最新メジャー版（例: `v26.x`）が入ることがあるため、[Node.js 公式サイト](https://nodejs.org/ja/download) でバージョンに **v24.x**（または **v22.x**）を選んでインストールするか、`fnm` や `nvm-windows` などのバージョン管理ツールで導入してください。

インストールが終わったら **PowerShell を一度閉じて開き直し**、Rust と pnpm を設定します。

```powershell
# 2. Rust（MSVC ターゲット）を最新化し、整形・解析ツールを追加
# ※ ARM64 版 Windows の場合は stable-aarch64-pc-windows-msvc に置き換えてください
rustup default stable-x86_64-pc-windows-msvc
rustup update stable
rustup component add rustfmt clippy

# 3. プロジェクト指定バージョンの pnpm をインストール
npm install -g pnpm@11.25.0
```

> - PowerShell を開き直しても `rustup` や `cargo` が見つからない場合は、次の確認手順と [トラブルシューティング](#よくあるつまずきトラブルシューティング) を参照してください。
> - PowerShell で `pnpm` を実行したときにスクリプト実行ポリシーのエラーが出る場合は、次を一度実行してください。
>   ```powershell
>   Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
>   ```

#### Ubuntu / Debian（Linux）

WebKitGTK 4.1、GTK 3、C コンパイラなどのシステム依存が必要です。X11、Wayland のいずれかのデスクトップセッションで実行します。

```sh
# 1. システム依存と Git をインストール
sudo apt update
sudo apt install -y git curl build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev

# 2. Rust (rustup) をインストール（未導入の場合）
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
# インストール後、端末を開き直すか source "$HOME/.cargo/env" を実行

# 3. Rust を最新化し、整形・解析ツールを追加
rustup default stable
rustup update stable
rustup component add rustfmt clippy
```

Node.js（22.13 以降の 22.x または 24.x）を公式サイトやバージョン管理ツール（`fnm` / `nvm` など）で導入したあと、pnpm をインストールします。

```sh
npm install -g pnpm@11.25.0
```

#### macOS

Command Line Tools が必要です。描画には macOS に付属する WKWebView を使用します。

> 配布ビルドは Apple Silicon（`aarch64-apple-darwin`）のみ対応しています（Intel Mac は v0.2.12 まで）。

```sh
# 1. Xcode Command Line Tools をインストール
xcode-select --install

# 2. Rust (rustup) をインストール（未導入の場合）
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
# インストール後、端末を開き直すか source "$HOME/.cargo/env" を実行

# 3. Rust を最新化し、整形・解析ツールを追加
rustup default stable
rustup update stable
rustup component add rustfmt clippy
```

Git と Node.js（22.13 以降の 22.x または 24.x）を公式サイトや Homebrew（例: `brew install node@24`）で導入したあと、pnpm をインストールします。

```sh
npm install -g pnpm@11.25.0
```

#### 導入できたか確認する（全 OS 共通）

端末（Windows は PowerShell）で次のコマンドを実行し、すべてバージョンが表示されれば準備完了です。

```sh
git --version
rustc --version
cargo --version
node -v
pnpm -v
```

> 特に `rustc` / `cargo` が表示されないまま進むと、`pnpm dev` 実行時に `failed to run 'cargo metadata' ... program not found` で失敗します。また、`node -v` は `v22.13.0` 以降の `v22.x` または `v24.x` になっていることを確認してください。

---

### 手順 2: リポジトリの取得と依存関係のインストール

プロジェクトを配置したいフォルダーへ移動して取得します（Windows では `C:\dev` のように英数字のみのパスに置くとビルド時のトラブルを防げます）。

```sh
git clone https://github.com/caster0469/noir-editor.git
cd noir-editor
pnpm install --frozen-lockfile
```

> GitHub から ZIP をダウンロードして展開した場合は、日本語を含むパス（例: `Downloads\開発\...`）を避けて `C:\dev\noir-editor` のような英数字のみのパスに配置し、`package.json` が直下にあるフォルダー（フォルダーが `noir-editor-main/noir-editor-main` のように二重になることがあります）へ `cd` してから実行してください。

---

### 手順 3: アプリの起動方法（`pnpm` / `cargo`）

#### 通常の開発起動（おすすめ・`pnpm`）

```sh
pnpm dev
```

`pnpm dev`（`pnpm tauri dev` と同じ）を実行すると、フロントエンド用の開発サーバー（Vite）と Tauri デスクトップアプリがまとめて起動します。**初回の起動時は Rust クレートのコンパイルが行われるため数分かかります**が、2 回目以降は速くなります。

#### 用途別の起動方法（フロントエンドのみ / `cargo` で直接起動）

- **画面（フロントエンド）だけを確認したい場合**:
  ```sh
  pnpm dev:frontend
  ```
  Vite の開発サーバー（`http://localhost:1420`）のみを起動します。

- **`cargo` で Rust 側から直接起動したい場合**:
  - 開発サーバーと連携して起動する場合（別ターミナルで `pnpm dev:frontend` を実行した状態で実行）:
    ```sh
    cargo run --manifest-path src-tauri/Cargo.toml --locked
    ```
  - ビルド済みフロントエンド（`dist/`）を埋め込んで単体起動する場合:
    ```sh
    pnpm build
    cargo run --manifest-path src-tauri/Cargo.toml --locked --features custom-protocol
    ```

---

### よく使うコマンド一覧

#### 起動・ビルド

| コマンド | 用途 |
| --- | --- |
| `pnpm dev` / `pnpm tauri dev` | Vite と Tauri アプリを開発モードで起動 |
| `pnpm dev:frontend` | Vite 専用のループバックサーバーを起動 |
| `pnpm build` | フロントエンドを `dist/` にビルド |
| `pnpm package` / `pnpm tauri build -- --locked` | 現在の OS・アーキテクチャ向けの配布バンドルを生成 |

#### フロントエンドの検証（`pnpm`）

| コマンド | 用途 |
| --- | --- |
| `pnpm lint` | ESLint による静的解析 |
| `pnpm typecheck` | TypeScript の型チェック |
| `pnpm test` | Vitest による単体テスト |
| `pnpm format` | Prettier でコードを自動整形 |
| `pnpm exec playwright install chromium` | E2E テスト用 Chromium の導入（初回のみ） |
| `pnpm test:e2e` | Tauri API モックを使うブラウザー E2E テスト |

#### Rust の検証（`cargo`）

| コマンド | 用途 |
| --- | --- |
| `cargo fmt --manifest-path src-tauri/Cargo.toml --check` | Rust コードの整形検証 |
| `cargo check --manifest-path src-tauri/Cargo.toml --locked` | Rust の型と依存関係を検証 |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings` | Rust の静的解析（Clippy） |
| `cargo test --manifest-path src-tauri/Cargo.toml --locked` | Rust の単体・サービステストを実行 |

---

### よくあるつまずき（トラブルシューティング）

- **`failed to run 'cargo metadata' ... program not found` と表示される**: **Rust / Cargo が未インストール、または `PATH` に通っていません**（Visual Studio Build Tools ではなく Rust 側の問題です）。まず端末（PowerShell / ターミナル）を閉じて開き直し、`cargo --version` を確認してください。Windows でそれでも見つからない場合は、PowerShell で `Test-Path "$env:USERPROFILE\.cargo\bin\cargo.exe"` を実行します。
  - `True` の場合: ユーザー環境変数 `Path` に `%USERPROFILE%\.cargo\bin` を追加して PowerShell を開き直してください。
  - `False` の場合: `winget install -e --id Rustlang.Rustup` または [rustup.rs](https://rustup.rs/) のインストーラー（`rustup-init.exe`）で Rust を導入し、PowerShell を開き直してから `rustup default stable-x86_64-pc-windows-msvc`（ARM64 の場合は `stable-aarch64-pc-windows-msvc`）を実行してください。
- **`[WARN] Unsupported engine: wanted: {"node":"^22.13.0 || ^24.0.0"}` と表示される**: 導入されている Node.js が要件外のバージョン（例: `v26.x`）になっている警告です。これ自体は警告であり、直後に `cargo metadata ... program not found` などのエラーが出ている場合は、まずエラー側の原因を解消してください。警告を消してサポート対象バージョンに揃えるには、`node -v` を確認のうえ、[Node.js 公式サイト](https://nodejs.org/ja/download) や `fnm` / `nvm-windows` などで **24.x**（または **22.13.0 以降の 22.x**）に切り替えてください。
- **Windows で `Microsoft.VisualStudio.2022.BuildTools` の `winget install` が `Found an existing package already installed` / `No available upgrade found` で終わる**: Build Tools 本体はすでにインストール済みのため、`--override` によるコンポーネント追加は実行されません。スタートメニューから **Visual Studio Installer** を開き、Build Tools（または Visual Studio）の **「変更」** から **「C++ によるデスクトップ開発」** にチェックが入っているか確認してください（すでに入っていれば追加操作は不要です）。
- **`pnpm` が「認識されません」と表示される**: インストール直後は `PATH` が反映されていないことがあります。端末（PowerShell / ターミナル）を一度閉じて開き直してください。Windows でそれでも認識されない場合は、`npm prefix -g` で表示されるフォルダーをユーザー環境変数 `Path` に追加してください。
- **`No package.json found` と表示される**: 現在の作業フォルダーに `package.json` がありません。`ls`（Windows の場合は `dir`）で中身を確認し、`package.json` があるフォルダーへ `cd` してください。
- **Rust のビルドで Edition 2024 関連のエラーが出る**: 古い Rust が入っています。`rustup update stable` で最新版へ更新してください。

OS ごとの詳細なセットアップと配布要件は [Tauri 2 の開発要件](https://v2.tauri.app/start/prerequisites/) も参照してください。

## 使い方

最初の画面からファイルまたはフォルダーを選べます。既にフォルダーが開いているウィンドウで別のプロジェクトを選ぶと、新しいウィンドウで開きます。ファイル操作はエクスプローラーの右クリックまたは Shift+F10 から利用できます。エディターごとのカーソル、選択範囲、Undo 履歴はタブを切り替えても保持されます。

ディスク上のファイルが変わると、編集中の内容を保持したまま通知します。必要に応じてディスクから再読み込みするか、名前を付けて別のファイルに保存できます。UTF-8 と UTF-8 BOM をサポートし、行末はファイルに即して表示します。1 ファイルあたりの上限は 8 MiB です。

フォルダーを開いて **Run Manager** を選ぶと、プロジェクトの種類、パッケージマネージャー、必要ツールの検出結果が表示されます。`package.json` の `dev` / `start`、`build`、`test` が利用できる場合は、確認ダイアログで承認して実行できます。実行中の開発サーバーがログに出したローカル URL は、選択して既定のブラウザーで開くかコピーできます。

**ターミナル**では、プロジェクトルートを作業ディレクトリにして選択したシェルを起動できます。パネルを隠してもセッションは維持され、セッションやウィンドウを閉じると NoirCodeEditor の管理下にあるプロセスを終了します。OS ごとの実機チェック手順は [プラットフォーム互換性](docs/PLATFORM_COMPATIBILITY.md) を参照してください。

開発状況は [要件](docs/REQUIREMENTS.md)、[ロードマップ](docs/ROADMAP.md) を参照してください。構成・操作・手動検証は [アーキテクチャ](docs/ARCHITECTURE.md)、[デザイン](docs/DESIGN.md)、[セキュリティ](docs/SECURITY.md) に記載しています。

移行の詳細と検証環境は [移行ガイド](docs/MIGRATION_TO_TAURI.md)、[対応環境](docs/PLATFORM_COMPATIBILITY.md)、[性能目標](docs/PERFORMANCE.md) を参照してください。
