import { Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import { resolveStudentUserId } from '../utils/resolveUserId';
import { getMemoryControl, listMemoryOverrides, MemoryAccessError, setMemoryPaused } from '../db/memoryControlStore';
import { getMemoryItems, mutateMemoryItem, revealMemoryItem, retryMemoryCleanup } from '../services/user/memoryGovernanceService';
import { listWikiPages } from '../services/wiki/wikiStore';
import { deleteUserFact, listUserFacts, supersedeUserFact, updateUserFact, upsertUserFact } from '../services/user/userFactService';
import { createUserEvent, deleteUserEvent, listUserEvents, updateUserEvent } from '../services/user/memoryEventService';
import { ensureUserPortrait, recomputePortraitFull } from '../services/user/memoryPortraitService';
import {
  createThemePage,
  deleteThemePage,
  getUserTimeline,
  listThemePages,
  projectThemePages,
  updateThemePage
} from '../services/user/memoryThemePageService';
import {
  confirmNarrativeVersion,
  generateNarrativeDraft,
  getNarrativeOverview,
  hideNarrativeVersion,
  listNarrativeVersions,
  markNarrativesDirtyForSources,
  rollbackNarrative
} from '../services/user/memoryNarrativeService';
import type { L2EventStatus } from '../types/memoryCenter';

function settings(userId: string) {
  const control = getMemoryControl(userId);
  return { paused: control.paused, revision: control.revision,
    portraitState: control.contentRevision === control.derivedRevision ? 'ready' : 'dirty' };
}

export function getStudentMemoryCenter(req: AuthRequest, res: Response): void {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;
  res.setHeader('Cache-Control', 'no-store, private');
  const result = listWikiPages({ status: 'published', pageSize: 100 });
  const managementAvailable = req.authUser?.role === 'student';
  res.json({
    managementAvailable,
    settings: managementAvailable ? settings(userId) : { paused: true, revision: 0, portraitState: 'ready' },
    memories: managementAvailable ? getMemoryItems(userId) : [],
    pendingCleanup: managementAvailable ? listMemoryOverrides(userId).filter((item) => item.cleanupPending)
      .map((item) => ({ id: item.itemId, status: item.status })) : [],
    wikis: result.items.map((item) => ({ slug: item.slug, title: item.title, summary: item.summary,
      category: item.category, updatedAt: item.updatedAt })),
    wikiTotal: result.total
  });
}

type Action = (req: AuthRequest, userId: string) => unknown | Promise<unknown>;
function memoryAction(action: Action) {
  return async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = resolveStudentUserId(req, res, req.body?.userId);
    if (!userId) return;
    if (!req.authUser) { res.status(401).json({ error: '请登录学生账号后管理个人记忆' }); return; }
    res.setHeader('Cache-Control', 'no-store, private');
    try {
      res.json(await action(req, userId));
    } catch (error) {
      if (error instanceof MemoryAccessError) {
        res.status(error.status).json({ error: error.message });
      } else {
        res.status(503).json({ error: '记忆服务暂时不可用，请稍后重试' });
      }
    }
  };
}

function itemId(req: AuthRequest): string {
  if (typeof req.body?.id !== 'string' || req.body.id.length > 160 || !/^(dialog|fact):.+$/.test(req.body.id)) {
    throw new MemoryAccessError(400, '无效的记忆条目');
  }
  return req.body.id;
}

export const postRevealMemory = memoryAction((req, userId) =>
  revealMemoryItem(userId, itemId(req), req.body?.confirmed === true));

export const patchStudentMemory = memoryAction((req, userId) => {
  if (typeof req.body?.displayText !== 'string') throw new MemoryAccessError(400, '请填写纠正内容');
  return mutateMemoryItem(userId, itemId(req), req.body.displayText, req.body.revision);
});

export const deleteStudentMemory = memoryAction((req, userId) =>
  mutateMemoryItem(userId, itemId(req), null, req.body?.revision));

export const postPauseMemory = memoryAction((req, userId) => {
  if (typeof req.body?.paused !== 'boolean') throw new MemoryAccessError(400, '请指定是否暂停写入');
  setMemoryPaused(userId, req.body.paused, req.body.revision);
  return { settings: settings(userId) };
});

export const postCleanupMemory = memoryAction(async (req, userId) => ({
  complete: await retryMemoryCleanup(userId, itemId(req))
}));

// ---- v2：分层数据（portrait / facts / events / dialogs / wikis）----

export function getStudentMemoryCenterV2(req: AuthRequest, res: Response): void {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;
  res.setHeader('Cache-Control', 'no-store, private');
  const managementAvailable = req.authUser?.role === 'student';
  const result = listWikiPages({ status: 'published', pageSize: 100 });
  const portrait = managementAvailable ? ensureUserPortrait(userId) : null;
  const memories = managementAvailable ? getMemoryItems(userId) : [];
  const allFacts = managementAvailable ? listUserFacts(userId, { includeArchived: true }) : [];
  const allEvents = managementAvailable ? listUserEvents(userId, { includeHidden: true }) : [];
  let themePages = managementAvailable ? listThemePages(userId, { includeHidden: true }) : [];
  if (managementAvailable && !themePages.length && (allFacts.some((f) => f.status === 'active') || allEvents.some((e) => e.status === 'confirmed'))) {
    // 惰性生成草稿投影：有素材但还没有主题页时先投影一次
    themePages = projectThemePages(userId);
  }
  res.json({
    managementAvailable,
    settings: managementAvailable ? settings(userId) : { paused: true, revision: 0, portraitState: 'ready' },
    portrait: portrait
      ? { version: portrait.version, status: portrait.status, triggerReason: portrait.triggerReason,
          dimensions: portrait.dimensions, dirtyDimensions: portrait.dirtyDimensions }
      : null,
    facts: managementAvailable
      ? allFacts.map((f) => ({
          id: f.id, statement: f.fact, category: f.category, status: f.status,
          sensitivity: f.sensitivity, author: f.author, confidence: f.confidence,
          occurrences: f.occurrences, sourceRefs: f.sourceDialogTimes,
          validFrom: f.validFrom, validTo: f.validTo, supersededBy: f.supersededBy,
          revision: f.revision, createdAt: f.createdAt, updatedAt: f.updatedAt
        }))
      : [],
    events: managementAvailable
      ? allEvents.map((e) => ({
          id: e.id, title: e.title, summary: e.summary, startDate: e.startDate, endDate: e.endDate,
          timePrecision: e.timePrecision, themes: e.themes, people: e.people,
          sourceRefs: e.sourceRefs, status: e.status, author: e.author,
          sensitivity: e.sensitivity, includedInAnswer: e.includedInAnswer,
          revision: e.revision, createdAt: e.createdAt, updatedAt: e.updatedAt
        }))
      : [],
    themePages,
    narrativeOverview: managementAvailable ? getNarrativeOverview(userId) : {},
    dialogs: memories.filter((m) => m.kind === 'dialog').map((m) => ({
      ...m,
      linkedFacts: allFacts.filter((f) => f.sourceDialogTimes.includes(m.id.slice(7))).length,
      linkedEvents: allEvents.filter((e) => e.sourceRefs.includes(m.id)).length
    })),
    wikis: result.items.map((item) => ({ slug: item.slug, title: item.title, summary: item.summary,
      category: item.category, updatedAt: item.updatedAt })),
    wikiTotal: result.total,
    pendingCleanup: managementAvailable ? listMemoryOverrides(userId).filter((item) => item.cleanupPending)
      .map((item) => ({ id: item.itemId, status: item.status })) : []
  });
}

function eventId(req: AuthRequest): string {
  const id = req.params?.id ?? req.body?.id;
  if (typeof id !== 'string' || id.length > 120) throw new MemoryAccessError(400, '无效的事件条目');
  return id;
}

export const postMemoryEvent = memoryAction((req, userId) => {
  const body = req.body ?? {};
  if (typeof body.title !== 'string' || !body.title.trim()) throw new MemoryAccessError(400, '请填写事件标题');
  if (typeof body.summary !== 'string') throw new MemoryAccessError(400, '请填写事件摘要');
  if (typeof body.startDate !== 'string' || !body.startDate) throw new MemoryAccessError(400, '请填写事件开始时间');
  return createUserEvent(userId, {
    title: body.title,
    summary: body.summary,
    startDate: body.startDate,
    endDate: typeof body.endDate === 'string' ? body.endDate : undefined,
    timePrecision: ['day', 'month', 'season', 'unknown'].includes(body.timePrecision) ? body.timePrecision : 'unknown',
    themes: Array.isArray(body.themes) ? body.themes.filter((t: unknown) => typeof t === 'string') : undefined,
    people: Array.isArray(body.people) ? body.people.filter((t: unknown) => typeof t === 'string') : undefined,
    sourceRefs: Array.isArray(body.sourceRefs) ? body.sourceRefs.filter((t: unknown) => typeof t === 'string') : undefined,
    sensitivity: body.sensitivity === 'sensitive' ? 'sensitive' : 'normal'
  }, 'user');
});

export const patchMemoryEvent = memoryAction((req, userId) => {
  const body = req.body ?? {};
  const status: L2EventStatus | undefined =
    ['draft', 'confirmed', 'hidden', 'orphaned', 'deleted'].includes(body.status) ? body.status : undefined;
  const event = updateUserEvent(userId, eventId(req), {
    title: typeof body.title === 'string' ? body.title : undefined,
    summary: typeof body.summary === 'string' ? body.summary : undefined,
    startDate: typeof body.startDate === 'string' ? body.startDate : undefined,
    endDate: typeof body.endDate === 'string' ? body.endDate : undefined,
    timePrecision: ['day', 'month', 'season', 'unknown'].includes(body.timePrecision) ? body.timePrecision : undefined,
    includedInAnswer: typeof body.includedInAnswer === 'boolean' ? body.includedInAnswer : undefined,
    status
  });
  if (!event) throw new MemoryAccessError(404, '事件不存在或已删除');
  markNarrativesDirtyForSources(userId, [`event:${eventId(req)}`]);
  return event;
});

export const deleteMemoryEvent = memoryAction((req, userId) => {
  const id = eventId(req);
  if (!deleteUserEvent(userId, id)) throw new MemoryAccessError(404, '事件不存在或已删除');
  // 可选：同时删除调用方点名的关联事实（默认只删事件）
  const factIds = Array.isArray(req.body?.factIds) ? req.body.factIds.filter((f: unknown) => typeof f === 'string') : [];
  for (const fid of factIds) deleteUserFact(userId, fid);
  markNarrativesDirtyForSources(userId, [`event:${id}`, ...factIds.map((fid: string) => `fact:${fid}`)]);
  return { ok: true, deletedFacts: factIds.length };
});

export const postConfirmEvent = memoryAction((req, userId) => {
  const event = updateUserEvent(userId, eventId(req), { status: 'confirmed' });
  if (!event) throw new MemoryAccessError(404, '事件不存在或已删除');
  return event;
});

export const postExcludeEvent = memoryAction((req, userId) => {
  const event = updateUserEvent(userId, eventId(req), { includedInAnswer: false });
  if (!event) throw new MemoryAccessError(404, '事件不存在或已删除');
  return event;
});

const FACT_STATUSES = new Set(['pending_confirm', 'active', 'muted', 'superseded', 'deleted', 'expired']);

function factId(req: AuthRequest): string {
  const id = req.params?.id ?? req.body?.id;
  if (typeof id !== 'string' || id.length > 120) throw new MemoryAccessError(400, '无效的事实条目');
  return id;
}

export const patchMemoryFact = memoryAction((req, userId) => {
  const body = req.body ?? {};
  if (typeof body.fact === 'string' && body.fact.trim()) {
    // 用户纠正：旧事实 superseded，新事实 active
    const result = supersedeUserFact(userId, factId(req), {
      fact: body.fact,
      category: typeof body.category === 'string' ? body.category : undefined
    });
    if (!result) throw new MemoryAccessError(404, '事实不存在或已删除');
    markNarrativesDirtyForSources(userId, [`fact:${factId(req)}`]);
    return result;
  }
  const status = FACT_STATUSES.has(body.status) ? body.status : undefined;
  const fact = updateUserFact(userId, factId(req), { status });
  if (!fact) throw new MemoryAccessError(404, '事实不存在或已删除');
  markNarrativesDirtyForSources(userId, [`fact:${factId(req)}`]);
  return fact;
});

export const deleteMemoryFact = memoryAction((req, userId) => {
  if (!deleteUserFact(userId, factId(req))) throw new MemoryAccessError(404, '事实不存在或已删除');
  markNarrativesDirtyForSources(userId, [`fact:${factId(req)}`]);
  return { ok: true };
});

export const postConfirmFact = memoryAction((req, userId) => {
  const fact = updateUserFact(userId, factId(req), { status: 'active' });
  if (!fact) throw new MemoryAccessError(404, '事实不存在或已删除');
  return fact;
});

export const postMuteFact = memoryAction((req, userId) => {
  const fact = updateUserFact(userId, factId(req), { status: 'muted' });
  if (!fact) throw new MemoryAccessError(404, '事实不存在或已删除');
  return fact;
});

export const postRecomputePortrait = memoryAction((req, userId) => ({
  portrait: recomputePortraitFull(userId)
}));

// ---- M4 主题页与时间线 ----

export function getThemePagesHandler(req: AuthRequest, res: Response): void {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;
  res.setHeader('Cache-Control', 'no-store, private');
  res.json({ themePages: listThemePages(userId, { includeHidden: true }) });
}

export const postThemePage = memoryAction((req, userId) => {
  const body = req.body ?? {};
  if (typeof body.title === 'string' && body.title.trim()) {
    return createThemePage(userId, {
      title: body.title,
      kind: ['theme', 'person', 'period'].includes(body.kind) ? body.kind : 'theme',
      displaySummary: typeof body.displaySummary === 'string' ? body.displaySummary : undefined,
      eventRefs: Array.isArray(body.eventRefs) ? body.eventRefs.filter((t: unknown) => typeof t === 'string') : undefined,
      factRefs: Array.isArray(body.factRefs) ? body.factRefs.filter((t: unknown) => typeof t === 'string') : undefined,
      sensitivity: body.sensitivity === 'sensitive' ? 'sensitive' : 'normal'
    });
  }
  // 无 title：触发一次确定性投影
  return { themePages: projectThemePages(userId) };
});

function themePageId(req: AuthRequest): string {
  const id = req.params?.id ?? req.body?.id;
  if (typeof id !== 'string' || id.length > 120) throw new MemoryAccessError(400, '无效的主题页');
  return id;
}

export const patchThemePage = memoryAction((req, userId) => {
  const body = req.body ?? {};
  const page = updateThemePage(userId, themePageId(req), {
    title: typeof body.title === 'string' ? body.title : undefined,
    displaySummary: typeof body.displaySummary === 'string' ? body.displaySummary : undefined,
    status: ['draft', 'confirmed', 'hidden'].includes(body.status) ? body.status : undefined,
    eventRefs: Array.isArray(body.eventRefs) ? body.eventRefs.filter((t: unknown) => typeof t === 'string') : undefined,
    factRefs: Array.isArray(body.factRefs) ? body.factRefs.filter((t: unknown) => typeof t === 'string') : undefined
  });
  if (!page) throw new MemoryAccessError(404, '主题页不存在');
  return page;
});

export const deleteThemePageHandler = memoryAction((req, userId) => {
  if (!deleteThemePage(userId, themePageId(req))) throw new MemoryAccessError(404, '主题页不存在');
  return { ok: true };
});

export const postConfirmThemePage = memoryAction((req, userId) => {
  const page = updateThemePage(userId, themePageId(req), { status: 'confirmed' });
  if (!page) throw new MemoryAccessError(404, '主题页不存在');
  return page;
});

export const postHideThemePage = memoryAction((req, userId) => {
  const page = updateThemePage(userId, themePageId(req), { status: 'hidden' });
  if (!page) throw new MemoryAccessError(404, '主题页不存在');
  return page;
});

export function getTimelineHandler(req: AuthRequest, res: Response): void {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;
  res.setHeader('Cache-Control', 'no-store, private');
  res.json({ timeline: getUserTimeline(userId) });
}

/** 手动建事实 / 主题页「添加为事实」：author=user，直接 active，校验 4–500 字。 */
export const postMemoryFact = memoryAction((req, userId) => {
  const body = req.body ?? {};
  if (typeof body.fact !== 'string' || !body.fact.trim()) throw new MemoryAccessError(400, '请填写事实内容');
  const text = body.fact.trim();
  if (text.length < 4 || text.length > 500) throw new MemoryAccessError(400, '事实内容需 4–500 字');
  const category = typeof body.category === 'string' ? body.category : 'other';
  const sourceRefs = Array.isArray(body.sourceRefs) ? body.sourceRefs.filter((t: unknown) => typeof t === 'string') : [];
  const fact = upsertUserFact(
    userId,
    { fact: text, category: category as Parameters<typeof upsertUserFact>[1]['category'], confidence: 'high' },
    sourceRefs,
    { status: 'active', author: 'user' }
  );
  if (!fact) throw new MemoryAccessError(400, '事实内容无效');
  return fact;
});

// ---- M4+ 叙事页（LLM Wiki 化：只展示不进 prompt，用户本人审核） ----

function narrativeVersionId(req: AuthRequest): string {
  const id = req.params?.vid ?? req.body?.versionId;
  if (typeof id !== 'string' || !id || id.length > 120) throw new MemoryAccessError(400, '无效的叙事版本条目');
  return id;
}

export const postGenerateNarrative = memoryAction(async (req, userId) => {
  const result = await generateNarrativeDraft(userId, themePageId(req));
  if (!result.version) throw new MemoryAccessError(400, result.error ?? '生成失败');
  return { version: result.version, skipped: result.skipped === true };
});

export function getNarrativeVersionsHandler(req: AuthRequest, res: Response): void {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;
  res.setHeader('Cache-Control', 'no-store, private');
  const pageId = typeof req.params?.id === 'string' ? req.params.id : '';
  if (!pageId) {
    res.status(400).json({ error: '无效的主题页条目' });
    return;
  }
  res.json({ versions: listNarrativeVersions(userId, pageId) });
}

export const postConfirmNarrative = memoryAction((req, userId) => {
  const version = confirmNarrativeVersion(userId, narrativeVersionId(req));
  if (!version) throw new MemoryAccessError(404, '叙事版本不存在或已非草稿');
  return { version };
});

export const postHideNarrative = memoryAction((req, userId) => {
  if (!hideNarrativeVersion(userId, narrativeVersionId(req))) throw new MemoryAccessError(404, '叙事版本不存在');
  return { ok: true };
});

export const postRollbackNarrative = memoryAction((req, userId) => {
  const targetVersion = Number(req.body?.version);
  if (!Number.isInteger(targetVersion) || targetVersion < 1) throw new MemoryAccessError(400, '请指定要回滚的版本号');
  const version = rollbackNarrative(userId, themePageId(req), targetVersion);
  if (!version) throw new MemoryAccessError(404, '目标版本不存在');
  return { version };
});
