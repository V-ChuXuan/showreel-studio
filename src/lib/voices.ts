export interface VoiceOption {
  id: string;
  label: string;
}

export const VOICE_CATALOG: Record<string, VoiceOption[]> = {
  mimo: [
    { id: '冰糖', label: '冰糖 · 亲切女声' },
    { id: '暖阳', label: '暖阳 · 温暖男声' },
    { id: '清风', label: '清风 · 清晰讲解' },
    { id: '朗润', label: '朗润 · 沉稳播音' },
  ],
  minimax: [
    { id: 'male-qn-qingse', label: '青涩青年 (男)' },
    { id: 'female-shaonv', label: '活力少女 (女)' },
    { id: 'presenter_male', label: '新闻播音 (男)' },
    { id: 'presenter_female', label: '亲切播音 (女)' },
    { id: 'audiobook_male_1', label: '沉稳旁白 (男)' },
    { id: 'audiobook_female_1', label: '温柔旁白 (女)' },
  ],
  google: [
    { id: 'Kore', label: 'Kore · 明亮女声' },
    { id: 'Puck', label: 'Puck · 轻快男声' },
    { id: 'Charon', label: 'Charon · 沉稳低音' },
    { id: 'Fenrir', label: 'Fenrir · 磁性男声' },
    { id: 'Aoede', label: 'Aoede · 柔和女声' },
    { id: 'Zephyr', label: 'Zephyr · 自然清澈' },
  ],
  openai: [
    { id: 'alloy', label: 'Alloy · 均衡中性' },
    { id: 'coral', label: 'Coral · 清晰自然' },
    { id: 'nova', label: 'Nova · 温暖女声' },
    { id: 'sage', label: 'Sage · 沉稳讲解' },
    { id: 'shimmer', label: 'Shimmer · 柔和明亮' },
    { id: 'onyx', label: 'Onyx · 低沉男声' },
  ],
  dashscope: [
    { id: 'longxiaochun_v2', label: '龙小淳 · 温和女声' },
    { id: 'longxiaoxia_v2', label: '龙小夏 · 清亮女声' },
    { id: 'longshuo_v2', label: '龙硕 · 沉稳男声' },
    { id: 'longlaotie_v2', label: '龙老铁 · 爽朗男声' },
  ],
};

export function getVoicesForProvider(provider?: string, endpoint?: string): VoiceOption[] {
  const key = `${provider || ''} ${endpoint || ''}`.toLowerCase();
  if (key.includes('mimo') || key.includes('xiaomi')) return VOICE_CATALOG.mimo;
  if (key.includes('minimax')) return VOICE_CATALOG.minimax;
  if (key.includes('google') || key.includes('gemini')) return VOICE_CATALOG.google;
  if (key.includes('openai')) return VOICE_CATALOG.openai;
  if (key.includes('dashscope') || key.includes('aliyun') || key.includes('cosy')) {
    return VOICE_CATALOG.dashscope;
  }
  return [];
}
