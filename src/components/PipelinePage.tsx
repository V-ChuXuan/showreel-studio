import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bug,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Film,
  FolderOpen,
  Loader2,
  Mic,
  Monitor,
  Pencil,
  Plus,
  RotateCw,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  StopCircle,
  Subtitles,
  Upload,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import {
  AudioSource,
  ModelConfig,
  NarrationMode,
  Orientation,
  ReasoningEffort,
  RunTexts,
  Verdict,
} from '../types';
import { api } from '../api';
import { PipelineStep, useWorkbenchStore } from '../store/useWorkbenchStore';
import { Badge, Button, Input, Select, Textarea } from './ui/primitives';
import { cn } from '../lib/utils';
import { getVoicesForProvider } from '../lib/voices';
import {
  deriveRunState,
  deriveStep2View,
  deriveStepStatus,
  formatVideoDuration,
  parseExportProgress,
  summarizeGenerationProgress,
} from '../lib/runState';

const ENHANCEMENT_PRESETS: {
  id: string;
  label: string;
  desc: string;
  plugins: string[];
}[] = [
  {
    id: 'native',
    label: '原生默认',
    desc: '不叠加任何增强插件，保留原始生成体验，适合作为效果基准对比',
    plugins: [],
  },
  {
    id: 'concise',
    label: '精华速览（推荐）',
    desc: '提炼核心结论浓缩为约 2 分钟短视频，含音画高亮聚焦与人声自动闪避',
    plugins: [
      'concise_summary',
      'narration_sync_focus',
      'continuous_narrative',
      'pacing_variety',
      'voice_ducking_mix',
    ],
  },
  {
    id: 'deep',
    label: '深度长视频',
    desc: '适合 4–8 分钟完整讲解，含深度画面审片（6–9 帧）、分章渲染缓存与人声自动闪避',
    plugins: [
      'narration_sync_focus',
      'continuous_narrative',
      'pacing_variety',
      'deep_visual_qa',
      'chapter_long_form',
      'voice_ducking_mix',
    ],
  },
];

const VOICE_DEPENDENT_PLUGINS = new Set([
  'narration_sync_focus',
  'voice_ducking_mix',
  'asr_exact_timestamps',
]);

function samePluginSet(a: string[], b: string[]) {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((id) => setA.has(id));
}

const STEPS: { id: PipelineStep; label: string }[] = [
  { id: 1, label: '创作内容' },
  { id: 2, label: '剪辑预览' },
  { id: 3, label: '成片导出' },
];

const VERDICTS: { value: Verdict; label: string }[] = [
  { value: 'keep', label: '满意' },
  { value: 'backup', label: '稍后处理' },
  { value: 'drop', label: '需要修改' },
];

const RES_MAP: Record<Orientation, string> = {
  landscape: '1920x1080',
  portrait: '1080x1920',
  square: '1080x1080',
};

interface AttachedDoc {
  name: string;
  fileType: string;
  chars: number;
  pages?: number;
  text: string;
}

// Explicit discriminated union for Step 2 modals: makes dual-modal or submit-while-loading states impossible.
type Step2ModalState =
  | { kind: 'closed' }
  | { kind: 'refine'; prompt: string; phase: 'editing' | 'submitting' }
  | { kind: 'script'; draft: string; initialDraft: string; phase: 'loading' | 'editing' | 'saving' };

interface ModelChoice {
  key: string; // `${configId}::${modelId}`
  configId: string;
  modelId: string;
  provider: string;
  label: string;
}

function expandModelChoices(configs: ModelConfig[]): ModelChoice[] {
  const choices: ModelChoice[] = [];
  for (const cfg of configs) {
    const hasExposed = Array.isArray(cfg.exposedModels) && cfg.exposedModels.length > 0;
    const ids = hasExposed
      ? Array.from(new Set(cfg.exposedModels!.filter(Boolean)))
      : Array.from(new Set([cfg.modelId, ...(cfg.availableModels || [])].filter(Boolean)));
    const prefix = cfg.provider || cfg.name;
    for (const mid of ids) {
      const shortMid = mid.includes('/') ? mid.split('/').pop() || mid : mid;
      choices.push({
        key: `${cfg.id}::${mid}`,
        configId: cfg.id,
        modelId: mid,
        provider: prefix,
        label: `${prefix} · ${shortMid}`,
      });
    }
  }
  return choices;
}

function parseChoiceKey(key: string): { configId: string; modelId: string } | null {
  const idx = key.indexOf('::');
  if (idx < 0) return null;
  return { configId: key.slice(0, idx), modelId: key.slice(idx + 2) };
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

function formatElapsedSec(ms: number) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function PipelinePage() {
  const {
    state,
    pipelineStep,
    activeRunId,
    debugMode,
    busyMap,
    liveLines,
    creatorDraft,
    disabledEnhancements,
    setPipelineStep,
    setActiveRunId,
    setActiveNav,
    patchCreatorDraft,
    resetCreatorDraft,
    loadDraftFromRun,
    refreshState,
    execStep,
    runGenerationPipeline,
    runExportPipeline,
    runQa,
    ensureEditor,
    saveVerdict,
    pushToast,
  } = useWorkbenchStore();

  const genModels = useMemo(() => state.models.filter((m) => m.role === 'generation'), [state.models]);
  const ttsModels = useMemo(() => state.models.filter((m) => m.role === 'tts'), [state.models]);
  const asrModels = useMemo(() => state.models.filter((m) => m.role === 'asr'), [state.models]);

  const defaultGenModel = useMemo(
    () => genModels.find((m) => m.isActive) || genModels[0] || null,
    [genModels]
  );

  const defaultTtsModel = useMemo(
    () => ttsModels.find((m) => m.isActive) || ttsModels[0] || null,
    [ttsModels]
  );

  const genChoices = useMemo(() => expandModelChoices(genModels), [genModels]);

  const activeRun = useMemo(() => {
    if (activeRunId) return state.runs.find((r) => r.id === activeRunId) || null;
    if (pipelineStep === 1) return null;
    return state.runs[0] || null;
  }, [state.runs, activeRunId, pipelineStep]);

  // Step 1 Creator State (persisted in global store so switching sidebar menus never loses uploaded files)
  const {
    titleInput,
    content,
    attachedDoc,
    orientation,
    style,
    durationMode,
    customDuration,
    genChoiceKey,
    reasoningEffort,
    music,
    narration,
    subtitles,
    enhancements,
    narrationScript,
    ttsId,
    ttsVoice,
    asrId,
  } = creatorDraft;
  const setTitleInput = (v: string) => patchCreatorDraft({ titleInput: v });
  const setContent = (v: string) => patchCreatorDraft({ content: v });
  const setAttachedDoc = (v: AttachedDoc | null) => patchCreatorDraft({ attachedDoc: v });
  const setOrientation = (v: Orientation) => patchCreatorDraft({ orientation: v });
  const setStyle = (v: string) => patchCreatorDraft({ style: v });
  const setDurationMode = (v: 'auto' | 'custom') => patchCreatorDraft({ durationMode: v });
  const setCustomDuration = (v: string) => patchCreatorDraft({ customDuration: v });
  const setGenChoiceKey = (v: string) => patchCreatorDraft({ genChoiceKey: v });
  const setReasoningEffort = (v: ReasoningEffort) => patchCreatorDraft({ reasoningEffort: v });
  const setMusic = (v: AudioSource) => patchCreatorDraft({ music: v });
  const setNarration = (v: NarrationMode) => patchCreatorDraft({ narration: v });
  const setSubtitles = (v: boolean) => patchCreatorDraft({ subtitles: v });
  const setEnhancements = (v: string[]) => patchCreatorDraft({ enhancements: v });
  const setNarrationScript = (v: string) => patchCreatorDraft({ narrationScript: v });
  const setTtsId = (v: string) => patchCreatorDraft({ ttsId: v, ttsVoice: '' });
  const setTtsVoice = (v: string) => patchCreatorDraft({ ttsVoice: v });
  const [previewingVoice, setPreviewingVoice] = useState(false);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  const [parsingFile, setParsingFile] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sourceTab, setSourceTab] = useState<'file' | 'markdown'>(() =>
    attachedDoc || !content.trim() ? 'file' : 'markdown'
  );
  const [showCustomScript, setShowCustomScript] = useState(() => Boolean(narrationScript.trim()));
  const [confirmNewDraft, setConfirmNewDraft] = useState(false);
  const confirmNewTimerRef = useRef<number | null>(null);
  const [launching, setLaunching] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [step2Modal, setStep2Modal] = useState<Step2ModalState>({ kind: 'closed' });
  const [showLiveLog, setShowLiveLog] = useState(false);
  const [showDebugDrawer, setShowDebugDrawer] = useState(false);
  const [debugTab, setDebugTab] = useState<'brief' | 'narration' | 'timeline' | 'html' | 'prompt'>('brief');
  const [debugDraft, setDebugDraft] = useState('');
  const [debugTexts, setDebugTexts] = useState<RunTexts | null>(null);
  const [previewTexts, setPreviewTexts] = useState<RunTexts | null>(null);
  const [textsReloadKey, setTextsReloadKey] = useState(0);
  const [savingDebugFile, setSavingDebugFile] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [step3Renaming, setStep3Renaming] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const defaultGenKey = useMemo(() => {
    if (!defaultGenModel) return '';
    const exposed = defaultGenModel.exposedModels || [];
    const preferred =
      exposed.length > 0
        ? exposed.includes(defaultGenModel.modelId)
          ? defaultGenModel.modelId
          : exposed[0]
        : defaultGenModel.modelId;
    return `${defaultGenModel.id}::${preferred}`;
  }, [defaultGenModel]);
  const effectiveGenKey =
    genChoiceKey && genChoices.some((c) => c.key === genChoiceKey) ? genChoiceKey : defaultGenKey;
  const parsedGen = parseChoiceKey(effectiveGenKey);
  const effectiveGenConfig =
    genModels.find((m) => m.id === parsedGen?.configId) || defaultGenModel;
  const effectiveGenModelId = parsedGen?.modelId || effectiveGenConfig?.modelId || '';

  const effectiveTtsId = ttsId || defaultTtsModel?.id || '';
  const effectiveTts = ttsModels.find((m) => m.id === effectiveTtsId) || defaultTtsModel;
  const availableVoices = useMemo(
    () => (effectiveTts ? getVoicesForProvider(effectiveTts.provider, effectiveTts.endpoint) : []),
    [effectiveTts]
  );
  const effectiveVoice = ttsVoice || effectiveTts?.voice || availableVoices[0]?.id || '';

  const handlePreviewVoice = async () => {
    if (!effectiveTts || !effectiveVoice || previewingVoice) return;
    setPreviewingVoice(true);
    try {
      const res = await api.previewTts({
        endpoint: effectiveTts.endpoint,
        apiKey: effectiveTts.apiKey,
        apiKeyEnv: effectiveTts.apiKeyEnv,
        modelId: effectiveTts.modelId,
        voice: effectiveVoice,
        ttsStyle: effectiveTts.ttsStyle,
      });
      if (!res.ok || !res.audioBase64) {
        pushToast(res.message || '试听失败', 'error');
        return;
      }
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
      }
      const audio = new Audio(`data:${res.mime || 'audio/mpeg'};base64,${res.audioBase64}`);
      previewAudioRef.current = audio;
      await audio.play();
    } catch (err) {
      pushToast(`试听失败：${(err as Error).message}`, 'error');
    } finally {
      setPreviewingVoice(false);
    }
  };

  useEffect(() => {
    setNoteDraft(activeRun?.notes.feeling || '');
    setStep3Renaming(null);
  }, [activeRun?.id, activeRun?.notes.feeling]);

  useEffect(() => {
    if (narrationScript.trim()) setShowCustomScript(true);
  }, [narrationScript]);

  useEffect(() => {
    if (attachedDoc) setSourceTab('file');
  }, [attachedDoc]);

  useEffect(() => {
    return () => {
      if (confirmNewTimerRef.current !== null) {
        window.clearTimeout(confirmNewTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (step2Modal.kind === 'closed') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const locked =
        (step2Modal.kind === 'refine' && step2Modal.phase === 'submitting') ||
        (step2Modal.kind === 'script' && step2Modal.phase === 'saving');
      if (!locked) setStep2Modal({ kind: 'closed' });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [step2Modal]);

  // Debug panel reads full file contents on demand (the polled /api/state payload carries no file bodies)
  const debugBusyStep = activeRun ? activeRun.currentStep || busyMap[activeRun.id] : undefined;
  useEffect(() => {
    if (!showDebugDrawer || !activeRun) return;
    let cancelled = false;
    api
      .getRunTexts(activeRun.id)
      .then((res) => {
        if (!cancelled) setDebugTexts(res.texts);
      })
      .catch((err) => pushToast(`读取调试文件失败：${(err as Error).message}`, 'error'));
    return () => {
      cancelled = true;
    };
  }, [showDebugDrawer, activeRun?.id, debugBusyStep, textsReloadKey]);

  useEffect(() => {
    setDebugDraft(debugTexts?.[debugTab] ?? '');
  }, [debugTexts, debugTab]);

  // Auto-open embedded editor when entering Step 2 on a ready run (including history runs)
  const activeRunBusy = activeRun ? busyMap[activeRun.id] : undefined;
  useEffect(() => {
    if (pipelineStep !== 2 || !activeRun) return;
    if (activeRun.status === 'running' || activeRun.status === 'queued') return;
    if (!activeRun.artifacts.milestones.hasSource) return;
    if (!activeRun.artifacts.editorUrl && !activeRunBusy) {
      void ensureEditor(activeRun, false);
    }
  }, [
    pipelineStep,
    activeRun?.id,
    activeRun?.status,
    activeRun?.artifacts.milestones.hasSource,
    activeRun?.artifacts.editorUrl,
    activeRunBusy,
  ]);

  const handleLoadFile = async (file: File) => {
    setParsingFile(true);
    try {
      const base64 = await fileToBase64(file);
      const res = await api.parseFile({ fileName: file.name, base64 });
      if (!titleInput.trim()) {
        setTitleInput(res.fileName.replace(/\.[^.]+$/, ''));
      }
      setAttachedDoc({
        name: res.fileName,
        fileType: res.fileType,
        chars: res.chars,
        pages: res.pages,
        text: res.text,
      });
      pushToast(
        `已载入 ${res.fileName}（${res.pages ? `${res.pages} 页 · ` : ''}${res.chars} 字）`,
        'success'
      );
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setParsingFile(false);
    }
  };

  // One seamless product action: Input -> auto brief + scene + audio -> Step 2 Editor
  const handleStartCreation = async () => {
    const mergedContent = attachedDoc
      ? [
          content.trim() ? `【用户补充要求】\n${content.trim()}` : '',
          `【文档内容：${attachedDoc.name}】\n${attachedDoc.text}`,
        ]
          .filter(Boolean)
          .join('\n\n')
      : content.trim();

    if (!mergedContent) {
      pushToast('请上传文档或输入文字内容', 'error');
      return;
    }
    if (!effectiveGenConfig) {
      pushToast('请先在左侧「模型配置」添加一个生成模型', 'error');
      setActiveNav('models');
      return;
    }

    const finalDuration =
      durationMode === 'custom' && Number(customDuration) > 0 ? Number(customDuration) : 0;

    setLaunching(true);
    try {
      const title =
        titleInput.trim() ||
        attachedDoc?.name.replace(/\.[^.]+$/, '') ||
        content
          .split('\n')
          .map((l) => l.replace(/^[#\-\s]+/, '').trim())
          .find(Boolean)
          ?.slice(0, 26) ||
        '视频项目';

      const taskRes = await api.saveTask({
        name: title,
        inputContent: mergedContent,
        inputFileName: attachedDoc?.name || undefined,
        narrationScript: narration === 'tts' ? narrationScript.trim() : '',
        duration: finalDuration,
        orientation,
        resolution: RES_MAP[orientation],
        fps: 30,
        music,
        soundEffects: music,
        narration,
        subtitles: narration === 'tts' ? subtitles : false,
        enhancements: enhancements.filter(
          (id) => narration === 'tts' || !VOICE_DEPENDENT_PLUGINS.has(id)
        ),
        reasoningEffort,
        generationModelOverride: effectiveGenModelId || undefined,
        ttsVoiceOverride: narration === 'tts' && effectiveVoice ? effectiveVoice : undefined,
        style,
      });

      const batchRes = await api.createBatch({
        taskId: taskRes.task.id,
        generationModelIds: [effectiveGenConfig.id],
        ttsModelId: narration === 'tts' ? effectiveTtsId || undefined : undefined,
        asrModelId: narration === 'recording' ? asrId || undefined : undefined,
      });

      await refreshState();
      const created = (batchRes.runs as { id: string }[])?.[0];
      if (!created?.id) throw new Error('创建项目失败');

      setActiveRunId(created.id);
      setPipelineStep(2);
      setLaunching(false);

      // Run in global store so user can freely start parallel tasks without losing progress
      void runGenerationPipeline(created.id);
    } catch (err) {
      setLaunching(false);
      pushToast((err as Error).message, 'error');
    }
  };

  // Step 2 -> Export MP4 -> Step 3
  const handleExportVideo = () => {
    if (!activeRun) return;
    setPipelineStep(3);
    void runExportPipeline(activeRun.id);
  };

  const handleCancelActiveRun = async () => {
    if (!activeRun || cancelling) return;
    setCancelling(true);
    try {
      await api.cancelRun(activeRun.id);
      pushToast('已发送中止指令，正在安全停止当前步骤', 'success');
    } catch (err) {
      pushToast(`中止失败：${(err as Error).message}`, 'error');
    } finally {
      setCancelling(false);
    }
  };

  const isModalBusy =
    (step2Modal.kind === 'refine' && step2Modal.phase === 'submitting') ||
    (step2Modal.kind === 'script' && step2Modal.phase === 'saving');

  const handleSubmitRefine = async () => {
    if (!activeRun || step2Modal.kind !== 'refine' || step2Modal.phase !== 'editing') return;
    const prompt = step2Modal.prompt.trim();
    if (!prompt) return;
    setStep2Modal({ kind: 'refine', prompt: step2Modal.prompt, phase: 'submitting' });
    try {
      const res = await api.refineRun(activeRun.id, prompt);
      if (!res.ok) {
        pushToast(res.message || '画面微调失败', 'error');
        setStep2Modal({ kind: 'refine', prompt: step2Modal.prompt, phase: 'editing' });
        return;
      }
      setStep2Modal({ kind: 'closed' });
      await refreshState();
      pushToast('画面微调完成，正在刷新剪辑预览...', 'success');
      const freshRun = useWorkbenchStore
        .getState()
        .state.runs.find((item) => item.id === activeRun.id);
      if (freshRun) void ensureEditor(freshRun, false);
    } catch (err) {
      pushToast(`画面微调失败：${(err as Error).message}`, 'error');
      setStep2Modal({ kind: 'refine', prompt: step2Modal.prompt, phase: 'editing' });
    }
  };

  const handleOpenScriptModal = async () => {
    if (!activeRun) return;
    const targetRunId = activeRun.id;
    setStep2Modal({ kind: 'script', draft: '', initialDraft: '', phase: 'loading' });
    try {
      const res = await api.getRunTexts(targetRunId);
      if (useWorkbenchStore.getState().activeRunId !== targetRunId) return;
      const initial = res.texts.narration ?? '';
      setStep2Modal((cur) =>
        cur.kind === 'script'
          ? { kind: 'script', draft: initial, initialDraft: initial, phase: 'editing' }
          : cur
      );
    } catch (err) {
      if (useWorkbenchStore.getState().activeRunId !== targetRunId) return;
      pushToast(`读取口播稿失败：${(err as Error).message}`, 'error');
      setStep2Modal((cur) =>
        cur.kind === 'script'
          ? { kind: 'script', draft: '', initialDraft: '', phase: 'editing' }
          : cur
      );
    }
  };

  const handleSaveAndResyncNarration = async () => {
    if (!activeRun || step2Modal.kind !== 'script' || step2Modal.phase !== 'editing') return;
    const targetRunId = activeRun.id;
    const draftText = step2Modal.draft;
    const initialDraft = step2Modal.initialDraft;
    if (!draftText.trim() || draftText.trim() === initialDraft.trim()) return;
    setStep2Modal({ kind: 'script', draft: draftText, initialDraft, phase: 'saving' });
    try {
      await api.saveRunFile(targetRunId, 'narration-script.txt', draftText);
      setStep2Modal({ kind: 'closed' });
      pushToast('口播稿已保存，正在重新合成配音并对齐字幕...', 'success');
      const ok = await execStep(targetRunId, 'audio');
      await refreshState();
      if (ok) {
        const freshRun = useWorkbenchStore
          .getState()
          .state.runs.find((item) => item.id === targetRunId);
        if (freshRun) void ensureEditor(freshRun, false);
      }
    } catch (err) {
      pushToast(`重配音失败：${(err as Error).message}`, 'error');
      setStep2Modal({ kind: 'script', draft: draftText, initialDraft, phase: 'editing' });
    }
  };

  const runView = useMemo(
    () => deriveRunState(activeRun, activeRun ? busyMap[activeRun.id] : undefined),
    [activeRun, busyMap]
  );
  const busy = runView.activeStep || undefined;
  const isGenerating = runView.isGenerating;
  const isExporting = runView.isExporting;

  useEffect(() => {
    if (!isGenerating && !isExporting) return;
    setNowTick(Date.now());
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isGenerating, isExporting]);

  // Progressive preview while generating: show the narration/script as soon as brief finishes,
  // and the still-frame sheet as soon as scene finishes, so a wrong direction can be stopped early.
  const briefDoneAt =
    activeRun?.steps?.brief?.status === 'done' ? activeRun.steps.brief.endedAt : undefined;
  useEffect(() => {
    if (!activeRun || !briefDoneAt || !isGenerating) {
      setPreviewTexts(null);
      return;
    }
    let cancelled = false;
    api
      .getRunTexts(activeRun.id)
      .then((res) => {
        if (!cancelled) setPreviewTexts(res.texts);
      })
      .catch(() => {
        // Preview is optional; the main progress view keeps working without it
      });
    return () => {
      cancelled = true;
    };
  }, [activeRun?.id, briefDoneAt, isGenerating]);

  const sceneDoneAt =
    activeRun?.steps?.scene?.status === 'done' ? activeRun.steps.scene.endedAt : undefined;
  const sceneSheetUrl =
    activeRun && sceneDoneAt && activeRun.artifacts.files.qaImages.includes('qa/stills/sheet.png')
      ? `${api.fileUrl(activeRun.id, 'qa/stills/sheet.png')}&v=${encodeURIComponent(sceneDoneAt)}`
      : null;

  const runElapsedMs = useMemo(() => {
    if (!activeRun) return 0;
    const startIso = activeRun.steps?.brief?.startedAt || activeRun.createdAt;
    const startMs = new Date(startIso).getTime();
    if (Number.isNaN(startMs)) return 0;
    return Math.max(0, nowTick - startMs);
  }, [activeRun?.id, activeRun?.steps?.brief?.startedAt, activeRun?.createdAt, nowTick]);
  const runLiveLines = useMemo(
    () => liveLines.filter((l) => !l.runId || l.runId === activeRun?.id),
    [liveLines, activeRun?.id]
  );
  const m = activeRun?.artifacts.milestones;
  const f = activeRun?.artifacts.files;
  const editorUrl = activeRun ? activeRun.artifacts.editorUrl || null : null;
  const step2View = deriveStep2View(activeRun, runView, editorUrl);
  const videoUrl = activeRun && f && f.videos.length > 0 ? api.fileUrl(activeRun.id, f.videos[0]) : null;
  const srtUrl = activeRun && f?.subtitlesSrt ? api.fileUrl(activeRun.id, f.subtitlesSrt) : null;

  const isStepDone = (step: PipelineStep) => {
    if (!m) return false;
    if (step === 1) return m.hasInput;
    if (step === 2) return m.hasSource;
    if (step === 3) return m.hasVideo;
    return false;
  };

  const canAccessStep = (step: PipelineStep) => {
    if (step === pipelineStep) return true;
    if (busy) return false;
    // Once a project has entered editing/export, do not allow jumping back to Step 1 upload
    if (step === 1) return false;
    if (step === 2) return Boolean(activeRun && m?.hasSource);
    if (step === 3) return Boolean(activeRun && m?.hasVideo);
    return false;
  };

  const debugFileMap = {
    brief: 'brief.md',
    narration: 'narration-script.txt',
    timeline: 'timeline.js',
    html: 'index.html',
  } as const;
  const debugSavedValue = debugTexts?.[debugTab] ?? '';
  const isDebugDirty = debugTab !== 'prompt' && debugDraft !== debugSavedValue;

  const handleSaveDebugFile = async (afterAction?: 'scene' | 'audio' | 'refresh-editor') => {
    if (!activeRun || debugTab === 'prompt') return;
    const targetFile = debugFileMap[debugTab];
    setSavingDebugFile(true);
    try {
      await api.saveRunFile(activeRun.id, targetFile, debugDraft);
      setTextsReloadKey((k) => k + 1);
      await refreshState();
      if (afterAction === 'scene') {
        pushToast(`已保存 ${targetFile}，开始重跑画面`, 'success');
        void execStep(activeRun.id, 'scene');
      } else if (afterAction === 'audio') {
        pushToast(`已保存 ${targetFile}，开始重跑音频`, 'success');
        void execStep(activeRun.id, 'audio');
      } else if (afterAction === 'refresh-editor') {
        pushToast(`已保存 ${targetFile}，正在刷新剪辑台`, 'success');
      } else {
        pushToast(`已保存 ${targetFile}`, 'success');
      }
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setSavingDebugFile(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      {/* Clean 3-Step Product Progress Bar */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--bg)] px-6">
        <div className="flex items-center gap-2">
          {STEPS.map((st, idx) => {
            const active = pipelineStep === st.id;
            const done = isStepDone(st.id);
            const allowed = canAccessStep(st.id);
            return (
              <div key={st.id} className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!allowed}
                  onClick={() => allowed && setPipelineStep(st.id)}
                  className={cn(
                    'relative flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors',
                    active
                      ? 'text-[var(--accent-fg)]'
                      : allowed
                      ? 'cursor-pointer text-[var(--fg-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)]'
                      : 'cursor-not-allowed text-[var(--fg-muted)] opacity-50'
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="step-pill"
                      transition={{ type: 'spring', stiffness: 450, damping: 36 }}
                      className="absolute inset-0 rounded-lg bg-[var(--accent)]"
                    />
                  )}
                  <span
                    className={cn(
                      'relative z-10 flex h-5 w-5 items-center justify-center rounded-full font-mono text-xs',
                      active
                        ? 'bg-white/20 text-[var(--accent-fg)]'
                        : done
                        ? 'bg-emerald-500/15 text-emerald-600'
                        : 'bg-[var(--bg-hover)] text-[var(--fg-muted)]'
                    )}
                  >
                    {done && !active ? <Check size={12} /> : st.id}
                  </span>
                  <span className="relative z-10">{st.label}</span>
                </button>
                {idx < STEPS.length - 1 && (
                  <div className="h-px w-6 bg-[var(--border-strong)]" />
                )}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {debugMode && activeRun && pipelineStep !== 1 && (
            <Button
              variant={showDebugDrawer ? 'default' : 'outline'}
              onClick={() => setShowDebugDrawer((v) => !v)}
            >
              <Bug size={14} /> 调试
            </Button>
          )}
          {confirmNewDraft ? (
            <Button
              variant="outline"
              className="border-amber-500/40 text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
              onClick={() => {
                setConfirmNewDraft(false);
                setShowCustomScript(false);
                setActiveRunId('');
                setPipelineStep(1);
                resetCreatorDraft();
                pushToast('已清空草稿，可以开始新项目', 'success');
              }}
            >
              确认清空当前草稿？
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                const hasDraftContent =
                  pipelineStep === 1 &&
                  Boolean(attachedDoc || content.trim() || titleInput.trim() || narrationScript.trim());
                if (hasDraftContent) {
                  setConfirmNewDraft(true);
                  if (confirmNewTimerRef.current !== null) {
                    window.clearTimeout(confirmNewTimerRef.current);
                  }
                  confirmNewTimerRef.current = window.setTimeout(() => {
                    confirmNewTimerRef.current = null;
                    setConfirmNewDraft(false);
                  }, 3500);
                  return;
                }
                setShowCustomScript(false);
                setActiveRunId('');
                setPipelineStep(1);
                resetCreatorDraft();
              }}
            >
              <Plus size={15} /> 新建视频
            </Button>
          )}
        </div>
      </div>

      {/* Main Workspace + Optional Right-Side Full-Height Debug Inspector */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className="min-w-0 flex-1 overflow-hidden">
          <AnimatePresence mode="wait">
            <motion.div
              key={pipelineStep}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="flex h-full flex-col"
            >
            {/* STEP 1: Two-Column Studio Workspace + Sticky Footer */}
            {pipelineStep === 1 && (() => {
              const disabledSet = new Set(disabledEnhancements);
              const enabledCatalog = (state.enhancementsCatalog || []).filter(
                (c) => !disabledSet.has(c.id)
              );
              const availableIds = new Set(enabledCatalog.map((c) => c.id));
              const effectiveEnhancements = enhancements.filter(
                (id) => availableIds.has(id) && (narration === 'tts' || !VOICE_DEPENDENT_PLUGINS.has(id))
              );
              const pausedVoiceEnhancements = enhancements.filter(
                (id) => availableIds.has(id) && narration !== 'tts' && VOICE_DEPENDENT_PLUGINS.has(id)
              );
              const totalChars = (attachedDoc?.chars || 0) + content.trim().length;
              const isConciseMode = enhancements.includes('concise_summary');
              const rawEstMin = Math.max(0.5, Math.round((totalChars / 1500) * 2) / 2);
              const estText =
                durationMode === 'custom' && Number(customDuration) > 0
                  ? `目标 ${Number(customDuration)} 秒`
                  : totalChars === 0
                  ? ''
                  : isConciseMode && totalChars >= 1200
                  ? '预计 ~1.5–2 分钟'
                  : `预计 ~${isConciseMode ? Math.min(1.5, rawEstMin) : rawEstMin} 分钟`;
              const orientationLabel =
                orientation === 'landscape' ? '16:9' : orientation === 'portrait' ? '9:16' : '1:1';
              return (
              <div className="flex h-full flex-col overflow-hidden bg-[var(--bg)]">
                <div className="flex flex-1 min-h-0 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
                  {/* Left Main Canvas: Title + Balanced Equal-Weight Source Tabs (Upload Doc | Write Markdown) */}
                  <div className="flex flex-1 flex-col gap-4 px-6 py-5 lg:overflow-y-auto">
                    <div className="flex w-full flex-1 flex-col gap-4">
                      {genModels.length === 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/8 px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
                          <div className="flex items-center gap-2">
                            <AlertTriangle size={15} className="shrink-0" />
                            <span>尚未配置语言模型，请先添加模型后再开始制作。</span>
                          </div>
                          <Button size="sm" variant="default" onClick={() => setActiveNav('models')}>
                            前往模型配置
                          </Button>
                        </div>
                      )}

                      {/* 1. Work Title (Clean single row) */}
                      <div className="flex items-center gap-3">
                        <span className="shrink-0 text-xs font-semibold text-[var(--fg-secondary)]">
                          作品标题
                        </span>
                        <Input
                          className="h-10 flex-1 rounded-xl px-3.5 text-sm font-medium"
                          placeholder="留空将自动从文档或正文命名"
                          value={titleInput}
                          onChange={(e) => setTitleInput(e.target.value)}
                        />
                      </div>

                      {/* 2. Equal-Weight Source Workspace: Upload Document OR Write Text */}
                      <div className="flex flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg)]">
                        {/* Equal-Weight Source Mode Header */}
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--bg-subtle)]/60 px-4 py-2.5">
                          <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5">
                            <button
                              type="button"
                              onClick={() => setSourceTab('file')}
                              className={cn(
                                'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                                sourceTab === 'file'
                                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                                  : 'text-[var(--fg-secondary)] hover:text-[var(--fg)]'
                              )}
                            >
                              <Upload size={13} />
                              <span>上传文档</span>
                              {attachedDoc && (
                                <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-emerald-400" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => setSourceTab('markdown')}
                              className={cn(
                                'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                                sourceTab === 'markdown'
                                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                                  : 'text-[var(--fg-secondary)] hover:text-[var(--fg)]'
                              )}
                            >
                              <FileText size={13} />
                              <span>输入文字</span>
                              {content.trim() && (
                                <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-emerald-400" />
                              )}
                            </button>
                          </div>

                          {sourceTab === 'markdown' && !content.trim() && (
                            <button
                              type="button"
                              onClick={() =>
                                setContent(
                                  '期末复习核心考点速览\n\n一、高频必考模块\n1. 函数与图像：重点掌握单调性与最值分析\n2. 几何综合：辅助线构造与相似三角形证明\n\n二、避坑提醒\n压轴题先写清已知条件和分类讨论边界，避免漏解丢分。'
                                )
                              }
                              className="text-xs font-medium text-[var(--accent)] hover:underline cursor-pointer"
                            >
                              填入示例内容
                            </button>
                          )}
                        </div>

                        {/* Tab A: Upload Document (Spacious dropzone + extracted content preview + optional instructions) */}
                        {sourceTab === 'file' && (
                          <div
                            className="flex flex-1 flex-col gap-4 p-5"
                            onDragOver={(e) => {
                              e.preventDefault();
                              setDragging(true);
                            }}
                            onDragLeave={() => setDragging(false)}
                            onDrop={(e) => {
                              e.preventDefault();
                              setDragging(false);
                              const file = e.dataTransfer.files?.[0];
                              if (file) handleLoadFile(file);
                            }}
                          >
                            {!attachedDoc ? (
                              <label
                                className={cn(
                                  'flex min-h-[190px] cursor-pointer flex-col items-center justify-center gap-2.5 rounded-xl border-2 border-dashed p-6 text-center transition-colors',
                                  dragging
                                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                    : 'border-[var(--border-strong)] bg-[var(--bg-subtle)]/40 hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)]/40'
                                )}
                              >
                                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--bg)] text-[var(--fg-secondary)] shadow-2xs">
                                  {parsingFile ? (
                                    <Loader2 size={22} className="animate-spin" />
                                  ) : (
                                    <Upload size={22} />
                                  )}
                                </div>
                                <div>
                                  <div className="text-sm font-semibold text-[var(--fg)]">
                                    {parsingFile ? '正在解析文档内容...' : '点击选择或拖入文档到这里'}
                                  </div>
                                  <div className="mt-1 text-xs text-[var(--fg-muted)]">
                                    支持 PDF、Word (.docx)、Markdown、TXT、CSV，系统将自动提取正文作为视频素材
                                  </div>
                                </div>
                                <span className="mt-1 inline-flex h-9 items-center rounded-lg border border-[var(--border)] bg-[var(--bg)] px-4 text-xs font-medium text-[var(--fg)]">
                                  选择本地文件
                                </span>
                                <input
                                  type="file"
                                  accept=".pdf,.docx,.doc,.md,.txt,.json,.csv"
                                  className="hidden"
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    if (file) handleLoadFile(file);
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                            ) : (
                              <div className="flex flex-1 flex-col gap-4">
                                <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)]/60 px-4 py-3">
                                  <div className="flex min-w-0 items-center gap-3">
                                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)]">
                                      <FileText size={18} />
                                    </div>
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-2">
                                        <span className="truncate text-sm font-semibold text-[var(--fg)]">
                                          {attachedDoc.name}
                                        </span>
                                        <Badge variant="default" className="shrink-0 font-mono">
                                          {attachedDoc.fileType}
                                        </Badge>
                                      </div>
                                      <div className="mt-0.5 text-xs text-[var(--fg-muted)]">
                                        {attachedDoc.pages ? `${attachedDoc.pages} 页 · ` : ''}已提取{' '}
                                        {attachedDoc.chars.toLocaleString()} 字
                                      </div>
                                    </div>
                                  </div>
                                  <div className="flex shrink-0 items-center gap-2">
                                    <label className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-xs font-medium text-[var(--fg)] hover:bg-[var(--bg-hover)]">
                                      更换文件
                                      <input
                                        type="file"
                                        accept=".pdf,.docx,.doc,.md,.txt,.json,.csv"
                                        className="hidden"
                                        onChange={(e) => {
                                          const file = e.target.files?.[0];
                                          if (file) handleLoadFile(file);
                                          e.target.value = '';
                                        }}
                                      />
                                    </label>
                                    <Button
                                      size="icon"
                                      variant="ghost"
                                      aria-label="移除文件"
                                      onClick={() => setAttachedDoc(null)}
                                    >
                                      <X size={14} />
                                    </Button>
                                  </div>
                                </div>

                                <div className="flex flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)]/30">
                                  <div className="border-b border-[var(--border)] px-3.5 py-2 text-xs font-medium text-[var(--fg-secondary)]">
                                    已提取文档内容预览
                                  </div>
                                  <div className="max-h-[260px] flex-1 overflow-y-auto p-4 whitespace-pre-wrap text-xs leading-relaxed text-[var(--fg-secondary)]">
                                    {attachedDoc.text.slice(0, 2400)}
                                    {attachedDoc.text.length > 2400 ? '\n...' : ''}
                                  </div>
                                </div>

                                <div className="flex flex-col gap-1.5">
                                  <span className="text-xs font-medium text-[var(--fg-secondary)]">
                                    补充要求（可选）
                                  </span>
                                  <Textarea
                                    className="min-h-[84px] rounded-xl p-3 text-sm"
                                    placeholder="例如想突出的章节、目标受众或讲解侧重，留空将直接按文档生成..."
                                    value={content}
                                    onChange={(e) => setContent(e.target.value)}
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Tab B: Clean Single Textarea */}
                        {sourceTab === 'markdown' && (
                          <div className="flex">
                            <textarea
                              className="min-h-[210px] w-full resize-y bg-transparent p-4 text-sm leading-relaxed text-[var(--fg)] outline-none placeholder:text-[var(--fg-muted)]"
                              placeholder="直接输入或粘贴文章、提纲、要点或脚本（支持纯文本与 Markdown）..."
                              value={content}
                              onChange={(e) => setContent(e.target.value)}
                            />
                          </div>
                        )}
                      </div>

                      {totalChars > 15000 && (
                        <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/8 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                          <span>
                            当前内容共 {totalChars.toLocaleString()} 字，篇幅较长，建议选择下方「精华速览」或「深度长视频」模式。
                          </span>
                        </div>
                      )}

                      {defaultTtsModel && (
                        <div className="flex flex-col gap-2">
                          {!showCustomScript ? (
                            <button
                              type="button"
                              disabled={narration !== 'tts'}
                              title={narration !== 'tts' ? '开启右侧「AI 配音」后可用' : undefined}
                              onClick={() => setShowCustomScript(true)}
                              className={cn(
                                'inline-flex w-fit items-center gap-1.5 rounded-lg px-2 py-1 text-xs transition-colors',
                                narration === 'tts'
                                  ? 'text-[var(--fg-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer'
                                  : 'text-[var(--fg-muted)] opacity-45 cursor-not-allowed'
                              )}
                            >
                              <Mic size={12} />
                              <span>使用自定义口播稿</span>
                            </button>
                          ) : (
                            <div
                              className={cn(
                                'flex flex-col gap-1.5 transition-opacity',
                                narration !== 'tts' && 'opacity-50'
                              )}
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-medium text-[var(--fg-secondary)]">
                                  自定义口播稿
                                  {narration !== 'tts' && (
                                    <span className="ml-1.5 text-[11px] font-normal text-[var(--fg-muted)]">
                                      （开启 AI 配音后生效）
                                    </span>
                                  )}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setNarrationScript('');
                                    setShowCustomScript(false);
                                  }}
                                  className="text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
                                >
                                  收起
                                </button>
                              </div>
                              <Textarea
                                disabled={narration !== 'tts'}
                                className="min-h-[96px] rounded-xl p-3.5 text-sm disabled:cursor-not-allowed"
                                placeholder="粘贴现成的口播原稿，将严格按原稿朗读..."
                                value={narrationScript}
                                onChange={(e) => setNarrationScript(e.target.value)}
                              />
                            </div>
                          )}
                        </div>
                      )}

                      {/* 3. Always-Expanded Production Mode (Tier 1) & Individual Plugins (Tier 2) */}
                      {enabledCatalog.length > 0 && (
                        <section className="flex flex-col gap-4 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4">
                          {/* Tier 1: Quick Presets (Recessed Segmented Switcher) */}
                          <div className="flex flex-col gap-2">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <SlidersHorizontal size={14} className="text-[var(--fg-secondary)]" />
                                <span className="text-xs font-semibold text-[var(--fg)]">
                                  制作模式
                                </span>
                                <span className="text-[11px] text-[var(--fg-muted)]">
                                  一键套用推荐组合
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => setActiveNav('enhancements')}
                                className="text-xs text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
                              >
                                插件管理 →
                              </button>
                            </div>

                            <div
                              role="radiogroup"
                              aria-label="制作模式"
                              className="grid grid-cols-1 gap-1.5 rounded-xl bg-[var(--bg-subtle)] p-1.5 sm:grid-cols-3"
                            >
                              {ENHANCEMENT_PRESETS.map((preset) => {
                                const presetPlugins = preset.plugins.filter((id) =>
                                  availableIds.has(id)
                                );
                                const active = samePluginSet(enhancements, presetPlugins);
                                return (
                                  <button
                                    key={preset.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={active}
                                    onClick={() => setEnhancements(presetPlugins)}
                                    className={cn(
                                      'flex items-start justify-between gap-2 rounded-lg px-3 py-2.5 text-left transition-all cursor-pointer',
                                      active
                                        ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                                        : 'bg-transparent text-[var(--fg)] hover:bg-[var(--bg)]/70'
                                    )}
                                  >
                                    <div className="min-w-0">
                                      <div className="text-xs font-semibold">
                                        {preset.label}
                                      </div>
                                      <div
                                        className={cn(
                                          'mt-0.5 text-[11px] leading-relaxed',
                                          active
                                            ? 'text-[var(--accent-fg)]/80'
                                            : 'text-[var(--fg-muted)]'
                                        )}
                                      >
                                        {preset.desc}
                                      </div>
                                    </div>
                                    <span
                                      className={cn(
                                        'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                                        active
                                          ? 'border-[var(--accent-fg)]/40 bg-[var(--accent-fg)]/20 text-[var(--accent-fg)]'
                                          : 'border-[var(--border-strong)] bg-transparent'
                                      )}
                                    >
                                      {active && <Check size={10} />}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* Tier 2: Individual Plugin Fine-Tuning (Clear Divider + Sub-header) */}
                          <div className="flex flex-col gap-2.5 border-t border-[var(--border)] pt-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-medium text-[var(--fg-secondary)]">
                                  单项插件微调
                                </span>
                                <Badge variant="info">
                                  已选 {effectiveEnhancements.length} / {enabledCatalog.length}
                                </Badge>
                                {pausedVoiceEnhancements.length > 0 && (
                                  <span className="text-[11px] text-[var(--fg-muted)]">
                                    · 另有 {pausedVoiceEnhancements.length} 项需开启配音
                                  </span>
                                )}
                              </div>
                              {enhancements.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setEnhancements([])}
                                  className="text-xs text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
                                >
                                  清空所选
                                </button>
                              )}
                            </div>

                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                              {enabledCatalog.map((item) => {
                                const enabled = enhancements.includes(item.id);
                                const needsVoice =
                                  narration !== 'tts' && VOICE_DEPENDENT_PLUGINS.has(item.id);
                                const needsAsr =
                                  !needsVoice &&
                                  item.id === 'asr_exact_timestamps' &&
                                  asrModels.length === 0;
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    disabled={needsVoice}
                                    title={
                                      needsVoice
                                        ? '开启右侧「AI 配音」后可启用此插件'
                                        : needsAsr
                                        ? '需先在「模型配置 → ASR 转录」添加模型后生效'
                                        : undefined
                                    }
                                    onClick={() =>
                                      setEnhancements(
                                        enabled
                                          ? enhancements.filter((id) => id !== item.id)
                                          : [...enhancements, item.id]
                                      )
                                    }
                                    className={cn(
                                      'flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors',
                                      needsVoice
                                        ? 'border-[var(--border)] bg-[var(--bg-subtle)]/40 opacity-45 cursor-not-allowed'
                                        : enabled
                                        ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] cursor-pointer'
                                        : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]/50 cursor-pointer'
                                    )}
                                  >
                                    <span
                                      className={cn(
                                        'mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border transition-colors',
                                        enabled && !needsVoice
                                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                                          : 'border-[var(--border-strong)] bg-transparent'
                                      )}
                                    >
                                      {enabled && !needsVoice && <Check size={9} />}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center justify-between gap-1.5">
                                        <span
                                          className={cn(
                                            'text-xs font-medium',
                                            enabled && !needsVoice
                                              ? 'text-[var(--fg)]'
                                              : 'text-[var(--fg-secondary)]'
                                          )}
                                        >
                                          {item.name}
                                        </span>
                                        {needsVoice && (
                                          <span className="shrink-0 rounded bg-[var(--bg)] px-1.5 py-0.2 text-[10px] text-[var(--fg-muted)]">
                                            需配音
                                          </span>
                                        )}
                                        {needsAsr && (
                                          <span className="shrink-0 rounded bg-amber-500/12 px-1.5 py-0.2 text-[10px] text-amber-700 dark:text-amber-400">
                                            需配 ASR
                                          </span>
                                        )}
                                      </div>
                                      <div className="mt-0.5 text-[11px] leading-snug text-[var(--fg-muted)]">
                                        {item.description}
                                      </div>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </section>
                      )}
                    </div>
                  </div>

                  {/* Right Inspector Sidebar: Clean & Uncrowded (Aspect/Audio + Model/Duration) */}
                  <aside className="flex w-full shrink-0 flex-col gap-5 border-t border-[var(--border)] bg-[var(--bg-subtle)]/70 px-5 py-5 lg:w-[375px] xl:w-[405px] lg:overflow-y-auto lg:border-t-0 lg:border-l">
                    {/* Section 1: Aspect Ratio & Audio Switches WITH Clear Descriptions */}
                    <section className="flex flex-col gap-3">
                      <span className="text-xs font-semibold text-[var(--fg)]">画幅与声音</span>

                      <div
                        role="radiogroup"
                        aria-label="画幅"
                        className="grid grid-cols-3 gap-1 rounded-xl border border-[var(--border)] bg-[var(--bg)]/70 p-1"
                      >
                        {(
                          [
                            ['landscape', '16:9 横屏', Monitor],
                            ['portrait', '9:16 竖屏', Smartphone],
                            ['square', '1:1 方形', Square],
                          ] as const
                        ).map(([val, label, Icon]) => {
                          const selected = orientation === val;
                          return (
                            <button
                              key={val}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              onClick={() => setOrientation(val)}
                              className={cn(
                                'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer',
                                selected
                                  ? 'bg-[var(--bg)] text-[var(--fg)] shadow-xs ring-1 ring-black/6 dark:ring-white/10'
                                  : 'text-[var(--fg-secondary)] hover:text-[var(--fg)]'
                              )}
                            >
                              <Icon size={13} strokeWidth={1.75} />
                              <span>{label}</span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex flex-col divide-y divide-[var(--border)]/70 rounded-xl border border-[var(--border)] bg-[var(--bg)]">
                        {defaultTtsModel && (
                          <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--fg)]">
                                <Volume2 size={13} className="text-[var(--fg-muted)]" />
                                <span>AI 配音</span>
                                {narration === 'tts' && effectiveVoice && (
                                  <span className="text-[11px] font-normal text-[var(--fg-muted)]">
                                    · {effectiveVoice}
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[11px] text-[var(--fg-muted)]">
                                自动提炼解说词并合成人声配音
                              </div>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={narration === 'tts'}
                              onClick={() => setNarration(narration === 'tts' ? 'none' : 'tts')}
                              className={cn(
                                'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors cursor-pointer',
                                narration === 'tts' ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                              )}
                            >
                              <span
                                className={cn(
                                  'inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform',
                                  narration === 'tts' ? 'translate-x-4' : 'translate-x-0.5'
                                )}
                              />
                            </button>
                          </div>
                        )}

                        {defaultTtsModel && (
                          <div
                            className={cn(
                              'flex flex-col gap-2 px-3.5 py-2.5 transition-opacity',
                              narration !== 'tts' && 'opacity-45'
                            )}
                          >
                            {ttsModels.length > 1 && (
                              <Select
                                aria-label="配音服务"
                                disabled={narration !== 'tts'}
                                className="h-8 rounded-lg bg-[var(--bg-subtle)]/70 text-xs disabled:cursor-not-allowed"
                                value={effectiveTtsId}
                                onChange={(e) => setTtsId(e.target.value)}
                              >
                                {ttsModels.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.name}
                                  </option>
                                ))}
                              </Select>
                            )}
                            <div className="flex items-center gap-1.5">
                              {availableVoices.length > 0 ? (
                                <Select
                                  aria-label="配音音色"
                                  disabled={narration !== 'tts'}
                                  className="h-8 flex-1 rounded-lg bg-[var(--bg-subtle)]/70 text-xs disabled:cursor-not-allowed"
                                  value={effectiveVoice}
                                  onChange={(e) => setTtsVoice(e.target.value)}
                                >
                                  {availableVoices.map((v) => (
                                    <option key={v.id} value={v.id}>
                                      音色：{v.label}
                                    </option>
                                  ))}
                                </Select>
                              ) : (
                                <Input
                                  aria-label="配音音色"
                                  disabled={narration !== 'tts'}
                                  className="h-8 flex-1 rounded-lg bg-[var(--bg-subtle)]/70 text-xs disabled:cursor-not-allowed"
                                  placeholder="输入音色名"
                                  value={effectiveVoice}
                                  onChange={(e) => setTtsVoice(e.target.value)}
                                />
                              )}
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-8 shrink-0 px-2.5"
                                disabled={narration !== 'tts' || previewingVoice || !effectiveVoice}
                                onClick={() => void handlePreviewVoice()}
                              >
                                {previewingVoice ? (
                                  <Loader2 size={12} className="animate-spin" />
                                ) : (
                                  <Volume2 size={12} />
                                )}
                                试听
                              </Button>
                            </div>
                          </div>
                        )}

                        {defaultTtsModel && (
                          <div
                            className={cn(
                              'flex items-center justify-between gap-3 px-3.5 py-2.5 transition-opacity',
                              narration !== 'tts' && 'opacity-45'
                            )}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--fg)]">
                                <Subtitles size={13} className="text-[var(--fg-muted)]" />
                                <span>画面字幕</span>
                              </div>
                              <div className="mt-0.5 text-[11px] text-[var(--fg-muted)]">
                                在视频底部同步叠加清晰字幕条
                              </div>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              disabled={narration !== 'tts'}
                              aria-checked={narration === 'tts' && subtitles}
                              onClick={() => setSubtitles(!subtitles)}
                              className={cn(
                                'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors',
                                narration === 'tts' ? 'cursor-pointer' : 'cursor-not-allowed',
                                narration === 'tts' && subtitles
                                  ? 'bg-[var(--accent)]'
                                  : 'bg-[var(--border-strong)]'
                              )}
                            >
                              <span
                                className={cn(
                                  'inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform',
                                  narration === 'tts' && subtitles ? 'translate-x-4' : 'translate-x-0.5'
                                )}
                              />
                            </button>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[var(--fg)]">背景配乐</div>
                            <div className="mt-0.5 text-[11px] text-[var(--fg-muted)]">
                              自动合成匹配内容节奏的背景音乐
                            </div>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={music === 'ai'}
                            onClick={() => setMusic(music === 'ai' ? 'none' : 'ai')}
                            className={cn(
                              'relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors cursor-pointer',
                              music === 'ai' ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                            )}
                          >
                            <span
                              className={cn(
                                'inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform',
                                music === 'ai' ? 'translate-x-4' : 'translate-x-0.5'
                              )}
                            />
                          </button>
                        </div>
                      </div>
                    </section>

                    {/* Section 3: Compact Always-Visible Model & Duration (No nested accordions!) */}
                    <section className="flex flex-col gap-3 border-t border-[var(--border)] pt-4">
                      <span className="text-xs font-semibold text-[var(--fg)]">模型与时长</span>

                      <div className="grid grid-cols-1 gap-2.5">
                        <div className="grid grid-cols-3 gap-2">
                          <div className="col-span-2">
                            {genChoices.length > 0 ? (
                              <Select
                                aria-label="语言模型"
                                className="h-9 rounded-lg bg-[var(--bg)] font-mono text-xs"
                                value={effectiveGenKey}
                                onChange={(e) => setGenChoiceKey(e.target.value)}
                              >
                                {genChoices.map((item) => (
                                  <option key={item.key} value={item.key}>
                                    {item.label}
                                  </option>
                                ))}
                              </Select>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                className="w-full"
                                onClick={() => setActiveNav('models')}
                              >
                                去配置模型
                              </Button>
                            )}
                          </div>
                          <Select
                            aria-label="思考强度"
                            className="h-9 rounded-lg bg-[var(--bg)] text-xs"
                            value={reasoningEffort}
                            onChange={(e) => setReasoningEffort(e.target.value as ReasoningEffort)}
                          >
                            <option value="default">思考默认</option>
                            <option value="low">思考：低</option>
                            <option value="medium">思考：中</option>
                            <option value="high">思考：高</option>
                          </Select>
                        </div>

                        <div className="flex items-center gap-2">
                          <Select
                            aria-label="视频时长"
                            className="h-9 rounded-lg bg-[var(--bg)] text-xs"
                            value={durationMode}
                            onChange={(e) => setDurationMode(e.target.value as 'auto' | 'custom')}
                          >
                            <option value="auto">时长：智能匹配内容</option>
                            <option value="custom">时长：自定义秒数</option>
                          </Select>
                          {durationMode === 'custom' && (
                            <div className="flex w-28 shrink-0 items-center gap-1.5">
                              <Input
                                type="number"
                                min={1}
                                placeholder="如 120"
                                className="h-9 rounded-lg bg-[var(--bg)] font-mono text-xs"
                                value={customDuration}
                                onChange={(e) => setCustomDuration(e.target.value)}
                              />
                              <span className="shrink-0 text-xs text-[var(--fg-muted)]">秒</span>
                            </div>
                          )}
                        </div>

                        <Input
                          className="h-9 rounded-lg bg-[var(--bg)] text-xs"
                          placeholder="自定义视觉风格（可选，留空由 AI 自动匹配）"
                          value={style}
                          onChange={(e) => setStyle(e.target.value)}
                        />
                      </div>
                    </section>
                  </aside>
                </div>

                {/* Sticky Bottom Action Bar (Consistent with Step 2 & Step 3) */}
                <div className="flex h-14 shrink-0 items-center justify-between gap-4 border-t border-[var(--border)] bg-[var(--bg)] px-6">
                  <div className="flex min-w-0 items-center gap-2 truncate text-xs text-[var(--fg-muted)]">
                    {totalChars > 0 ? (
                      <>
                        <span className="font-medium text-[var(--fg-secondary)]">
                          {totalChars.toLocaleString()} 字
                        </span>
                        {estText && (
                          <>
                            <span>·</span>
                            <span>{estText}</span>
                          </>
                        )}
                      </>
                    ) : (
                      <span>上传文档或输入文字后即可开始制作</span>
                    )}
                    <span className="hidden sm:inline">·</span>
                    <span className="hidden sm:inline">{orientationLabel}</span>
                    {effectiveEnhancements.length > 0 && (
                      <>
                        <span className="hidden md:inline">·</span>
                        <span className="hidden text-[var(--accent)] md:inline">
                          已选 {effectiveEnhancements.length} 项增强
                        </span>
                      </>
                    )}
                  </div>

                  <Button
                    variant="default"
                    size="lg"
                    className="h-10 shrink-0 rounded-xl px-6 text-sm font-semibold"
                    disabled={launching || parsingFile || totalChars === 0 || genModels.length === 0}
                    onClick={handleStartCreation}
                  >
                    {launching ? (
                      <Loader2 size={15} className="animate-spin" />
                    ) : (
                      <Sparkles size={15} />
                    )}
                    开始制作视频
                  </Button>
                </div>
              </div>
              );
            })()}

            {/* STEP 2: Full-Bleed Embedded Editor */}
            {pipelineStep === 2 && (
              <div className="flex h-full flex-col">
                <div className="flex-1 overflow-hidden bg-[#0e1014]">
                  {step2View === 'generating' && activeRun && (() => {
                    const genProgress = summarizeGenerationProgress(
                      activeRun,
                      runView.activeStep,
                      runLiveLines
                    );
                    return (
                    <div className="flex h-full flex-col items-center gap-5 overflow-y-auto bg-[var(--bg)] px-6 py-10 [&>*:first-child]:mt-auto [&>*:last-child]:mb-auto">
                      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Loader2 size={28} className="animate-spin" />
                      </div>
                      <div className="w-full max-w-xl text-center">
                        <div className="text-base font-semibold text-[var(--fg)]">
                          {genProgress.label}
                        </div>
                        <div className="mt-1 flex items-center justify-center gap-2 text-xs text-[var(--fg-muted)]">
                          <span>{activeRun.title || activeRun.taskName}</span>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1 font-mono text-[var(--fg-secondary)]">
                            <Clock size={11} />
                            已耗时 {formatElapsedSec(runElapsedMs)}
                          </span>
                        </div>
                        <div className="mx-auto mt-3.5 w-full max-w-md">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]">
                            <div
                              className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                              style={{ width: `${genProgress.percent}%` }}
                            />
                          </div>
                        </div>
                        <div className="mt-3.5 flex flex-wrap items-center justify-center gap-3 text-xs text-[var(--fg-muted)]">
                          {(activeRun.ttsModelId
                            ? ([
                                ['brief', '1. 规划脚本'],
                                ['audio', '2. 配音与混音'],
                                ['scene', '3. 生成画面'],
                              ] as const)
                            : ([
                                ['brief', '1. 规划脚本'],
                                ['scene', '2. 生成画面'],
                                ['audio', '3. 合成音频'],
                              ] as const)
                          ).map(([stepKey, label], idx) => {
                            const rec = activeRun.steps?.[stepKey];
                            const st = deriveStepStatus(activeRun, stepKey, runView.activeStep);
                            const isCur = st === 'running';
                            const isDoneStep = st === 'done';
                            const stepMs =
                              isDoneStep && rec?.elapsedMs
                                ? rec.elapsedMs
                                : isCur && rec?.startedAt
                                ? Math.max(0, nowTick - new Date(rec.startedAt).getTime())
                                : 0;
                            return (
                              <div key={stepKey} className="flex items-center gap-3">
                                <span
                                  className={cn(
                                    'inline-flex items-center gap-1',
                                    isCur
                                      ? 'font-semibold text-[var(--accent)]'
                                      : isDoneStep
                                      ? 'text-emerald-600'
                                      : ''
                                  )}
                                >
                                  {isDoneStep && <Check size={12} />}
                                  <span>{label}</span>
                                  {stepMs > 0 && (
                                    <span className="font-mono text-[11px] opacity-80">
                                      ({formatElapsedSec(stepMs)})
                                    </span>
                                  )}
                                </span>
                                {idx < 2 && <span>→</span>}
                              </div>
                            );
                          })}
                        </div>
                        {debugMode && runLiveLines.length > 0 && (
                          <div className="mt-4 flex flex-col items-center gap-2">
                            <div className="max-w-lg truncate font-mono text-xs text-[var(--fg-secondary)]">
                              {runLiveLines[runLiveLines.length - 1]?.text}
                            </div>
                            <button
                              type="button"
                              onClick={() => setShowLiveLog((v) => !v)}
                              className="text-xs text-[var(--fg-muted)] underline underline-offset-4 hover:text-[var(--fg)] cursor-pointer"
                            >
                              {showLiveLog ? '收起实时日志' : '查看实时日志'}
                            </button>
                            {showLiveLog && (
                              <div className="mt-1 max-h-48 w-[min(640px,86vw)] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--code-bg)] p-3 text-left font-mono text-[11px] leading-relaxed text-[var(--fg-secondary)]">
                                {runLiveLines.slice(-24).map((line) => (
                                  <div key={line.id} className="truncate py-0.5">
                                    <span className="mr-2 text-[var(--fg-muted)]">{line.time}</span>
                                    <span className="mr-2 text-[var(--accent)]">[{line.step}]</span>
                                    <span>{line.text}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                        {(sceneSheetUrl || previewTexts?.narration || previewTexts?.brief) && (
                          <div className="mx-auto mt-6 flex w-[min(760px,88vw)] flex-col gap-3 text-left">
                            {sceneSheetUrl && (
                              <div>
                                <div className="mb-1.5 text-xs font-medium text-[var(--fg-secondary)]">
                                  画面已生成 · 静帧预览
                                </div>
                                <img
                                  src={sceneSheetUrl}
                                  alt="画面静帧预览"
                                  className="w-full rounded-xl border border-[var(--border)]"
                                />
                              </div>
                            )}
                            {previewTexts?.narration && (
                              <details className="rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-3">
                                <summary className="cursor-pointer text-xs font-medium text-[var(--fg)]">
                                  口播稿已就绪（{previewTexts.narration.length} 字），点击预览
                                </summary>
                                <div className="mt-2.5 max-h-56 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[var(--fg-secondary)]">
                                  {previewTexts.narration}
                                </div>
                              </details>
                            )}
                            {previewTexts?.brief && (
                              <details className="rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-3">
                                <summary className="cursor-pointer text-xs font-medium text-[var(--fg)]">
                                  分镜脚本已就绪（{previewTexts.brief.length} 字），点击预览
                                </summary>
                                <pre className="mt-2.5 max-h-72 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-[var(--fg-secondary)]">
                                  {previewTexts.brief}
                                </pre>
                              </details>
                            )}
                          </div>
                        )}
                        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                          <Button
                            variant="outline"
                            onClick={() => {
                              setActiveRunId('');
                              setPipelineStep(1);
                              resetCreatorDraft();
                            }}
                          >
                            <Plus size={14} /> 后台运行，继续新建下一个
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={cancelling}
                            onClick={() => void handleCancelActiveRun()}
                            className="text-red-600 hover:bg-red-500/10 hover:text-red-600"
                          >
                            <StopCircle size={14} /> {cancelling ? '中止中...' : '中止任务'}
                          </Button>
                        </div>
                      </div>
                    </div>
                    );
                  })()}

                  {step2View === 'empty' && (
                    <div className="flex h-full items-center justify-center bg-[var(--bg)] text-sm text-[var(--fg-muted)]">
                      请先在第 1 步开始制作视频
                    </div>
                  )}

                  {step2View === 'failed_or_missing' && activeRun && (
                    <div className="flex h-full flex-col items-center justify-center gap-4 bg-[var(--bg)] px-6 text-center">
                      <div className="text-sm font-medium text-[var(--fg)]">
                        {runView.phase === 'failed'
                          ? '该任务生成中断或失败'
                          : '该任务尚未生成画面源码'}
                      </div>
                      {activeRun.error && (
                        <div className="max-w-lg rounded-lg border border-red-500/25 bg-red-500/5 px-4 py-2.5 font-mono text-xs text-red-600">
                          {activeRun.error}
                        </div>
                      )}
                      <div className="flex items-center gap-2">
                        {activeRun.steps?.brief?.status === 'done' ? (
                          <>
                            <Button
                              variant="default"
                              onClick={() => void runGenerationPipeline(activeRun.id, true)}
                              title="复用已完成的脚本和画面，只重跑出错及之后的步骤"
                            >
                              <RotateCw size={14} /> 从失败处继续
                            </Button>
                            <Button
                              variant="outline"
                              onClick={() => void runGenerationPipeline(activeRun.id)}
                            >
                              全部重新生成
                            </Button>
                          </>
                        ) : (
                          <Button
                            variant="default"
                            onClick={() => void runGenerationPipeline(activeRun.id)}
                          >
                            <RotateCw size={14} /> 重新生成
                          </Button>
                        )}
                        <Button variant="outline" onClick={() => setPipelineStep(1)}>
                          返回创作台
                        </Button>
                      </div>
                    </div>
                  )}

                  {step2View === 'editor_ready' && activeRun && editorUrl && (() => {
                    const sep = editorUrl.includes('?') ? '&' : '?';
                    const titleParam = encodeURIComponent(activeRun.title || activeRun.taskName || '当前作品');
                    const iframeSrc = `${editorUrl}${sep}embedded=1&title=${titleParam}${debugMode ? '&debug=1' : ''}`;
                    return (
                      <iframe
                        key={`${editorUrl}-${debugMode ? 'd' : 'p'}-${activeRun.title || ''}`}
                        src={iframeSrc}
                        title={`editor-${activeRun.title || activeRun.modelName}`}
                        className="block h-full w-full border-0"
                      />
                    );
                  })()}

                  {step2View === 'starting_editor' && activeRun && (
                    <div className="flex h-full flex-col items-center justify-center gap-4 text-sm text-zinc-400">
                      <Loader2 size={22} className="animate-spin" />
                      <span>{busy === 'editor' ? '正在启动剪辑工作台...' : '正在连接剪辑工作台...'}</span>
                      {busy !== 'editor' && (
                        <Button variant="default" size="lg" onClick={() => void ensureEditor(activeRun, false)}>
                          手动启动剪辑工作台
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex h-14 shrink-0 items-center justify-between border-t border-[var(--border)] bg-[var(--bg)] px-6">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      onClick={async () => {
                        if (activeRun) {
                          const hasDoc = await loadDraftFromRun(activeRun);
                          pushToast(
                            hasDoc
                              ? '已回填当前项目的文档与参数，可直接调整后重新制作'
                              : '已回填当前项目的参数，请确认内容后重新制作',
                            'success'
                          );
                        } else {
                          setPipelineStep(1);
                        }
                      }}
                    >
                      <ArrowLeft size={15} /> 调整条件重做
                    </Button>
                    {activeRun && m?.hasSource && !isGenerating && (
                      <Button
                        variant="outline"
                        disabled={Boolean(busy) || isModalBusy}
                        onClick={() => setStep2Modal({ kind: 'refine', prompt: '', phase: 'editing' })}
                      >
                        <Wand2 size={14} /> 微调画面
                      </Button>
                    )}
                    {activeRun && (activeRun.ttsModelId || m?.hasNarrationAudio) && !isGenerating && (
                      <Button
                        variant="outline"
                        disabled={Boolean(busy) || isModalBusy}
                        onClick={() => void handleOpenScriptModal()}
                      >
                        <Mic size={14} /> 改口播稿
                      </Button>
                    )}
                    {activeRun && editorUrl && (
                      <Button variant="ghost" onClick={() => ensureEditor(activeRun, true)}>
                        <ExternalLink size={14} /> 新窗口打开
                      </Button>
                    )}
                  </div>

                  <Button
                    variant="default"
                    size="lg"
                    disabled={!activeRun || Boolean(busy) || !m?.hasSource}
                    onClick={handleExportVideo}
                  >
                    <Film size={15} />
                    导出成片
                    <ArrowRight size={15} />
                  </Button>
                </div>
              </div>
            )}

            {/* STEP 3: Clean Video Showcase + Download + Verdict */}
            {pipelineStep === 3 && (() => {
              const activeTask = activeRun
                ? state.tasks.find((t) => t.id === activeRun.taskId)
                : undefined;
              const downloadBaseName = (
                activeRun?.title ||
                activeRun?.taskName ||
                'video'
              ).replace(/[\\/:*?"<>|]/g, '_');
              const videoLenText = formatVideoDuration(activeRun?.artifacts.durationSec);
              const exportProgress = isExporting
                ? parseExportProgress(
                    runLiveLines,
                    runView.activeStep,
                    activeRun?.steps?.render_mp4?.startedAt,
                    nowTick
                  )
                : null;
              return (
              <div className="flex h-full flex-col">
                <div className="flex-1 overflow-y-auto">
                  <div className="mx-auto flex max-w-4xl flex-col gap-5 px-8 py-7">
                    {activeRun && (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          {step3Renaming !== null ? (
                            <div className="flex items-center gap-1.5">
                              <Input
                                className="h-8 max-w-md text-sm font-medium"
                                value={step3Renaming}
                                autoFocus
                                onChange={(e) => setStep3Renaming(e.target.value)}
                                onKeyDown={async (e) => {
                                  if (e.key === 'Escape') {
                                    setStep3Renaming(null);
                                  } else if (e.key === 'Enter') {
                                    const next = step3Renaming.trim();
                                    if (!next) {
                                      setStep3Renaming(null);
                                      return;
                                    }
                                    await api.renameRun(activeRun.id, next);
                                    await refreshState();
                                    setStep3Renaming(null);
                                    pushToast('标题已更新，下载文件名已同步', 'success');
                                  }
                                }}
                              />
                              <Button
                                size="icon"
                                variant="default"
                                className="h-8 w-8"
                                onClick={async () => {
                                  const next = step3Renaming.trim();
                                  if (!next) {
                                    setStep3Renaming(null);
                                    return;
                                  }
                                  await api.renameRun(activeRun.id, next);
                                  await refreshState();
                                  setStep3Renaming(null);
                                  pushToast('标题已更新，下载文件名已同步', 'success');
                                }}
                              >
                                <Check size={13} />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-8 w-8"
                                onClick={() => setStep3Renaming(null)}
                              >
                                <X size={13} />
                              </Button>
                            </div>
                          ) : (
                            <div className="group/s3title flex items-center gap-2">
                              <h2 className="truncate text-base font-semibold text-[var(--fg)]">
                                {activeRun.title || activeRun.taskName}
                              </h2>
                              <button
                                type="button"
                                onClick={() => setStep3Renaming(activeRun.title || activeRun.taskName || '')}
                                className="text-[var(--fg-muted)] opacity-60 transition-opacity hover:text-[var(--fg)] group-hover/s3title:opacity-100 cursor-pointer"
                                title="修改作品标题"
                                aria-label="修改作品标题"
                              >
                                <Pencil size={13} />
                              </button>
                            </div>
                          )}
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--fg-muted)]">
                            {videoLenText && <span>时长 {videoLenText}</span>}
                            {activeTask?.resolution && (
                              <>
                                {videoLenText && <span>·</span>}
                                <span>{activeTask.resolution}</span>
                              </>
                            )}
                            {activeRun.ttsModelName && (
                              <>
                                <span>·</span>
                                <span>已配音</span>
                              </>
                            )}
                            {(activeRun.enhancements?.length || 0) > 0 && (
                              <>
                                <span>·</span>
                                <span className="text-[var(--accent)]">
                                  已启用 {activeRun.enhancements!.length} 项增强
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                        {!isExporting && activeRun.lastQaOutput && !debugMode && (
                          <Badge variant={activeRun.lastQaPassed ? 'success' : 'warning'}>
                            {activeRun.lastQaPassed ? '画质与音频检查已通过' : '检查发现提示项'}
                          </Badge>
                        )}
                      </div>
                    )}

                    <div className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-xl border border-[var(--border)] bg-black">
                      {isExporting && exportProgress ? (
                        <div className="flex w-full max-w-md flex-col items-center gap-3 px-6 text-center text-zinc-200">
                          <Loader2 size={28} className="animate-spin text-white" />
                          <div className="text-sm font-medium">{exportProgress.label}</div>
                          <div className="w-full">
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                              <div
                                className="h-full rounded-full bg-white transition-all duration-500"
                                style={{ width: `${exportProgress.percent}%` }}
                              />
                            </div>
                          </div>
                          <div className="flex items-center justify-center gap-2 font-mono text-xs text-zinc-400">
                            <span className="inline-flex items-center gap-1">
                              <Clock size={11} />
                              已耗时{' '}
                              {formatElapsedSec(
                                activeRun?.steps?.render_mp4?.startedAt
                                  ? Math.max(
                                      0,
                                      nowTick -
                                        new Date(activeRun.steps.render_mp4.startedAt).getTime()
                                    )
                                  : 0
                              )}
                            </span>
                            {exportProgress.etaText && (
                              <>
                                <span>·</span>
                                <span>{exportProgress.etaText}</span>
                              </>
                            )}
                          </div>
                          {debugMode && runLiveLines.length > 0 && (
                            <span className="max-w-md truncate font-mono text-xs text-zinc-400">
                              {runLiveLines[runLiveLines.length - 1]?.text}
                            </span>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={cancelling}
                            onClick={() => void handleCancelActiveRun()}
                            className="mt-1 border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20 hover:text-red-200"
                          >
                            <StopCircle size={13} /> {cancelling ? '中止中...' : '中止导出'}
                          </Button>
                        </div>
                      ) : videoUrl ? (
                        <video controls className="h-full w-full" src={videoUrl} />
                      ) : (
                        <span className="text-sm text-zinc-400">尚未导出成片</span>
                      )}
                    </div>

                    {activeRun && activeRun.lastQaOutput && !isExporting && debugMode && (
                      <details className="group rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-3 text-xs">
                        <summary className="flex cursor-pointer items-center justify-between font-medium text-[var(--fg)]">
                          <span className="inline-flex items-center gap-2">
                            <Badge variant={activeRun.lastQaPassed ? 'success' : 'warning'}>
                              {activeRun.lastQaPassed ? '技术质检通过' : '质检有提示项'}
                            </Badge>
                            <span className="text-[var(--fg-muted)] group-open:hidden">
                              点击展开查看详细质检报告
                            </span>
                            <span className="hidden text-[var(--fg-muted)] group-open:inline">
                              点击收起质检报告
                            </span>
                          </span>
                        </summary>
                        <pre className="mt-3 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[11px] leading-relaxed text-[var(--fg-secondary)] whitespace-pre-wrap">
                          {activeRun.lastQaOutput}
                        </pre>
                      </details>
                    )}

                    {activeRun && (
                      <div className="flex flex-col gap-3 border-t border-[var(--border)] pt-5">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-1.5">
                            {VERDICTS.map((v) => (
                              <Button
                                key={v.value}
                                variant={activeRun.verdict === v.value ? 'default' : 'outline'}
                                onClick={() => saveVerdict(activeRun, v.value, noteDraft)}
                              >
                                {v.label}
                              </Button>
                            ))}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {videoUrl && (
                              <Button
                                variant="outline"
                                onClick={async () => {
                                  try {
                                    await api.revealRunFile(activeRun.id);
                                  } catch (err) {
                                    pushToast((err as Error).message, 'error');
                                  }
                                }}
                                title="在本地资源管理器中定位成片文件"
                              >
                                <FolderOpen size={14} /> 打开所在文件夹
                              </Button>
                            )}
                            {srtUrl && (
                              <a
                                href={srtUrl}
                                download={`${downloadBaseName}.srt`}
                                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3.5 text-sm font-medium text-[var(--fg)] hover:bg-[var(--bg-hover)]"
                              >
                                <Subtitles size={14} /> 下载字幕
                              </a>
                            )}
                            {videoUrl && (
                              <a
                                href={videoUrl}
                                download={`${downloadBaseName}.mp4`}
                                className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
                              >
                                <Download size={15} /> 下载 MP4
                              </a>
                            )}
                          </div>
                        </div>

                        <Input
                          className="h-9 w-full"
                          placeholder="写下这次成片的备注或优化记录（自动保存）"
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          onBlur={() => saveVerdict(activeRun, activeRun.verdict, noteDraft)}
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex h-14 shrink-0 items-center justify-between border-t border-[var(--border)] bg-[var(--bg)] px-6">
                  <Button onClick={() => setPipelineStep(2)}>
                    <ArrowLeft size={15} /> 返回剪辑预览
                  </Button>
                  {activeRun && (
                    <Button
                      variant="outline"
                      onClick={async () => {
                        const hasDoc = await loadDraftFromRun(activeRun);
                        pushToast(
                          hasDoc
                            ? '已回填当前项目的文档与参数，可调整后制作新版本'
                            : '已回填当前项目的参数，可补充内容后制作新版本',
                          'success'
                        );
                      }}
                    >
                      <Copy size={14} /> 复用配置再做一支
                    </Button>
                  )}
                </div>
              </div>
              );
            })()}
            </motion.div>
          </AnimatePresence>
        </div>

        {/* Right-Side Full-Height Debug Drawer (Never squishes the editor vertically) */}
        {debugMode && showDebugDrawer && activeRun && pipelineStep !== 1 && (
          <aside className="flex w-[min(560px,46vw)] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg-subtle)]">
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border)] px-4">
              <div className="flex min-w-0 items-center gap-2">
                <Bug size={14} className="shrink-0 text-[var(--accent)]" />
                <span className="truncate text-xs font-semibold text-[var(--fg)]">调试检查器</span>
                {isDebugDirty && (
                  <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-600">
                    未保存
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title={`复制工作目录：${activeRun.workDir}`}
                  onClick={() => {
                    void navigator.clipboard?.writeText(activeRun.workDir);
                    pushToast('已复制工作目录路径', 'success');
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--fg-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer"
                >
                  <Copy size={12} /> 目录
                </button>
                <button
                  type="button"
                  aria-label="关闭调试面板"
                  onClick={() => setShowDebugDrawer(false)}
                  className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--fg-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer"
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            {/* Single-Step Rerun Bar */}
            <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-4 py-2.5">
              <span className="mr-1 text-[11px] font-medium text-[var(--fg-muted)]">单步重跑</span>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void execStep(activeRun.id, 'brief')}
              >
                <RotateCw size={11} /> 脚本
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void execStep(activeRun.id, 'scene')}
              >
                <RotateCw size={11} /> 画面
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void execStep(activeRun.id, 'audio')}
              >
                <RotateCw size={11} /> 音频
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void runQa(activeRun.id)}
              >
                <RotateCw size={11} /> 质检
              </Button>
            </div>

            {/* File Tabs */}
            <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border)] px-3 py-2">
              {(
                [
                  ['brief', 'brief.md'],
                  ['narration', '口播稿'],
                  ['timeline', 'timeline.js'],
                  ['html', 'index.html'],
                  ['prompt', 'TASK_PROMPT'],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setDebugTab(tab)}
                  className={cn(
                    'shrink-0 rounded-md px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer',
                    debugTab === tab
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--fg-secondary)] hover:bg-[var(--bg-hover)]'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Full-Height Code / Script Editor (Ctrl+S to save) */}
            <div className="flex-1 min-h-0 p-3">
              <textarea
                readOnly={debugTab === 'prompt'}
                value={debugDraft}
                onChange={(e) => setDebugDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    if (debugTab !== 'prompt' && !savingDebugFile && !busy) {
                      void handleSaveDebugFile(
                        debugTab === 'timeline' || debugTab === 'html'
                          ? 'refresh-editor'
                          : undefined
                      );
                    }
                  }
                }}
                placeholder={
                  debugTab === 'prompt' ? '（暂无 TASK_PROMPT.md）' : '可直接编辑，按 Ctrl+S 保存...'
                }
                className="h-full w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-xs leading-relaxed text-[var(--fg)] outline-none focus:border-[var(--accent)]"
              />
            </div>

            {/* Action Footer */}
            <div className="flex h-12 shrink-0 items-center justify-between border-t border-[var(--border)] bg-[var(--bg)] px-4">
              <span className="font-mono text-[11px] text-[var(--fg-muted)]">
                {debugDraft.length.toLocaleString()} 字 · {debugTab === 'prompt' ? '只读' : 'Ctrl+S 保存'}
              </span>
              {debugTab !== 'prompt' && (
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={savingDebugFile || Boolean(busy) || !isDebugDirty}
                    onClick={() => void handleSaveDebugFile()}
                  >
                    {savingDebugFile ? '保存中...' : '保存'}
                  </Button>
                  {debugTab === 'brief' && (
                    <Button
                      size="sm"
                      variant="default"
                      disabled={savingDebugFile || Boolean(busy)}
                      onClick={() => void handleSaveDebugFile('scene')}
                    >
                      保存并重跑画面
                    </Button>
                  )}
                  {debugTab === 'narration' && (
                    <Button
                      size="sm"
                      variant="default"
                      disabled={savingDebugFile || Boolean(busy)}
                      onClick={() => void handleSaveDebugFile('audio')}
                    >
                      保存并重跑音频
                    </Button>
                  )}
                  {(debugTab === 'timeline' || debugTab === 'html') && (
                    <Button
                      size="sm"
                      variant="default"
                      disabled={savingDebugFile || Boolean(busy)}
                      onClick={() => void handleSaveDebugFile('refresh-editor')}
                    >
                      保存并刷新剪辑台
                    </Button>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Quick Local Scene Refine Side Drawer (Doesn't block the preview!) */}
      {step2Modal.kind === 'refine' && activeRun && (() => {
        const isSubmitting = step2Modal.phase === 'submitting';
        return (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
          onClick={() => !isSubmitting && setStep2Modal({ kind: 'closed' })}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="微调画面"
            className="flex max-h-[85vh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--bg)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex h-13 shrink-0 items-center justify-between border-b border-[var(--border)] px-5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--fg)]">
                <Wand2 size={15} /> 局部微调画面
              </div>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setStep2Modal({ kind: 'closed' })}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--fg-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer"
              >
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
              <p className="text-xs leading-relaxed text-[var(--fg-muted)]">
                描述需要调整的镜头、字号或版式，系统会尽量保留其他镜头并刷新预览（如修改未通过检查，会自动保留原画面）。
              </p>
              <Textarea
                className="min-h-[180px] rounded-xl p-3.5 text-sm leading-relaxed"
                placeholder="例如：第 3 个镜头的表格字号太小，放大 20% 并把底部留白加大；最后总结页改成 3 列卡片展示..."
                value={step2Modal.prompt}
                disabled={isSubmitting}
                onChange={(e) =>
                  setStep2Modal({ kind: 'refine', prompt: e.target.value, phase: 'editing' })
                }
              />
            </div>
            <div className="flex h-14 shrink-0 items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-subtle)] px-5">
              <Button
                variant="outline"
                disabled={isSubmitting}
                onClick={() => setStep2Modal({ kind: 'closed' })}
              >
                取消
              </Button>
              <Button
                variant="default"
                disabled={isSubmitting || !step2Modal.prompt.trim()}
                onClick={() => void handleSubmitRefine()}
              >
                {isSubmitting ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                {isSubmitting ? '正在定向修改并校验...' : '应用修改'}
              </Button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Quick Narration Script Edit & Resync Modal */}
      {step2Modal.kind === 'script' && activeRun && (() => {
        const isLoading = step2Modal.phase === 'loading';
        const isSaving = step2Modal.phase === 'saving';
        const isDirty = step2Modal.draft.trim() !== step2Modal.initialDraft.trim();
        return (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
          onClick={() => !isSaving && setStep2Modal({ kind: 'closed' })}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="修改口播稿"
            className="flex max-h-[85vh] w-full max-w-[700px] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--bg)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex h-13 shrink-0 items-center justify-between border-b border-[var(--border)] px-5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--fg)]">
                <Mic size={15} /> 修改口播稿并重新配音
              </div>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => setStep2Modal({ kind: 'closed' })}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--fg-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer"
              >
                <X size={15} />
              </button>
            </div>
            <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto px-5 py-4">
              <p className="text-xs text-[var(--fg-muted)]">
                修改文字后点击「保存并重新配音」，系统会自动重合成人声、重新混音并同步更新字幕时间轴与剪辑预览。
              </p>
              {isLoading ? (
                <div className="flex h-48 items-center justify-center gap-2 text-xs text-[var(--fg-muted)]">
                  <Loader2 size={16} className="animate-spin" /> 正在读取口播稿...
                </div>
              ) : (
                <Textarea
                  className="min-h-[280px] rounded-xl p-3.5 text-sm leading-relaxed"
                  value={step2Modal.draft}
                  disabled={isSaving}
                  onChange={(e) =>
                    setStep2Modal({
                      kind: 'script',
                      draft: e.target.value,
                      initialDraft: step2Modal.initialDraft,
                      phase: 'editing',
                    })
                  }
                  placeholder="在此编辑纯文本口播稿..."
                />
              )}
              <div className="flex items-center justify-between text-[11px] text-[var(--fg-muted)]">
                <span>{!isLoading && !isDirty ? '尚未修改内容' : ''}</span>
                <span>当前 {step2Modal.draft.trim().length} 字</span>
              </div>
            </div>
            <div className="flex h-14 shrink-0 items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-subtle)] px-5">
              <Button
                variant="outline"
                disabled={isSaving}
                onClick={() => setStep2Modal({ kind: 'closed' })}
              >
                取消
              </Button>
              <Button
                variant="default"
                disabled={isLoading || isSaving || !step2Modal.draft.trim() || !isDirty}
                onClick={() => void handleSaveAndResyncNarration()}
              >
                {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Volume2 size={14} />}
                {isSaving ? '重新配音中...' : '保存并重新配音'}
              </Button>
            </div>
          </div>
        </div>
        );
      })()}
    </div>
  );
}
