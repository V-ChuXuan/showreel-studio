// Load repo-root .env before store.mjs and runner.mjs read process.env.
import './env.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseBase64Document } from './doc-parser.mjs';
import { createWorkspaceStore } from './store.mjs';
import { ENHANCEMENT_CATALOG, normalizeEnhancements } from './enhancements.mjs';
import {
  beginRunExecution,
  cancelRunExecution,
  emitLiveLog,
  endRunExecution,
  formatFriendlyError,
  readRunLogLines,
  refineRunScene,
  registerRunLogDir,
  subscribeLiveLogs,
} from './runner.mjs';
import {
  buildTaskPrompt,
  cleanupOrphanRunDirs,
  createEditorManager,
  executePipelineStep,
  runEnvCheck,
  runQualityCheck,
  readRunTexts,
  scanRunArtifacts,
  serveRunFile,
} from './pipeline.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT_DIR, 'workspace-data');
const RUNS_DIR = path.join(DATA_DIR, 'runs');
const PORT = Number(process.env.CONSOLE_API_PORT || 5189);
const MAX_BODY_BYTES = 35 * 1024 * 1024;

fs.mkdirSync(RUNS_DIR, { recursive: true });

export const workspaceStore = createWorkspaceStore({
  dataDir: DATA_DIR,
  storeFile: path.join(DATA_DIR, 'store.json'),
});
const editorManager = createEditorManager();
const activePipelines = new Set();

// On startup, any run that was mid-flight belongs to a dead process: mark it and its running step as failed
workspaceStore.update((store) => {
  for (const run of store.runs) {
    if (run.workDir) registerRunLogDir(run.id, run.workDir);
    if (['queued', 'running', 'exporting'].includes(run.status)) {
      run.status = 'failed';
      run.error = '本地服务重启导致该任务中断，可点击重新生成继续';
      run.currentStep = null;
    }
    for (const record of Object.values(run.steps || {})) {
      if (record?.status === 'running') {
        record.status = 'failed';
        record.error = '本地服务重启导致该步骤中断';
      }
    }
  }
});

function notifyStateChanged(runId) {
  emitLiveLog({ type: 'state', runId, step: 'state', text: '' });
}

// Explicit Run lifecycle transition table & invariant enforcer.
// Guarantees terminal/idle states never retain stale `currentStep`, and active states clear stale `error`.
const RUN_TRANSITIONS = Object.freeze({
  queued: ['running', 'failed'],
  running: ['ready', 'failed'],
  ready: ['running', 'exporting', 'failed'],
  exporting: ['done', 'ready', 'failed'],
  done: ['running', 'exporting', 'ready', 'failed'],
  failed: ['running', 'exporting', 'ready'],
});

function transitionRun(runId, nextStatus, patch = {}) {
  updateRun(runId, (current) => {
    const prevStatus = current.status || 'queued';
    const allowed = RUN_TRANSITIONS[prevStatus];
    if (allowed && prevStatus !== nextStatus && !allowed.includes(nextStatus)) {
      console.warn(`[run-fsm] Unexpected transition ${prevStatus} -> ${nextStatus} for ${runId}`);
    }
    const isActive = nextStatus === 'running' || nextStatus === 'exporting';
    return {
      ...current,
      ...patch,
      status: nextStatus,
      currentStep: isActive ? (patch.currentStep ?? current.currentStep ?? null) : null,
      error: isActive ? null : (patch.error !== undefined ? patch.error : current.error ?? null),
    };
  });
  notifyStateChanged(runId);
}

// Steps that change picture/audio sources invalidate a running editor.mjs (it snapshots duration and tracks at startup)
const SOURCE_STEPS = new Set(['brief', 'scene', 'audio']);

function markRunFailed(runId, message) {
  transitionRun(runId, 'failed', { error: formatFriendlyError(message) });
}

async function runBackendStep(runId, step, { accumulate = false } = {}) {
  const store = workspaceStore.read();
  const run = getRun(store, runId);
  if (!run) return { ok: false, log: '未找到该任务记录', elapsedMs: 0 };
  const task = store.tasks.find((item) => item.id === run.taskId);
  if (!task) return { ok: false, log: '未找到关联任务规格', elapsedMs: 0 };
  const genModel = store.models.find((model) => model.id === run.modelId);
  const ttsModel = store.models.find((model) => model.id === run.ttsModelId);
  const asrModel =
    store.models.find((model) => model.id === run.asrModelId) ||
    store.models.find((model) => model.role === 'asr' && model.isActive) ||
    store.models.find((model) => model.role === 'asr') ||
    null;
  const runTitle = run.title || run.taskName;
  if (run.workDir) registerRunLogDir(run.id, run.workDir);
  const started = Date.now();

  if (SOURCE_STEPS.has(step)) editorManager.close(runId);

  updateRun(runId, (current) => ({
    ...current,
    currentStep: step,
    error: null,
    steps: {
      ...(current.steps || {}),
      [step]: {
        status: 'running',
        startedAt: new Date(started).toISOString(),
      },
    },
  }));
  emitLiveLog({ runId, runTitle, step, text: `→ 开始执行「${step}」` });
  notifyStateChanged(runId);

  try {
    const result =
      step === 'qa'
        ? await runQualityCheck({
            skillPath: store.skillPath,
            run,
            task,
            artifacts: scanRunArtifacts(run, editorManager.sessions),
          }).then((qa) => {
            updateRun(runId, (current) => ({
              ...current,
              lastQaOutput: qa.output,
              lastQaPassed: qa.passed,
            }));
            return { ok: true, log: qa.output };
          })
        : await executePipelineStep({
            skillPath: store.skillPath,
            run,
            task,
            genModel,
            ttsModel,
            asrModel,
            step,
          });
    const elapsedMs = Date.now() - started;
    updateRun(runId, (current) => {
      const prevStepMs = accumulate ? Number(current.timings?.[step]) || 0 : 0;
      const timings = { ...(current.timings || {}), [step]: prevStepMs + elapsedMs };
      timings.totalMs = ['brief', 'scene', 'audio', 'render_mp4'].reduce(
        (sum, key) => sum + (Number(timings[key]) || 0),
        0
      );
      return {
        ...current,
        timings,
        steps: {
          ...(current.steps || {}),
          [step]: {
            ...(current.steps?.[step] || {}),
            status: result.ok ? 'done' : 'failed',
            endedAt: new Date().toISOString(),
            elapsedMs: prevStepMs + elapsedMs,
            summary: String(result.log || '').slice(0, 400),
            error: result.ok ? null : String(result.log || '执行失败'),
          },
        },
      };
    });
    notifyStateChanged(runId);
    return { ok: Boolean(result.ok), log: result.log, elapsedMs };
  } catch (error) {
    const elapsedMs = Date.now() - started;
    const msg = error?.message || String(error);
    updateRun(runId, (current) => ({
      ...current,
      steps: {
        ...(current.steps || {}),
        [step]: {
          ...(current.steps?.[step] || {}),
          status: 'failed',
          endedAt: new Date().toISOString(),
          elapsedMs,
          error: msg,
        },
      },
    }));
    emitLiveLog({ runId, runTitle, step, text: `✗ 执行失败：${msg}` });
    notifyStateChanged(runId);
    return { ok: false, log: msg, elapsedMs };
  }
}

async function runGenerationStateMachine(runId, { resume = false } = {}) {
  if (activePipelines.has(runId)) return;
  activePipelines.add(runId);
  beginRunExecution(runId);
  try {
    transitionRun(runId, 'running');

    // Pre-generate TTS narration (if enabled) before scene so timeline DUR aligns with real audio length,
    // then run scene, then finalize BGM + mix + duration alignment in audio.
    const storeBefore = workspaceStore.read();
    const runObj = getRun(storeBefore, runId);
    const taskObj = storeBefore.tasks.find((item) => item.id === runObj?.taskId);
    const fullOrder =
      taskObj?.narration === 'tts' && runObj?.ttsModelId
        ? ['brief', 'audio', 'scene', 'audio']
        : ['brief', 'scene', 'audio'];

    // Resume: reuse brief/scene only when the step finished AND its files exist; audio always reruns
    // (cheap: TTS is reused when the narration script is unchanged).
    let stepsOrder = fullOrder;
    if (resume && runObj) {
      const milestones = scanRunArtifacts(runObj, editorManager.sessions).milestones;
      const reusable = {
        brief: runObj.steps?.brief?.status === 'done' && milestones.hasBrief,
        scene: runObj.steps?.scene?.status === 'done' && milestones.hasSource,
      };
      stepsOrder = fullOrder
        .filter((step) => !reusable[step])
        .filter((step, index, list) => !(step === 'audio' && list[index - 1] === 'audio'));
      const reused = ['brief', 'scene'].filter((step) => reusable[step]);
      if (reused.length > 0) {
        emitLiveLog({
          runId,
          runTitle: runObj.title || runObj.taskName,
          step: 'system',
          text: `↻ 从失败处继续：复用已完成的 ${reused.join('、')}，从 ${stepsOrder[0]} 开始`,
        });
      }
    }

    const seenSteps = new Set();
    for (const step of stepsOrder) {
      const accumulate = seenSteps.has(step);
      seenSteps.add(step);
      const res = await runBackendStep(runId, step, { accumulate });
      if (!res.ok) {
        markRunFailed(runId, `${step} 失败：${res.log}`);
        return;
      }
    }

    transitionRun(runId, 'ready', { error: null });
  } catch (error) {
    markRunFailed(runId, `流程异常中断：${error?.message || error}`);
  } finally {
    endRunExecution(runId);
    activePipelines.delete(runId);
  }
}

async function runExportStateMachine(runId) {
  if (activePipelines.has(runId)) return;
  activePipelines.add(runId);
  beginRunExecution(runId);
  try {
    transitionRun(runId, 'exporting');

    const mp4 = await runBackendStep(runId, 'render_mp4');
    if (!mp4.ok) {
      markRunFailed(runId, `导出 MP4 失败：${mp4.log}`);
      return;
    }

    await runBackendStep(runId, 'qa');
    transitionRun(runId, 'done', { error: null });
  } catch (error) {
    markRunFailed(runId, `导出异常中断：${error?.message || error}`);
  } finally {
    endRunExecution(runId);
    activePipelines.delete(runId);
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(new Error('上传文件过大（请控制在 25MB 以内）'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function getRun(store, id) {
  return store.runs.find((run) => run.id === decodeSegment(id));
}

function updateRun(runId, updater) {
  return workspaceStore.update((store) => {
    const index = store.runs.findIndex((run) => run.id === runId);
    if (index < 0) return;
    store.runs[index] = updater(store.runs[index]);
  });
}

function modelFromBody(body, previous, roleHasActive) {
  const isActive =
    typeof body.isActive === 'boolean'
      ? body.isActive
      : previous?.isActive ?? !roleHasActive;
  return {
    ...previous,
    id: String(body.id || previous?.id || `model-${randomUUID()}`),
    name: String(body.name || '').trim(),
    role: String(body.role || previous?.role || 'generation'),
    provider: String(body.provider || '').trim(),
    modelId: String(body.modelId || '').trim(),
    endpoint: String(body.endpoint || '').trim(),
    apiKey: String(body.apiKey ?? previous?.apiKey ?? '').trim(),
    apiKeyEnv: String(body.apiKeyEnv || '').trim(),
    isActive,
    reasoningEffort: ['default', 'low', 'medium', 'high'].includes(body.reasoningEffort)
      ? body.reasoningEffort
      : previous?.reasoningEffort || 'default',
    voice: body.voice ? String(body.voice).trim() : undefined,
    ttsStyle: body.ttsStyle ? String(body.ttsStyle).trim() : undefined,
    speed: body.speed ? Number(body.speed) : undefined,
    language: body.language ? String(body.language).trim() : undefined,
    wordTimestamps: Boolean(body.wordTimestamps),
    availableModels: Array.isArray(body.availableModels)
      ? body.availableModels.map((item) => String(item).trim()).filter(Boolean)
      : previous?.availableModels,
    exposedModels: Array.isArray(body.exposedModels)
      ? [...new Set(body.exposedModels.map((item) => String(item).trim()).filter(Boolean))]
      : previous?.exposedModels,
    notes: String(body.notes || '').trim(),
  };
}

function taskFromBody(body, previous) {
  const now = new Date().toISOString();
  const duration = Number(body.duration);
  return {
    ...previous,
    id: String(body.id || previous?.id || `task-${Date.now()}`),
    name: String(body.name || '').trim(),
    inputContent: String(body.inputContent || ''),
    inputFileName: body.inputFileName ? String(body.inputFileName) : undefined,
    narrationScript: String(body.narrationScript || ''),
    duration: Number.isFinite(duration) && duration >= 0 ? duration : 0,
    orientation: body.orientation || previous?.orientation || 'landscape',
    resolution: String(body.resolution || previous?.resolution || '1920x1080'),
    fps: Number(body.fps) === 60 ? 60 : 30,
    music: body.music || previous?.music || 'ai',
    soundEffects: body.soundEffects || previous?.soundEffects || 'ai',
    narration: body.narration || previous?.narration || 'none',
    subtitles:
      typeof body.subtitles === 'boolean' ? body.subtitles : previous?.subtitles ?? true,
    enhancements:
      body.enhancements !== undefined
        ? normalizeEnhancements(body.enhancements)
        : normalizeEnhancements(previous?.enhancements),
    reasoningEffort: ['default', 'low', 'medium', 'high'].includes(body.reasoningEffort)
      ? body.reasoningEffort
      : previous?.reasoningEffort || 'default',
    generationModelOverride: body.generationModelOverride
      ? String(body.generationModelOverride).trim()
      : undefined,
    ttsVoiceOverride: body.ttsVoiceOverride
      ? String(body.ttsVoiceOverride).trim()
      : undefined,
    brandName: String(body.brandName ?? previous?.brandName ?? '').trim().slice(0, 32),
    style: String(body.style || '').trim(),
    createdAt: previous?.createdAt || body.createdAt || now,
    updatedAt: now,
  };
}

function createRun({ batchId, task, genModel, ttsModel, asrModel, workDir }) {
  const actualGenModelId = task.generationModelOverride || genModel.modelId;
  const effectiveTts = task.narration === 'tts' ? ttsModel : null;
  const effectiveVoice = task.ttsVoiceOverride || effectiveTts?.voice;
  const ttsDisplayName = effectiveTts
    ? effectiveVoice && !effectiveTts.name.includes(effectiveVoice)
      ? `${effectiveTts.name.replace(/\s*\([^)]*\)\s*$/, '')} (${effectiveVoice})`
      : effectiveTts.name
    : undefined;
  return {
    id: `run-${Date.now()}-${randomUUID().slice(0, 8)}`,
    batchId,
    taskId: task.id,
    taskName: task.name,
    title: task.name,
    modelId: genModel.id,
    modelName: `${genModel.provider || genModel.name} · ${actualGenModelId}`,
    reasoningEffort: task.reasoningEffort || 'default',
    enhancements: normalizeEnhancements(task.enhancements),
    ttsModelId: effectiveTts?.id,
    ttsModelName: ttsDisplayName,
    asrModelId: asrModel?.id,
    asrModelName: asrModel?.name,
    workDir,
    createdAt: new Date().toISOString(),
    status: 'queued',
    currentStep: null,
    error: null,
    steps: {},
    timings: { totalMs: 0 },
    verdict: 'pending',
    notes: { feeling: '', highlights: '', issues: '' },
    lastQaOutput: '',
    lastQaPassed: null,
  };
}

async function handleRequest(req, res) {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname;

  if (req.method === 'GET' && pathname === '/api/logs/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    const unsubscribe = subscribeLiveLogs((event) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    });
    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 15000);
    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/env') {
    const store = workspaceStore.read();
    return sendJson(
      res,
      200,
      await runEnvCheck(store.skillPath, {
        runsDir: RUNS_DIR,
        runsCount: store.runs.length,
        activeWorkDirs: store.runs.map((r) => r.workDir),
        activePipelinesCount: activePipelines.size,
        activeEditorsCount: editorManager.sessions.size,
      })
    );
  }

  if (req.method === 'POST' && pathname === '/api/storage/cleanup') {
    const store = workspaceStore.read();
    const result = cleanupOrphanRunDirs(
      RUNS_DIR,
      store.runs.map((r) => r.workDir)
    );
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'GET' && pathname === '/api/state') {
    const store = workspaceStore.read();
    return sendJson(res, 200, {
      skillPath: store.skillPath,
      enhancementsCatalog: ENHANCEMENT_CATALOG,
      models: store.models.map((model) => ({
        ...model,
        envConfigured: Boolean(model.apiKey) || !model.apiKeyEnv || Boolean(process.env[model.apiKeyEnv]),
      })),
      // Full task bodies (document text) are only needed server-side; keep the polled state payload small
      tasks: store.tasks.map(({ inputContent, narrationScript, ...rest }) => ({
        ...rest,
        inputPreview: String(inputContent || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120),
      })),
      runs: store.runs.map((run) => {
        const linkedTask = store.tasks.find((t) => t.id === run.taskId);
        return {
          ...run,
          title: run.title || run.taskName,
          reasoningEffort: run.reasoningEffort || linkedTask?.reasoningEffort || 'default',
          artifacts: scanRunArtifacts(run, editorManager.sessions),
        };
      }),
    });
  }

  const taskDetailMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
  if (req.method === 'GET' && taskDetailMatch) {
    const store = workspaceStore.read();
    const taskId = decodeSegment(taskDetailMatch[1]);
    const task = store.tasks.find((item) => item.id === taskId);
    if (!task) return sendJson(res, 404, { ok: false, message: '未找到任务规格' });
    return sendJson(res, 200, { ok: true, task });
  }

  const runTextsMatch = /^\/api\/runs\/([^/]+)\/texts$/.exec(pathname);
  if (req.method === 'GET' && runTextsMatch) {
    const store = workspaceStore.read();
    const run = getRun(store, decodeSegment(runTextsMatch[1]));
    if (!run) return sendJson(res, 404, { ok: false, message: '未找到项目' });
    return sendJson(res, 200, { ok: true, texts: readRunTexts(run) });
  }

  const runLogsMatch = /^\/api\/runs\/([^/]+)\/logs$/.exec(pathname);
  if (req.method === 'GET' && runLogsMatch) {
    const store = workspaceStore.read();
    const run = getRun(store, decodeSegment(runLogsMatch[1]));
    if (!run) return sendJson(res, 404, { ok: false, message: '未找到项目' });
    return sendJson(res, 200, { ok: true, lines: readRunLogLines(run) });
  }

  if (req.method === 'PUT' && pathname === '/api/settings') {
    const body = await readBody(req);
    const store = workspaceStore.update((data) => {
      if (typeof body.skillPath === 'string' && body.skillPath.trim()) {
        data.skillPath = body.skillPath.trim();
      }
    });
    return sendJson(res, 200, { ok: true, skillPath: store.skillPath });
  }

  if (req.method === 'POST' && pathname === '/api/models') {
    const body = await readBody(req);
    const store = workspaceStore.read();
    const previous = store.models.find((model) => model.id === body.id);
    const role = String(body.role || previous?.role || 'generation');
    const roleHasActive = store.models.some(
      (model) => model.role === role && model.isActive && model.id !== previous?.id
    );
    const model = modelFromBody(body, previous, roleHasActive);
    store.models = previous
      ? store.models.map((item) => (item.id === model.id ? model : item))
      : [model, ...store.models];
    if (model.isActive) {
      store.models = store.models.map((item) =>
        item.role === model.role ? { ...item, isActive: item.id === model.id } : item
      );
    }
    workspaceStore.write(store);
    return sendJson(res, 200, { ok: true, model });
  }

  const modelActivateMatch = /^\/api\/models\/([^/]+)\/activate$/.exec(pathname);
  if (req.method === 'POST' && modelActivateMatch) {
    const modelId = decodeSegment(modelActivateMatch[1]);
    const store = workspaceStore.read();
    const target = store.models.find((model) => model.id === modelId);
    if (!target) return sendJson(res, 404, { ok: false, message: '模型不存在' });
    store.models = store.models.map((model) =>
      model.role === target.role ? { ...model, isActive: model.id === target.id } : model
    );
    workspaceStore.write(store);
    return sendJson(res, 200, { ok: true });
  }

  // Real provider model list fetcher (OpenAI-compatible / Magpie / Anthropic / Gemini / Ollama / Xiaomi MiMo)
  if (req.method === 'POST' && pathname === '/api/models/fetch-models') {
    const body = await readBody(req);
    const endpoint = String(body.endpoint || '').trim().replace(/\/+$/, '');
    const modelId = String(body.modelId || '').trim();
    const apiKeyEnv = String(body.apiKeyEnv || '').trim();
    const provider = String(body.provider || '').toLowerCase();
    if (!endpoint) {
      return sendJson(res, 400, { ok: false, models: [], message: '请先填写 API Endpoint' });
    }
    const storedModel = workspaceStore
      .read()
      .models.find(
        (m) =>
          (body.id && m.id === String(body.id)) ||
          (endpoint && m.endpoint === endpoint && (!modelId || m.modelId === modelId))
      );
    const resolvedEnv = apiKeyEnv || String(storedModel?.apiKeyEnv || '').trim();
    const apiKey =
      String(body.apiKey || '').trim() ||
      String(storedModel?.apiKey || '').trim() ||
      (resolvedEnv ? process.env[resolvedEnv] || '' : '');
    if (!apiKey && apiKeyEnv) {
      return sendJson(res, 200, {
        ok: false,
        models: [],
        message: '请先填写 API Key 再拉取模型列表',
      });
    }

    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      let fetchUrl = '';
      const headers = {};
      if (endpoint.includes('generativelanguage.googleapis.com')) {
        fetchUrl = `${endpoint}/models`;
        if (apiKey) headers['x-goog-api-key'] = apiKey;
      } else if (endpoint.includes('11434') || provider.includes('ollama')) {
        const origin = new URL(endpoint).origin;
        fetchUrl = `${origin}/api/tags`;
      } else if (endpoint.includes('anthropic.com')) {
        fetchUrl = 'https://api.anthropic.com/v1/models';
        headers['x-api-key'] = apiKey;
        headers['anthropic-version'] = '2023-06-01';
      } else {
        const base = endpoint
          .replace(/\/chat\/completions$/, '')
          .replace(/\/responses$/, '')
          .replace(/\/audio\/speech$/, '')
          .replace(/\/audio\/transcriptions$/, '');
        fetchUrl = base.endsWith('/models') ? base : `${base}/models`;
        if (apiKey) {
          headers.Authorization = `Bearer ${apiKey}`;
          if (endpoint.includes('xiaomimimo.com')) headers['api-key'] = apiKey;
        }
      }

      const resp = await fetch(fetchUrl, { headers, signal: controller.signal });
      clearTimeout(timer);
      const latencyMs = Date.now() - started;
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        return sendJson(res, 200, {
          ok: false,
          models: [],
          latencyMs,
          message: data?.error?.message || `拉取失败 (HTTP ${resp.status})`,
        });
      }

      let models = [];
      if (Array.isArray(data?.data)) {
        models = data.data.map((m) => m.id || m.name).filter(Boolean);
      } else if (Array.isArray(data?.models)) {
        models = data.models
          .map((m) => (typeof m === 'string' ? m : m.name || m.id || '').replace(/^models\//, ''))
          .filter(Boolean);
      }
      models = [...new Set(models)];

      return sendJson(res, 200, {
        ok: true,
        models,
        latencyMs,
        message: `已拉取 ${models.length} 个模型 (${latencyMs}ms)`,
      });
    } catch (error) {
      clearTimeout(timer);
      return sendJson(res, 200, {
        ok: false,
        models: [],
        latencyMs: Date.now() - started,
        message: `拉取失败：${error.message}`,
      });
    }
  }

  // Real TTS voice preview (supports Xiaomi MiMo TTS & OpenAI-compatible audio/speech)
  if (req.method === 'POST' && pathname === '/api/models/tts-preview') {
    const body = await readBody(req);
    const store = workspaceStore.read();
    const savedModel =
      store.models.find((item) => body.id && item.id === body.id) ||
      store.models.find(
        (item) =>
          item.role === 'tts' &&
          item.endpoint === String(body.endpoint || '').trim() &&
          item.modelId === String(body.modelId || '').trim()
      ) ||
      store.models.find((item) => item.role === 'tts' && item.isActive) ||
      store.models.find((item) => item.role === 'tts');
    const endpoint = String(body.endpoint || savedModel?.endpoint || '').trim();
    const apiKeyEnv = String(body.apiKeyEnv || savedModel?.apiKeyEnv || '').trim();
    const modelId = String(body.modelId || savedModel?.modelId || '').trim();
    const voice = String(body.voice || savedModel?.voice || '冰糖').trim();
    const ttsStyle = String(body.ttsStyle || savedModel?.ttsStyle || '语气亲切沉稳，语速适中。').trim();
    const text = String(body.text || '你好，这是一段语音音色试听。').trim();
    const apiKey =
      String(body.apiKey || '').trim() ||
      String(savedModel?.apiKey || '').trim() ||
      (apiKeyEnv ? process.env[apiKeyEnv] || '' : '');

    if (!endpoint) return sendJson(res, 400, { ok: false, message: '缺少 Endpoint' });
    if (!apiKey) {
      return sendJson(res, 400, { ok: false, message: '请先填写 API Key' });
    }

    const started = Date.now();
    if (endpoint.includes('xiaomimimo.com')) {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
        body: JSON.stringify({
          model: modelId || 'mimo-v2.5-tts',
          messages: [
            { role: 'user', content: ttsStyle },
            { role: 'assistant', content: text },
          ],
          audio: { format: 'mp3', voice },
        }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        return sendJson(res, 200, {
          ok: false,
          message: data?.error?.message || `试听失败 (HTTP ${resp.status})`,
        });
      }
      const audioBase64 = data?.choices?.[0]?.message?.audio?.data || '';
      if (!audioBase64) {
        return sendJson(res, 200, { ok: false, message: '接口未返回音频数据' });
      }
      return sendJson(res, 200, {
        ok: true,
        mime: 'audio/mpeg',
        audioBase64,
        latencyMs: Date.now() - started,
      });
    }

    return sendJson(res, 200, { ok: false, message: '当前供应商暂未接入在线试听，将在生成视频时调用' });
  }

  if (req.method === 'POST' && pathname === '/api/files/parse') {
    const body = await readBody(req);
    try {
      return sendJson(
        res,
        200,
        await parseBase64Document({ fileName: body.fileName, base64: body.base64 })
      );
    } catch (error) {
      return sendJson(res, 400, {
        ok: false,
        message: `解析 ${String(body.fileName || '文件')} 失败：${error.message || String(error)}`,
      });
    }
  }

  const modelDeleteMatch = /^\/api\/models\/([^/]+)$/.exec(pathname);
  if (req.method === 'DELETE' && modelDeleteMatch) {
    const modelId = decodeSegment(modelDeleteMatch[1]);
    workspaceStore.update((store) => {
      store.models = store.models.filter((model) => model.id !== modelId);
    });
    return sendJson(res, 200, { ok: true });
  }

  const modelProbeMatch = /^\/api\/models\/([^/]+)\/probe$/.exec(pathname);
  if (req.method === 'POST' && modelProbeMatch) {
    const store = workspaceStore.read();
    const model = store.models.find((item) => item.id === decodeSegment(modelProbeMatch[1]));
    if (!model) return sendJson(res, 404, { ok: false, message: '模型不存在' });
    const envSet = Boolean(model.apiKey) || !model.apiKeyEnv || Boolean(process.env[model.apiKeyEnv]);
    if (!model.endpoint) {
      return sendJson(res, 200, {
        ok: envSet,
        envSet,
        message: envSet
          ? '未配置远程 Endpoint（本地/内置模式），环境变量检查通过'
          : `环境变量 ${model.apiKeyEnv} 未在当前系统中设置`,
      });
    }
    const started = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const response = await fetch(model.endpoint, { method: 'HEAD', signal: controller.signal }).catch(
        () => fetch(model.endpoint, { method: 'GET', signal: controller.signal })
      );
      clearTimeout(timer);
      const latencyMs = Date.now() - started;
      return sendJson(res, 200, {
        ok: true,
        envSet,
        httpStatus: response.status,
        latencyMs,
        message: `端点可达 (HTTP ${response.status}, ${latencyMs}ms)${envSet ? '' : ` · 注意：环境变量 ${model.apiKeyEnv} 未设置`}`,
      });
    } catch (error) {
      return sendJson(res, 200, {
        ok: false,
        envSet,
        latencyMs: Date.now() - started,
        message: `端点连接失败：${error.message}`,
      });
    }
  }

  if (req.method === 'POST' && pathname === '/api/tasks') {
    const body = await readBody(req);
    let task;
    const store = workspaceStore.read();
    const previous = store.tasks.find((item) => item.id === body.id);
    task = taskFromBody(body, previous);
    store.tasks = previous
      ? store.tasks.map((item) => (item.id === task.id ? task : item))
      : [task, ...store.tasks];
    workspaceStore.write(store);
    return sendJson(res, 200, { ok: true, task });
  }

  if (req.method === 'POST' && pathname === '/api/runs/create-batch') {
    const body = await readBody(req);
    const store = workspaceStore.read();
    const task = store.tasks.find((item) => item.id === body.taskId);
    if (!task) return sendJson(res, 400, { ok: false, message: '未找到指定测试任务' });
    const generationModelIds = Array.isArray(body.generationModelIds)
      ? body.generationModelIds
      : [];
    if (generationModelIds.length === 0) {
      return sendJson(res, 400, { ok: false, message: '请至少选择一个主生成模型' });
    }
    const ttsModel = store.models.find((model) => model.id === body.ttsModelId);
    const asrModel = store.models.find((model) => model.id === body.asrModelId);
    const batchId = `batch-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${randomUUID().slice(0, 4)}`;
    const created = [];

    for (const modelId of generationModelIds) {
      const genModel = store.models.find((model) => model.id === modelId);
      if (!genModel) continue;
      const slug = (genModel.id || genModel.name).replace(/[^a-zA-Z0-9_-]+/g, '-');
      const workDir = path.join(RUNS_DIR, batchId, slug);
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(path.join(workDir, 'input.md'), task.inputContent, 'utf8');
      if (task.narration === 'tts' && task.narrationScript) {
        fs.writeFileSync(path.join(workDir, 'narration-script.txt'), task.narrationScript, 'utf8');
      }
      fs.writeFileSync(
        path.join(workDir, 'TASK_PROMPT.md'),
        buildTaskPrompt({
          skillPath: store.skillPath,
          workDir,
          task,
          genModel,
          ttsModel,
          asrModel,
        }),
        'utf8'
      );
      created.push(createRun({ batchId, task, genModel, ttsModel, asrModel, workDir }));
    }

    if (created.length === 0) {
      return sendJson(res, 400, { ok: false, message: '没有找到可用的生成模型' });
    }
    store.runs = [...created, ...store.runs];
    workspaceStore.write(store);
    return sendJson(res, 200, { ok: true, runs: created });
  }

  if (req.method === 'DELETE' && /^\/api\/runs\/([^/]+)$/.test(pathname)) {
    const runId = decodeSegment(pathname.split('/')[3]);
    if (activePipelines.has(runId)) {
      return sendJson(res, 409, { ok: false, message: '该任务正在运行，请等它结束后再删除' });
    }
    const store = workspaceStore.read();
    const run = getRun(store, runId);
    if (!run) return sendJson(res, 404, { ok: false, message: '未找到项目' });
    editorManager.close(runId);

    // Only ever delete directories inside workspace-data/runs
    const workDir = run.workDir ? path.resolve(run.workDir) : '';
    const relative = workDir ? path.relative(RUNS_DIR, workDir) : '';
    const insideRunsDir = Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
    if (insideRunsDir && fs.existsSync(workDir)) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      } catch (error) {
        return sendJson(res, 500, { ok: false, message: `项目文件被占用，暂时无法删除：${error.message}` });
      }
      const batchDir = path.dirname(workDir);
      if (batchDir !== RUNS_DIR && fs.existsSync(batchDir) && fs.readdirSync(batchDir).length === 0) {
        fs.rmdirSync(batchDir);
      }
    }

    workspaceStore.update((current) => {
      current.runs = current.runs.filter((item) => item.id !== runId);
      // The task only exists for this run (it stores the full document text); drop it when unused
      if (!current.runs.some((item) => item.taskId === run.taskId)) {
        current.tasks = current.tasks.filter((task) => task.id !== run.taskId);
      }
    });
    return sendJson(res, 200, { ok: true, removedFiles: insideRunsDir });
  }

  const runTitleMatch = /^\/api\/runs\/([^/]+)\/title$/.exec(pathname);
  if (req.method === 'PUT' && runTitleMatch) {
    const body = await readBody(req);
    const runId = decodeSegment(runTitleMatch[1]);
    const title = String(body.title || '').trim();
    if (!title) return sendJson(res, 400, { ok: false, message: '项目标题不能为空' });
    const store = workspaceStore.read();
    if (!getRun(store, runId)) return sendJson(res, 404, { ok: false, message: '未找到项目' });
    updateRun(runId, (run) => ({ ...run, title, taskName: title }));
    return sendJson(res, 200, { ok: true, title });
  }

  const runCoverMatch = /^\/api\/runs\/([^/]+)\/cover$/.exec(pathname);
  if (req.method === 'PUT' && runCoverMatch) {
    const body = await readBody(req);
    const runId = decodeSegment(runCoverMatch[1]);
    const coverImage = String(body.coverImage || '').trim();
    if (!coverImage || coverImage.includes('..') || coverImage.includes('\\') || coverImage.startsWith('/')) {
      return sendJson(res, 400, { ok: false, message: '封面路径无效' });
    }
    const store = workspaceStore.read();
    const run = getRun(store, runId);
    if (!run) return sendJson(res, 404, { ok: false, message: '未找到项目' });
    const resolved = path.resolve(run.workDir, coverImage);
    const rel = path.relative(path.resolve(run.workDir), resolved);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(resolved)) {
      return sendJson(res, 404, { ok: false, message: '所选封面帧不存在' });
    }
    updateRun(runId, (current) => ({ ...current, customCoverImage: coverImage }));
    return sendJson(res, 200, { ok: true, coverImage });
  }

  const runNotesMatch = /^\/api\/runs\/([^/]+)\/notes$/.exec(pathname);
  if (req.method === 'PUT' && runNotesMatch) {
    const body = await readBody(req);
    const runId = decodeSegment(runNotesMatch[1]);
    const store = workspaceStore.read();
    if (!getRun(store, runId)) return sendJson(res, 404, { ok: false, message: '未找到项目' });
    updateRun(runId, (run) => ({
      ...run,
      verdict: body.verdict ?? run.verdict,
      notes: body.notes ? { ...run.notes, ...body.notes } : run.notes,
    }));
    return sendJson(res, 200, { ok: true });
  }

  const runFileWriteMatch = /^\/api\/runs\/([^/]+)\/file$/.exec(pathname);
  if (req.method === 'PUT' && runFileWriteMatch) {
    const body = await readBody(req);
    const runId = decodeSegment(runFileWriteMatch[1]);
    const relPath = String(body.path || '').trim();
    const allowed = new Set(['brief.md', 'narration-script.txt', 'timeline.js', 'index.html']);
    if (!allowed.has(relPath)) {
      return sendJson(res, 400, { ok: false, message: `不允许修改文件: ${relPath}` });
    }
    const store = workspaceStore.read();
    const run = getRun(store, runId);
    if (!run) return sendJson(res, 404, { ok: false, message: '未找到项目' });
    fs.mkdirSync(run.workDir, { recursive: true });
    fs.writeFileSync(path.join(run.workDir, relPath), String(body.content ?? ''), 'utf8');
    if (relPath === 'timeline.js' || relPath === 'index.html') {
      editorManager.close(runId);
    }
    notifyStateChanged(runId);
    return sendJson(res, 200, { ok: true });
  }

  const startRunMatch = /^\/api\/runs\/([^/]+)\/start$/.exec(pathname);
  if (req.method === 'POST' && startRunMatch) {
    const body = await readBody(req);
    const runId = decodeSegment(startRunMatch[1]);
    const store = workspaceStore.read();
    if (!getRun(store, runId)) return sendJson(res, 404, { ok: false, message: '未找到项目' });
    void runGenerationStateMachine(runId, { resume: body.resume === true });
    return sendJson(res, 200, { ok: true });
  }

  const exportRunMatch = /^\/api\/runs\/([^/]+)\/export$/.exec(pathname);
  if (req.method === 'POST' && exportRunMatch) {
    const runId = decodeSegment(exportRunMatch[1]);
    const store = workspaceStore.read();
    if (!getRun(store, runId)) return sendJson(res, 404, { ok: false, message: '未找到项目' });
    void runExportStateMachine(runId);
    return sendJson(res, 200, { ok: true });
  }

  const cancelRunMatch = /^\/api\/runs\/([^/]+)\/cancel$/.exec(pathname);
  if (req.method === 'POST' && cancelRunMatch) {
    const runId = decodeSegment(cancelRunMatch[1]);
    const store = workspaceStore.read();
    const run = getRun(store, runId);
    if (!run) return sendJson(res, 404, { ok: false, message: '未找到项目' });
    const cancelled = cancelRunExecution(runId);
    if (cancelled) {
      emitLiveLog({
        runId,
        runTitle: run.title || run.taskName,
        step: run.currentStep || 'system',
        text: '✗ 用户已手动中止当前任务',
      });
    }
    return sendJson(res, 200, { ok: true, cancelled });
  }

  const refineRunMatch = /^\/api\/runs\/([^/]+)\/refine$/.exec(pathname);
  if (req.method === 'POST' && refineRunMatch) {
    const body = await readBody(req);
    const runId = decodeSegment(refineRunMatch[1]);
    const instruction = String(body.instruction || '').trim();
    if (!instruction) {
      return sendJson(res, 400, { ok: false, message: '请先输入画面修改意见' });
    }
    const store = workspaceStore.read();
    const run = getRun(store, runId);
    if (!run) return sendJson(res, 404, { ok: false, message: '未找到项目' });
    const task = store.tasks.find((item) => item.id === run.taskId);
    const genModel = store.models.find((model) => model.id === run.modelId);
    if (!task || !genModel) {
      return sendJson(res, 400, { ok: false, message: '未找到关联的任务规格或语言模型' });
    }
    if (activePipelines.has(runId)) {
      return sendJson(res, 409, { ok: false, message: '该任务正在运行中，请稍后再微调' });
    }
    const actualGenModel = {
      ...genModel,
      modelId: task.generationModelOverride || genModel.modelId,
      reasoningEffort:
        task.reasoningEffort && task.reasoningEffort !== 'default'
          ? task.reasoningEffort
          : genModel.reasoningEffort || 'default',
    };
    activePipelines.add(runId);
    beginRunExecution(runId);
    try {
      editorManager.close(runId);
      const result = await refineRunScene({
        skillPath: store.skillPath,
        run,
        task,
        genModel: actualGenModel,
        instruction,
      });
      notifyStateChanged(runId);
      return sendJson(res, 200, { ok: true, elapsedMs: result.elapsedMs });
    } catch (error) {
      return sendJson(res, 200, {
        ok: false,
        message: formatFriendlyError(error?.message || String(error)),
      });
    } finally {
      endRunExecution(runId);
      activePipelines.delete(runId);
    }
  }

  const revealMatch = /^\/api\/runs\/([^/]+)\/reveal$/.exec(pathname);
  if (req.method === 'POST' && revealMatch) {
    const runId = decodeSegment(revealMatch[1]);
    const store = workspaceStore.read();
    const run = getRun(store, runId);
    if (!run || !run.workDir || !fs.existsSync(run.workDir)) {
      return sendJson(res, 404, { ok: false, message: '未找到该项目的本地目录' });
    }
    const mp4Path = path.join(run.workDir, 'out', 'final.mp4');
    const targetPath = fs.existsSync(mp4Path) ? mp4Path : run.workDir;
    try {
      if (process.platform === 'win32') {
        const args = fs.existsSync(mp4Path) ? [`/select,${targetPath}`] : [targetPath];
        spawn('explorer.exe', args, { detached: true, stdio: 'ignore' }).unref();
      } else if (process.platform === 'darwin') {
        const args = fs.existsSync(mp4Path) ? ['-R', targetPath] : [targetPath];
        spawn('open', args, { detached: true, stdio: 'ignore' }).unref();
      } else {
        spawn('xdg-open', [path.dirname(targetPath)], { detached: true, stdio: 'ignore' }).unref();
      }
      return sendJson(res, 200, { ok: true, path: targetPath });
    } catch (error) {
      return sendJson(res, 500, { ok: false, message: `打开文件夹失败：${error?.message || error}` });
    }
  }

  const execStepMatch = /^\/api\/runs\/([^/]+)\/exec-step$/.exec(pathname);
  if (req.method === 'POST' && execStepMatch) {
    const body = await readBody(req);
    const runId = decodeSegment(execStepMatch[1]);
    const step = String(body.step || '');
    const store = workspaceStore.read();
    if (!getRun(store, runId)) return sendJson(res, 404, { ok: false, message: '未找到该测试记录' });
    if (activePipelines.has(runId)) {
      return sendJson(res, 200, { ok: false, log: '该任务正在后台运行中，请等待当前流程完成后再单步执行' });
    }
    activePipelines.add(runId);
    beginRunExecution(runId);
    try {
      const resStep = await runBackendStep(runId, step);
      updateRun(runId, (current) => ({
        ...current,
        currentStep: null,
        status: resStep.ok
          ? step === 'render_mp4'
            ? 'done'
            : current.status === 'done'
            ? 'done'
            : 'ready'
          : 'failed',
        error: resStep.ok ? null : `${step} 失败：${resStep.log}`,
      }));
      notifyStateChanged(runId);
      return sendJson(res, 200, resStep);
    } finally {
      endRunExecution(runId);
      activePipelines.delete(runId);
    }
  }

  const runQaMatch = /^\/api\/runs\/([^/]+)\/run-qa$/.exec(pathname);
  if (req.method === 'POST' && runQaMatch) {
    const runId = decodeSegment(runQaMatch[1]);
    const store = workspaceStore.read();
    const run = getRun(store, runId);
    if (!run) return sendJson(res, 404, { ok: false, message: '未找到该测试记录' });
    const task = store.tasks.find((item) => item.id === run.taskId);
    const artifacts = scanRunArtifacts(run, editorManager.sessions);
    try {
      const result = await runQualityCheck({
        skillPath: store.skillPath,
        run,
        task,
        artifacts,
      });
      updateRun(runId, (current) => ({
        ...current,
        lastQaOutput: result.output,
        lastQaPassed: result.passed,
      }));
      return sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      return sendJson(res, 400, { ok: false, message: error.message || String(error) });
    }
  }

  const openEditorMatch = /^\/api\/runs\/([^/]+)\/open-editor$/.exec(pathname);
  if (req.method === 'POST' && openEditorMatch) {
    const body = await readBody(req);
    const runId = decodeSegment(openEditorMatch[1]);
    const store = workspaceStore.read();
    const run = getRun(store, runId);
    if (!run) return sendJson(res, 404, { ok: false, message: '未找到该测试记录' });
    if (body?.forceRestart) {
      editorManager.close(runId);
    }
    const task = store.tasks.find((item) => item.id === run.taskId);
    return sendJson(res, 200, await editorManager.open(run, task, store.skillPath));
  }

  const fileMatch = /^\/api\/runs\/([^/]+)\/file$/.exec(pathname);
  if (req.method === 'GET' && fileMatch) {
    const store = workspaceStore.read();
    const run = getRun(store, fileMatch[1]);
    const rel = url.searchParams.get('path') || '';
    if (!run || !rel) return sendJson(res, 404, { ok: false, message: '文件不存在' });
    return serveRunFile(req, res, run, rel);
  }

  return sendJson(res, 404, { ok: false, message: 'Not Found' });
}

export const server = http.createServer(async (req, res) => {
  try {
    await handleRequest(req, res);
  } catch (error) {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, message: error.message || 'Internal Server Error' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[motion-showreel-console-api] listening on http://127.0.0.1:${PORT}`);
  });
  const shutdown = () => {
    editorManager.closeAll();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
