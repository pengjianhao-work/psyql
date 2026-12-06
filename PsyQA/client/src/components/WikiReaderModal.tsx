import React, { useEffect, useState } from 'react';
import { fetchPublishedWikiPage } from '../api';
import { WikiPageDetail } from '../types';
import { WikiDetailContent } from './MemoryWikiDrawer';

interface WikiReaderModalProps {
  page: { slug: string; title: string; version?: number } | null;
  onClose: () => void;
}

export const WikiReaderModal: React.FC<WikiReaderModalProps> = ({ page, onClose }) => {
  const [detail, setDetail] = useState<WikiPageDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [versionOverride, setVersionOverride] = useState<number | undefined>(undefined);

  useEffect(() => {
    setVersionOverride(page?.version);
  }, [page?.slug, page?.version]);

  useEffect(() => {
    if (!page) {
      setDetail(null);
      setError('');
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    setDetail(null);
    fetchPublishedWikiPage(page.slug, undefined, versionOverride)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch(() => {
        if (!cancelled) setError('这篇内容暂时打不开，稍后再试试');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [page, versionOverride]);

  if (!page) return null;

  return (
    <div className="wiki-reader-overlay" role="dialog" aria-modal="true" aria-labelledby="wiki-reader-title" onClick={onClose}>
      <div className="wiki-reader-modal" onClick={(e) => e.stopPropagation()}>
        <div className="wiki-reader-header">
          <div>
            <h3 id="wiki-reader-title">{detail?.title || page.title}</h3>
            {detail?.summary && <p className="wiki-reader-summary">{detail.summary}</p>}
          </div>
          <button type="button" className="wiki-reader-close" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </div>
        <div className="wiki-reader-body">
          <p className="wiki-reader-status">内容用于心理教育和自助参考，不能替代专业心理咨询或医疗诊断。</p>
          {loading && <p className="wiki-reader-status">正在打开…</p>}
          {error && <p className="wiki-reader-status wiki-reader-error">{error}</p>}
          {detail && <WikiDetailContent detail={detail} onReloadLatest={() => setVersionOverride(undefined)} />}
        </div>
      </div>
    </div>
  );
};

export default WikiReaderModal;
