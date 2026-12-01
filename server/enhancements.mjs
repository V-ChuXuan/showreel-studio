import fs from 'node:fs';
import path from 'node:path';

/**
 * Hot-pluggable enhancement registry.
 * When a task has `enhancements: []` (the default), every hook returns empty / native defaults
 * so the native motion-showreel baseline experience is preserved 100% intact for A/B comparison.
 */
export const ENHANCEMENT_CATALOG = [
  {
    id: 'narration_sync_focus',
    name: '音画同步与逐条聚焦',
    shortName: '音画聚焦',
    stage: 'scene',
    description: '镜头紧跟配音节奏，讲到哪条重点就自动高亮聚焦哪一条',
  },
  {
    id: 'pacing_variety',
    name: '紧凑节奏与版式轮换',
    shortName: '节奏轮换',
    stage: 'brief+scene',
    description: '单页停留 8–16 秒，相邻镜头自动轮换不同图表与版式',
  },
  {
    id: 'concise_summary',
    name: '精华速览模式',
    shortName: '精华速览',
    stage: 'brief',
    description: '提炼文档最核心的 3–5 个结论，浓缩为约 1.5–2 分钟高密短视频',
  },
  {
    id: 'deep_visual_qa',
    name: '深度画面审片（6–9 帧）',
    shortName: '深度审片',
    stage: 'qa',
    description: '按片长抽检 6–9 个关键时间点审查排版，提前发现遮挡或孤字换行',
  },
  {
    id: 'continuous_narrative',
    name: '连续叙事与平滑承接',
    shortName: '连续叙事',
    stage: 'brief+scene',
    description: '主体元素在镜头间自然推进衔接，减少生硬的清屏翻页感',
  },
  {
    id: 'film_motion_grain',
    name: '丝滑动态与细腻质感',
    shortName: '电影质感',
    stage: 'render_mp4',
    description: '启用高采样动态模糊与微颗粒质感，动画更顺滑（导出较慢）',
  },
  {
    id: 'official_motion_text_qa',
    name: '成片文字与流畅度质检',
    shortName: '运动质检',
    stage: 'qa',
    description: '导出后额外检测文字越界、闪帧与长时间静止冻结',
  },
  {
    id: 'chapter_long_form',
    name: '长视频分章渲染',
    shortName: '分章渲染',
    stage: 'render_mp4',
    description: '超过 60 秒自动分章渲染并缓存，大幅提升长视频导出稳定性',
  },
  {
    id: 'voice_ducking_mix',
    name: '人声优先自动闪避',
    shortName: '人声闪避',
    stage: 'audio',
    description: '配音开口时背景音乐自动压低，停顿处柔和回升',
  },
  {
    id: 'style_library_director',
    name: '官方风格库与反俗套策划',
    shortName: '风格库策划',
    stage: 'brief+scene',
    description: '从官方 40+ 视觉风格库中匹配专属美学与辨识信号，避开千篇一律 AI 模板',
  },
  {
    id: 'tonejs_cinematic_score',
    name: 'Tone.js 空间感编曲',
    shortName: 'Tone.js 编曲',
    stage: 'audio',
    description: '切换至官方第 2 档 Tone.js 离线编曲引擎，配乐更具空间混响与电影质感',
  },
  {
    id: 'motion_craft_principles',
    name: '高质感运动与镜头语法',
    shortName: '运动语法',
    stage: 'scene',
    description: '强化前 1 秒视觉钩子、缓动惯性与关键记忆点，提升整体动态视频感',
  },
  {
    id: 'asr_exact_timestamps',
    name: 'ASR 真实时间戳对齐',
    shortName: 'ASR 对齐',
    stage: 'audio',
    description: '调用已配置的 ASR 模型提取真实语音时间轴，消除长视频字幕与高亮漂移',
  },
  {
    id: 'editorial_clean_cards',
    name: '去 AI 味精致排版（归藏视觉规范）',
    shortName: '去AI排版',
    stage: 'brief+scene',
    description: '禁用左竖线彩条与纯黑白，采用单主色+灰度分层、中文印刷排版、左上标题轴与安全区密度约束',
  },
  {
    id: 'humanizer_zh_copy',
    name: '去 AI 味自然口播与文案',
    shortName: '去AI文案',
    stage: 'brief',
    description: '剔除「值得注意的是/综上所述/赋能」等 AI 套话与高频破折号，改用短句、具体事实与自然教学口吻',
  },
  {
    id: 'brand_credit_signature',
    name: '机构落款与角标署名',
    shortName: '机构落款',
    stage: 'brief+scene',
    description: '在右上角安全区与片尾克制呈现机构或教师署名，适合对外分享与家校传播',
  },
];

const VALID_IDS = new Set(ENHANCEMENT_CATALOG.map((item) => item.id));

export function normalizeEnhancements(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((id) => String(id || '').trim()).filter((id) => VALID_IDS.has(id)))];
}

export function hasEnhancement(task, id) {
  return Array.isArray(task?.enhancements) && task.enhancements.includes(id);
}

/**
 * Additional system prompt directives for runStepBrief.
 */
export function buildBriefEnhancementPrompt(task) {
  const lines = [];
  if (hasEnhancement(task, 'concise_summary')) {
    lines.push(
      '[增强插件 · 精华速览] 请将全片精炼为 60–90 秒高密度精华版：只保留最具冲击力的 3–5 个核心结论与关键数据，删去次要细枝末节，口播控制在 260–420 字以内。'
    );
  }
  if (hasEnhancement(task, 'pacing_variety')) {
    lines.push(
      '[增强插件 · 节奏轮换] 规划分镜时尽量将单镜控制在 8–16 秒，长段落拆成“总览 → 特写”两镜；相邻镜头的视觉类型必须轮换（大数字 / 堆叠条 / 左右对比 / 红笔划改 / 编号清单），避免连续重复卡片网格；口播稿中避免数字区间连读歧义（如将“17-20四道题”写作“第十七到二十题，这四道题”），章节转折处加入自然停顿或引导语。'
    );
  }
  if (hasEnhancement(task, 'continuous_narrative')) {
    lines.push(
      '[官方插件 · 连续叙事] 严格遵循 motion-showreel 连续叙事理念：分镜表必须写清「观众要看懂什么变化、主体前后状态、如何承接上一个镜头」，禁止把口播逐句做成彼此孤立的静态标题卡再套淡入淡出。'
    );
  }
  if (hasEnhancement(task, 'style_library_director')) {
    lines.push(
      '[官方插件 · 风格库与反俗套] 必须从官方风格库中为本主题挑选最契合的 1 种视觉风格（如 swiss-editorial 瑞士印刷 / concept-morph 概念形变 / whiteboard-explainer 白板手绘 / data-motion 数据动态 / blueprint 工程蓝图 / risograph-print 孔版印刷 / minimal-ui 极简浅色界面 / paper-cut 纸艺分层），在 brief 中写明：1) 选定风格与推导后的主题配色；2) 2–3 个具体辨识信号；3) 明确禁止清单（禁止默认深色紫蓝渐变发光、居中大字全部同时淡入等 AI 俗套）。'
    );
  }
  if (hasEnhancement(task, 'editorial_clean_cards')) {
    lines.push(
      '[增强插件 · 去AI精致排版] 1) 在 brief 的 forbidden 清单中明确禁用：卡片左侧加粗彩条（border-left accent）、标题/页眉左侧竖杠、纯白 #fff 与纯黑 #000、彩虹多色图表、连续两条相邻分割线；2) 配色坚持暖纸白/深炭灰基调 + 单个主强调色 + 2–3 档中性灰；3) 除居中金句页外，各镜主标题统一左上对齐，区块间优先用留白与底色微差呼吸，不强套千篇一律白底矩形框。'
    );
  }
  if (hasEnhancement(task, 'humanizer_zh_copy')) {
    lines.push(
      '[增强插件 · 去AI自然文案] 画面短标签与自动口播稿严禁 AI 模板套话：1) 禁用空洞过渡词与官腔（如「值得注意的是」「综上所述」「不仅如此」「由此可见」「赋能」「抓手」「核心痛点」「深刻洞察」「颠覆性」）；2) 禁止高频破折号（——）和机械三段式排比，每句只讲一个具体事实或数字；3) 保持真人老师面对面讲解的自然节奏，用动词和真实数据推进，不堆砌空洞形容词和升华式结尾。'
    );
  }
  if (hasEnhancement(task, 'brand_credit_signature')) {
    const brandName = String(task?.brandName || '').trim() || '教学教研组';
    lines.push(
      `[增强插件 · 机构落款] 本片启用对外署名「${brandName}」：在片头角标与片尾收束屏预留克制的机构或教师落款位（低对比度小字，不抢正文视觉权重），严禁全屏斜向水印。`
    );
  }
  return lines.join('\n');
}

/**
 * Build a compact narration timeline block from audio/subtitles.json for narration_sync_focus.
 */
function readSubtitleTimelineContext(workDir) {
  const subPath = path.join(workDir, 'audio', 'subtitles.json');
  if (!fs.existsSync(subPath)) return '';
  try {
    const data = JSON.parse(fs.readFileSync(subPath, 'utf8'));
    const cues = Array.isArray(data?.cues) ? data.cues : [];
    if (cues.length === 0) return '';
    // Bucket cues into ~15s section anchors so prompt stays compact (<= 1,500 chars) and never bloats LLM context
    const buckets = [];
    let cur = null;
    for (const c of cues) {
      const start = Number(c.start) || 0;
      const end = Number(c.end) || start;
      if (!cur || start - cur.start >= 15) {
        if (cur) buckets.push(cur);
        cur = { start, end, lead: String(c.text || '').slice(0, 26) };
      } else {
        cur.end = end;
      }
    }
    if (cur) buckets.push(cur);
    const lines = buckets.map(
      (b) => `[${b.start.toFixed(1)}s–${b.end.toFixed(1)}s] ${b.lead}…`
    );
    return lines.join('\n').slice(0, 1600);
  } catch {
    return '';
  }
}

/**
 * Additional system + user prompt directives for runStepScene.
 */
export function buildSceneEnhancementContext(task, workDir) {
  const systemLines = [];
  const userBlocks = [];

  if (hasEnhancement(task, 'narration_sync_focus')) {
    systemLines.push(
      '[增强插件 · 音画聚焦] 1) 严格参照下方提供的「口播逐句时间戳」切分 SHOTS 起止时间，确保镜头切换与口播段落完全同步；2) 对超过 8 秒的镜头，主体内容在入场 1 秒内先全部铺底（不空屏），随后在镜头中段按参数 t 与口播进度依次聚焦高亮当前讲到的卡片/条目（当前项亮边框或手绘下划线扫过，其余项轻微降透明度至 0.65），避免画面长时间静止。'
    );
    const timelineText = readSubtitleTimelineContext(workDir);
    if (timelineText) {
      userBlocks.push(`口播逐句时间戳（请严格对齐镜头起止与镜头内聚焦节点）：\n${timelineText}`);
    }
  }

  if (hasEnhancement(task, 'pacing_variety')) {
    systemLines.push(
      '[增强插件 · 节奏轮换] 相邻镜头必须切换不同可视化构图（大数字冲击 / 堆叠条形图 / 左右对照表 / 编号清单），禁止连续两镜雷同排版；所有统计数字必须附带清晰单位或图例说明，避免孤字换行。'
    );
  }

  if (hasEnhancement(task, 'continuous_narrative')) {
    systemLines.push(
      '[官方插件 · 连续叙事] 保持镜头间的空间承接与对象状态演进（如保留上一镜的核心坐标轴/进度条/标题锚点平滑过渡到下一镜，而非每镜全屏清空重画），让对象的行为与关系随口播自然发展。'
    );
  }

  if (hasEnhancement(task, 'style_library_director')) {
    systemLines.push(
      '[官方插件 · 风格库执行] 落实 brief 选定的视觉风格与 1–2 个辨识信号（如纸纹/网格/蓝图线/手绘标注），主信号色克制在 1–2 个，避免深色紫蓝渐变发光与全元素同步淡入。'
    );
  }

  if (hasEnhancement(task, 'motion_craft_principles')) {
    systemLines.push(
      '[官方插件 · 运动语法] 开场 1 秒内呈现明确视觉钩子，元素进场用错峰交错与自然缓动，全片保留 1–2 个尺度/高亮记忆点。'
    );
  }

  if (hasEnhancement(task, 'editorial_clean_cards')) {
    systemLines.push(
      '[增强插件 · 去AI精致排版] 1) 容器禁令：严格禁止给卡片或容器加左侧彩色粗竖条（禁止 border-left: 2px~8px solid 及等效伪元素左竖条），禁止标题/页眉前加装饰竖杠（"| 标题"），禁止连续两条分割线相邻；条形图与进度条必须统一从左侧起点对齐或带完整贯穿底轨，严禁无底轨的悬空断节或斜向错位色块；改用暖灰底 vs 高亮纸白底 + 1px 极细全边框、顶部 1px 细眉线、右上角极简角标、无框大字信息图 + 上下细横线，或等宽编号（01/02）锚点。2) 色彩克制：禁用纯白 #fff 与纯黑 #000（用暖纸白/深炭灰），全片只用 1 个主强调色搭配中性灰层级，图表禁止五颜六色。3) 中文印刷与 16:9 密度：建立「标题 / 正文 / mono 等宽元信息」三级字体分工；中文正文与标题保持 letter-spacing: 0、line-break: strict，汉字与数字/单位间留呼吸空格，小字与图注禁用 300 细体；除金句/声明页外主标题统一贴左上内容轴且下方留 ≥28px 呼吸距，避免 >15% 无意义大片空带，底部严格为字幕预留安全区。'
    );
  }

  if (hasEnhancement(task, 'brand_credit_signature')) {
    const brandName = String(task?.brandName || '').trim() || '教学教研组';
    systemLines.push(
      `[增强插件 · 机构落款] 1) 在画布右上角安全区（top: 24px, right: 32px）常驻极简低对比度角标「${brandName}」（13–14px，opacity 0.55，单行不遮挡正文与标题）；2) 在最后一个镜头的收束区底部增加清晰克制的落款行「${brandName} 出品」（位于底部字幕安全区之上），严禁斜向满屏水印。`
    );
  }

  if (systemLines.length >= 2) {
    systemLines.push(
      '[输出纪律] 多个增强项已开启，请克制内部思考篇幅（控制在 3000 字以内），不要在思考中逐行草拟代码，直接输出完整可运行的 ### timeline.js 和 ### index.html。'
    );
  }

  return {
    systemExtra: systemLines.join('\n'),
    userExtra: userBlocks.join('\n\n'),
  };
}

/**
 * Still-frame sampling timestamps for render.mjs --still.
 * Native baseline: 3 frames (10%, 50%, 88%).
 * With deep_visual_qa: 6 frames across the full duration.
 */
export function buildStillTimesForTask(task, dur) {
  let ratios = [0.1, 0.5, 0.88];
  if (hasEnhancement(task, 'deep_visual_qa')) {
    ratios =
      dur >= 240
        ? [0.06, 0.17, 0.28, 0.39, 0.5, 0.61, 0.72, 0.83, 0.94]
        : [0.08, 0.24, 0.42, 0.6, 0.78, 0.92];
  }
  return ratios.map((r) => (dur * r).toFixed(1)).join(',');
}

/**
 * Extra rules appended to reviewAndRepairStills when deep_visual_qa or editorial_clean_cards is enabled.
 */
export function buildVisualReviewExtraRules(task) {
  const rules = [];
  if (hasEnhancement(task, 'deep_visual_qa')) {
    rules.push(
      '6. 卡片正文末尾出现明显单字孤行换行（如第二行仅剩单个汉字）；',
      '7. 画面中出现含义不明的孤立统计数字（缺少单位或图例说明）；'
    );
  }
  if (hasEnhancement(task, 'editorial_clean_cards')) {
    rules.push(
      '8. 卡片或标题左侧仍出现 AI 模板味的彩色粗竖条（border-left accent）或装饰竖杠；',
      '9. 画面出现明显大片无意义留白带、小字过细发虚，或底部内容与字幕区域重叠。'
    );
  }
  return rules.join('\n');
}

/**
 * Optional official render.mjs export quality flags (--subframes 2 --grain 4).
 */
export function buildRenderExtraArgs(task) {
  if (!hasEnhancement(task, 'film_motion_grain')) return [];
  return ['--subframes', '2', '--grain', '4'];
}

/**
 * Whether to run official render.mjs --text-check and inspect.mjs motion during QA.
 */
export function shouldRunOfficialMotionTextQa(task) {
  return hasEnhancement(task, 'official_motion_text_qa');
}

/**
 * Use official build-long.mjs persistent chapter builds for videos > 60s.
 */
export function shouldUseChapterBuild(task) {
  return hasEnhancement(task, 'chapter_long_form');
}

/**
 * Use sidechain voice-first BGM ducking during audio mix.
 */
export function shouldUseVoiceDucking(task) {
  return hasEnhancement(task, 'voice_ducking_mix');
}

/**
 * Use official Tier-2 Tone.js offline score engine (score.tone.js).
 */
export function shouldUseToneJsScore(task) {
  return hasEnhancement(task, 'tonejs_cinematic_score');
}

/**
 * Use configured ASR provider to extract real speech timestamps for subtitles & focus sync.
 */
export function shouldUseAsrTimestamps(task) {
  return hasEnhancement(task, 'asr_exact_timestamps');
}
