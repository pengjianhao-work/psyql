import React, { lazy, Suspense } from 'react';
import type { MemoryCenterItem, MemoryCenterWiki } from '../api';
import type { MemoryFilterKey, MemoryGraphNode } from './memoryGraphData';

const StarGraph = lazy(() => import('./MemoryStarGraph'));
class GraphBoundary extends React.Component<{ children: React.ReactNode; onFallback: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <div role="status" className="memory-graph-fallback"><h3>星图暂时无法加载</h3><p>列表仍提供完整的查看与管理功能。</p><button type="button" onClick={this.props.onFallback}>返回列表视图</button></div> : this.props.children;
  }
}

export const MemoryGraphPanel: React.FC<{
  memories: MemoryCenterItem[]; wikis: MemoryCenterWiki[];
  filter: MemoryFilterKey; query: string; focusNodeId?: string | null; focusKey?: number; selectedNodeId?: string | null;
  onSelect: (node: MemoryGraphNode) => void; onFallback: () => void;
}> = (props) => <GraphBoundary onFallback={props.onFallback}>
  <Suspense fallback={<div className="memory-graph-loading" role="status"><span />正在加载星图，列表视图随时可用…</div>}><StarGraph {...props} /></Suspense>
</GraphBoundary>;
