import { createHash } from 'crypto';
import { getDb } from './database';

export interface MemoryControl {
  paused: boolean;
  revision: number;
  contentRevision: number;
  derivedRevision: number;
  derivedContext: string;
  updatedAt: string;
}

export interface MemoryOverride {
  itemId: string;
  status: 'edited' | 'deleted';
  content: string | null;
  originalDigest: string;
  revision: number;
  cleanupPending: boolean;
  updatedAt: string;
}

export class MemoryAccessError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function getMemoryControl(userId: string): MemoryControl {
  const row = getDb().prepare(`SELECT paused, revision, content_revision, derived_revision, derived_context, updated_at
    FROM user_memory_control WHERE user_id = ?`).get(userId) as {
      paused: number; revision: number; content_revision: number; derived_revision: number; derived_context: string; updated_at: string;
    } | undefined;
  return row ? { paused: !!row.paused, revision: row.revision, contentRevision: row.content_revision,
    derivedRevision: row.derived_revision, derivedContext: row.derived_context, updatedAt: row.updated_at }
    : { paused: false, revision: 0, contentRevision: 0, derivedRevision: 0, derivedContext: '', updatedAt: '' };
}

export function checkMemoryRevision(userId: string, expected: number): MemoryControl {
  const control = getMemoryControl(userId);
  if (!Number.isSafeInteger(expected) || expected !== control.revision) {
    throw new MemoryAccessError(409, '记忆已更新，请刷新后重试');
  }
  return control;
}

export function auditMemoryAction(userId: string, action: string, revision: number, itemId: string | null = null): void {
  getDb().prepare(`INSERT INTO user_memory_audit(user_id, item_id, action, revision, created_at)
    VALUES (?, ?, ?, ?, ?)`).run(userId, itemId, action, revision, new Date().toISOString());
}

export function setMemoryPaused(userId: string, paused: boolean, expected: number): MemoryControl {
  return getDb().transaction(() => {
    const control = checkMemoryRevision(userId, expected);
    const last = getDb().prepare('SELECT COALESCE(MAX(id), 0) AS id FROM dialogs WHERE user_id = ?').get(userId) as { id: number };
    if (paused && !control.paused) {
      getDb().prepare('INSERT INTO user_memory_pauses(user_id, started_at, after_dialog_id) VALUES (?, ?, ?)').run(userId, Date.now(), last.id);
    } else if (!paused && control.paused) {
      getDb().prepare('UPDATE user_memory_pauses SET ended_at = ?, through_dialog_id = ? WHERE user_id = ? AND ended_at IS NULL').run(Date.now(), last.id, userId);
    }
    getDb().prepare(`INSERT INTO user_memory_control(user_id, paused, revision, content_revision, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET paused = excluded.paused, revision = excluded.revision,
      content_revision = excluded.content_revision, derived_context = '', updated_at = excluded.updated_at`)
      .run(userId, Number(paused), control.revision + 1, control.revision + 1, new Date().toISOString());
    auditMemoryAction(userId, paused ? 'pause' : 'resume', control.revision + 1);
    return getMemoryControl(userId);
  })();
}

export function listMemoryOverrides(userId: string): MemoryOverride[] {
  const rows = getDb().prepare(`SELECT item_id, status, content, original_digest, revision, cleanup_pending, updated_at
    FROM user_memory_items WHERE user_id = ?`).all(userId) as Array<{
      item_id: string; status: 'edited' | 'deleted'; content: string | null; original_digest: string;
      revision: number; cleanup_pending: number; updated_at: string;
    }>;
  return rows.map((r) => ({ itemId: r.item_id, status: r.status, content: r.content,
    originalDigest: r.original_digest, revision: r.revision, cleanupPending: !!r.cleanup_pending, updatedAt: r.updated_at }));
}

export function latestMemoryMutationAt(userId: string): number {
  const controlAt = Date.parse(getMemoryControl(userId).updatedAt) || 0;
  return listMemoryOverrides(userId).reduce((latest, item) => Math.max(latest, Date.parse(item.updatedAt) || 0), controlAt);
}

export function getMemoryOverride(userId: string, itemId: string): MemoryOverride | undefined {
  const row = getDb().prepare(`SELECT item_id AS itemId, status, content, original_digest AS originalDigest,
    revision, cleanup_pending AS cleanupPending, updated_at AS updatedAt
    FROM user_memory_items WHERE user_id = ? AND item_id = ?`).get(userId, itemId) as
    (Omit<MemoryOverride, 'cleanupPending'> & { cleanupPending: number }) | undefined;
  return row ? { ...row, cleanupPending: !!row.cleanupPending } : undefined;
}

export function writeMemoryOverride(userId: string, itemId: string, originalText: string,
  content: string | null, expected: number, cleanupPending: boolean): MemoryOverride {
  return getDb().transaction(() => {
    const control = checkMemoryRevision(userId, expected);
    const revision = control.revision + 1;
    const existing = getMemoryOverride(userId, itemId);
    if (existing?.status === 'deleted') throw new MemoryAccessError(404, '该记忆已移除');
    const status = content === null ? 'deleted' : 'edited';
    getDb().prepare(`INSERT INTO user_memory_items(user_id, item_id, status, content, original_digest, revision,
      cleanup_pending, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, item_id) DO UPDATE SET status = excluded.status, content = excluded.content,
      revision = excluded.revision, cleanup_pending = excluded.cleanup_pending, updated_at = excluded.updated_at`)
      .run(userId, itemId, status, content, existing?.originalDigest ?? createHash('sha256').update(originalText).digest('hex'),
        revision, Number(cleanupPending), new Date().toISOString());
    getDb().prepare(`INSERT INTO user_memory_control(user_id, revision, content_revision, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET revision = excluded.revision, content_revision = excluded.content_revision,
      derived_context = '', updated_at = excluded.updated_at`).run(userId, revision, revision, new Date().toISOString());
    auditMemoryAction(userId, status === 'deleted' ? 'delete' : 'correct', revision, itemId);
    return getMemoryOverride(userId, itemId)!;
  })();
}

export function markMemoryCleanup(userId: string, itemId: string, revision: number, complete: boolean): void {
  getDb().prepare(`UPDATE user_memory_items SET cleanup_pending = ? WHERE user_id = ? AND item_id = ? AND revision = ?`)
    .run(Number(!complete), userId, itemId, revision);
}

export function invalidateDerivedMemory(userId: string): void {
  getDb().prepare('UPDATE user_memory_control SET derived_revision = -1 WHERE user_id = ?').run(userId);
}

export function saveDerivedMemory(userId: string, revision: number, context: string): boolean {
  return getDb().prepare(`UPDATE user_memory_control SET derived_revision = ?, derived_context = ?
    WHERE user_id = ? AND content_revision = ?`).run(revision, context, userId, revision).changes > 0;
}

export function isMemorySourcePaused(userId: string, sourceTime: string): boolean {
  const windows = getDb().prepare(`SELECT started_at, ended_at, after_dialog_id, through_dialog_id
    FROM user_memory_pauses WHERE user_id = ?`).all(userId) as Array<{
      started_at: number; ended_at: number | null; after_dialog_id: number; through_dialog_id: number | null;
    }>;
  if (!windows.length) return false;
  const dialog = getDb().prepare('SELECT id FROM dialogs WHERE user_id = ? AND dialog_time = ?').get(userId, sourceTime) as { id: number } | undefined;
  if (dialog) return windows.some((window) => dialog.id > window.after_dialog_id
    && (window.through_dialog_id === null || dialog.id <= window.through_dialog_id));
  const time = Date.parse(sourceTime.replace(/\//g, '-').replace(' ', 'T'));
  if (!Number.isFinite(time)) return true;
  return windows.some((window) => time >= window.started_at && (window.ended_at === null || time < window.ended_at));
}

export function canWriteDialogMemory(userId: string, dialogTime: string, revision?: number): boolean {
  const control = getMemoryControl(userId);
  return !control.paused && (revision === undefined || control.revision === revision)
    && !getMemoryOverride(userId, `dialog:${dialogTime}`) && !isMemorySourcePaused(userId, dialogTime);
}

export function isOriginalMemoryAllowed(userId: string, dialogTime?: string): boolean {
  return !!dialogTime && !getMemoryOverride(userId, `dialog:${dialogTime}`);
}

export function memoryFactProjection<T extends { id: string; fact: string; createdAt: string }>(userId: string, fact: T): T | null {
  const override = getMemoryOverride(userId, `fact:${fact.id}`);
  if (override?.status === 'deleted') return null;
  if (override?.status === 'edited') return { ...fact, fact: override.content! };
  const control = getMemoryControl(userId);
  if (control.contentRevision === 0) return fact;
  // 精确失效：只排除内容与被纠正/删除原文完全一致的 fact，不按时间连坐无关 fact。
  // 来源级失效（sourceDialogTimes 含被删对话）在 mutateMemoryItem 事务内单独处理。
  const mutations = listMemoryOverrides(userId);
  const digest = createHash('sha256').update(fact.fact).digest('hex');
  return mutations.some((item) => item.originalDigest === digest) ? null : fact;
}
