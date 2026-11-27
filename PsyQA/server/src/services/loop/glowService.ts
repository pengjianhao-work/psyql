/**
 * 微光反馈（PRD v0.3 FR-16）：把本周行动与复盘聚合成一个极简亮度，
 * 仅作回顾，不做 KPI。红线：永不枯萎、不扣分、不排名、无 streak/
 * 连续天数概念、不用依赖型话术；可关闭，关闭后 /today 不下发。
 * 计算只读既有的 plan_actions / reflections / accounts，无持久化依赖表。
 */
import { getDb } from '../../db/database';
import { DEFAULT_CAMPUS_ID } from '../../utils/campus';

export interface GlowState {
  light: 0 | 1 | 2 | 3;
  /** 本周完成或部分完成的微行动数（跳过不计入，但绝不产生负向提示） */
  seeds: number;
  /** 本周复盘条数 */
  reflections: number;
  copy: string;
}

/** 反依赖词表：glow 文案不得出现，测试逐条断言（PRD FR-16 反依赖 AC） */
export const GLOW_FORBIDDEN_PHRASES = [
  '只有我陪你',
  '不要离开',
  '你必须回来',
  '枯萎',
  '救它',
  '断签',
  '连续',
  '排名',
  '扣分',
  '养成',
  '宠物',
  '错过'
];

export function isGlowEnabled(userId: string): boolean {
  const row = getDb().prepare('SELECT glow_enabled AS g FROM accounts WHERE id = ?').get(userId) as
    | { g: number }
    | undefined;
  // 无账号行（理论上不存在）按迁移默认值开启，防御性兜底
  return row ? row.g === 1 : true;
}

export function setGlowEnabled(userId: string, enabled: boolean): void {
  getDb().prepare('UPDATE accounts SET glow_enabled = ? WHERE id = ?').run(enabled ? 1 : 0, userId);
}

const dayKey = (d: Date): string => d.toISOString().slice(0, 10);

export const glowWeekStart = (d = new Date()): string => {
  const x = new Date(d);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // 周一
  return dayKey(x);
};

const addDays = (isoDay: string, n: number): string => {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** 正向累积计数 → 亮度档。只有「做过的事」在累积，没做就是安静的微光，无惩罚、无降级 */
export function lightOf(acts: number): 0 | 1 | 2 | 3 {
  if (acts >= 5) return 3;
  if (acts >= 3) return 2;
  if (acts >= 1) return 1;
  return 0;
}

export function glowCopy(light: number, acts: number): string {
  if (light === 0) return '微光安静地待在这里，什么时候想点亮都可以。';
  if (light === 1) return `这周你照顾了自己 ${acts} 次，微光刚亮起来。`;
  if (light === 2) return `这周你照顾了自己 ${acts} 次，光比之前亮了一点。`;
  return `这周你照顾了自己 ${acts} 次，微光很亮。`;
}

export function computeGlow(userId: string, campusId: string = DEFAULT_CAMPUS_ID, weekOf = glowWeekStart()): GlowState {
  const db = getDb();
  const end = addDays(weekOf, 7);

  const seeds = (
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM plan_actions WHERE user_id = ? AND campus_id = ? AND day >= ? AND day < ? AND status IN ('done','partial')"
      )
      .get(userId, campusId, weekOf, end) as { n: number }
  ).n;

  const reflections = (
    db
      .prepare('SELECT COUNT(*) AS n FROM reflections WHERE user_id = ? AND campus_id = ? AND created_at >= ? AND created_at < ?')
      .get(userId, campusId, weekOf, end) as { n: number }
  ).n;

  const acts = seeds + reflections;
  const light = lightOf(acts);
  return { light, seeds, reflections, copy: glowCopy(light, acts) };
}
