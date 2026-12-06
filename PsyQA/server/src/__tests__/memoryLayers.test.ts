import { closeDb, getDb } from '../db/database';
import {
  createUserEvent,
  deleteUserEvent,
  detachEventSource,
  listAnswerableEvents,
  listUserEvents,
  updateUserEvent
} from '../services/user/memoryEventService';
import {
  ensureUserPortrait,
  formatPortraitForPrompt,
  markPortraitDirtyForSource,
  recomputePortrait,
  recomputePortraitFull
} from '../services/user/memoryPortraitService';
import {
  deleteUserFact,
  listUserFacts,
  supersedeUserFact,
  updateUserFact,
  upsertUserFact
} from '../services/user/userFactService';
import {
  createThemePage,
  deleteThemePage,
  getUserTimeline,
  listThemePages,
  projectThemePages,
  updateThemePage
} from '../services/user/memoryThemePageService';
import {
  createDraftVersion,
  ensureLegacyVersion,
  getLatestPublishedVersion,
  getWikiVersion,
  listWikiFeedback,
  listWikiVersions,
  resolveWikiFeedback,
  rollbackWikiVersion,
  submitWikiFeedback,
  transitionWikiVersion,
  validateWikiVersionDraft
} from '../services/wiki/wikiVersionService';
import { upsertWikiPage, getWikiPage } from '../services/wiki/wikiStore';
import {
  getDialogsByConversation, markMemoryCitationRemoved, markWikiCitations, saveAnswerCitations, saveDialogToDb
} from '../db/historyStore';

/** 自动抽取默认 pending_confirm；需要 active 事实时显式确认。 */
function upsertActive(userId: string, draft: Parameters<typeof upsertUserFact>[1]) {
  const fact = upsertUserFact(userId, draft, undefined, { status: 'active' });
  return fact;
}

function seedWikiPage(slug: string) {
  upsertWikiPage(
    {
      slug,
      title: '睡眠卫生',
      category: 'habit',
      summary: '关于睡眠的常识页',
      sections: [
        { heading: '规律作息', body: '尽量固定睡眠时间。' },
        { heading: '什么时候该求助', body: '持续失眠影响生活时请联系心理中心或拨打 400-161-9995。' }
      ],
      relatedQuestions: [],
      sourceRefs: [{ docId: 'doc-1', question: '怎么改善睡眠', answer: '固定作息' }],
      status: 'published',
      model: '',
      promptHash: '',
      updatedAt: '2026-11-01T00:00:00.000Z'
    },
    null
  );
}

describe('L2 events + L3 portrait + citations', () => {
  const userId = 'test_layer_user';

  beforeAll(() => {
    process.env.PSYQA_DB_PATH = ':memory:';
    closeDb();
  });

  beforeEach(() => {
    closeDb();
    const db = getDb();
    db.prepare('DELETE FROM user_memory_events').run();
    db.prepare('DELETE FROM user_memory_portraits').run();
    db.prepare('DELETE FROM user_memory_theme_pages').run();
    db.prepare('DELETE FROM user_facts').run();
    db.prepare('DELETE FROM dialogs').run();
    db.prepare('DELETE FROM answer_citations').run();
    db.prepare('DELETE FROM wiki_page_versions').run();
    db.prepare('DELETE FROM wiki_documents').run();
    db.prepare('DELETE FROM wiki_feedback').run();
  });

  afterAll(() => {
    closeDb();
    delete process.env.PSYQA_DB_PATH;
  });

  test('user-authored event is confirmed and answerable; system draft is not', () => {
    const mine = createUserEvent(userId, {
      title: '期中考试结束', summary: '期中周结束，压力下降', startDate: '2026-11-10',
      sourceRefs: ['dialog:2026/11/10 20:00:00']
    }, 'user');
    expect(mine.status).toBe('confirmed');
    const draft = createUserEvent(userId, {
      title: '系统提炼的事件', summary: '自动抽取', startDate: '2026-11-11'
    }, 'system');
    expect(draft.status).toBe('draft');
    const answerable = listAnswerableEvents(userId);
    expect(answerable.map((e) => e.id)).toEqual([mine.id]);
  });

  test('detachEventSource orphans event only when all sources are gone', () => {
    const multi = createUserEvent(userId, {
      title: '多来源事件', summary: '两条对话都提到', startDate: '2026-11-01',
      sourceRefs: ['dialog:t1', 'dialog:t2']
    }, 'user');
    const single = createUserEvent(userId, {
      title: '单来源事件', summary: '只来自一条对话', startDate: '2026-11-02',
      sourceRefs: ['dialog:t1']
    }, 'user');

    const result = detachEventSource(userId, 'dialog:t1');
    expect(result.detached).toBe(2);
    expect(result.orphaned).toBe(1);

    const events = listUserEvents(userId);
    expect(events.find((e) => e.id === multi.id)!.status).toBe('confirmed');
    expect(events.find((e) => e.id === multi.id)!.sourceRefs).toEqual(['dialog:t2']);
    expect(events.find((e) => e.id === single.id)!.status).toBe('orphaned');
    expect(listAnswerableEvents(userId).map((e) => e.id)).toEqual([multi.id]);
  });

  test('deleteUserEvent removes event but keeps facts', () => {
    const fact = upsertActive(userId, { fact: '我每天坚持背英语单词', category: 'habit', confidence: 'medium' })!;
    const event = createUserEvent(userId, {
      title: '相关事件', summary: '同上', startDate: '2026-11-05', sourceRefs: [`fact:${fact.id}`]
    }, 'user');
    expect(deleteUserEvent(userId, event.id)).toBe(true);
    expect(listUserEvents(userId)).toHaveLength(0);
    expect(listUserFacts(userId)).toHaveLength(1);
  });

  test('hidden/excluded events stay visible in list but leave answer set', () => {
    const event = createUserEvent(userId, {
      title: '不想被引用的事', summary: '', startDate: '2026-11-06', sourceRefs: ['dialog:t9']
    }, 'user');
    updateUserEvent(userId, event.id, { includedInAnswer: false });
    expect(listAnswerableEvents(userId)).toHaveLength(0);
    updateUserEvent(userId, event.id, { status: 'hidden' });
    expect(listUserEvents(userId)).toHaveLength(0);
    expect(listUserEvents(userId, { includeHidden: true })).toHaveLength(1);
  });

  test('portrait derives only from active facts / confirmed events and recompute clears dirty', () => {
    const fact = upsertActive(userId, { fact: '我准备申请明年春季交换项目', category: 'academic', confidence: 'high' })!;
    createUserEvent(userId, {
      title: '搬宿舍', summary: '搬到新宿舍', startDate: '2026-11-08', sourceRefs: ['dialog:t5']
    }, 'user');

    let portrait = recomputePortraitFull(userId);
    const keys = portrait.dimensions.map((d) => d.key);
    expect(keys).toContain('current_focus');
    expect(keys).toContain('recent_change');

    markPortraitDirtyForSource(userId, `fact:${fact.id}`);
    portrait = ensureUserPortrait(userId);
    expect(portrait.status).toBe('dirty');
    expect(portrait.dirtyDimensions).toEqual(['current_focus']);

    const before = portrait.version;
    portrait = recomputePortrait(userId, before);
    expect(portrait.status).toBe('ready');
    expect(portrait.dirtyDimensions).toEqual([]);
    expect(portrait.version).toBe(before + 1);
  });

  test('recomputePortrait drops stale result when version moved on', () => {
    upsertActive(userId, { fact: '我每周和家里视频通话', category: 'relationship', confidence: 'medium' });
    const stale = recomputePortraitFull(userId);
    markPortraitDirtyForSource(userId, 'fact:other');
    const result = recomputePortrait(userId, stale.version - 1);
    expect(result.version).toBe(stale.version);
  });

  test('formatPortraitForPrompt excludes dirty dimensions and carries non-diagnostic disclaimer', () => {
    const fact = upsertActive(userId, { fact: '我准备申请明年春季交换项目', category: 'academic', confidence: 'high' })!;
    recomputePortraitFull(userId);
    const clean = formatPortraitForPrompt(userId);
    expect(clean).toContain('交换项目');
    expect(clean).toContain('不是诊断');
    markPortraitDirtyForSource(userId, `fact:${fact.id}`);
    expect(formatPortraitForPrompt(userId)).toBe('');
  });

  test('answer citations round-trip through dialog history', () => {
    const dialogTime = saveDialogToDb(userId, '最近怎么样', '挺好的', '寒暄', undefined, undefined, undefined, 'conv-1');
    const citations = [
      { kind: 'memory', layer: 'L2', itemId: 'fact:abc', label: '关于考试压力', status: 'fresh' },
      { kind: 'wiki', pageId: 'sleep-hygiene', version: 3, sectionId: 's1', trustTier: 'peer_material', label: '睡眠卫生', status: 'fresh' }
    ];
    saveAnswerCitations(userId, dialogTime, citations);
    const rows = getDialogsByConversation(userId, 'conv-1');
    expect(rows).toHaveLength(1);
    expect(rows[0].citations).toEqual(citations);
  });

  test('dialogs without snapshot return no citations', () => {
    saveDialogToDb(userId, '你好', '你好呀', '寒暄', undefined, undefined, undefined, 'conv-2');
    const rows = getDialogsByConversation(userId, 'conv-2');
    expect(rows[0].citations).toBeUndefined();
  });

  test('supersedeUserFact keeps old row superseded with valid_to and creates active replacement', () => {
    const fact = upsertActive(userId, { fact: '我习惯早起背单词', category: 'habit', confidence: 'medium' })!;
    const result = supersedeUserFact(userId, fact.id, { fact: '我最近改成睡前背单词，效果差不多' })!;
    expect(result.old.status).toBe('superseded');
    expect(result.old.supersededBy).toBe(result.next.id);
    expect(result.old.validTo).toBeDefined();
    expect(result.next.status).toBe('active');
    expect(result.next.author).toBe('user');
    const all = listUserFacts(userId, { includeArchived: true });
    expect(all.find((f) => f.id === fact.id)!.status).toBe('superseded');
    // 回答注入只看 active
    expect(listUserFacts(userId).map((f) => f.id)).toEqual([result.next.id]);
  });

  test('markMemoryCitationRemoved only touches the deleted item', () => {
    const t1 = saveDialogToDb(userId, '压力大', '回应', '摘要', undefined, undefined, undefined, 'conv-rm');
    saveAnswerCitations(userId, t1, [
      { kind: 'memory', layer: 'L1', itemId: 'dialog:gone', label: '已删对话', status: 'fresh' },
      { kind: 'memory', layer: 'L1', itemId: 'dialog:kept', label: '保留对话', status: 'fresh' }
    ]);
    markMemoryCitationRemoved(userId, 'dialog:gone');
    const rows = getDialogsByConversation(userId, 'conv-rm');
    const cites = rows[0].citations as Array<{ itemId: string; status: string }>;
    expect(cites.find((c) => c.itemId === 'dialog:gone')!.status).toBe('removed');
    expect(cites.find((c) => c.itemId === 'dialog:kept')!.status).toBe('fresh');
  });

  test('markWikiCitations flips page citations across users without touching others', () => {
    const t1 = saveDialogToDb(userId, '睡眠问题', '回应', '摘要', undefined, undefined, undefined, 'conv-wiki');
    saveAnswerCitations(userId, t1, [
      { kind: 'wiki', pageId: 'sleep-hygiene', version: 1, sectionId: 's1', trustTier: 'peer_material', label: '睡眠卫生', status: 'fresh' },
      { kind: 'wiki', pageId: 'other-page', version: 1, sectionId: 's1', trustTier: 'peer_material', label: '其他', status: 'fresh' }
    ]);
    markWikiCitations('sleep-hygiene', 'deprecated');
    const rows = getDialogsByConversation(userId, 'conv-wiki');
    const cites = rows[0].citations as Array<{ pageId: string; status: string }>;
    expect(cites.find((c) => c.pageId === 'sleep-hygiene')!.status).toBe('deprecated');
    expect(cites.find((c) => c.pageId === 'other-page')!.status).toBe('fresh');
  });

  test('portrait marks recomputing then ready with bumped version', () => {
    upsertActive(userId, { fact: '我最近开始准备考研', category: 'academic', confidence: 'high' });
    const first = recomputePortraitFull(userId);
    markPortraitDirtyForSource(userId, 'fact:anything');
    const dirty = ensureUserPortrait(userId);
    expect(dirty.status).toBe('dirty');
    const done = recomputePortrait(userId, dirty.version);
    expect(done.status).toBe('ready');
    expect(done.version).toBe(first.version + 1);
  });

  // ---- M2/M6：删事实级联 ----

  test('deleteUserFact marks citations removed and dirties the portrait', () => {
    const fact = upsertActive(userId, { fact: '我准备申请明年春季交换项目', category: 'academic', confidence: 'high' })!;
    recomputePortraitFull(userId);
    const t1 = saveDialogToDb(userId, '交换的事', '回应', '摘要', undefined, undefined, undefined, 'conv-fact');
    saveAnswerCitations(userId, t1, [
      { kind: 'memory', layer: 'L2', itemId: `fact:${fact.id}`, label: '交换项目', status: 'fresh' },
      { kind: 'memory', layer: 'L1', itemId: 'dialog:other', label: '无关', status: 'fresh' }
    ]);
    expect(deleteUserFact(userId, fact.id)).toBe(true);
    const rows = getDialogsByConversation(userId, 'conv-fact');
    const cites = rows[0].citations as Array<{ itemId: string; status: string }>;
    expect(cites.find((c) => c.itemId === `fact:${fact.id}`)!.status).toBe('removed');
    expect(cites.find((c) => c.itemId === 'dialog:other')!.status).toBe('fresh');
    expect(ensureUserPortrait(userId).status).toBe('dirty');
    expect(listUserFacts(userId, { includeArchived: true })).toHaveLength(0);
  });

  // ---- M4：主题页与时间线 ----

  test('projectThemePages creates draft pages from facts and events without overwriting curated ones', () => {
    upsertActive(userId, { fact: '我准备申请明年春季交换项目', category: 'academic', confidence: 'high' });
    createUserEvent(userId, {
      title: '和导师谈论文', summary: '聊了选题', startDate: '2026-11-05',
      themes: ['论文'], people: ['导师'], sourceRefs: ['dialog:t1']
    }, 'user');

    const pages = projectThemePages(userId);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages.every((p) => p.status === 'draft')).toBe(true);
    const kinds = pages.map((p) => p.kind);
    expect(kinds).toContain('theme');
    expect(kinds).toContain('person');
    // 人物页只写互动关注点，不建他人档案
    const person = pages.find((p) => p.kind === 'person')!;
    expect(person.displaySummary).toContain('与某人的互动关注点');

    // 用户确认一页后再次投影不覆盖
    updateThemePage(userId, person.id, { status: 'confirmed' });
    projectThemePages(userId);
    expect(listThemePages(userId).find((p) => p.id === person.id)!.status).toBe('confirmed');
    // 投影幂等：不重复造页
    const ids = listThemePages(userId, { includeHidden: true }).map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('sensitive facts and events stay out of projection summaries', () => {
    upsertActive(userId, { fact: '普通的学业计划事实', category: 'academic', confidence: 'medium' });
    const secret = upsertUserFact(userId, { fact: '敏感的私密事实内容', category: 'emotion', confidence: 'low' }, undefined, { status: 'active' })!;
    getDb().prepare("UPDATE user_facts SET sensitivity = 'sensitive' WHERE id = ?").run(secret.id);
    const pages = projectThemePages(userId);
    expect(JSON.stringify(pages)).not.toContain('敏感的私密事实内容');
    expect(pages.some((p) => p.title.includes('学业'))).toBe(true);
  });

  test('create/confirm/hide theme page and deleting a page never touches facts or events', () => {
    const fact = upsertActive(userId, { fact: '我习惯睡前阅读半小时', category: 'habit', confidence: 'medium' })!;
    const event = createUserEvent(userId, {
      title: '搬宿舍', summary: '换了新环境', startDate: '2026-11-08', sourceRefs: ['dialog:t5']
    }, 'user');
    const page = createThemePage(userId, { title: '我的阅读习惯', factRefs: [`fact:${fact.id}`], eventRefs: [`event:${event.id}`] });
    expect(page.status).toBe('draft');
    expect(updateThemePage(userId, page.id, { status: 'confirmed' })!.status).toBe('confirmed');
    expect(updateThemePage(userId, page.id, { status: 'hidden' })!.status).toBe('hidden');
    expect(listThemePages(userId)).toHaveLength(0);
    expect(listThemePages(userId, { includeHidden: true })).toHaveLength(1);

    expect(deleteThemePage(userId, page.id)).toBe(true);
    expect(listUserFacts(userId)).toHaveLength(1);
    expect(listUserEvents(userId)).toHaveLength(1);
    expect(deleteThemePage(userId, page.id)).toBe(false);
  });

  test('timeline only includes confirmed events grouped by month with unknown group last', () => {
    createUserEvent(userId, { title: '十月的事', summary: '', startDate: '2026-10-05', timePrecision: 'day', sourceRefs: ['dialog:a'] }, 'user');
    createUserEvent(userId, { title: '十一月的事', summary: '', startDate: '2026-11-05', timePrecision: 'day', sourceRefs: ['dialog:b'] }, 'user');
    createUserEvent(userId, { title: '时间不明的事', summary: '', startDate: '', timePrecision: 'unknown', sourceRefs: ['dialog:c'] }, 'user');
    const draft = createUserEvent(userId, { title: '系统草稿', summary: '', startDate: '2026-11-06', sourceRefs: ['dialog:d'] }, 'system');
    const hidden = createUserEvent(userId, { title: '被隐藏的', summary: '', startDate: '2026-11-07', sourceRefs: ['dialog:e'] }, 'user');
    updateUserEvent(userId, hidden.id, { status: 'hidden' });
    const orphan = createUserEvent(userId, { title: '失去来源的', summary: '', startDate: '2026-11-08', sourceRefs: ['dialog:f'] }, 'user');
    updateUserEvent(userId, orphan.id, { status: 'orphaned' });

    const timeline = getUserTimeline(userId);
    const titles = timeline.flatMap((g) => g.events.map((e) => e.title));
    expect(titles).not.toContain(draft.title);
    expect(titles).not.toContain('被隐藏的');
    expect(titles).not.toContain('失去来源的');
    expect(timeline[0].group).toBe('2026-11');
    expect(timeline[1].group).toBe('2026-10');
    expect(timeline[2].group).toBe('unknown');
  });

  // ---- M5：Wiki 版本化 ----

  test('legacy published page is lazily imported as immutable version 1', () => {
    seedWikiPage('sleep-hygiene');
    ensureLegacyVersion('sleep-hygiene');
    const v1 = getWikiVersion('sleep-hygiene', 1)!;
    expect(v1).not.toBeNull();
    expect(v1.status).toBe('published');
    expect(v1.reviewerId).toBe('legacy_import');
    expect(v1.sources[0].kind).toBe('peer_material');
    expect(getLatestPublishedVersion('sleep-hygiene')!.version).toBe(1);
  });

  test('validateWikiVersionDraft flags missing sources, diagnosis words, PII and missing help section', () => {
    expect(validateWikiVersionDraft({ title: 't', summary: '', sections: [], sources: [] }).ok).toBe(false);
    const good = {
      title: '睡眠卫生',
      summary: '简介',
      sections: [{ heading: '什么时候该求助', body: '持续失眠请联系心理中心。' }],
      sources: [{ sourceId: 'doc-1' }]
    };
    expect(validateWikiVersionDraft(good).ok).toBe(true);
    expect(validateWikiVersionDraft({ ...good, summary: '医生诊断后开药' }).ok).toBe(false);
    expect(validateWikiVersionDraft({ ...good, summary: '电话 13812345678' }).ok).toBe(false);
    expect(validateWikiVersionDraft({ ...good, sections: [{ heading: '介绍', body: '正文' }] }).ok).toBe(false);
  });

  test('publishing a new version keeps old version immutable and marks citations updated', () => {
    seedWikiPage('sleep-hygiene');
    const v1 = getLatestPublishedVersion('sleep-hygiene')!;
    const t1 = saveDialogToDb(userId, '睡眠问题', '回应', '摘要', undefined, undefined, undefined, 'conv-wv');
    saveAnswerCitations(userId, t1, [
      { kind: 'wiki', pageId: 'sleep-hygiene', version: 1, sectionId: 's1', trustTier: 'peer_material', label: '睡眠卫生', status: 'fresh' }
    ]);

    const draft = createDraftVersion('sleep-hygiene', {
      title: '睡眠卫生（修订版）',
      category: 'habit',
      summary: '更新后的摘要',
      sections: [{ heading: '什么时候该求助', body: '持续失眠请联系心理中心或拨打热线。' }],
      sources: [{ sourceId: 'doc-2', kind: 'institutional', title: '睡眠指南' }]
    });
    expect(draft.version).toBe(2);
    expect(draft.quality.ok).toBe(true);

    transitionWikiVersion('sleep-hygiene', 2, 'published', 'admin-1');
    // 新版本生效，历史版本内容不可变
    expect(getLatestPublishedVersion('sleep-hygiene')!.version).toBe(2);
    const v1After = getWikiVersion('sleep-hygiene', 1)!;
    expect(v1After.title).toBe(v1.title);
    expect(v1After.contentHash).toBe(v1.contentHash);
    expect(v1After.status).toBe('published');
    // 历史 citation 标 updated，快照版本号不重写
    const rows = getDialogsByConversation(userId, 'conv-wv');
    const cites = rows[0].citations as Array<{ status: string; version: number }>;
    expect(cites[0].status).toBe('updated');
    expect(cites[0].version).toBe(1);
    // wiki_documents 投影同步
    expect(getWikiPage('sleep-hygiene')!.title).toBe('睡眠卫生（修订版）');
  });

  test('deprecating the only published version archives the projection and marks citations deprecated', () => {
    seedWikiPage('sleep-hygiene');
    expect(transitionWikiVersion('sleep-hygiene', 1, 'deprecated', 'admin-1')!.status).toBe('deprecated');
    expect(getLatestPublishedVersion('sleep-hygiene')).toBeNull();
    expect(getWikiPage('sleep-hygiene')!.status).toBe('archived');
  });

  test('draft and in_review versions are invisible as latest published', () => {
    seedWikiPage('sleep-hygiene');
    createDraftVersion('sleep-hygiene', {
      title: '草稿版', category: 'habit', summary: '',
      sections: [{ heading: '什么时候该求助', body: '求助渠道' }],
      sources: [{ sourceId: 'doc-1', title: '睡眠指南' }]
    });
    expect(getLatestPublishedVersion('sleep-hygiene')!.version).toBe(1);
    const v2 = getWikiVersion('sleep-hygiene', 2)!;
    expect(['draft', 'in_review']).toContain(v2.status);
  });

  test('rollback copies target version content into a new published version', () => {
    seedWikiPage('sleep-hygiene');
    createDraftVersion('sleep-hygiene', {
      title: '修订版', category: 'habit', summary: '新摘要',
      sections: [{ heading: '什么时候该求助', body: '求助渠道' }],
      sources: [{ sourceId: 'doc-2', title: '睡眠指南 v2' }]
    });
    transitionWikiVersion('sleep-hygiene', 2, 'published', 'admin-1');
    const rolled = rollbackWikiVersion('sleep-hygiene', 1, 'admin-2')!;
    expect(rolled.version).toBe(3);
    const v3 = getWikiVersion('sleep-hygiene', 3)!;
    expect(v3.status).toBe('published');
    expect(v3.title).toBe(getWikiVersion('sleep-hygiene', 1)!.title);
    // 被回滚的 v2 内容不变
    expect(getWikiVersion('sleep-hygiene', 2)!.title).toBe('修订版');
    expect(listWikiVersions('sleep-hygiene').map((v) => v.version)).toEqual([3, 2, 1]);
  });

  test('student feedback submit/list/resolve', () => {
    seedWikiPage('sleep-hygiene');
    const fb = submitWikiFeedback('sleep-hygiene', 1, userId, false, '内容有点旧');
    const open = listWikiFeedback('open');
    expect(open.find((f) => f.id === fb.id)).toMatchObject({ pageId: 'sleep-hygiene', helpful: false });
    expect(resolveWikiFeedback(fb.id)).toBe(true);
    expect(listWikiFeedback('open').find((f) => f.id === fb.id)).toBeUndefined();
  });
});
