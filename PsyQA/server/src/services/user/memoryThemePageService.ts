import crypto from 'crypto';
import { getDb } from '../../db/database';
import { listUserFacts, FACT_CATEGORY_LABEL, UserFactCategory } from './userFactService';
import { listUserEvents } from './memoryEventService';
import type { L2Event, ThemePage } from '../../types/memoryCenter';

/**
 * M4 个人记忆册主题页：L2 事实/事件的「展示层投影」。
 * - 主题页只改展示，绝不动 L2 事实/事件本体；
 * - 投影是确定性的草稿（draft），不覆盖用户已 confirmed/hidden 的页；
 * - 敏感来源不进展示摘要；人物页只写「与某人的互动关注点」，不为他人建档案。
 */

interface ThemePageRow {
  id: string;
  user_id: string;
  title: string;
  kind: string;
  status: string;
  display_summary: string;
  event_refs_json: string;
  fact_refs_json: string;
  sensitivity: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

function parseJsonArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function rowToPage(row: ThemePageRow): ThemePage {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    kind: (['theme', 'person', 'period'].includes(row.kind) ? row.kind : 'theme') as ThemePage['kind'],
    status: (['draft', 'confirmed', 'hidden'].includes(row.status) ? row.status : 'draft') as ThemePage['status'],
    displaySummary: row.display_summary,
    eventRefs: parseJsonArray(row.event_refs_json),
    factRefs: parseJsonArray(row.fact_refs_json),
    sensitivity: row.sensitivity === 'sensitive' ? 'sensitive' : 'normal',
    revision: row.revision ?? 0
  };
}

function projectionId(userId: string, kind: string, key: string): string {
  return 'tp_' + crypto.createHash('sha256').update(`${userId}|${kind}|${key}`).digest('hex').slice(0, 16);
}

function nextPageId(): string {
  return `tpage_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function listThemePages(userId: string, opts: { includeHidden?: boolean } = {}): ThemePage[] {
  const rows = getDb()
    .prepare('SELECT * FROM user_memory_theme_pages WHERE user_id = ? ORDER BY updated_at DESC, id DESC')
    .all(userId) as ThemePageRow[];
  return rows.map(rowToPage).filter((p) => opts.includeHidden || p.status !== 'hidden');
}

/**
 * 确定性投影：active 事实按分类聚成 theme 页；confirmed 事件按 themes / people / 月份聚成
 * theme / person / period 页。已存在的 confirmed/hidden 页不被覆盖（投影只插不更新）。
 */
export function projectThemePages(userId: string): ThemePage[] {
  const db = getDb();
  const now = new Date().toISOString();
  const facts = listUserFacts(userId).filter((f) => f.sensitivity !== 'sensitive');
  const events = listUserEvents(userId).filter((e) => e.status === 'confirmed' && e.sensitivity !== 'sensitive');

  interface Projection {
    kind: 'theme' | 'person' | 'period';
    key: string;
    title: string;
    displaySummary: string;
    eventRefs: string[];
    factRefs: string[];
  }
  const projections: Projection[] = [];

  const factsByCategory = new Map<UserFactCategory, typeof facts>();
  for (const fact of facts) {
    const list = factsByCategory.get(fact.category) ?? [];
    list.push(fact);
    factsByCategory.set(fact.category, list);
  }
  for (const [category, group] of factsByCategory) {
    const label = FACT_CATEGORY_LABEL[category];
    projections.push({
      kind: 'theme',
      key: `cat:${category}`,
      title: `${label}印记`,
      displaySummary: `围绕「${label}」的沉淀：${group.length} 条事实`,
      eventRefs: [],
      factRefs: group.map((f) => `fact:${f.id}`)
    });
  }

  const eventsByTheme = new Map<string, L2Event[]>();
  const eventsByPerson = new Map<string, L2Event[]>();
  const eventsByMonth = new Map<string, L2Event[]>();
  for (const event of events) {
    for (const theme of event.themes) {
      const list = eventsByTheme.get(theme) ?? [];
      list.push(event);
      eventsByTheme.set(theme, list);
    }
    for (const person of event.people ?? []) {
      const list = eventsByPerson.get(person) ?? [];
      list.push(event);
      eventsByPerson.set(person, list);
    }
    if (event.timePrecision !== 'unknown' && /^\d{4}-\d{2}/.test(event.startDate)) {
      const month = event.startDate.slice(0, 7);
      const list = eventsByMonth.get(month) ?? [];
      list.push(event);
      eventsByMonth.set(month, list);
    }
  }
  for (const [theme, group] of eventsByTheme) {
    projections.push({
      kind: 'theme',
      key: `theme:${theme}`,
      title: theme.slice(0, 30),
      displaySummary: `围绕「${theme.slice(0, 30)}」的经历：${group.length} 个事件`,
      eventRefs: group.map((e) => `event:${e.id}`),
      factRefs: []
    });
  }
  for (const [person, group] of eventsByPerson) {
    projections.push({
      kind: 'person',
      key: `person:${person}`,
      title: `与${person.slice(0, 20)}的相处`,
      displaySummary: `与某人的互动关注点：${group.length} 个相关事件`,
      eventRefs: group.map((e) => `event:${e.id}`),
      factRefs: []
    });
  }
  for (const [month, group] of eventsByMonth) {
    projections.push({
      kind: 'period',
      key: `period:${month}`,
      title: `${month} 前后`,
      displaySummary: `${month} 前后的经历：${group.length} 个事件`,
      eventRefs: group.map((e) => `event:${e.id}`),
      factRefs: []
    });
  }

  db.transaction(() => {
    const insert = db.prepare(
      `INSERT INTO user_memory_theme_pages(id, user_id, title, kind, status, display_summary, event_refs_json, fact_refs_json, sensitivity, revision, created_at, updated_at)
       VALUES(?, ?, ?, ?, 'draft', ?, ?, ?, 'normal', 0, ?, ?)
       ON CONFLICT(id) DO NOTHING`
    );
    for (const p of projections) {
      insert.run(
        projectionId(userId, p.kind, p.key),
        userId,
        p.title,
        p.kind,
        p.displaySummary,
        JSON.stringify(p.eventRefs),
        JSON.stringify(p.factRefs),
        now,
        now
      );
    }
  })();
  return listThemePages(userId);
}

export function createThemePage(
  userId: string,
  draft: {
    title: string;
    kind?: 'theme' | 'person' | 'period';
    displaySummary?: string;
    eventRefs?: string[];
    factRefs?: string[];
    sensitivity?: 'normal' | 'sensitive';
  }
): ThemePage {
  const title = draft.title.trim().slice(0, 60);
  if (!title) throw new Error('主题页标题不能为空');
  const db = getDb();
  const now = new Date().toISOString();
  const id = nextPageId();
  db.prepare(
    `INSERT INTO user_memory_theme_pages(id, user_id, title, kind, status, display_summary, event_refs_json, fact_refs_json, sensitivity, revision, created_at, updated_at)
     VALUES(?, ?, ?, ?, 'draft', ?, ?, ?, ?, 0, ?, ?)`
  ).run(
    id,
    userId,
    title,
    draft.kind ?? 'theme',
    (draft.displaySummary ?? '').trim().slice(0, 400),
    JSON.stringify(draft.eventRefs ?? []),
    JSON.stringify(draft.factRefs ?? []),
    draft.sensitivity === 'sensitive' ? 'sensitive' : 'normal',
    now,
    now
  );
  return listThemePages(userId).find((p) => p.id === id)!;
}

/** 只改展示层：标题/摘要/状态/引用，bump revision；绝不回写 L2 事实或事件。 */
export function updateThemePage(
  userId: string,
  id: string,
  patch: {
    title?: string;
    displaySummary?: string;
    status?: 'draft' | 'confirmed' | 'hidden';
    eventRefs?: string[];
    factRefs?: string[];
  }
): ThemePage | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM user_memory_theme_pages WHERE id = ? AND user_id = ?').get(id, userId) as ThemePageRow | undefined;
  if (!row) return null;
  const page = rowToPage(row);
  if (patch.title !== undefined) {
    const title = patch.title.trim().slice(0, 60);
    if (title) page.title = title;
  }
  if (patch.displaySummary !== undefined) page.displaySummary = patch.displaySummary.trim().slice(0, 400);
  if (patch.status !== undefined && ['draft', 'confirmed', 'hidden'].includes(patch.status)) page.status = patch.status;
  if (patch.eventRefs !== undefined) page.eventRefs = patch.eventRefs;
  if (patch.factRefs !== undefined) page.factRefs = patch.factRefs;
  db.prepare(
    `UPDATE user_memory_theme_pages SET title = ?, display_summary = ?, status = ?, event_refs_json = ?, fact_refs_json = ?, revision = revision + 1, updated_at = ? WHERE id = ?`
  ).run(
    page.title,
    page.displaySummary,
    page.status,
    JSON.stringify(page.eventRefs),
    JSON.stringify(page.factRefs),
    new Date().toISOString(),
    page.id
  );
  return { ...page, revision: page.revision + 1 };
}

/** 只删主题页行，绝不删 facts/events。 */
export function deleteThemePage(userId: string, id: string): boolean {
  const result = getDb()
    .prepare('DELETE FROM user_memory_theme_pages WHERE id = ? AND user_id = ?')
    .run(id, userId);
  return result.changes > 0;
}

/** 时间线：只含 confirmed 事件（过滤 draft/hidden/orphaned/deleted），按 YYYY-MM 分组，未知时间归 'unknown'，组内降序。 */
export function getUserTimeline(userId: string): Array<{ group: string; events: L2Event[] }> {
  const events = listUserEvents(userId, { includeHidden: true }).filter((e) => e.status === 'confirmed');
  const groups = new Map<string, L2Event[]>();
  for (const event of events) {
    const group =
      event.timePrecision !== 'unknown' && /^\d{4}-\d{2}/.test(event.startDate)
        ? event.startDate.slice(0, 7)
        : 'unknown';
    const list = groups.get(group) ?? [];
    list.push(event);
    groups.set(group, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === 'unknown' ? 1 : b === 'unknown' ? -1 : b.localeCompare(a)))
    .map(([group, list]) => ({
      group,
      events: list.sort((x, y) => y.startDate.localeCompare(x.startDate) || y.createdAt.localeCompare(x.createdAt))
    }));
}
