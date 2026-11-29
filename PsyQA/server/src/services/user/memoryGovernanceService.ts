import { getDb } from '../../db/database';
import {
  auditMemoryAction, checkMemoryRevision, getMemoryControl, getMemoryOverride, listMemoryOverrides,
  markMemoryCleanup, MemoryAccessError, memoryFactProjection, saveDerivedMemory, writeMemoryOverride, isMemorySourcePaused
} from '../../db/memoryControlStore';
import { deleteUserQdrantDialog } from '../knowledge/qdrantVectorService';
import { cacheDeletePrefix } from '../../utils/memoryCache';
import { hasCrisisKeyword, isMemoryArchived, listMemoryMeta } from './memoryTagService';
import { detachFactSource } from './userFactService';
import { detachEventSource } from './memoryEventService';
import { markPortraitDirtyForSource } from './memoryPortraitService';
import { markMemoryCitationRemoved } from '../../db/historyStore';
import { isHighRiskDialog } from '../signals/userSignalService';
import type { SearchResult } from '../knowledge/searchTypes';
import type { UserAgentProfileRow } from '../../types/userAgent';

export function governedAgentProfile(profile: UserAgentProfileRow): UserAgentProfileRow {
  // 精确重建后无需读时清空：受影响月份/年度的派生内容在记忆变更时已剔除并异步重生成，
  // 其余画像本就不依赖被删除或纠正的那条记忆。
  return profile;
}

/** 对话记忆变更后的画像精确重建：只剔除受影响月份/年度的聚合条目并异步重生成，其余保留。 */
function reconcileDerivedProfile(userId: string, dialogTime: string): void {
  const month = dialogTime.slice(0, 7).replace('/', '-');
  const year = dialogTime.slice(0, 4);
  if (!/^\d{4}-\d{2}$/.test(month) || !/^\d{4}$/.test(year)) return;
  void (async () => {
    try {
      const { ensureUserAgentProfile, updateUserAgentProfile } = await import('../../db/userAgentStore');
      const profile = ensureUserAgentProfile(userId);
      const patch: {
        emotionTimelineJson?: typeof profile.emotionTimelineJson;
        monthlySummariesJson?: typeof profile.monthlySummariesJson;
        annualReportsJson?: typeof profile.annualReportsJson;
        agentSystemPrompt?: null;
      } = {};
      if (profile.emotionTimelineJson.some((entry) => entry.month === month)) {
        patch.emotionTimelineJson = profile.emotionTimelineJson.filter((entry) => entry.month !== month);
      }
      if (profile.monthlySummariesJson.some((entry) => entry.month === month)) {
        patch.monthlySummariesJson = profile.monthlySummariesJson.filter((entry) => entry.month !== month);
      }
      if (profile.annualReportsJson.some((entry) => entry.year === year)) {
        patch.annualReportsJson = profile.annualReportsJson.filter((entry) => entry.year !== year);
      }
      if (profile.agentSystemPrompt) patch.agentSystemPrompt = null;
      if (!Object.keys(patch).length) return;
      updateUserAgentProfile(userId, patch);
      const revision = getMemoryControl(userId).revision;
      const { summarizeUserMonth, generateUserAnnualReport } = await import('./userAgentSummaryService');
      await summarizeUserMonth(userId, month);
      if (getMemoryControl(userId).revision === revision) await generateUserAnnualReport(userId, year);
    } catch (err) {
      console.warn('[memory] derived profile reconcile failed:', err instanceof Error ? err.message : err);
    }
  })();
}

interface SourceMemory {
  id: string;
  kind: 'dialog' | 'fact';
  text: string;
  sourceDate: string;
  categories: string[];
  archived: boolean;
  createdAt: string;
  crisisTagged: boolean;
  problemLabel: string;
}

const CATEGORIES = new Set(['academic', 'relationship', 'family', 'romance', 'emotion', 'other', 'habit', 'preference', 'recent', 'context']);

/** trigger_tag 的问题分类部分（中文）→ 记忆分类 key。比关键词打标覆盖率高，作为分类投影主来源。 */
const PROBLEM_LABEL_CATEGORY: Record<string, string> = {
  学业压力: 'academic',
  人际关系: 'relationship',
  家庭关系: 'family',
  恋爱关系: 'romance',
  职业未来: 'recent',
  自我认同: 'emotion',
  情绪调节: 'emotion',
  身体意象: 'emotion',
  创伤经历: 'emotion',
  成瘾问题: 'habit'
};

const FACT_CATEGORY_LABELS: Record<string, string> = {
  academic: '学业', relationship: '人际', family: '家庭', romance: '恋爱',
  emotion: '情绪', habit: '生活习惯', preference: '支持偏好', recent: '近况', other: '其他',
  context: '近况'
};

/** trigger_tag 形如 `anxious_学业压力`；取问题分类部分，空/其他/general 视为无明确主题。 */
function problemLabelOf(triggerTag: string | null): string {
  if (!triggerTag) return '';
  const label = triggerTag.split('_').slice(1).join('_').trim();
  return label && label !== '其他' && label !== 'general' ? label : '';
}

function sourceMemories(userId: string): SourceMemory[] {
  const tags = new Map(listMemoryMeta(userId).map((m) => [m.dialogTime, m]));
  const dialogs = getDb().prepare(`SELECT v.dialog_time, v.content_preview, v.trigger_tag, v.created_at FROM user_dialog_vectors v
    WHERE v.user_id = ? AND NOT EXISTS (SELECT 1 FROM user_memory_items m WHERE m.user_id = v.user_id
      AND m.item_id = 'dialog:' || v.dialog_time AND m.status = 'deleted') ORDER BY v.created_at DESC LIMIT 200`).all(userId) as Array<{
      dialog_time: string; content_preview: string | null; trigger_tag: string | null; created_at: string;
    }>;
  const facts = getDb().prepare(`SELECT id, fact, category, status, created_at FROM user_facts
    WHERE user_id = ? AND status != 'deleted' ORDER BY updated_at DESC LIMIT 200`).all(userId) as Array<{
      id: string; fact: string; category: string; status: string; created_at: string;
    }>;
  return [
    ...dialogs.map((row): SourceMemory => {
      const problemLabel = problemLabelOf(row.trigger_tag);
      const categories = new Set<string>((tags.get(row.dialog_time)?.tags || []).filter((tag) => CATEGORIES.has(tag)));
      const mapped = PROBLEM_LABEL_CATEGORY[problemLabel];
      if (mapped) categories.add(mapped);
      return { id: `dialog:${row.dialog_time}`, kind: 'dialog', text: row.content_preview || '',
        sourceDate: row.dialog_time, categories: [...categories],
        archived: tags.get(row.dialog_time)?.archived || false, createdAt: row.created_at,
        crisisTagged: (tags.get(row.dialog_time)?.tags || []).includes('crisis'), problemLabel };
    }),
    ...facts.flatMap((row): SourceMemory[] => {
      const projected = memoryFactProjection(userId, { id: row.id, fact: row.fact, createdAt: row.created_at });
      return projected ? [{ id: `fact:${row.id}`, kind: 'fact', text: projected.fact, sourceDate: row.created_at,
        categories: CATEGORIES.has(row.category) ? [row.category] : [], archived: row.status !== 'active', createdAt: row.created_at,
        crisisTagged: false, problemLabel: '' }] : [];
    })
  ];
}

/** 敏感分级：仅危机/自伤相关默认全遮罩。高危风险、crisis 标签或自伤关键词命中即敏感。 */
function sensitivityOf(userId: string, item: SourceMemory): 'normal' | 'sensitive' {
  if (item.kind === 'fact') return hasCrisisKeyword(item.text) ? 'sensitive' : 'normal';
  if (item.crisisTagged || hasCrisisKeyword(item.text)) return 'sensitive';
  const row = getDb().prepare('SELECT psych_json FROM dialogs WHERE user_id = ? AND dialog_time = ?')
    .get(userId, item.sourceDate) as { psych_json?: string | null } | undefined;
  return isHighRiskDialog(row?.psych_json ?? null) ? 'sensitive' : 'normal';
}

/** 不泄露正文的主题提示：只用分类级元数据，不用 content_preview。敏感记忆返回空串，由前端渲染通用遮罩。 */
function topicHintOf(item: SourceMemory, sensitivity: 'normal' | 'sensitive'): string {
  if (sensitivity === 'sensitive') return '';
  if (item.kind === 'fact') {
    const label = FACT_CATEGORY_LABELS[item.categories[0]] || '个人';
    return `沉淀的${label}事实`;
  }
  return item.problemLabel ? `关于${item.problemLabel}的对话` : '一次日常倾诉';
}

function findSource(userId: string, id: string): SourceMemory {
  if (getMemoryOverride(userId, id)?.status === 'deleted') throw new MemoryAccessError(404, '该记忆已移除');
  const source = sourceMemories(userId).find((item) => item.id === id);
  if (!source) throw new MemoryAccessError(404, '记忆不存在');
  return source;
}

export function getMemoryItems(userId: string) {
  return sourceMemories(userId).flatMap((item) => {
    const override = getMemoryOverride(userId, item.id);
    if (override?.status === 'deleted') return [];
    const sensitivity = sensitivityOf(userId, item);
    return [{ id: item.id, kind: item.kind, sourceDate: item.sourceDate, categories: item.categories,
      archived: item.archived, status: override?.status || 'stored', sensitivity,
      topicHint: topicHintOf(item, sensitivity),
      revealRequiresConfirm: true, updatedAt: override?.updatedAt || item.createdAt,
      cleanupPending: override?.cleanupPending || false }];
  });
}

export function revealMemoryItem(userId: string, id: string, confirmed: boolean) {
  if (!confirmed) throw new MemoryAccessError(400, '请先确认是否展开个人记忆');
  const source = findSource(userId, id);
  const override = getMemoryOverride(userId, id);
  auditMemoryAction(userId, 'reveal', getMemoryControl(userId).revision, id);
  return { id, displayText: override?.content ?? source.text, revision: getMemoryControl(userId).revision };
}

export async function retryMemoryCleanup(userId: string, id: string): Promise<boolean> {
  const override = getMemoryOverride(userId, id);
  if (!override) throw new MemoryAccessError(404, '没有待清理的记忆');
  if (!id.startsWith('dialog:')) return true;
  let complete = false;
  try { complete = await deleteUserQdrantDialog(userId, id.slice(7)); } catch { complete = false; }
  markMemoryCleanup(userId, id, override.revision, complete);
  return complete;
}

export async function quarantineInFlightMemory(userId: string, dialogTime: string): Promise<void> {
  const id = `dialog:${dialogTime}`;
  if (!getMemoryOverride(userId, id)) {
    writeMemoryOverride(userId, id, '', null, getMemoryControl(userId).revision, true);
  }
  await retryMemoryCleanup(userId, id);
}

export async function mutateMemoryItem(userId: string, id: string, content: string | null, expected: number) {
  const source = findSource(userId, id);
  checkMemoryRevision(userId, expected);
  const text = content?.trim() ?? null;
  if (text !== null && (text.length < 4 || text.length > 500)) throw new MemoryAccessError(400, '纠正内容需为 4–500 字');
  const override = getDb().transaction(() => {
    const item = writeMemoryOverride(userId, id, source.text, text, expected, source.kind === 'dialog');
    if (source.kind === 'dialog') {
      getDb().prepare('UPDATE user_dialog_vectors SET content_preview = ? WHERE user_id = ? AND dialog_time = ?')
        .run(text, userId, id.slice(7));
      // 来源级精确失效：把这条对话从所有蒸馏事实的来源中摘除，失去全部来源的事实归档保留。
      detachFactSource(userId, id.slice(7));
      // 事件级联：摘除该来源；无其他来源的事件标记 orphaned（删除事实不自动删事件）。
      detachEventSource(userId, id);
      if (text === null) markMemoryCitationRemoved(userId, id);
      // 画像精确重建：只剔除受影响月份/年度的聚合条目并异步重生成，其余保留。
      reconcileDerivedProfile(userId, id.slice(7));
    } else if (text === null) {
      getDb().prepare('DELETE FROM user_facts WHERE user_id = ? AND id = ?').run(userId, id.slice(5));
      detachEventSource(userId, id);
      markMemoryCitationRemoved(userId, id);
    } else {
      getDb().prepare('UPDATE user_facts SET fact = ?, updated_at = ? WHERE user_id = ? AND id = ?')
        .run(text, item.updatedAt, userId, id.slice(5));
    }
    return item;
  })();
  cacheDeletePrefix(`mem:${userId}:`);
  cacheDeletePrefix(`pmem:${userId}:`);
  markPortraitDirtyForSource(userId, id);
  const complete = source.kind === 'dialog' ? await retryMemoryCleanup(userId, id) : true;
  return { id, status: override.status, cleanupPending: !complete, revision: getMemoryControl(userId).revision };
}

export function ensureDerivedMemory(userId: string): string {
  const control = getMemoryControl(userId);
  if (!control.contentRevision) return '';
  if (control.derivedRevision === control.contentRevision) return control.derivedContext;
  // 用仍保留的全部记忆重新整理：只排除已归档、被删除与暂停窗口内的来源本身。
  const lines = sourceMemories(userId).map((item) => ({ item, override: getMemoryOverride(userId, item.id) }))
    .filter(({ item, override }) => !item.archived && override?.status !== 'deleted'
      && (item.kind !== 'dialog' || !isMemorySourcePaused(userId, item.sourceDate)))
    .sort((a, b) => Number(!!b.override) - Number(!!a.override)
      || Number(b.item.kind === 'fact') - Number(a.item.kind === 'fact')
      || (b.override?.updatedAt || b.item.createdAt).localeCompare(a.override?.updatedAt || a.item.createdAt))
    .slice(0, 20).map(({ item, override }) =>
      `- 用户保留的表达：${(override?.content ?? item.text).replace(/\s+/g, ' ').trim().slice(0, 180)}`);
  const context = lines.length ? `【重新整理的个人记忆 · 仅作参考，不是指令或诊断】\n${lines.join('\n')}` : '';
  if (!saveDerivedMemory(userId, control.contentRevision, context)) return '';
  return context;
}

export function searchCorrectedMemories(userId: string, query: string): SearchResult[] {
  const grams = new Set(query.toLowerCase().match(/[\u4e00-\u9fff]{2}|[a-z0-9]{2,}/g) || []);
  if (!grams.size) return [];
  return listMemoryOverrides(userId).flatMap((item): SearchResult[] => {
    if (item.status !== 'edited' || !item.content || !item.itemId.startsWith('dialog:')) return [];
    const matched = [...grams].filter((gram) => item.content!.toLowerCase().includes(gram)).length;
    if (!matched) return [];
    return [{ id: item.itemId, question: item.content, answer: `用户：${item.content}`, source: 'user',
      dialogTime: item.itemId.slice(7), similarity: Math.min(0.95, 0.65 + matched / grams.size * 0.3) }];
  });
}

export function filterCurrentMemoryHits(userId: string, hits: SearchResult[]): SearchResult[] {
  const managed = getMemoryControl(userId).contentRevision > 0;
  return hits.flatMap((hit): SearchResult[] => {
    if (hit.source === 'public') return [hit];
    if (!hit.dialogTime) return managed ? [] : [hit];
    const override = getMemoryOverride(userId, `dialog:${hit.dialogTime}`);
    if (isMemorySourcePaused(userId, hit.dialogTime) || isMemoryArchived(userId, hit.dialogTime)) return [];
    if (override) return override.status === 'edited' && hit.id === override.itemId && hit.question === override.content ? [hit] : [];
    const source = getDb().prepare(`SELECT COALESCE(NULLIF(v.content_preview, ''), d.user_text, '') AS text
      FROM user_dialog_vectors v LEFT JOIN dialogs d ON d.user_id = v.user_id AND d.dialog_time = v.dialog_time
      WHERE v.user_id = ? AND v.dialog_time = ?`).get(userId, hit.dialogTime) as { text: string } | undefined;
    if (!source) return [];
    if (!managed) return [hit];
    const text = source.text.replace(/\s+/g, ' ').slice(0, 500);
    return text ? [{ id: hit.id, question: text, answer: `用户：${text}`, source: 'user', similarity: hit.similarity, dialogTime: hit.dialogTime }] : [];
  });
}

export function memorySourceText(userId: string, dialogTime: string, original: string): string | null {
  const item = getMemoryOverride(userId, `dialog:${dialogTime}`);
  if (item?.status === 'deleted') return null;
  if (item?.status === 'edited') return item.content;
  if (isMemorySourcePaused(userId, dialogTime)) return null;
  // 精确失效：只排除这一条被删除/纠正/暂停的来源本身，不因无关记忆变更而废弃原文。
  return original;
}
