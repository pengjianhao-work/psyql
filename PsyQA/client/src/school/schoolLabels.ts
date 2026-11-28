export const EMOTION_LABELS: Record<string, string> = {
  happy: '开心',
  sad: '低落',
  anxious: '焦虑',
  angry: '愤怒',
  lonely: '孤独',
  neutral: '平稳',
  hopeful: '充满希望',
  confused: '迷茫困惑',
  frustrated: '挫败',
  guilty: '内疚',
  shameful: '羞愧',
  proud: '自豪'
};

export const RISK_LABELS: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
  critical: '严重'
};

export function formatEmotion(value?: string | null): string {
  if (!value) return '—';
  return EMOTION_LABELS[value] ?? value;
}

export function formatRisk(value?: string | null): string {
  if (!value) return '—';
  return RISK_LABELS[value] ?? value;
}

export function riskClass(value?: string | null): string {
  if (value === 'critical' || value === 'high') return 'risk-high';
  if (value === 'medium') return 'risk-medium';
  return 'risk-low';
}

export function stressLevelClass(value: number): string {
  if (value >= 75) return 'stress-high';
  if (value >= 50) return 'stress-medium';
  return 'stress-low';
}

export const PROBLEM_LABELS: Record<string, string> = {
  academic_stress: '学业压力',
  interpersonal: '人际关系',
  family: '家庭关系',
  romantic: '恋爱关系',
  career: '职业未来',
  career_future: '职业未来',
  academic: '学业压力',
  academic_pressure: '学业压力',
  family_relations: '家庭关系',
  emotion: '情绪调节',
  emotion_regulation: '情绪调节',
  self_identity: '自我认同',
  body_image: '身体意象',
  addiction: '成瘾问题',
  trauma: '创伤经历',
  other: '其他'
};

export function formatProblem(value?: string | null): string {
  if (!value) return '—';
  return PROBLEM_LABELS[value] ?? value;
}
