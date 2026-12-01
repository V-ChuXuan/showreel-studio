import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';
import path from 'node:path';
import { isMinerUApplicable, parseWithMinerU } from './plugins/mineru-parser.mjs';

export function cleanExtractedText(value) {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/^\s*--\s*\d+\s+of\s+\d+\s*--\s*$/gim, '')
    .replace(/\n[ \t]+\n/g, '\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function parseDocument({ fileName, buffer }) {
  const safeName = String(fileName || 'document').trim() || 'document';
  const ext = path.extname(safeName).toLowerCase();

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('文件内容为空');
  }

  // 热插拔 MinerU 结构化文档识别：仅在显式开启插件且文件为 PDF/DOCX 时尝试，异常自动回退本地解析
  let fallbackReason = '';
  if (isMinerUApplicable(safeName)) {
    try {
      const mineruResult = await parseWithMinerU({ fileName: safeName, buffer });
      if (mineruResult && !mineruResult.skipped && mineruResult.ok) {
        return {
          ...mineruResult,
          text: cleanExtractedText(mineruResult.text),
          chars: cleanExtractedText(mineruResult.text).length,
        };
      }
      if (mineruResult?.reason) fallbackReason = mineruResult.reason;
    } catch (err) {
      fallbackReason = err?.message || 'MinerU 网关调用失败';
      console.warn(`[doc-parser] MinerU 插件回退本地解析 (${safeName}): ${fallbackReason}`);
    }
  }

  if (ext === '.pdf') {
    const parser = new PDFParse({ data: buffer });
    try {
      const parsed = await parser.getText();
      const text = cleanExtractedText(parsed.text);
      if (!text) {
        throw new Error('PDF 中未提取到可选中文字（可能是纯扫描图片型 PDF）');
      }
      return {
        ok: true,
        fileName: safeName,
        fileType: 'PDF',
        text,
        chars: text.length,
        pages: parsed.total || undefined,
        parseEngine: 'local',
        ...(fallbackReason ? { fallbackReason } : {}),
      };
    } finally {
      await parser.destroy().catch(() => {});
    }
  }

  if (ext === '.docx') {
    const parsed = await mammoth.extractRawText({ buffer });
    const text = cleanExtractedText(parsed.value);
    if (!text) throw new Error('Word 文档正文为空');
    return {
      ok: true,
      fileName: safeName,
      fileType: 'Word',
      text,
      chars: text.length,
      parseEngine: 'local',
      ...(fallbackReason ? { fallbackReason } : {}),
    };
  }

  if (ext === '.doc') {
    throw new Error('暂不支持旧版 .doc 二进制格式，请在 Word/WPS 中另存为 .docx 或 .pdf 后上传');
  }

  if (!['.md', '.txt', '.json', '.csv', ''].includes(ext)) {
    throw new Error(`暂不支持 ${ext} 文件，请上传 PDF、Word、Markdown、TXT、JSON 或 CSV`);
  }

  const text = cleanExtractedText(buffer.toString('utf8'));
  return {
    ok: true,
    fileName: safeName,
    fileType: ext.replace('.', '').toUpperCase() || 'TEXT',
    text,
    chars: text.length,
  };
}

export async function parseBase64Document({ fileName, base64 }) {
  const raw = String(base64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!raw) throw new Error('文件内容为空');
  return parseDocument({ fileName, buffer: Buffer.from(raw, 'base64') });
}
