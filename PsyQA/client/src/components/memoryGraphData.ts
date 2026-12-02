import type { MemoryCenterItem, MemoryCenterWiki } from '../api';

export type MemoryFilterKey = 'all' | 'current' | 'methods' | 'preference' | 'relationships' | 'wiki';
export type MemoryGroupKey = Exclude<MemoryFilterKey, 'all' | 'wiki'>;

export const MEMORY_FILTER_LABELS: Record<MemoryFilterKey, string> = {
  all: '全部', current: '目标近况', methods: '有效方法', preference: '支持偏好', relationships: '重要关系', wiki: 'LLM Wiki'
};

export const MEMORY_GROUP_COLORS: Record<MemoryGroupKey, { main: string; soft: string; text: string }> = {
  current: { main: '#d98a6c', soft: '#f9ece6', text: '#8c4a32' },
  methods: { main: '#4a9079', soft: '#e6f2ee', text: '#235947' },
  preference: { main: '#5b8fb9', soft: '#e8f0f7', text: '#2c5678' },
  relationships: { main: '#c97757', soft: '#f9ece6', text: '#793e29' }
};

export interface MemoryGraphNode {
  id: string;
  kind: 'core' | 'memory' | 'wiki' | 'theme';
  label: string;
  sublabel: string;
  group: MemoryGroupKey | 'core' | 'wiki';
  position: [number, number, number];
  reason: string;
  item?: MemoryCenterItem;
  wiki?: MemoryCenterWiki;
}

export interface MemoryGraphEdge {
  id: string;
  source: string;
  target: string;
  kind: 'ownership' | 'topic';
  verified: boolean;
  reason: string;
}

const GROUP_BY_CATEGORY: Record<string, MemoryGroupKey> = {
  academic: 'current', context: 'current', emotion: 'current',
  habit: 'methods', other: 'methods', preference: 'preference',
  relationship: 'relationships', family: 'relationships', romance: 'relationships'
};

const MEMORY_CATEGORY_LABELS: Record<string, string> = {
  academic: '学业', context: '近况', emotion: '情绪', habit: '生活习惯', other: '其他',
  preference: '支持偏好', relationship: '人际', family: '家庭', romance: '恋爱'
};

const WIKI_TOPIC_BY_GROUP: Record<MemoryGroupKey, string[]> = {
  current: ['academic_stress', 'career_future', 'emotion_regulation'],
  methods: ['emotion_regulation', 'addiction', 'self_identity'],
  preference: ['emotion_regulation', 'self_identity', 'interpersonal'],
  relationships: ['interpersonal', 'family_relationship', 'romantic_relationship']
};

export const WIKI_CATEGORY_LABELS: Record<string, string> = {
  academic_stress: '学业压力',
  addiction: '行为成瘾',
  body_image: '身体意象',
  career_future: '职业与未来',
  emotion_regulation: '情绪调节',
  family_relationship: '家庭关系',
  interpersonal: '人际关系',
  romantic_relationship: '亲密关系',
  self_identity: '自我认同',
  trauma: '创伤与复原'
};

const GROUP_ANGLES: Record<MemoryGroupKey, number> = {
  current: Math.PI * 0.18,
  methods: Math.PI * 0.68,
  preference: -Math.PI * 0.82,
  relationships: -Math.PI * 0.32
};

const WIKI_GROUP_BY_CATEGORY: Record<string, MemoryGroupKey> = Object.entries(WIKI_TOPIC_BY_GROUP).reduce(
  (acc, [group, categories]) => {
    categories.forEach((category) => {
      if (!acc[category]) acc[category] = group as MemoryGroupKey;
    });
    return acc;
  },
  {} as Record<string, MemoryGroupKey>
);

export function wikiCategoryLabel(category: string): string {
  return WIKI_CATEGORY_LABELS[category] || '心理科普';
}

export function memoryGroup(item: MemoryCenterItem): MemoryGroupKey {
  for (const category of item.categories) {
    const group = GROUP_BY_CATEGORY[category];
    if (group) return group;
  }
  return item.kind === 'fact' ? 'methods' : 'current';
}

export function matchesMemoryFilter(item: MemoryCenterItem, filter: MemoryFilterKey): boolean {
  if (filter === 'all') return true;
  if (filter === 'wiki') return false;
  return memoryGroup(item) === filter;
}

export function matchesWikiFilter(filter: MemoryFilterKey): boolean {
  return filter === 'all' || filter === 'wiki';
}

function memoryLabel(item: MemoryCenterItem): string {
  const category = item.categories.map((c) => MEMORY_CATEGORY_LABELS[c]).find(Boolean);
  if (item.sensitivity === 'sensitive') {
    const prefix = item.kind === 'fact' ? '沉淀' : '对话';
    return category ? `${prefix} · ${category}` : (item.kind === 'fact' ? '受保护沉淀' : '受保护对话');
  }
  if (item.topicHint) return item.topicHint;
  const prefix = item.kind === 'fact' ? '沉淀' : '对话';
  return category ? `${prefix} · ${category}` : (item.kind === 'fact' ? '沉淀记忆' : '对话记忆');
}

function memoryPosition(group: MemoryGroupKey, slot: number, totalInGroup: number): [number, number, number] {
  const center = GROUP_ANGLES[group];
  const spread = Math.min(1.08, 0.34 + totalInGroup * 0.11);
  const ratio = totalInGroup <= 1 ? 0 : slot / (totalInGroup - 1) - 0.5;
  const angle = center + ratio * spread + Math.sin(slot * 2.3) * 0.08;
  const band = slot % 3;
  const radius = 3.55 + band * 0.72 + ((slot % 2) * 0.18);
  const y = (((slot * 5) % 7) - 3) * 0.48 + (group === 'current' || group === 'preference' ? 0.25 : -0.2);
  const depthWave = Math.cos(slot * 1.47) * 0.28;
  return [Math.cos(angle) * radius, y, Math.sin(angle) * radius * 0.84 + depthWave];
}

function wikiPosition(wiki: MemoryCenterWiki, slot: number, totalInGroup: number, group: MemoryGroupKey): [number, number, number] {
  const center = GROUP_ANGLES[group];
  const spread = Math.min(1.16, 0.38 + totalInGroup * 0.12);
  const ratio = totalInGroup <= 1 ? 0 : slot / (totalInGroup - 1) - 0.5;
  const angle = center + ratio * spread + (wiki.slug.length % 3 - 1) * 0.09;
  const band = slot % 3;
  const radius = 6.75 + band * 0.68;
  const y = (((slot * 3) % 7) - 3) * 0.44;
  const depthWave = Math.sin(slot * 1.53 + 0.3) * 0.34;
  return [Math.cos(angle) * radius, y, Math.sin(angle) * radius * 0.74 + depthWave];
}

function topicReason(node: MemoryGraphNode, wiki: MemoryCenterWiki): string {
  const group = node.group as MemoryGroupKey;
  return `主题关联候选：这条记忆被归入「${MEMORY_FILTER_LABELS[group]}」，与知识分类「${wikiCategoryLabel(wiki.category)}」相近。它不是历史引用记录，也不表示 AI 已经引用过该条目。`;
}

function prioritizeMatches<T>(items: T[], cap: number, query: string, text: (item: T) => string): T[] {
  if (!query.trim()) return items.slice(0, cap);
  const needle = query.trim().toLowerCase();
  const matched = items.filter((item) => text(item).includes(needle));
  const rest = items.filter((item) => !text(item).includes(needle));
  return [...matched, ...rest].slice(0, cap);
}

export function buildMemoryGraph(memories: MemoryCenterItem[], wikis: MemoryCenterWiki[], query = '') {
  const visibleMemories = prioritizeMatches(memories, 24, query, memorySearchText);
  const visibleWikis = prioritizeMatches(wikis, 20, query, wikiSearchText);
  const nodes: MemoryGraphNode[] = [{
    id: 'core-me', kind: 'core', label: '关于我', sublabel: '核心记忆锚点', group: 'core', position: [0, 0, 0],
    reason: '个人记忆归属锚点。这里的记录不是诊断，也不代表你已经确认。'
  }];
  const edges: MemoryGraphEdge[] = [];

  const memoryCounts: Record<MemoryGroupKey, number> = { current: 0, methods: 0, preference: 0, relationships: 0 };
  const memoryGroupTotals: Record<MemoryGroupKey, number> = { current: 0, methods: 0, preference: 0, relationships: 0 };
  visibleMemories.forEach((item) => { memoryGroupTotals[memoryGroup(item)] += 1; });

  visibleMemories.forEach((item) => {
    const group = memoryGroup(item);
    const slot = memoryCounts[group]++;
    const node: MemoryGraphNode = {
      id: item.id, kind: 'memory', label: memoryLabel(item), sublabel: item.sourceDate.slice(5, 16), group,
      position: memoryPosition(group, slot, memoryGroupTotals[group]),
      reason: `真实归属关系：这条记录属于当前学生账号，按已有话题标签归入「${MEMORY_FILTER_LABELS[group]}」。已保存不等于已确认。`,
      item
    };
    nodes.push(node);
    edges.push({ id: `own:${item.id}`, source: 'core-me', target: item.id, kind: 'ownership', verified: true, reason: node.reason });
  });

  const groupKeys: MemoryGroupKey[] = ['current', 'methods', 'preference', 'relationships'];
  groupKeys.forEach((group) => {
    const count = memoryGroupTotals[group];
    if (!count) return;
    const angle = GROUP_ANGLES[group];
    nodes.push({
      id: `theme:${group}`, kind: 'theme',
      label: MEMORY_FILTER_LABELS[group],
      sublabel: `${count} 条记忆 · 点击进入`,
      group,
      position: [Math.cos(angle) * 5.7, 0.32, Math.sin(angle) * 5.7 * 0.84],
      reason: `主题枢纽：归入「${MEMORY_FILTER_LABELS[group]}」的 ${count} 条真实记忆。点击进入该主题分支，再逐层查看每条对话。`
    });
    edges.push({
      id: `hub:${group}`, source: 'core-me', target: `theme:${group}`, kind: 'ownership', verified: true,
      reason: `主题归属：「${MEMORY_FILTER_LABELS[group]}」是你的一个记忆主题分支。`
    });
  });
  const wikiGroupOf = (wiki: MemoryCenterWiki, index: number): MemoryGroupKey =>
    WIKI_GROUP_BY_CATEGORY[wiki.category] || groupKeys[index % groupKeys.length];
  const wikiCounts: Record<MemoryGroupKey, number> = { current: 0, methods: 0, preference: 0, relationships: 0 };
  const wikiTotals: Record<MemoryGroupKey, number> = { current: 0, methods: 0, preference: 0, relationships: 0 };
  visibleWikis.forEach((wiki, index) => { wikiTotals[wikiGroupOf(wiki, index)] += 1; });

  visibleWikis.forEach((wiki, index) => {
    const group = wikiGroupOf(wiki, index);
    const slot = wikiCounts[group]++;
    nodes.push({
      id: `wiki:${wiki.slug}`, kind: 'wiki', label: wiki.title, sublabel: wikiCategoryLabel(wiki.category), group: 'wiki',
      position: wikiPosition(wiki, slot, wikiTotals[group], group),
      reason: '已发布知识条目。它出现在星图中外环，不代表你曾阅读、引用或使用它。', wiki
    });
  });

  const wikiUse = new Map<string, number>();
  const memoryNodes = nodes.filter((node) => node.kind === 'memory');
  const wikiNodes = nodes.filter((node) => node.kind === 'wiki');
  memoryNodes.forEach((memory) => {
    const wanted = new Set(WIKI_TOPIC_BY_GROUP[memory.group as MemoryGroupKey] || []);
    const target = wikiNodes.find((wiki) => wanted.has(wiki.wiki?.category || '') && (wikiUse.get(wiki.id) || 0) < 2);
    if (!target) return;
    wikiUse.set(target.id, (wikiUse.get(target.id) || 0) + 1);
    edges.push({ id: `topic:${memory.id}:${target.id}`, source: memory.id, target: target.id, kind: 'topic', verified: false, reason: topicReason(memory, target.wiki!) });
  });

  return { nodes, edges, shownMemories: visibleMemories.length, shownWikis: visibleWikis.length };
}

export function memorySearchText(item: MemoryCenterItem): string {
  const categoryText = item.categories.map((category) => MEMORY_CATEGORY_LABELS[category] || category).join(' ');
  return `${memoryLabel(item)} ${item.sourceDate} ${item.categories.join(' ')} ${categoryText} ${MEMORY_FILTER_LABELS[memoryGroup(item)]}`.toLowerCase();
}

export function wikiSearchText(wiki: MemoryCenterWiki): string {
  return `${wiki.title} ${wiki.summary} ${wiki.category} ${wikiCategoryLabel(wiki.category)}`.toLowerCase();
}
