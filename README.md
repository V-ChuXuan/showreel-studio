# Showreel Studio · 文档转视频工作台

将 PDF / Word / Markdown / 纯文本一键编排为带配音、字幕、配乐与动态数据可视化的 1080P 讲解视频。内置在线剪辑台预览、局部定向微调、口播稿重配音、封面帧挑选以及 **16 项热插拔增强插件**（在不修改底层原版 `engine/motion-showreel/` skills 的前提下支持自由开关与 A/B 对比）。

## 核心特性

- **三步闭环工作台**：`创作内容` → `在线剪辑预览（支持局部微调画面 & 改口播重配音）` → `成片导出与播放（MP4 / SRT / WAV / TXT / 封面挑选）`。
- **热插拔增强架构（Zero-Invasion Plugins）**：
  - 底层原版 `engine/motion-showreel/` 保持 100% 原封不动；
  - 所有画质、节奏、去 AI 味、机构落款、长视频分章渲染与音频闪避能力均通过 `server/enhancements.mjs` 热插拔注册，全关时即为纯净原生基线；
  - 支持去 AI 味精致排版（`editorial_clean_cards`，禁用左竖线与纯黑白）、去 AI 味自然口播（`humanizer_zh_copy`）、机构落款角标（`brand_credit_signature`）、6–9 帧多模态视觉自检（`deep_visual_qa`）、长视频分章渲染（`chapter_long_form`）、人声闪避混音（`voice_ducking_mix`）等 16 项插件。
- **可选 MinerU 结构化文档解析插件**：默认内置本地 `pdf-parse` / `mammoth`，配置 `DOC_PARSE_PLUGIN=mineru` 后可热插拔接入 MinerU 网关，精准保留复杂表格与公式。
- **断点续跑与模型热切换**：支持 OpenAI 兼容网关、Anthropic、Google Gemini、Ollama 及多款 TTS/ASR 服务；单步失败后支持从断点继续复用已完成产物。

## 环境要求

- Node.js `>= 20`
- `ffmpeg` & `ffprobe`（已加入系统 `PATH`，或通过 `FFMPEG_BIN_DIR` 指定目录）
- Playwright Chromium（用于渲染 Canvas 动画帧，首次按需执行 `npx playwright install chromium`）

## 快速开始

```bash
# 1. 安装依赖
npm install

# 2. 复制环境变量模板（可选，用于配置 MinerU 或自定义端口）
cp .env.example .env

# 3. 启动引擎后端（默认 5189）
node server/index.mjs

# 4. 另开终端启动前端控制台（默认 5188）
npm run dev
```

启动后在浏览器访问 `http://127.0.0.1:5188/`：
1. 在左侧「模型配置」中填入你的语言模型（及可选 TTS 模型）Endpoint 与 API Key（仅保存在本机 `workspace-data/store.json`，已默认 gitignore）；
2. 在「环境检测」中确认 Playwright / FFmpeg 状态就绪；
3. 上传文档或粘贴正文，按需勾选增强插件，点击「开始制作」。

## 目录结构

```text
showreel-studio/
├── engine/motion-showreel/   # 原版 motion-showreel skill（保持只读基线）
├── server/
│   ├── index.mjs             # HTTP API & 状态机调度
│   ├── pipeline.mjs          # 环境检查、产物扫描、剪辑台进程管理
│   ├── runner.mjs            # LLM / TTS / 视觉审片 / 局部微调 / 分章导出执行器
│   ├── enhancements.mjs      # 16 项热插拔增强插件注册表
│   ├── doc-parser.mjs        # 本地文档解析 + 热插拔 MinerU 路由
│   └── plugins/
│       └── mineru-parser.mjs # 通用 MinerU HTTP 解析插件
├── src/                      # React + Vite + Tailwind 前端工作台
└── workspace-data/           # 运行期本地数据与产物（已 gitignore）
```

## 致谢

- 底层确定性 Canvas 渲染与音频合成脚本基于 `motion-showreel` skill 架构。
