/**
 * 趋势词条存储与查询：trend_terms 表的读写、周滚动、格式化。
 * 数据由 scripts/build-trend-digest.ts 每周生成，这里只负责存取。
 */
import { getDb } from '../../db/database';

export interface TrendTerm {
  id: number;
  term: string;
  kind: 'slang' | 'event' | string;
  explanation: string;
  example: string | null;
  source: string | null;
  week_key: string;
  heat: number;
  status: string;
}

/** ISO 周键，如 2026-W46 */
export function currentWeekKey(date = new Date()): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export interface ExtractedTerm {
  term: string;
  kind?: string;
  explanation?: string;
  example?: string;
  source?: string;
  heat?: number;
}

/** 写入本周词条：同 term+kind 合并更新，其余标记为过期（保留 4 周可回查）。 */
export function saveTrendTerms(terms: ExtractedTerm[], weekKey = currentWeekKey()): number {
  const db = getDb();
  const now = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO trend_terms (term, kind, explanation, example, source, week_key, heat, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
     ON CONFLICT(term, kind) DO UPDATE SET
       explanation = excluded.explanation,
       example = COALESCE(excluded.example, trend_terms.example),
       source = COALESCE(excluded.source, trend_terms.source),
       week_key = excluded.week_key,
       heat = MAX(trend_terms.heat, excluded.heat),
       status = 'active',
       updated_at = excluded.updated_at`
  );
  const tx = db.transaction((items: ExtractedTerm[]) => {
    for (const item of items) {
      const term = String(item.term || '').trim().slice(0, 60);
      if (!term) continue;
      upsert.run(
        term,
        item.kind === 'slang' ? 'slang' : 'event',
        String(item.explanation || '').trim().slice(0, 200),
        item.example ? String(item.example).trim().slice(0, 200) : null,
        item.source ?? null,
        weekKey,
        Math.max(0, Math.round(item.heat ?? 0)),
        now,
        now
      );
    }
    // 4 周没再出现的词条归档，注入和查询只看 active
    const cutoff = new Date(Date.now() - 28 * 86400000).toISOString();
    db.prepare(`UPDATE trend_terms SET status = 'archived' WHERE status = 'active' AND updated_at < ?`).run(cutoff);
  });
  tx(terms);
  return terms.length;
}

/** 当前有效词条：优先本周，按热度排序。 */
export function listActiveTrendTerms(limit = 8): TrendTerm[] {
  const db = getDb();
  const weekKey = currentWeekKey();
  return db
    .prepare(
      `SELECT * FROM trend_terms
       WHERE status = 'active'
       ORDER BY (week_key = ?) DESC, heat DESC, updated_at DESC
       LIMIT ?`
    )
    .all(weekKey, limit) as TrendTerm[];
}

/** prompt 注入用：一行一条，控制在 ~200 字以内。 */
export function formatTrendContext(terms: TrendTerm[]): string {
  if (!terms.length) return '';
  const lines = terms
    .slice(0, 8)
    .map((t) => `· ${t.term}（${t.kind === 'slang' ? '流行语' : '时事'}）：${t.explanation}`)
    .join('\n');
  return `本周校园/网络热点（仅供你理解语境，不要照搬复述）：\n${lines}`;
}

/** Agent 工具 lookup_trend 用：按词/话题模糊匹配。 */
export function lookupTrend(query: string, limit = 5): TrendTerm[] {
  const q = query.trim();
  if (!q) return [];
  const db = getDb();
  const like = `%${q.replace(/[%_]/g, '')}%`;
  return db
    .prepare(
      `SELECT * FROM trend_terms
       WHERE status = 'active' AND (term LIKE ? OR explanation LIKE ?)
       ORDER BY heat DESC, updated_at DESC
       LIMIT ?`
    )
    .all(like, like, limit) as TrendTerm[];
}
