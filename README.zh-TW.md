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
  <strong>為程式開發代理打造的工作空間，簡潔又流暢。</strong><br />
  一款以本機為優先的 App，支援 30 多種執行器、多個帳號和遠端主機。需要時，強大的工具隨手可得。用不到時，畫面依然清爽。
</p>

<p align="center">
  <a href="https://renhq.dev">renhq.dev</a> &nbsp;&nbsp;
  <a href="#快速上手">快速上手</a> &nbsp;&nbsp;
  <a href="#用戶端">用戶端</a> &nbsp;&nbsp;
  <a href="#設計理念">設計理念</a> &nbsp;&nbsp;
  <a href="#致謝">致謝</a>
</p>

<p align="center">
  <img src="docs/assets/hero-desktop.webp" alt="Mac 上的 ren，討論串顯示在清單與右側邊欄之間" width="100%" />
</p>

## 功能亮點

- **沿用熟悉的執行器與帳號。** 同時使用 Antigravity、Codex、DeepSeek、Grok Build、OpenCode、Pi、Cursor、GitHub Copilot、Amp 和 Claude Code。ren 提供 30 多種 ACP 執行器供你選擇，各帳號的設定彼此獨立。用完訂閱額度後，支援這項功能的執行器還能改用 API 金鑰繼續工作。
- **一個側邊欄就能管理所有主機。** 連上遠端 Linux 主機或另一台 Mac，就能追蹤各台主機上的討論串、開啟終端機、比較程式碼差異及查看使用量。每台主機上的 ren server 都會沿用 CLI 的登入資訊，無須另外註冊 ren 帳號。
- **內嵌視覺化圖表與快速檢視。** 直接在回覆中查看 HTML 和 SVG 圖表、試用互動原型，或透過快速檢視閱讀連結指向的討論串，不用離開目前的討論串。
- **訂閱提取要求的變更。** 當 GitHub 檢查完成、收到審查意見、發生衝突或提取要求合併時，討論串就能從上次停下來的地方繼續工作。
- **子代理、工作流程與叢集。** 把個別任務交給子代理，或在內建的 QuickJS 工作流程中重複使用 JavaScript 程式碼，取得結構化的判定結果。叢集中的成員彼此對等，共用一個工作樹，並透過同一個看板協調分工。
- **使用 Gemini Live 聽寫。** 聽寫程式碼識別字、檔案路徑和技術用語時，Gemini Live 是 ren 裡準確度最高的即時聽寫引擎。申請[免費的 Gemini API 金鑰](https://aistudio.google.com/apikey)就能享有充裕的免費額度，也可以直接在主機上離線轉錄。使用 Mac 時按下 `⌥Space`，在 iPhone 或 iPad 上則點一下麥克風。

### 效能與資源用量

無論是捲動畫面、切換窗格，或是串流顯示回覆，ren 都以維持 120 fps 為目標。以下是在搭載 Apple 晶片的 Mac（arm64）上實測的結果。

- 已簽署的 macOS 版 DMG 為 **8.6 MB**，安裝後佔用 **20 MB**。
- Mac App 使用 **約 170 MB** 的記憶體，連續執行超過 17 小時、處理 100 多個討論串後仍維持穩定。
- ren server 使用 **約 110 MB** 的記憶體，每個已關閉的討論串佔用 **0 MB**。
- 閒置時，Mac App 和 ren server 的 CPU 使用率合計 **低於 1%**。

## 快速上手

請先在主機上安裝至少一款 ren 支援的程式開發 CLI 並登入。若你的 Mac 搭載 Apple 晶片，可以直接用 [Mac App](#mac) 設定 ren server，不需要安裝 Node 或 npm。

從命令列安裝需要 **macOS 或 Linux**（Windows 請使用 WSL2）以及 **Node 22.18 以上版本**。

```sh
npm install --global renhq
ren up
```

讓終端機保持開啟，然後前往 <http://127.0.0.1:5173>。在 macOS 上，如果想讓 ren server 在背景執行，可以將 `ren up` 換成 `ren service install`。

如果 npm 12 警告已封鎖 `node-pty` 和 `esbuild` 的安裝指令碼，在 macOS 和 Linux 上可以忽略這則警告。這兩個套件都附有預先編譯好的二進位檔。

若要從 Git 儲存庫複製原始碼並執行，還需要 **pnpm**。

```sh
git clone https://github.com/renhq-dev/ren.git && cd ren
pnpm install
pnpm run up
```

ren server 預設會監聽 `127.0.0.1:6768`，並將討論串資料儲存在 `~/.local/state/ren/daemon`。[安裝與設定指南](docs/SETUP.md)說明了如何在 macOS 和 Linux 上設定背景服務、更新 ren、調整偏好設定與環境變數，以及如何與 Paseo 同時執行。

## 用戶端

### Mac

透過 Homebrew 安裝 `ren.app`，或執行 `pnpm run deploy:app` 自行從原始碼建置。

```sh
brew install --cask renhq-dev/tap/ren
```

在搭載 Apple 晶片的 Mac 上，開啟 ren 並選擇 **使用這台 Mac**，即可交由 ren 設定及管理主機。結束 App 後，ren server 仍會繼續執行。

### iPhone 與 iPad

<p align="center">
  <img src="docs/assets/hero-ipad.webp" alt="iPad 上的 ren，同時顯示討論串與左右兩側的邊欄" width="68%" />
  &nbsp;
  <img src="docs/assets/hero-iphone.webp" alt="iPhone 上的 ren，顯示討論串與訊息輸入欄" width="25%" />
</p>

加入 [TestFlight 公開測試](https://testflight.apple.com/join/aHVaThwA)，或使用 Safari。在主機上開啟 `設定 > 主機 > 遠端存取`，啟用 [Tailscale](https://tailscale.com) 的 HTTPS 連線，再用 iPhone 或 iPad 掃描 QR 碼。在 Safari 中選擇 **分享 > 加入主畫面**，就能從主畫面開啟 ren。如需從原始碼建置，請參閱[發行指南](docs/RELEASING.md)。

### 瀏覽器

在主機上開啟 <http://127.0.0.1:5173>，或在其他裝置上前往主機的 Tailscale HTTPS 網址。在 Mac 上也可以透過 Chrome 安裝 ren，或在 Safari 中選擇 **檔案 > 加入 Dock**。

## 設計理念

為了讓你專心閱讀討論串、指引接下來的工作方向，ren 刻意省略了幾項功能。

- **沒有外掛模組介面。** ren 沒有提供這類外掛模組所需的 IDE 介面。
- **Git 和提取要求僅供檢視。** 你可以查看尚未提交的變更、分支差異和提交紀錄。若要提交、拉取、推送、合併或留下審查意見，可以使用終端機、程式碼託管平台，或交給討論串處理。
- **沒有檔案編輯器或 `ren.json` 指令碼。** 在右側邊欄預覽檔案，在內建終端機中執行耗時較長的指令。
- **沒有獨立的提示大綱欄。** 使用 `⌘F` 和跳轉按鈕，就能在長篇討論串中找到想看的內容。
- **沒有即時語音對話或系統通知。** 聽寫的文字會出現在訊息輸入欄。從側邊欄就能看出哪些討論串已完成、哪些正在等你回覆。

## 開發

ren 採用 SolidJS、TypeScript、Vite 和 Tauri 開發。

```sh
pnpm run dev     # live Vite dev server on :5174
pnpm run start   # serve the deployed build on :5173
pnpm run check   # typecheck, lint, unit tests, and accessibility checks
pnpm run build   # production build + bundle-size check
```

請先閱讀 [CONTRIBUTING.md](CONTRIBUTING.md)。另請參閱[安裝與設定](docs/SETUP.md)、[架構](docs/ARCHITECTURE.md)、[設計系統](docs/DESIGN_SYSTEM.md)、[發行指南](docs/RELEASING.md)和 [AGENTS.md](AGENTS.md)。

## 致謝

ren 的常駐程式、用戶端 SDK、通訊協定和 CLI 源自 [Paseo](https://github.com/getpaseo/paseo)，由 ren 在 `packages/daemon/` 中獨立維護。感謝 Paseo 團隊與社群為多種執行器協同運作奠定基礎。

Copyright (c) 2025-present Mohamed Boudra and Paseo contributors. 依 [Apache License 2.0](packages/daemon/LICENSE) 授權。著作權歸屬請見 [NOTICE](NOTICE)，與上游的差異請見 [packages/daemon/UPSTREAM.md](packages/daemon/UPSTREAM.md)。
