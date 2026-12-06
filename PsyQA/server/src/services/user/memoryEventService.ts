import { getDb } from '../../db/database';
import { invalidateDerivedMemory } from '../../db/memoryControlStore';
import type { L2Event, L2EventStatus } from '../../types/memoryCenter';

/** 惰性引用避免与 memoryPortraitService 循环依赖。 */
function markPortraitDirty(userId: string, sourceRef: string): void {
  const { markPortraitDirtyForSource } = require('./memoryPortraitService') as typeof import('./memoryPortraitService');
  markPortraitDirtyForSource(userId, sourceRef);
}

/** L2 事件：从对话/事实确认出的生活事件，canonical 记录（不是投影）。 */

interface EventRow {
  id: string;
  user_id: string;
  title: string;
  summary: string;
  start_date: string;
  end_date: string | null;
  time_precision: string;
  themes_json: string;
  people_json: string;
  source_refs_json: string;
  status: string;
  author: string;
  sensitivity: string;
  included_in_answer: number;
  revision: number;
  created_at: string;
  updated_at: string;
}

const EVENT_STATUSES = new Set<L2EventStatus>(['draft', 'confirmed', 'hidden', 'orphaned', 'deleted']);

function parseJson<T>(raw: string, fallback: T): T {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function rowToEvent(row: EventRow): L2Event {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    summary: row.summary,
    startDate: row.start_date,
    endDate: row.end_date ?? undefined,
    timePrecision: (['day', 'month', 'season', 'unknown'].includes(row.time_precision)
      ? row.time_precision
      : 'unknown') as L2Event['timePrecision'],
    themes: parseJson<string[]>(row.themes_json, []),
    people: parseJson<string[]>(row.people_json, []),
    sourceRefs: parseJson<string[]>(row.source_refs_json, []),
    status: (EVENT_STATUSES.has(row.status as L2EventStatus) ? row.status : 'draft') as L2EventStatus,
    author: row.author === 'user' ? 'user' : 'system',
    sensitivity: row.sensitivity === 'sensitive' ? 'sensitive' : 'normal',
    includedInAnswer: row.included_in_answer !== 0,
    revision: row.revision ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function nextEventId(): string {
  return `event_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export interface EventDraft {
  title: string;
  summary: string;
  startDate: string;
  endDate?: string;
  timePrecision?: L2Event['timePrecision'];
  themes?: string[];
  people?: string[];
  sourceRefs?: string[];
  sensitivity?: 'normal' | 'sensitive';
}

export function createUserEvent(userId: string, draft: EventDraft, author: 'system' | 'user' = 'system'): L2Event {
  const db = getDb();
  const now = new Date().toISOString();
  const event: L2Event = {
    id: nextEventId(),
    userId,
    title: draft.title.trim().slice(0, 60),
    summary: draft.summary.trim().slice(0, 400),
    startDate: draft.startDate,
    endDate: draft.endDate,
    timePrecision: draft.timePrecision ?? 'unknown',
    themes: draft.themes ?? [],
    people: draft.people ?? [],
    sourceRefs: draft.sourceRefs ?? [],
    status: author === 'user' ? 'confirmed' : 'draft',
    author,
    sensitivity: draft.sensitivity ?? 'normal',
    includedInAnswer: true,
    revision: 0,
    createdAt: now,
    updatedAt: now
  };
  db.prepare(
    `INSERT INTO user_memory_events(id, user_id, title, summary, start_date, end_date, time_precision, themes_json, people_json, source_refs_json, status, author, sensitivity, included_in_answer, revision, created_at, updated_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    event.id, userId, event.title, event.summary, event.startDate, event.endDate ?? null,
    event.timePrecision, JSON.stringify(event.themes), JSON.stringify(event.people ?? []),
    JSON.stringify(event.sourceRefs), event.status, event.author, event.sensitivity,
    event.includedInAnswer ? 1 : 0, event.revision, now, now
  );
  invalidateDerivedMemory(userId);
  return event;
}

export function listUserEvents(userId: string, opts: { includeHidden?: boolean } = {}): L2Event[] {
  const rows = getDb()
    .prepare("SELECT * FROM user_memory_events WHERE user_id = ? AND status != 'deleted' ORDER BY start_date DESC, created_at DESC")
    .all(userId) as EventRow[];
  return rows.map(rowToEvent).filter((e) => opts.includeHidden || e.status !== 'hidden');
}

/** 仅 confirmed + includedInAnswer 的事件可进 L3 派生与回答注入。 */
export function listAnswerableEvents(userId: string): L2Event[] {
  const rows = getDb()
    .prepare("SELECT * FROM user_memory_events WHERE user_id = ? AND status = 'confirmed' AND included_in_answer = 1")
    .all(userId) as EventRow[];
  return rows.map(rowToEvent);
}

export function updateUserEvent(
  userId: string,
  eventId: string,
  patch: Partial<Pick<L2Event, 'title' | 'summary' | 'startDate' | 'endDate' | 'timePrecision' | 'includedInAnswer'>> & {
    status?: L2EventStatus;
  }
): L2Event | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM user_memory_events WHERE id = ? AND user_id = ?').get(eventId, userId) as EventRow | undefined;
  if (!row) return null;
  const event = rowToEvent(row);
  if (patch.title !== undefined) event.title = patch.title.trim().slice(0, 60);
  if (patch.summary !== undefined) event.summary = patch.summary.trim().slice(0, 400);
  if (patch.startDate !== undefined) event.startDate = patch.startDate;
  if (patch.endDate !== undefined) event.endDate = patch.endDate;
  if (patch.timePrecision !== undefined) event.timePrecision = patch.timePrecision;
  if (patch.includedInAnswer !== undefined) event.includedInAnswer = patch.includedInAnswer;
  if (patch.status !== undefined && EVENT_STATUSES.has(patch.status)) event.status = patch.status;
  event.updatedAt = new Date().toISOString();
  db.prepare(
    `UPDATE user_memory_events SET title = ?, summary = ?, start_date = ?, end_date = ?, time_precision = ?, status = ?, included_in_answer = ?, revision = revision + 1, updated_at = ? WHERE id = ?`
  ).run(
    event.title, event.summary, event.startDate, event.endDate ?? null, event.timePrecision,
    event.status, event.includedInAnswer ? 1 : 0, event.updatedAt, event.id
  );
  invalidateDerivedMemory(userId);
  markPortraitDirty(userId, `event:${eventId}`);
  return event;
}

export function deleteUserEvent(userId: string, eventId: string): boolean {
  const result = getDb()
    .prepare("UPDATE user_memory_events SET status = 'deleted', revision = revision + 1, updated_at = ? WHERE id = ? AND user_id = ?")
    .run(new Date().toISOString(), eventId, userId);
  if (result.changes > 0) {
    invalidateDerivedMemory(userId);
    markPortraitDirty(userId, `event:${eventId}`);
  }
  return result.changes > 0;
}

/**
 * 级联：某来源（dialog:<time> / fact:<id>）被删除时，从所有事件的 sourceRefs 摘除；
 * 失去全部来源的事件标记 orphaned（可见但不再进 L3/回答）。须在调用方事务内使用。
 */
export function detachEventSource(userId: string, sourceRef: string): { detached: number; orphaned: number } {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM user_memory_events WHERE user_id = ? AND status IN ('draft','confirmed','hidden')")
    .all(userId) as EventRow[];
  let detached = 0;
  let orphaned = 0;
  const now = new Date().toISOString();
  for (const row of rows) {
    const event = rowToEvent(row);
    if (!event.sourceRefs.includes(sourceRef)) continue;
    const remaining = event.sourceRefs.filter((ref) => ref !== sourceRef);
    detached += 1;
    const nextStatus = remaining.length ? event.status : 'orphaned';
    if (!remaining.length) orphaned += 1;
    db.prepare('UPDATE user_memory_events SET source_refs_json = ?, status = ?, revision = revision + 1, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(remaining), nextStatus, now, event.id);
  }
  if (detached) {
    invalidateDerivedMemory(userId);
    markPortraitDirty(userId, sourceRef);
  }
  return { detached, orphaned };
}
