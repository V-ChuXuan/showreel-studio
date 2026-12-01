import { TestRun } from '../types';

export type StepKey = 'brief' | 'scene' | 'audio' | 'editor' | 'render_mp4' | 'qa';
export type DerivedRunPhase = 'idle' | 'generating' | 'ready' | 'exporting' | 'done' | 'failed';
export type Step2ViewMode =
  | 'empty'
  | 'generating'
  | 'failed_or_missing'
  | 'starting_editor'
  | 'editor_ready';

export const STEP_LABELS: Record<string, string> = {
  brief: '规划脚本',
  scene: '生成画面',
  audio: '合成音频',
  editor: '启动剪辑台',
  render_mp4: '导出 MP4',
  qa: '质量校验',
  system: '系统',
};

export const STEP_BUSY_TEXT: Record<string, string> = {
  brief: '正在分析文档并规划分镜脚本...',
  scene: '正在生成动效画面并渲染预览...',
  audio: '正在合成配音与背景音乐...',
  editor: '正在启动剪辑工作台...',
  render_mp4: '正在逐帧导出高清成片 MP4...',
  qa: '正在进行成片质量校验...',
};

export interface DerivedRunState {
  phase: DerivedRunPhase;
  activeStep: string | null;
  activeStepLabel: string;
  isGenerating: boolean;
  isExporting: boolean;
  isBusy: boolean;
  hasSource: boolean;
  hasVideo: boolean;
  canOpenEditor: boolean;
  canExport: boolean;
  targetPipelineStep: 2 | 3;
}

export function deriveRunState(run: TestRun | null | undefined, localBusyStep?: string): DerivedRunState {
  if (!run) {
    return {
      phase: 'idle',
      activeStep: null,
      activeStepLabel: '',
      isGenerating: false,
      isExporting: false,
      isBusy: false,
      hasSource: false,
      hasVideo: false,
      canOpenEditor: false,
      canExport: false,
      targetPipelineStep: 2,
    };
  }

  const m = run.artifacts.milestones;
  const hasSource = Boolean(m?.hasSource);
  const hasVideo = Boolean(m?.hasVideo);

  const activeStep =
    run.currentStep ||
    localBusyStep ||
    (run.status === 'running' || run.status === 'queued'
      ? 'brief'
      : run.status === 'exporting'
      ? 'render_mp4'
      : null);

  const isGenerating =
    run.status === 'running' ||
    run.status === 'queued' ||
    Boolean(activeStep && ['brief', 'scene', 'audio'].includes(activeStep));

  const isExporting =
    run.status === 'exporting' ||
    Boolean(activeStep && ['render_mp4', 'qa'].includes(activeStep));

  const isBusy = isGenerating || isExporting || activeStep === 'editor';

  let phase: DerivedRunPhase;
  if (isGenerating) phase = 'generating';
  else if (isExporting) phase = 'exporting';
  else if (run.status === 'failed') phase = 'failed';
  else if (run.status === 'done' || hasVideo) phase = 'done';
  else if (run.status === 'ready' || hasSource) phase = 'ready';
  else phase = 'idle';

  return {
    phase,
    activeStep,
    activeStepLabel: activeStep ? STEP_LABELS[activeStep] || activeStep : '',
    isGenerating,
    isExporting,
    isBusy,
    hasSource,
    hasVideo,
    canOpenEditor: !isGenerating && hasSource,
    canExport: !isBusy && hasSource,
    targetPipelineStep: isExporting || hasVideo ? 3 : 2,
  };
}

export function deriveStep2View(
  run: TestRun | null | undefined,
  runState: DerivedRunState,
  editorUrl: string | null
): Step2ViewMode {
  if (runState.isGenerating) return 'generating';
  if (!run) return 'empty';
  if (!runState.hasSource) return 'failed_or_missing';
  if (editorUrl) return 'editor_ready';
  return 'starting_editor';
}

export function deriveStepStatus(
  run: TestRun,
  stepKey: 'brief' | 'scene' | 'audio' | 'render_mp4' | 'qa',
  activeStep: string | null
): 'pending' | 'running' | 'done' | 'failed' {
  const rec = run.steps?.[stepKey];
  if (activeStep === stepKey || rec?.status === 'running') return 'running';
  if (rec?.status === 'done' || rec?.status === 'failed') return rec.status;
  const m = run.artifacts.milestones;
  const inferredDone =
    (stepKey === 'brief' && m.hasBrief) ||
    (stepKey === 'scene' && m.hasSource) ||
    (stepKey === 'audio' && Boolean(run.artifacts.files.finalAudio)) ||
    (stepKey === 'render_mp4' && m.hasVideo) ||
    (stepKey === 'qa' && m.hasQa);
  return inferredDone ? 'done' : 'pending';
}

export function formatDurationMs(ms?: number) {
  if (!ms || ms <= 0) return '—';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return `${m}m ${String(rem).padStart(2, '0')}s`;
}

export function formatVideoDuration(sec?: number) {
  if (!sec || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatEtaSec(sec: number) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  if (sec < 60) return `约 ${Math.max(1, Math.round(sec))} 秒`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s > 0 ? `约 ${m} 分 ${s} 秒` : `约 ${m} 分钟`;
}

export interface FriendlyProgress {
  percent: number;
  label: string;
  etaText?: string;
}

export function parseExportProgress(
  lines: { step?: string; text: string }[],
  activeStep: string | null,
  startedAtIso?: string,
  nowMs: number = Date.now()
): FriendlyProgress {
  if (activeStep === 'qa') {
    return { percent: 96, label: '正在进行画质与音频最终检查…' };
  }

  let frameDone = 0;
  let frameTotal = 0;
  let phaseLabel = '正在准备高清渲染环境…';
  let percent = 5;
  let chapterTag = '';

  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i]?.text || '';
    if (!t) continue;
    if (!chapterTag) {
      const chMatch = t.match(/chapter\s+(ch\d+)/i);
      if (chMatch) chapterTag = `第 ${Number(chMatch[1].replace(/^ch/i, ''))} 章 · `;
    }
    if (/质检|inspect|技术质检/i.test(t)) {
      return { percent: 96, label: '正在进行画质与音频最终检查…' };
    }
    if (/烧录字幕|subtitle|ass|srt/i.test(t) && /ffmpeg|烧录|合成/i.test(t)) {
      return { percent: 92, label: '正在合成配音并烧录字幕…' };
    }
    if (/mux|合并音视频|正在封装|encoding mp4|out\/final\.mp4/i.test(t)) {
      return { percent: 90, label: '正在封装高清 MP4 成片…' };
    }
    const m = t.match(/(\d+)\s*\/\s*(\d+)\s*frames/i);
    if (m) {
      frameDone = Number(m[1]);
      frameTotal = Number(m[2]);
      break;
    }
  }

  if (frameTotal > 0 && frameDone >= 0) {
    const ratio = Math.min(1, frameDone / frameTotal);
    percent = Math.min(89, Math.max(8, Math.round(8 + ratio * 80)));
    phaseLabel = `${chapterTag}正在渲染高清画面 · ${Math.round(ratio * 100)}%`;

    let etaText: string | undefined;
    if (startedAtIso && ratio >= 0.05 && ratio < 0.99) {
      const startMs = new Date(startedAtIso).getTime();
      if (!Number.isNaN(startMs)) {
        const elapsedSec = Math.max(1, (nowMs - startMs) / 1000);
        const remainingSec = (elapsedSec / ratio) * (1 - ratio) + 6;
        etaText = `预计还剩 ${formatEtaSec(remainingSec)}`;
      }
    }
    return { percent, label: phaseLabel, etaText };
  }

  return { percent, label: phaseLabel };
}

export function summarizeGenerationProgress(
  run: TestRun,
  activeStep: string | null,
  lines: { step?: string; text: string }[]
): FriendlyProgress {
  const stepOrder = run.ttsModelId
    ? (['brief', 'audio', 'scene'] as const)
    : (['brief', 'scene', 'audio'] as const);

  let doneCount = 0;
  for (const key of stepOrder) {
    if (deriveStepStatus(run, key, activeStep) === 'done') doneCount++;
  }

  // Smooth base percent from completed steps + active step sub-progress
  const stepSpan = 90 / stepOrder.length;
  let percent = Math.min(92, Math.round(6 + doneCount * stepSpan + stepSpan * 0.35));
  let label = (activeStep && STEP_BUSY_TEXT[activeStep]) || '正在后台制作视频…';

  // Scan recent lines for friendly human-readable milestones
  const recent = lines.slice(-15).reverse();
  for (const line of recent) {
    const t = line.text || '';
    if (!t) continue;

    if (/自动修复|修复画面|repair/i.test(t)) {
      label = '发现一处排版细节，正在自动优化画面…';
      percent = Math.max(percent, 86);
      break;
    }
    if (/视觉审片|审片|静帧|still|sheet\.png/i.test(t)) {
      label = '正在自动检查画面排版与字幕安全区…';
      percent = Math.max(percent, 80);
      break;
    }
    if (/文字框景|运动冻结|text-check/i.test(t)) {
      label = '正在核查文字清晰度与画面流畅度…';
      percent = Math.max(percent, 88);
      break;
    }
    const segMatch = t.match(/(?:第\s*)?(\d+)\s*\/\s*(\d+)\s*(?:段|句|条)/);
    if (segMatch && /配音|tts|音频|合成/i.test(t)) {
      label = `正在合成 AI 配音（第 ${segMatch[1]}/${segMatch[2]} 段）…`;
      break;
    }
    if (/字幕|subtitle|srt/i.test(t)) {
      label = '正在生成并对齐字幕时间轴…';
      break;
    }
    if (/混音|配乐|bgm|score/i.test(t)) {
      label = '正在合成背景音乐并平衡人声音量…';
      break;
    }
    if (/模型思考中/.test(t)) {
      label =
        activeStep === 'scene'
          ? 'AI 正在构思镜头编排与动效节奏，请稍候…'
          : 'AI 正在通读文档并提炼核心结构…';
      break;
    }
    if (/流式|已生成|已接收/.test(t)) {
      label =
        activeStep === 'scene'
          ? 'AI 正在绘制动态画面与转场，即将完成…'
          : 'AI 正在撰写分镜脚本与解说词…';
      break;
    }
  }

  return { percent: Math.min(94, Math.max(6, percent)), label };
}
