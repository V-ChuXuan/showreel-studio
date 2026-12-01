import { create } from 'zustand';
import {
  AudioSource,
  ConsoleState,
  EnvStatus,
  NarrationMode,
  Orientation,
  ReasoningEffort,
  TestRun,
  Verdict,
} from '../types';
import { api } from '../api';

export interface AttachedDocDraft {
  name: string;
  fileType: string;
  chars: number;
  pages?: number;
  text: string;
}

export interface CreatorDraft {
  titleInput: string;
  content: string;
  attachedDoc: AttachedDocDraft | null;
  orientation: Orientation;
  style: string;
  durationMode: 'auto' | 'custom';
  customDuration: string;
  genChoiceKey: string;
  reasoningEffort: ReasoningEffort;
  music: AudioSource;
  narration: NarrationMode;
  subtitles: boolean;
  enhancements: string[];
  narrationScript: string;
  ttsId: string;
  ttsVoice: string;
  asrId: string;
}

const INITIAL_CREATOR_DRAFT: CreatorDraft = {
  titleInput: '',
  content: '',
  attachedDoc: null,
  orientation: 'landscape',
  style: '',
  durationMode: 'auto',
  customDuration: '',
  genChoiceKey: '',
  reasoningEffort: 'default',
  music: 'ai',
  narration: 'none',
  subtitles: true,
  enhancements: [],
  narrationScript: '',
  ttsId: '',
  ttsVoice: '',
  asrId: '',
};

export type MainNav = 'pipeline' | 'projects' | 'logs' | 'models' | 'enhancements' | 'env';
export type PipelineStep = 1 | 2 | 3;
export type ThemeMode = 'light' | 'dark';
export type AccentColor = 'zinc' | 'blue' | 'amber' | 'emerald';

export interface LiveLogLine {
  id: string;
  type?: 'log' | 'state';
  time: string;
  runId?: string;
  runTitle?: string;
  step: string;
  text: string;
}

export interface ToastItem {
  id: number;
  message: string;
  type: 'success' | 'error';
}

const savedTheme = (localStorage.getItem('sr-theme') as ThemeMode) || 'light';
const savedAccent = (localStorage.getItem('sr-accent') as AccentColor) || 'zinc';
const savedDebug = localStorage.getItem('sr-debug') === '1';
const savedDisabledEnhancements: string[] = (() => {
  try {
    const raw = localStorage.getItem('sr-disabled-enhancements');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
})();

function applyTheme(theme: ThemeMode, accent: AccentColor) {
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.setAttribute('data-accent', accent);
  localStorage.setItem('sr-theme', theme);
  localStorage.setItem('sr-accent', accent);
}
applyTheme(savedTheme, savedAccent);

interface WorkbenchStore {
  activeNav: MainNav;
  pipelineStep: PipelineStep;
  activeRunId: string;
  theme: ThemeMode;
  accent: AccentColor;
  debugMode: boolean;
  state: ConsoleState;
  env: EnvStatus | null;
  backendError: string | null;
  busyMap: Record<string, string>;
  liveLines: LiveLogLine[];
  liveConnected: boolean;
  toasts: ToastItem[];
  creatorDraft: CreatorDraft;
  disabledEnhancements: string[];

  setActiveNav: (nav: MainNav) => void;
  setPipelineStep: (step: PipelineStep) => void;
  setActiveRunId: (id: string) => void;
  setTheme: (theme: ThemeMode) => void;
  setAccent: (accent: AccentColor) => void;
  setDebugMode: (enabled: boolean) => void;
  patchCreatorDraft: (patch: Partial<CreatorDraft>) => void;
  setPluginEnabled: (id: string, enabled: boolean) => void;
  setDisabledEnhancements: (ids: string[]) => void;
  resetCreatorDraft: () => void;
  loadDraftFromRun: (run: TestRun) => Promise<boolean>;
  clearLogs: () => void;
  pushLiveLine: (line: Omit<LiveLogLine, 'id'>) => void;
  setLiveConnected: (connected: boolean) => void;
  pushToast: (message: string, type?: 'success' | 'error') => void;
  refreshState: () => Promise<void>;
  refreshEnv: () => Promise<void>;
  execStep: (runId: string, step: 'brief' | 'scene' | 'audio' | 'render_mp4') => Promise<boolean>;
  runGenerationPipeline: (runId: string, resume?: boolean) => Promise<void>;
  runExportPipeline: (runId: string) => Promise<void>;
  runQa: (runId: string) => Promise<boolean>;
  ensureEditor: (run: TestRun, popout?: boolean) => Promise<string | null>;
  saveVerdict: (run: TestRun, verdict: Verdict, feeling?: string) => Promise<void>;
}

export const useWorkbenchStore = create<WorkbenchStore>((set, get) => ({
  activeNav: 'pipeline',
  pipelineStep: 1,
  activeRunId: '',
  theme: savedTheme,
  accent: savedAccent,
  debugMode: savedDebug,
  state: { skillPath: '', models: [], tasks: [], runs: [] },
  env: null,
  backendError: null,
  busyMap: {},
  liveLines: [],
  liveConnected: false,
  toasts: [],
  creatorDraft: { ...INITIAL_CREATOR_DRAFT },
  disabledEnhancements: [...savedDisabledEnhancements],

  setActiveNav: (activeNav) => set({ activeNav }),
  setPipelineStep: (pipelineStep) => set({ pipelineStep }),
  setActiveRunId: (activeRunId) => set({ activeRunId }),

  patchCreatorDraft: (patch) =>
    set((s) => ({ creatorDraft: { ...s.creatorDraft, ...patch } })),

  setPluginEnabled: (id, enabled) =>
    set((s) => {
      const nextDisabled = enabled
        ? s.disabledEnhancements.filter((item) => item !== id)
        : Array.from(new Set([...s.disabledEnhancements, id]));
      try {
        localStorage.setItem('sr-disabled-enhancements', JSON.stringify(nextDisabled));
      } catch {
        // ignore storage quota errors
      }
      return {
        disabledEnhancements: nextDisabled,
        creatorDraft: enabled
          ? s.creatorDraft
          : {
              ...s.creatorDraft,
              enhancements: s.creatorDraft.enhancements.filter((item) => item !== id),
            },
      };
    }),

  setDisabledEnhancements: (ids) =>
    set((s) => {
      const unique = Array.from(new Set(ids));
      const disabledSet = new Set(unique);
      try {
        localStorage.setItem('sr-disabled-enhancements', JSON.stringify(unique));
      } catch {
        // ignore storage quota errors
      }
      return {
        disabledEnhancements: unique,
        creatorDraft: {
          ...s.creatorDraft,
          enhancements: s.creatorDraft.enhancements.filter((item) => !disabledSet.has(item)),
        },
      };
    }),

  resetCreatorDraft: () =>
    set((s) => ({
      creatorDraft: {
        ...INITIAL_CREATOR_DRAFT,
        orientation: s.creatorDraft.orientation,
        genChoiceKey: s.creatorDraft.genChoiceKey,
        reasoningEffort: s.creatorDraft.reasoningEffort,
        music: s.creatorDraft.music,
        narration: s.creatorDraft.narration,
        subtitles: s.creatorDraft.subtitles,
        enhancements: [],
        ttsId: s.creatorDraft.ttsId,
        ttsVoice: s.creatorDraft.ttsVoice,
        asrId: s.creatorDraft.asrId,
      },
    })),

  loadDraftFromRun: async (run) => {
    const s = get();
    let task = s.state.tasks.find((t) => t.id === run.taskId);
    if (run.taskId) {
      try {
        const res = await api.getTask(run.taskId);
        if (res?.task) task = res.task;
      } catch {
        // fallback to lightweight task metadata already in state
      }
    }

    const rawContent = task?.inputContent || '';
    let content = rawContent;
    let attachedDoc: AttachedDocDraft | null = null;

    if (task?.inputFileName) {
      const marker = `【文档内容：${task.inputFileName}】\n`;
      const idx = rawContent.indexOf(marker);
      if (idx >= 0) {
        const before = rawContent
          .slice(0, idx)
          .replace(/^【用户补充要求】\n?/, '')
          .trim();
        const docText = rawContent.slice(idx + marker.length).trim();
        const ext = task.inputFileName.split('.').pop()?.toUpperCase() || 'DOC';
        content = before;
        attachedDoc = {
          name: task.inputFileName,
          fileType: ext,
          chars: docText.length,
          text: docText,
        };
      } else if (rawContent.trim()) {
        const ext = task.inputFileName.split('.').pop()?.toUpperCase() || 'DOC';
        content = '';
        attachedDoc = {
          name: task.inputFileName,
          fileType: ext,
          chars: rawContent.trim().length,
          text: rawContent.trim(),
        };
      }
    }

    const genModel = s.state.models.find((m) => m.id === run.modelId);
    const genModelId = task?.generationModelOverride || genModel?.modelId || '';
    const genChoiceKey = genModel && genModelId ? `${genModel.id}::${genModelId}` : s.creatorDraft.genChoiceKey;

    const baseTitle = (run.title || run.taskName || '').replace(/（微调）$/, '').trim();
    set({
      creatorDraft: {
        titleInput: baseTitle ? `${baseTitle}（微调）` : '',
        content,
        attachedDoc,
        orientation: task?.orientation || 'landscape',
        style: task?.style || '',
        durationMode: task && task.duration > 0 ? 'custom' : 'auto',
        customDuration: task && task.duration > 0 ? String(task.duration) : '',
        genChoiceKey,
        reasoningEffort: run.reasoningEffort || task?.reasoningEffort || 'default',
        music: task?.music || 'ai',
        narration: task?.narration || (run.ttsModelId ? 'tts' : 'none'),
        subtitles: task?.subtitles ?? true,
        enhancements: Array.isArray(run.enhancements)
          ? [...run.enhancements]
          : Array.isArray(task?.enhancements)
          ? [...task.enhancements]
          : [],
        narrationScript: task?.narrationScript || '',
        ttsId: run.ttsModelId || s.creatorDraft.ttsId,
        ttsVoice: task?.ttsVoiceOverride || s.creatorDraft.ttsVoice,
        asrId: run.asrModelId || s.creatorDraft.asrId,
      },
      activeRunId: '',
      pipelineStep: 1,
      activeNav: 'pipeline',
    });
    return Boolean(attachedDoc || content.trim());
  },

  setTheme: (theme) => {
    applyTheme(theme, get().accent);
    set({ theme });
  },

  setAccent: (accent) => {
    applyTheme(get().theme, accent);
    set({ accent });
  },

  setDebugMode: (debugMode) => {
    localStorage.setItem('sr-debug', debugMode ? '1' : '0');
    set((s) => ({
      debugMode,
      activeNav:
        !debugMode && (s.activeNav === 'logs' || s.activeNav === 'env') ? 'pipeline' : s.activeNav,
    }));
  },

  clearLogs: () => set({ liveLines: [] }),

  pushLiveLine: (line) =>
    set((s) => ({
      liveLines: [
        ...s.liveLines.slice(-299),
        { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, ...line },
      ],
    })),

  setLiveConnected: (liveConnected) => set({ liveConnected }),

  pushToast: (message, type = 'success') => {
    const id = Date.now() + Math.random();
    set((s) => ({ toasts: [...s.toasts, { id, message, type }] }));
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 3000);
  },

  refreshState: async () => {
    try {
      const next = await api.getState();
      set((s) => ({
        state: next,
        backendError: null,
        activeRunId:
          s.activeRunId && next.runs.some((r) => r.id === s.activeRunId)
            ? s.activeRunId
            : s.pipelineStep === 1 && s.activeRunId === ''
            ? ''
            : next.runs[0]?.id || '',
      }));
    } catch (err) {
      set({ backendError: `后端未连接 (${(err as Error).message})` });
    }
  },

  refreshEnv: async () => {
    try {
      const next = await api.getEnv();
      set({ env: next });
    } catch {
      // handled by backendError
    }
  },

  execStep: async (runId, step) => {
    set((s) => ({ busyMap: { ...s.busyMap, [runId]: step } }));
    try {
      const res = await api.execStep(runId, step);
      await get().refreshState();
      if (!res.ok) {
        get().pushToast(`${step} 失败，请在运行日志查看`, 'error');
        return false;
      }
      return true;
    } catch (err) {
      get().pushToast((err as Error).message, 'error');
      return false;
    } finally {
      set((s) => {
        const nextBusy = { ...s.busyMap };
        delete nextBusy[runId];
        return { busyMap: nextBusy };
      });
    }
  },

  runGenerationPipeline: async (runId, resume = false) => {
    try {
      await api.startRun(runId, resume);
      await get().refreshState();
    } catch (err) {
      get().pushToast(`启动生成失败：${(err as Error).message}`, 'error');
    }
  },

  runExportPipeline: async (runId) => {
    try {
      await api.exportRun(runId);
      await get().refreshState();
    } catch (err) {
      get().pushToast(`启动导出失败：${(err as Error).message}`, 'error');
    }
  },

  runQa: async (runId) => {
    set((s) => ({ busyMap: { ...s.busyMap, [runId]: 'qa' } }));
    try {
      const res = await api.runQa(runId);
      await get().refreshState();
      return Boolean(res.passed);
    } catch (err) {
      get().pushToast((err as Error).message, 'error');
      return false;
    } finally {
      set((s) => {
        const nextBusy = { ...s.busyMap };
        delete nextBusy[runId];
        return { busyMap: nextBusy };
      });
    }
  },

  ensureEditor: async (run, popout = false) => {
    const liveUrl = run.artifacts.editorUrl;
    if (liveUrl) {
      if (popout) window.open(liveUrl, '_blank', 'noopener');
      return liveUrl;
    }
    set((s) => ({ busyMap: { ...s.busyMap, [run.id]: 'editor' } }));
    try {
      const res = await api.openEditor(run.id);
      if (res.ok && res.url) {
        await get().refreshState();
        if (popout) window.open(res.url, '_blank', 'noopener');
        return res.url;
      }
      get().pushToast(res.message || '启动剪辑工作台失败', 'error');
      return null;
    } finally {
      set((s) => {
        const nextBusy = { ...s.busyMap };
        delete nextBusy[run.id];
        return { busyMap: nextBusy };
      });
    }
  },

  saveVerdict: async (run, verdict, feeling) => {
    await api.saveNotes(run.id, {
      verdict,
      notes: { ...run.notes, feeling: feeling ?? run.notes.feeling },
    });
    await get().refreshState();
  },
}));
