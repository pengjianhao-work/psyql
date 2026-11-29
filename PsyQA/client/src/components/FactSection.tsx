import React, { useState } from 'react';
import {
  confirmStudentFact,
  createStudentFact,
  deleteStudentFactV2,
  MemoryCenterFact,
  muteStudentFact,
  supersedeStudentFact
} from '../api';

/** 0.2.2 五大展示分组 */
const GROUPS: Array<{ key: string; label: string; categories: string[] }> = [
  { key: 'focus', label: '当前关注', categories: ['academic', 'recent', 'emotion', 'family', 'romance'] },
  { key: 'preference', label: '支持偏好', categories: ['preference'] },
  { key: 'methods', label: '有效方法', categories: ['habit'] },
  { key: 'relationships', label: '重要关系', categories: ['relationship'] },
  { key: 'other', label: '其他', categories: ['other'] }
];

const FACT_STATUS_LABEL: Record<MemoryCenterFact['status'], string> = {
  pending_confirm: '待确认',
  active: '生效中',
  muted: '已静音',
  superseded: '已被更新',
  deleted: '已删除',
  expired: '已过期'
};

const CATEGORY_OPTIONS = [
  { value: 'academic', label: '学业' },
  { value: 'relationship', label: '人际' },
  { value: 'family', label: '家庭' },
  { value: 'romance', label: '恋爱' },
  { value: 'emotion', label: '情绪' },
  { value: 'habit', label: '生活习惯' },
  { value: 'preference', label: '支持偏好' },
  { value: 'recent', label: '近况' },
  { value: 'other', label: '其他' }
];

/** 替代纠正编辑器：4–500 字，实时字数计数。 */
export const FactCorrectionEditor: React.FC<{
  initial: string;
  busy: boolean;
  onSubmit: (text: string) => void;
  onCancel: () => void;
}> = ({ initial, busy, onSubmit, onCancel }) => {
  const [text, setText] = useState(initial);
  const valid = text.trim().length >= 4 && text.trim().length <= 500;
  return (
    <span className="fact-correction-editor">
      <textarea
        rows={3}
        value={text}
        maxLength={500}
        onChange={(event) => setText(event.target.value)}
        aria-label="替代纠正内容"
      />
      <span className="fact-correction-meta">
        <span aria-live="polite">{text.trim().length} / 500</span>
        <button type="button" className="memory-inline-button" disabled={busy || !valid} onClick={() => onSubmit(text.trim())}>确认纠正</button>
        <button type="button" className="memory-inline-button" disabled={busy} onClick={onCancel}>取消</button>
      </span>
    </span>
  );
};

const SensitiveMask: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [revealed, setRevealed] = useState(false);
  if (revealed) return <>{children}</>;
  return (
    <span className="memory-sensitive-mask">
      <span>这是一条敏感内容，已默认遮罩。</span>
      <button type="button" className="memory-inline-button" onClick={() => setRevealed(true)}>确认后查看</button>
    </span>
  );
};

const FactCard: React.FC<{
  userId: string;
  fact: MemoryCenterFact;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onChanged: () => void;
  onError: (message: string) => void;
}> = ({ userId, fact, busy, setBusy, onChanged, onError }) => {
  const [correcting, setCorrecting] = useState(false);
  const sensitive = fact.sensitivity === 'sensitive';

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

  const body = (
    <>
      <div className="fact-card-top">
        <span className="fact-card-badges">
          <i>{FACT_STATUS_LABEL[fact.status]}</i>
          {fact.author === 'system' && fact.status === 'active' && <em className="fact-unconfirmed-tag">系统整理，未确认</em>}
        </span>
        <span className="fact-card-text">{sensitive ? '' : fact.statement}</span>
      </div>
      {correcting ? (
        <FactCorrectionEditor
          initial={fact.statement}
          busy={busy}
          onCancel={() => setCorrecting(false)}
          onSubmit={(text) => {
            setCorrecting(false);
            void run(() => supersedeStudentFact(userId, fact.id, { fact: text, category: fact.category }), '替代纠正失败，请重试。');
          }}
        />
      ) : (
        <div className="fact-card-actions">
          {fact.status === 'pending_confirm' && (
            <button type="button" className="memory-inline-button primary" disabled={busy}
              onClick={() => void run(() => confirmStudentFact(userId, fact.id), '确认失败，请重试。')}>确认生效</button>
          )}
          {fact.status !== 'pending_confirm' && fact.status !== 'superseded' && fact.status !== 'expired' && (
            <button type="button" className="memory-inline-button" disabled={busy}
              onClick={() => void run(() => confirmStudentFact(userId, fact.id), '确认失败，请重试。')}>确认</button>
          )}
          <button type="button" className="memory-inline-button" disabled={busy} onClick={() => setCorrecting(true)}>替代纠正</button>
          {fact.status !== 'muted' && (
            <button type="button" className="memory-inline-button" disabled={busy}
              onClick={() => void run(() => muteStudentFact(userId, fact.id), '静音失败，请重试。')}>静音（不参与回答）</button>
          )}
          <button type="button" className="memory-inline-button danger-soft" disabled={busy}
            onClick={() => void run(() => deleteStudentFactV2(userId, fact.id), '删除失败，请重试。')}>删除（清空内容）</button>
        </div>
      )}
    </>
  );

  return (
    <div className={`memory-layer-card fact-card${sensitive ? ' is-sensitive' : ''}`}>
      {sensitive ? <SensitiveMask>{body}</SensitiveMask> : body}
    </div>
  );
};

interface Props {
  userId: string;
  facts: MemoryCenterFact[];
  paused: boolean;
  onChanged: (message?: string) => void;
  onError: (message: string) => void;
  /** 共享顶部搜索词（可选） */
  query?: string;
  /** 共享顶部分类筛选（可选，MemoryFilterKey） */
  filter?: string;
}

const FILTER_TO_GROUP: Record<string, string | null> = {
  all: null,
  current: 'focus',
  methods: 'methods',
  preference: 'preference',
  relationships: 'relationships',
  wiki: '__none__'
};

/** 层内匹配：敏感事实不泄漏正文，仅按「敏感」字样匹配。 */
function factMatches(fact: MemoryCenterFact, query: string): boolean {
  if (!query) return true;
  if (fact.sensitivity === 'sensitive') return '敏感'.includes(query) || query.includes('敏感');
  return fact.statement.toLowerCase().includes(query);
}

/** M2.1 事实分区：五大展示分组 + 待确认/纠正/静音/删除 + 手动新增。 */
export const FactSection: React.FC<Props> = ({ userId, facts, paused, onChanged, onError, query, filter }) => {
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [category, setCategory] = useState('other');
  const q = (query ?? '').trim().toLowerCase();
  const groupFilter = filter ? (FILTER_TO_GROUP[filter] ?? null) : null;
  const searching = Boolean(q) || groupFilter === '__none__' || Boolean(groupFilter);
  const visible = facts.filter((f) => f.status !== 'deleted' && groupFilter !== '__none__' && factMatches(f, q));

  const submitNew = async () => {
    const text = draft.trim();
    if (text.length < 4 || text.length > 500) return;
    setBusy(true);
    try {
      await createStudentFact(userId, { fact: text, category });
      setDraft('');
      setAdding(false);
      onChanged('新事实已添加。');
    } catch {
      onError('添加失败，请重试。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="fact-section">
      <div className="memory-list-heading">
        <span className="memory-heading-dot memory-heading-dot--memory" />
        <h3>记忆事实</h3>
        <em>{visible.length} 条</em>
        <button type="button" className="memory-inline-button" disabled={paused} onClick={() => setAdding((v) => !v)}>
          新增一条事实
        </button>
      </div>
      {adding && (
        <div className="fact-add-form">
          <textarea rows={2} value={draft} maxLength={500} onChange={(event) => setDraft(event.target.value)} placeholder="想让我记住的事（4–500 字）" aria-label="新事实内容" />
          <div className="fact-add-meta">
            <select value={category} onChange={(event) => setCategory(event.target.value)} aria-label="事实分类">
              {CATEGORY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <span>{draft.trim().length} / 500</span>
            <button type="button" className="memory-inline-button primary" disabled={busy || draft.trim().length < 4} onClick={() => void submitNew()}>添加</button>
          </div>
        </div>
      )}
      {!visible.length && (
        <div className="memory-empty">
          <strong>{searching ? '没有匹配的记录，换个关键词或筛选试试' : paused ? '已暂停新增写入' : '还没有这类记忆'}</strong>
          <p>{searching ? '' : paused ? '只阻止新增写入，已有记忆仍可查看。' : '多次提到的稳定信息会整理到这里，你也可以手动添加。'}</p>
        </div>
      )}
      {GROUPS.map((group) => {
        if (groupFilter && group.key !== groupFilter) return null;
        const items = visible.filter((f) => group.categories.includes(f.category) ||
          (group.key === 'other' && !GROUPS.some((g) => g.key !== 'other' && g.categories.includes(f.category))));
        if (!items.length) return null;
        return (
          <div key={group.key} className="fact-group">
            <h4 className="fact-group-title">{group.label}<em>{items.length}</em></h4>
            <div className="memory-layer-cards">
              {items.map((fact) => (
                <FactCard key={fact.id} userId={userId} fact={fact} busy={busy} setBusy={setBusy}
                  onChanged={() => onChanged()} onError={onError} />
              ))}
            </div>
          </div>
        );
      })}
    </section>
  );
};
