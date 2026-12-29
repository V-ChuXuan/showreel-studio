import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { alignScriptWithAsrSegments, syncRunSubtitles } from './subtitles.mjs';
import {
  buildBriefEnhancementPrompt,
  buildRenderExtraArgs,
  buildSceneEnhancementContext,
  buildStillTimesForTask,
  buildVisualReviewExtraRules,
  shouldUseAsrTimestamps,
  shouldUseChapterBuild,
  shouldUseToneJsScore,
  shouldUseVoiceDucking,
} from './enhancements.mjs';

const execFileAsync = promisify(execFile);
const FFMPEG_BIN_DIR = String(process.env.FFMPEG_BIN_DIR || '').trim();

function ffmpegTool(name) {
  const executable = process.platform === 'win32' ? `${name}.exe` : name;
  const bundled = path.join(FFMPEG_BIN_DIR, executable);
  return fs.existsSync(bundled) ? bundled : name;
}

const runFfmpeg = (args, options) => execFileAsync(ffmpegTool('ffmpeg'), args, options);

export async function probeAudioDuration(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return 0;
  try {
    const { stdout } = await execFileAsync(
      ffmpegTool('ffprobe'),
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeout: 15000 }
    );
    const sec = Number(String(stdout || '').trim());
    return Number.isFinite(sec) && sec > 0 ? sec : 0;
  } catch {
    return 0;
  }
}

export async function ensureAudioFitsPicture(workDir, runId = '') {
  const timelinePath = path.join(workDir, 'timeline.js');
  if (!fs.existsSync(timelinePath)) return 0;
  const source = fs.readFileSync(timelinePath, 'utf8');
  const durMatch = /export\s+const\s+DUR\s*=\s*([\d.]+)/.exec(source);
  if (!durMatch) throw new Error('timeline.js 缺少 export const DUR');
  const pictureDur = Number(durMatch[1]);
  if (!Number.isFinite(pictureDur) || pictureDur <= 0) {
    throw new Error('timeline.js 的 DUR 必须是正数');
  }

  const audioDir = path.join(workDir, 'audio');
  const finalWav = path.join(audioDir, 'final.wav');
  const narrationWav = path.join(audioDir, 'narration.wav');
  const musicWav = path.join(audioDir, 'music.wav');
  const activeAudio = fs.existsSync(finalWav)
    ? finalWav
    : fs.existsSync(narrationWav)
    ? narrationWav
    : fs.existsSync(musicWav)
    ? musicWav
    : null;
  if (!activeAudio) return pictureDur;

  const audioDur = await probeAudioDuration(activeAudio);
  if (audioDur <= 0) throw new Error(`无法读取音频时长：${activeAudio}`);

  if (fs.existsSync(narrationWav)) {
    const targetDur = Math.ceil(audioDur);
    if (targetDur <= pictureDur) return pictureDur;
    const patched = extendTimelineTo(source, targetDur);
    fs.writeFileSync(timelinePath, patched, 'utf8');
    emitLiveLog({
      runId,
      step: 'audio',
      text: `✓ 已按人声 ${audioDur.toFixed(2)}s 将画面 ${pictureDur}s 延展至 ${targetDur}s，并顺延末镜`,
    });
    return targetDur;
  }

  if (audioDur <= pictureDur + 0.02) return pictureDur;
  const fadeStart = Math.max(0, pictureDur - 0.5);
  const tmpWav = path.join(audioDir, `trimmed-${process.pid}-${Date.now()}.wav`);
  try {
    await runFfmpeg(
      [
        '-y',
        '-i',
        activeAudio,
        '-t',
        pictureDur.toFixed(3),
        '-af',
        `afade=t=out:st=${fadeStart.toFixed(3)}:d=0.5`,
        '-ar',
        '44100',
        '-ac',
        '2',
        tmpWav,
      ],
      { timeout: 60000 }
    );
    try {
      fs.renameSync(tmpWav, activeAudio);
    } catch (err) {
      // Windows fallback when preview/editor holds a read handle on activeAudio
      if (err?.code === 'EPERM' || err?.code === 'EBUSY') {
        fs.copyFileSync(tmpWav, activeAudio);
      } else {
        throw err;
      }
    }
  } finally {
    fs.rmSync(tmpWav, { force: true });
  }
  emitLiveLog({
    runId,
    step: 'audio',
    text: `✓ 已将纯配乐裁剪并淡出至画面时长 ${pictureDur.toFixed(2)}s`,
  });
  return pictureDur;
}

function extendTimelineTo(source, targetDur) {
  let nextSource = source.replace(/export\s+const\s+DUR\s*=\s*[\d.]+/, `export const DUR = ${targetDur}`);
  const shotsMatch = /export\s+const\s+SHOTS\s*=\s*\[[\s\S]*?\];/.exec(nextSource);
  if (!shotsMatch) return nextSource;
  const shotsBlock = shotsMatch[0];
  const boundaryMatches = [...shotsBlock.matchAll(/\b(t1|end)\s*:\s*([\d.]+)/g)];
  if (!boundaryMatches.length) return nextSource;
  const lastMatch = boundaryMatches[boundaryMatches.length - 1];
  const lastEnd = Number(lastMatch[2]);
  if (!Number.isFinite(lastEnd) || lastEnd >= targetDur) return nextSource;
  const key = lastMatch[1];
  const tokenRe = new RegExp(`(${key}\\s*:\\s*)${lastMatch[2].replace('.', '\\.')}(?=[\\s,}\\]])`);
  const lastIdx = shotsBlock.lastIndexOf(lastMatch[0]);
  if (lastIdx < 0) return nextSource;
  const tail = shotsBlock.slice(lastIdx).replace(tokenRe, `$1${targetDur}`);
  const nextShots = shotsBlock.slice(0, lastIdx) + tail;
  return nextSource.replace(shotsBlock, () => nextShots);
}

const liveListeners = new Set();
const runLogDirs = new Map();
const activeRunAborts = new Map();

export function beginRunExecution(runId) {
  if (!runId) return null;
  const controller = new AbortController();
  activeRunAborts.set(runId, controller);
  return controller;
}

export function endRunExecution(runId) {
  if (runId) activeRunAborts.delete(runId);
}

export function getRunSignal(runId) {
  return runId ? activeRunAborts.get(runId)?.signal : undefined;
}

export function isRunCancelled(runId) {
  return Boolean(runId && activeRunAborts.get(runId)?.signal?.aborted);
}

export function cancelRunExecution(runId) {
  const controller = runId ? activeRunAborts.get(runId) : null;
  if (!controller) return false;
  if (!controller.signal.aborted) {
    controller.abort(new Error('任务已手动中止'));
  }
  return true;
}

export function formatFriendlyError(raw) {
  const text = String(raw || '').trim();
  if (!text) return '未知错误';
  if (/已手动中止|AbortError|aborted/i.test(text)) {
    return '任务已手动中止，可点击「从失败处继续」恢复执行';
  }
  if (/ECONNREFUSED|fetch failed|ENOTFOUND|ECONNRESET/i.test(text)) {
    return `无法连接模型服务（请检查本地网关是否已启动或网络是否通畅）\n原始信息：${text}`;
  }
  if (/\b(401|403)\b|invalid[_\s-]?api[_\s-]?key|unauthorized|authentication/i.test(text)) {
    return `模型 API 鉴权失败（请到「模型配置」检查 API Key 是否正确或已过期）\n原始信息：${text}`;
  }
  if (/\b429\b|rate[_\s-]?limit|quota|insufficient_quota|余额/i.test(text)) {
    return `模型请求触发限流或配额不足（可稍后重试或切换其他模型）\n原始信息：${text}`;
  }
  if (/context[_\s-]?length|maximum context|too many tokens|token limit/i.test(text)) {
    return `输入文档超出该模型的上下文长度上限（建议精简内容或按章节拆分制作）\n原始信息：${text}`;
  }
  if (/超时|timeout|ETIMEDOUT/i.test(text)) {
    return `执行超时（可检查网络状况或点击「从失败处继续」重试）\n原始信息：${text}`;
  }
  return text;
}

export function registerRunLogDir(runId, workDir) {
  if (runId && workDir) {
    runLogDirs.set(runId, workDir);
  }
}

export function subscribeLiveLogs(listener) {
  liveListeners.add(listener);
  return () => liveListeners.delete(listener);
}

export function emitLiveLog({ type = 'log', runId = '', runTitle = '', step = 'system', text = '' }) {
  const clean = String(text || '').trim();
  if (type === 'log' && !clean) return;
  const event = {
    type,
    time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    runId,
    runTitle,
    step,
    text: clean,
  };
  if (type === 'log' && runId) {
    const workDir = runLogDirs.get(runId);
    if (workDir) {
      try {
        const qaDir = path.join(workDir, 'qa');
        fs.mkdirSync(qaDir, { recursive: true });
        fs.appendFileSync(path.join(qaDir, 'run.log'), `${JSON.stringify(event)}\n`, 'utf8');
      } catch {
        // non-fatal: never interrupt pipeline execution due to log file I/O
      }
    }
  }
  for (const fn of liveListeners) {
    try {
      fn(event);
    } catch {
      // ignore closed listener
    }
  }
}

export function readRunLogLines(run, maxLines = 800) {
  if (!run) return [];
  const logFile = run.workDir ? path.join(run.workDir, 'qa', 'run.log') : '';
  if (logFile && fs.existsSync(logFile)) {
    try {
      const raw = fs.readFileSync(logFile, 'utf8');
      const lines = raw
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-maxLines)
        .map((line, index) => {
          try {
            const parsed = JSON.parse(line);
            return {
              id: `file-${run.id}-${index}`,
              time: parsed.time || '',
              runId: parsed.runId || run.id,
              runTitle: parsed.runTitle || run.title || run.taskName || '',
              step: parsed.step || 'system',
              text: String(parsed.text || ''),
            };
          } catch {
            return {
              id: `file-${run.id}-${index}`,
              time: '',
              runId: run.id,
              runTitle: run.title || run.taskName || '',
              step: 'system',
              text: line,
            };
          }
        })
        .filter((item) => item.text);
      if (lines.length > 0) return lines;
    } catch {
      // fall through to step-record reconstruction
    }
  }

  // Fallback for runs created before run.log persistence was added
  const fallback = [];
  const title = run.title || run.taskName || '';
  for (const stepKey of ['brief', 'audio', 'scene', 'render_mp4', 'qa']) {
    const rec = run.steps?.[stepKey];
    if (!rec) continue;
    const t = rec.endedAt ? new Date(rec.endedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '';
    const body = rec.error || rec.summary;
    if (body) {
      for (const part of String(body).split(/\r?\n/).filter(Boolean)) {
        fallback.push({
          id: `hist-${run.id}-${stepKey}-${fallback.length}`,
          time: t,
          runId: run.id,
          runTitle: title,
          step: stepKey,
          text: part,
        });
      }
    }
  }
  if (fallback.length === 0 && run.lastQaOutput) {
    for (const part of String(run.lastQaOutput).split(/\r?\n/).filter(Boolean).slice(0, 80)) {
      fallback.push({
        id: `qa-${run.id}-${fallback.length}`,
        time: '',
        runId: run.id,
        runTitle: title,
        step: 'qa',
        text: part,
      });
    }
  }
  return fallback;
}

function runCmdStreaming(cmd, args, { runId = '', step = 'exec', timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const signal = getRunSignal(runId);
    if (signal?.aborted) {
      reject(new Error('任务已手动中止'));
      return;
    }
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let lineBuf = '';
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      try {
        child.kill();
      } catch {
        // ignore already exited child
      }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`执行超时 (${Math.round(timeout / 1000)}s)`));
    }, timeout);

    const flush = (chunk) => {
      lineBuf += chunk;
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() || '';
      for (const line of lines) {
        if (line.trim()) emitLiveLog({ runId, step, text: line });
      }
    };

    child.stdout.on('data', (buf) => {
      const s = buf.toString('utf8');
      stdout += s;
      flush(s);
    });
    child.stderr.on('data', (buf) => {
      const s = buf.toString('utf8');
      stderr += s;
      flush(s);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(aborted ? new Error('任务已手动中止') : err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (lineBuf.trim()) emitLiveLog({ runId, step, text: lineBuf });
      if (aborted) {
        reject(new Error('任务已手动中止'));
      } else if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const err = new Error(`${stderr || stdout || `exit code ${code}`}`.trim());
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      }
    });
  });
}

export function ensureScaffold(skillPath, workDir) {
  const starterDir = path.join(skillPath, 'assets', 'starter');
  if (!fs.existsSync(starterDir)) {
    throw new Error(`未找到 starter 目录：${starterDir}`);
  }
  fs.mkdirSync(workDir, { recursive: true });
  for (const name of ['package.json', 'motion.js', 'narration.js', 'preview.js', 'score.mjs', 'timeline.js', 'index.html']) {
    const src = path.join(starterDir, name);
    const dst = path.join(workDir, name);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.copyFileSync(src, dst);
    }
  }
}

export async function callLlm(
  model,
  systemPrompt,
  userPrompt,
  { runId = '', step = 'llm', imageBase64 = '', imageMime = 'image/png' } = {}
) {
  if (!model.endpoint) {
    throw new Error(`模型「${model.name}」未配置 API Endpoint`);
  }
  emitLiveLog({
    runId,
    step,
    text: `→ 请求模型 ${model.provider || model.name} · ${model.modelId}...`,
  });
  const apiKey = (model.apiKey || '').trim() || (model.apiKeyEnv ? process.env[model.apiKeyEnv] || '' : '');
  if (!apiKey && model.apiKeyEnv) {
    throw new Error(`模型「${model.name}」未配置 API Key`);
  }

  const ep = model.endpoint.replace(/\/+$/, '');
  const signal = getRunSignal(runId);
  if (signal?.aborted) {
    throw new Error('任务已手动中止');
  }
  const effort = ['low', 'medium', 'high'].includes(model.reasoningEffort)
    ? model.reasoningEffort
    : '';
  const started = Date.now();

  // Anthropic Messages API
  if (ep.includes('anthropic.com')) {
    const url = ep.endsWith('/messages') ? ep : `${ep}/v1/messages`;
    const budgetMap = { low: 2048, medium: 6144, high: 12288 };
    const userContent = imageBase64
      ? [
          { type: 'image', source: { type: 'base64', media_type: imageMime, data: imageBase64 } },
          { type: 'text', text: userPrompt },
        ]
      : userPrompt;
    const body = {
      model: model.modelId,
      max_tokens: effort ? budgetMap[effort] + 8192 : 8192,
      system: systemPrompt,
      messages: [{ role: 'user', content: userContent }],
    };
    if (effort) {
      body.thinking = { type: 'enabled', budget_tokens: budgetMap[effort] };
    }
    const resp = await fetch(url, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok) throw new Error(data?.error?.message || `HTTP ${resp.status}`);
    const text = (data?.content || []).map((c) => c.text || '').join('\n').trim();
    if (!text) throw new Error('模型返回内容为空');
    return { text, elapsedMs: Date.now() - started };
  }

  // Google Gemini REST API
  if (ep.includes('generativelanguage.googleapis.com')) {
    const url = `${ep}/models/${encodeURIComponent(model.modelId)}:generateContent`;
    const geminiBudget = { low: 1024, medium: 4096, high: 10240 };
    const parts = imageBase64
      ? [{ inline_data: { mime_type: imageMime, data: imageBase64 } }, { text: userPrompt }]
      : [{ text: userPrompt }];
    const body = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts }],
    };
    if (effort) {
      body.generationConfig = { thinkingConfig: { thinkingBudget: geminiBudget[effort] } };
    }
    const resp = await fetch(url, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok) throw new Error(data?.error?.message || `HTTP ${resp.status}`);
    const text = (data?.candidates?.[0]?.content?.parts || [])
      .filter((p) => !p?.thought)
      .map((p) => p.text || '')
      .join('\n')
      .trim();
    if (!text) throw new Error('模型返回内容为空');
    return { text, elapsedMs: Date.now() - started };
  }

  // Default: OpenAI-compatible (Magpie, OpenAI, DeepSeek, DashScope, OpenRouter) using SSE stream to avoid idle timeouts
  const url = ep.endsWith('/chat/completions')
    ? ep
    : ep.endsWith('/responses')
    ? ep.replace(/\/responses$/, '/chat/completions')
    : `${ep}/chat/completions`;

  const openAiUserContent = imageBase64
    ? [
        { type: 'text', text: userPrompt },
        { type: 'image_url', image_url: { url: `data:${imageMime};base64,${imageBase64}` } },
      ]
    : userPrompt;

  const reqPayload = {
    model: model.modelId,
    temperature: 0.4,
    stream: true,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: openAiUserContent },
    ],
  };
  if (effort) {
    reqPayload.reasoning_effort = effort;
  }

  const resp = await fetch(url, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey || 'local-gateway'}`,
    },
    body: JSON.stringify(reqPayload),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    let msg = `HTTP ${resp.status}`;
    try {
      const parsed = JSON.parse(errText);
      msg = parsed?.error?.message || parsed?.message || msg;
    } catch {
      if (errText) msg = `${msg}: ${errText.slice(0, 200)}`;
    }
    throw new Error(msg);
  }

  const contentType = resp.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream') || !resp.body) {
    const data = await resp.json();
    const text = data.choices?.[0]?.message?.content?.trim() || '';
    if (!text) throw new Error('模型返回内容为空');
    return { text, elapsedMs: Date.now() - started };
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  let reasoningLen = 0;
  let lastReportedLen = 0;
  let lastReportedReasoning = 0;

  const parseSseLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    try {
      const chunk = JSON.parse(payload);
      const deltaObj = chunk.choices?.[0]?.delta;
      const reasoningDelta = deltaObj?.reasoning_content || deltaObj?.reasoning;
      if (typeof reasoningDelta === 'string' && reasoningDelta.length > 0) {
        reasoningLen += reasoningDelta.length;
        if (reasoningLen - lastReportedReasoning >= 500) {
          lastReportedReasoning = reasoningLen;
          emitLiveLog({
            runId,
            step,
            text: `模型思考中 (${reasoningLen} 字)…`,
          });
        }
      }
      const delta = deltaObj?.content;
      if (typeof delta === 'string') {
        content += delta;
        if (content.length - lastReportedLen >= 180) {
          lastReportedLen = content.length;
          const snippet = content
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(-1)[0]
            ?.slice(0, 64);
          emitLiveLog({
            runId,
            step,
            text: `生成中 (${content.length} 字)… ${snippet || ''}`,
          });
        }
      }
    } catch {
      // ignore keepalive/non-json lines
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) parseSseLine(line);
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const line of buffer.split(/\r?\n/)) parseSseLine(line);
  }

  const text = content.trim();
  if (!text) {
    if (reasoningLen > 0) {
      throw new Error(
        `模型在思考阶段耗尽输出额度（思考 ${reasoningLen} 字，未输出正文），建议调低思考强度或减少叠加的画面插件后重试`
      );
    }
    throw new Error('模型流式返回内容为空');
  }
  return { text, elapsedMs: Date.now() - started };
}

function extractFileBlock(text, fileName, fallbackLang) {
  const escaped = fileName.replace(/\./g, '\\.');
  // Prefer anchored heading/filename line immediately preceding a fenced code block
  const explicitHeading = new RegExp(
    `(?:^|\\n)\\s*(?:#{1,6}\\s*|\\*\\*)?\\\`?${escaped}\\\`?(?:\\*\\*)?[^\\n]*\\n+\`\`\`[^\\n]*\\n([\\s\\S]*?)\`\`\``,
    'i'
  );
  const m1 = explicitHeading.exec(text);
  if (m1?.[1]) return m1[1].trim();

  if (fallbackLang) {
    const langRe = new RegExp(`\`\`\`${fallbackLang}\\b[^\\n]*\\n([\\s\\S]*?)\`\`\``, 'i');
    const m2 = langRe.exec(text);
    if (m2?.[1]) return m2[1].trim();
  }
  return '';
}

export async function runStepBrief({ skillPath, run, task, genModel }) {
  fs.mkdirSync(run.workDir, { recursive: true });
  const needAutoNarration =
    task.narration === 'tts' && !(task.narrationScript && task.narrationScript.trim());

  const systemPrompt = [
    '你是 motion-showreel 动效视频导演兼内容编辑，严格遵守 SKILL.md 规范输出可执行、信息密度高的 brief.md（Markdown 格式）。',
    '核心内容要求：',
    '1. 事实红线：先完整消化原文，忠实保留真实数据、指标、公式、核心考点、结构对比与关键结论，禁止编造数字或退化成空洞大字卡。',
    '2. 画面与口播双轨分离：每个镜头必须区分「视觉呈现」（明确选择 hero / metrics / comparison / bar_chart / steps / takeaway 等可视化结构与简短画面标签，禁止大段文字堆砌）和「口播解说」（自然口语化表达，与画面互补而非照念屏幕）。',
    '3. 表达高密度且紧凑可执行：保留全部关键信息与镜头数据，避免重复啰嗦的修饰语。',
    '4. 必须包含：Reel Read（format / benchmark / structure / style / takeaway / hook / signature / palette / typography / motion / sound / forbidden）、核心事实清单与详细分镜表（镜头ID、起止秒数、可视化类型、具体画面数据、文案）。',
    needAutoNarration
      ? '5. 由于已开启 AI 配音且用户未提供口播原稿，请在 brief.md 最末尾严格附加以下区块，输出连贯自然的纯中文口播稿（不要 Markdown 符号、不要镜头编号或括号动作提示，直接可供 TTS 朗读；若原文含 LaTeX 公式、Markdown 或 HTML 表格，口播中必须转译为自然中文口语，严禁保留 $、\\、|---| 或标签符号，而画面视觉呈现应准确保留表格数据与公式结构）：\n<!-- NARRATION_START -->\n（此处写完整口播稿）\n<!-- NARRATION_END -->'
      : '',
    buildBriefEnhancementPrompt(task),
  ]
    .filter(Boolean)
    .join('\n');

  const durationLine =
    Number(task.duration) > 0
      ? `时长：${task.duration} 秒 · 画幅：${task.orientation} (${task.resolution} @ ${task.fps}fps)`
      : `时长：不限（请根据内容密度与段落结构自主规划最舒适的总时长秒数，并在 brief.md 中写明） · 画幅：${task.orientation} (${task.resolution} @ ${task.fps}fps)`;

  const userPrompt = [
    `任务名称：${task.name}`,
    durationLine,
    `BGM：${task.music} · 音效：${task.soundEffects} · 口播：${task.narration}`,
    `风格要求：${task.style || '请给出清晰且去 AI 味的视觉方向（禁止紫蓝发光渐变）'}`,
    '',
    '输入内容：',
    task.inputContent,
    task.narration === 'tts' && task.narrationScript ? `\n用户口播原稿（请严格按原稿节奏规划分镜，不要改写）：\n${task.narrationScript}` : '',
  ].join('\n');

  const { text, elapsedMs } = await callLlm(genModel, systemPrompt, userPrompt, {
    runId: run.id,
    step: 'brief',
  });
  fs.writeFileSync(path.join(run.workDir, 'brief.md'), text, 'utf8');

  if (needAutoNarration) {
    const narrationMatch = /<!--\s*NARRATION_START\s*-->([\s\S]*?)<!--\s*NARRATION_END\s*-->/i.exec(
      text
    );
    const extracted = narrationMatch?.[1]?.trim();
    if (extracted) {
      fs.writeFileSync(path.join(run.workDir, 'narration-script.txt'), extracted, 'utf8');
      emitLiveLog({
        runId: run.id,
        step: 'brief',
        text: `✓ 已同步提取口播稿 narration-script.txt (${extracted.length} 字)`,
      });
    }
  }

  emitLiveLog({
    runId: run.id,
    step: 'brief',
    text: `✓ brief.md 生成完成 (${(elapsedMs / 1000).toFixed(1)}s, ${text.length} 字)`,
  });
  return { ok: true, log: `[Step 1 · brief.md] 生成完成 (${(elapsedMs / 1000).toFixed(1)}s, ${text.length} 字符)` };
}

export async function runStepScene({ skillPath, run, task, genModel }, request = callLlm) {
  fs.mkdirSync(run.workDir, { recursive: true });
  const briefPath = path.join(run.workDir, 'brief.md');
  const briefRaw = fs.existsSync(briefPath) ? fs.readFileSync(briefPath, 'utf8') : task.inputContent;
  const brief = briefRaw.length > 24000 ? briefRaw.slice(0, 24000) : briefRaw;

  const subtitlesOn = task.narration === 'tts' && task.subtitles !== false;
  const sceneEnh = buildSceneEnhancementContext(task, run.workDir);
  const systemPrompt = [
    '你是 motion-showreel 前端动效工程师。直接输出完整、高质量、可直接运行的两个文件：`timeline.js` 和 `index.html`，不要写长篇解释。',
    '硬规则：',
    '1. `timeline.js` 导出 `BPM, BEAT, BAR, b, revealOn, DUR, SHOTS, CUES, HOLDS, DROPS`，其中 `DUR` 严格等于目标时长秒数。',
    '2. `index.html` 必须具名导入：`import { stageSize, setupCanvas } from "./motion.js";`，并按 `const { W, H } = stageSize(); const ctx = setupCanvas(document.getElementById("c"), W, H);` 初始化画布；暴露 `window.DUR = DUR`、`window.render = t => { ... }`，首帧 `window.render(0)` 后立即设置 `window.READY = true`。',
    '3. 严禁 `Math.random`、`Date.now`、`requestAnimationFrame`、`setTimeout` 或 CSS 动画，画面完全由参数 `t` 决定。',
    '4. 中文使用 `"Microsoft YaHei", "PingFang SC", sans-serif`，字号清晰不重叠、善用网格分栏、数据指标卡、对比条与视觉层次，避免每镜都做成单调的居中大字卡。',
    '5. 镜头入场后 0.8–1.0 秒内完成主体卡片/表格/图表的快速错峰呈现（元素间隔 0.15–0.25 秒），确保镜头中段画面饱满，不出现长时间半屏空白。',
    subtitlesOn
      ? '6. 已开启底部居中字幕：请将所有主要内容、图表与脚注严格布局在画布纵向 8%–84% 安全区内，底部 16% 留给字幕条，严禁底部文案与字幕重叠。'
      : '',
    `${subtitlesOn ? '7' : '6'}. 仅输出 \`### timeline.js\` + \`\`\`js 代码块 和 \`### index.html\` + \`\`\`html 代码块。`,
    sceneEnh.systemExtra,
  ]
    .filter(Boolean)
    .join('\n');

  const narrationWav = path.join(run.workDir, 'audio', 'narration.wav');
  const narrationDur = await probeAudioDuration(narrationWav);
  const minDurFromAudio = narrationDur > 0 ? Math.ceil(narrationDur + 1) : 0;

  const targetDurPrompt =
    minDurFromAudio > 0
      ? `真实配音时长：${narrationDur.toFixed(1)} 秒（硬要求：timeline.js 导出的 export const DUR 必须 >= ${minDurFromAudio}，且各镜头节奏完整覆盖这段配音时长） · 分辨率：${task.resolution} · 帧率：${task.fps}fps`
      : Number(task.duration) > 0
      ? `目标时长：${task.duration} 秒 · 分辨率：${task.resolution} · 帧率：${task.fps}fps`
      : `目标时长：按 brief.md 规划的总时长自动决定（在 timeline.js 中如实导出 export const DUR = <总秒数>） · 分辨率：${task.resolution} · 帧率：${task.fps}fps`;

  const userPrompt = [
    targetDurPrompt,
    '',
    '内容与风格摘要：',
    brief,
    sceneEnh.userExtra ? `\n${sceneEnh.userExtra}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const { text, elapsedMs } = await request(genModel, systemPrompt, userPrompt, {
    runId: run.id,
    step: 'scene',
  });
  const timelineCode = extractFileBlock(text, 'timeline.js', 'js');
  const htmlCode = extractFileBlock(text, 'index.html', 'html');

  if (!timelineCode || timelineCode === htmlCode || !htmlCode.includes('window.render')) {
    fs.mkdirSync(path.join(run.workDir, 'qa'), { recursive: true });
    fs.writeFileSync(path.join(run.workDir, 'qa', 'last-llm-raw.txt'), text, 'utf8');
    throw new Error('模型须分别返回 timeline.js 和包含 window.render 的 index.html（原始输出已保存）');
  }
  // Only copy runtime scaffold dependencies (motion.js, etc.) once real scene HTML is generated
  ensureScaffold(skillPath, run.workDir);
  fs.writeFileSync(path.join(run.workDir, 'timeline.js'), timelineCode, 'utf8');
  fs.writeFileSync(path.join(run.workDir, 'index.html'), htmlCode, 'utf8');

  // If narration audio was already synthesized before scene, inject synchronized subtitles before rendering stills
  if (narrationDur > 0 && task.narration === 'tts') {
    syncRunSubtitles({
      workDir: run.workDir,
      audioDurationSec: narrationDur,
      enabled: task.subtitles !== false,
    });
  }

  // Render real still frames + sheet via render.mjs (always prefer actual timeline.js DUR over requested task.duration)
  const renderScript = path.join(skillPath, 'scripts', 'render.mjs');
  const durationMatch = /export\s+const\s+DUR\s*=\s*([\d.]+)/.exec(timelineCode);
  let detectedDur = Number(durationMatch?.[1]) || 0;
  if (!detectedDur && Number(task.duration) > 0) {
    detectedDur = Number(task.duration);
  }
  const dur = Math.max(4, detectedDur || 15);
  const stillTimes = buildStillTimesForTask(task, dur);
  let stdout = '';
  let stderr = '';
  try {
    ({ stdout, stderr } = await runCmdStreaming(
      process.execPath,
      [renderScript, run.workDir, '--still', stillTimes, '--sheet', '--size', task.resolution],
      { runId: run.id, step: 'scene', timeout: 120000 }
    ));
  } catch (err) {
    if (err && typeof err === 'object') err.phase = 'render';
    throw err;
  }

  // Multimodal visual self-inspection (gracefully skipped if model does not support image inputs)
  const visualLog = await reviewAndRepairStills({
    skillPath,
    run,
    task,
    genModel,
    stillTimes,
    narrationDur,
  });

  // Also check determinism
  let detLog = '';
  try {
    const det = await execFileAsync(
      process.execPath,
      [renderScript, run.workDir, '--determinism', '--size', task.resolution],
      { timeout: 60000 }
    );
    detLog = `${det.stdout}${det.stderr}`.trim();
  } catch (err) {
    detLog = `[WARN] 确定性检查未通过：${err.stderr || err.message}`;
  }

  return {
    ok: true,
    log: `[Step 2 · 画面与静帧] LLM 生成耗时 ${(elapsedMs / 1000).toFixed(1)}s\n${stdout}${stderr}\n${visualLog}\n${detLog}`.trim(),
  };
}

export async function reviewAndRepairStills({ skillPath, run, task, genModel, stillTimes, narrationDur }, request = callLlm) {
  const sheetPath = path.join(run.workDir, 'qa', 'stills', 'sheet.png');
  const indexPath = path.join(run.workDir, 'index.html');
  if (!fs.existsSync(sheetPath) || !fs.existsSync(indexPath)) return '';

  const imageBase64 = fs.readFileSync(sheetPath).toString('base64');
  const extraVisualRules = buildVisualReviewExtraRules(task);
  const reviewSystem = [
    '你是资深动效视频审片导演。检查这张由多帧静帧拼成的联系表（sheet.png），只关注以下明显视觉硬伤：',
    '1. 整帧空屏，或超过 60% 画面空白仅显示单个孤立小块；',
    '2. 文字与文字、卡片与卡片明显重叠；',
    '3. 文字或图表超出画布边界被裁切；',
    '4. 前景字色与背景过于接近导致无法辨认；',
    '5. 底部字幕条与画面主体文字、卡片或脚注发生明显遮挡。',
    extraVisualRules,
    '如果整体可读且无上述明显硬伤，只回复一行：PASS',
    '如果存在上述硬伤，只回复以 FIX: 开头的一段简明问题列表（指出哪一帧有什么硬伤以及怎么改）。',
  ]
    .filter(Boolean)
    .join('\n');

  let reviewText = '';
  try {
    emitLiveLog({ runId: run.id, step: 'scene', text: '→ 正在进行静帧视觉自检...' });
    const res = await request(
      genModel,
      reviewSystem,
      '请检查这张静帧联系表是否存在空屏、重叠、裁切或对比度硬伤。',
      { runId: run.id, step: 'scene', imageBase64, imageMime: 'image/png' }
    );
    reviewText = typeof res?.text === 'string' ? res.text.trim() : '';
  } catch (err) {
    const msg = `[Visual QA] 当前模型不支持图像输入或审片跳过 (${err.message})`;
    emitLiveLog({ runId: run.id, step: 'scene', text: msg });
    return msg;
  }

  fs.writeFileSync(path.join(run.workDir, 'qa', 'visual-review.md'), reviewText, 'utf8');
  if (reviewText === 'PASS') {
    emitLiveLog({ runId: run.id, step: 'scene', text: '✓ 静帧视觉自检通过 (PASS)' });
    return '[Visual QA] PASS';
  }
  if (!/^FIX[ \t]*[:：]\s*\S/i.test(reviewText)) {
    const msg = reviewText
      ? '[Visual QA] INVALID 审片回复格式无效，未确认通过，保留原画面'
      : '[Visual QA] EMPTY 审片回复为空，未确认通过，保留原画面';
    emitLiveLog({ runId: run.id, step: 'scene', text: msg });
    return msg;
  }

  emitLiveLog({ runId: run.id, step: 'scene', text: '→ 视觉自检发现排版硬伤，开始定向修复 1 次...' });
  const prevHtml = fs.readFileSync(indexPath, 'utf8');
  const fixSystem = [
    '你是 motion-showreel 前端动效工程师。根据审片问题定向修复 index.html，不要破坏 window.render / window.READY / 确定性规则，仅输出修复后的 ### index.html + ```html 代码块。',
  ].join('\n');
  const fixUser = [
    '审片发现的硬伤：',
    reviewText,
    '',
    '当前 index.html：',
    prevHtml,
  ].join('\n');

  try {
    const fixed = await request(genModel, fixSystem, fixUser, { runId: run.id, step: 'scene' });
    const nextHtml = extractFileBlock(fixed.text, 'index.html', 'html');
    if (!nextHtml || !nextHtml.includes('window.render')) {
      return `[Visual QA] 发现问题但修复输出无效，保留原画面`;
    }
    fs.writeFileSync(indexPath, nextHtml, 'utf8');
    if (narrationDur > 0 && task.narration === 'tts') {
      syncRunSubtitles({
        workDir: run.workDir,
        audioDurationSec: narrationDur,
        enabled: task.subtitles !== false,
      });
    }
    const renderScript = path.join(skillPath, 'scripts', 'render.mjs');
    await runCmdStreaming(
      process.execPath,
      [renderScript, run.workDir, '--still', stillTimes, '--sheet', '--size', task.resolution],
      { runId: run.id, step: 'scene', timeout: 120000 }
    );
    emitLiveLog({ runId: run.id, step: 'scene', text: '✓ 静帧视觉定向修复完成并已更新静帧' });
    return `[Visual QA] 已完成 1 次视觉定向修复\n${reviewText}`;
  } catch (err) {
    // Roll back to previous working index.html so visual repair can never break a valid render
    fs.writeFileSync(indexPath, prevHtml, 'utf8');
    emitLiveLog({
      runId: run.id,
      step: 'scene',
      text: `[Visual QA] 修复渲染异常，已自动回滚保留原画面 (${err.message})`,
    });
    return `[Visual QA] 修复失败已回滚保留原画面`;
  }
}

export async function repairSceneAfterRenderFailure({ skillPath, run, task, genModel, error }, request = callLlm) {
  const indexPath = path.join(run.workDir, 'index.html');
  const timelinePath = path.join(run.workDir, 'timeline.js');
  const existingIndex = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : '';
  const existingTimeline = fs.existsSync(timelinePath) ? fs.readFileSync(timelinePath, 'utf8') : '';
  const errorText = `${error?.stdout || ''}${error?.stderr || ''}${error?.message || error}`
    .trim()
    .slice(-12000);
  fs.mkdirSync(path.join(run.workDir, 'qa'), { recursive: true });
  fs.writeFileSync(path.join(run.workDir, 'qa', 'scene-render-error.txt'), errorText, 'utf8');

  const systemPrompt = [
    '你是 motion-showreel 前端动效工程师，负责修复一次真实渲染失败。',
    '只输出两个完整代码块：### timeline.js 和 ### index.html。',
    '保持内容和视觉方向不变，只修复导致渲染失败的代码问题。',
    '必须保留 window.render、window.READY、stageSize、setupCanvas 和确定性渲染规则。',
  ].join('\n');
  const userPrompt = [
    `目标时长：${task.duration > 0 ? task.duration : '按 timeline.js 的 DUR'} 秒`,
    `分辨率：${task.resolution} · 帧率：${task.fps}fps`,
    '',
    '真实渲染错误：',
    errorText,
    '',
    '当前 timeline.js：',
    existingTimeline,
    '',
    '当前 index.html：',
    existingIndex,
  ].join('\n');
  const { text, elapsedMs } = await request(genModel, systemPrompt, userPrompt, {
    runId: run.id,
    step: 'scene',
  });
  const timelineCode = extractFileBlock(text, 'timeline.js', 'js');
  const htmlCode = extractFileBlock(text, 'index.html', 'html');
  if (!timelineCode || timelineCode === htmlCode || !htmlCode.includes('window.render')) {
    fs.writeFileSync(path.join(run.workDir, 'qa', 'scene-repair-raw.txt'), text, 'utf8');
    throw new Error('模型自愈须分别返回 timeline.js 和包含 window.render 的 index.html');
  }
  fs.writeFileSync(timelinePath, timelineCode, 'utf8');
  fs.writeFileSync(indexPath, htmlCode, 'utf8');

  const renderScript = path.join(skillPath, 'scripts', 'render.mjs');
  const durationMatch = /export\s+const\s+DUR\s*=\s*([\d.]+)/.exec(timelineCode);
  const duration = Math.max(4, Number(task.duration) || Number(durationMatch?.[1]) || 15);
  const stillTimes = [duration * 0.1, duration * 0.5, duration * 0.88]
    .map((value) => value.toFixed(1))
    .join(',');
  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    [renderScript, run.workDir, '--still', stillTimes, '--sheet', '--size', task.resolution],
    { timeout: 120000 }
  );
  return {
    ok: true,
    log: `[Step 2 · 画面自愈] 修复模型耗时 ${(elapsedMs / 1000).toFixed(1)}s\n${stdout}${stderr}`.trim(),
  };
}

async function transcribeNarrationWithAsr({ audioFile, asrModel, runId }) {
  if (!asrModel || !asrModel.endpoint || !fs.existsSync(audioFile)) return null;
  const apiKey =
    (asrModel.apiKey || '').trim() ||
    (asrModel.apiKeyEnv ? process.env[asrModel.apiKeyEnv] || '' : '');
  const url = asrModel.endpoint.replace(/\/+$/, '');
  const ext = path.extname(audioFile).toLowerCase();
  const mime = ext === '.mp3' ? 'audio/mpeg' : 'audio/wav';
  const buf = fs.readFileSync(audioFile);
  const form = new FormData();
  form.append('file', new Blob([buf], { type: mime }), path.basename(audioFile));
  form.append('model', asrModel.modelId || 'whisper-1');
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'segment');
  if (asrModel.language) form.append('language', asrModel.language);

  const signal = getRunSignal(runId);
  const resp = await fetch(url, {
    method: 'POST',
    signal,
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    body: form,
  });
  const data = await resp.json().catch(() => null);
  if (!resp.ok) {
    throw new Error(data?.error?.message || `ASR HTTP ${resp.status}`);
  }
  return Array.isArray(data?.segments) ? data.segments : [];
}

export async function runStepAudio({ skillPath, run, task, ttsModel, asrModel }) {
  const logs = [];
  const audioDir = path.join(run.workDir, 'audio');
  fs.mkdirSync(audioDir, { recursive: true });
  const narrationWav = path.join(audioDir, 'narration.wav');
  const musicWav = path.join(audioDir, 'music.wav');
  const finalWav = path.join(audioDir, 'final.wav');
  const hasRealTimeline = fs.existsSync(path.join(run.workDir, 'timeline.js'));

  if (task.narration === 'tts' && ttsModel) {
    const scriptFile = path.join(run.workDir, 'narration-script.txt');
    const endpoint = String(ttsModel.endpoint || '');

    if (endpoint.includes('xiaomimimo.com')) {
      const apiKey =
        (ttsModel.apiKey || '').trim() ||
        (ttsModel.apiKeyEnv ? process.env[ttsModel.apiKeyEnv] || '' : '');
      if (!apiKey) throw new Error(`TTS 模型「${ttsModel.name}」未配置 API Key`);

      let spokenText = '';
      if (fs.existsSync(scriptFile)) {
        spokenText = fs.readFileSync(scriptFile, 'utf8').trim();
      }
      if (!spokenText) {
        const briefPath = path.join(run.workDir, 'brief.md');
        const raw = fs.existsSync(briefPath)
          ? fs.readFileSync(briefPath, 'utf8')
          : task.inputContent || '';
        spokenText = raw.replace(/[#*`>|_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
      }
      if (!spokenText) throw new Error('口播文稿为空，无法调用小米 MiMo TTS');

      const revisionFile = path.join(audioDir, 'narration.txt');
      const existingRevision = fs.existsSync(revisionFile)
        ? fs.readFileSync(revisionFile, 'utf8').trim()
        : '';
      const ttsSignature = [
        ttsModel.modelId || 'mimo-v2.5-tts',
        ttsModel.voice || '冰糖',
        ttsModel.ttsStyle || '',
        spokenText,
      ].join('\n---\n');
      if (!fs.existsSync(narrationWav) || (ttsSignature !== existingRevision && spokenText !== existingRevision)) {
        const started = Date.now();
        const resp = await fetch(endpoint, {
          method: 'POST',
          signal: getRunSignal(run.id),
          headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
          body: JSON.stringify({
            model: ttsModel.modelId || 'mimo-v2.5-tts',
            messages: [
              {
                role: 'user',
                content: ttsModel.ttsStyle || '培训讲解，语气亲切沉稳，语速适中。',
              },
              { role: 'assistant', content: spokenText },
            ],
            audio: { format: 'mp3', voice: ttsModel.voice || '冰糖' },
          }),
        });
        const data = await resp.json().catch(() => null);
        if (!resp.ok) {
          throw new Error(data?.error?.message || `小米 MiMo TTS 失败 (HTTP ${resp.status})`);
        }
        const b64 = data?.choices?.[0]?.message?.audio?.data || '';
        if (!b64) throw new Error('小米 MiMo TTS 未返回音频数据');

        const mp3Path = path.join(audioDir, 'narration.mp3');
        fs.writeFileSync(mp3Path, Buffer.from(b64, 'base64'));
        await runFfmpeg(
          ['-y', '-i', mp3Path, '-ar', '44100', '-ac', '2', narrationWav],
          { timeout: 60000 }
        );
        fs.writeFileSync(revisionFile, ttsSignature, 'utf8');
        logs.push(
          `[TTS · 小米 MiMo] 音色「${ttsModel.voice || '冰糖'}」合成完成 (${((Date.now() - started) / 1000).toFixed(1)}s, ${spokenText.length} 字)`
        );
      } else {
        logs.push('[TTS · 小米 MiMo] 口播稿未变化，复用现有 narration.wav');
      }
    } else if (fs.existsSync(scriptFile)) {
      const narrationScript = path.join(skillPath, 'scripts', 'narration.mjs');
      const providerArg = ttsModel.provider.toLowerCase().includes('gemini')
        ? 'gemini'
        : ttsModel.provider.toLowerCase().includes('minimax')
        ? 'minimax'
        : ttsModel.endpoint || 'gemini';
      const args = [
        narrationScript,
        'tts',
        run.workDir,
        '--script',
        scriptFile,
        '--source',
        'user',
        '--provider',
        providerArg,
        '--model',
        ttsModel.modelId,
      ];
      if (ttsModel.voice) args.push('--voice', ttsModel.voice);
      const { stdout, stderr } = await execFileAsync(process.execPath, args, { timeout: 120000 });
      logs.push(`[TTS] ${stdout}${stderr}`.trim());
    }
  }

  if (task.music === 'ai' && hasRealTimeline) {
    ensureScaffold(skillPath, run.workDir);
    const audioScript = path.join(skillPath, 'scripts', 'audio.mjs');
    const scorePath = path.join(run.workDir, 'score.mjs');
    const useToneJs = shouldUseToneJsScore(task);
    let builtWithTone = false;

    if (useToneJs) {
      const toneStarter = path.join(skillPath, 'assets', 'starter', 'score.tone.js');
      const toneTarget = path.join(run.workDir, 'score.tone.js');
      if (fs.existsSync(toneStarter)) {
        if (!fs.existsSync(toneTarget)) {
          fs.copyFileSync(toneStarter, toneTarget);
        }
        try {
          const { stdout, stderr } = await execFileAsync(
            process.execPath,
            [audioScript, 'build', toneTarget],
            { timeout: 180000 }
          );
          logs.push(`[BGM · Tone.js 空间编曲] ${stdout}${stderr}`.trim());
          builtWithTone = true;
        } catch (err) {
          logs.push(
            `[BGM · Tone.js 回退] Tone.js 编曲异常 (${err.message})，已自动回退到内置合成器`
          );
        }
      }
    }

    if (!builtWithTone) {
      if (fs.existsSync(scorePath)) {
        const rawScore = fs.readFileSync(scorePath, 'utf8');
        if (rawScore.includes('CUES.find(') && !rawScore.includes('Array.isArray(CUES)')) {
          const safeScore = rawScore
            .replace(
              'const hit = CUES.find(',
              'const cueList = Array.isArray(CUES) ? CUES : [];\n  const hit = cueList.find('
            )
            .replace('for (const c of CUES)', 'for (const c of cueList)');
          fs.writeFileSync(scorePath, safeScore, 'utf8');
        }
      }
      const { stdout, stderr } = await execFileAsync(process.execPath, [audioScript, 'build', scorePath], {
        timeout: 120000,
      });
      logs.push(`[BGM] ${stdout}${stderr}`.trim());
    }
  }

  if (fs.existsSync(narrationWav) && fs.existsSync(musicWav)) {
    const useDucking = shouldUseVoiceDucking(task);
    const filterComplex = useDucking
      ? '[0:a]asplit=2[voice][sc];[1:a]volume=0.42[bgm];[bgm][sc]sidechaincompress=threshold=0.02:ratio=8:attack=25:release=350:makeup=1[ducked];[voice][ducked]amix=inputs=2:duration=longest:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[out]'
      : '[0:a]volume=1.0[v];[1:a]volume=0.22[m];[v][m]amix=inputs=2:duration=longest:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[out]';
    await runFfmpeg(
      [
        '-y',
        '-i',
        narrationWav,
        '-i',
        musicWav,
        '-filter_complex',
        filterComplex,
        '-map',
        '[out]',
        '-ar',
        '44100',
        '-ac',
        '2',
        finalWav,
      ],
      { timeout: 120000 }
    );
    logs.push(
      useDucking
        ? '[Mix · 人声闪避] 已启用侧链自动闪避（人声开口压低 BGM、停顿柔和回升）并标准化响度 (-14 LUFS) 至 audio/final.wav'
        : '[Mix] 已将人声配音与低音量 BGM 混音并标准化响度 (-14 LUFS) 至 audio/final.wav'
    );
  } else if (fs.existsSync(narrationWav)) {
    await runFfmpeg(
      [
        '-y',
        '-i',
        narrationWav,
        '-af',
        'loudnorm=I=-14:TP=-1.5:LRA=11',
        '-ar',
        '44100',
        '-ac',
        '2',
        finalWav,
      ],
      { timeout: 120000 }
    );
    const dur = await probeAudioDuration(finalWav);
    logs.push(
      `[Mix] 已输出标准化人声配音 audio/final.wav${dur > 0 ? `（真实时长 ${dur.toFixed(1)}s）` : ''}`
    );
  }

  const duration = await ensureAudioFitsPicture(run.workDir, run.id);

  // Sync deterministic subtitle overlay + SRT whenever narration audio is ready
  const narrationDur = await probeAudioDuration(narrationWav);
  if (task.narration === 'tts' && narrationDur > 0) {
    let overrideCues = null;
    let subtitleSource = 'estimated';
    const scriptFile = path.join(run.workDir, 'narration-script.txt');
    const rawScript = fs.existsSync(scriptFile) ? fs.readFileSync(scriptFile, 'utf8').trim() : '';

    if (shouldUseAsrTimestamps(task) && task.subtitles !== false && rawScript) {
      if (asrModel) {
        try {
          const uploadAudio = fs.existsSync(path.join(audioDir, 'narration.mp3'))
            ? path.join(audioDir, 'narration.mp3')
            : narrationWav;
          emitLiveLog({
            runId: run.id,
            step: 'audio',
            text: `→ 正在调用 ASR (${asrModel.name}) 提取真实语音时间戳...`,
          });
          const segments = await transcribeNarrationWithAsr({
            audioFile: uploadAudio,
            asrModel,
            runId: run.id,
          });
          if (segments && segments.length > 0) {
            overrideCues = alignScriptWithAsrSegments(rawScript, segments, narrationDur);
            subtitleSource = 'asr';
            logs.push(`[ASR 对齐] 已提取 ${segments.length} 段真实语音时间戳并回贴原稿字幕`);
          }
        } catch (err) {
          logs.push(`[ASR 降级] ASR 转录异常 (${err.message})，已自动降级为字数比例时间轴`);
        }
      } else {
        logs.push('[ASR 提示] 已开启 ASR 对齐但尚未配置 ASR 模型，自动使用字数比例时间轴');
      }
    }

    const sub = syncRunSubtitles({
      workDir: run.workDir,
      audioDurationSec: narrationDur,
      enabled: task.subtitles !== false,
      overrideCues,
      source: subtitleSource,
    });
    if (sub.count > 0) {
      logs.push(
        `[Subtitles] 已按${subtitleSource === 'asr' ? ' ASR 真实时间轴' : `口播时长 (${narrationDur.toFixed(1)}s)`} 生成 ${sub.count} 条字幕并导出 out/subtitles.srt`
      );
    }
  } else {
    syncRunSubtitles({ workDir: run.workDir, audioDurationSec: 0, enabled: false });
  }

  if (logs.length === 0) {
    logs.push('[Step 3 · 音频] 当前任务未启用 AI BGM 或 TTS，已跳过。');
  }

  return { ok: true, log: logs.join('\n'), duration };
}

function buildChapterManifest({ workDir, size, fps, audioRelPath, extraRenderArgs }) {
  const timelinePath = path.join(workDir, 'timeline.js');
  const timelineText = fs.existsSync(timelinePath) ? fs.readFileSync(timelinePath, 'utf8') : '';
  const durMatch = /export\s+const\s+DUR\s*=\s*([\d.]+)/.exec(timelineText);
  const rawDur = durMatch?.[1] ? Number(durMatch[1]) : 0;
  if (!Number.isFinite(rawDur) || rawDur <= 60 || rawDur > 1200) return null;

  // Frame-align total duration so build-long.mjs validateManifest passes strictly.
  const totalFrames = Math.round(rawDur * fps);
  const alignedDur = totalFrames / fps;

  // Split into ~60s chapters (frame-aligned), leaving no tiny trailing chapter (< 15s).
  const targetChapterFrames = Math.round(60 * fps);
  const chapters = [];
  let cursor = 0;
  let index = 1;
  while (cursor < totalFrames) {
    const remaining = totalFrames - cursor;
    const take =
      remaining <= Math.round(75 * fps) ? remaining : Math.min(targetChapterFrames, remaining);
    chapters.push({
      id: `ch${String(index).padStart(2, '0')}`,
      project: '.',
      start: cursor / fps,
      duration: take / fps,
    });
    cursor += take;
    index += 1;
  }

  const render = {};
  for (let i = 0; i < extraRenderArgs.length; i += 2) {
    const flag = extraRenderArgs[i]?.replace(/^--/, '');
    const val = Number(extraRenderArgs[i + 1]);
    if (flag && Number.isFinite(val)) render[flag] = val;
  }

  const manifest = {
    version: 1,
    duration: alignedDur,
    size,
    fps,
    ...(audioRelPath ? { audio: audioRelPath } : {}),
    chapters,
    ...(Object.keys(render).length > 0 ? { render } : {}),
  };
  return { manifest, alignedDur };
}

export async function runStepRenderMp4({ skillPath, run, task }) {
  await ensureAudioFitsPicture(run.workDir, run.id);
  const renderScript = path.join(skillPath, 'scripts', 'render.mjs');
  const buildLongScript = path.join(skillPath, 'scripts', 'build-long.mjs');
  const outMp4 = path.join(run.workDir, 'out', 'final.mp4');
  fs.mkdirSync(path.dirname(outMp4), { recursive: true });

  const finalWav = path.join(run.workDir, 'audio', 'final.wav');
  const musicWav = path.join(run.workDir, 'audio', 'music.wav');
  const audioFile = fs.existsSync(finalWav)
    ? finalWav
    : fs.existsSync(musicWav)
    ? musicWav
    : null;
  const audioRelPath = audioFile ? path.relative(run.workDir, audioFile).replace(/\\/g, '/') : null;
  const extraRenderArgs = buildRenderExtraArgs(task);

  if (shouldUseChapterBuild(task) && fs.existsSync(buildLongScript)) {
    const built = buildChapterManifest({
      workDir: run.workDir,
      size: task.resolution,
      fps: Number(task.fps) || 30,
      audioRelPath,
      extraRenderArgs,
    });
    if (built) {
      // Ensure top-level audio matches alignedDur within build-long's 50ms tolerance.
      // Write to a sibling .aligned.wav and point film.json to it so Windows never hits EPERM
      // when the live editor preview holds an open read handle on audio/final.wav.
      if (audioFile && audioRelPath) {
        const audioDur = await probeAudioDuration(audioFile);
        if (audioDur > 0 && Math.abs(audioDur - built.alignedDur) > 0.04) {
          const alignedRelPath = audioRelPath.replace(/\.wav$/i, '.aligned.wav');
          const alignedFile = path.join(run.workDir, alignedRelPath);
          await runFfmpeg(
            [
              '-y',
              '-i',
              audioFile,
              '-af',
              `apad=whole_dur=${built.alignedDur.toFixed(3)},atrim=0:${built.alignedDur.toFixed(3)}`,
              '-ar',
              '44100',
              '-ac',
              '2',
              alignedFile,
            ],
            { timeout: 120000 }
          );
          built.manifest.audio = alignedRelPath;
        }
      }

      const manifestPath = path.join(run.workDir, 'film.json');
      fs.writeFileSync(manifestPath, JSON.stringify(built.manifest, null, 2) + '\n', 'utf8');
      emitLiveLog({
        runId: run.id,
        step: 'render_mp4',
        text: `→ 已启用长视频分章渲染：共 ${built.manifest.chapters.length} 章（支持缓存复用与断点续渲）`,
      });
      const { stdout, stderr } = await runCmdStreaming(
        process.execPath,
        [buildLongScript, manifestPath, '--out', 'out/final.mp4', '--retries', '1', '--skip-qa'],
        {
          runId: run.id,
          step: 'render_mp4',
          timeout: 1800000,
        }
      );
      emitLiveLog({ runId: run.id, step: 'render_mp4', text: '✓ 分章渲染与拼接完成' });
      return { ok: true, log: `[Step 5 · 分章导出 MP4]\n${stdout}${stderr}`.trim() };
    }
    emitLiveLog({
      runId: run.id,
      step: 'render_mp4',
      text: '→ 当前视频时长 ≤ 60 秒，自动沿用标准直出渲染',
    });
  }

  const args = [
    renderScript,
    run.workDir,
    '--size',
    task.resolution,
    '--fps',
    String(task.fps),
    '--out',
    outMp4,
  ];
  if (audioFile) args.push('--audio', audioFile);

  if (extraRenderArgs.length > 0) {
    args.push(...extraRenderArgs);
    emitLiveLog({
      runId: run.id,
      step: 'render_mp4',
      text: `→ 已启用官方质感导出参数：${extraRenderArgs.join(' ')}`,
    });
  }

  emitLiveLog({ runId: run.id, step: 'render_mp4', text: '→ 开始逐帧渲染并合成 MP4...' });
  const { stdout, stderr } = await runCmdStreaming(process.execPath, args, {
    runId: run.id,
    step: 'render_mp4',
    timeout: 1200000,
  });
  emitLiveLog({ runId: run.id, step: 'render_mp4', text: '✓ MP4 导出完成' });
  return { ok: true, log: `[Step 5 · 导出 MP4]\n${stdout}${stderr}`.trim() };
}

export async function refineRunScene({ skillPath, run, task, genModel, instruction }) {
  const indexPath = path.join(run.workDir, 'index.html');
  const timelinePath = path.join(run.workDir, 'timeline.js');
  if (!fs.existsSync(indexPath)) {
    throw new Error('当前项目尚未生成画面源码，无法进行局部修改');
  }
  const prevHtml = fs.readFileSync(indexPath, 'utf8');
  const prevTimeline = fs.existsSync(timelinePath) ? fs.readFileSync(timelinePath, 'utf8') : '';
  const subtitlesOn = task.narration === 'tts' && task.subtitles !== false;

  const systemPrompt = [
    '你是 motion-showreel 前端动效工程师。根据用户的自然语言修改意见，对现有 `index.html`（必要时含 `timeline.js`）做定向增量修改。',
    '要求：',
    '1. 只修改用户明确提到的部分，保留其他已经正常工作的镜头、视觉层次、时长 `DUR` 与数据结构。',
    '2. 必须保留 `import { stageSize, setupCanvas } from "./motion.js";`、`window.DUR`、`window.render`、`window.READY = true` 以及确定性渲染规则（禁止 Math.random / Date.now / requestAnimationFrame / setTimeout）。',
    subtitlesOn
      ? '3. 当前开启了底部字幕，修改排版时继续预留底部 16% 字幕安全区（主体在纵向 8%–84% 内）。'
      : '',
    '4. 仅输出修改后的 `### index.html` + ```html 代码块；如果同时改了时间轴，也输出 `### timeline.js` + ```js 代码块。',
  ]
    .filter(Boolean)
    .join('\n');

  const userPrompt = [
    `用户修改意见：\n${instruction}`,
    '',
    '当前 timeline.js：',
    prevTimeline,
    '',
    '当前 index.html：',
    prevHtml,
  ].join('\n');

  emitLiveLog({
    runId: run.id,
    runTitle: run.title || run.taskName,
    step: 'scene',
    text: `→ 正在按修改意见微调画面：${instruction.slice(0, 60)}`,
  });

  const { text, elapsedMs } = await callLlm(genModel, systemPrompt, userPrompt, {
    runId: run.id,
    step: 'scene',
  });
  const nextHtml = extractFileBlock(text, 'index.html', 'html');
  const rawTimeline = /timeline\.js/i.test(text) ? extractFileBlock(text, 'timeline.js', 'js') : '';
  const nextTimeline = /export\s+const\s+DUR\s*=/.test(rawTimeline) ? rawTimeline : '';

  if (!nextHtml || !nextHtml.includes('window.render')) {
    throw new Error('模型未返回包含 window.render 的有效 index.html，已保留原画面');
  }

  try {
    if (nextTimeline) fs.writeFileSync(timelinePath, nextTimeline, 'utf8');
    fs.writeFileSync(indexPath, nextHtml, 'utf8');

    const narrationWav = path.join(run.workDir, 'audio', 'narration.wav');
    const narrationDur = await probeAudioDuration(narrationWav);
    if (narrationDur > 0 && task.narration === 'tts') {
      syncRunSubtitles({
        workDir: run.workDir,
        audioDurationSec: narrationDur,
        enabled: subtitlesOn,
      });
    }
    await ensureAudioFitsPicture(run.workDir, run.id);

    const renderScript = path.join(skillPath, 'scripts', 'render.mjs');
    const durMatch = /export\s+const\s+DUR\s*=\s*([\d.]+)/.exec(nextTimeline || prevTimeline);
    const dur = Math.max(4, Number(durMatch?.[1]) || Number(task.duration) || 15);
    const stillTimes = [dur * 0.1, dur * 0.5, dur * 0.88].map((v) => v.toFixed(1)).join(',');
    await runCmdStreaming(
      process.execPath,
      [renderScript, run.workDir, '--still', stillTimes, '--sheet', '--size', task.resolution],
      { runId: run.id, step: 'scene', timeout: 120000 }
    );
    emitLiveLog({
      runId: run.id,
      runTitle: run.title || run.taskName,
      step: 'scene',
      text: `✓ 画面局部微调完成 (${(elapsedMs / 1000).toFixed(1)}s)，已更新静帧`,
    });
    return { ok: true, elapsedMs };
  } catch (err) {
    fs.writeFileSync(indexPath, prevHtml, 'utf8');
    if (prevTimeline) fs.writeFileSync(timelinePath, prevTimeline, 'utf8');
    throw new Error(`微调后渲染校验失败，已自动回滚保留原画面：${err.message}`);
  }
}
