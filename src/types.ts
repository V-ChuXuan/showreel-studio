export type ModelRole = 'generation' | 'tts' | 'asr' | 'audio';

export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high';

export interface ModelConfig {
  id: string;
  name: string;
  role: ModelRole;
  provider: string;
  modelId: string;
  endpoint: string;
  apiKey?: string;
  apiKeyEnv: string;
  envConfigured?: boolean;
  isActive?: boolean;
  availableModels?: string[];
  exposedModels?: string[];
  reasoningEffort?: ReasoningEffort;
  voice?: string;
  ttsStyle?: string;
  speed?: number;
  language?: string;
  wordTimestamps?: boolean;
  notes: string;
}

export type Orientation = 'landscape' | 'portrait' | 'square';
export type AudioSource = 'ai' | 'user' | 'none';
export type NarrationMode = 'none' | 'tts' | 'recording';

export interface TestTask {
  id: string;
  name: string;
  inputContent: string;
  inputFileName?: string;
  narrationScript: string;
  duration: number;
  orientation: Orientation;
  resolution: string;
  fps: 30 | 60;
  music: AudioSource;
  soundEffects: AudioSource;
  narration: NarrationMode;
  subtitles?: boolean;
  enhancements?: string[];
  reasoningEffort?: ReasoningEffort;
  generationModelOverride?: string;
  ttsVoiceOverride?: string;
  style: string;
  createdAt: string;
  updatedAt: string;
}

export type Verdict = 'keep' | 'backup' | 'drop' | 'pending';

export interface RunArtifacts {
  dirExists: boolean;
  milestones: {
    hasInput: boolean;
    hasBrief: boolean;
    hasStyleFrames: boolean;
    hasNarrationAudio: boolean;
    hasSource: boolean;
    hasVideo: boolean;
    hasQa: boolean;
  };
  files: {
    directionsImage: string | null;
    qaImages: string[];
    narrationAudio: string | null;
    finalAudio: string | null;
    subtitlesSrt?: string | null;
    videos: string[];
  };
  coverImage?: string | null;
  durationSec?: number;
  sizeBytes?: number;
  editorUrl: string | null;
}

export type RunStatus = 'queued' | 'running' | 'ready' | 'exporting' | 'done' | 'failed';

// Full text of the run files shown in the debug panel, fetched on demand from /api/runs/:id/texts
export interface RunTexts {
  brief: string | null;
  narration: string | null;
  timeline: string | null;
  html: string | null;
  prompt: string | null;
}

export interface StepRecord {
  status: 'pending' | 'running' | 'done' | 'failed';
  startedAt?: string;
  endedAt?: string;
  elapsedMs?: number;
  summary?: string;
  error?: string | null;
}

export interface TestRun {
  id: string;
  batchId: string;
  taskId: string;
  taskName: string;
  title: string;
  modelId: string;
  modelName: string;
  reasoningEffort?: ReasoningEffort;
  enhancements?: string[];
  ttsModelId?: string;
  ttsModelName?: string;
  asrModelId?: string;
  asrModelName?: string;
  workDir: string;
  createdAt: string;
  status?: RunStatus;
  currentStep?: string | null;
  error?: string | null;
  steps?: Record<string, StepRecord>;
  timings?: {
    brief?: number;
    scene?: number;
    audio?: number;
    render_mp4?: number;
    totalMs?: number;
  };
  verdict: Verdict;
  notes: {
    feeling: string;
    highlights: string;
    issues: string;
  };
  lastQaOutput: string;
  lastQaPassed: boolean | null;
  artifacts: RunArtifacts;
}

export interface RunLogLine {
  id: string;
  time: string;
  runId: string;
  runTitle?: string;
  step: string;
  text: string;
}

export interface EnvToolItem {
  key?: string;
  label?: string;
  detail?: string;
  status: 'ok' | 'missing' | 'optional';
  group?: 'required' | 'optional';
  text: string;
}

export interface EnvStatus {
  skillExists: boolean;
  skillPath: string;
  engine?: {
    name: string;
    version: string;
    bundled: boolean;
  };
  storage?: {
    bytes: number;
    orphanBytes?: number;
    orphanDirsCount?: number;
    runsCount: number;
    activePipelinesCount: number;
    activeEditorsCount: number;
  };
  ok: boolean;
  tools: EnvToolItem[];
  rawOutput: string;
  checkedAt: string;
}

export interface EnhancementItem {
  id: string;
  name: string;
  shortName: string;
  stage: string;
  description: string;
}

export interface ConsoleState {
  skillPath: string;
  enhancementsCatalog?: EnhancementItem[];
  models: ModelConfig[];
  tasks: TestTask[];
  runs: TestRun[];
}
