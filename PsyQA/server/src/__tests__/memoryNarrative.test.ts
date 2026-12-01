import { closeDb, getDb } from '../db/database';
import { upsertUserFact } from '../services/user/userFactService';
import {
  confirmNarrativeVersion,
  generateNarrativeDraft,
  getNarrativeOverview,
  hideNarrativeVersion,
  listNarrativeVersions,
  markNarrativesDirtyForSources,
  rollbackNarrative,
  validateNarrative
} from '../services/user/memoryNarrativeService';

const userId = 'test_narrative_user';
const pageId = 'tp_test_page';

function seedThemePage(factRefs: string[] = [], eventRefs: string[] = []) {
  getDb()
    .prepare(
      'INSERT OR REPLACE INTO user_memory_theme_pages (id, user_id, title, kind, status, display_summary, event_refs_json, fact_refs_json, sensitivity, revision, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,0,?,?)'
    )
    .run(
      pageId,
      userId,
      '学业印象',
      'theme',
      'confirmed',
      '围绕学业的整理',
      JSON.stringify(eventRefs),
      JSON.stringify(factRefs),
      'normal',
      new Date().toISOString(),
      new Date().toISOString()
    );
}

function seedVersion(
  version: number,
  status: 'draft' | 'confirmed' | 'hidden',
  sourceIds: string[],
  opts: { stale?: number; title?: string } = {}
): string {
  const id = `nvr_test_v${version}_${status}`;
  getDb()
    .prepare(
      'INSERT INTO user_memory_narrative_versions (id, user_id, page_id, version, title, sections_json, source_ids_json, source_fingerprint, status, stale, error, created_at, confirmed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)'
    )
    .run(
      id,
      userId,
      pageId,
      version,
      opts.title ?? `叙事 v${version}`,
      JSON.stringify([{ heading: '发生了什么', body: '这学期期末考试周连续熬夜。', sourceRefs: sourceIds }]),
      JSON.stringify(sourceIds),
      `fp_${version}`,
      status,
      opts.stale ?? 0,
      '',
      new Date().toISOString(),
      status === 'confirmed' ? new Date().toISOString() : null
    );
  return id;
}

const VALID_OUTPUT = JSON.stringify({
  title: '期末季的日子',
  sections: [
    { heading: '发生了什么', body: '期末周连续熬夜复习，压力很大。', sourceRefs: ['fact:f1'] },
    { heading: '我如何应对', body: '试着把任务拆成小块来完成。', sourceRefs: ['fact:f1', 'event:e1'] }
  ]
});

describe('memory narrative validation', () => {
  it('合法输出通过校验', () => {
    const result = validateNarrative(VALID_OUTPUT, ['fact:f1', 'event:e1']);
    expect(result.ok).toBe(true);
    expect(result.draft?.sections).toHaveLength(2);
  });

  it('容忍代码围栏包裹', () => {
    const result = validateNarrative('```json\n' + VALID_OUTPUT + '\n```', ['fact:f1', 'event:e1']);
    expect(result.ok).toBe(true);
  });

  it('诊断类表述被拒', () => {
    const bad = JSON.stringify({
      title: '测试',
      sections: [{ heading: '发生了什么', body: '你可能有轻度的抑郁倾向需要诊断。', sourceRefs: ['fact:f1'] }]
    });
    expect(validateNarrative(bad, ['fact:f1']).ok).toBe(false);
  });

  it('药物表述被拒', () => {
    const bad = JSON.stringify({
      title: '测试',
      sections: [{ heading: '什么对我有用', body: '可以试试吃点药调整睡眠。', sourceRefs: ['fact:f1'] }]
    });
    const result = validateNarrative(bad, ['fact:f1']);
    expect(result.ok).toBe(false);
    expect(result.errors.join()).toContain('药物');
  });

  it('临床标签被拒', () => {
    const bad = JSON.stringify({
      title: '测试',
      sections: [{ heading: '发生了什么', body: '那段时间像是焦虑症的表现。', sourceRefs: ['fact:f1'] }]
    });
    expect(validateNarrative(bad, ['fact:f1']).ok).toBe(false);
  });

  it('缺来源锚点被拒', () => {
    const bad = JSON.stringify({
      title: '测试',
      sections: [{ heading: '发生了什么', body: '正常的叙事。', sourceRefs: [] }]
    });
    expect(validateNarrative(bad, ['fact:f1']).ok).toBe(false);
  });

  it('引用未提供的来源 id 被拒（防编造）', () => {
    const bad = JSON.stringify({
      title: '测试',
      sections: [{ heading: '发生了什么', body: '正常的叙事。', sourceRefs: ['fact:not_provided'] }]
    });
    expect(validateNarrative(bad, ['fact:f1']).ok).toBe(false);
  });

  it('非 JSON 输出被拒', () => {
    expect(validateNarrative('这不是 JSON', ['fact:f1']).ok).toBe(false);
  });
});

describe('memory narrative versions', () => {
  beforeAll(() => {
    process.env.PSYQA_DB_PATH = ':memory:';
    closeDb();
  });

  beforeEach(() => {
    closeDb();
    const db = getDb();
    db.prepare('DELETE FROM user_memory_narrative_versions').run();
    db.prepare('DELETE FROM user_memory_theme_pages').run();
    db.prepare('DELETE FROM user_facts').run();
  });

  it('生成：主题页不存在时报错', async () => {
    const result = await generateNarrativeDraft(userId, 'tp_missing');
    expect(result.version).toBeNull();
    expect(result.error).toContain('不存在');
  });

  it('生成：无可用来源时报错', async () => {
    seedThemePage();
    const result = await generateNarrativeDraft(userId, pageId);
    expect(result.version).toBeNull();
    expect(result.error).toContain('暂无可用来源');
  });

  it('sensitive 事实不进生成输入', async () => {
    const fact = upsertUserFact(
      userId,
      { fact: '家庭里发生了很难过的事', category: 'family', confidence: 'high' },
      undefined,
      { status: 'active' }
    );
    expect(fact).not.toBeNull();
    if (!fact) return;
    getDb().prepare('UPDATE user_facts SET sensitivity = ? WHERE id = ?').run('sensitive', fact.id);
    seedThemePage([`fact:${fact.id}`]);
    const result = await generateNarrativeDraft(userId, pageId);
    expect(result.version).toBeNull();
    expect(result.error).toContain('暂无可用来源');
  });

  it('confirm：draft 转正且旧 confirmed 退役为 hidden', () => {
    seedThemePage();
    const oldId = seedVersion(1, 'confirmed', ['fact:f1']);
    const draftId = seedVersion(2, 'draft', ['fact:f1']);
    const confirmed = confirmNarrativeVersion(userId, draftId);
    expect(confirmed?.status).toBe('confirmed');
    const versions = listNarrativeVersions(userId, pageId);
    expect(versions.find((v) => v.id === oldId)?.status).toBe('hidden');
    expect(versions.find((v) => v.id === draftId)?.status).toBe('confirmed');
  });

  it('confirm：非 draft 不可重复确认', () => {
    seedThemePage();
    const id = seedVersion(1, 'confirmed', ['fact:f1']);
    expect(confirmNarrativeVersion(userId, id)).toBeNull();
  });

  it('hide：任意版本可隐藏且不删数据', () => {
    seedThemePage();
    const id = seedVersion(1, 'confirmed', ['fact:f1']);
    expect(hideNarrativeVersion(userId, id)).toBe(true);
    const versions = listNarrativeVersions(userId, pageId);
    expect(versions).toHaveLength(1);
    expect(versions[0].status).toBe('hidden');
  });

  it('rollback：复制旧版本为新 draft，旧版本不动', () => {
    seedThemePage();
    seedVersion(1, 'hidden', ['fact:f1'], { title: '旧版叙事' });
    seedVersion(2, 'confirmed', ['fact:f1']);
    const rolled = rollbackNarrative(userId, pageId, 1);
    expect(rolled).not.toBeNull();
    expect(rolled?.version).toBe(3);
    expect(rolled?.status).toBe('draft');
    expect(rolled?.title).toBe('旧版叙事');
    const versions = listNarrativeVersions(userId, pageId);
    expect(versions).toHaveLength(3);
    expect(versions.find((v) => v.version === 1)?.status).toBe('hidden');
    expect(versions.find((v) => v.version === 2)?.status).toBe('confirmed');
  });

  it('级联标脏：只标引用交集的 confirmed，draft 不受影响', () => {
    seedThemePage();
    seedVersion(1, 'confirmed', ['fact:f1']);
    seedVersion(2, 'confirmed', ['fact:f2']);
    seedVersion(3, 'draft', ['fact:f1']);
    const marked = markNarrativesDirtyForSources(userId, ['fact:f1']);
    expect(marked).toBe(1);
    const versions = listNarrativeVersions(userId, pageId);
    expect(versions.find((v) => v.version === 1)?.stale).toBe(true);
    expect(versions.find((v) => v.version === 2)?.stale).toBe(false);
    expect(versions.find((v) => v.version === 3)?.stale).toBe(false);
  });

  it('confirm 后 stale 清零', () => {
    seedThemePage();
    const id = seedVersion(1, 'draft', ['fact:f1'], { stale: 1 });
    confirmNarrativeVersion(userId, id);
    expect(listNarrativeVersions(userId, pageId)[0].stale).toBe(false);
  });

  it('getNarrativeOverview：取每页最高版本，hidden 跳过', () => {
    seedThemePage();
    seedVersion(1, 'hidden', ['fact:f1']);
    seedVersion(2, 'confirmed', ['fact:f1']);
    const overview = getNarrativeOverview(userId);
    expect(overview[pageId]?.version).toBe(2);
    expect(overview[pageId]?.status).toBe('confirmed');
  });

  it('租户隔离：他人版本的 confirm/hide/dirty 不可见', () => {
    seedThemePage();
    const id = seedVersion(1, 'draft', ['fact:f1']);
    expect(confirmNarrativeVersion('other_user', id)).toBeNull();
    expect(hideNarrativeVersion('other_user', id)).toBe(false);
    expect(markNarrativesDirtyForSources('other_user', ['fact:f1'])).toBe(0);
  });
});
