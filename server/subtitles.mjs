import fs from 'node:fs';
import path from 'node:path';

const START_MARKER = '<!-- SHOWREEL_SUBTITLES_START -->';
const END_MARKER = '<!-- SHOWREEL_SUBTITLES_END -->';

function stripTrailingPunctuation(s) {
  return s.replace(/[，、。！？；：,.!?;:]+$/g, '').trim();
}

export function splitIntoSubtitleSegments(rawText, maxChars = 22) {
  const cleaned = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!cleaned) return [];

  // Split by sentence-ending punctuation or newlines first
  const rawSentences = cleaned
    .split(/(?<=[。！？!?；;\n])/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  for (const sentence of rawSentences) {
    if (sentence.length <= maxChars) {
      chunks.push(sentence);
      continue;
    }
    // Further split long sentences on clause punctuation
    const clauses = sentence
      .split(/(?<=[，,、：:])/)
      .map((s) => s.trim())
      .filter(Boolean);

    let buf = '';
    for (const clause of clauses) {
      if (!buf) {
        buf = clause;
      } else if (buf.length + clause.length <= maxChars) {
        buf += clause;
      } else {
        chunks.push(buf);
        buf = clause;
      }
      // Hard-wrap an unusually long clause with no punctuation
      while (buf.length > maxChars + 4) {
        const cut = Math.ceil(buf.length / Math.ceil(buf.length / maxChars));
        chunks.push(buf.slice(0, cut));
        buf = buf.slice(cut);
      }
    }
    if (buf) chunks.push(buf);
  }

  // Merge tiny trailing fragments (<= 4 chars) into their neighbor when it fits
  const merged = [];
  for (const item of chunks) {
    const prev = merged[merged.length - 1];
    if (prev && item.length <= 4 && prev.length + item.length <= maxChars + 4) {
      merged[merged.length - 1] = prev + item;
    } else {
      merged.push(item);
    }
  }
  return merged.filter((s) => stripTrailingPunctuation(s).length > 0);
}

function speakingWeight(segment) {
  let weight = 0;
  for (const ch of segment) {
    if (/[。！？!?；;\n]/.test(ch)) weight += 2.2;
    else if (/[，,、：:]/.test(ch)) weight += 0.9;
    else if (/\s/.test(ch)) weight += 0.15;
    else weight += 1.0;
  }
  return Math.max(1, weight);
}

export function buildSubtitleCues(rawText, totalDurationSec) {
  const dur = Number(totalDurationSec);
  if (!Number.isFinite(dur) || dur <= 0.4) return [];
  const segments = splitIntoSubtitleSegments(rawText);
  if (segments.length === 0) return [];

  const padStart = Math.min(0.15, dur * 0.02);
  const padEnd = Math.min(0.15, dur * 0.02);
  const span = Math.max(0.2, dur - padStart - padEnd);

  const weights = segments.map(speakingWeight);
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  const cues = [];
  let cursor = padStart;
  for (let i = 0; i < segments.length; i++) {
    const share = (weights[i] / totalWeight) * span;
    const start = Number(cursor.toFixed(2));
    const end =
      i === segments.length - 1
        ? Number((dur - padEnd).toFixed(2))
        : Number(Math.max(start + 0.2, cursor + share).toFixed(2));
    cursor = end;
    cues.push({
      id: i + 1,
      start,
      end,
      text: stripTrailingPunctuation(segments[i]),
    });
  }
  return cues;
}

function formatSrtTime(sec) {
  const msTotal = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(msTotal / 3600000);
  const m = Math.floor((msTotal % 3600000) / 60000);
  const s = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  const p2 = (n) => String(n).padStart(2, '0');
  const p3 = (n) => String(n).padStart(3, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)},${p3(ms)}`;
}

export function formatSrt(cues) {
  return cues
    .map((c) => `${c.id}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}\n`)
    .join('\n');
}

function buildOverlaySnippet(cues) {
  const safeJson = JSON.stringify(cues).replace(/</g, '\\u003c');
  return [
    START_MARKER,
    '<style id="sr-subtitles-style">',
    '#sr-subtitle-box{position:fixed;left:50%;bottom:4.5%;transform:translateX(-50%);max-width:84%;padding:10px 22px;border-radius:10px;background:rgba(16,18,22,0.78);border:1px solid rgba(255,255,255,0.12);color:#F8FAFC;font-family:"Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif;font-size:clamp(22px,2.3vw,36px);font-weight:500;line-height:1.38;letter-spacing:0.02em;text-align:center;z-index:9999;pointer-events:none;box-shadow:0 6px 24px rgba(0,0,0,0.28);display:none;white-space:pre-wrap;word-break:break-word;}',
    '</style>',
    '<script id="sr-subtitles-script">',
    '(function(){',
    `var cues=${safeJson};`,
    'function getEl(){var el=document.getElementById("sr-subtitle-box");if(!el&&document.body){el=document.createElement("div");el.id="sr-subtitle-box";document.body.appendChild(el);}return el;}',
    'function updateSubtitle(t){var el=getEl();if(!el)return;var text="";for(var i=0;i<cues.length;i++){var c=cues[i];if(t>=c.start&&t<c.end){text=c.text;break;}}if(text){el.textContent=text;el.style.display="block";}else{el.style.display="none";}}',
    'var rawRender=null;',
    'function wrapRender(fn){if(typeof fn!=="function")return fn;return function(t){var res=fn.apply(this,arguments);updateSubtitle(Number(t)||0);return res;};}',
    'if(typeof window.render==="function"){rawRender=wrapRender(window.render);}',
    'Object.defineProperty(window,"render",{configurable:true,enumerable:true,get:function(){return rawRender;},set:function(fn){rawRender=wrapRender(fn);}});',
    '})();',
    '</script>',
    END_MARKER,
  ].join('\n');
}

function stripExistingOverlay(html) {
  const re = new RegExp(`${START_MARKER}[\\s\\S]*?${END_MARKER}\\r?\\n?`, 'g');
  return html.replace(re, '');
}

export function alignScriptWithAsrSegments(rawText, asrSegments, totalDurationSec) {
  const segments = splitIntoSubtitleSegments(rawText);
  if (segments.length === 0) return [];
  const validAsr = (Array.isArray(asrSegments) ? asrSegments : [])
    .map((s) => ({
      start: Number(s.start),
      end: Number(s.end),
      text: String(s.text || '').replace(/\s+/g, ''),
    }))
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start);

  if (validAsr.length === 0) {
    return buildSubtitleCues(rawText, totalDurationSec);
  }

  // Piecewise linear mapping from cumulative spoken char ratio -> real ASR clock time.
  // Keeps 100% original script text (zero ASR typos) while locking onto real speech pacing & pauses.
  const asrTotalChars = Math.max(
    1,
    validAsr.reduce((sum, s) => sum + Math.max(1, s.text.length), 0)
  );
  const anchors = [{ ratio: 0, time: validAsr[0].start }];
  let asrAcc = 0;
  for (const seg of validAsr) {
    asrAcc += Math.max(1, seg.text.length);
    anchors.push({ ratio: asrAcc / asrTotalChars, time: seg.end });
  }

  const timeAtRatio = (r) => {
    const clamped = Math.max(0, Math.min(1, r));
    for (let i = 1; i < anchors.length; i++) {
      const a = anchors[i - 1];
      const b = anchors[i];
      if (clamped <= b.ratio || i === anchors.length - 1) {
        const span = Math.max(1e-6, b.ratio - a.ratio);
        const k = Math.max(0, Math.min(1, (clamped - a.ratio) / span));
        return a.time + k * (b.time - a.time);
      }
    }
    return Number(totalDurationSec) || validAsr[validAsr.length - 1].end;
  };

  const weights = segments.map(speakingWeight);
  const totalWeight = Math.max(1, weights.reduce((a, b) => a + b, 0));
  const cues = [];
  let accW = 0;
  for (let i = 0; i < segments.length; i++) {
    const startRatio = accW / totalWeight;
    accW += weights[i];
    const endRatio = accW / totalWeight;
    const start = Number(timeAtRatio(startRatio).toFixed(2));
    const end = Number(Math.max(start + 0.18, timeAtRatio(endRatio)).toFixed(2));
    cues.push({
      id: i + 1,
      start,
      end,
      text: stripTrailingPunctuation(segments[i]),
    });
  }
  return cues;
}

export function syncRunSubtitles({
  workDir,
  audioDurationSec,
  enabled,
  overrideCues = null,
  source = 'estimated',
}) {
  const htmlPath = path.join(workDir, 'index.html');
  const scriptPath = path.join(workDir, 'narration-script.txt');
  const audioDir = path.join(workDir, 'audio');
  const outDir = path.join(workDir, 'out');

  if (!enabled) {
    if (fs.existsSync(htmlPath)) {
      const cleaned = stripExistingOverlay(fs.readFileSync(htmlPath, 'utf8'));
      fs.writeFileSync(htmlPath, cleaned, 'utf8');
    }
    return { count: 0, injected: false, source };
  }

  if (!fs.existsSync(scriptPath) || !Number.isFinite(audioDurationSec) || audioDurationSec <= 0.4) {
    return { count: 0, injected: false, source };
  }

  const rawText = fs.readFileSync(scriptPath, 'utf8').trim();
  const cues =
    Array.isArray(overrideCues) && overrideCues.length > 0
      ? overrideCues
      : buildSubtitleCues(rawText, audioDurationSec);
  if (cues.length === 0) return { count: 0, injected: false, source };

  fs.mkdirSync(audioDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(audioDir, 'subtitles.json'),
    JSON.stringify({ duration: audioDurationSec, source, cues }, null, 2),
    'utf8'
  );
  fs.writeFileSync(path.join(outDir, 'subtitles.srt'), formatSrt(cues), 'utf8');

  let injected = false;
  if (fs.existsSync(htmlPath)) {
    const cleaned = stripExistingOverlay(fs.readFileSync(htmlPath, 'utf8'));
    const snippet = buildOverlaySnippet(cues);
    // Inject right after <head> (or before first <script>) so the render setter catches module window.render assignment
    let nextHtml;
    if (/<head[^>]*>/i.test(cleaned)) {
      nextHtml = cleaned.replace(/<head[^>]*>/i, (m) => `${m}\n${snippet}`);
    } else if (/<body[^>]*>/i.test(cleaned)) {
      nextHtml = cleaned.replace(/<body[^>]*>/i, (m) => `${m}\n${snippet}`);
    } else {
      nextHtml = `${snippet}\n${cleaned}`;
    }
    fs.writeFileSync(htmlPath, nextHtml, 'utf8');
    injected = true;
  }

  return { count: cues.length, injected, source };
}
