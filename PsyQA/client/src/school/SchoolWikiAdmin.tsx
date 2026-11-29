import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchWikiPages,
  fetchWikiPage,
  updateWikiStatus,
  rebuildWiki,
  getErrorMessage,
  WikiBuildState,
  WikiListResponse,
  WikiPageDetail,
  WikiStatus,
  fetchAdminWikiReviewQueue,
  fetchAdminWikiVersions,
  createAdminWikiDraft,
  transitionAdminWikiVersion,
  rollbackAdminWikiVersion,
  fetchAdminWikiFeedback,
  resolveAdminWikiFeedback,
  WikiReviewQueue,
  WikiVersionEntry,
  WikiFeedbackEntry
} from '../api';
import './school-wiki.css';

const VERSION_STATUS_LABEL: Record<WikiVersionEntry['status'], string> = {
  draft: '草稿',
  in_review: '待审核',
  published: '已发布',
  deprecated: '已下架'
};

const TRUST_TIER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'professional', label: '专业来源' },
  { value: 'institutional', label: '校内心理中心' },
  { value: 'editorial', label: '内容团队整理' },
  { value: 'peer_material', label: '内容素材' }
];

/** 待审核队列与健康概览 */
const WikiReviewQueueCard: React.FC<{ onOpenVersion: (slug: string) => void; onChanged: () => void }> = ({ onOpenVersion, onChanged }) => {
  const [queue, setQueue] = useState<WikiReviewQueue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setQueue(await fetchAdminWikiReviewQueue());
      setError(null);
    } catch (e) {
      setError(getErrorMessage(e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const act = async (slug: string, version: number, status: 'published' | 'deprecated') => {
    setBusy(true);
    try {
      await transitionAdminWikiVersion(slug, version, { status });
      await load();
      onChanged();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!queue) return error ? <p className="school-error-inline">{error}</p> : null;
  const coverage = Math.round(queue.sourceCoverage.ratio * 100);
  return (
    <section className="school-card school-wiki-review-queue">
      <h3>待审核队列与健康概览</h3>
      <p className="muted">
        已发布 {queue.sourceCoverage.published} 页 · 来源覆盖率 {coverage}%（{queue.sourceCoverage.withSources}/{queue.sourceCoverage.published}） · 待处理反馈 {queue.openFeedback} 条
      </p>
      {!queue.pending.length && <p className="muted">没有待审核、草稿或即将过期的版本。</p>}
      {queue.pending.length > 0 && (
        <ul className="school-wiki-pending-list">
          {queue.pending.map((item) => (
            <li key={`${item.pageId}@${item.version}`}>
              <span className="school-kb-tags">
                <span className={'wiki-status wiki-status-' + (item.status === 'in_review' ? 'draft' : item.status)}>
                  {item.status === 'in_review' ? '待审核' : item.status === 'draft' ? '草稿' : item.expired ? '已过期' : '即将过期'}
                </span>
                {item.expiresAt && <span className="group-tag">过期 {item.expiresAt.slice(0, 10)}</span>}
                {item.publishScope && <span className="group-tag">{item.publishScope}</span>}
              </span>
              <strong>{item.title}</strong>
              <span className="muted"> {item.pageId} · v{item.version} · 来源 {item.sourceCount} 条</span>
              <span className="school-wiki-pending-actions">
                <button type="button" className="school-btn-secondary small" disabled={busy}
                  onClick={() => void act(item.pageId, item.version, 'published')}>通过发布</button>
                <button type="button" className="school-btn-secondary small" disabled={busy}
                  onClick={() => void act(item.pageId, item.version, 'deprecated')}>下架</button>
                <button type="button" className="school-btn-secondary small" onClick={() => onOpenVersion(item.pageId)}>打开版本</button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

/** 字段级版本对比：标题/摘要/章节增删改 */
function diffVersions(a: WikiVersionEntry, b: WikiVersionEntry): Array<{ field: string; before: string; after: string }> {
  const rows: Array<{ field: string; before: string; after: string }> = [];
  if (a.title !== b.title) rows.push({ field: '标题', before: a.title, after: b.title });
  if (a.summary !== b.summary) rows.push({ field: '摘要', before: a.summary, after: b.summary });
  const aMap = new Map(a.sections.map((s) => [s.heading, s.body]));
  const bMap = new Map(b.sections.map((s) => [s.heading, s.body]));
  Array.from(bMap.keys()).forEach((heading) => {
    if (!aMap.has(heading)) rows.push({ field: `章节「${heading}」新增`, before: '（无）', after: bMap.get(heading) ?? '' });
    else if (aMap.get(heading) !== bMap.get(heading)) rows.push({ field: `章节「${heading}」修改`, before: aMap.get(heading) ?? '', after: bMap.get(heading) ?? '' });
  });
  Array.from(aMap.keys()).forEach((heading) => {
    if (!bMap.has(heading)) rows.push({ field: `章节「${heading}」删除`, before: aMap.get(heading) ?? '', after: '（无）' });
  });
  return rows;
}

/** 文章详情内的版本管理区 */
const WikiVersionPanel: React.FC<{ slug: string; onChanged: () => void }> = ({ slug, onChanged }) => {
  const [versions, setVersions] = useState<WikiVersionEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState({ title: '', summary: '', sections: '', publishScope: 'school', expiresAt: '', trustTier: 'peer_material' });
  const [qualityIssues, setQualityIssues] = useState<string[]>([]);
  const [diffPair, setDiffPair] = useState<[number, number] | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await fetchAdminWikiVersions(slug);
      setVersions(result.versions);
      setError(null);
    } catch (e) {
      setError(getErrorMessage(e));
    }
  }, [slug]);

  useEffect(() => { void load(); }, [load]);

  const run = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await action();
      setMsg(message);
      await load();
      onChanged();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const submitDraft = async () => {
    if (!draft.title.trim()) return;
    const sections = draft.sections.split(/\n{2,}/).map((block) => {
      const lines = block.split('\n');
      return { heading: (lines[0] || '').trim() || '未命名章节', body: lines.slice(1).join('\n').trim() || lines[0] || '' };
    }).filter((s) => s.body.trim());
    await run(async () => {
      const result = await createAdminWikiDraft(slug, {
        title: draft.title.trim(),
        summary: draft.summary.trim(),
        sections,
        sources: [{ sourceId: `manual-${Date.now()}`, kind: draft.trustTier, title: `${draft.title.trim()} 编辑来源` }]
      });
      setQualityIssues(result.quality.issues);
      if (!result.quality.issues.length) setCreating(false);
    }, '草稿版本已创建。');
  };

  return (
    <section className="school-wiki-versions">
      <h4>版本管理（历史版本不可变）</h4>
      {error && <p className="school-error-inline">{error}</p>}
      {msg && <p className="agent-profile-success">{msg}</p>}
      <button type="button" className="school-btn-secondary small" onClick={() => setCreating((v) => !v)}>
        {creating ? '收起新建' : '新建草稿版本'}
      </button>
      {creating && (
        <div className="school-wiki-draft-form">
          <input type="text" value={draft.title} placeholder="标题" onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          <input type="text" value={draft.summary} placeholder="摘要" onChange={(e) => setDraft({ ...draft, summary: e.target.value })} />
          <textarea rows={6} value={draft.sections} placeholder={'章节格式：\n第一行是章节标题\n后续行是正文\n\n空行分隔多个章节（需包含「什么时候该求助」段落）'} onChange={(e) => setDraft({ ...draft, sections: e.target.value })} />
          <div className="school-wiki-draft-meta">
            <label>发布范围
              <select value={draft.publishScope} onChange={(e) => setDraft({ ...draft, publishScope: e.target.value })}>
                <option value="school">全校</option>
                <option value="internal">仅内部</option>
              </select>
            </label>
            <label>过期日期
              <input type="date" value={draft.expiresAt} onChange={(e) => setDraft({ ...draft, expiresAt: e.target.value })} />
            </label>
            <label>来源分级
              <select value={draft.trustTier} onChange={(e) => setDraft({ ...draft, trustTier: e.target.value })}>
                {TRUST_TIER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
            <button type="button" className="save-care-btn" disabled={busy || !draft.title.trim()} onClick={() => void submitDraft()}>创建草稿</button>
          </div>
          {qualityIssues.length > 0 && (
            <ul className="school-wiki-quality-issues">
              {qualityIssues.map((issue, index) => <li key={index}>{issue}</li>)}
            </ul>
          )}
        </div>
      )}
      <ul className="school-wiki-version-list">
        {versions.map((v) => (
          <li key={v.version}>
            <span className="school-kb-tags">
              <span className="group-tag">v{v.version}</span>
              <span className={'wiki-status wiki-status-' + (v.status === 'deprecated' ? 'archived' : v.status === 'in_review' ? 'draft' : v.status)}>
                {VERSION_STATUS_LABEL[v.status]}
              </span>
              {v.reviewerId && <span className="group-tag">审核 {v.reviewerId === 'legacy_import' ? '存量导入' : v.reviewerId}</span>}
              {v.publishScope && <span className="group-tag">{v.publishScope}</span>}
              {v.expiresAt && <span className="group-tag">过期 {v.expiresAt.slice(0, 10)}</span>}
              <span className="group-tag">来源 {v.sources.length}</span>
            </span>
            <span className="school-wiki-version-actions">
              {(v.status === 'draft' || v.status === 'in_review') && (
                <>
                  {v.status === 'draft' && (
                    <button type="button" className="school-btn-secondary small" disabled={busy}
                      onClick={() => void run(() => transitionAdminWikiVersion(slug, v.version, { status: 'in_review' }), `v${v.version} 已送审。`)}>送审</button>
                  )}
                  <button type="button" className="school-btn-secondary small" disabled={busy}
                    onClick={() => void run(() => transitionAdminWikiVersion(slug, v.version, { status: 'published' }), `v${v.version} 已发布。`)}>审核发布</button>
                </>
              )}
              {v.status === 'published' && (
                <button type="button" className="school-btn-secondary small" disabled={busy}
                  onClick={() => void run(() => transitionAdminWikiVersion(slug, v.version, { status: 'deprecated' }), `v${v.version} 已下架。`)}>下架</button>
              )}
              <button type="button" className="school-btn-secondary small" disabled={busy}
                onClick={() => void run(() => rollbackAdminWikiVersion(slug, v.version), `已按 v${v.version} 回滚生成新版本。`)}>回滚到此版</button>
              <label className="school-wiki-diff-check">
                <input type="checkbox"
                  checked={diffPair?.includes(v.version) ?? false}
                  onChange={(e) => {
                    if (!e.target.checked) { setDiffPair(null); return; }
                    setDiffPair((prev) => {
                      if (!prev) return [v.version, v.version];
                      return [prev[1], v.version];
                    });
                  }} />
                对比
              </label>
            </span>
          </li>
        ))}
        {!versions.length && <li className="muted">还没有版本记录。</li>}
      </ul>
      {diffPair && diffPair[0] !== diffPair[1] && (() => {
        const a = versions.find((v) => v.version === diffPair[0]);
        const b = versions.find((v) => v.version === diffPair[1]);
        if (!a || !b) return null;
        const rows = diffVersions(a, b);
        return (
          <div className="school-wiki-diff">
            <h5>v{diffPair[0]} → v{diffPair[1]} 字段对比</h5>
            {!rows.length && <p className="muted">两个版本内容一致。</p>}
            {rows.map((row, index) => (
              <div key={index} className="school-wiki-diff-row">
                <strong>{row.field}</strong>
                <div className="school-wiki-diff-cols">
                  <p><em>前：</em>{row.before.slice(0, 200)}</p>
                  <p><em>后：</em>{row.after.slice(0, 200)}</p>
                </div>
              </div>
            ))}
          </div>
        );
      })()}
    </section>
  );
};

/** 学生反馈队列 */
const WikiFeedbackCard: React.FC = () => {
  const [items, setItems] = useState<WikiFeedbackEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await fetchAdminWikiFeedback();
      setItems(result.feedback);
      setError(null);
    } catch (e) {
      setError(getErrorMessage(e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const resolve = async (id: string) => {
    setBusy(true);
    try {
      await resolveAdminWikiFeedback(id);
      await load();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const open = items.filter((item) => item.status === 'open');
  return (
    <section className="school-card school-wiki-feedback">
      <h3>学生反馈队列（{open.length} 条待处理）</h3>
      {error && <p className="school-error-inline">{error}</p>}
      {!open.length && <p className="muted">暂时没有待处理的学生反馈。</p>}
      {open.length > 0 && (
        <ul className="school-wiki-feedback-list">
          {open.map((item) => (
            <li key={item.id}>
              <span className="school-kb-tags">
                <span className="group-tag">{item.helpful ? '有帮助' : '有错误'}</span>
                <span className="group-tag">{item.pageId} · v{item.version}</span>
                <span className="group-tag">{item.createdAt.slice(0, 10)}</span>
              </span>
              {item.comment && <p>{item.comment}</p>}
              <button type="button" className="school-btn-secondary small" disabled={busy} onClick={() => void resolve(item.id)}>标记已处理</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

const CATEGORY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: '全部分类' },
  { value: 'academic_stress', label: '学业压力' },
  { value: 'emotion_regulation', label: '情绪调节' },
  { value: 'interpersonal', label: '人际关系' },
  { value: 'family_relationship', label: '家庭关系' },
  { value: 'romantic_relationship', label: '恋爱关系' },
  { value: 'career_future', label: '职业未来' },
  { value: 'self_identity', label: '自我认同' },
  { value: 'body_image', label: '身体意象' },
  { value: 'addiction', label: '成瘾问题' },
  { value: 'trauma', label: '创伤经历' }
];

const STATUS_LABEL: Record<WikiStatus, string> = {
  published: '已发布',
  draft: '草稿',
  archived: '已归档'
};

function categoryLabel(value: string): string {
  return CATEGORY_OPTIONS.find((item) => item.value === value)?.label || value;
}

export const SchoolWikiAdmin: React.FC = () => {
  const [data, setData] = useState<WikiListResponse | null>(null);
  const [category, setCategory] = useState('all');
  const [status, setStatus] = useState<'all' | WikiStatus>('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [detail, setDetail] = useState<WikiPageDetail | null>(null);
  const [rebuildCategory, setRebuildCategory] = useState('all');
  const [rebuildCount, setRebuildCount] = useState(8);
  const [rebuildStarting, setRebuildStarting] = useState(false);
  const [build, setBuild] = useState<WikiBuildState | null>(null);
  const pollRef = useRef<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchWikiPages({
        category,
        status,
        q: query || undefined,
        page
      });
      setData(result);
      setBuild(result.build);
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [category, status, query, page]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!build?.running) {
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
      return;
    }
    if (pollRef.current) return;
    pollRef.current = window.setInterval(() => {
      void load();
    }, 4000);
    return () => {
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [build?.running, load]);

  const openDetail = async (slug: string) => {
    setError(null);
    try {
      setDetail(await fetchWikiPage(slug));
    } catch (e) {
      setError(getErrorMessage(e));
    }
  };

  const changeStatus = async (slug: string, next: WikiStatus) => {
    setError(null);
    try {
      await updateWikiStatus(slug, next);
      setMsg('已把「' + slug + '」设为' + STATUS_LABEL[next]);
      await load();
      await openDetail(slug);
    } catch (e) {
      setError(getErrorMessage(e));
    }
  };

  const startRebuild = async () => {
    setRebuildStarting(true);
    setMsg(null);
    setError(null);
    try {
      const state = await rebuildWiki({ category: rebuildCategory, perCategory: rebuildCount });
      setBuild(state);
      setMsg('重建任务已在后台启动，列表会自动刷新。');
      await load();
    } catch (e) {
      setError(getErrorMessage(e));
    } finally {
      setRebuildStarting(false);
    }
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const running = Boolean(build?.running);

  return (
    <div className="school-wiki-admin">
      <div className="school-page-head">
        <h2>LLM Wiki 知识层</h2>
        {data && (
          <p className="muted school-page-sub">
            共 {data.totals.total} 页 · 已发布 {data.totals.published} · 草稿 {data.totals.draft} · 归档{' '}
            {data.totals.archived}
          </p>
        )}
      </div>

      <section className="school-card school-wiki-build">
        <h3>离线重建</h3>
        <p className="muted school-wiki-build-hint">
          按分类选种子、取真实知识库来源、用 72B 生成结构化页面，校验通过才发布；重建在后台子进程执行，不阻塞问答，也不会改动 mental_dataset。
        </p>
        <div className="school-wiki-build-form">
          <select
            value={rebuildCategory}
            onChange={(e) => setRebuildCategory(e.target.value)}
            disabled={running}
          >
            {CATEGORY_OPTIONS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          <label className="school-wiki-build-count">
            每类页数
            <input
              type="number"
              min={1}
              max={20}
              value={rebuildCount}
              onChange={(e) => setRebuildCount(Math.min(20, Math.max(1, Number(e.target.value) || 1)))}
              disabled={running}
            />
          </label>
          <button
            type="button"
            className="save-care-btn"
            disabled={running || rebuildStarting}
            onClick={() => void startRebuild()}
          >
            {running ? '重建中…' : rebuildStarting ? '启动中…' : '开始重建'}
          </button>
        </div>
        <p className="muted school-wiki-build-status">
          最近状态：{running ? '执行中' : build?.ok === true ? '成功' : build?.ok === false ? '失败' : '未运行'}
          {build?.summary ? ' · ' + build.summary : ''}
          {build?.finishedAt ? ' · ' + build.finishedAt : ''}
        </p>
      </section>

      <WikiReviewQueueCard onOpenVersion={(slug) => void openDetail(slug)} onChanged={() => void load()} />
      <WikiFeedbackCard />

      <div className="school-toolbar">
        <select
          value={category}
          onChange={(e) => {
            setCategory(e.target.value);
            setPage(1);
          }}
        >
          {CATEGORY_OPTIONS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as 'all' | WikiStatus);
            setPage(1);
          }}
        >
          <option value="all">全部状态</option>
          <option value="published">已发布</option>
          <option value="draft">草稿</option>
          <option value="archived">已归档</option>
        </select>
        <input
          type="search"
          placeholder="搜索标题/摘要…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void load()}
        />
        <button type="button" className="save-care-btn" onClick={() => void load()}>
          搜索
        </button>
      </div>

      {msg && <p className="agent-profile-success">{msg}</p>}
      {error && <p className="school-error-inline">{error}</p>}

      <div className="school-wiki-layout">
        <div className="school-wiki-list-wrap">
          {loading ? (
            <p className="muted">加载中…</p>
          ) : (
            <ul className="school-kb-list school-wiki-list">
              {(data?.items || []).map((item) => (
                <li
                  key={item.slug}
                  className={'school-kb-item school-wiki-item' + (detail?.slug === item.slug ? ' is-active' : '')}
                  onClick={() => void openDetail(item.slug)}
                >
                  <div className="school-kb-tags">
                    <span className="group-tag">{categoryLabel(item.category)}</span>
                    <span className={'wiki-status wiki-status-' + item.status}>{STATUS_LABEL[item.status]}</span>
                  </div>
                  <strong>{item.title}</strong>
                  <p>{item.summary}</p>
                  <p className="muted school-wiki-item-meta">
                    来源 {item.sourceCount} 条 · {item.sectionCount} 段 · {item.hasEmbedding ? '已嵌入' : '无嵌入'} ·{' '}
                    {item.updatedAt.slice(0, 10)}
                  </p>
                </li>
              ))}
              {!data?.items.length && <li className="muted">还没有 wiki 页，先点「开始重建」。</li>}
            </ul>
          )}

          {data && totalPages > 1 && (
            <div className="school-kb-pager">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                上一页
              </button>
              <span>
                {page} / {totalPages}（共 {data.total} 页）
              </span>
              <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                下一页
              </button>
            </div>
          )}
        </div>

        <aside className="school-wiki-detail-wrap">
          {!detail ? (
            <p className="muted school-wiki-empty">点击左侧一页查看正文、来源引用和发布状态。</p>
          ) : (
            <div className="school-card school-wiki-detail">
              <h3>{detail.title}</h3>
              <p className="muted school-wiki-detail-summary">{detail.summary}</p>
              <p className="muted school-wiki-detail-meta">
                分类：{categoryLabel(detail.category)} · 模型：{detail.model} · 更新：{detail.updatedAt.slice(0, 10)}
              </p>
              <div className="school-wiki-detail-actions">
                {(['published', 'draft', 'archived'] as WikiStatus[]).map((next) => (
                  <button
                    key={next}
                    type="button"
                    className={'school-btn-secondary small' + (detail.status === next ? ' is-active' : '')}
                    disabled={detail.status === next}
                    onClick={() => void changeStatus(detail.slug, next)}
                  >
                    {STATUS_LABEL[next]}
                  </button>
                ))}
              </div>
              {detail.sections.map((section) => (
                <section key={section.heading} className="school-wiki-section">
                  <h4>{section.heading}</h4>
                  <p>{section.body}</p>
                </section>
              ))}
              {detail.relatedQuestions.length > 0 && (
                <section className="school-wiki-section">
                  <h4>相关追问</h4>
                  <ul>
                    {detail.relatedQuestions.map((question) => (
                      <li key={question}>{question}</li>
                    ))}
                  </ul>
                </section>
              )}
              <section className="school-wiki-sources">
                <h4>来源（{detail.sourceRefs.length} 条真实知识库文档）</h4>
                <ul>
                  {detail.sourceRefs.map((ref) => (
                    <li key={ref.docId}>
                      <code>{ref.docId}</code> {ref.question}
                    </li>
                  ))}
                </ul>
              </section>
              <WikiVersionPanel slug={detail.slug} onChanged={() => { void load(); void openDetail(detail.slug); }} />
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};

export default SchoolWikiAdmin;
