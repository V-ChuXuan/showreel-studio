import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  DownloadCloud,
  Eye,
  EyeOff,
  HardDrive,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { ModelConfig, ModelRole } from '../types';
import { api } from '../api';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { Badge, Button, Field, Input, Select } from './ui/primitives';
import { cn } from '../lib/utils';

type ModelPreset = Omit<ModelConfig, 'id' | 'envConfigured' | 'isActive' | 'availableModels'> & {
  category: '官方直连' | '网关 / 中转' | '本地部署' | '内置';
  brandColor: string;
  mark: string;
};

interface VoiceOption {
  id: string;
  label: string;
}

const VOICE_CATALOG: Record<string, VoiceOption[]> = {
  mimo: [
    { id: '冰糖', label: '冰糖 · 亲切女声' },
    { id: '暖阳', label: '暖阳 · 温暖男声' },
    { id: '清风', label: '清风 · 清晰讲解' },
    { id: '朗润', label: '朗润 · 沉稳播音' },
  ],
  minimax: [
    { id: 'male-qn-qingse', label: '青涩青年 (男)' },
    { id: 'female-shaonv', label: '活力少女 (女)' },
    { id: 'presenter_male', label: '新闻播音 (男)' },
    { id: 'presenter_female', label: '亲切播音 (女)' },
    { id: 'audiobook_male_1', label: '沉稳旁白 (男)' },
    { id: 'audiobook_female_1', label: '温柔旁白 (女)' },
  ],
  google: [
    { id: 'Kore', label: 'Kore · 明亮女声' },
    { id: 'Puck', label: 'Puck · 轻快男声' },
    { id: 'Charon', label: 'Charon · 沉稳低音' },
    { id: 'Fenrir', label: 'Fenrir · 磁性男声' },
    { id: 'Aoede', label: 'Aoede · 柔和女声' },
    { id: 'Zephyr', label: 'Zephyr · 自然清澈' },
  ],
  openai: [
    { id: 'alloy', label: 'Alloy · 均衡中性' },
    { id: 'coral', label: 'Coral · 清晰自然' },
    { id: 'nova', label: 'Nova · 温暖女声' },
    { id: 'sage', label: 'Sage · 沉稳讲解' },
    { id: 'shimmer', label: 'Shimmer · 柔和明亮' },
    { id: 'onyx', label: 'Onyx · 低沉男声' },
  ],
  dashscope: [
    { id: 'longxiaochun_v2', label: '龙小淳 · 温和女声' },
    { id: 'longxiaoxia_v2', label: '龙小夏 · 清亮女声' },
    { id: 'longshuo_v2', label: '龙硕 · 沉稳男声' },
    { id: 'longlaotie_v2', label: '龙老铁 · 爽朗男声' },
  ],
};

function getVoicesForProvider(provider: string, endpoint: string): VoiceOption[] {
  const key = `${provider} ${endpoint}`.toLowerCase();
  if (key.includes('mimo') || key.includes('xiaomi')) return VOICE_CATALOG.mimo;
  if (key.includes('minimax')) return VOICE_CATALOG.minimax;
  if (key.includes('google') || key.includes('gemini')) return VOICE_CATALOG.google;
  if (key.includes('openai')) return VOICE_CATALOG.openai;
  if (key.includes('dashscope') || key.includes('aliyun') || key.includes('cosy')) {
    return VOICE_CATALOG.dashscope;
  }
  return [];
}

const BRAND_STYLE: Record<string, { bg: string; mark: string }> = {
  magpie: { bg: '#18181b', mark: 'MP' },
  xiaomi: { bg: '#ff6900', mark: 'MI' },
  mimo: { bg: '#ff6900', mark: 'MI' },
  anthropic: { bg: '#d97757', mark: 'CL' },
  openai: { bg: '#10a37f', mark: 'OA' },
  google: { bg: '#2563eb', mark: 'GM' },
  deepseek: { bg: '#4f46e5', mark: 'DS' },
  qwen: { bg: '#7c3aed', mark: 'QW' },
  dashscope: { bg: '#7c3aed', mark: 'QW' },
  zhipu: { bg: '#0284c7', mark: 'ZP' },
  moonshot: { bg: '#27272a', mark: 'KM' },
  kimi: { bg: '#27272a', mark: 'KM' },
  volcengine: { bg: '#0ea5e9', mark: 'DB' },
  minimax: { bg: '#e11d48', mark: 'MM' },
  openrouter: { bg: '#6366f1', mark: 'OR' },
  siliconflow: { bg: '#0891b2', mark: 'SF' },
  ollama: { bg: '#334155', mark: 'OL' },
  groq: { bg: '#f97316', mark: 'GQ' },
  local: { bg: '#475569', mark: 'LO' },
  funaudiollm: { bg: '#0d9488', mark: 'SV' },
  'motion-showreel': { bg: '#18181b', mark: 'SR' },
};

function getBrandStyle(provider: string) {
  const key = (provider || '').toLowerCase();
  for (const [k, v] of Object.entries(BRAND_STYLE)) {
    if (key.includes(k)) return v;
  }
  return {
    bg: '#52525b',
    mark: (provider || 'AI').trim().slice(0, 2).toUpperCase(),
  };
}

function latencyBadgeTone(ok: boolean, ms?: number) {
  if (!ok) return 'bg-red-500/10 text-red-600 border-red-500/20';
  if (ms === undefined) return 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20';
  if (ms < 300) return 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20';
  if (ms < 1000) return 'bg-amber-500/10 text-amber-700 border-amber-500/20';
  return 'bg-red-500/10 text-red-600 border-red-500/20';
}

const MODEL_PRESETS: Record<ModelRole, ModelPreset[]> = {
  generation: [
    {
      name: 'Magpie 本地网关',
      role: 'generation',
      provider: 'Magpie',
      modelId: 'auto/deepseek-v4.1-flash',
      endpoint: 'http://127.0.0.1:3425/v1',
      apiKeyEnv: '',
      notes: '本机 Magpie 网关免密调用，可一键拉取全部路由模型',
      category: '网关 / 中转',
      brandColor: '#18181b',
      mark: 'MP',
    },
    {
      name: 'Anthropic Claude',
      role: 'generation',
      provider: 'Anthropic',
      modelId: 'claude-sonnet-4-20250514',
      endpoint: 'https://api.anthropic.com/v1/messages',
      apiKeyEnv: 'ANTHROPIC_API_KEY',
      notes: '',
      category: '官方直连',
      brandColor: '#d97757',
      mark: 'CL',
    },
    {
      name: 'OpenAI',
      role: 'generation',
      provider: 'OpenAI',
      modelId: 'gpt-4.1',
      endpoint: 'https://api.openai.com/v1',
      apiKeyEnv: 'OPENAI_API_KEY',
      notes: '',
      category: '官方直连',
      brandColor: '#10a37f',
      mark: 'OA',
    },
    {
      name: 'Google Gemini',
      role: 'generation',
      provider: 'Google',
      modelId: 'gemini-2.5-pro',
      endpoint: 'https://generativelanguage.googleapis.com/v1beta',
      apiKeyEnv: 'GEMINI_API_KEY',
      notes: '',
      category: '官方直连',
      brandColor: '#2563eb',
      mark: 'GM',
    },
    {
      name: 'DeepSeek 官方',
      role: 'generation',
      provider: 'DeepSeek',
      modelId: 'deepseek-chat',
      endpoint: 'https://api.deepseek.com/v1',
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      notes: '',
      category: '官方直连',
      brandColor: '#4f46e5',
      mark: 'DS',
    },
    {
      name: '阿里百炼 Qwen',
      role: 'generation',
      provider: 'DashScope',
      modelId: 'qwen-max',
      endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKeyEnv: 'DASHSCOPE_API_KEY',
      notes: '',
      category: '官方直连',
      brandColor: '#7c3aed',
      mark: 'QW',
    },
    {
      name: '智谱 GLM',
      role: 'generation',
      provider: 'Zhipu',
      modelId: 'glm-4-plus',
      endpoint: 'https://open.bigmodel.cn/api/paas/v4',
      apiKeyEnv: 'ZHIPU_API_KEY',
      notes: '',
      category: '官方直连',
      brandColor: '#0284c7',
      mark: 'ZP',
    },
    {
      name: '月之暗面 Kimi',
      role: 'generation',
      provider: 'Moonshot',
      modelId: 'kimi-k2-0711-preview',
      endpoint: 'https://api.moonshot.cn/v1',
      apiKeyEnv: 'MOONSHOT_API_KEY',
      notes: '',
      category: '官方直连',
      brandColor: '#27272a',
      mark: 'KM',
    },
    {
      name: '火山方舟 豆包',
      role: 'generation',
      provider: 'Volcengine',
      modelId: 'doubao-seed-1-6-250615',
      endpoint: 'https://ark.cn-beijing.volces.com/api/v3',
      apiKeyEnv: 'ARK_API_KEY',
      notes: '',
      category: '官方直连',
      brandColor: '#0ea5e9',
      mark: 'DB',
    },
    {
      name: 'MiniMax 文本',
      role: 'generation',
      provider: 'MiniMax',
      modelId: 'MiniMax-M1',
      endpoint: 'https://api.minimaxi.com/v1',
      apiKeyEnv: 'MINIMAX_API_KEY',
      notes: '',
      category: '官方直连',
      brandColor: '#e11d48',
      mark: 'MM',
    },
    {
      name: 'OpenRouter',
      role: 'generation',
      provider: 'OpenRouter',
      modelId: 'anthropic/claude-sonnet-4',
      endpoint: 'https://openrouter.ai/api/v1',
      apiKeyEnv: 'OPENROUTER_API_KEY',
      notes: '',
      category: '网关 / 中转',
      brandColor: '#6366f1',
      mark: 'OR',
    },
    {
      name: '硅基流动 SiliconFlow',
      role: 'generation',
      provider: 'SiliconFlow',
      modelId: 'deepseek-ai/DeepSeek-V3',
      endpoint: 'https://api.siliconflow.cn/v1',
      apiKeyEnv: 'SILICONFLOW_API_KEY',
      notes: '',
      category: '网关 / 中转',
      brandColor: '#0891b2',
      mark: 'SF',
    },
    {
      name: 'Ollama 本地',
      role: 'generation',
      provider: 'Ollama',
      modelId: 'qwen2.5-coder:32b',
      endpoint: 'http://127.0.0.1:11434/v1',
      apiKeyEnv: '',
      notes: '',
      category: '本地部署',
      brandColor: '#334155',
      mark: 'OL',
    },
  ],
  tts: [
    {
      name: '小米 MiMo TTS',
      role: 'tts',
      provider: 'Xiaomi MiMo',
      modelId: 'mimo-v2.5-tts',
      endpoint: 'https://api.xiaomimimo.com/v1/chat/completions',
      apiKeyEnv: 'XIAOMI_MIMO_API_KEY',
      voice: '冰糖',
      ttsStyle: '培训讲解，语气亲切沉稳，语速适中。',
      speed: 1.0,
      notes: '支持中文自然音色与风格指令',
      category: '官方直连',
      brandColor: '#ff6900',
      mark: 'MI',
    },
    {
      name: 'MiniMax Speech-02 HD',
      role: 'tts',
      provider: 'MiniMax',
      modelId: 'speech-02-hd',
      endpoint: 'https://api.minimaxi.com/v1/t2a_v2',
      apiKeyEnv: 'MINIMAX_API_KEY',
      voice: 'male-qn-qingse',
      speed: 1.0,
      notes: '',
      category: '官方直连',
      brandColor: '#e11d48',
      mark: 'MM',
    },
    {
      name: 'Gemini 2.5 Flash TTS',
      role: 'tts',
      provider: 'Google',
      modelId: 'gemini-2.5-flash-preview-tts',
      endpoint: 'https://generativelanguage.googleapis.com/v1beta',
      apiKeyEnv: 'GEMINI_API_KEY',
      voice: 'Kore',
      speed: 1.0,
      notes: '',
      category: '官方直连',
      brandColor: '#2563eb',
      mark: 'GM',
    },
    {
      name: 'OpenAI gpt-4o-mini-tts',
      role: 'tts',
      provider: 'OpenAI',
      modelId: 'gpt-4o-mini-tts',
      endpoint: 'https://api.openai.com/v1/audio/speech',
      apiKeyEnv: 'OPENAI_API_KEY',
      voice: 'coral',
      speed: 1.0,
      notes: '',
      category: '官方直连',
      brandColor: '#10a37f',
      mark: 'OA',
    },
    {
      name: '阿里云 CosyVoice',
      role: 'tts',
      provider: 'DashScope',
      modelId: 'cosyvoice-v2',
      endpoint: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/text2audio',
      apiKeyEnv: 'DASHSCOPE_API_KEY',
      voice: 'longxiaochun_v2',
      speed: 1.0,
      notes: '',
      category: '官方直连',
      brandColor: '#7c3aed',
      mark: 'QW',
    },
  ],
  asr: [
    {
      name: 'Faster-Whisper 本地',
      role: 'asr',
      provider: 'Local',
      modelId: 'whisper-large-v3-turbo',
      endpoint: 'http://127.0.0.1:8000/v1/audio/transcriptions',
      apiKeyEnv: '',
      language: 'zh',
      wordTimestamps: true,
      notes: '',
      category: '本地部署',
      brandColor: '#475569',
      mark: 'LO',
    },
    {
      name: 'SenseVoice Small 本地',
      role: 'asr',
      provider: 'FunAudioLLM',
      modelId: 'iic/SenseVoiceSmall',
      endpoint: 'http://127.0.0.1:50000/api/v1/asr',
      apiKeyEnv: '',
      language: 'zh',
      wordTimestamps: true,
      notes: '',
      category: '本地部署',
      brandColor: '#0d9488',
      mark: 'SV',
    },
    {
      name: 'OpenAI Whisper',
      role: 'asr',
      provider: 'OpenAI',
      modelId: 'whisper-1',
      endpoint: 'https://api.openai.com/v1/audio/transcriptions',
      apiKeyEnv: 'OPENAI_API_KEY',
      language: 'zh',
      wordTimestamps: true,
      notes: '',
      category: '官方直连',
      brandColor: '#10a37f',
      mark: 'OA',
    },
    {
      name: 'Groq Whisper-v3-turbo',
      role: 'asr',
      provider: 'Groq',
      modelId: 'whisper-large-v3-turbo',
      endpoint: 'https://api.groq.com/openai/v1/audio/transcriptions',
      apiKeyEnv: 'GROQ_API_KEY',
      language: 'zh',
      wordTimestamps: true,
      notes: '',
      category: '网关 / 中转',
      brandColor: '#f97316',
      mark: 'GQ',
    },
    {
      name: '硅基流动 SenseVoice',
      role: 'asr',
      provider: 'SiliconFlow',
      modelId: 'FunAudioLLM/SenseVoiceSmall',
      endpoint: 'https://api.siliconflow.cn/v1/audio/transcriptions',
      apiKeyEnv: 'SILICONFLOW_API_KEY',
      language: 'zh',
      wordTimestamps: true,
      notes: '',
      category: '网关 / 中转',
      brandColor: '#0891b2',
      mark: 'SF',
    },
  ],
  audio: [
    {
      name: '内置合成器 score.mjs',
      role: 'audio',
      provider: 'motion-showreel',
      modelId: 'score.mjs',
      endpoint: '',
      apiKeyEnv: '',
      notes: '零依赖内置合成器',
      category: '内置',
      brandColor: '#18181b',
      mark: 'SR',
    },
    {
      name: 'Tone.js score.tone.js',
      role: 'audio',
      provider: 'motion-showreel',
      modelId: 'score.tone.js',
      endpoint: '',
      apiKeyEnv: '',
      notes: 'Web Audio / Tone.js 编曲引擎',
      category: '内置',
      brandColor: '#18181b',
      mark: 'TN',
    },
  ],
};

function getPresetsForRole(role: ModelRole): ModelPreset[] {
  return MODEL_PRESETS[role];
}

function blankModel(role: ModelRole): ModelConfig {
  return {
    id: `model-${Date.now()}`,
    name: '',
    role,
    provider: '',
    modelId: '',
    endpoint: '',
    apiKey: '',
    apiKeyEnv: '',
    availableModels: [],
    exposedModels: [],
    reasoningEffort: 'default',
    voice: role === 'tts' ? '' : undefined,
    ttsStyle: role === 'tts' ? '' : undefined,
    speed: role === 'tts' ? 1.0 : undefined,
    language: role === 'asr' ? 'zh' : undefined,
    wordTimestamps: role === 'asr' ? true : undefined,
    notes: '',
  };
}

function formatEndpointHost(ep: string) {
  if (!ep) return '内置引擎';
  try {
    return new URL(ep).host;
  } catch {
    return ep;
  }
}

export function ModelsEnvPage({ mode }: { mode: 'models' | 'env' }) {
  const { state, env, refreshState, refreshEnv, pushToast } = useWorkbenchStore();
  const [activeRole, setActiveRole] = useState<ModelRole>('generation');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ModelConfig>(() => blankModel('generation'));
  const [showApiKey, setShowApiKey] = useState(false);
  const [selectedPresetName, setSelectedPresetName] = useState('');
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [modelSearch, setModelSearch] = useState('');
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchingCardId, setFetchingCardId] = useState<string | null>(null);

  const [probingId, setProbingId] = useState<string | null>(null);
  const [probingAll, setProbingAll] = useState(false);
  const [probeMap, setProbeMap] = useState<
    Record<string, { ok: boolean; latencyMs?: number; message: string }>
  >({});

  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [checkingEnv, setCheckingEnv] = useState(false);
  const [showOptionalTools, setShowOptionalTools] = useState(false);

  const roleModels = useMemo(
    () => state.models.filter((m) => m.role === activeRole),
    [state.models, activeRole]
  );

  const activeModelId = useMemo(
    () => roleModels.find((m) => m.isActive)?.id || roleModels[0]?.id || '',
    [roleModels]
  );

  const draftVoiceOptions = useMemo(
    () => getVoicesForProvider(draft.provider, draft.endpoint),
    [draft.provider, draft.endpoint]
  );

  const filteredFetchedModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    if (!q) return fetchedModels;
    return fetchedModels.filter((m) => m.toLowerCase().includes(q));
  }, [fetchedModels, modelSearch]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && modalOpen) setModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen]);

  const openCreateModal = (preset?: ModelPreset) => {
    setEditingId(null);
    setFetchedModels([]);
    setModelSearch('');
    setShowApiKey(false);
    if (preset) {
      const { category: _c, brandColor: _b, mark: _m, ...rest } = preset;
      setDraft({ ...blankModel(activeRole), ...rest, apiKey: '', apiKeyEnv: '' });
      setSelectedPresetName(preset.name);
    } else {
      setDraft(blankModel(activeRole));
      setSelectedPresetName('');
    }
    setModalOpen(true);
  };

  const openEditModal = (m: ModelConfig) => {
    setEditingId(m.id);
    setDraft({ ...m, apiKey: m.apiKey || '', exposedModels: m.exposedModels || [] });
    setFetchedModels(m.availableModels || []);
    setModelSearch('');
    setShowApiKey(false);
    setSelectedPresetName('');
    setModalOpen(true);
  };

  const handleFetchModelsInModal = async () => {
    if (!draft.endpoint.trim()) {
      pushToast('请先填写 API Endpoint', 'error');
      return;
    }
    setFetchingModels(true);
    try {
      const res = await api.fetchProviderModels({
        endpoint: draft.endpoint,
        apiKey: draft.apiKey,
        apiKeyEnv: draft.apiKeyEnv,
        provider: draft.provider,
      });
      if (res.ok && res.models.length > 0) {
        setFetchedModels(res.models);
        setDraft((prev) => ({
          ...prev,
          availableModels: res.models,
          modelId: prev.modelId || res.models[0],
        }));
        pushToast(res.message, 'success');
      } else {
        pushToast(res.message || '未拉取到可用模型', 'error');
      }
    } finally {
      setFetchingModels(false);
    }
  };

  const handleFetchModelsForCard = async (m: ModelConfig) => {
    if (!m.endpoint) {
      pushToast('内置引擎无需拉取远程模型', 'error');
      return;
    }
    setFetchingCardId(m.id);
    try {
      const res = await api.fetchProviderModels({
        endpoint: m.endpoint,
        apiKey: m.apiKey,
        apiKeyEnv: m.apiKeyEnv,
        provider: m.provider,
      });
      if (res.ok && res.models.length > 0) {
        await api.saveModel({ ...m, availableModels: res.models });
        await refreshState();
        setProbeMap((prev) => ({
          ...prev,
          [m.id]: { ok: true, latencyMs: res.latencyMs, message: res.message },
        }));
        pushToast(res.message, 'success');
      } else {
        pushToast(res.message, 'error');
      }
    } finally {
      setFetchingCardId(null);
    }
  };

  const handleQuickPatchCard = async (m: ModelConfig, patch: Partial<ModelConfig>) => {
    await api.saveModel({ ...m, ...patch });
    await refreshState();
  };

  const handlePreviewVoice = async (
    key: string,
    payload: {
      endpoint: string;
      apiKey?: string;
      apiKeyEnv?: string;
      modelId: string;
      voice: string;
      ttsStyle?: string;
    }
  ) => {
    setPreviewingVoiceId(key);
    try {
      const res = await api.previewTts(payload);
      if (res.ok && res.audioBase64) {
        if (audioRef.current) {
          audioRef.current.pause();
        }
        const audio = new Audio(`data:${res.mime || 'audio/mpeg'};base64,${res.audioBase64}`);
        audioRef.current = audio;
        await audio.play();
        pushToast(`正在试听「${payload.voice}」(${res.latencyMs}ms)`, 'success');
      } else {
        pushToast(res.message || '试听失败', 'error');
      }
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setPreviewingVoiceId(null);
    }
  };

  const handleDuplicate = async (m: ModelConfig) => {
    await api.saveModel({
      ...m,
      id: `model-${Date.now()}`,
      name: `${m.name} (副本)`,
      isActive: false,
    });
    await refreshState();
    pushToast('已复制供应商配置', 'success');
  };

  const handleActivate = async (m: ModelConfig) => {
    await api.activateModel(m.id);
    await refreshState();
    pushToast(`已切换为当前默认：${m.name}`, 'success');
  };

  const handleDelete = async (m: ModelConfig) => {
    await api.deleteModel(m.id);
    await refreshState();
    pushToast('已删除', 'success');
  };

  const handleSaveModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim() || !draft.modelId.trim()) {
      pushToast('请填写名称与模型 ID', 'error');
      return;
    }
    await api.saveModel({
      ...draft,
      availableModels: fetchedModels.length > 0 ? fetchedModels : draft.availableModels,
    });
    await refreshState();
    setModalOpen(false);
    pushToast(editingId ? '配置已更新' : '已添加供应商', 'success');
  };

  const handleProbe = async (m: ModelConfig) => {
    setProbingId(m.id);
    try {
      const res = await api.probeModel(m.id);
      setProbeMap((prev) => ({
        ...prev,
        [m.id]: { ok: res.ok, latencyMs: res.latencyMs, message: res.message },
      }));
      pushToast(res.message, res.ok ? 'success' : 'error');
    } finally {
      setProbingId(null);
    }
  };

  const handleProbeAll = async () => {
    if (roleModels.length === 0) return;
    setProbingAll(true);
    try {
      await Promise.all(
        roleModels.map(async (m) => {
          const res = await api.probeModel(m.id);
          setProbeMap((prev) => ({
            ...prev,
            [m.id]: { ok: res.ok, latencyMs: res.latencyMs, message: res.message },
          }));
        })
      );
      pushToast(`已完成 ${roleModels.length} 个供应商测速`, 'success');
    } finally {
      setProbingAll(false);
    }
  };

  const formatBytes = (bytes?: number) => {
    if (!bytes || bytes <= 0) return '0 MB';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  if (mode === 'env') {
    const requiredTools = (env?.tools || []).filter((t) => (t.group || (t.status === 'optional' ? 'optional' : 'required')) === 'required');
    const optionalTools = (env?.tools || []).filter((t) => (t.group || (t.status === 'optional' ? 'optional' : 'required')) === 'optional');
    const missingCount = requiredTools.filter((t) => t.status === 'missing').length;
    const activeGenModel =
      state.models.find((m) => m.role === 'generation' && m.isActive) ||
      state.models.find((m) => m.role === 'generation');
    const activeTtsModel =
      state.models.find((m) => m.role === 'tts' && m.isActive) ||
      state.models.find((m) => m.role === 'tts');
    const keyModels = [activeGenModel, activeTtsModel].filter(Boolean) as ModelConfig[];

    const handleFullEnvCheck = async () => {
      setCheckingEnv(true);
      try {
        await refreshEnv();
        await Promise.all(
          keyModels.map(async (m) => {
            const res = await api.probeModel(m.id);
            setProbeMap((prev) => ({
              ...prev,
              [m.id]: { ok: res.ok, latencyMs: res.latencyMs, message: res.message },
            }));
          })
        );
        pushToast('环境与模型连通性检测完成', 'success');
      } finally {
        setCheckingEnv(false);
      }
    };

    return (
      <div className="h-full overflow-y-auto bg-[var(--bg)]">
        <div className="flex w-full flex-col gap-6 px-6 py-6">
          {/* Header & Engine Summary */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border)] pb-4">
            <div>
              <div className="flex items-center gap-2.5">
                <h2 className="text-base font-semibold text-[var(--fg)]">运行环境与健康状态</h2>
                <Badge variant={env?.ok && missingCount === 0 ? 'success' : 'danger'}>
                  {env?.ok && missingCount === 0 ? (
                    <>
                      <CheckCircle2 size={11} /> 核心依赖就绪
                    </>
                  ) : (
                    <>
                      <AlertTriangle size={11} /> 缺少 {missingCount} 项核心依赖
                    </>
                  )}
                </Badge>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-[var(--fg-muted)]">
                <span>
                  内置渲染引擎：{env?.engine?.name || 'motion-showreel'} v{env?.engine?.version || '0.2.0'}（已内置，免配置）
                </span>
                {env?.checkedAt && (
                  <span>
                    上次检测：{new Date(env.checkedAt).toLocaleTimeString('zh-CN', { hour12: false })}
                  </span>
                )}
              </div>
            </div>

            <Button size="sm" disabled={checkingEnv} onClick={handleFullEnvCheck}>
              <RefreshCw size={12} className={checkingEnv ? 'animate-spin' : ''} />
              {checkingEnv ? '检测中...' : '重新检测'}
            </Button>
          </div>

          {/* Core Required Dependencies */}
          <div className="flex flex-col gap-2">
            <div className="text-xs font-medium text-[var(--fg-muted)]">
              核心必需依赖（{requiredTools.filter((t) => t.status === 'ok').length}/{requiredTools.length}）
            </div>
            <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
              {requiredTools.map((tool, i) => (
                <div
                  key={tool.key || i}
                  className="flex items-center justify-between gap-4 px-4 py-3 text-[13px]"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--fg)]">{tool.label || tool.text}</div>
                    {tool.detail && (
                      <div className="mt-0.5 break-all font-mono text-[11px] text-[var(--fg-muted)]">
                        {tool.detail}
                      </div>
                    )}
                  </div>
                  <Badge variant={tool.status === 'ok' ? 'success' : 'danger'}>
                    {tool.status === 'ok' ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
                    {tool.status === 'ok' ? '正常' : '缺失'}
                  </Badge>
                </div>
              ))}
            </div>
          </div>

          {/* Active Model Connectivity */}
          <div className="flex flex-col gap-2">
            <div className="text-xs font-medium text-[var(--fg-muted)]">当前生效模型连通性</div>
            <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
              {keyModels.length === 0 ? (
                <div className="px-4 py-4 text-xs text-[var(--fg-muted)]">
                  尚未配置语言模型或配音模型，请前往「模型配置」添加。
                </div>
              ) : (
                keyModels.map((m) => {
                  const probe = probeMap[m.id];
                  return (
                    <div
                      key={m.id}
                      className="flex items-center justify-between gap-4 px-4 py-3 text-[13px]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-[var(--fg)]">
                            {m.role === 'generation' ? '语言模型' : 'AI 配音'}：{m.name}
                          </span>
                          <span className="truncate font-mono text-[11px] text-[var(--fg-muted)]">
                            {m.modelId}
                          </span>
                        </div>
                        {probe && !probe.ok && (
                          <div className="mt-0.5 text-[11px] text-red-600">{probe.message}</div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {probe ? (
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px]',
                              latencyBadgeTone(probe.ok, probe.latencyMs)
                            )}
                          >
                            {probe.ok
                              ? probe.latencyMs !== undefined
                                ? `${probe.latencyMs}ms`
                                : '已连通'
                              : '不可达'}
                          </span>
                        ) : (
                          <Badge variant={m.envConfigured ? 'success' : 'default'}>
                            {m.envConfigured ? '已配置' : '待配置'}
                          </Badge>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Local Storage & Runtime Overview */}
          {env?.storage && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-medium text-[var(--fg-muted)]">本地存储与运行态</div>
                {(env.storage.orphanBytes || 0) > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      const res = await api.cleanupStorage();
                      await refreshEnv();
                      pushToast(
                        `已清理 ${res.removedDirs} 个孤儿目录，释放 ${formatBytes(res.freedBytes)}`,
                        'success'
                      );
                    }}
                  >
                    <Trash2 size={12} /> 清理孤儿残留 ({formatBytes(env.storage.orphanBytes)})
                  </Button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-3">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)]">
                    <HardDrive size={12} /> 作品占用空间
                  </div>
                  <div className="mt-1 font-mono text-base font-semibold text-[var(--fg)]">
                    {formatBytes(env.storage.bytes)}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-3">
                  <div className="text-[11px] text-[var(--fg-muted)]">历史项目数</div>
                  <div className="mt-1 font-mono text-base font-semibold text-[var(--fg)]">
                    {env.storage.runsCount}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-3">
                  <div className="text-[11px] text-[var(--fg-muted)]">后台生成/导出中</div>
                  <div className="mt-1 font-mono text-base font-semibold text-[var(--fg)]">
                    {env.storage.activePipelinesCount}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-3">
                  <div className="text-[11px] text-[var(--fg-muted)]">活跃剪辑台</div>
                  <div className="mt-1 font-mono text-base font-semibold text-[var(--fg)]">
                    {env.storage.activeEditorsCount}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Optional Extensions (Collapsible) */}
          {optionalTools.length > 0 && (
            <div className="rounded-xl border border-[var(--border)]">
              <button
                type="button"
                onClick={() => setShowOptionalTools((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
              >
                <span>可选扩展能力（{optionalTools.length} 项，不影响正常出片）</span>
                <ChevronDown
                  size={14}
                  className={cn('transition-transform', showOptionalTools && 'rotate-180')}
                />
              </button>
              {showOptionalTools && (
                <div className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
                  {optionalTools.map((tool, i) => (
                    <div
                      key={tool.key || i}
                      className="flex items-center justify-between gap-4 px-4 py-3 text-[13px]"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--fg)]">{tool.label || tool.text}</div>
                        {tool.detail && (
                          <div className="mt-0.5 text-[11px] text-[var(--fg-muted)]">{tool.detail}</div>
                        )}
                      </div>
                      <Badge variant={tool.status === 'ok' ? 'success' : 'default'}>
                        {tool.status === 'ok' ? '已安装' : '可选'}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-[var(--bg)]">
      {/* Top Bar: Segmented Role Tabs + Batch Latency Test + Add Provider */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--border)] px-6">
        <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-1">
          {(
            [
              ['generation', '语言模型'],
              ['tts', 'TTS 语音'],
              ['asr', 'ASR 转录'],
              ['audio', '音频引擎'],
            ] as const
          ).map(([id, label]) => {
            const count = state.models.filter((m) => m.role === id).length;
            const active = activeRole === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveRole(id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors cursor-pointer',
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-2xs'
                    : 'text-[var(--fg-secondary)] hover:text-[var(--fg)]'
                )}
              >
                <span>{label}</span>
                <span
                  className={cn(
                    'font-mono text-xs',
                    active ? 'opacity-80' : 'text-[var(--fg-muted)]'
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {roleModels.length > 0 && (
            <Button variant="outline" disabled={probingAll} onClick={handleProbeAll}>
              <Activity size={14} className={probingAll ? 'animate-pulse' : ''} />
              {probingAll ? '测速中...' : '全部测速'}
            </Button>
          )}
          <Button variant="default" size="lg" onClick={() => openCreateModal()}>
            <Plus size={15} /> {activeRole === 'audio' ? '添加引擎' : '添加供应商'}
          </Button>
        </div>
      </div>

      {/* Main Provider Cards Grid */}
      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="flex w-full flex-col gap-7">
          {roleModels.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {roleModels.map((m) => {
                const isActive = m.id === activeModelId;
                const brand = getBrandStyle(m.provider);
                const probe = probeMap[m.id];
                const voices = m.role === 'tts' ? getVoicesForProvider(m.provider, m.endpoint) : [];
                const cachedModels = m.availableModels || [];

                return (
                  <div
                    key={m.id}
                    className={cn(
                      'group flex flex-col justify-between rounded-xl border p-4 transition-all',
                      isActive
                        ? 'border-[var(--accent)] bg-[var(--bg)] ring-1 ring-[var(--accent)]/15'
                        : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)]'
                    )}
                  >
                    <div>
                      {/* Card Header */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <div
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold text-white"
                            style={{ backgroundColor: brand.bg }}
                          >
                            {brand.mark}
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-[15px] font-semibold text-[var(--fg)]" title={m.name}>
                              {m.name}
                            </div>
                            <div className="mt-0.5 truncate text-xs text-[var(--fg-muted)]">
                              {m.provider || '自定义'} · {formatEndpointHost(m.endpoint)}
                            </div>
                          </div>
                        </div>

                        {isActive ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-1 text-xs font-medium text-emerald-600">
                            <Check size={12} /> 使用中
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleActivate(m)}
                            className="shrink-0 rounded-full border border-[var(--border)] px-2.5 py-1 text-xs font-medium text-[var(--fg-secondary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] cursor-pointer"
                          >
                            启用
                          </button>
                        )}
                      </div>

                      {/* Provider Model Pool Summary (Selection happens in PipelinePage) */}
                      <div className="mt-4 flex flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(m.exposedModels?.length || 0) > 0 ? (
                            <span className="inline-flex max-w-full truncate rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1 font-mono text-xs text-[var(--fg)]">
                              已启用 {m.exposedModels!.length} / {cachedModels.length || m.exposedModels!.length} 个模型
                            </span>
                          ) : cachedModels.length > 0 ? (
                            <span className="inline-flex max-w-full truncate rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1 font-mono text-xs text-[var(--fg)]">
                              {cachedModels.length} 个可用模型
                            </span>
                          ) : m.modelId ? (
                            <span className="inline-flex max-w-full truncate rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-1 font-mono text-xs text-[var(--fg)]">
                              {m.modelId}
                            </span>
                          ) : null}
                        </div>

                        {/* TTS Direct Voice Switcher on Card */}
                        {m.role === 'tts' && (
                          <div className="flex items-center gap-1.5">
                            {voices.length > 0 ? (
                              <Select
                                className="h-8 text-xs"
                                value={m.voice || ''}
                                onChange={(e) => handleQuickPatchCard(m, { voice: e.target.value })}
                              >
                                {m.voice && !voices.some((v) => v.id === m.voice) && (
                                  <option value={m.voice}>{m.voice}</option>
                                )}
                                {voices.map((v) => (
                                  <option key={v.id} value={v.id}>
                                    音色：{v.label}
                                  </option>
                                ))}
                              </Select>
                            ) : (
                              <span className="text-xs text-[var(--fg-muted)]">
                                音色：{m.voice || '默认'}
                              </span>
                            )}
                            {m.endpoint.includes('xiaomimimo.com') && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-8 shrink-0 px-2.5"
                                disabled={previewingVoiceId === m.id}
                                onClick={() =>
                                  handlePreviewVoice(m.id, {
                                    endpoint: m.endpoint,
                                    apiKey: m.apiKey,
                                    apiKeyEnv: m.apiKeyEnv,
                                    modelId: m.modelId,
                                    voice: m.voice || '冰糖',
                                    ttsStyle: m.ttsStyle,
                                  })
                                }
                              >
                                <Volume2 size={13} />
                                {previewingVoiceId === m.id ? '...' : '试听'}
                              </Button>
                            )}
                          </div>
                        )}

                        {/* Auth + Real Latency Status Row */}
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {m.apiKey || m.envConfigured ? (
                            m.apiKey || m.apiKeyEnv ? (
                              <Badge variant="success">
                                <ShieldCheck size={11} />
                                已配置密钥
                              </Badge>
                            ) : (
                              <Badge variant="default">免密 / 本地</Badge>
                            )
                          ) : (
                            <Badge variant="warning">
                              <ShieldCheck size={11} />
                              未填密钥
                            </Badge>
                          )}

                          {probe && (
                            <span
                              title={probe.message}
                              className={cn(
                                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium',
                                latencyBadgeTone(probe.ok, probe.latencyMs)
                              )}
                            >
                              <Activity size={10} />
                              {probe.ok
                                ? probe.latencyMs !== undefined
                                  ? `${probe.latencyMs}ms`
                                  : '可用'
                                : '连接失败'}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Card Footer Actions */}
                    <div className="mt-4 flex items-center justify-between border-t border-[var(--border)] pt-3">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={probingId === m.id}
                          onClick={() => handleProbe(m)}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[var(--fg-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw size={12} className={probingId === m.id ? 'animate-spin' : ''} />
                          测速
                        </button>
                        {m.endpoint && m.role !== 'audio' && (
                          <button
                            type="button"
                            disabled={fetchingCardId === m.id}
                            onClick={() => handleFetchModelsForCard(m)}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[var(--fg-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer disabled:opacity-50"
                            title="从供应商拉取最新模型列表"
                          >
                            <DownloadCloud
                              size={12}
                              className={fetchingCardId === m.id ? 'animate-pulse' : ''}
                            />
                            {cachedModels.length > 0 ? `模型(${cachedModels.length})` : '拉取模型'}
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(m)}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--fg-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer"
                          title="编辑"
                        >
                          <Pencil size={12} /> 编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDuplicate(m)}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--fg-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer"
                          title="复制"
                        >
                          <Copy size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(m)}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--fg-muted)] hover:bg-red-500/10 hover:text-red-600 cursor-pointer"
                          title="删除"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-strong)] py-10 text-center">
              <div className="text-sm font-medium text-[var(--fg)]">
                {activeRole === 'audio' ? '暂无已配置音频引擎' : '暂无已配置供应商'}
              </div>
              <Button className="mt-4" variant="default" onClick={() => openCreateModal()}>
                <Plus size={14} /> {activeRole === 'audio' ? '添加引擎' : '添加供应商'}
              </Button>
            </div>
          )}

          {/* Quick Presets Shelf */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--fg-muted)]">
              <Sparkles size={13} />
              <span>快速添加常用预设</span>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {getPresetsForRole(activeRole).map((preset) => {
                const alreadyAdded = roleModels.some(
                  (m) =>
                    m.provider === preset.provider ||
                    m.name === preset.name ||
                    (preset.modelId && m.modelId === preset.modelId) ||
                    (preset.endpoint && m.endpoint === preset.endpoint)
                );
                return (
                  <button
                    key={preset.name}
                    type="button"
                    onClick={() => openCreateModal(preset)}
                    className="flex items-center gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <span
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md font-mono text-[10px] font-bold text-white"
                      style={{ backgroundColor: preset.brandColor }}
                    >
                      {preset.mark}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-[var(--fg)]">
                          {preset.name}
                        </span>
                        {alreadyAdded && (
                          <span className="shrink-0 rounded bg-emerald-500/12 px-1.5 py-0.2 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                            已添加
                          </span>
                        )}
                      </div>
                      <div className="truncate text-[10px] text-[var(--fg-muted)]">
                        {preset.category}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Add / Edit Provider Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={() => setModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={editingId ? '编辑供应商配置' : '添加供应商'}
            className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--bg)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--border)] px-6">
              <div className="text-[15px] font-semibold text-[var(--fg)]">
                {editingId ? '编辑供应商配置' : '添加供应商'}
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--fg-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <form
              id="provider-modal-form"
              onSubmit={handleSaveModel}
              className="flex-1 overflow-y-auto px-6 py-5"
            >
              {!editingId && (
                <div className="mb-5">
                  <div className="mb-2 text-xs font-medium text-[var(--fg-muted)]">
                    选择供应商预设
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {getPresetsForRole(activeRole).map((preset) => {
                      const picked = selectedPresetName === preset.name;
                      return (
                        <button
                          key={preset.name}
                          type="button"
                          onClick={() => {
                            const { category: _c, brandColor: _b, mark: _m, ...rest } = preset;
                            setDraft((p) => ({
                              ...p,
                              ...rest,
                              id: p.id,
                              apiKey: p.apiKey || '',
                              apiKeyEnv: '',
                            }));
                            setSelectedPresetName(preset.name);
                            setFetchedModels([]);
                          }}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                            picked
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                              : 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--fg)] hover:border-[var(--border-strong)]'
                          )}
                        >
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: picked ? '#ffffff' : preset.brandColor }}
                          />
                          {preset.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="配置名称">
                  <Input
                    placeholder="如：Magpie 本地网关 / 小米 MiMo TTS"
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </Field>

                <Field label="服务商">
                  <Input
                    placeholder="如：Magpie / Xiaomi MiMo / OpenAI"
                    value={draft.provider}
                    onChange={(e) => setDraft({ ...draft, provider: e.target.value })}
                  />
                </Field>

                <Field label="API Endpoint" className="sm:col-span-2">
                  <Input
                    className="font-mono"
                    placeholder="https://... 或 http://127.0.0.1:..."
                    value={draft.endpoint}
                    onChange={(e) => setDraft({ ...draft, endpoint: e.target.value })}
                  />
                </Field>

                <Field label="API Key" className="sm:col-span-2">
                  <div className="relative flex items-center">
                    <Input
                      type={showApiKey ? 'text' : 'password'}
                      className="pr-10 font-mono"
                      placeholder="sk-...（本地免密可留空，保存在本机配置文件）"
                      value={draft.apiKey || ''}
                      onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((v) => !v)}
                      className="absolute right-2.5 flex h-7 w-7 items-center justify-center rounded text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
                      aria-label={showApiKey ? '隐藏密钥' : '显示密钥'}
                    >
                      {showApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </Field>

                {/* Model ID + Fetch Models Button */}
                <Field label="默认模型 ID" className="sm:col-span-2">
                  <div className="flex gap-2">
                    <Input
                      className="font-mono"
                      placeholder="点击右侧「拉取模型」自动获取，或手动输入"
                      value={draft.modelId}
                      onChange={(e) => setDraft({ ...draft, modelId: e.target.value })}
                    />
                    {activeRole !== 'audio' && (
                      <Button
                        type="button"
                        variant="outline"
                        className="shrink-0"
                        disabled={fetchingModels || !draft.endpoint.trim()}
                        onClick={handleFetchModelsInModal}
                      >
                        <DownloadCloud size={14} className={fetchingModels ? 'animate-pulse' : ''} />
                        {fetchingModels ? '拉取中...' : '拉取模型'}
                      </Button>
                    )}
                  </div>

                  {/* Fetched Models Exposure Multi-Select Picker */}
                  {fetchedModels.length > 0 && (() => {
                    const exposed = draft.exposedModels || [];
                    const toggleExpose = (id: string) => {
                      const exists = exposed.includes(id);
                      const next = exists
                        ? exposed.filter((item) => item !== id)
                        : [...exposed, id];
                      setDraft({
                        ...draft,
                        exposedModels: next,
                        modelId:
                          next.length > 0 && !next.includes(draft.modelId)
                            ? next[0]
                            : draft.modelId || id,
                      });
                    };
                    return (
                      <div className="mt-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-[11px] text-[var(--fg-muted)]">
                            <span className="font-medium text-[var(--fg)]">启用模型</span>
                            <span>
                              {exposed.length > 0
                                ? `已选 ${exposed.length} / ${fetchedModels.length}`
                                : `默认全部启用 (${fetchedModels.length})`}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-[11px]">
                            <button
                              type="button"
                              onClick={() =>
                                setDraft({
                                  ...draft,
                                  exposedModels: [...fetchedModels],
                                  modelId: draft.modelId || fetchedModels[0] || '',
                                })
                              }
                              className="text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
                            >
                              全选
                            </button>
                            {exposed.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setDraft({ ...draft, exposedModels: [] })}
                                className="text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
                              >
                                清空
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="mb-2 flex items-center gap-2 border-b border-[var(--border)] pb-1.5">
                          <Search size={13} className="text-[var(--fg-muted)]" />
                          <input
                            type="text"
                            value={modelSearch}
                            onChange={(e) => setModelSearch(e.target.value)}
                            placeholder={`在 ${fetchedModels.length} 个拉取到的模型中筛选...`}
                            className="w-full bg-transparent text-xs text-[var(--fg)] outline-none placeholder:text-[var(--fg-muted)]"
                          />
                        </div>

                        <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                          {filteredFetchedModels.map((id) => {
                            const selected = exposed.includes(id);
                            return (
                              <button
                                key={id}
                                type="button"
                                onClick={() => toggleExpose(id)}
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[11px] transition-colors cursor-pointer',
                                  selected
                                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                                    : 'border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] hover:border-[var(--border-strong)]'
                                )}
                              >
                                {selected && <Check size={11} className="shrink-0" />}
                                <span>{id}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                </Field>

                {/* TTS Voices & Style Prompt */}
                {activeRole === 'tts' && (
                  <>
                    <Field label="音色" className="sm:col-span-2">
                      <div className="flex gap-2">
                        <Input
                          className="font-mono"
                          placeholder="选择下方常用音色，或输入自定义音色 ID"
                          value={draft.voice ?? ''}
                          onChange={(e) => setDraft({ ...draft, voice: e.target.value })}
                        />
                        {draft.endpoint.includes('xiaomimimo.com') && (
                          <Button
                            type="button"
                            variant="outline"
                            className="shrink-0"
                            disabled={previewingVoiceId === 'modal'}
                            onClick={() =>
                              handlePreviewVoice('modal', {
                                endpoint: draft.endpoint,
                                apiKey: draft.apiKey,
                                apiKeyEnv: draft.apiKeyEnv,
                                modelId: draft.modelId,
                                voice: draft.voice || '冰糖',
                                ttsStyle: draft.ttsStyle,
                              })
                            }
                          >
                            <Volume2 size={14} />
                            {previewingVoiceId === 'modal' ? '合成中...' : '试听音色'}
                          </Button>
                        )}
                      </div>
                      {draftVoiceOptions.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {draftVoiceOptions.map((v) => {
                            const picked = draft.voice === v.id;
                            return (
                              <button
                                key={v.id}
                                type="button"
                                onClick={() => setDraft({ ...draft, voice: v.id })}
                                className={cn(
                                  'rounded-md border px-2.5 py-1 text-xs transition-colors cursor-pointer',
                                  picked
                                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                                    : 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--fg)] hover:border-[var(--border-strong)]'
                                )}
                              >
                                {v.label}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </Field>

                    <Field label="语气风格指令（可选，适用于 MiMo 等指令型 TTS）" className="sm:col-span-2">
                      <Input
                        placeholder="如：培训讲解，语气亲切沉稳，语速适中。"
                        value={draft.ttsStyle ?? ''}
                        onChange={(e) => setDraft({ ...draft, ttsStyle: e.target.value })}
                      />
                    </Field>
                  </>
                )}

                {activeRole === 'asr' && (
                  <>
                    <Field label="识别语言">
                      <Input
                        className="font-mono"
                        value={draft.language ?? 'zh'}
                        onChange={(e) => setDraft({ ...draft, language: e.target.value })}
                      />
                    </Field>
                    <div className="flex items-end pb-2">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-[var(--fg)]">
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-[var(--accent)]"
                          checked={Boolean(draft.wordTimestamps)}
                          onChange={(e) =>
                            setDraft({ ...draft, wordTimestamps: e.target.checked })
                          }
                        />
                        词级时间戳
                      </label>
                    </div>
                  </>
                )}

                <Field label="备注" className="sm:col-span-2">
                  <Input
                    placeholder="可选"
                    value={draft.notes}
                    onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                  />
                </Field>
              </div>
            </form>

            <div className="flex h-14 shrink-0 items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--bg-subtle)] px-6">
              <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                取消
              </Button>
              <Button type="submit" form="provider-modal-form" variant="default" size="lg">
                {editingId ? '保存修改' : '确认添加'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
