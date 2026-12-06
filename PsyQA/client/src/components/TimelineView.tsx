import React, { useMemo, useState } from 'react';
import {
  confirmStudentEvent,
  createStudentEvent,
  deleteStudentEvent,
  excludeStudentEvent,
  MemoryCenterEvent,
  MemoryCenterFact,
  patchStudentEvent
} from '../api';

function formatRange(event: MemoryCenterEvent): string {
  if (event.timePrecision === 'unknown' || !event.startDate) return '近期 / 未注明';
  const start = event.startDate.slice(0, event.timePrecision === 'month' ? 7 : event.timePrecision === 'season' ? 7 : 10);
  if (!event.endDate) return start;
  return `${start} ~ ${event.endDate.slice(0, 10)}`;
}

function groupKey(event: MemoryCenterEvent): string {
  if (event.timePrecision === 'unknown' || !event.startDate) return '近期 / 未注明';
  return event.startDate.slice(0, 7).replace('-', ' 年 ') + ' 月';
}

const SensitiveEventMask: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [revealed, setRevealed] = useState(false);
  if (revealed) return <>{children}</>;
  return (
    <div className="memory-sensitive-mask">
      <span>这是一条敏感事件，已默认遮罩。</span>
      <button type="button" className="memory-inline-button" onClick={() => setRevealed(true)}>确认后展开</button>
    </div>
  );
};

interface CardProps {
  userId: string;
  event: MemoryCenterEvent;
  facts: MemoryCenterFact[];
  busy: boolean;
  setBusy: (value: boolean) => void;
  onChanged: () => void;
  onError: (message: string) => void;
  pending?: boolean;
}

const EventCard: React.FC<CardProps> = ({ userId, event, facts, busy, setBusy, onChanged, onError, pending }) => {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const linkedFactIds = facts
    .filter((f) => f.status !== 'deleted' && event.sourceRefs.some((ref) => ref === `fact:${f.id}`))
    .map((f) => f.id);

  const run = async (action: () => Promise<unknown>, errorMessage: string) => {
    setBusy(true);
    setConfirmingDelete(false);
    try {
      await action();
      onChanged();
    } catch {
      onError(errorMessage);
    } finally {
      setBusy(false);
    }
  };

  const body = (
    <div className="timeline-card-body">
      <div className="timeline-card-head">
        <strong>{event.sensitivity === 'sensitive' ? '敏感事件' : event.title}</strong>
        <time>{formatRange(event)}</time>
      </div>
      {event.sensitivity === 'normal' && event.summary && <p className="timeline-card-summary">{event.summary}</p>}
      <div className="timeline-card-meta">
        {event.themes.map((theme) => <span key={theme} className="timeline-theme-tag">{theme}</span>)}
        <span className="memory-center-caption">来源 {event.sourceRefs.length} 条</span>
        <span className="memory-center-caption">{event.includedInAnswer ? '用于回答' : '仅记录'}</span>
      </div>
      {pending ? (
        <div className="fact-card-actions">
          <button type="button" className="memory-inline-button primary" disabled={busy}
            onClick={() => void run(() => confirmStudentEvent(userId, event.id), '确认失败，请重试。')}>确认加入时间线</button>
          <button type="button" className="memory-inline-button danger-soft" disabled={busy}
            onClick={() => void run(() => deleteStudentEvent(userId, event.id), '删除失败，请重试。')}>删除</button>
        </div>
      ) : confirmingDelete ? (
        <div className="timeline-delete-confirm" role="group" aria-label="删除确认">
          <span>删除方式：</span>
          <button type="button" className="memory-inline-button" disabled={busy}
            onClick={() => void run(() => deleteStudentEvent(userId, event.id), '删除失败，请重试。')}>只删事件</button>
          {linkedFactIds.length > 0 && (
            <button type="button" className="memory-inline-button danger-soft" disabled={busy}
              onClick={() => void run(() => deleteStudentEvent(userId, event.id, linkedFactIds), '删除失败，请重试。')}>
              同时删除关联事实（{linkedFactIds.length}）
            </button>
          )}
          <button type="button" className="memory-inline-button" disabled={busy} onClick={() => setConfirmingDelete(false)}>取消</button>
        </div>
      ) : (
        <div className="fact-card-actions">
          {event.includedInAnswer ? (
            <button type="button" className="memory-inline-button" disabled={busy}
              onClick={() => void run(() => excludeStudentEvent(userId, event.id), '操作失败，请重试。')}>不用于回答（仅记录）</button>
          ) : (
            <button type="button" className="memory-inline-button" disabled={busy}
              onClick={() => void run(() => patchStudentEvent(userId, event.id, { includedInAnswer: true }), '操作失败，请重试。')}>恢复用于回答</button>
          )}
          <button type="button" className="memory-inline-button" disabled={busy}
            onClick={() => void run(() => patchStudentEvent(userId, event.id, { status: 'hidden' }), '操作失败，请重试。')}>隐藏</button>
          <button type="button" className="memory-inline-button danger-soft" disabled={busy} onClick={() => setConfirmingDelete(true)}>删除事件</button>
        </div>
      )}
    </div>
  );

  return (
    <div className={`memory-layer-card timeline-card${event.sensitivity === 'sensitive' ? ' is-sensitive' : ''}`}>
      {event.sensitivity === 'sensitive' ? <SensitiveEventMask>{body}</SensitiveEventMask> : body}
    </div>
  );
};

interface Props {
  userId: string;
  events: MemoryCenterEvent[];
  facts: MemoryCenterFact[];
  paused: boolean;
  onChanged: (message?: string) => void;
  onError: (message: string) => void;
  query?: string;
  filter?: string;
}

/** 层内匹配：敏感事件不泄漏正文，仅按「敏感」字样匹配。 */
function eventMatches(event: MemoryCenterEvent, query: string): boolean {
  if (!query) return true;
  if (event.sensitivity === 'sensitive') return '敏感'.includes(query) || query.includes('敏感');
  const text = `${event.title} ${event.summary} ${event.themes.join(' ')}`.toLowerCase();
  return text.includes(query);
}

/** M4 时间线：只展示 confirmed 事件，按年/月分组；draft/orphaned 收进「待处理事件」折叠区。 */
export const TimelineView: React.FC<Props> = ({ userId, events, facts, paused, onChanged, onError, query }) => {
  const [busy, setBusy] = useState(false);
  const [themeFilter, setThemeFilter] = useState('');
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ title: '', summary: '', startDate: '', timePrecision: 'day' as MemoryCenterEvent['timePrecision'], themes: '', sensitive: false });

  const q = (query ?? '').trim().toLowerCase();
  const confirmed = events.filter((e) => e.status === 'confirmed' && eventMatches(e, q));
  const pendingEvents = events.filter((e) => (e.status === 'draft' || e.status === 'orphaned') && eventMatches(e, q));
  const allThemes = useMemo(() => {
    const set = new Set<string>();
    confirmed.forEach((e) => e.themes.forEach((t) => set.add(t)));
    return Array.from(set);
  }, [confirmed]);

  const filtered = themeFilter ? confirmed.filter((e) => e.themes.includes(themeFilter)) : confirmed;
  const groups = useMemo(() => {
    const map = new Map<string, MemoryCenterEvent[]>();
    for (const event of filtered) {
      const key = groupKey(event);
      const list = map.get(key) ?? [];
      list.push(event);
      map.set(key, list);
    }
    return Array.from(map.entries())
      .map(([key, items]) => ({ key, items: items.slice().sort((a, b) => b.startDate.localeCompare(a.startDate)) }))
      .sort((a, b) => (a.key === '近期 / 未注明' ? 1 : b.key === '近期 / 未注明' ? -1 : b.key.localeCompare(a.key)));
  }, [filtered]);

  const submitNew = async () => {
    if (!draft.title.trim() || !draft.summary.trim()) return;
    setBusy(true);
    try {
      await createStudentEvent(userId, {
        title: draft.title.trim(),
        summary: draft.summary.trim(),
        startDate: draft.startDate || new Date().toISOString().slice(0, 10),
        timePrecision: draft.timePrecision,
        themes: draft.themes.split(/[,，、\s]+/).filter(Boolean),
        sensitivity: draft.sensitive ? 'sensitive' : 'normal'
      });
      setDraft({ title: '', summary: '', startDate: '', timePrecision: 'day', themes: '', sensitive: false });
      setAdding(false);
      onChanged('事件已加入时间线。');
    } catch {
      onError('新增事件失败，请重试。');
    } finally {
      setBusy(false);
    }
  };

  const cardProps = { userId, facts, busy, setBusy, onChanged: () => onChanged(), onError };

  return (
    <section className="timeline-view">
      <div className="memory-list-heading">
        <span className="memory-heading-dot" />
        <h3>事件时间线</h3>
        <em>{confirmed.length} 条</em>
        <button type="button" className="memory-inline-button" disabled={paused} onClick={() => setAdding((v) => !v)}>手动新增事件</button>
      </div>
      {allThemes.length > 0 && (
        <div className="memory-filter-pills" role="group" aria-label="主题筛选">
          <button type="button" aria-pressed={!themeFilter} onClick={() => setThemeFilter('')}>全部主题</button>
          {allThemes.map((theme) => (
            <button key={theme} type="button" aria-pressed={themeFilter === theme} onClick={() => setThemeFilter(themeFilter === theme ? '' : theme)}>{theme}</button>
          ))}
        </div>
      )}
      {adding && (
        <div className="fact-add-form event-add-form">
          <input type="text" value={draft.title} maxLength={60} placeholder="事件标题" aria-label="事件标题"
            onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
          <textarea rows={2} value={draft.summary} maxLength={300} placeholder="简要描述" aria-label="事件摘要"
            onChange={(event) => setDraft({ ...draft, summary: event.target.value })} />
          <div className="fact-add-meta">
            <input type="date" value={draft.startDate} aria-label="开始时间"
              onChange={(event) => setDraft({ ...draft, startDate: event.target.value })} />
            <select value={draft.timePrecision} aria-label="时间精度"
              onChange={(event) => setDraft({ ...draft, timePrecision: event.target.value as MemoryCenterEvent['timePrecision'] })}>
              <option value="day">精确到日</option>
              <option value="month">精确到月</option>
              <option value="season">大致季度</option>
              <option value="unknown">时间不明</option>
            </select>
            <input type="text" value={draft.themes} placeholder="主题（空格分隔）" aria-label="主题"
              onChange={(event) => setDraft({ ...draft, themes: event.target.value })} />
            <label className="event-sensitive-check">
              <input type="checkbox" checked={draft.sensitive} onChange={(event) => setDraft({ ...draft, sensitive: event.target.checked })} />
              敏感
            </label>
            <button type="button" className="memory-inline-button primary" disabled={busy || !draft.title.trim() || !draft.summary.trim()} onClick={() => void submitNew()}>添加</button>
          </div>
        </div>
      )}
      {!confirmed.length && (
        <div className="memory-empty">
          <strong>{q || themeFilter ? '没有匹配的记录，换个关键词或筛选试试' : paused ? '已暂停新增写入' : '还没有这类记忆'}</strong>
          <p>{q || themeFilter ? '' : paused ? '只阻止新增写入，已有记忆仍可查看。' : '重要的生活事件确认后会按时间排在这里。'}</p>
        </div>
      )}
      {groups.map((group) => (
        <div key={group.key} className="timeline-group">
          <h4 className="timeline-group-title">{group.key}</h4>
          <div className="memory-layer-cards">
            {group.items.map((event) => <EventCard key={event.id} event={event} {...cardProps} />)}
          </div>
        </div>
      ))}
      {pendingEvents.length > 0 && (
        <details className="timeline-pending">
          <summary>待处理事件（{pendingEvents.length}）· 不在主时间线中</summary>
          <div className="memory-layer-cards">
            {pendingEvents.map((event) => <EventCard key={event.id} event={event} pending {...cardProps} />)}
          </div>
        </details>
      )}
    </section>
  );
};
