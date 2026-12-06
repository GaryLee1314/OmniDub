# OmniDub

> **全场景实时音视频 AI 同声传译与双语字幕工作台** · 基于 **Gemini 4 Live Translate**、**FastAPI**、**Web Audio API** 与 **Windows WASAPI Loopback** 构建。

Real-time AI speech-to-speech dubbing & bilingual subtitle workstation powered by Gemini 4 Live Translate. Supports web tabs, Windows system audio loopback, local media files & mic.

![Python](https://img.shields.io/badge/Python-3.12%2B-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.165%2B-009688?logo=fastapi&logoColor=white)
![Model](https://img.shields.io/badge/Gemini-4%20Live%20Translate-4285F4?logo=google&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-green)

![OmniDub 实时同传工作台界面预览](docs/preview.png)

---

## 核心特性

- **四大全场景音视频输入**
  - **网页 / 屏幕音频**：基于浏览器 `getDisplayMedia` 直接捕获任意网页标签页（YouTube、B 站、Netflix、Twitch、网课等）、应用窗口或整个屏幕的系统音频，无需额外虚拟声卡。
  - **Windows 系统全局内录**：基于 `PyAudioWPatch` + `NumPy` 直接采集本机 WASAPI Loopback 回环音频，覆盖本地播放器（PotPlayer / VLC）、线上会议（Zoom / Teams）、语音通话与游戏声音；内置「系统内录防回声静音保护」。
  - **本地音视频直拖播放**：支持直接将 `.mp4` / `.mkv` / `.webm` / `.mp3` / `.wav` / `.m4a` 文件拖入左侧舞台，边播放边实时生成双语字幕与配音；配有独立「原声监听」滑块（支持降至 `0%` 纯听 AI 配音而不影响识别）。
  - **麦克风实时拾音**：支持外接或内置麦克风现场对话同传。
- **低延迟流式音频引擎**
  - 前端使用独立线程 `AudioWorklet` 将采集音频实时线性重采样为 `16kHz 16-bit` 单声道 PCM 推流，同时搭载可调输入增益与动态限幅压缩器（`DynamicsCompressorNode`）。
  - 后端双向代理 Google Live API（默认 `gemini-4-live-translate`，支持切换 `gemini-3.5-live-translate-preview`），实时回传双语流式转录与 `24kHz PCM` 同传语音并无缝队列播报。
- **长时会话稳态保护**
  - 启用 `ContextWindowCompressionConfig` 滑动窗口压缩，突破长视频连续语音流上下文限制。
  - 将本地音频环形缓冲队列与上游 Gemini WebSocket 解耦，开启 `SessionResumptionConfig`，在网络波动导致 `1006 / 1011` 或 `go_away` 时自动携带句柄无感重连。
- **中英文双语界面与语种热切换**
  - **界面语言切换（`中 / EN`）**：支持全界面在中文与 English 之间一键无刷新切换并自动记忆偏好。
  - **同传语种快切（`中⇄英`）**：一键在 `cmn-CN` 与 `en-US` 间切换目标翻译语言（支持同传运行中不断流热重连应用，也支持切换日/韩/西/法/德等多语言）。
- **专为录屏与生产力设计**
  - 深色单屏左右分栏：左侧同框展示视频画面与电影级底部悬浮双语字幕，右侧实时呈现响应延迟、语种流向、字数统计与逐段双语卡片流，支持一键导出双语 `.txt` 记录。

---

## 项目结构

```text
OmniDub/
├── app.py                  # FastAPI 主服务、Gemini Live WebSocket 双向代理与断点续传调度
├── system_audio.py         # Windows WASAPI Loopback 设备枚举与 NumPy 16kHz 向量化重采样
├── static/
│   ├── index.html          # 单屏实时同传工作台页面
│   ├── style.css           # 深色主题与录屏友好型布局样式
│   ├── i18n.js             # 中英文双语界面字典与持久化切换逻辑
│   ├── app.js              # 多源音频采集、24kHz 队列播放、字幕渲染与热重连逻辑
│   └── pcm-worklet.js      # 独立音频线程 16kHz PCM 重采样与 RMS 电平处理器
├── docs/
│   ├── preview.png         # 工作台中文界面预览图
│   └── preview-en.png      # 工作台英文界面预览图
├── pyproject.toml          # uv 依赖与项目元数据
├── uv.lock
├── LICENSE                 # MIT License
└── README.md
```

---

## 快速开始

### 环境准备

- **Python**: `>= 3.12`
- **包管理器**: 推荐使用 [uv](https://docs.astral.sh/uv/)
- **API Key**: 有效的 Google Gemini API 密钥（`GEMINI_API_KEY`）

### 1. 克隆并安装依赖

```bash
git clone https://github.com/GaryLee1314/OmniDub.git
cd OmniDub
uv sync
```

### 2. 配置密钥并启动服务

**Windows PowerShell：**

```powershell
$env:GEMINI_API_KEY = "你的_GEMINI_API_KEY"
uv run uvicorn app:app --host 127.0.0.1 --port 8788
```

**macOS / Linux：**

```bash
export GEMINI_API_KEY="你的_GEMINI_API_KEY"
uv run uvicorn app:app --host 127.0.0.1 --port 8788
```

> 也可以不预先设置环境变量，启动后直接在页面右上角 **「设置」** 抽屉中填入自定义 API Key。

### 3. 打开工作台

在 Chrome / Edge 浏览器中访问：

```text
http://127.0.0.1:8788/
```

---

## 使用建议（防回声与清晰度）

- **网页捕获（如 YouTube / B 站）**：请保持原标签页处于**未静音状态**，并在视频播放器内部把音量条调低到 `20%–30%`（如果直接右键浏览器“静音标签页”，浏览器共享 API 会抓不到音频）；配合工作台左下角 `2.0x–3.0x` **AI 增益**即可既保留轻微原声底噪，又让同传声音清晰突出。
- **系统全局内录（Windows）**：如系统默认扬声器与当前浏览器共用同一个播放设备，建议保持设置中的 **「系统内录自动静音同传防回声」** 为开启状态；如需同时听到配音，可将输出切分到第二台音频设备或副耳机后再取消勾选。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
