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
  <strong>코딩 에이전트를 위한 깔끔하고 빠른 작업 공간.</strong><br />
  로컬 우선 앱 하나에서 30개 이상의 하네스와 여러 계정, 원격 호스트를 함께 사용하세요. 강력한 도구는 필요할 때 바로 꺼내 쓰고, 평소에는 화면을 깔끔하게 유지할 수 있습니다.
</p>

<p align="center">
  <a href="https://renhq.dev">renhq.dev</a> &nbsp;&nbsp;
  <a href="#빠른-시작">빠른 시작</a> &nbsp;&nbsp;
  <a href="#앱">앱</a> &nbsp;&nbsp;
  <a href="#설계-철학">설계 철학</a> &nbsp;&nbsp;
  <a href="#감사의-글">감사의 글</a>
</p>

<p align="center">
  <img src="docs/assets/hero-desktop.webp" alt="Mac용 ren에서 스레드 목록과 오른쪽 사이드바 사이에 열린 스레드" width="100%" />
</p>

## 주요 기능

- **쓰던 하네스와 계정을 그대로.** Antigravity, Codex, DeepSeek, Grok Build, OpenCode, Pi, Cursor, GitHub Copilot, Amp, Claude Code를 나란히 실행하세요. 30개 이상의 ACP 하네스 중에서 선택하고 계정별로 설정을 분리할 수 있습니다. 구독 한도에 도달하면 이 기능을 지원하는 하네스에서 API 키로 전환해 작업을 이어 가세요.
- **모든 호스트를 하나의 사이드바에서.** 원격 Linux 호스트나 다른 Mac에 연결해 호스트별로 스레드를 살펴보고, 터미널을 열고, 코드 변경 사항과 사용량을 확인하세요. 각 호스트의 ren server가 기존 CLI 로그인 정보를 사용하므로 별도의 ren 계정은 필요 없습니다.
- **시각 자료와 미리 보기.** 답변 안에서 HTML과 SVG 차트를 보거나 인터랙티브 프로토타입을 직접 사용해 보세요. 미리 보기로 현재 스레드를 벗어나지 않고도 연결된 스레드를 읽을 수 있습니다.
- **풀 리퀘스트 변경 사항 구독.** GitHub 검사 완료, 새 리뷰, 충돌 발생, 풀 리퀘스트 병합 등의 소식이 들어오면 스레드가 하던 작업을 이어 갈 수 있습니다.
- **서브에이전트, 워크플로, 스웜.** 개별 작업은 서브에이전트에 맡기세요. 내장 QuickJS 워크플로에서는 JavaScript를 재사용하고 구조화된 판정 결과를 받을 수 있습니다. 스웜에서는 동료 스레드들이 워크트리를 공유하고 하나의 보드에서 작업을 조율합니다.
- **Gemini Live로 받아쓰기.** 코드 식별자, 파일 경로, 기술 용어를 실시간으로 받아쓸 때는 ren에서 Gemini Live가 가장 정확합니다. [무료 Gemini API 키](https://aistudio.google.com/apikey)로 넉넉한 무료 한도를 이용하거나 호스트에서 오프라인으로 음성을 텍스트로 변환하세요. Mac에서는 `⌥Space`를 누르고 iPhone이나 iPad에서는 마이크를 탭하세요.

### 성능과 리소스 사용량

ren은 스크롤하거나 패널을 전환할 때, 답변이 실시간으로 표시될 때도 120 fps를 목표로 합니다. Apple Silicon(arm64) Mac에서 측정한 결과입니다.

- 서명된 macOS용 DMG는 **8.6 MB**이며 설치 후에는 **20 MB**를 차지합니다.
- Mac 앱의 메모리 사용량은 17시간 이상 100개가 넘는 스레드를 다루는 동안에도 **약 250 MB**로 일정하게 유지됐습니다.
- ren server의 메모리 사용량은 **약 110 MB**이며 닫힌 스레드당 **0 MB**입니다.
- 유휴 상태에서 Mac 앱과 ren server의 CPU 사용률은 합쳐서 **1% 미만**입니다.

## 빠른 시작

먼저 호스트에 ren이 지원하는 코딩 CLI를 하나 이상 설치하고 로그인하세요. Apple Silicon Mac에서는 Node나 npm 없이 [Mac 앱](#mac)에서 바로 ren server를 설정할 수 있습니다.

명령줄에서 설치하려면 **macOS 또는 Linux**(Windows에서는 WSL2)와 **Node 22.18 이상**이 필요합니다.

```sh
npm install --global renhq
ren up
```

터미널을 열어 둔 채 <http://127.0.0.1:5173>에 접속하세요. macOS에서 ren server를 백그라운드로 실행하려면 `ren up` 대신 `ren service install`을 사용하세요.

npm 12에서 `node-pty`와 `esbuild`의 설치 스크립트를 차단했다는 경고가 표시되더라도 macOS와 Linux에서는 무시해도 됩니다. 두 패키지 모두 미리 빌드한 바이너리를 제공합니다.

Git 저장소를 복제해 실행하려면 **pnpm**도 필요합니다.

```sh
git clone https://github.com/renhq-dev/ren.git && cd ren
pnpm install
pnpm run up
```

기본적으로 ren server는 `127.0.0.1:6768`에서 연결을 받고 스레드 데이터를 `~/.local/state/ren/daemon`에 저장합니다. macOS와 Linux의 백그라운드 서비스, 업데이트, 설정, 환경 변수, Paseo와 함께 실행하는 방법은 [설치 가이드](docs/SETUP.md)를 참고하세요.

## 앱

### Mac

Homebrew로 `ren.app`을 설치하거나 `pnpm run deploy:app`으로 소스에서 직접 빌드하세요.

```sh
brew install --cask renhq-dev/tap/ren
```

Apple Silicon Mac에서 ren을 열고 **이 Mac 사용**을 선택하면 ren이 호스트를 설정하고 관리합니다. 앱을 종료해도 ren server는 계속 실행됩니다.

### iPhone 및 iPad

<p align="center">
  <img src="docs/assets/hero-ipad.webp" alt="스레드와 양쪽 사이드바가 함께 보이는 iPad용 ren" width="68%" />
  &nbsp;
  <img src="docs/assets/hero-iphone.webp" alt="스레드와 메시지 입력창이 보이는 iPhone용 ren" width="25%" />
</p>

[TestFlight 공개 베타](https://testflight.apple.com/join/aHVaThwA)에 참여하거나 Safari를 사용하세요. 호스트에서 `설정 > 호스트 > 원격 액세스`를 열고 [Tailscale](https://tailscale.com)을 통한 HTTPS 연결을 켠 다음 iPhone이나 iPad로 QR 코드를 스캔하세요. Safari에서 **공유 > 홈 화면에 추가**를 선택하면 홈 화면에서 바로 ren을 열 수 있습니다. 소스에서 빌드하는 방법은 [릴리스 가이드](docs/RELEASING.md)를 참고하세요.

### 브라우저

호스트에서는 <http://127.0.0.1:5173>을 열고, 다른 기기에서는 호스트의 Tailscale HTTPS URL로 접속하세요. Mac에서는 Chrome으로 ren을 설치하거나 Safari에서 **파일 > Dock에 추가**를 선택할 수도 있습니다.

## 설계 철학

스레드를 읽고 다음 작업의 방향을 정하는 데 집중할 수 있도록 ren에서 몇 가지 기능을 의도적으로 뺐습니다.

- **플러그인 UI가 없습니다.** 플러그인이 확장하는 IDE 화면이 ren에는 없습니다.
- **Git과 풀 리퀘스트는 읽기 전용입니다.** 커밋하지 않은 변경 사항, 브랜치 간 차이, 커밋 내역을 확인할 수 있습니다. 커밋, 풀, 푸시, 병합, 리뷰 댓글 작성은 터미널이나 Git 호스팅 서비스에서 직접 하거나 스레드에 맡기세요.
- **파일 편집기와 `ren.json` 스크립트가 없습니다.** 오른쪽 사이드바에서 파일을 미리 보고, 오래 걸리는 명령어는 내장 터미널에서 실행하세요.
- **프롬프트 목록을 별도로 표시하지 않습니다.** 긴 스레드에서도 `⌘F`와 이동 버튼으로 원하는 부분을 찾을 수 있습니다.
- **실시간 음성 대화와 시스템 알림이 없습니다.** 받아쓴 내용은 메시지 입력창에 표시됩니다. 작업을 마쳤거나 입력을 기다리는 스레드는 사이드바에서 확인할 수 있습니다.

## 개발

ren은 SolidJS, TypeScript, Vite, Tauri로 만들었습니다.

```sh
pnpm run dev     # live Vite dev server on :5174
pnpm run start   # serve the deployed build on :5173
pnpm run check   # typecheck, lint, unit tests, and accessibility checks
pnpm run build   # production build + bundle-size check
```

먼저 [CONTRIBUTING.md](CONTRIBUTING.md)를 읽어 보세요. [설치](docs/SETUP.md), [아키텍처](docs/ARCHITECTURE.md), [디자인 시스템](docs/DESIGN_SYSTEM.md), [릴리스](docs/RELEASING.md), [AGENTS.md](AGENTS.md)도 참고하세요.

## 감사의 글

ren의 데몬, 클라이언트 SDK, 프로토콜, CLI는 [Paseo](https://github.com/getpaseo/paseo)를 포크해 `packages/daemon/`에서 유지 관리합니다. 여러 하네스를 함께 사용할 수 있는 기반을 마련해 준 Paseo 팀과 커뮤니티에 감사드립니다.

Copyright (c) 2025-present Mohamed Boudra and Paseo contributors. [Apache License 2.0](packages/daemon/LICENSE)에 따라 배포됩니다. 저작권 표기는 [NOTICE](NOTICE)를, 원본과의 차이점은 [packages/daemon/UPSTREAM.md](packages/daemon/UPSTREAM.md)를 참고하세요.
