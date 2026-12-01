import crypto from 'node:crypto';
import path from 'node:path';

/**
 * Hot-pluggable MinerU document parsing plugin (generic open-source version).
 *
 * Enable via environment variables:
 *   DOC_PARSE_PLUGIN=mineru
 *   MINERU_ENDPOINT=http://127.0.0.1:18080
 *   MINERU_TOKEN=<your-mineru-token>
 *
 * When disabled or unreachable, the caller automatically falls back to local pdf-parse / mammoth.
 */
const DEFAULT_TIMEOUT_MS = 180000;
const SUPPORTED_EXTS = new Set(['.pdf', '.docx']);

export function getMinerUPluginConfig() {
  const pluginFlag = String(process.env.DOC_PARSE_PLUGIN || 'off').trim().toLowerCase();
  const endpoint = String(process.env.MINERU_ENDPOINT || '').trim().replace(/\/+$/, '');
  const token = String(process.env.MINERU_TOKEN || '').trim();
  const timeoutMs = Math.max(15000, Number(process.env.MINERU_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS);

  const mode = pluginFlag === 'mineru' ? 'mineru' : 'off';
  const enabled = mode === 'mineru' && Boolean(endpoint);

  return { mode, enabled, endpoint, token, timeoutMs };
}

export function isMinerUApplicable(fileName) {
  const cfg = getMinerUPluginConfig();
  if (!cfg.enabled) return false;
  const ext = path.extname(String(fileName || '')).toLowerCase();
  return SUPPORTED_EXTS.has(ext);
}

export async function checkMinerUHealth(timeoutMs = 3000) {
  const cfg = getMinerUPluginConfig();
  if (!cfg.endpoint) {
    return { ok: false, enabled: false, endpoint: '', reason: '未配置 MINERU_ENDPOINT' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${cfg.endpoint}/health`, { signal: controller.signal });
    const data = await res.json().catch(() => ({}));
    return {
      ok: res.ok && (data.status === 'ok' || res.status === 200),
      enabled: cfg.enabled,
      endpoint: cfg.endpoint,
      hasToken: Boolean(cfg.token),
      mineruVersion: data.mineru_version || data.contract_version || '',
      reason: res.ok ? '' : `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      enabled: cfg.enabled,
      endpoint: cfg.endpoint,
      hasToken: Boolean(cfg.token),
      mineruVersion: '',
      reason: err?.message || '连接超时',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function parseWithMinerU(fileName, buffer) {
  const cfg = getMinerUPluginConfig();
  if (!cfg.enabled) return null;

  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (!SUPPORTED_EXTS.has(ext)) return null;

  const fileMd5 = crypto.createHash('md5').update(buffer).digest('hex');
  const form = new FormData();
  const mime =
    ext === '.pdf'
      ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  form.append('file', new Blob([buffer], { type: mime }), path.basename(fileName));

  const headers = {};
  if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(`${cfg.endpoint}/v1/parse`, {
      method: 'POST',
      headers,
      body: form,
      signal: controller.signal,
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(payload?.detail || payload?.message || `MinerU HTTP ${res.status}`);
    }
    const data = payload?.data || payload || {};
    const markdown = String(data.markdown || data.text || '')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!markdown) {
      throw new Error('MinerU 未返回有效正文');
    }
    const pages = Array.isArray(data.pages) && data.pages.length > 0 ? data.pages.length : undefined;
    const elements = Array.isArray(data.elements) ? data.elements : [];
    const imageCount = elements.filter((el) => {
      const t = String(el?.type || '').toLowerCase();
      return t === 'image' || t === 'figure';
    }).length;

    return {
      ok: true,
      fileName: path.basename(fileName),
      fileType: ext === '.docx' ? 'Word' : 'PDF',
      text: markdown,
      chars: markdown.length,
      pages,
      parseEngine: 'MINERU',
      imageCount,
      fileMd5,
      costMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}
