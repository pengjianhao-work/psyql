import React, { useEffect, useMemo, useRef } from 'react';
import type { MemoryCenterItem, MemoryCenterWiki } from '../api';
import { buildMemoryGraph } from './memoryGraphData';
import { memoryItemTitle } from './MemoryDetailDrawer';

interface Props {
  memories: MemoryCenterItem[];
  wikis: MemoryCenterWiki[];
  onClose: () => void;
  onJump: (nodeId: string) => void;
}

export const MemoryCitationPreview: React.FC<Props> = ({ memories, wikis, onClose, onJump }) => {
  const closeButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const sample = useMemo(() => {
    const graph = buildMemoryGraph(memories, wikis);
    const topic = graph.edges.find((edge) => edge.kind === 'topic');
    const memory = memories.find((item) => item.id === topic?.source) || memories[0] || null;
    const wikiNode = topic ? graph.nodes.find((node) => node.id === topic.target) : null;
    const wiki = wikis.find((item) => `wiki:${item.slug}` === wikiNode?.id) || wikis[0] || null;
    return { memory, wiki, reason: topic?.reason || '' };
  }, [memories, wikis]);

  useEffect(() => {
    closeButton.current?.focus();
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [onClose]);

  const trapTab = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab') return;
    event.stopPropagation();
    const items = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not([disabled]), summary, a[href], [tabindex="0"]') || [])
      .filter((element) => element.getClientRects().length > 0);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return <div className="memory-citation-backdrop" role="presentation" onClick={onClose}>
    <section ref={panel} className="memory-citation-preview" role="dialog" aria-modal="true" aria-labelledby="memory-citation-title" onClick={(event) => event.stopPropagation()} onKeyDown={trapTab}>
      <header>
        <div>
          <span>透明溯源浮层</span>
          <h3 id="memory-citation-title">来源样式示例</h3>
        </div>
        <button ref={closeButton} type="button" onClick={onClose} aria-label="关闭引用效果预览">关闭</button>
      </header>
      <p className="memory-citation-warning">下面是「本次参考来源」在对话中的界面样式预览。它不是一条真实回答，也不表示这些记忆或知识已经被引用。</p>
      {sample.memory || sample.wiki ? <div className="memory-answer-sample">
        <p>如果后续回答参考了你的记忆或自助知识，回答下方会保留可折叠来源，让你能回到这里检查、纠正或阅读。</p>
        <details open>
          <summary>本次参考来源 <span>{Number(!!sample.memory) + Number(!!sample.wiki)} 项</span></summary>
          <div className="memory-citation-chips">
            {sample.memory && <button type="button" onClick={() => onJump(sample.memory!.id)}>
              <small>个人记忆 · 仅你可见</small>
              <strong>{memoryItemTitle(sample.memory)}</strong>
            </button>}
            {sample.wiki && <button type="button" onClick={() => onJump(`wiki:${sample.wiki!.slug}`)}>
              <small>LLM Wiki · 已发布</small>
              <strong>{sample.wiki.title}</strong>
            </button>}
          </div>
        </details>
        {sample.reason && <p className="memory-citation-reason">{sample.reason}</p>}
      </div> : <div className="memory-answer-sample memory-citation-empty"><p>暂无可预览的记忆或知识。先有真实记录后，这里才会显示引用样式。</p></div>}
      <footer>
        <p>点击任意来源 Chip，会关闭浮层并飞向对应星图节点；没有真实引用记录时，系统不会把它伪装成引用。</p>
      </footer>
    </section>
  </div>;
};
