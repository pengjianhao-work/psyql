import { getDb } from '../../db/database';
import { listUserFacts } from './userFactService';
import { listAnswerableEvents } from './memoryEventService';
import type { L3Portrait, PortraitDimension, PortraitDimensionKey } from '../../types/memoryCenter';

/** L3 阶段画像：只从 active L2 事实 / confirmed L2 事件派生；dirty 维度不进入 prompt。 */

interface PortraitRow {
  user_id: string;
  version: number;
  status: string;
  trigger_reason: string | null;
  dirty_dimensions_json: string;
  dimensions_json: string;
  updated_at: string;
}

const ALL_DIMENSIONS: PortraitDimensionKey[] = [
  'current_focus',
  'support_preference',
  'recent_change',
  'strengths'
];

function parseJsonArray<T>(raw: string): T[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function rowToPortrait(row: PortraitRow): L3Portrait {
  return {
    userId: row.user_id,
    version: row.version,
    status: (['ready', 'dirty', 'recomputing', 'failed'].includes(row.status) ? row.status : 'ready') as L3Portrait['status'],
    triggerReason: row.trigger_reason ?? undefined,
    dirtyDimensions: parseJsonArray<string>(row.dirty_dimensions_json),
    dimensions: parseJsonArray<PortraitDimension>(row.dimensions_json),
    updatedAt: row.updated_at
  };
}

export function ensureUserPortrait(userId: string): L3Portrait {
  const db = getDb();
  const row = db.prepare('SELECT * FROM user_memory_portraits WHERE user_id = ?').get(userId) as PortraitRow | undefined;
  if (row) return rowToPortrait(row);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO user_memory_portraits(user_id, version, status, trigger_reason, dirty_dimensions_json, dimensions_json, updated_at)
     VALUES(?, 0, 'ready', NULL, '[]', '[]', ?)`
  ).run(userId, now);
  return { userId, version: 0, status: 'ready', dirtyDimensions: [], dimensions: [], updatedAt: now };
}

function deriveDimensions(userId: string, keys: PortraitDimensionKey[]): PortraitDimension[] {
  const facts = listUserFacts(userId); // 仅 active
  const events = listAnswerableEvents(userId); // 仅 confirmed + includedInAnswer
  const now = new Date().toISOString();
  const dims: PortraitDimension[] = [];

  for (const key of keys) {
    if (key === 'current_focus') {
      const picks = facts.filter((f) => ['academic', 'recent', 'emotion', 'family', 'romance'].includes(f.category)).slice(0, 3);
      if (picks.length) {
        dims.push({
          key,
          summary: `近期主要在关注：${picks.map((f) => f.fact).join('；')}`,
          derivedFrom: picks.map((f) => `fact:${f.id}`),
          confidence: picks.some((f) => f.confidence === 'high') ? 0.8 : 0.6,
          updatedAt: now
        });
      }
    } else if (key === 'support_preference') {
      const picks = facts.filter((f) => f.category === 'preference').slice(0, 3);
      if (picks.length) {
        dims.push({
          key,
          summary: `更接受的支持方式：${picks.map((f) => f.fact).join('；')}`,
          derivedFrom: picks.map((f) => `fact:${f.id}`),
          confidence: 0.6,
          updatedAt: now
        });
      }
    } else if (key === 'recent_change') {
      const latest = events[0];
      if (latest) {
        dims.push({
          key,
          summary: `最近的重要变化：${latest.summary || latest.title}`,
          derivedFrom: [`event:${latest.id}`],
          confidence: 0.7,
          updatedAt: now
        });
      }
    } else if (key === 'strengths') {
      const picks = facts.filter((f) => ['habit', 'emotion', 'relationship'].includes(f.category) && f.confidence === 'high').slice(0, 3);
      if (picks.length) {
        dims.push({
          key,
          summary: `稳定表现：${picks.map((f) => f.fact).join('；')}`,
          derivedFrom: picks.map((f) => `fact:${f.id}`),
          confidence: 0.8,
          updatedAt: now
        });
      }
    }
  }
  return dims;
}

const recomputeTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** 某 L2 来源（fact:<id> / event:<id>）变更后，只把 derivedFrom 命中的维度标脏并合并重算。 */
export function markPortraitDirtyForSource(userId: string, sourceRef: string, reason?: string): void {
  const db = getDb();
  const portrait = ensureUserPortrait(userId);
  const hit = portrait.dimensions
    .filter((d) => d.derivedFrom.includes(sourceRef))
    .map((d) => d.key);
  // '*' 或无法定位到具体维度的来源（新确认的事实/事件还没进画像）保守全量标脏。
  const conservative = sourceRef === '*' || hit.length === 0;
  const dirty = [...new Set([...portrait.dirtyDimensions, ...(conservative ? ALL_DIMENSIONS : hit)])];
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE user_memory_portraits SET status = 'dirty', trigger_reason = ?, dirty_dimensions_json = ?, updated_at = ? WHERE user_id = ?`
  ).run(reason ?? `source:${sourceRef}`, JSON.stringify(dirty), now, userId);

  const pending = recomputeTimers.get(userId);
  if (pending) clearTimeout(pending);
  const version = portrait.version;
  const timer = setTimeout(() => {
    recomputeTimers.delete(userId);
    try {
      recomputePortrait(userId, version);
    } catch (err) {
      console.warn('[memory] portrait recompute failed:', err instanceof Error ? err.message : err);
    }
  }, 300);
  timer.unref?.();
  recomputeTimers.set(userId, timer);
}

/** 只重算 dirty 维度；version 不匹配说明期间又有变更，放弃本次结果。 */
export function recomputePortrait(userId: string, expectedVersion?: number): L3Portrait {
  const db = getDb();
  const portrait = ensureUserPortrait(userId);
  if (expectedVersion !== undefined && portrait.version !== expectedVersion) return portrait;
  const dirty = portrait.dirtyDimensions.filter((k): k is PortraitDimensionKey =>
    ALL_DIMENSIONS.includes(k as PortraitDimensionKey)
  );
  db.prepare("UPDATE user_memory_portraits SET status = 'recomputing', updated_at = ? WHERE user_id = ?")
    .run(new Date().toISOString(), userId);
  let recomputed: PortraitDimension[];
  try {
    recomputed = deriveDimensions(userId, dirty.length ? dirty : ALL_DIMENSIONS);
  } catch {
    // 重算失败保留上一版本，标 failed 可重试，不标 ready。
    db.prepare("UPDATE user_memory_portraits SET status = 'failed', updated_at = ? WHERE user_id = ?")
      .run(new Date().toISOString(), userId);
    return ensureUserPortrait(userId);
  }
  const dimensions = [
    ...portrait.dimensions.filter((d) => !dirty.includes(d.key)),
    ...recomputed
  ];
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE user_memory_portraits SET version = version + 1, status = 'ready', trigger_reason = NULL, dirty_dimensions_json = '[]', dimensions_json = ?, updated_at = ? WHERE user_id = ?`
  ).run(JSON.stringify(dimensions), now, userId);
  return ensureUserPortrait(userId);
}

/** 手动全量重算（POST /memory-center/recompute）。 */
export function recomputePortraitFull(userId: string): L3Portrait {
  const db = getDb();
  const portrait = ensureUserPortrait(userId);
  const dimensions = deriveDimensions(userId, ALL_DIMENSIONS);
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE user_memory_portraits SET version = ?, status = 'ready', trigger_reason = NULL, dirty_dimensions_json = '[]', dimensions_json = ?, updated_at = ? WHERE user_id = ?`
  ).run(portrait.version + 1, JSON.stringify(dimensions), now, userId);
  return ensureUserPortrait(userId);
}

/** 注入 prompt 的画像块：只拼 status 非 failed 且不在 dirtyDimensions 中的维度，附非诊断声明。 */
export function formatPortraitForPrompt(userId: string): string {
  if (!userId || userId === 'default_user') return '';
  const portrait = ensureUserPortrait(userId);
  if (portrait.status === 'failed') return '';
  const dirty = new Set(portrait.dirtyDimensions);
  const lines = portrait.dimensions
    .filter((d) => ALL_DIMENSIONS.includes(d.key) && !dirty.has(d.key))
    .map((d) => `- ${d.summary}`);
  if (!lines.length) return '';
  return `【关于TA的阶段画像 · 仅供参考，不是诊断或结论，不要逐条复述】\n${lines.join('\n')}`;
}
