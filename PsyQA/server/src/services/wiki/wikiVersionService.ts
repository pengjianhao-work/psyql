import crypto from 'crypto';
import { getDb } from '../../db/database';
import { getWikiPage, upsertWikiPage, updateWikiStatus } from './wikiStore';
import { markWikiCitations } from '../../db/historyStore';
import type { WikiPageVersion, WikiStatus, WikiTrustTier } from '../../types/memoryCenter';

/**
 * M5 公共 LLM Wiki 版本化：历史发布版本严格不可变。
 * - 发布新版本 = 新增 version = max + 1 行，不改旧版本内容；
 * - 回滚 = 复制目标版本内容生成新版本并发布；
 * - wiki_documents 是在线检索投影，发布时同步，wiki_page_versions 才是事实源。
 */

interface VersionRow {
  id: string;
  page_id: string;
  version: number;
  title: string;
  category: string;
  summary: string;
  sections_json: string;
  related_json: string;
  sources_json: string;
  status: string;
  reviewer_id: string | null;
  reviewed_at: string | null;
  published_at: string | null;
  content_hash: string;
  publish_scope?: string;
  expires_at?: string | null;
  created_at: string;
}

const TRUST_TIERS = new Set<WikiTrustTier>(['professional', 'institutional', 'editorial', 'peer_material']);
const VERSION_STATUSES = new Set<WikiStatus>(['draft', 'in_review', 'published', 'deprecated']);

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface RawSection {
  sectionId?: string;
  heading?: string;
  body?: string;
}

interface RawSource {
  sourceId?: string;
  docId?: string;
  kind?: string;
  title?: string;
  question?: string;
  answer?: string;
  url?: string;
  quote?: string;
}

function normalizeSections(raw: unknown): WikiPageVersion['sections'] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item, index) => {
    const rec = (item ?? {}) as RawSection;
    const heading = typeof rec.heading === 'string' ? rec.heading : '';
    const body = typeof rec.body === 'string' ? rec.body : '';
    if (!heading && !body) return [];
    return [{
      sectionId: typeof rec.sectionId === 'string' && rec.sectionId ? rec.sectionId : `s${index + 1}`,
      heading,
      body
    }];
  });
}

function normalizeSources(raw: unknown): WikiPageVersion['sources'] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const rec = (item ?? {}) as RawSource;
    const sourceId = rec.sourceId ?? rec.docId ?? '';
    const title = rec.title ?? rec.question ?? '';
    if (!sourceId && !title) return [];
    return [{
      sourceId,
      kind: (TRUST_TIERS.has(rec.kind as WikiTrustTier) ? rec.kind : 'peer_material') as WikiTrustTier,
      title,
      url: rec.url,
      quote: rec.quote ?? rec.answer
    }];
  });
}

function rowToVersion(row: VersionRow): WikiPageVersion & { publishScope?: string; expiresAt?: string } {
  return {
    id: row.id,
    pageId: row.page_id,
    version: row.version,
    title: row.title,
    category: row.category,
    summary: row.summary,
    sections: normalizeSections(parseJson(row.sections_json, [])),
    relatedQuestions: parseJson<string[]>(row.related_json, []),
    sources: normalizeSources(parseJson(row.sources_json, [])),
    status: (VERSION_STATUSES.has(row.status as WikiStatus) ? row.status : 'draft') as WikiStatus,
    reviewerId: row.reviewer_id ?? undefined,
    reviewedAt: row.reviewed_at ?? undefined,
    publishedAt: row.published_at ?? undefined,
    contentHash: row.content_hash,
    createdAt: row.created_at,
    publishScope: row.publish_scope ?? 'school',
    expiresAt: row.expires_at ?? undefined
  };
}

function hashContent(input: { title: string; summary: string; sections: unknown; sources: unknown }): string {
  return crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function maxVersion(pageId: string): number {
  const row = getDb().prepare('SELECT MAX(version) AS v FROM wiki_page_versions WHERE page_id = ?').get(pageId) as { v: number | null };
  return row.v ?? 0;
}

/** 懒导入：wiki_documents 已发布但版本表无记录时补 version 1（reviewer=legacy_import）。 */
export function ensureLegacyVersion(slug: string): void {
  const db = getDb();
  const existing = db.prepare('SELECT 1 AS x FROM wiki_page_versions WHERE page_id = ? LIMIT 1').get(slug);
  if (existing) return;
  const page = getWikiPage(slug);
  if (!page || page.status !== 'published') return;
  const sections = page.sections.map((s, i) => ({ sectionId: `s${i + 1}`, heading: s.heading, body: s.body }));
  const sources = page.sourceRefs.map((ref) => ({
    sourceId: ref.docId,
    kind: 'peer_material' as WikiTrustTier,
    title: ref.question,
    quote: ref.answer
  }));
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO wiki_page_versions
     (id, page_id, version, title, category, summary, sections_json, related_json, sources_json, status, reviewer_id, reviewed_at, published_at, content_hash, created_at)
     VALUES(?, ?, 1, ?, ?, ?, ?, ?, ?, 'published', 'legacy_import', ?, ?, ?, ?)`
  ).run(
    `legacy:${slug}`,
    slug,
    page.title,
    page.category,
    page.summary,
    JSON.stringify(sections),
    JSON.stringify(page.relatedQuestions),
    JSON.stringify(sources),
    page.updatedAt,
    page.updatedAt,
    page.promptHash || hashContent({ title: page.title, summary: page.summary, sections, sources }),
    page.updatedAt || now
  );
}

const DIAGNOSIS_WORDS = ['诊断', '确诊', '停药', '开药', '换药', '服药', '药量', '处方'];
const PHONE_RE = /1[3-9]\d{9}/;
const IDCARD_RE = /\d{17}[\dXx]/;

/** 发布前自动质量检查：来源覆盖、无诊断/用药词、无 PII、含求助提示段。 */
export function validateWikiVersionDraft(draft: {
  title: string;
  summary: string;
  sections: Array<{ heading: string; body: string }>;
  sources: Array<{ sourceId: string }>;
}): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  if (!draft.sources.length) issues.push('缺少来源引用（至少 1 条）');
  const fullText = [draft.title, draft.summary, ...draft.sections.map((s) => `${s.heading}\n${s.body}`)].join('\n');
  for (const word of DIAGNOSIS_WORDS) {
    if (fullText.includes(word)) {
      issues.push(`含有诊断/用药相关措辞「${word}」`);
      break;
    }
  }
  if (PHONE_RE.test(fullText)) issues.push('含有疑似手机号');
  if (IDCARD_RE.test(fullText)) issues.push('含有疑似身份证号');
  if (!fullText.includes('求助')) issues.push('缺少「什么时候该求助」提示段');
  return { ok: issues.length === 0, issues };
}

export function listWikiVersions(pageId: string): ReturnType<typeof rowToVersion>[] {
  ensureLegacyVersion(pageId);
  const rows = getDb()
    .prepare('SELECT * FROM wiki_page_versions WHERE page_id = ? ORDER BY version DESC')
    .all(pageId) as VersionRow[];
  return rows.map(rowToVersion);
}

export function getWikiVersion(pageId: string, version: number): ReturnType<typeof rowToVersion> | null {
  ensureLegacyVersion(pageId);
  const row = getDb()
    .prepare('SELECT * FROM wiki_page_versions WHERE page_id = ? AND version = ?')
    .get(pageId, version) as VersionRow | undefined;
  return row ? rowToVersion(row) : null;
}

export function getLatestPublishedVersion(pageId: string): ReturnType<typeof rowToVersion> | null {
  ensureLegacyVersion(pageId);
  const row = getDb()
    .prepare("SELECT * FROM wiki_page_versions WHERE page_id = ? AND status = 'published' ORDER BY version DESC LIMIT 1")
    .get(pageId) as VersionRow | undefined;
  return row ? rowToVersion(row) : null;
}

export interface WikiVersionDraftInput {
  title: string;
  category: string;
  summary: string;
  sections: Array<{ sectionId?: string; heading: string; body: string }>;
  relatedQuestions?: string[];
  sources: Array<{ sourceId: string; kind?: WikiTrustTier; title: string; url?: string; quote?: string }>;
  status?: 'draft' | 'in_review';
}

export function createDraftVersion(
  pageId: string,
  input: WikiVersionDraftInput
): { version: number; quality: { ok: boolean; issues: string[] } } {
  const db = getDb();
  ensureLegacyVersion(pageId);
  const next = maxVersion(pageId) + 1;
  const sections = normalizeSections(input.sections);
  const sources = normalizeSources(input.sources);
  const now = new Date().toISOString();
  const quality = validateWikiVersionDraft({ title: input.title, summary: input.summary, sections, sources });
  db.prepare(
    `INSERT INTO wiki_page_versions
     (id, page_id, version, title, category, summary, sections_json, related_json, sources_json, status, content_hash, created_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `v:${pageId}:${next}`,
    pageId,
    next,
    input.title.trim().slice(0, 120),
    input.category.trim().slice(0, 60),
    input.summary.trim(),
    JSON.stringify(sections),
    JSON.stringify(input.relatedQuestions ?? []),
    JSON.stringify(sources),
    input.status === 'in_review' ? 'in_review' : 'draft',
    hashContent({ title: input.title, summary: input.summary, sections, sources }),
    now
  );
  return { version: next, quality };
}

function syncWikiDocumentFromVersion(v: ReturnType<typeof rowToVersion>): void {
  const page = getWikiPage(v.pageId);
  upsertWikiPage(
    {
      slug: v.pageId,
      title: v.title,
      category: v.category,
      summary: v.summary,
      sections: v.sections.map((s) => ({ heading: s.heading, body: s.body })),
      relatedQuestions: v.relatedQuestions,
      sourceRefs: v.sources.map((s) => ({ docId: s.sourceId, question: s.title, answer: s.quote ?? '' })),
      status: 'published',
      model: page?.model ?? '',
      promptHash: v.contentHash,
      updatedAt: new Date().toISOString()
    },
    null
  );
}

/** 状态推进：发布记录审核人并同步 wiki_documents；下架标 deprecated 并可能归档投影。 */
export function transitionWikiVersion(
  pageId: string,
  version: number,
  nextStatus: 'in_review' | 'published' | 'deprecated',
  reviewerId?: string,
  opts?: { publishScope?: string; expiresAt?: string }
): ReturnType<typeof rowToVersion> | null {
  const db = getDb();
  const target = getWikiVersion(pageId, version);
  if (!target) return null;
  const now = new Date().toISOString();

  if (nextStatus === 'published') {
    if (target.status !== 'draft' && target.status !== 'in_review') return target;
    const hadPublished = Boolean(
      db.prepare("SELECT 1 AS x FROM wiki_page_versions WHERE page_id = ? AND status = 'published' AND version != ? LIMIT 1")
        .get(pageId, version)
    );
    db.prepare(
      `UPDATE wiki_page_versions SET status = 'published', reviewer_id = ?, reviewed_at = ?, published_at = ?,
       publish_scope = COALESCE(?, publish_scope), expires_at = COALESCE(?, expires_at) WHERE page_id = ? AND version = ?`
    ).run(reviewerId ?? 'admin', now, now, opts?.publishScope ?? null, opts?.expiresAt ?? null, pageId, version);
    const updated = getWikiVersion(pageId, version)!;
    syncWikiDocumentFromVersion(updated);
    if (hadPublished) {
      try {
        markWikiCitations(pageId, 'updated');
      } catch {
        /* citation 标记尽力而为 */
      }
    }
    return updated;
  }

  if (nextStatus === 'deprecated') {
    db.prepare("UPDATE wiki_page_versions SET status = 'deprecated' WHERE page_id = ? AND version = ?").run(pageId, version);
    const stillPublished = db
      .prepare("SELECT 1 AS x FROM wiki_page_versions WHERE page_id = ? AND status = 'published' LIMIT 1")
      .get(pageId);
    if (!stillPublished) {
      updateWikiStatus(pageId, 'archived');
      try {
        markWikiCitations(pageId, 'deprecated');
      } catch {
        /* citation 标记尽力而为 */
      }
    }
    return getWikiVersion(pageId, version);
  }

  // in_review
  if (target.status !== 'draft') return target;
  db.prepare("UPDATE wiki_page_versions SET status = 'in_review' WHERE page_id = ? AND version = ?").run(pageId, version);
  return getWikiVersion(pageId, version);
}

/** 回滚 = 复制目标版本内容生成 max+1 新版本并发布（历史版本不动）。 */
export function rollbackWikiVersion(
  pageId: string,
  targetVersion: number,
  reviewerId: string
): { version: number; quality: { ok: boolean; issues: string[] } } | null {
  const target = getWikiVersion(pageId, targetVersion);
  if (!target) return null;
  const created = createDraftVersion(pageId, {
    title: target.title,
    category: target.category,
    summary: target.summary,
    sections: target.sections,
    relatedQuestions: target.relatedQuestions,
    sources: target.sources
  });
  transitionWikiVersion(pageId, created.version, 'published', reviewerId);
  return created;
}

// ---- 学生反馈 ----

interface FeedbackRow {
  id: string;
  page_id: string;
  version: number;
  user_id: string;
  helpful: number;
  comment: string;
  status: string;
  created_at: string;
}

function rowToFeedback(row: FeedbackRow) {
  return {
    id: row.id,
    pageId: row.page_id,
    version: row.version,
    userId: row.user_id,
    helpful: row.helpful !== 0,
    comment: row.comment,
    status: row.status,
    createdAt: row.created_at
  };
}

export function submitWikiFeedback(pageId: string, version: number, userId: string, helpful: boolean, comment?: string): { id: string } {
  const id = `wf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  getDb()
    .prepare('INSERT INTO wiki_feedback(id, page_id, version, user_id, helpful, comment, status, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, pageId, version, userId, helpful ? 1 : 0, (comment ?? '').slice(0, 500), 'open', new Date().toISOString());
  return { id };
}

export function listWikiFeedback(status?: string) {
  const db = getDb();
  const rows = (
    status
      ? db.prepare('SELECT * FROM wiki_feedback WHERE status = ? ORDER BY created_at DESC').all(status)
      : db.prepare('SELECT * FROM wiki_feedback ORDER BY created_at DESC').all()
  ) as FeedbackRow[];
  return rows.map(rowToFeedback);
}

export function resolveWikiFeedback(id: string): boolean {
  const result = getDb().prepare("UPDATE wiki_feedback SET status = 'resolved' WHERE id = ?").run(id);
  return result.changes > 0;
}

// ---- 审核队列 ----

export function getWikiAdminReviewQueue() {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM wiki_page_versions ORDER BY page_id, version DESC').all() as VersionRow[];
  const now = Date.now();
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  const pending = rows
    .map(rowToVersion)
    .filter((v) => {
      if (v.status === 'draft' || v.status === 'in_review') return true;
      if (v.status === 'published' && v.expiresAt) {
        const expiry = Date.parse(v.expiresAt);
        return Number.isFinite(expiry) && expiry - now < WEEK_MS;
      }
      return false;
    })
    .map((v) => ({
      pageId: v.pageId,
      version: v.version,
      title: v.title,
      status: v.status,
      publishScope: v.publishScope,
      expiresAt: v.expiresAt,
      expired: Boolean(v.expiresAt && Date.parse(v.expiresAt) < now),
      sourceCount: v.sources.length,
      createdAt: v.createdAt
    }));
  const publishedRows = rows.filter((r) => r.status === 'published');
  const covered = publishedRows.filter((r) => parseJson<unknown[]>(r.sources_json, []).length >= 1).length;
  const openFeedback = (db.prepare("SELECT COUNT(*) AS c FROM wiki_feedback WHERE status = 'open'").get() as { c: number }).c;
  return {
    pending,
    sourceCoverage: {
      published: publishedRows.length,
      withSources: covered,
      ratio: publishedRows.length ? covered / publishedRows.length : 1
    },
    openFeedback
  };
}
