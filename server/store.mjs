import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLED_ENGINE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'engine',
  'motion-showreel'
);
export const DEFAULT_SKILL_PATH = process.env.MOTION_SHOWREEL_ENGINE_DIR || BUNDLED_ENGINE_PATH;

const DEFAULT_NOTES = { feeling: '', highlights: '', issues: '' };

export function defaultStore(defaultSkillPath = DEFAULT_SKILL_PATH) {
  return {
    skillPath: defaultSkillPath,
    models: [
      {
        id: 'builtin-score-synth',
        name: '内置合成器 score.mjs',
        role: 'audio',
        provider: 'motion-showreel 内置',
        modelId: 'score.mjs',
        endpoint: '',
        apiKeyEnv: '',
        isActive: true,
        notes: 'Skill 自带零依赖音频合成器（第 1 档），无需外部 API。',
      },
    ],
    tasks: [],
    runs: [],
  };
}

function normalizeModel(model, index, activeRoles) {
  const role = String(model?.role || 'generation');
  const hasExplicitActive = typeof model?.isActive === 'boolean';
  const isActive = hasExplicitActive
    ? model.isActive
    : !activeRoles.has(role);

  if (isActive) activeRoles.add(role);

  return {
    ...model,
    id: String(model?.id || `model-${index + 1}`),
    name: String(model?.name || '未命名模型'),
    role,
    provider: String(model?.provider || ''),
    modelId: String(model?.modelId || ''),
    endpoint: String(model?.endpoint || ''),
    apiKeyEnv: String(model?.apiKeyEnv || ''),
    isActive,
    wordTimestamps: Boolean(model?.wordTimestamps),
    notes: String(model?.notes || ''),
  };
}

function normalizeTask(task, index) {
  const now = new Date().toISOString();
  return {
    ...task,
    id: String(task?.id || `task-${index + 1}`),
    name: String(task?.name || '未命名视频'),
    inputContent: String(task?.inputContent || ''),
    narrationScript: String(task?.narrationScript || ''),
    duration: Number.isFinite(Number(task?.duration)) && Number(task.duration) >= 0
      ? Number(task.duration)
      : 0,
    orientation: task?.orientation || 'landscape',
    resolution: String(task?.resolution || '1920x1080'),
    fps: Number(task?.fps) === 60 ? 60 : 30,
    music: task?.music || 'ai',
    soundEffects: task?.soundEffects || 'ai',
    narration: task?.narration || 'none',
    enhancements: Array.isArray(task?.enhancements) ? task.enhancements : [],
    style: String(task?.style || ''),
    createdAt: task?.createdAt || now,
    updatedAt: task?.updatedAt || task?.createdAt || now,
  };
}

function normalizeRun(run, index) {
  return {
    ...run,
    id: String(run?.id || `run-${index + 1}`),
    batchId: String(run?.batchId || 'legacy'),
    taskId: String(run?.taskId || 'legacy'),
    taskName: String(run?.taskName || run?.title || '未命名项目'),
    title: String(run?.title || run?.taskName || '未命名项目'),
    modelId: String(run?.modelId || 'unknown'),
    modelName: String(run?.modelName || '未知模型'),
    workDir: String(run?.workDir || ''),
    createdAt: run?.createdAt || new Date().toISOString(),
    timings: {
      ...(run?.timings || {}),
      totalMs: Number(run?.timings?.totalMs) || 0,
    },
    verdict: run?.verdict || 'pending',
    notes: { ...DEFAULT_NOTES, ...(run?.notes || {}) },
    lastQaOutput: String(run?.lastQaOutput || ''),
    lastQaPassed: typeof run?.lastQaPassed === 'boolean' ? run.lastQaPassed : null,
    lastTtsOutput: String(run?.lastTtsOutput || ''),
  };
}

export function normalizeStore(parsed, defaultSkillPath = DEFAULT_SKILL_PATH) {
  const source = parsed && typeof parsed === 'object' ? parsed : {};
  const activeRoles = new Set();
  const fallback = defaultStore(defaultSkillPath);
  const resolvedSkillPath = fs.existsSync(path.join(defaultSkillPath, 'SKILL.md'))
    ? defaultSkillPath
    : String(source.skillPath || defaultSkillPath);
  return {
    ...source,
    skillPath: resolvedSkillPath,
    models: Array.isArray(source.models) && source.models.length > 0
      ? source.models.map((model, index) => normalizeModel(model, index, activeRoles))
      : fallback.models,
    tasks: Array.isArray(source.tasks) ? source.tasks.map(normalizeTask) : [],
    runs: Array.isArray(source.runs) ? source.runs.map(normalizeRun) : [],
  };
}

export function createWorkspaceStore({
  dataDir,
  storeFile,
  defaultSkillPath = DEFAULT_SKILL_PATH,
}) {
  fs.mkdirSync(dataDir, { recursive: true });

  function write(data) {
    const normalized = normalizeStore(data, defaultSkillPath);
    const tempFile = `${storeFile}.${process.pid}.${Date.now()}.tmp`;
    const backupFile = `${storeFile}.${process.pid}.bak`;
    fs.writeFileSync(tempFile, JSON.stringify(normalized, null, 2), 'utf8');
    try {
      if (fs.existsSync(storeFile)) {
        if (fs.existsSync(backupFile)) fs.unlinkSync(backupFile);
        fs.renameSync(storeFile, backupFile);
      }
      fs.renameSync(tempFile, storeFile);
    } catch (error) {
      if (!fs.existsSync(storeFile) && fs.existsSync(backupFile)) {
        fs.renameSync(backupFile, storeFile);
      }
      if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
      throw error;
    }
    try {
      if (fs.existsSync(backupFile)) fs.unlinkSync(backupFile);
    } catch {}
    return normalized;
  }

  function read() {
    if (!fs.existsSync(storeFile)) return write(defaultStore(defaultSkillPath));
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    } catch {
      // Never silently discard user API keys and history: keep the unreadable file for manual recovery
      const corruptCopy = `${storeFile}.corrupt-${Date.now()}`;
      fs.copyFileSync(storeFile, corruptCopy);
      console.error(`[store] store.json 无法解析，已备份到 ${corruptCopy}，以默认配置启动`);
      return write(defaultStore(defaultSkillPath));
    }
    const normalized = normalizeStore(parsed, defaultSkillPath);
    if (JSON.stringify(normalized) !== JSON.stringify(parsed)) write(normalized);
    return normalized;
  }

  return {
    read,
    write,
    update(mutator) {
      const next = read();
      mutator(next);
      return write(next);
    },
    dataDir,
    storeFile,
    runsDir: path.join(dataDir, 'runs'),
  };
}
