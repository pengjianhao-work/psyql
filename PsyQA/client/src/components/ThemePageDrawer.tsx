import React, { useState } from 'react';
import {
  confirmNarrative,
  confirmStudentThemePage,
  createStudentFact,
  deleteStudentThemePage,
  fetchNarrativeVersions,
  generateNarrative,
  hideNarrative,
  hideStudentThemePage,
  MemoryCenterThemePage,
  NarrativeVersion,
  patchStudentThemePage,
  projectStudentThemePages,
  rollbackNarrative
} from '../api';

const NARRATIVE_STATUS_LABEL: Record<NarrativeVersion['status'], string> = {
  draft: '待你确认',
  confirmed: '已确认',
  hidden: '已隐藏'
};

/** 叙事阅读块：LLM 把事实/事件消化成连贯叙事；只展示不进 AI 回答，用户本人确认。 */
const NarrativeBlock: React.FC<{
  userId: string;
  pageId: string;
  busy: boolean;
  run: (action: () => Promise<unknown>, errorMessage: string) => Promise<void>;
}> = ({ userId, pageId, busy, run }) => {
  const [versions, setVersions] = useState<NarrativeVersion[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [expandedSection, setExpandedSection] = useState<number | null>(null);
  const [generating, setGenerating] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const { versions: list } = await fetchNarrativeVersions(userId, pageId);
      setVersions(list);
      const display = list.find((v) => v.status === 'confirmed') ?? list.find((v) => v.status === 'draft') ?? null;
      setSelectedVersion(display ? display.version : null);
    } catch {
      setVersions([]);
    } finally {
      setLoading(false);
    }
  };

  if (versions === null && !loading) {
    void load();
    return <p className="memory-center-caption">正在读取记忆叙事…</p>;
  }
  if (loading || versions === null) return <p className="memory-center-caption">正在读取记忆叙事…</p>;

  const visible = versions.filter((v) => v.status !== 'hidden');
  const current = visible.find((v) => v.version === selectedVersion) ?? visible[0] ?? null;

  const generate = async () => {
    setGenerating(true);
    try {
      await generateNarrative(userId, pageId);
      await load();
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="narrative-block">
      <div className="timeline-card-meta">
        <span className="memory-center-caption">记忆叙事由 AI 根据你的事实与事件整理，仅用于阅读，不进入 AI 回答。</span>
      </div>
      {!current && (
        <span className="fact-correction-meta">
          <span className="memory-center-caption">还没有叙事版本。</span>
          <button type="button" className="memory-inline-button primary" disabled={busy || generating}
            onClick={() => void run(generate, '生成失败，请重试。')}>
            {generating ? '生成中…' : '生成记忆叙事'}
          </button>
        </span>
      )}
      {current && (
        <>
          <div className="fact-card-top">
            <span className="fact-card-badges">
              <i>v{current.version}</i>
              <em className="fact-unconfirmed-tag">{NARRATIVE_STATUS_LABEL[current.status]}</em>
              {current.stale && <em className="fact-unconfirmed-tag narrative-stale-tag">来源有变化</em>}
            </span>
            <span className="fact-card-text theme-page-title">{current.title}</span>
          </div>
          {current.stale && (
            <p className="memory-center-caption">引用的记忆有修改或删除，建议重新生成以保持准确。</p>
          )}
          {current.sections.map((section, index) => (
            <div key={`${current.id}-${index}`} className="narrative-section">
              <button type="button" className="narrative-section-head" aria-expanded={expandedSection === index}
                onClick={() => setExpandedSection(expandedSection === index ? null : index)}>
                <strong>{section.heading}</strong>
                <span className="memory-center-caption">来源 {section.sourceRefs.length} 条{expandedSection === index ? ' · 收起' : ''}</span>
              </button>
              <p className="timeline-card-summary">{section.body}</p>
              {expandedSection === index && (
                <p className="memory-center-caption narrative-refs">引用：{section.sourceRefs.join('、')}</p>
              )}
            </div>
          ))}
          <span className="fact-correction-meta">
            {visible.length > 1 && (
              <select value={current.version} aria-label="选择叙事版本"
                onChange={(event) => setSelectedVersion(Number(event.target.value))}>
                {visible.map((v) => (
                  <option key={v.id} value={v.version}>v{v.version} · {NARRATIVE_STATUS_LABEL[v.status]}</option>
                ))}
              </select>
            )}
            <button type="button" className="memory-inline-button" disabled={busy || generating}
              onClick={() => void run(generate, '生成失败，请重试。')}>
              {generating ? '生成中…' : '重新生成'}
            </button>
            {current.status === 'draft' && (
              <button type="button" className="memory-inline-button primary" disabled={busy}
                onClick={() => void run(async () => { await confirmNarrative(userId, current.id); await load(); }, '确认失败，请重试。')}>确认这版</button>
            )}
            {current.status !== 'hidden' && visible.length > 0 && (
              <button type="button" className="memory-inline-button" disabled={busy}
                onClick={() => void run(async () => { await hideNarrative(userId, current.id); await load(); }, '隐藏失败，请重试。')}>隐藏</button>
            )}
            {visible.length > 1 && current.version !== visible[visible.length - 1].version && (
              <button type="button" className="memory-inline-button" disabled={busy}
                onClick={() => void run(async () => { await rollbackNarrative(userId, pageId, current.version); await load(); }, '回滚失败，请重试。')}>以此版为准重新生成草稿</button>
            )}
          </span>
        </>
      )}
    </div>
  );
};

const KIND_LABEL: Record<MemoryCenterThemePage['kind'], string> = {
  theme: '主题',
  person: '人物',
  period: '阶段'
};

const STATUS_LABEL: Record<MemoryCenterThemePage['status'], string> = {
  draft: '草稿',
  confirmed: '已确认',
  hidden: '已隐藏'
};

const PageCard: React.FC<{
  userId: string;
  page: MemoryCenterThemePage;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onChanged: () => void;
  onError: (message: string) => void;
}> = ({ userId, page, busy, setBusy, onChanged, onError }) => {
  const [editing, setEditing] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState(page.displaySummary);
  const [factText, setFactText] = useState('');
  const [addingFact, setAddingFact] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [showNarrative, setShowNarrative] = useState(false);

  const run = async (action: () => Promise<unknown>, errorMessage: string) => {
    setBusy(true);
    try {
      await action();
      onChanged();
    } catch {
      onError(errorMessage);
    } finally {
      setBusy(false);
    }
  };

  const sensitive = page.sensitivity === 'sensitive';

  return (
    <div className={`memory-layer-card theme-page-card${sensitive ? ' is-sensitive' : ''}`}>
      <div className="fact-card-top">
        <span className="fact-card-badges">
          <i>{KIND_LABEL[page.kind]}页</i>
          <em className="fact-unconfirmed-tag">{STATUS_LABEL[page.status]}</em>
        </span>
        <span className="fact-card-text theme-page-title">{page.title}</span>
      </div>
      {sensitive ? (
        <p className="memory-center-caption">敏感主题页，摘要已遮罩。</p>
      ) : editing ? (
        <span className="fact-correction-editor">
          <textarea rows={3} value={summaryDraft} maxLength={500} onChange={(event) => setSummaryDraft(event.target.value)} aria-label="展示摘要" />
          <span className="fact-correction-meta">
            <span>{summaryDraft.trim().length} / 500</span>
            <button type="button" className="memory-inline-button" disabled={busy}
              onClick={() => {
                setEditing(false);
                void run(() => patchStudentThemePage(userId, page.id, { displaySummary: summaryDraft.trim() }), '保存摘要失败，请重试。');
              }}>保存摘要</button>
            <button type="button" className="memory-inline-button" disabled={busy} onClick={() => setEditing(false)}>取消</button>
          </span>
        </span>
      ) : (
        <p className="timeline-card-summary">{page.displaySummary || '（还没有展示摘要）'}</p>
      )}
      <div className="timeline-card-meta">
        <span className="memory-center-caption">关联事件 {page.eventRefs.length} · 事实 {page.factRefs.length}</span>
      </div>
      {addingFact && (
        <span className="fact-correction-editor">
          <textarea rows={2} value={factText} maxLength={500} placeholder="添加为事实的内容（4–500 字）" aria-label="事实内容"
            onChange={(event) => setFactText(event.target.value)} />
          <span className="fact-correction-meta">
            <span>{factText.trim().length} / 500</span>
            <button type="button" className="memory-inline-button" disabled={busy || factText.trim().length < 4}
              onClick={() => {
                setAddingFact(false);
                setFactText('');
                void run(() => createStudentFact(userId, { fact: factText.trim(), category: 'other', sourceRefs: [`theme:${page.id}`] }), '添加为事实失败，请重试。');
              }}>确认添加</button>
            <button type="button" className="memory-inline-button" disabled={busy} onClick={() => setAddingFact(false)}>取消</button>
          </span>
        </span>
      )}
      {confirmingDelete ? (
        <div className="timeline-delete-confirm">
          <span>删除主题页不会删除任何事实或事件，确定删除？</span>
          <button type="button" className="memory-inline-button danger-soft" disabled={busy}
            onClick={() => {
              setConfirmingDelete(false);
              void run(() => deleteStudentThemePage(userId, page.id), '删除失败，请重试。');
            }}>确认删除主题页</button>
          <button type="button" className="memory-inline-button" disabled={busy} onClick={() => setConfirmingDelete(false)}>取消</button>
        </div>
      ) : (
        <div className="fact-card-actions">
          {page.status !== 'confirmed' && (
            <button type="button" className="memory-inline-button primary" disabled={busy}
              onClick={() => void run(() => confirmStudentThemePage(userId, page.id), '确认失败，请重试。')}>确认</button>
          )}
          {page.status !== 'hidden' && (
            <button type="button" className="memory-inline-button" disabled={busy}
              onClick={() => void run(() => hideStudentThemePage(userId, page.id), '隐藏失败，请重试。')}>隐藏</button>
          )}
          <button type="button" className="memory-inline-button" disabled={busy || sensitive} onClick={() => { setSummaryDraft(page.displaySummary); setEditing(true); }}>编辑展示摘要</button>
          <button type="button" className="memory-inline-button" disabled={busy} onClick={() => setAddingFact(true)}>添加为事实</button>
          <button type="button" className="memory-inline-button" disabled={busy || sensitive} aria-expanded={showNarrative}
            onClick={() => setShowNarrative(!showNarrative)}>{showNarrative ? '收起叙事' : '记忆叙事'}</button>
          <button type="button" className="memory-inline-button danger-soft" disabled={busy} onClick={() => setConfirmingDelete(true)}>删除主题页</button>
        </div>
      )}
      {showNarrative && !sensitive && (
        <NarrativeBlock userId={userId} pageId={page.id} busy={busy} run={run} />
      )}
    </div>
  );
};

interface Props {
  userId: string;
  pages: MemoryCenterThemePage[];
  paused: boolean;
  onChanged: (message?: string) => void;
  onError: (message: string) => void;
  query?: string;
  filter?: string;
}

/** 层内匹配：敏感主题页不泄漏摘要，仅按「敏感」字样匹配。 */
function pageMatches(page: MemoryCenterThemePage, query: string): boolean {
  if (!query) return true;
  if (page.sensitivity === 'sensitive') return '敏感'.includes(query) || query.includes('敏感');
  return `${page.title} ${page.displaySummary}`.toLowerCase().includes(query);
}

/** M4 个人记忆册主题页：仅用于整理阅读，不直接进入 AI 回答。 */
export const ThemePageSection: React.FC<Props> = ({ userId, pages, paused, onChanged, onError, query }) => {
  const [busy, setBusy] = useState(false);
  const q = (query ?? '').trim().toLowerCase();
  const visible = pages.filter((p) => p.status !== 'hidden' && pageMatches(p, q));

  const reproj = async () => {
    setBusy(true);
    try {
      await projectStudentThemePages(userId);
      onChanged('已根据现有事实与事件重新整理投影。');
    } catch {
      onError('重新整理失败，请重试。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="theme-page-section">
      <div className="memory-list-heading">
        <span className="memory-heading-dot memory-heading-dot--memory" />
        <h3>主题页</h3>
        <em>{visible.length} 页</em>
        <button type="button" className="memory-inline-button" disabled={busy || paused} onClick={() => void reproj()}>重新整理投影</button>
      </div>
      <p className="memory-center-caption">主题页仅用于整理阅读，不直接进入 AI 回答；删除主题页不会删除事实或事件。</p>
      {!visible.length && (
        <div className="memory-empty">
          <strong>{q ? '没有匹配的记录，换个关键词或筛选试试' : paused ? '已暂停新增写入' : '还没有主题页'}</strong>
          <p>{q ? '' : paused ? '只阻止新增写入，已有记忆仍可查看。' : '有了一些事实和事件后，可以点「重新整理投影」自动生成草稿页。'}</p>
        </div>
      )}
      <div className="memory-layer-cards">
        {visible.map((page) => (
          <PageCard key={page.id} userId={userId} page={page} busy={busy} setBusy={setBusy}
            onChanged={() => onChanged()} onError={onError} />
        ))}
      </div>
    </section>
  );
};
