import { useState } from 'react';
import type { Citation } from '../types';

interface Props {
  citations: Citation[];
  onOpenMemory?: (itemId: string) => void;
  onOpenWiki?: (slug: string, title: string, version?: number) => void;
}

const LAYER_LABEL: Record<string, string> = {
  L1: '记忆·L1',
  L2: '记忆·L2',
  L3: '画像·L3',
  event: '事件'
};

/** 本次回答真实参考来源；只在后端快照存在时渲染，历史消息无快照则不显示。 */
export function AnswerSourceBlock({ citations, onOpenWiki }: Props) {
  const [open, setOpen] = useState(false);
  const [removedHint, setRemovedHint] = useState('');
  if (!citations.length) return null;
  return (
    <div className="answer-sources">
      <button type="button" className="answer-sources-toggle" onClick={() => setOpen((v) => !v)}
        aria-expanded={open}>
        本次参考来源（{citations.length}）{open ? '▾' : '▸'}
      </button>
      {removedHint && <p className="answer-sources-hint" role="status">{removedHint}</p>}
      {open && (
        <ul className="answer-sources-list">
          {citations.map((c, i) => {
            if (c.kind === 'memory') {
              const label = `${LAYER_LABEL[c.layer] ?? '记忆'} · ${c.label}`;
              const removed = c.status === 'removed';
              return (
                <li key={`m-${i}`}>
                  <button type="button" className={`source-chip source-chip-memory${removed ? ' is-removed' : ''}`}
                    onClick={() => {
                      if (removed) {
                        setRemovedHint('该记忆已移除。它不会再出现在之后的回答里。');
                        return;
                      }
                      window.dispatchEvent(new CustomEvent('psyqa:open-memory-item', { detail: { itemId: c.itemId } }));
                    }}>
                    {removed ? `该记忆已移除 · ${label}` : label}
                  </button>
                </li>
              );
            }
            const wikiLabel = `知识·Wiki · ${c.label}`;
            return (
              <li key={`w-${i}`}>
                <button type="button" className="source-chip source-chip-wiki"
                  onClick={() => onOpenWiki?.(c.pageId, c.label, c.version)} disabled={!onOpenWiki}>
                  {wikiLabel}
                  {c.status === 'updated' ? '（参考条目已更新）' : c.status === 'deprecated' ? '（已下架）' : ''}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
