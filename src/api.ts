import { ConsoleState, EnvStatus, ModelConfig, RunLogLine, RunTexts, TestTask, Verdict } from './types';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data?.message || `HTTP ${resp.status}`);
  }
  return data as T;
}

export const api = {
  getEnv: () => request<EnvStatus>('/api/env'),
  getState: () => request<ConsoleState>('/api/state'),
  updateSkillPath: (skillPath: string) =>
    request<{ ok: boolean; skillPath: string }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ skillPath }),
    }),
  saveModel: (model: Partial<ModelConfig>) =>
    request<{ ok: boolean; model: ModelConfig }>('/api/models', {
      method: 'POST',
      body: JSON.stringify(model),
    }),
  activateModel: (id: string) =>
    request<{ ok: boolean }>(`/api/models/${id}/activate`, { method: 'POST' }),
  deleteModel: (id: string) => request<{ ok: boolean }>(`/api/models/${id}`, { method: 'DELETE' }),
  fetchProviderModels: (payload: {
    endpoint: string;
    apiKey?: string;
    apiKeyEnv?: string;
    provider?: string;
  }) =>
    request<{ ok: boolean; models: string[]; latencyMs?: number; message: string }>(
      '/api/models/fetch-models',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  previewTts: (payload: {
    endpoint: string;
    apiKey?: string;
    apiKeyEnv?: string;
    modelId: string;
    voice: string;
    ttsStyle?: string;
    text?: string;
  }) =>
    request<{ ok: boolean; mime?: string; audioBase64?: string; latencyMs?: number; message?: string }>(
      '/api/models/tts-preview',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  renameRun: (id: string, title: string) =>
    request<{ ok: boolean; title: string }>(`/api/runs/${id}/title`, {
      method: 'PUT',
      body: JSON.stringify({ title }),
    }),
  parseFile: (payload: { fileName: string; base64: string }) =>
    request<{
      ok: boolean;
      fileName: string;
      fileType: string;
      text: string;
      chars: number;
      pages?: number;
      message?: string;
    }>('/api/files/parse', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  probeModel: (id: string) =>
    request<{ ok: boolean; envSet: boolean; latencyMs?: number; message: string }>(
      `/api/models/${id}/probe`,
      { method: 'POST' }
    ),
  getTask: (id: string) =>
    request<{ ok: boolean; task: TestTask }>(`/api/tasks/${encodeURIComponent(id)}`),
  saveTask: (task: Partial<TestTask>) =>
    request<{ ok: boolean; task: TestTask }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(task),
    }),
  createBatch: (payload: {
    taskId: string;
    generationModelIds: string[];
    ttsModelId?: string;
    asrModelId?: string;
  }) =>
    request<{ ok: boolean; runs: unknown[] }>('/api/runs/create-batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteRun: (id: string) => request<{ ok: boolean }>(`/api/runs/${id}`, { method: 'DELETE' }),
  saveNotes: (
    id: string,
    payload: { verdict?: Verdict; notes?: { feeling: string; highlights: string; issues: string } }
  ) =>
    request<{ ok: boolean }>(`/api/runs/${id}/notes`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  getRunTexts: (id: string) => request<{ ok: boolean; texts: RunTexts }>(`/api/runs/${id}/texts`),
  getRunLogs: (id: string) => request<{ ok: boolean; lines: RunLogLine[] }>(`/api/runs/${id}/logs`),
  saveRunFile: (
    id: string,
    path: 'brief.md' | 'narration-script.txt' | 'timeline.js' | 'index.html',
    content: string
  ) =>
    request<{ ok: boolean }>(`/api/runs/${id}/file`, {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    }),
  startRun: (id: string, resume = false) =>
    request<{ ok: boolean }>(`/api/runs/${id}/start`, {
      method: 'POST',
      body: JSON.stringify({ resume }),
    }),
  exportRun: (id: string) =>
    request<{ ok: boolean }>(`/api/runs/${id}/export`, { method: 'POST' }),
  cancelRun: (id: string) =>
    request<{ ok: boolean; cancelled: boolean }>(`/api/runs/${id}/cancel`, { method: 'POST' }),
  revealRunFile: (id: string) =>
    request<{ ok: boolean; path?: string; message?: string }>(`/api/runs/${id}/reveal`, {
      method: 'POST',
    }),
  refineRun: (id: string, instruction: string) =>
    request<{ ok: boolean; elapsedMs?: number; message?: string }>(`/api/runs/${id}/refine`, {
      method: 'POST',
      body: JSON.stringify({ instruction }),
    }),
  cleanupStorage: () =>
    request<{ ok: boolean; freedBytes: number; removedDirs: number }>('/api/storage/cleanup', {
      method: 'POST',
    }),
  execStep: (id: string, step: 'brief' | 'scene' | 'audio' | 'render_mp4') =>
    request<{ ok: boolean; log: string }>(`/api/runs/${id}/exec-step`, {
      method: 'POST',
      body: JSON.stringify({ step }),
    }),
  runQa: (id: string) =>
    request<{ ok: boolean; passed: boolean; output: string }>(`/api/runs/${id}/run-qa`, {
      method: 'POST',
    }),
  openEditor: (id: string) =>
    request<{ ok: boolean; url?: string; message?: string }>(`/api/runs/${id}/open-editor`, {
      method: 'POST',
    }),
  fileUrl: (runId: string, relPath: string) =>
    `/api/runs/${encodeURIComponent(runId)}/file?path=${encodeURIComponent(relPath)}`,
};
