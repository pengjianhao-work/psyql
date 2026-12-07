import crypto from 'crypto';
import { getDb } from '../../db/database';
import { callLlmGenerate } from '../llm/llmClient';
import { listUserFacts } from './userFactService';
import { listUserEvents } from './memoryEventService';
import { listThemePages } from './memoryThemePageService';

/**
 * M4+ 个人记忆叙事页（LLM Wiki 化）：LLM 把 L2 事实/事件消化成连贯叙事。
 * 铁律：
 * - 叙事页只展示，不进 prompt、不作事实证据；L2 原子事实才是 canonical 记忆。
 * - 审核者是用户本人（draft → confirmed），绝不进管理端队列。
 * - confirmed 版本不可变；重生成版本号 +1；可回滚（复制旧版为新 draft）。
 * - 源事实/事件删改 → 引用它的 confirmed 版本 stale=1，提示重新生成。
 * - sensitive 事实/事件不进生成输入；产物仅学生本人可见。
 */

export interface NarrativeSection {
  heading: string;
  body: string;
  sourceRefs: string[];
}

export interface NarrativeVersion {
  id: string;
  userId: string;
  pageId: string;
  version: number;
  title: string;
  sections: NarrativeSection[];
  sourceIds: string[];
  sourceFingerprint: string;
  status: 'draft' | 'confirmed' | 'hidden';
  stale: boolean;
  error: string;
  createdAt: string;
  confirmedAt: string | null;
}

interface NarrativeRow {
  id: string;
  user_id: string;
  page_id: string;
  version: number;
  title: string;
  sections_json: string;
  source_ids_json: string;
  source_fingerprint: string;
  status: string;
  stale: number;
  error: string;
  created_at: string;
  confirmed_at: string | null;
}

const REQUIRED_HEADINGS = ['发生了什么', '我如何应对', '什么对我有用'];
const MAX_SECTION_BODY = 400;
const MAX_TITLE = 30;

const BANNED_RULES: Array<{ pattern: RegExp; message: string }> = [
  { pattern: /(诊断|确诊|患病|得了..?病|症状学)/, message: '含诊断类表述' },
  { pattern: /(药物|药品|吃药|吃点药|服药|用药|剂量|处方|停药|换药|安眠药|镇静剂)/, message: '含药物/处方表述' },
  { pattern: /(治愈|根治|治疗方案|治疗疾病|保证康复)/, message: '含治疗/治愈承诺' },
  { pattern: /(抑郁症|焦虑症|双相|精神分裂|强迫症|创伤后应激)/, message: '含临床标签' }
];

function parseJson<T>(raw: string, fallback: T): T {
  try {
    const v: unknown = JSON.parse(raw);
    return v as T;
  } catch {
    return fallback;
  }
}

function rowToVersion(row: NarrativeRow): NarrativeVersion {
  return {
    id: row.id,
    userId: row.user_id,
    pageId: row.page_id,
    version: row.version,
    title: row.title,
    sections: parseJson<NarrativeSection[]>(row.sections_json, []),
    sourceIds: parseJson<string[]>(row.source_ids_json, []),
    sourceFingerprint: row.source_fingerprint,
    status: (['draft', 'confirmed', 'hidden'].includes(row.status) ? row.status : 'draft') as NarrativeVersion['status'],
    stale: row.stale === 1,
    error: row.error ?? '',
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at ?? null
  };
}

function nextId(): string {
  return `nvr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

/** 收集主题页引用的可用来源：active 事实 + confirmed 事件，排除 sensitive。 */
function collectSources(userId: string, pageId: string) {
  const page = listThemePages(userId, { includeHidden: true }).find((p) => p.id === pageId);
  if (!page) return null;
  const factIds = page.factRefs.filter((r) => r.startsWith('fact:')).map((r) => r.slice(5));
  const eventIds = page.eventRefs.filter((r) => r.startsWith('event:')).map((r) => r.slice(6));
  const facts = listUserFacts(userId).filter(
    (f) => factIds.includes(f.id) && f.status === 'active' && f.sensitivity !== 'sensitive'
  );
  const events = listUserEvents(userId).filter(
    (e) => eventIds.includes(e.id) && e.status === 'confirmed' && e.sensitivity !== 'sensitive'
  );
  return { page, facts, events };
}

/** 来源指纹：id + revision 排序哈希；源没变就不重复生成。 */
function fingerprintOf(ids: string[], revisions: Array<string | number>): string {
  const material = ids.map((id, i) => `${id}@${revisions[i] ?? 0}`).sort().join('|');
  return crypto.createHash('sha256').update(material).digest('hex').slice(0, 16);
}

const SYSTEM_PROMPT = [
  '你在为一位大学生整理ta自己的记忆册。把给出的事实和事件写成温和、连贯的第一人称叙事。',
  '硬性要求：',
  '- 只能使用提供的事实和事件，不许编造细节、日期或引语；',
  '- 不做任何诊断，不使用临床标签，不提药物；',
  '- 语气像朋友帮忙回顾，不说教、不评判；',
  '- 每个小节必须在 sourceRefs 里列出用到的来源 id（fact:xxx / event:xxx 原样照抄）；',
  '- 只输出 JSON：{"title": string, "sections": [{"heading": "发生了什么"|"我如何应对"|"什么对我有用", "body": string, "sourceRefs": string[]}]}',
  '- title 不超过 30 字；每节 body 不超过 400 字；三类 heading 各一节，证据不足的类可以省略。'
].join('\n');

export interface NarrativeValidation {
  ok: boolean;
  errors: string[];
  draft?: { title: string; sections: NarrativeSection[] };
}

export function validateNarrative(raw: string, validSourceIds: string[]): NarrativeValidation {
  const errors: string[] = [];
  const cleaned = raw.replace(/```(?:json)?/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, errors: ['输出不是 JSON'] };
  let parsed: { title?: unknown; sections?: unknown };
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return { ok: false, errors: ['JSON 解析失败'] };
  }
  const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
  if (!title || title.length > MAX_TITLE) errors.push(`title 缺失或超过 ${MAX_TITLE} 字`);
  const rawSections = Array.isArray(parsed.sections) ? parsed.sections : [];
  const sections: NarrativeSection[] = [];
  for (const item of rawSections) {
    const s = item as { heading?: unknown; body?: unknown; sourceRefs?: unknown };
    const heading = typeof s.heading === 'string' ? s.heading.trim() : '';
    const body = typeof s.body === 'string' ? s.body.trim() : '';
    const refs = Array.isArray(s.sourceRefs) ? s.sourceRefs.filter((x): x is string => typeof x === 'string') : [];
    if (!REQUIRED_HEADINGS.includes(heading)) continue;
    if (!body) continue;
    if (body.length > MAX_SECTION_BODY) errors.push(`小节「${heading}」超过 ${MAX_SECTION_BODY} 字`);
    if (!refs.length) {
      errors.push(`小节「${heading}」缺少来源锚点`);
    } else if (!refs.every((r) => validSourceIds.includes(r))) {
      errors.push(`小节「${heading}」引用了未提供的来源 id`);
    }
    sections.push({ heading, body, sourceRefs: refs });
  }
  if (!sections.length) errors.push('没有有效小节');
  for (const rule of BANNED_RULES) {
    if (rule.pattern.test(title) || sections.some((s) => rule.pattern.test(s.body))) {
      errors.push(rule.message);
    }
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, errors: [], draft: { title, sections } };
}

export function listNarrativeVersions(userId: string, pageId: string): NarrativeVersion[] {
  const rows = getDb()
    .prepare('SELECT * FROM user_memory_narrative_versions WHERE user_id = ? AND page_id = ? ORDER BY version DESC')
    .all(userId, pageId) as NarrativeRow[];
  return rows.map(rowToVersion);
}

export function getLatestNarrative(userId: string, pageId: string): NarrativeVersion | null {
  const versions = listNarrativeVersions(userId, pageId);
  return versions.find((v) => v.status === 'confirmed') ?? versions[0] ?? null;
}

function insertVersion(
  userId: string,
  pageId: string,
  version: number,
  title: string,
  sections: NarrativeSection[],
  sourceIds: string[],
  fingerprint: string,
  status: 'draft' | 'confirmed',
  error = ''
): NarrativeVersion {
  const db = getDb();
  const id = nextId();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO user_memory_narrative_versions (id, user_id, page_id, version, title, sections_json, source_ids_json, source_fingerprint, status, stale, error, created_at, confirmed_at) VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)'
  ).run(id, userId, pageId, version, title, JSON.stringify(sections), JSON.stringify(sourceIds), fingerprint, status, error, now, status === 'confirmed' ? now : null);
  return rowToVersion(db.prepare('SELECT * FROM user_memory_narrative_versions WHERE id = ?').get(id) as NarrativeRow);
}

/**
 * 生成新 draft 版本。来源未变化且已有 draft 时直接返回现有 draft（幂等）。
 * LLM 不可用或校验失败时返回带 error 的对象，不写垃圾版本。
 */
export async function generateNarrativeDraft(
  userId: string,
  pageId: string
): Promise<{ version: NarrativeVersion | null; skipped?: boolean; error?: string }> {
  const collected = collectSources(userId, pageId);
  if (!collected) return { version: null, error: '主题页不存在' };
  const { page, facts, events } = collected;
  if (!facts.length && !events.length) return { version: null, error: '该主题页暂无可用来源（需 active 事实或 confirmed 事件）' };

  const sourceIds = [
    ...facts.map((f) => `fact:${f.id}`),
    ...events.map((e) => `event:${e.id}`)
  ];
  const fingerprint = fingerprintOf(sourceIds, [
    ...facts.map((f) => f.revision ?? 0),
    ...events.map((e) => e.revision ?? 0)
  ]);
  const existing = listNarrativeVersions(userId, pageId);
  const reuse = existing.find((v) => v.status === 'draft' && v.sourceFingerprint === fingerprint && !v.error);
  if (reuse) return { version: reuse, skipped: true };

  const sourceLines = [
    ...facts.map((f) => `fact:${f.id} [事实·${f.category}] ${f.fact}`),
    ...events.map((e) => `event:${e.id} [事件${e.timePrecision === 'unknown' ? '·时间未注明' : '·' + e.startDate}] ${e.title}：${e.summary}`)
  ].join('\n');
  const raw = await callLlmGenerate(`主题页：${page.title}\n\n以下来源可以使用：\n${sourceLines}`, {
    systemPrompt: SYSTEM_PROMPT,
    temperature: 0.4,
    maxTokens: 1600
  });
  if (!raw) return { version: null, error: 'LLM 暂不可用，稍后再试' };

  const validation = validateNarrative(raw, sourceIds);
  if (!validation.ok || !validation.draft) {
    return { version: null, error: `生成校验未通过：${validation.errors.join('；')}` };
  }
  const nextVersion = (existing[0]?.version ?? 0) + 1;
  const version = insertVersion(
    userId,
    pageId,
    nextVersion,
    validation.draft.title,
    validation.draft.sections,
    sourceIds,
    fingerprint,
    'draft'
  );
  return { version };
}

function ownedVersion(userId: string, versionId: string): NarrativeVersion | null {
  const row = getDb()
    .prepare('SELECT * FROM user_memory_narrative_versions WHERE id = ? AND user_id = ?')
    .get(versionId, userId) as NarrativeRow | undefined;
  return row ? rowToVersion(row) : null;
}

/** 用户确认 draft：draft → confirmed（不可变），同页旧 confirmed 自动退役为 hidden。 */
export function confirmNarrativeVersion(userId: string, versionId: string): NarrativeVersion | null {
  const v = ownedVersion(userId, versionId);
  if (!v || v.status !== 'draft') return null;
  const db = getDb();
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare(
      "UPDATE user_memory_narrative_versions SET status = 'hidden' WHERE user_id = ? AND page_id = ? AND status = 'confirmed'"
    ).run(userId, v.pageId);
    db.prepare(
      "UPDATE user_memory_narrative_versions SET status = 'confirmed', confirmed_at = ?, stale = 0 WHERE id = ?"
    ).run(now, versionId);
  })();
  return ownedVersion(userId, versionId);
}

/** 用户隐藏某版本（确认版本也可隐藏——页面回到无叙事状态，不删数据）。 */
export function hideNarrativeVersion(userId: string, versionId: string): boolean {
  const v = ownedVersion(userId, versionId);
  if (!v) return false;
  getDb().prepare("UPDATE user_memory_narrative_versions SET status = 'hidden' WHERE id = ?").run(versionId);
  return true;
}

/** 回滚：把指定旧版本的内容复制为新 draft（版本号 max+1），旧版本不动。 */
export function rollbackNarrative(userId: string, pageId: string, version: number): NarrativeVersion | null {
  const target = listNarrativeVersions(userId, pageId).find((v) => v.version === version);
  if (!target) return null;
  const nextVersion = (listNarrativeVersions(userId, pageId)[0]?.version ?? 0) + 1;
  return insertVersion(userId, pageId, nextVersion, target.title, target.sections, target.sourceIds, target.sourceFingerprint, 'draft');
}

/** 级联标脏：源事实/事件删改时调用。sourceIds 形如 ['fact:xxx','event:yyy']。 */
export function markNarrativesDirtyForSources(userId: string, sourceIds: string[]): number {
  if (!sourceIds.length) return 0;
  const db = getDb();
  const rows = db
    .prepare("SELECT id, source_ids_json FROM user_memory_narrative_versions WHERE user_id = ? AND status = 'confirmed' AND stale = 0")
    .all(userId) as Array<{ id: string; source_ids_json: string }>;
  const dirty: string[] = [];
  for (const row of rows) {
    const refs = parseJson<string[]>(row.source_ids_json, []);
    if (refs.some((r) => sourceIds.includes(r))) dirty.push(row.id);
  }
  const mark = db.prepare('UPDATE user_memory_narrative_versions SET stale = 1 WHERE id = ?');
  for (const id of dirty) mark.run(id);
  return dirty.length;
}

/** v2 载荷用：每个主题页的最新 confirmed/draft 概览。 */
export function getNarrativeOverview(
  userId: string
): Record<string, { version: number; status: string; stale: boolean; title: string }> {
  const rows = getDb()
    .prepare('SELECT * FROM user_memory_narrative_versions WHERE user_id = ? ORDER BY version DESC')
    .all(userId) as NarrativeRow[];
  const overview: Record<string, { version: number; status: string; stale: boolean; title: string }> = {};
  for (const row of rows) {
    if (overview[row.page_id]) continue;
    const v = rowToVersion(row);
    if (v.status === 'hidden') continue;
    overview[row.page_id] = { version: v.version, status: v.status, stale: v.stale, title: v.title };
  }
  return overview;
}
