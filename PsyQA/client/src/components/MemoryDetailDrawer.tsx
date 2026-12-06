import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { trapMemoryDialogTab } from './memoryDialogFocus';
import { MemoryCenterItem, correctStudentMemory, removeStudentMemory, revealStudentMemory } from '../api';

export const MEMORY_LABELS: Record<string, string> = {
  academic: '学业', relationship: '人际', family: '家庭', romance: '恋爱', emotion: '情绪',
  other: '其他', habit: '生活习惯', preference: '支持偏好', context: '近况'
};

export function memoryErrorMessage(error: unknown): string {
  if (axios.isAxiosError<{ error?: string }>(error) && typeof error.response?.data?.error === 'string') return error.response.data.error;
  return '暂时无法完成操作，请检查网络后重试。';
}

export function memoryItemTitle(item: MemoryCenterItem): string {
  if (item.sensitivity === 'sensitive' || !item.topicHint) {
    return `${item.kind === 'fact' ? '沉淀记忆' : '对话记忆'} · ${item.sourceDate.slice(0, 10).replace(/\//g, '-')}`;
  }
  return item.topicHint;
}

export function memoryItemDate(item: MemoryCenterItem): string {
  return item.sourceDate.slice(0, 10).replace(/\//g, '-');
}

interface Props {
  userId: string;
  item: MemoryCenterItem;
  revision: number;
  onClose: () => void;
  onChanged: (message: string) => void;
}

export const MemoryDetailDrawer: React.FC<Props> = ({ userId, item, revision, onClose, onChanged }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef(true);
  const [body, setBody] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [concealed, setConcealed] = useState(false);
  const [version, setVersion] = useState(revision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    active.current = true;
    dialog.current?.showModal();
    return () => { active.current = false; };
  }, []);

  const close = () => {
    if (busy) return;
    if (body !== null && body !== draft) setLeaving(true);
    else onClose();
  };

  const reveal = async () => {
    if (body !== null) { setConcealed(false); return; }
    setBusy(true);
    setError('');
    try {
      const result = await revealStudentMemory(userId, item.id);
      if (!active.current) return;
      setBody(result.displayText);
      setDraft(result.displayText);
      setVersion(result.revision);
    } catch (cause) { if (active.current) setError(memoryErrorMessage(cause)); }
    finally { if (active.current) setBusy(false); }
  };

  const mutate = async (remove: boolean) => {
    setBusy(true);
    setError('');
    try {
      const result = remove ? await removeStudentMemory(userId, item.id, version)
        : await correctStudentMemory(userId, item.id, draft, version);
      if (active.current) onChanged(`${remove ? '已停止使用这条记忆。' : '已保存你的纠正。'}${result.cleanupPending ? '旧向量清理待重试，检索已先行排除。' : ''}`);
    } catch (cause) { if (active.current) setError(memoryErrorMessage(cause)); }
    finally { if (active.current) setBusy(false); }
  };

  return <dialog ref={dialog} className="memory-detail" aria-labelledby="memory-detail-title" onKeyDown={trapMemoryDialogTab} onCancel={(event) => { event.preventDefault(); event.stopPropagation(); close(); }}>
    <header className="memory-detail-head">
      <div><span className="memory-center-kind">关于我 · {item.status === 'edited' ? '你已纠正' : '已保存的记录'}</span>
        <h2 id="memory-detail-title">{memoryItemTitle(item)}</h2></div>
      <button type="button" onClick={close} disabled={busy} aria-label="关闭记忆详情" autoFocus>关闭</button>
    </header>
    <div className="memory-detail-body">
      <p className="memory-center-caption">关联说明：这条记录归属于当前账号；系统整理不等于你已确认，也不代表诊断。</p>
      <p className="memory-center-caption">{memoryItemDate(item)} · {item.categories.map((tag) => MEMORY_LABELS[tag] || '其他').join(' · ') || '未分类'} · {item.archived ? '已归档' : '个人记忆'}</p>
      {body === null || concealed ? <div className="memory-sensitive-gate">
        {item.sensitivity === 'sensitive' ? <>
          <h3>这段内容先替你收好</h3>
          <p>可能包含你曾经倾诉的敏感经历。确认后才会读取正文，不会自动展示。</p>
        </> : <>
          <h3>正文默认折叠</h3>
          <p>主题已对你可见；正文需要确认后才会读取，不会自动展示。</p>
        </>}
        <button type="button" onClick={reveal} disabled={busy}>{busy ? '正在打开…' : body !== null ? '再次展开（保留未保存的修改）' : '我已准备好，展开内容'}</button>
      </div> : <>
        <p className="memory-center-caption">以下是保存的记忆片段，不是完整聊天。纠正只改变后续记忆参考，不改写历史聊天。</p>
        <label className="memory-editor">纠正这条记忆
          <textarea value={draft} onChange={(event) => setDraft(event.target.value)} minLength={4} maxLength={500} rows={7} disabled={busy} />
        </label>
        <p className="memory-center-caption">{draft.length}/500 字 · 请只保留你愿意让后续对话参考的内容。</p>
        <button type="button" className="memory-primary" disabled={busy || draft.trim().length < 4 || draft === body} onClick={() => mutate(false)}>{busy ? '处理中…' : '保存纠正'}</button>
        <button type="button" disabled={busy} onClick={() => setConcealed(true)}>重新收起</button>
      </>}
      {error && <p role="alert" className="memory-error">{error}</p>}
      {leaving && <div className="memory-confirm" role="alert">
        <p>纠正内容尚未保存，要放弃修改并关闭吗？</p>
        <button type="button" onClick={onClose}>放弃修改并关闭</button>
        <button type="button" onClick={() => setLeaving(false)}>继续编辑</button>
      </div>}
    </div>
    <footer className="memory-detail-footer">
      {deleting ? <div className="memory-confirm" role="alert">
        <h3>停止使用这条记忆？</h3>
        <p>后续检索会排除它，派生画像会重新整理。历史聊天、安全报告和学校告警不会删除，已发送的回答也不会改写。</p>
        <button type="button" className="memory-danger" disabled={busy} onClick={() => mutate(true)}>{busy ? '正在移除…' : '确认移除这条记忆'}</button>
        <button type="button" disabled={busy} onClick={() => setDeleting(false)}>暂不移除</button>
      </div> : <button type="button" className="memory-danger" disabled={busy} onClick={() => setDeleting(true)}>移除这条记忆</button>}
    </footer>
  </dialog>;
};
