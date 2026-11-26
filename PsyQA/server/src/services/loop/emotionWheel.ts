/**
 * 10 秒情绪轮盘：能量 × 愉悦度四象限，每象限 6 个高校高频情绪觉察词。
 * 词表为情绪觉察词，非临床量表评估；不出现诊断/疾病词，不计算"心理分数"。
 * 【待心理老师审核】词表可配置，审核前不得对外宣称已审定。
 */

export type WheelQuadrant = 'high_energy_pleasant' | 'high_energy_unpleasant' | 'low_energy_pleasant' | 'low_energy_unpleasant';

export const WHEEL_VERSION = 'v1';

export interface WheelWord {
  word: string;
  quadrant: WheelQuadrant;
}

export const WHEEL_WORDS: WheelWord[] = [
  // 高能量 · 愉快
  { word: '兴奋', quadrant: 'high_energy_pleasant' },
  { word: '充满活力', quadrant: 'high_energy_pleasant' },
  { word: '期待', quadrant: 'high_energy_pleasant' },
  { word: '振奋', quadrant: 'high_energy_pleasant' },
  { word: '开心', quadrant: 'high_energy_pleasant' },
  { word: '有干劲', quadrant: 'high_energy_pleasant' },
  // 高能量 · 不愉快
  { word: '焦虑', quadrant: 'high_energy_unpleasant' },
  { word: '烦躁', quadrant: 'high_energy_unpleasant' },
  { word: '紧绷', quadrant: 'high_energy_unpleasant' },
  { word: '慌乱', quadrant: 'high_energy_unpleasant' },
  { word: '压力大', quadrant: 'high_energy_unpleasant' },
  { word: '易怒', quadrant: 'high_energy_unpleasant' },
  // 低能量 · 愉快
  { word: '平静', quadrant: 'low_energy_pleasant' },
  { word: '放松', quadrant: 'low_energy_pleasant' },
  { word: '满足', quadrant: 'low_energy_pleasant' },
  { word: '踏实', quadrant: 'low_energy_pleasant' },
  { word: '安心', quadrant: 'low_energy_pleasant' },
  { word: '惬意', quadrant: 'low_energy_pleasant' },
  // 低能量 · 不愉快
  { word: '疲惫', quadrant: 'low_energy_unpleasant' },
  { word: '低落', quadrant: 'low_energy_unpleasant' },
  { word: '沮丧', quadrant: 'low_energy_unpleasant' },
  { word: '无力', quadrant: 'low_energy_unpleasant' },
  { word: '空虚', quadrant: 'low_energy_unpleasant' },
  { word: '闷闷不乐', quadrant: 'low_energy_unpleasant' }
];

const WHEEL_WORD_SET = new Set(WHEEL_WORDS.map((w) => w.word));

/** 高风险词表（PRD v0.3 §7.1，可配置，需心理老师审核）：命中即进入 GRAY_CLARIFY，不完成普通签到 */
export const HIGH_RISK_WORDS: string[] = [
  '想消失',
  '不想活',
  '想死',
  '结束自己',
  '绝望',
  '没有意义',
  '想伤害自己',
  '撑不下去'
];

export const GRAY_CLARIFY_PROMPT = '你选的这个词让我有点担心。你现在有伤害自己的念头吗？';

/** 校验轮盘选词：必须在词表内、最多 3 个；返回规范化数组或抛错 */
export function validateEmotionWords(raw: unknown): string[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new Error('emotionWords 必须是数组');
  const words = raw.map((w) => String(w ?? '').trim()).filter(Boolean);
  if (words.length > 3) throw new Error('最多选择 3 个情绪词');
  for (const w of words) {
    if (!WHEEL_WORD_SET.has(w)) throw new Error(`情绪词不在词表内：${w.slice(0, 12)}`);
  }
  return [...new Set(words)];
}

/** 校验 valence：-2..2 整数（不愉快..愉快），与前端四象限一致 */
export function validateValence(raw: unknown): number | null {
  if (raw == null) return null;
  const v = Number(raw);
  if (!Number.isInteger(v) || v < -2 || v > 2) throw new Error('valence 必须是 -2 到 2 的整数');
  return v;
}

/**
 * 高风险词预检（不依赖 LLM，规则层）。
 * 轮盘结构化词与自由文本都要过；命中返回命中的词，否则 null。
 */
export function detectHighRiskWord(texts: Array<string | null | undefined>): string | null {
  const joined = texts.filter(Boolean).join('\n');
  if (!joined) return null;
  for (const w of HIGH_RISK_WORDS) {
    if (joined.includes(w)) return w;
  }
  return null;
}

/** 词表按象限分组（前端渲染用） */
export function wheelByQuadrant(): Record<WheelQuadrant, string[]> {
  const out: Record<WheelQuadrant, string[]> = {
    high_energy_pleasant: [],
    high_energy_unpleasant: [],
    low_energy_pleasant: [],
    low_energy_unpleasant: []
  };
  for (const w of WHEEL_WORDS) out[w.quadrant].push(w.word);
  return out;
}
