import fs from 'fs';
import { readJsonFileSync } from '../../utils/jsonFileStore';
import { resolveDataFile } from '../../config/paths';
import { getDb, getMeta, setMeta } from '../../db/database';
import { getMemoryControl, invalidateDerivedMemory, memoryFactProjection, writeMemoryOverride } from '../../db/memoryControlStore';
import { detachEventSource } from './memoryEventService';
import { markMemoryCitationRemoved } from '../../db/historyStore';

/** 惰性引用避免与 memoryPortraitService 循环依赖。 */
function markPortraitDirty(userId: string, sourceRef: string): void {
  const { markPortraitDirtyForSource } = require('./memoryPortraitService') as typeof import('./memoryPortraitService');
  markPortraitDirtyForSource(userId, sourceRef);
}

/**
 * L2 层记忆：从对话中蒸馏出的「事实/偏好/稳定模式」。
 * 与 L1（原始对话向量+memory_meta 标签）和 L3（月/年总结、画像）分层：
 * - L1：可逐条查看/归档/删除的原始对话记忆
 * - L2：本文件，聚合后的稳定事实，用户可编辑/删除，注入 Agent prompt
 * - L3：portrait / monthlySummaries / annualReports，由现有服务生成
 */

export type UserFactCategory =
  | 'academic'
  | 'relationship'
  | 'family'
  | 'romance'
  | 'emotion'
  | 'habit'
  | 'preference'
  | 'recent'
  | 'other';

export type UserFactConfidence = 'low' | 'medium' | 'high';

export type UserFactStatus = 'pending_confirm' | 'active' | 'muted' | 'superseded' | 'deleted' | 'expired';

export interface UserFact {
  id: string;
  fact: string;
  category: UserFactCategory;
  confidence: UserFactConfidence;
  /** 同一事实被独立对话反复印证的次数 */
  occurrences: number;
  /** 来源对话 dialog_time（截断保留最近 10 条） */
  sourceDialogTimes: string[];
  /** active 展示并注入 prompt；muted/superseded/deleted/expired 仅保留记录 */
  status: UserFactStatus;
  sensitivity: 'normal' | 'sensitive';
  author: 'system' | 'user';
  revision: number;
  validFrom?: string;
  validTo?: string;
  supersededBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UserFactDraft {
  fact: string;
  /** 兼容旧 'context'：归一化为 'recent' */
  category: UserFactCategory | 'context';
  confidence: UserFactConfidence;
}

interface UserFactFile {
  byUser: Record<
    string,
    {
      facts: UserFact[];
      lastDistillAt?: string;
      distilledCount?: number;
    }
  >;
}

const FACT_CATEGORIES = new Set<UserFactCategory>([
  'academic',
  'relationship',
  'family',
  'romance',
  'emotion',
  'habit',
  'preference',
  'recent',
  'other'
]);

/** 分类归一化：旧 'context' 归到 'recent'，非法值回退 'other'。 */
export function normalizeFactCategory(raw: string): UserFactCategory {
  if (raw === 'context') return 'recent';
  return FACT_CATEGORIES.has(raw as UserFactCategory) ? (raw as UserFactCategory) : 'other';
}

interface FactRow {
  id: string;
  user_id: string;
  fact: string;
  category: string;
  confidence: string;
  occurrences: number;
  source_dialog_times: string;
  status: string;
  source_refs_json?: string;
  valid_from?: string | null;
  valid_to?: string | null;
  superseded_by?: string | null;
  sensitivity?: string;
  author?: string;
  revision?: number;
  created_at: string;
  updated_at: string;
}

const FACT_STATUSES = new Set<UserFactStatus>([
  'pending_confirm', 'active', 'muted', 'superseded', 'deleted', 'expired'
]);

function rowToFact(row: FactRow): UserFact {
  let sourceDialogTimes: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.source_refs_json || row.source_dialog_times);
    if (Array.isArray(parsed)) sourceDialogTimes = parsed.filter((t): t is string => typeof t === 'string');
  } catch {
    sourceDialogTimes = [];
  }
  const rawStatus = row.status === 'archived' ? 'muted' : row.status;
  return {
    id: row.id,
    fact: row.fact,
    category: normalizeFactCategory(row.category),
    confidence: (['low', 'medium', 'high'].includes(row.confidence) ? row.confidence : 'medium') as UserFactConfidence,
    occurrences: row.occurrences,
    sourceDialogTimes,
    status: (FACT_STATUSES.has(rawStatus as UserFactStatus) ? rawStatus : 'active') as UserFactStatus,
    sensitivity: row.sensitivity === 'sensitive' ? 'sensitive' : 'normal',
    author: row.author === 'user' ? 'user' : 'system',
    revision: row.revision ?? 0,
    validFrom: row.valid_from ?? row.created_at,
    validTo: row.valid_to ?? undefined,
    supersededBy: row.superseded_by ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

let jsonImportChecked = false;

function ensureFactsJsonImported(): void {
  if (jsonImportChecked) return;
  jsonImportChecked = true;
  if (getMeta('user_facts_json_imported') !== null) return;
  const legacyPath = resolveDataFile('user_facts.json');
  try {
    if (fs.existsSync(legacyPath)) {
      importUserFactsFromJson(legacyPath);
    }
    setMeta('user_facts_json_imported', new Date().toISOString());
  } catch (err) {
    console.warn('[user-facts] legacy JSON import failed:', err instanceof Error ? err.message : err);
  }
}

export function normalizeFactText(text: string): string {
  return text
    .replace(/[\s，。！？；：、,.!?;:()（）\[\]【】《》<>-—_]+/g, '')
    .toLowerCase();
}

/** 简单字符 bigram Jaccard，用于事实去重合并（不引入向量依赖） */
export function factSimilarity(a: string, b: string): number {
  const na = normalizeFactText(a);
  const nb = normalizeFactText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) return 0.9;
  const grams = (s: string): Set<string> => {
    const set = new Set<string>();
    for (let i = 0; i < s.length - 1; i += 1) set.add(s.slice(i, i + 2));
    return set;
  };
  const ga = grams(na);
  const gb = grams(nb);
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter += 1;
  const union = ga.size + gb.size - inter;
  return union === 0 ? 0 : inter / union;
}

function nextFactId(): string {
  return `fact_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 写入一条蒸馏事实：同分类下与已有 active 事实相似度 ≥0.55 视为同一事实，
 * 合并为 occurrences+1 并更新置信度/来源，不重复新增。
 */
export function upsertUserFact(
  userId: string,
  draft: UserFactDraft,
  sourceDialogTime?: string | string[],
  opts?: { status?: UserFactStatus; author?: 'system' | 'user' }
): UserFact | null {
  if (getMemoryControl(userId).paused) return null;
  const factText = draft.fact.trim();
  // 自动抽取 4–120 字；用户手动/显式确认写入放宽到 4–500 字。
  const maxLen = opts?.author === 'user' ? 500 : 120;
  if (!factText || factText.length < 4 || factText.length > maxLen) return null;
  invalidateDerivedMemory(userId);
  const category = normalizeFactCategory(draft.category);
  const confidence = ['low', 'medium', 'high'].includes(draft.confidence)
    ? draft.confidence
    : 'medium';
  const sourceTimes = [...new Set((Array.isArray(sourceDialogTime) ? sourceDialogTime : sourceDialogTime ? [sourceDialogTime] : [])
    .filter((time) => typeof time === 'string' && time.length > 0))];

  ensureFactsJsonImported();
  const db = getDb();
  const now = new Date().toISOString();

  return db.transaction((): UserFact | null => {
    const rows = db
      .prepare("SELECT * FROM user_facts WHERE user_id = ? AND status IN ('active','pending_confirm') AND category = ?")
      .all(userId, category) as FactRow[];

    let best: UserFact | null = null;
    let bestScore = 0;
    for (const row of rows) {
      const f = memoryFactProjection(userId, rowToFact(row));
      if (!f) continue;
      const score = factSimilarity(f.fact, factText);
      if (score > bestScore) {
        bestScore = score;
        best = f;
      }
    }

    if (best && bestScore >= 0.55) {
      best.occurrences += 1;
      best.updatedAt = now;
      for (const time of sourceTimes) {
        if (!best.sourceDialogTimes.includes(time)) {
          best.sourceDialogTimes.push(time);
        }
      }
      if (best.sourceDialogTimes.length > 10) {
        best.sourceDialogTimes = best.sourceDialogTimes.slice(-10);
      }
      const rank = { low: 0, medium: 1, high: 2 };
      if (rank[confidence] > rank[best.confidence]) best.confidence = confidence;
      db.prepare(
        'UPDATE user_facts SET fact = ?, confidence = ?, occurrences = ?, source_dialog_times = ?, source_refs_json = ?, updated_at = ? WHERE id = ?'
      ).run(best.fact, best.confidence, best.occurrences, JSON.stringify(best.sourceDialogTimes), JSON.stringify(best.sourceDialogTimes), now, best.id);
      return best;
    }

    const fact: UserFact = {
      id: nextFactId(),
      fact: factText,
      category,
      confidence,
      occurrences: 1,
      sourceDialogTimes: sourceTimes.slice(-10),
      // 自动抽取默认待确认，不进 prompt；用户确认或显式工具写入可指定 active。
      status: opts?.status ?? 'pending_confirm',
      sensitivity: 'normal',
      author: opts?.author ?? 'system',
      revision: 0,
      validFrom: now,
      createdAt: now,
      updatedAt: now
    };
    db.prepare(
      `INSERT INTO user_facts(id, user_id, fact, category, confidence, occurrences, source_dialog_times, source_refs_json, status, author, valid_from, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(fact.id, userId, fact.fact, fact.category, fact.confidence, fact.occurrences, JSON.stringify(fact.sourceDialogTimes), JSON.stringify(fact.sourceDialogTimes), fact.status, fact.author, now, fact.createdAt, fact.updatedAt);

    const total = (db.prepare('SELECT COUNT(*) AS c FROM user_facts WHERE user_id = ?').get(userId) as { c: number }).c;
    if (total > 200) {
      db.prepare(
        `DELETE FROM user_facts WHERE user_id = ? AND id NOT IN (
           SELECT id FROM user_facts WHERE user_id = ? AND status = 'active'
           ORDER BY created_at DESC, id DESC LIMIT 200
         )`
      ).run(userId, userId);
    }
    return fact;
  })();
}

export function listUserFacts(
  userId: string,
  opts: { includeArchived?: boolean } = {}
): UserFact[] {
  ensureFactsJsonImported();
  const db = getDb();
  const rows = (
    opts.includeArchived
      ? db.prepare("SELECT * FROM user_facts WHERE user_id = ? AND status != 'deleted' ORDER BY updated_at DESC, id DESC").all(userId)
      : db.prepare("SELECT * FROM user_facts WHERE user_id = ? AND status = 'active' ORDER BY updated_at DESC, id DESC").all(userId)
  ) as FactRow[];
  return rows.flatMap((row) => {
    const projected = memoryFactProjection(userId, rowToFact(row));
    return projected ? [projected] : [];
  });
}

export function updateUserFact(
  userId: string,
  factId: string,
  patch: { fact?: string; status?: UserFactStatus | 'archived'; author?: 'system' | 'user' }
): UserFact | null {
  ensureFactsJsonImported();
  const db = getDb();
  const row = db.prepare('SELECT * FROM user_facts WHERE id = ? AND user_id = ?').get(factId, userId) as FactRow | undefined;
  if (!row) return null;
  const target = rowToFact(row);

  if (patch.fact !== undefined) {
    const text = patch.fact.trim();
    if (text.length >= 4 && text.length <= 120) {
      target.fact = text;
    }
  }
  if (patch.status !== undefined) {
    const next = patch.status === 'archived' ? 'muted' : patch.status;
    if (FACT_STATUSES.has(next)) target.status = next;
  }
  if (patch.author !== undefined) target.author = patch.author;
  if (patch.fact !== undefined && target.fact !== row.fact) {
    writeMemoryOverride(userId, `fact:${factId}`, row.fact, target.fact, getMemoryControl(userId).revision, false);
    target.author = 'user';
  }
  invalidateDerivedMemory(userId);
  target.updatedAt = new Date().toISOString();
  db.prepare('UPDATE user_facts SET fact = ?, status = ?, author = ?, revision = revision + 1, updated_at = ? WHERE id = ?').run(
    target.fact,
    target.status,
    target.author,
    target.updatedAt,
    target.id
  );
  markPortraitDirty(userId, `fact:${factId}`);
  return target;
}

/**
 * 用户纠正一条事实：旧事实置 superseded（记 supersededBy/validTo），新事实 active（author=user）。
 * 用户纠正文本放宽到 4–500 字（自动抽取仍是 4–120）。
 */
export function supersedeUserFact(
  userId: string,
  factId: string,
  newDraft: { fact: string; category?: string; sourceRefs?: string[] }
): { old: UserFact; next: UserFact } | null {
  ensureFactsJsonImported();
  const db = getDb();
  const row = db.prepare('SELECT * FROM user_facts WHERE id = ? AND user_id = ?').get(factId, userId) as FactRow | undefined;
  if (!row) return null;
  const old = rowToFact(row);
  const text = newDraft.fact.trim();
  if (text.length < 4 || text.length > 500) throw new Error('纠正文本需 4–500 字');
  const now = new Date().toISOString();
  const nextId = `fact_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const category = newDraft.category ? normalizeFactCategory(newDraft.category) : old.category;
  const sourceRefs = newDraft.sourceRefs?.length ? newDraft.sourceRefs : old.sourceDialogTimes;
  db.prepare(
    `INSERT INTO user_facts(id, user_id, fact, category, confidence, occurrences, source_dialog_times, source_refs_json, status, sensitivity, author, valid_from, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 'user', ?, ?, ?)`
  ).run(nextId, userId, text, category, old.confidence, 1,
    JSON.stringify(old.sourceDialogTimes), JSON.stringify(sourceRefs), old.sensitivity, now, now, now);
  db.prepare(
    `UPDATE user_facts SET status = 'superseded', superseded_by = ?, valid_to = ?, revision = revision + 1, updated_at = ? WHERE id = ?`
  ).run(nextId, now, now, factId);
  invalidateDerivedMemory(userId);
  markPortraitDirty(userId, `fact:${factId}`);
  const next = db.prepare('SELECT * FROM user_facts WHERE id = ?').get(nextId) as FactRow;
  return { old: { ...old, status: 'superseded', supersededBy: nextId, validTo: now }, next: rowToFact(next) };
}

/**
 * 来源级精确失效：某条对话记忆被删除/纠正后，把它从所有 fact 的来源里摘除。
 * 失去全部来源的 fact 标记归档（界面可见，不是物理删除）；仍有其他独立来源印证的保留。
 * 须在调用方事务内使用；返回受影响与归档条数。
 */
export function detachFactSource(userId: string, dialogTime: string): { detached: number; archived: number } {
  ensureFactsJsonImported();
  const db = getDb();
  const rows = db.prepare("SELECT * FROM user_facts WHERE user_id = ? AND status = 'active'").all(userId) as FactRow[];
  let detached = 0;
  let archived = 0;
  const now = new Date().toISOString();
  for (const row of rows) {
    const fact = rowToFact(row);
    if (!fact.sourceDialogTimes.includes(dialogTime)) continue;
    const remaining = fact.sourceDialogTimes.filter((time) => time !== dialogTime);
    detached += 1;
    if (remaining.length) {
      db.prepare('UPDATE user_facts SET source_dialog_times = ?, source_refs_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(remaining), JSON.stringify(remaining), now, fact.id);
    } else {
      archived += 1;
      db.prepare("UPDATE user_facts SET source_dialog_times = '[]', source_refs_json = '[]', status = 'muted', updated_at = ? WHERE id = ?")
        .run(now, fact.id);
    }
  }
  if (detached) invalidateDerivedMemory(userId);
  return { detached, archived };
}

/**
 * 软删事实：清空正文并置 status='deleted'，同时级联事件来源摘除、citation 失效标记与画像标脏。
 * 已删除行不进学生端列表与导出。
 */
export function deleteUserFact(userId: string, factId: string): boolean {
  ensureFactsJsonImported();
  const row = getDb().prepare('SELECT fact FROM user_facts WHERE id = ? AND user_id = ?').get(factId, userId) as { fact: string } | undefined;
  if (!row) return false;
  const result = getDb()
    .prepare("UPDATE user_facts SET status = 'deleted', fact = '', updated_at = ? WHERE id = ? AND user_id = ? AND status != 'deleted'")
    .run(new Date().toISOString(), factId, userId);
  if (result.changes <= 0) return false;
  try {
    writeMemoryOverride(userId, `fact:${factId}`, row.fact, null, getMemoryControl(userId).revision, false);
  } catch {
    /* 覆写审计尽力而为 */
  }
  try {
    detachEventSource(userId, `fact:${factId}`);
  } catch {
    /* 事件级联尽力而为 */
  }
  try {
    markMemoryCitationRemoved(userId, `fact:${factId}`);
  } catch {
    /* citation 标记尽力而为 */
  }
  invalidateDerivedMemory(userId);
  markPortraitDirty(userId, `fact:${factId}`);
  return true;
}

export function getFactDistillState(
  userId: string
): { lastDistillAt?: string; distilledCount: number; totalFacts: number } {
  ensureFactsJsonImported();
  const db = getDb();
  const state = db.prepare('SELECT * FROM user_fact_distill_state WHERE user_id = ?').get(userId) as
    | { last_distill_at: string | null; distilled_count: number }
    | undefined;
  const totalFacts = (
    db.prepare("SELECT COUNT(*) AS c FROM user_facts WHERE user_id = ? AND status = 'active'").get(userId) as { c: number }
  ).c;
  return {
    lastDistillAt: state?.last_distill_at ?? undefined,
    distilledCount: state?.distilled_count ?? 0,
    totalFacts
  };
}

export function recordFactDistillRun(userId: string, dialogCount: number): void {
  ensureFactsJsonImported();
  getDb()
    .prepare(
      `INSERT INTO user_fact_distill_state(user_id, last_distill_at, distilled_count) VALUES(?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         last_distill_at = excluded.last_distill_at,
         distilled_count = MAX(user_fact_distill_state.distilled_count, excluded.distilled_count)`
    )
    .run(userId, new Date().toISOString(), dialogCount);
}

/** 一次性把旧 user_facts.json 迁进 SQLite；返回新插入的事实条数。 */
export function importUserFactsFromJson(filePath: string): number {
  ensureFactsJsonImported();
  const file = readJsonFileSync<UserFactFile>(filePath, { byUser: {} });
  const db = getDb();
  let inserted = 0;
  db.transaction(() => {
    const insertFact = db.prepare(
      `INSERT OR IGNORE INTO user_facts(id, user_id, fact, category, confidence, occurrences, source_dialog_times, status, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const upsertState = db.prepare(
      `INSERT INTO user_fact_distill_state(user_id, last_distill_at, distilled_count) VALUES(?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         last_distill_at = excluded.last_distill_at,
         distilled_count = MAX(user_fact_distill_state.distilled_count, excluded.distilled_count)`
    );
    for (const [uid, bucket] of Object.entries(file.byUser)) {
      for (const f of bucket.facts ?? []) {
        const r = insertFact.run(
          f.id,
          uid,
          f.fact,
          normalizeFactCategory(f.category),
          ['low', 'medium', 'high'].includes(f.confidence) ? f.confidence : 'medium',
          f.occurrences ?? 1,
          JSON.stringify(Array.isArray(f.sourceDialogTimes) ? f.sourceDialogTimes.slice(-10) : []),
          (f.status as string) === 'archived' ? 'muted' : (f.status ?? 'active'),
          f.createdAt,
          f.updatedAt
        );
        inserted += r.changes;
      }
      if (bucket.lastDistillAt !== undefined || bucket.distilledCount !== undefined) {
        upsertState.run(uid, bucket.lastDistillAt ?? null, bucket.distilledCount ?? 0);
      }
    }
  })();
  return inserted;
}

export const FACT_CATEGORY_LABEL: Record<UserFactCategory, string> = {
  academic: '学业',
  relationship: '人际',
  family: '家庭',
  romance: '恋爱',
  emotion: '情绪',
  habit: '生活习惯',
  preference: '支持偏好',
  recent: '近况',
  other: '其他'
};

export const CONFIDENCE_LABEL: Record<UserFactConfidence, string> = {
  low: '初步',
  medium: '较稳定',
  high: '稳定'
};

/** 注入 Agent prompt 的 L2 事实块；无事实或用户无档案时返回空串。 */
export function formatUserFactsForPrompt(userId: string): string {
  if (!userId || userId === 'default_user') return '';
  const facts = listUserFacts(userId).slice(0, 20);
  if (!facts.length) return '';
  const lines = facts.map(
    (f) =>
      `- [${FACT_CATEGORY_LABEL[f.category]}·${CONFIDENCE_LABEL[f.confidence]}] ${f.fact}` +
      (f.occurrences > 1 ? `（印证 ${f.occurrences} 次）` : '')
  );
  return `【关于TA的记忆事实 · 仅供参考，不要逐条复述】\n${lines.join('\n')}`;
}
