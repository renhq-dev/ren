<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="ren" width="84" height="84" />
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <strong>コーディングエージェントのための、すっきり軽快なワークスペース。</strong><br />
  30 種類以上のハーネス、複数のアカウント、リモートホストを、ローカルファーストのアプリひとつで。普段はシンプルに、必要なときは本格的なツールをすぐ手元に。
</p>

<p align="center">
  <a href="https://renhq.dev">renhq.dev</a> &nbsp;&nbsp;
  <a href="#クイックスタート">クイックスタート</a> &nbsp;&nbsp;
  <a href="#アプリ">アプリ</a> &nbsp;&nbsp;
  <a href="#設計思想">設計思想</a> &nbsp;&nbsp;
  <a href="#謝辞">謝辞</a>
</p>

<p align="center">
  <img src="docs/assets/hero-desktop.webp" alt="Mac 版 ren でスレッド一覧と右サイドバーの間に表示されたスレッド" width="100%" />
</p>

## 主な機能

- **いつものハーネスとアカウントで。** Antigravity、Codex、DeepSeek、Grok Build、OpenCode、Pi、Cursor、GitHub Copilot、Amp、Claude Code を並行して使えます。ACP 対応のハーネスは 30 種類以上。アカウントごとに設定を分けられ、対応するハーネスではサブスクリプションの上限に達したら API キーに切り替えられます。
- **すべてのホストをひとつのサイドバーに。** リモートの Linux ホストや別の Mac に接続して、スレッドを追いながらターミナルを開いたり、差分や使用状況を確認したりできます。各ホストの ren server は CLI のログイン情報をそのまま使うので、ren のアカウントは不要です。
- **ビジュアルとピーク。** 返信の中で HTML や SVG のグラフを見たり、モックアップを実際に操作したりできます。ピークを使えば、今のスレッドを離れずにリンク先のスレッドを読めます。
- **プルリクエストの更新を購読。** GitHub のチェック完了、レビューの到着、コンフリクトの発生、マージをきっかけに、スレッドが作業を再開できます。
- **サブエージェント、ワークフロー、スウォーム。** 個別の作業はサブエージェントに任せられます。組み込みの QuickJS ワークフローでは JavaScript を繰り返し実行でき、判定結果を構造化データで受け取れます。スウォームではメンバー同士がひとつのワークツリーとボードを共有し、対等な立場で作業を進めます。
- **Gemini Live による音声入力。** コードの識別子やファイルパス、専門用語を話しながらリアルタイムで入力するなら、ren では Gemini Live が最も正確です。[無料の Gemini API キー](https://aistudio.google.com/apikey) を取得すれば、無料枠だけでもたっぷり使えます。ホスト上でオフラインの文字起こしもできます。Mac では `⌥Space` を押し、iPhone や iPad ではマイクをタップします。

### パフォーマンス

スクロール中も、ペインの切り替え中も、返信が少しずつ届く間も、ren は 120 fps を目指しています。以下は Apple シリコン（arm64）での実測値です。

- 署名済み macOS 版 DMG は **8.6 MB**、インストール後は **20 MB**。
- Mac アプリのメモリ使用量は **約 250 MB**。100 件以上のスレッドを扱っても、17 時間以上ほぼ一定です。
- ren server のメモリ使用量は **約 110 MB**。閉じたスレッド 1 件あたり **0 MB**。
- アイドル時の CPU 使用率は Mac アプリと ren server を合わせて **1% 未満**。

## クイックスタート

まず、対応するコーディング CLI をホストに少なくともひとつインストールし、ログインしてください。Apple シリコン搭載の Mac なら、Node や npm を使わずに [Mac アプリ](#mac) から ren server をセットアップできます。

コマンドラインから始める場合は、**macOS または Linux**（Windows では WSL2）に **Node 22.18 以上** を用意します。

```sh
npm install --global renhq
ren up
```

ターミナルを開いたまま <http://127.0.0.1:5173> にアクセスします。macOS で ren server をバックグラウンドで動かすには、`ren up` の代わりに `ren service install` を実行します。

npm 12 で `node-pty` と `esbuild` のインストールスクリプトがブロックされたという警告が出ても、macOS と Linux では無視できます。どちらもビルド済みのバイナリが付属しています。

Git リポジトリをクローンして実行する場合は、**pnpm** も必要です。

```sh
git clone https://github.com/renhq-dev/ren.git && cd ren
pnpm install
pnpm run up
```

既定では ren server は `127.0.0.1:6768` で待ち受け、スレッドのデータを `~/.local/state/ren/daemon` に保存します。macOS と Linux のバックグラウンドサービス、アップデート、設定、環境変数、Paseo との併用については[セットアップガイド](docs/SETUP.md)をご覧ください。

## アプリ

### Mac

`ren.app` は Homebrew でインストールできます。ソースからビルドする場合は `pnpm run deploy:app` を実行します。

```sh
brew install --cask renhq-dev/tap/ren
```

Apple シリコン搭載の Mac では、ren を開いて **「このMacを使用」** を選ぶと、ren がホストをセットアップして管理します。アプリを終了しても ren server は動き続けます。

### iPhone と iPad

<p align="center">
  <img src="docs/assets/hero-ipad.webp" alt="iPad 版 ren でスレッドと左右のサイドバーを開いた画面" width="68%" />
  &nbsp;
  <img src="docs/assets/hero-iphone.webp" alt="iPhone 版 ren のスレッドとメッセージ入力欄" width="25%" />
</p>

[TestFlight の公開ベータ](https://testflight.apple.com/join/aHVaThwA)に参加するか、Safari を使います。ホストで `設定 > ホスト > リモートアクセス` を開き、[Tailscale](https://tailscale.com) 経由の HTTPS をオンにして、iPhone または iPad で QR コードを読み取ります。Safari の **「共有」>「ホーム画面に追加」** でホーム画面からも起動できます。ソースからビルドする手順は[リリースガイド](docs/RELEASING.md)にあります。

### ブラウザ

ホストでは <http://127.0.0.1:5173> を、別の端末ではホストの Tailscale HTTPS URL を開きます。Mac では Chrome から ren をインストールするか、Safari で **「ファイル」>「Dock に追加」** を選ぶこともできます。

## 設計思想

ren は、スレッドを読んで次の指示を出すことに集中できるよう、いくつかの機能を意図的に省いています。

- **プラグイン用の UI はありません。** プラグインの拡張先となる IDE の画面が ren にはありません。
- **Git とプルリクエストは閲覧専用です。** 未コミットの変更、ブランチ間の差分、コミットを確認できます。コミット、プル、プッシュ、マージ、レビューコメントの投稿は、ターミナルや Git ホスティングサービスで行うか、スレッドに任せます。
- **ファイルエディタや `ren.json` のスクリプトはありません。** ファイルは右サイドバーでプレビューし、時間のかかるコマンドは内蔵ターミナルで実行できます。
- **プロンプト一覧の専用パネルはありません。** 長いスレッドでも `⌘F` とジャンプボタンで目的の箇所に移動できます。
- **音声チャットやシステム通知はありません。** 音声入力した内容はメッセージ入力欄に入ります。作業を終えたスレッドや入力待ちのスレッドはサイドバーで確認できます。

## 開発

ren は SolidJS、TypeScript、Vite、Tauri で開発しています。

```sh
pnpm run dev     # live Vite dev server on :5174
pnpm run start   # serve the deployed build on :5173
pnpm run check   # typecheck, lint, unit tests, and accessibility checks
pnpm run build   # production build + bundle-size check
```

まず [CONTRIBUTING.md](CONTRIBUTING.md) をお読みください。[セットアップ](docs/SETUP.md)、[アーキテクチャ](docs/ARCHITECTURE.md)、[デザインシステム](docs/DESIGN_SYSTEM.md)、[リリース](docs/RELEASING.md)、[AGENTS.md](AGENTS.md) もあわせてご覧ください。

## 謝辞

ren のデーモン、クライアント SDK、プロトコル、CLI は [Paseo](https://github.com/getpaseo/paseo) のフォークで、`packages/daemon/` で保守しています。複数のハーネスを一緒に使える基盤を築いた Paseo チームとコミュニティに感謝します。

Copyright (c) 2025-present Mohamed Boudra and Paseo contributors. [Apache License 2.0](packages/daemon/LICENSE) のもとで提供されています。帰属表示は [NOTICE](NOTICE)、フォーク元との差分は [packages/daemon/UPSTREAM.md](packages/daemon/UPSTREAM.md) をご覧ください。
