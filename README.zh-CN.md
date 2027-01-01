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
  <strong>为编程智能体打造的工作区，简洁、轻快。</strong><br />
  一款本地优先的应用，集成 30 多种运行器，支持多账号和远程主机。需要时，强大的工具触手可及。用不到时，界面依然清爽。
</p>

<p align="center">
  <a href="https://renhq.dev">renhq.dev</a> &nbsp;&nbsp;
  <a href="#快速开始">快速开始</a> &nbsp;&nbsp;
  <a href="#客户端">客户端</a> &nbsp;&nbsp;
  <a href="#设计理念">设计理念</a> &nbsp;&nbsp;
  <a href="#致谢">致谢</a>
</p>

<p align="center">
  <img src="docs/assets/hero-desktop.webp" alt="Mac 上的 ren，当前线程显示在线程列表和右侧边栏之间" width="100%" />
</p>

## 功能亮点

- **熟悉的运行器和账号。** 并行使用 Antigravity、Codex、DeepSeek、Grok Build、OpenCode、Pi、Cursor、GitHub Copilot、Amp 和 Claude Code。你可以从 30 多种 ACP 运行器中选择，各个账号的配置互不影响。订阅额度用完后，支持此功能的运行器还可以切换到 API 密钥继续工作。
- **在同一个侧边栏管理所有主机。** 连上远程 Linux 主机或另一台 Mac，随时跟进各台主机上的线程、打开终端、查看代码差异和用量。每台主机上的 ren server 都沿用已有的 CLI 登录信息，无需注册 ren 账号。
- **内嵌可视化图表和快速预览。** 直接在回复里查看 HTML 和 SVG 图表，试用交互原型，或通过快速预览阅读链接指向的线程，无需离开当前线程。
- **订阅拉取请求的动态。** GitHub 检查完成、收到评审意见、出现冲突或拉取请求合并时，线程都能自动恢复工作。
- **子代理、工作流和集群。** 把单项任务交给子代理，或用内置的 QuickJS 工作流复用 JavaScript 脚本，获取结构化的判定结果。在集群中，各成员彼此对等，共享同一个工作树，通过同一块看板协调分工。
- **用 Gemini Live 听写。** 听写代码标识符、文件路径和技术术语时，Gemini Live 是 ren 中准确率最高的实时听写引擎。申请[免费的 Gemini API 密钥](https://aistudio.google.com/apikey)即可享用充足的免费额度，也可以直接在主机上离线转写。在 Mac 上按 `⌥Space`，在 iPhone 或 iPad 上轻点麦克风即可。

### 性能与资源占用

无论是滚动页面、切换窗格，还是逐字显示回复，ren 的目标都是保持 120 fps。以下数据实测于搭载 Apple 芯片的 Mac（arm64）。

- 已签名的 macOS 版 DMG 为 **8.6 MB**，安装后占用 **20 MB**。
- Mac 应用占用内存 **约 170 MB**，连续运行 17 个多小时、处理 100 多个线程后仍保持稳定。
- ren server 占用内存 **约 110 MB**，每个已关闭的线程占用 **0 MB**。
- 空闲时，Mac 应用和 ren server 的 CPU 总占用率 **低于 1%**。

## 快速开始

先在主机上安装至少一款受支持的编程 CLI 并登录。如果你的 Mac 搭载 Apple 芯片，可以直接用 [Mac 应用](#mac)设置 ren server，无需安装 Node 或 npm。

从命令行安装需要 **macOS 或 Linux**（Windows 上使用 WSL2）和 **Node 22.18 或更高版本**。

```sh
npm install --global renhq
ren up
```

保持终端开启，访问 <http://127.0.0.1:5173>。在 macOS 上，如果想让 ren server 在后台运行，可以把 `ren up` 换成 `ren service install`。

如果 npm 12 提示已阻止 `node-pty` 和 `esbuild` 的安装脚本，在 macOS 和 Linux 上可以忽略这条警告。这两个包都附带预编译的二进制文件。

如果要从 Git 仓库克隆源码并运行，还需要 **pnpm**。

```sh
git clone https://github.com/renhq-dev/ren.git && cd ren
pnpm install
pnpm run up
```

ren server 默认监听 `127.0.0.1:6768`，线程数据保存在 `~/.local/state/ren/daemon`。[安装与配置指南](docs/SETUP.md)介绍了如何在 macOS 和 Linux 上配置后台服务、更新 ren、调整设置、配置环境变量，以及如何与 Paseo 同时运行。

## 客户端

### Mac

通过 Homebrew 安装 `ren.app`，或运行 `pnpm run deploy:app` 从源码构建。

```sh
brew install --cask renhq-dev/tap/ren
```

在搭载 Apple 芯片的 Mac 上，打开 ren，选择 **使用这台 Mac**，即可由 ren 设置和管理主机。退出应用后，ren server 仍会继续运行。

### iPhone 和 iPad

<p align="center">
  <img src="docs/assets/hero-ipad.webp" alt="iPad 上的 ren，同时显示线程和左右侧边栏" width="68%" />
  &nbsp;
  <img src="docs/assets/hero-iphone.webp" alt="iPhone 上的 ren，显示线程和消息输入框" width="25%" />
</p>

加入 [TestFlight 公开测试](https://testflight.apple.com/join/aHVaThwA)，或使用 Safari。在主机上打开 `设置 > 主机 > 远程访问`，启用 [Tailscale](https://tailscale.com) 的 HTTPS 访问，再用 iPhone 或 iPad 扫描二维码。在 Safari 中选择 **共享 > 添加到主屏幕**，即可从主屏幕打开 ren。如需从源码构建，请参阅[发布指南](docs/RELEASING.md)。

### 浏览器

在主机上打开 <http://127.0.0.1:5173>，或在其他设备上访问主机的 Tailscale HTTPS 地址。在 Mac 上，还可以通过 Chrome 安装 ren，或在 Safari 中选择 **文件 > 添加到程序坞**。

## 设计理念

为了让你专心阅读线程、安排下一步工作，ren 有意省去了几项功能。

- **没有插件界面。** ren 没有提供这类插件所依赖的 IDE 界面。
- **Git 和拉取请求只供查看。** 你可以查看未提交的更改、分支差异和提交记录。要提交、拉取、推送、合并或发表评审意见，可以使用终端、代码托管平台，也可以交给线程处理。
- **没有文件编辑器或 `ren.json` 脚本。** 在右侧边栏预览文件，在内置终端中运行耗时较长的命令。
- **没有单独的提示大纲栏。** 用 `⌘F` 和跳转按钮就能在长线程里快速定位。
- **没有实时语音对话或系统通知。** 听写内容会填入消息输入框。在侧边栏就能看到哪些线程已完成，哪些正在等待你输入。

## 开发

ren 使用 SolidJS、TypeScript、Vite 和 Tauri 构建。

```sh
pnpm run dev     # live Vite dev server on :5174
pnpm run start   # serve the deployed build on :5173
pnpm run check   # typecheck, lint, unit tests, and accessibility checks
pnpm run build   # production build + bundle-size check
```

请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。另请参阅[安装与配置](docs/SETUP.md)、[架构](docs/ARCHITECTURE.md)、[设计系统](docs/DESIGN_SYSTEM.md)、[发布指南](docs/RELEASING.md)和 [AGENTS.md](AGENTS.md)。

## 致谢

ren 的守护进程、客户端 SDK、协议和 CLI 源自 [Paseo](https://github.com/getpaseo/paseo)，由 ren 在 `packages/daemon/` 下作为独立分支维护。感谢 Paseo 团队和社区为多种运行器协同工作打下了坚实的基础。

Copyright (c) 2025-present Mohamed Boudra and Paseo contributors. 采用 [Apache License 2.0](packages/daemon/LICENSE) 许可。版权归属详见 [NOTICE](NOTICE)，与上游的差异见 [packages/daemon/UPSTREAM.md](packages/daemon/UPSTREAM.md)。
