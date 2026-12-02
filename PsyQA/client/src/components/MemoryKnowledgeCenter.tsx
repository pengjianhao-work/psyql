import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cleanupStudentMemory, fetchStudentMemoryCenterV2, MemoryCenterItem, MemoryCenterWiki, pauseStudentMemory } from '../api';
import { MemoryCitationPreview } from './MemoryCitationPreview';
import { MemoryDetailDrawer, memoryErrorMessage, memoryItemTitle } from './MemoryDetailDrawer';
import { MemoryWikiDrawer } from './MemoryWikiDrawer';
import { PortraitCard } from './PortraitCard';
import { TimelineView } from './TimelineView';
import { FactSection } from './FactSection';
import { DialogSessionList } from './DialogSessionList';
import { ThemePageSection } from './ThemePageDrawer';
import { useMemoryCenter } from './useMemoryCenter';
import {
  matchesMemoryFilter, matchesWikiFilter, MEMORY_FILTER_LABELS, MEMORY_GROUP_COLORS, MemoryFilterKey,
  MemoryGraphNode, memoryGroup, memorySearchText, wikiCategoryLabel, wikiSearchText
} from './memoryGraphData';
import { trapMemoryDialogTab } from './memoryDialogFocus';
import './MemoryKnowledgeCenter.css';

const MemoryGraphPanel = React.lazy(() => import('./MemoryGraphPanel').then((m) => ({ default: m.MemoryGraphPanel })));

const FILTER_ORDER: MemoryFilterKey[] = ['all', 'current', 'methods', 'preference', 'relationships', 'wiki'];

type MainTab = 'me' | 'wiki';
type MeView = 'portrait' | 'timeline' | 'facts' | 'themes';

const ME_VIEW_LABEL: Record<MeView, string> = {
  portrait: '阶段画像',
  timeline: '时间线',
  facts: '事实',
  themes: '主题页'
};

export const MemoryKnowledgeCenter: React.FC<{ userId: string }> = ({ userId }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { data, dataV2, loading, error, notice, setNotice, setError, refresh, reload } = useMemoryCenter(userId, open);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<MemoryFilterKey>('all');
  const [page, setPage] = useState<MemoryCenterWiki | null>(null);
  const [selected, setSelected] = useState<MemoryCenterItem | null>(null);
  const [mainTab, setMainTab] = useState<MainTab>('me');
  const [meView, setMeView] = useState<MeView>('portrait');
  const [graphOpen, setGraphOpen] = useState(false);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [entryStats, setEntryStats] = useState<{ memories: number; wikis: number } | null>(null);
  const meScrollRef = useRef(0);
  const wikiScrollRef = useRef(0);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetchStudentMemoryCenterV2(userId).then((v2) => {
      if (cancelled) return;
      const memoryCount = v2.dialogs.length +
        v2.facts.filter((f) => f.status !== 'deleted').length +
        v2.events.filter((e) => e.status !== 'deleted').length;
      setEntryStats({ memories: memoryCount, wikis: v2.wikiTotal });
    }).catch(() => { /* 计数失败不阻塞入口 */ });
    return () => { cancelled = true; };
  }, [userId]);

  useEffect(() => {
    setOpen(false); setPage(null); setSelected(null); setQuery(''); setNotice(''); setPreviewOpen(false); setFilter('all'); setGraphOpen(false);
  }, [userId, setNotice]);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.current?.showModal();
    return () => { document.body.style.overflow = previous; };
  }, [open]);

  // 关闭时把焦点还给触发按钮（首次挂载不抢焦点）
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (!open && wasOpenRef.current) triggerRef.current?.focus();
    wasOpenRef.current = open;
  }, [open]);

  // M7：监听「前往记忆与知识中心」与记忆定位事件
  useEffect(() => {
    const openCenter = () => setOpen(true);
    const openItem = (event: Event) => {
      const id = (event as CustomEvent).detail?.itemId;
      if (typeof id === 'string' && id) { setPendingItemId(id); setOpen(true); }
    };
    const askWiki = () => { setPage(null); setOpen(false); };
    window.addEventListener('psyqa:open-memory-center', openCenter);
    window.addEventListener('psyqa:open-memory-item', openItem);
    window.addEventListener('psyqa:ask-wiki-topic', askWiki);
    return () => {
      window.removeEventListener('psyqa:open-memory-center', openCenter);
      window.removeEventListener('psyqa:open-memory-item', openItem);
      window.removeEventListener('psyqa:ask-wiki-topic', askWiki);
    };
  }, []);

  const [pendingItemId, setPendingItemId] = useState<string | null>(null);
  useEffect(() => {
    if (!data || !pendingItemId) return;
    const memory = data.memories.find((item) =>
      item.id === pendingItemId || `dialog:${item.id}` === pendingItemId || pendingItemId.endsWith(item.id));
    setPendingItemId(null);
    if (memory) {
      setMainTab('me');
      setSelected(memory);
      setNotice('已定位到本次回答引用的记忆。');
    }
  }, [data, pendingItemId, setNotice]);

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    return {
      memories: data?.memories.filter((item) => matchesMemoryFilter(item, filter) && (!text || memorySearchText(item).includes(text))) || [],
      wikis: data?.wikis.filter((item) => matchesWikiFilter(filter) && (!text || wikiSearchText(item).includes(text))) || []
    };
  }, [data, filter, query]);

  // 切换主分区时保留各自滚动位置
  const switchMainTab = (next: MainTab) => {
    const el = mainRef.current;
    if (el) {
      if (mainTab === 'me') meScrollRef.current = el.scrollTop;
      else wikiScrollRef.current = el.scrollTop;
    }
    setMainTab(next);
    window.requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = next === 'me' ? meScrollRef.current : wikiScrollRef.current;
    });
  };

  const changed = (message?: string) => {
    setSelected(null);
    refresh(message);
  };

  const pause = async () => {
    if (!data) return;
    setBusy(true); setError('');
    try {
      await pauseStudentMemory(userId, !data.settings.paused, data.settings.revision);
      changed(data.settings.paused ? '已恢复新记忆写入。暂停期间的内容不会自动补写。' : '已暂停新记忆写入。已有记忆仍可供后续对话参考。');
    } catch (cause) { setError(memoryErrorMessage(cause)); }
    finally { setBusy(false); }
  };

  const cleanup = async (id: string) => {
    setBusy(true); setError('');
    try {
      const result = await cleanupStudentMemory(userId, id);
      changed(result.complete ? '旧索引清理完成。' : '清理服务暂未恢复。旧内容仍保持停止使用，可稍后重试。');
    } catch (cause) { setError(memoryErrorMessage(cause)); }
    finally { setBusy(false); }
  };

  const selectNode = (node: MemoryGraphNode) => {
    setNotice(node.reason);
    if (node.item) setSelected(node.item);
    if (node.wiki) setPage(node.wiki);
  };
  const jumpFromPreview = (id: string) => {
    setPreviewOpen(false);
    setFocusNodeId(id); setFocusKey((value) => value + 1);
    const memory = data?.memories.find((item) => item.id === id);
    const wiki = data?.wikis.find((item) => `wiki:${item.slug}` === id);
    if (memory) { setMainTab('me'); setSelected(memory); }
    if (wiki) { setMainTab('wiki'); setPage(wiki); }
  };

  if (!open) return <button ref={triggerRef} className="memory-center-entry" type="button" onClick={() => setOpen(true)}>
    <span className="memory-center-entry-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><circle cx="5" cy="6" r="2"/><circle cx="19" cy="7" r="2"/><circle cx="18" cy="18" r="2"/><circle cx="6" cy="18" r="2"/></svg></span>
    <span><strong>记忆与知识中心</strong><small>{entryStats ? `${entryStats.memories} 条记忆 · ${entryStats.wikis} 篇知识` : '透明查看 · 纠正 · 暂停写入'}</small></span>
    <svg className="memory-center-entry-arrow" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>
  </button>;

  const paused = Boolean(data?.settings.paused);
  const v2facts = dataV2?.facts ?? [];
  const v2events = dataV2?.events ?? [];

  const selectedNodeId = selected ? selected.id : page ? `wiki:${page.slug}` : null;

  return createPortal(<dialog ref={dialog} className="memory-center" aria-labelledby="memory-center-title" onKeyDown={trapMemoryDialogTab} onCancel={(event) => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault(); if (!busy) setOpen(false);
  }}>
    <header className="memory-center-topbar">
      <div className="memory-center-brand">
        <span className="memory-center-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><circle cx="5" cy="6" r="2"/><circle cx="19" cy="7" r="2"/><circle cx="18" cy="18" r="2"/><circle cx="6" cy="18" r="2"/></svg></span>
        <div><div className="memory-center-titleline"><h2 id="memory-center-title">心理港湾 · 记忆与知识中心</h2><span>学生端透明视图</span></div>
          <p>透明可控的个人记忆与自助知识图谱 · 仅你本人可见</p></div>
      </div>
      <div className="memory-center-actions">
        <button type="button" className="memory-source-button" disabled={!data || loading} onClick={() => setPreviewOpen(true)}>来源样式示例</button>
        <button type="button" className="memory-source-button" aria-pressed={graphOpen} onClick={() => setGraphOpen((v) => !v)}>主题星图</button>
        <button type="button" className="memory-close-button" disabled={busy} onClick={() => setOpen(false)} autoFocus>返回工作台</button>
      </div>
    </header>

    <div className="memory-center-controlbar" aria-label="记忆筛选与控制">
      <label className="memory-center-search"><span>搜索</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索记忆或知识" type="search" /></label>
      <div className="memory-filter-pills" role="group" aria-label="分类筛选">
        {FILTER_ORDER.map((key) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{MEMORY_FILTER_LABELS[key]}</button>)}
      </div>
      {data?.managementAvailable && <label className={`memory-pause-switch${paused ? ' is-paused' : ''}`}>
        <span className="memory-pause-shield" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3 5 5.8v5.1c0 4.4 2.8 8.3 7 10.1 4.2-1.8 7-5.7 7-10.1V5.8L12 3Z"/><path d="m8.8 11.7 2.1 2.1 4.4-4.5"/></svg></span>
        <span><strong>{paused ? '写入已暂停' : '暂停个性化记忆'}</strong><small>只阻止新增写入</small></span>
        <input type="checkbox" checked={data.settings.paused} disabled={busy} onChange={pause} aria-label="暂停或恢复新增记忆写入" /><i />
      </label>}
    </div>

    <nav className="memory-maintabs" role="tablist" aria-label="主分区">
      <button type="button" role="tab" aria-selected={mainTab === 'me'} className={mainTab === 'me' ? 'active' : ''} onClick={() => switchMainTab('me')}>关于我</button>
      <button type="button" role="tab" aria-selected={mainTab === 'wiki'} className={mainTab === 'wiki' ? 'active' : ''} onClick={() => switchMainTab('wiki')}>知识库</button>
    </nav>

    {paused && <div className="memory-paused-banner" role="status"><strong>个性化记忆写入已暂停：</strong>新的对话不会沉淀为个人记忆；已有记忆仍可查看、纠正或移除。<button type="button" disabled={busy} onClick={pause}>恢复写入</button></div>}
    {loading && <div className="memory-center-loading" role="status"><span />正在整理你的记录…</div>}
    {notice && <p className="memory-center-notice" role="status">{notice}</p>}
    {error && <div role="alert" className="memory-error">{error} <button type="button" onClick={() => { setSelected(null); reload(); }}>刷新记录</button></div>}

    {data && <main className="memory-center-main" ref={mainRef}>
      {data.settings.portraitState === 'dirty' && !dataV2?.portrait && <p className="memory-center-notice">旧的自动画像已停止用于后续对话；下一轮回答前将根据仍保留的记忆重新整理。</p>}
      {data.pendingCleanup.length > 0 && <details className="memory-cleanup"><summary>{data.pendingCleanup.length} 条旧索引待清理（已先停止使用）</summary><ul>{data.pendingCleanup.map((item) => <li key={item.id}><span>{item.id.startsWith('dialog:') ? item.id.slice(7) : '已调整的记忆'}</span><button type="button" disabled={busy} onClick={() => cleanup(item.id)}>重试清理</button></li>)}</ul></details>}

      {graphOpen && (
        <Suspense fallback={<div className="memory-center-loading" role="status">星图加载中…</div>}>
          <MemoryGraphPanel memories={data.memories} wikis={data.wikis} filter={filter} query={query} focusNodeId={focusNodeId} focusKey={focusKey} selectedNodeId={selectedNodeId} onSelect={selectNode} onFallback={() => setGraphOpen(false)} />
        </Suspense>
      )}

      {!graphOpen && mainTab === 'me' && (
        <div className="memory-me-panel">
          <nav className="memory-subtabs" role="tablist" aria-label="关于我视图">
            {(Object.keys(ME_VIEW_LABEL) as MeView[]).map((key) => (
              <button key={key} type="button" role="tab" aria-selected={meView === key} className={meView === key ? 'active' : ''} onClick={() => setMeView(key)}>{ME_VIEW_LABEL[key]}</button>
            ))}
          </nav>
          {meView === 'portrait' && (
            dataV2
              ? <PortraitCard userId={userId} portrait={dataV2.portrait} facts={v2facts} paused={paused} onChanged={changed} onError={setError} />
              : <div className="memory-empty"><strong>画像数据加载中</strong><p>正在准备…</p></div>
          )}
          {meView === 'timeline' && (
            <TimelineView userId={userId} events={v2events} facts={v2facts} paused={paused} onChanged={changed} onError={setError} query={query} filter={filter} />
          )}
          {meView === 'facts' && (
            <FactSection userId={userId} facts={v2facts} paused={paused} onChanged={changed} onError={setError} query={query} filter={filter} />
          )}
          {meView === 'themes' && (
            <ThemePageSection userId={userId} pages={dataV2?.themePages ?? []} paused={paused} onChanged={changed} onError={setError} query={query} filter={filter} />
          )}
          <div className="memory-dialog-source">
            <div className="memory-list-heading"><span className="memory-heading-dot memory-heading-dot--wiki" /><h3>对话来源</h3><small>L1 原始记忆，默认折叠</small></div>
            <DialogSessionList userId={userId} dialogs={dataV2?.dialogs ?? []} revision={data.settings.revision} onChanged={changed} query={query} filter={filter} />
          </div>
          {filtered.memories.length > 0 && query.trim() && (
            <div className="memory-card-list memory-search-results">
              {filtered.memories.map((item) => {
                const group = memoryGroup(item);
                const colors = MEMORY_GROUP_COLORS[group];
                return <button key={item.id} type="button" className={`memory-record-card${item.sensitivity === 'sensitive' ? ' is-sensitive' : ''}`} style={{ '--memory-group-color': colors.main, '--memory-group-soft': colors.soft, '--memory-group-text': colors.text } as React.CSSProperties} onClick={() => setSelected(item)}>
                  <span className="memory-card-top"><i>{MEMORY_FILTER_LABELS[group]}</i><time>{item.sourceDate.slice(0, 10)}</time></span>
                  <strong>{memoryItemTitle(item)}</strong>
                  <span className="memory-card-bottom"><small>{item.archived ? '已归档' : item.status === 'edited' ? '你已纠正' : '对话记忆'}</small><b>管理 →</b></span>
                </button>;
              })}
            </div>
          )}
        </div>
      )}

      {!graphOpen && mainTab === 'wiki' && (
        <section className="memory-list-column memory-list-column--wiki memory-wiki-panel">
          <div className="memory-list-heading"><span className="memory-heading-dot memory-heading-dot--wiki" /><h3>知识库 · LLM Wiki</h3><em>{filtered.wikis.length} 篇</em><small>心理教育参考</small></div>
          {!filtered.wikis.length && <div className="memory-empty"><strong>{query || filter !== 'all' ? '没有匹配的知识' : '暂无已发布知识'}</strong><p>试试其他关键词或分类。</p></div>}
          <div className="memory-card-list">{filtered.wikis.map((item) => <button key={item.slug} type="button" className="memory-wiki-card" onClick={() => setPage(item)}>
            <span className="memory-card-top"><i>{wikiCategoryLabel(item.category)}</i><time>{item.updatedAt.slice(0, 10)}</time></span>
            <strong>{item.title}</strong><p>{item.summary}</p>
            <span className="memory-card-bottom"><small>已发布 · 不代表你的阅读记录</small><b>阅读全文 →</b></span>
          </button>)}</div>
        </section>
      )}

      <p className="memory-center-caption memory-center-disclaimer">这里的内容用于心理教育和自助参考，不能替代专业心理咨询。系统整理的记忆不是诊断，也不代表你已确认。</p>
      {selected && <MemoryDetailDrawer key={`${userId}:${selected.id}`} userId={userId} item={selected} revision={data.settings.revision} onClose={() => setSelected(null)} onChanged={changed} />}
    </main>}
    {page && <MemoryWikiDrawer key={page.slug} userId={userId} page={page} onClose={() => setPage(null)} />}
    {previewOpen && data && <MemoryCitationPreview memories={data.memories} wikis={data.wikis} onClose={() => setPreviewOpen(false)} onJump={jumpFromPreview} />}
  </dialog>, document.body);
};
