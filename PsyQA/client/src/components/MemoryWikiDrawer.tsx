import React, { useEffect, useRef, useState } from 'react';
import { fetchPublishedWikiPage, MemoryCenterWiki, submitWikiFeedback } from '../api';
import type { WikiPageDetail, WikiTrustTier } from '../types';
import { trapMemoryDialogTab } from './memoryDialogFocus';

const TRUST_TIER_LABEL: Record<WikiTrustTier, string> = {
  professional: '专业来源',
  institutional: '校内心理中心',
  editorial: '内容团队整理',
  peer_material: '内容素材，非专业来源'
};

interface SourceLike {
  docId?: string;
  question?: string;
  answer?: string;
  sourceId?: string;
  kind?: WikiTrustTier;
  title?: string;
  url?: string;
  quote?: string;
}

function sourceTitle(source: SourceLike): string {
  return source.title ?? source.question ?? '来源资料';
}

function sourceQuote(source: SourceLike): string {
  return source.quote ?? source.answer ?? '';
}

function hasHelpSection(detail: WikiPageDetail): boolean {
  return detail.sections.some((section) => section.heading.includes('求助'));
}

/** M5 学生端 Wiki 正文：版本信息 / 来源分级 / 求助段 / 反馈。不做阅读追踪。 */
export const WikiDetailContent: React.FC<{
  detail: WikiPageDetail;
  userId?: string;
  onReloadLatest?: () => void;
}> = ({ detail, userId, onReloadLatest }) => {
  const [feedbackState, setFeedbackState] = useState<'idle' | 'comment' | 'done'>('idle');
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);

  const sendFeedback = async (helpful: boolean, text?: string) => {
    setSending(true);
    try {
      await submitWikiFeedback(detail.slug, { userId, helpful, comment: text, version: detail.version });
      setFeedbackState('done');
    } catch {
      setFeedbackState('done');
    } finally {
      setSending(false);
    }
  };

  const reviewer = detail.reviewerId === 'legacy_import' ? '存量导入，待复核' : detail.reviewerId;
  const sources: SourceLike[] = (detail.sources as SourceLike[] | undefined)?.length
    ? (detail.sources as SourceLike[])
    : (detail.sourceRefs as unknown as SourceLike[]) ?? [];

  return (
    <>
      {(detail.version !== undefined || detail.reviewerId) && (
        <p className="memory-center-caption wiki-version-line">
          {detail.version !== undefined && <>v{detail.version}{detail.latestVersion ? `（最新 v${detail.latestVersion}）` : ''} · </>}
          {reviewer && <>审核：{reviewer}</>}
          {detail.publishedAt && <> · 发布于 {detail.publishedAt.slice(0, 10)}</>}
          {!detail.publishedAt && detail.reviewedAt && <> · 审核于 {detail.reviewedAt.slice(0, 10)}</>}
        </p>
      )}
      {detail.isOutdated && detail.latestVersion !== undefined && detail.version !== detail.latestVersion && (
        <p className="memory-center-notice wiki-outdated-note" role="status">
          参考条目已更新至 v{detail.latestVersion}。
          {onReloadLatest && <button type="button" className="memory-inline-button" onClick={onReloadLatest}>查看最新版</button>}
        </p>
      )}
      {detail.isDeprecated && (
        <p className="memory-center-notice wiki-deprecated-note" role="status">该版本已下架，保留历史引用说明。</p>
      )}
      {detail.summary && <p className="memory-wiki-summary">{detail.summary}</p>}
      {detail.sections.map((section, index) => (
        <section className="memory-wiki-section" key={index}><h3>{section.heading}</h3><p>{section.body}</p></section>
      ))}
      {!hasHelpSection(detail) && detail.helpSection && (
        <section className="memory-wiki-section memory-wiki-help"><h3>{detail.helpSection.heading}</h3><p>{detail.helpSection.body}</p></section>
      )}
      {detail.relatedQuestions.length > 0 && (
        <section className="memory-wiki-section"><h3>相关问题</h3><ul>{detail.relatedQuestions.map((question, index) => <li key={index}>{question}</li>)}</ul></section>
      )}
      {sources.length > 0 && (
        <section className="memory-wiki-section">
          <h3>参考来源</h3>
          <p className="memory-center-caption">以下为该知识条目的资料来源，不是你的个人对话记录。</p>
          <ul className="wiki-source-list">
            {sources.map((source, index) => (
              <li key={index}>
                <span className={`wiki-trust-tag wiki-trust-${source.kind ?? 'peer_material'}`}>{TRUST_TIER_LABEL[source.kind ?? 'peer_material']}</span>
                <strong>{sourceTitle(source)}</strong>
                {sourceQuote(source) && <p>{sourceQuote(source).slice(0, 160)}{sourceQuote(source).length > 160 ? '…' : ''}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="wiki-feedback-row">
        {feedbackState === 'done' ? (
          <span className="memory-center-caption">感谢反馈，我们会认真查看。</span>
        ) : feedbackState === 'comment' ? (
          <span className="fact-correction-editor wiki-feedback-editor">
            <textarea rows={2} maxLength={200} value={comment} placeholder="哪里有问题？（可简短说明）" aria-label="反馈说明"
              onChange={(event) => setComment(event.target.value)} />
            <span className="fact-correction-meta">
              <button type="button" className="memory-inline-button" disabled={sending} onClick={() => void sendFeedback(false, comment.trim() || undefined)}>提交</button>
              <button type="button" className="memory-inline-button" disabled={sending} onClick={() => setFeedbackState('idle')}>取消</button>
            </span>
          </span>
        ) : (
          <>
            <button type="button" className="memory-inline-button" disabled={sending} onClick={() => void sendFeedback(true)}>有帮助</button>
            <button type="button" className="memory-inline-button" disabled={sending} onClick={() => setFeedbackState('comment')}>有错误</button>
          </>
        )}
        <button type="button" className="memory-inline-button wiki-ask-button"
          onClick={() => window.dispatchEvent(new CustomEvent('psyqa:ask-wiki-topic', { detail: { slug: detail.slug, title: detail.title } }))}>
          去问 AI
        </button>
      </div>
    </>
  );
};

export const MemoryWikiDrawer: React.FC<{ page: MemoryCenterWiki & { version?: number }; userId: string; onClose: () => void }> = ({ page, userId, onClose }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<WikiPageDetail | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [versionOverride, setVersionOverride] = useState<number | undefined>(page.version);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError(false); setDetail(null);
    fetchPublishedWikiPage(page.slug, userId, versionOverride).then((result) => { if (!cancelled) setDetail(result); })
      .catch(() => { if (!cancelled) setError(true); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page.slug, userId, retry, versionOverride]);

  return <dialog ref={dialog} className="memory-detail memory-wiki-detail" aria-labelledby="memory-wiki-title" onKeyDown={trapMemoryDialogTab} onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onClose(); }}>
    <header className="memory-detail-head"><div><span className="memory-center-kind">已发布知识 · {page.updatedAt.slice(0, 10)}</span><h2 id="memory-wiki-title">{detail?.title || page.title}</h2></div><button type="button" onClick={onClose} autoFocus>关闭文章</button></header>
    <article className="memory-detail-body">
      <p className="memory-center-notice">内容用于心理教育和自助参考，不能替代专业心理咨询或医疗诊断。</p>
      <p className="memory-center-caption">关联说明：该条目属于已发布知识目录，不代表你曾阅读、引用或使用它。</p>
      {loading && <p role="status">正在打开文章…</p>}
      {error && <div role="alert"><p>暂时无法打开。条目可能已更新、取消发布，或网络暂时不可用。</p><button type="button" onClick={() => setRetry((value) => value + 1)}>重试阅读</button></div>}
      {detail && <WikiDetailContent detail={detail} userId={userId} onReloadLatest={() => setVersionOverride(undefined)} />}
    </article>
  </dialog>;
};
