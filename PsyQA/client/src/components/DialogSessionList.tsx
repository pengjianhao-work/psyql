import React, { useMemo, useState } from 'react';
import { MemoryCenterDialogItem } from '../api';
import { MEMORY_LABELS, MemoryDetailDrawer } from './MemoryDetailDrawer';

function themeKey(item: MemoryCenterDialogItem): string {
  if (item.sensitivity === 'sensitive') return 'sensitive';
  const cat = item.categories?.[0];
  if (cat) return cat;
  return 'other';
}

function themeLabel(key: string): string {
  if (key === 'sensitive') return '敏感记忆';
  return MEMORY_LABELS[key] || '其他';
}

interface Props {
  userId: string;
  dialogs: MemoryCenterDialogItem[];
  revision: number;
  onChanged: (message?: string) => void;
  query?: string;
  filter?: string;
}

/** 层内匹配：敏感对话不泄漏提示，仅按「敏感」字样匹配。 */
function dialogMatches(item: MemoryCenterDialogItem, query: string): boolean {
  if (!query) return true;
  if (item.sensitivity === 'sensitive') return '敏感'.includes(query) || query.includes('敏感');
  return `${item.topicHint} ${item.sourceDate}`.toLowerCase().includes(query);
}

/** filter（MemoryFilterKey）映射到对话 categories；wiki 不属于对话层。 */
const FILTER_CATEGORIES: Record<string, string[] | null> = {
  all: null,
  current: ['academic', 'emotion', 'context', 'recent'],
  methods: ['habit', 'method', 'preference'],
  preference: ['preference'],
  relationships: ['relationship', 'family', 'romance'],
  wiki: []
};

/**
 * M1 对话来源：默认折叠，展开后按主题线横向串联。
 * 节点只显示日期与主题提示，绝不展示正文；点击打开 MemoryDetailDrawer。
 */
export const DialogSessionList: React.FC<Props> = ({ userId, dialogs, revision, onChanged, query, filter }) => {
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<MemoryCenterDialogItem | null>(null);

  const q = (query ?? '').trim().toLowerCase();
  const allowed = filter ? (FILTER_CATEGORIES[filter] ?? null) : null;
  const visibleDialogs = useMemo(() => dialogs.filter((item) => {
    if (!dialogMatches(item, q)) return false;
    if (!allowed) return true;
    if (!allowed.length) return false;
    return item.categories.some((cat) => allowed.includes(cat));
  }), [dialogs, q, allowed]);

  const lines = useMemo(() => {
    const groups = new Map<string, MemoryCenterDialogItem[]>();
    for (const item of visibleDialogs) {
      const key = themeKey(item);
      const list = groups.get(key) ?? [];
      list.push(item);
      groups.set(key, list);
    }
    return Array.from(groups.entries())
      .map(([key, items]) => ({ key, items: items.slice().sort((a, b) => a.sourceDate.localeCompare(b.sourceDate)) }))
      .sort((a, b) => b.items.length - a.items.length);
  }, [visibleDialogs]);

  return (
    <section className="dialog-session-list">
      <button type="button" className="memory-inline-button dialog-source-toggle" aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}>
        查看来源对话（{dialogs.length} 条）{expanded ? '▾' : '▸'}
      </button>
      {expanded && (
        <div className="memory-thread-lines">
          {!visibleDialogs.length && (
            <div className="memory-empty">
              <strong>{q || filter && filter !== 'all' ? '没有匹配的记录，换个关键词或筛选试试' : '还没有对话记忆'}</strong>
              <p>{q || filter && filter !== 'all' ? '' : '对话沉淀后会出现在这里。'}</p>
            </div>
          )}
          {lines.map((line) => (
            <div key={line.key} className="memory-thread-line">
              <span className="memory-thread-label">{themeLabel(line.key)}<em>{line.items.length}</em></span>
              <div className="memory-thread-track" role="list">
                {line.items.map((item) => (
                  <button key={item.id} type="button" role="listitem" className="memory-thread-node memory-thread-node--button"
                    onClick={() => setSelected(item)}
                    title={item.sensitivity === 'sensitive' ? '已遮罩的敏感记忆' : (item.topicHint || item.sourceDate.slice(0, 10))}>
                    <i />
                    <span className="memory-thread-node-date">{item.sourceDate.slice(0, 10)}</span>
                    <span className="memory-thread-node-hint">{item.sensitivity === 'sensitive' ? '敏感' : (item.topicHint || '对话')}</span>
                    <span className="memory-thread-node-links">
                      {item.linkedFacts ? `事实 ${item.linkedFacts}` : ''}{item.linkedFacts && item.linkedEvents ? ' · ' : ''}{item.linkedEvents ? `事件 ${item.linkedEvents}` : ''}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {selected && (
        <MemoryDetailDrawer
          key={`${userId}:${selected.id}`}
          userId={userId}
          item={selected}
          revision={revision}
          onClose={() => setSelected(null)}
          onChanged={(message) => {
            setSelected(null);
            onChanged(message);
          }}
        />
      )}
    </section>
  );
};
