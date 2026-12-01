import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { checkMinerUHealth, getMinerUPluginConfig } from './plugins/mineru-parser.mjs';
import {
  ensureAudioFitsPicture,
  isRunCancelled,
  repairSceneAfterRenderFailure,
  runStepAudio,
  runStepBrief,
  runStepRenderMp4,
  runStepScene,
} from './runner.mjs';
import { shouldRunOfficialMotionTextQa } from './enhancements.mjs';

const execFileAsync = promisify(execFile);

function safeReadText(filePath, maxChars = 16000) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const text = fs.readFileSync(filePath, 'utf8');
    return text.length > maxChars ? `${text.slice(0, maxChars)}\n... (已截断)` : text;
  } catch {
    return null;
  }
}

function listFilesMatching(dir, predicate) {
  try {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(predicate).sort();
  } catch {
    return [];
  }
}

// Editable/inspectable text files exposed to the debug panel. Read in full: saving a truncated copy would corrupt the file.
export const RUN_TEXT_FILES = {
  brief: 'brief.md',
  narration: 'narration-script.txt',
  timeline: 'timeline.js',
  html: 'index.html',
  prompt: 'TASK_PROMPT.md',
};

export function readRunTexts(run) {
  const texts = {};
  for (const [key, relPath] of Object.entries(RUN_TEXT_FILES)) {
    const filePath = path.join(run.workDir, relPath);
    texts[key] = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
  }
  return texts;
}

export function scanRunArtifacts(run, editorSessions = new Map()) {
  const dir = run.workDir;
  const empty = {
    dirExists: false,
    milestones: {
      hasInput: false,
      hasBrief: false,
      hasStyleFrames: false,
      hasNarrationAudio: false,
      hasSource: false,
      hasVideo: false,
      hasQa: false,
    },
    files: {
      directionsImage: null,
      qaImages: [],
      narrationAudio: null,
      finalAudio: null,
      subtitlesSrt: null,
      videos: [],
    },
    coverImage: null,
    durationSec: 0,
    editorUrl: editorSessions.get(run.id)?.url || null,
  };

  if (!dir || !fs.existsSync(dir)) return empty;

  const outDir = path.join(dir, 'out');
  const qaDir = path.join(dir, 'qa');
  const audioDir = path.join(dir, 'audio');
  const videos = listFilesMatching(outDir, (file) => file.toLowerCase().endsWith('.mp4')).map(
    (file) => `out/${file}`
  );
  const directionsImage = fs.existsSync(path.join(qaDir, 'directions.png'))
    ? 'qa/directions.png'
    : null;
  const qaImages = [
    ...listFilesMatching(qaDir, (file) => /\.(png|jpg|jpeg|webp)$/i.test(file)).map(
      (file) => `qa/${file}`
    ),
    ...listFilesMatching(path.join(qaDir, 'stills'), (file) =>
      /\.(png|jpg|jpeg|webp)$/i.test(file)
    ).map((file) => `qa/stills/${file}`),
    ...listFilesMatching(path.join(qaDir, 'final'), (file) =>
      /\.(png|jpg|jpeg|webp)$/i.test(file)
    ).map((file) => `qa/final/${file}`),
  ];
  const narrationAudio = fs.existsSync(path.join(audioDir, 'narration.wav'))
    ? 'audio/narration.wav'
    : null;
  const finalAudio = fs.existsSync(path.join(audioDir, 'final.wav'))
    ? 'audio/final.wav'
    : fs.existsSync(path.join(audioDir, 'music.wav'))
    ? 'audio/music.wav'
    : null;
  const subtitlesSrt = fs.existsSync(path.join(outDir, 'subtitles.srt'))
    ? 'out/subtitles.srt'
    : null;
  const timelineText = safeReadText(path.join(dir, 'timeline.js'), 64000);
  const isDefaultScaffold =
    Boolean(timelineText) &&
    /export\s+const\s+DUR\s*=\s*8\b/.test(timelineText) &&
    timelineText.includes("'hook'") &&
    timelineText.includes("'word'") &&
    timelineText.includes("'resolve'");
  const hasSource =
    fs.existsSync(path.join(dir, 'index.html')) &&
    Boolean(timelineText) &&
    !isDefaultScaffold;
  const durMatch = timelineText ? /export\s+const\s+DUR\s*=\s*([\d.]+)/.exec(timelineText) : null;
  const durationSec = hasSource && durMatch?.[1] ? Math.round(Number(durMatch[1])) : 0;
  const customCover =
    typeof run.customCoverImage === 'string' &&
    run.customCoverImage &&
    fs.existsSync(path.join(dir, run.customCoverImage))
      ? run.customCoverImage
      : null;
  const coverImage =
    customCover ||
    qaImages.find((file) => /stills\/t_/.test(file)) ||
    qaImages.find((file) => file.endsWith('sheet.png')) ||
    directionsImage ||
    null;

  return {
    dirExists: true,
    milestones: {
      hasInput:
        fs.existsSync(path.join(dir, 'input.md')) || fs.existsSync(path.join(dir, 'TASK_PROMPT.md')),
      hasBrief: fs.existsSync(path.join(dir, 'brief.md')),
      hasStyleFrames: Boolean(directionsImage) || qaImages.length > 0,
      hasNarrationAudio: Boolean(narrationAudio),
      hasSource,
      hasVideo: videos.length > 0,
      hasQa:
        fs.existsSync(path.join(qaDir, 'review_log.md')) ||
        qaImages.some((file) => file.includes('sheet') || file.includes('text-')),
    },
    files: {
      directionsImage,
      qaImages,
      narrationAudio,
      finalAudio,
      subtitlesSrt,
      videos,
    },
    coverImage,
    durationSec,
    sizeBytes: computeDirSizeBytes(dir),
    editorUrl: editorSessions.get(run.id)?.url || null,
  };
}

function computeDirSizeBytes(dirPath) {
  let total = 0;
  if (!dirPath || !fs.existsSync(dirPath)) return 0;
  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += computeDirSizeBytes(full);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          // ignore transient file
        }
      }
    }
  } catch {
    // ignore unreadable dir
  }
  return total;
}

function classifyEnvTool(status, rawText) {
  const lower = rawText.toLowerCase();
  if (lower.startsWith('node ')) {
    return {
      key: 'node',
      label: 'Node.js 运行时',
      detail: rawText,
      status,
      group: 'required',
    };
  }
  if (lower.startsWith('ffmpeg')) {
    return {
      key: 'ffmpeg',
      label: 'FFmpeg 音视频编码',
      detail: '用于人声混音、响度标准化与 MP4 封装',
      status,
      group: 'required',
    };
  }
  if (lower.startsWith('ffprobe')) {
    return {
      key: 'ffprobe',
      label: 'FFprobe 媒体探测',
      detail: '用于精确读取配音时长与音画对齐校验',
      status,
      group: 'required',
    };
  }
  if (lower.startsWith('headless browser')) {
    return {
      key: 'browser',
      label: '无头浏览器 (Chromium · WebGL)',
      detail: rawText.replace(/^headless browser\s*/i, ''),
      status,
      group: 'required',
    };
  }
  if (lower.startsWith('tone.js')) {
    return {
      key: 'tonejs',
      label: 'Tone.js 音频合成（可选）',
      detail: '扩展型程序化配乐引擎，当前默认使用内置 score.mjs',
      status,
      group: 'optional',
    };
  }
  if (lower.startsWith('librosa')) {
    return {
      key: 'librosa',
      label: 'librosa 节拍分析（可选）',
      detail: '仅在分析用户上传的自定义 BGM 节拍时使用',
      status,
      group: 'optional',
    };
  }
  return {
    key: rawText.slice(0, 20),
    label: rawText,
    detail: '',
    status,
    group: status === 'optional' ? 'optional' : 'required',
  };
}

function findOrphanBatchDirs(runsDir, activeWorkDirs = []) {
  if (!runsDir || !fs.existsSync(runsDir)) return [];
  const activeSet = new Set(
    activeWorkDirs
      .filter(Boolean)
      .map((dir) => path.resolve(dir).toLowerCase())
  );
  const orphans = [];
  for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const batchDir = path.resolve(path.join(runsDir, entry.name));
    const hasActiveRun = [...activeSet].some(
      (active) => active === batchDir.toLowerCase() || active.startsWith(`${batchDir.toLowerCase()}${path.sep}`)
    );
    if (!hasActiveRun) {
      orphans.push(batchDir);
    }
  }
  return orphans;
}

export function cleanupOrphanRunDirs(runsDir, activeWorkDirs = []) {
  const orphans = findOrphanBatchDirs(runsDir, activeWorkDirs);
  let freedBytes = 0;
  let removedDirs = 0;
  for (const dir of orphans) {
    const size = computeDirSizeBytes(dir);
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 150 });
      freedBytes += size;
      removedDirs += 1;
    } catch {
      // skip locked dir
    }
  }
  return { freedBytes, removedDirs };
}

export async function runEnvCheck(
  skillPath,
  {
    runsDir = '',
    runsCount = 0,
    activeWorkDirs = [],
    activePipelinesCount = 0,
    activeEditorsCount = 0,
  } = {}
) {
  const scriptPath = path.join(skillPath, 'scripts', 'check-env.mjs');
  let rawOutput = '';
  let exitCode = 0;
  if (fs.existsSync(scriptPath)) {
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath], {
        timeout: 12000,
      });
      rawOutput = `${stdout}${stderr}`.trim();
    } catch (error) {
      exitCode = typeof error.code === 'number' ? error.code : 1;
      rawOutput = `${error.stdout || ''}${error.stderr || ''}`.trim() || String(error.message);
    }
  } else {
    exitCode = 1;
    rawOutput = `未找到内置渲染引擎脚本：${scriptPath}`;
  }

  let engineVersion = '';
  try {
    const manifestPath = path.join(skillPath, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      engineVersion = String(manifest.version || '');
    }
  } catch {
    // ignore malformed manifest
  }

  const tools = rawOutput
    .split(/\r?\n/)
    .filter((line) => /^\[(ok|missing|optional)\]/.test(line))
    .map((line) => {
      const match = /^\[(ok|missing|optional)\]\s+(.+)$/.exec(line);
      const item = classifyEnvTool(match[1], match[2]);
      return {
        ...item,
        text: match[2],
      };
    });

  // 热插拔文档识别插件（MinerU）健康检测
  const parseCfg = getMinerUPluginConfig();
  const mineruHealth = await checkMinerUHealth(2500);
  if (parseCfg.enabled) {
    const verLabel = mineruHealth.mineruVersion ? `MinerU ${mineruHealth.mineruVersion}` : 'MinerU';
    tools.push({
      key: 'doc-parse-mineru',
      label: '文档结构化识别（MinerU 热插拔插件）',
      detail: mineruHealth.ok
        ? `已启用（${parseCfg.endpoint} · ${verLabel} 在线），PDF/Word 保留表格与公式`
        : `已启用但网关暂不可达（${mineruHealth.reason || '离线'}），将自动回退本地 pdf-parse / mammoth`,
      status: mineruHealth.ok ? 'ok' : 'optional',
      group: 'optional',
      text: mineruHealth.ok ? `mineru (${verLabel} ready)` : 'mineru (fallback to local)',
    });
  } else {
    tools.push({
      key: 'doc-parse-mineru',
      label: '文档结构化识别（MinerU 热插拔插件）',
      detail: mineruHealth.ok
        ? '未启用（MinerU 网关在线；设 DOC_PARSE_PLUGIN=mineru 可启用）'
        : '未启用（当前使用本地 pdf-parse / mammoth 解析文档）',
      status: 'optional',
      group: 'optional',
      text: 'mineru (disabled)',
    });
  }

  const orphanDirs = findOrphanBatchDirs(runsDir, activeWorkDirs);
  const orphanBytes = orphanDirs.reduce((sum, d) => sum + computeDirSizeBytes(d), 0);

  return {
    skillExists: fs.existsSync(path.join(skillPath, 'SKILL.md')),
    skillPath,
    engine: {
      name: 'motion-showreel',
      version: engineVersion || 'builtin',
      bundled: true,
    },
    storage: {
      bytes: computeDirSizeBytes(runsDir),
      orphanBytes,
      orphanDirsCount: orphanDirs.length,
      runsCount,
      activePipelinesCount,
      activeEditorsCount,
    },
    ok: exitCode === 0,
    tools,
    rawOutput,
    checkedAt: new Date().toISOString(),
  };
}

export function buildTaskPrompt({ skillPath, workDir, task, genModel, ttsModel, asrModel }) {
  const lines = [
    `请严格按照 \`${skillPath}\\SKILL.md\` 的工作流执行本次 motion-showreel 任务。`,
    '',
    '## 工作目录（所有文件必须输出在此目录，不要写到其他位置）',
    `\`${workDir}\``,
    '',
    '## 参与测试的模型组合',
    `- 主生成模型：${genModel.name} (${genModel.modelId})`,
    `- TTS 模型：${ttsModel ? `${ttsModel.name} (${ttsModel.provider} / ${ttsModel.modelId}${ttsModel.voice ? ` / voice=${ttsModel.voice}` : ''})` : '无'}`,
    `- ASR 模型：${asrModel ? `${asrModel.name} (${asrModel.modelId})` : '无'}`,
    '',
    '## 已确认的必填规格',
    `- 任务名称：${task.name}`,
    `- 视频时长：${Number(task.duration) > 0 ? `${task.duration} 秒` : '智能匹配（按内容长度自动决定）'}`,
    `- 画幅与分辨率：${task.orientation} · ${task.resolution} @ ${task.fps}fps`,
    `- BGM 来源：${task.music}`,
    `- 音效来源：${task.soundEffects}`,
    `- 口播方式：${task.narration}`,
    `- 风格要求：${task.style || '未指定（请按 Skill 要求输出 3 个差异化风格方向 qa/directions.png 供选择）'}`,
    '',
    '## 输入内容（已同步保存在目录内 input.md）',
    task.inputContent,
  ];

  if (task.narration === 'tts' && task.narrationScript) {
    lines.push(
      '',
      '## 用户口播原稿（已同步保存在 narration-script.txt，TTS 只能朗读原稿，不可改写）',
      task.narrationScript
    );
  }

  lines.push(
    '',
    '## 关键产物要求',
    '1. 按流程输出 `brief.md`、风格帧 `qa/directions.png`、`index.html`、`timeline.js`、`motion.js`',
    '2. 制作完成后主动打开 `editor.mjs` 工作区供人工预览确认，确认后再导出 `out/final.mp4` 并执行 `inspect.mjs qa`',
    '3. 将审片记录写入 `qa/review_log.md`'
  );
  return lines.join('\n');
}

export function detectTimelineDuration(workDir, requestedDuration) {
  const timelinePath = path.join(workDir, 'timeline.js');
  if (fs.existsSync(timelinePath)) {
    const source = fs.readFileSync(timelinePath, 'utf8');
    const match = /export\s+const\s+DUR\s*=\s*([\d.]+)/.exec(source);
    if (match && Number(match[1]) > 0) return Number(match[1]);
  }
  return Number(requestedDuration) > 0 ? Number(requestedDuration) : 0;
}

export async function executePipelineStep({
  skillPath,
  run,
  task,
  genModel,
  ttsModel,
  asrModel,
  step,
}) {
  const tuneModel = (m, overrideModelId, effort) => {
    if (!m) return m;
    return {
      ...m,
      modelId: overrideModelId || m.modelId,
      reasoningEffort: effort && effort !== 'default' ? effort : m.reasoningEffort || 'default',
    };
  };

  if (step === 'brief') {
    if (!genModel) throw new Error('未找到关联语言模型');
    const tunedGen = tuneModel(genModel, task?.generationModelOverride, task?.reasoningEffort);
    return runStepBrief({ skillPath, run, task, genModel: tunedGen });
  }
  if (step === 'scene') {
    if (!genModel) throw new Error('未找到关联语言模型');
    const tunedGen = tuneModel(genModel, task?.generationModelOverride, task?.reasoningEffort);
    try {
      return await runStepScene({ skillPath, run, task, genModel: tunedGen });
    } catch (error) {
      // Never trigger render-repair if user cancelled or if LLM failed before render.mjs ran
      if (isRunCancelled(run.id) || error?.phase !== 'render') {
        throw error;
      }
      const repaired = await repairSceneAfterRenderFailure({
        skillPath,
        run,
        task,
        genModel: tunedGen,
        error,
      });
      return { ...repaired, log: `${repaired.log}\n已执行 1 次画面自愈重试` };
    }
  }
  if (step === 'audio') {
    const tunedTts =
      ttsModel && task?.ttsVoiceOverride
        ? { ...ttsModel, voice: task.ttsVoiceOverride }
        : ttsModel;
    return runStepAudio({ skillPath, run, task, ttsModel: tunedTts, asrModel });
  }
  if (step === 'render_mp4') return runStepRenderMp4({ skillPath, run, task });
  throw new Error(`未知步骤: ${step}`);
}

export async function runQualityCheck({ skillPath, run, task, artifacts }) {
  if (artifacts.files.videos.length === 0) {
    throw new Error('out/ 目录中尚未生成 MP4 文件，无法执行技术检查');
  }
  const mp4Path = path.join(run.workDir, artifacts.files.videos[0]);
  const inspectScript = path.join(skillPath, 'scripts', 'inspect.mjs');
  const qaOut = path.join(run.workDir, 'qa', 'final');
  const args = [inspectScript, 'qa', mp4Path, '--out', qaOut];
  const expectedDuration = detectTimelineDuration(run.workDir, task?.duration);
  if (task) {
    args.push('--expect-size', task.resolution, '--expect-fps', String(task.fps));
    if (expectedDuration > 0) args.push('--expect-duration', String(expectedDuration));
    args.push(
      '--audio',
      task.music === 'none' && task.soundEffects === 'none' && task.narration === 'none'
        ? 'none'
        : 'required'
    );
  }
  let passed = false;
  let output = '';
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, args, { timeout: 120000 });
    passed = true;
    output = `${stdout}${stderr}`.trim();
  } catch (error) {
    output = `${error.stdout || ''}${error.stderr || ''}`.trim() || String(error.message);
    passed =
      output.includes('TECHNICAL CHECKS') &&
      /^\s*PASS\s+/m.test(output) &&
      !/^\s*FAIL\s+/m.test(output);
  }

  if (shouldRunOfficialMotionTextQa(task)) {
    const extraReports = [];
    const renderScript = path.join(skillPath, 'scripts', 'render.mjs');
    try {
      const tc = await execFileAsync(
        process.execPath,
        [renderScript, run.workDir, '--text-check', '--every', '2', '--size', task?.resolution || '1920x1080'],
        { timeout: 120000 }
      );
      extraReports.push(`=== 官方文字框景检查 (--text-check) ===\n${tc.stdout}${tc.stderr}`.trim());
    } catch (err) {
      const msg = `${err.stdout || ''}${err.stderr || ''}`.trim() || err.message;
      extraReports.push(`=== 官方文字框景检查 (--text-check) ===\n${msg}`);
    }
    try {
      const mot = await execFileAsync(
        process.execPath,
        [inspectScript, 'motion', mp4Path],
        { timeout: 120000 }
      );
      extraReports.push(`=== 官方运动与冻结检测 (inspect motion) ===\n${mot.stdout}${mot.stderr}`.trim());
    } catch (err) {
      const msg = `${err.stdout || ''}${err.stderr || ''}`.trim() || err.message;
      extraReports.push(`=== 官方运动与冻结检测 (inspect motion) ===\n${msg}`);
    }
    if (extraReports.length > 0) {
      output = `${output}\n\n${extraReports.join('\n\n')}`.trim();
    }
  }

  return { passed, output };
}

export function createEditorManager() {
  const sessions = new Map();
  const pendingOpens = new Map();

  async function open(run, task, skillPath) {
    const existing = sessions.get(run.id);
    if (existing?.url) return { ok: true, url: existing.url };
    if (pendingOpens.has(run.id)) return pendingOpens.get(run.id);

    const openPromise = (async () => {
      const editorScript = path.join(skillPath, 'scripts', 'editor.mjs');
      if (!fs.existsSync(editorScript)) {
        return { ok: false, message: `未找到 ${editorScript}` };
      }
      // Always reconcile audio vs picture duration before launching editor.mjs
      await ensureAudioFitsPicture(run.workDir, run.id);
      const args = [editorScript, run.workDir];
      if (fs.existsSync(path.join(run.workDir, 'index.html'))) {
        if (task) args.push('--size', task.resolution, '--fps', String(task.fps));
      } else {
        args.push('--progress');
      }

      const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const outputChunks = [];
      let settled = false;
      return await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            child.kill();
            resolve({ ok: false, message: outputChunks.join('') || '等待 editor.mjs 启动超时' });
          }
        }, 8000);
        const onData = (buffer) => {
          outputChunks.push(buffer.toString('utf8'));
          const combined = outputChunks.join('');
          const match = /https?:\/\/(?:127\.0\.0\.1|localhost):\d+\S*/.exec(combined);
          if (match && !settled) {
            settled = true;
            clearTimeout(timer);
            sessions.set(run.id, { url: match[0], proc: child });
            resolve({ ok: true, url: match[0] });
          }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.on('exit', () => {
          sessions.delete(run.id);
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve({ ok: false, message: outputChunks.join('') || 'editor.mjs 提前退出' });
          }
        });
      });
    })();

    pendingOpens.set(run.id, openPromise);
    try {
      return await openPromise;
    } finally {
      pendingOpens.delete(run.id);
    }
  }

  function close(runId) {
    const session = sessions.get(runId);
    if (!session) return;
    session.proc.kill();
    sessions.delete(runId);
  }

  function closeAll() {
    for (const runId of sessions.keys()) close(runId);
  }

  return {
    sessions,
    open,
    close,
    closeAll,
  };
}

export function serveRunFile(req, res, run, relPath) {
  if (!relPath || path.isAbsolute(relPath) || relPath.includes('\\')) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  const base = path.resolve(run.workDir);
  const resolved = path.resolve(base, relPath);
  const relative = path.relative(base, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = {
    '.mp4': 'video/mp4',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.json': 'application/json; charset=utf-8',
  }[ext] || 'text/plain; charset=utf-8';
  const stat = fs.statSync(resolved);
  const pipeStream = (stream) => {
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.destroy();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  };
  const range = req.headers.range;
  if (range) {
    const match = /bytes=(\d+)-(\d*)/.exec(range);
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (stat.size <= 0 || start >= stat.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': contentType,
        'Cache-Control': 'no-cache',
      });
      pipeStream(fs.createReadStream(resolved, { start, end }));
      return;
    }
  }
  res.writeHead(200, {
    'Content-Length': stat.size,
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  });
  pipeStream(fs.createReadStream(resolved));
}
