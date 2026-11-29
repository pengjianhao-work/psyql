import { closeDb, getDb } from '../db/database';
import { getMemoryItems, revealMemoryItem, mutateMemoryItem, ensureDerivedMemory, filterCurrentMemoryHits } from '../services/user/memoryGovernanceService';
import { canWriteDialogMemory, isOriginalMemoryAllowed, writeMemoryOverride } from '../db/memoryControlStore';
import { getStructuredPsychTimeline } from '../services/common/historyManager';
import { deleteUserQdrantDialog } from '../services/knowledge/qdrantVectorService';
import { listUserFacts, upsertUserFact, formatUserFactsForPrompt } from '../services/user/userFactService';
jest.mock('../services/knowledge/qdrantVectorService', () => ({ deleteUserQdrantDialog: jest.fn() }));
import { getMemoryControl, setMemoryPaused } from '../db/memoryControlStore';

beforeEach(() => {
  process.env.PSYQA_DB_PATH = ':memory:';
  closeDb();
});
afterAll(() => {
  closeDb();
  delete process.env.PSYQA_DB_PATH;
});

function seedDialog(userId = 'student-a', time = '2026/11/01 10:00:00', text = '睡前呼吸练习帮助我放松', triggerTag: string | null = null) {
  getDb().prepare(`INSERT INTO user_dialog_vectors(user_id, dialog_time, chroma_id, collection_name, content_preview, trigger_tag, created_at)
    VALUES (?, ?, 'split-vector', 'user_memory', ?, ?, '2026-11-01')`).run(userId, time, text, triggerTag);
  return `dialog:${time}`;
}

it('masks content until confirmed and corrects memory without changing historical conversation', async () => {
  const id = seedDialog();
  expect(getMemoryItems('student-a')[0]).toMatchObject({ id, sensitivity: 'normal', revealRequiresConfirm: true, topicHint: '一次日常倾诉' });
  expect(JSON.stringify(getMemoryItems('student-a'))).not.toContain('睡前呼吸');
  expect(() => revealMemoryItem('student-a', id, false)).toThrow('请先确认');
  expect(() => revealMemoryItem('student-b', id, true)).toThrow('记忆不存在');
  expect(revealMemoryItem('student-a', id, true).displayText).toContain('睡前呼吸');
  jest.mocked(deleteUserQdrantDialog).mockResolvedValue(false);
  const result = await mutateMemoryItem('student-a', id, '散步比呼吸练习更适合我', 0);
  expect(result.cleanupPending).toBe(true);
  expect(revealMemoryItem('student-a', id, true).displayText).toBe('散步比呼吸练习更适合我');
  expect(isOriginalMemoryAllowed('student-a', id.slice(7))).toBe(false);
  expect(canWriteDialogMemory('student-a', id.slice(7), 0)).toBe(false);
  expect(ensureDerivedMemory('student-a')).toContain('散步比呼吸练习更适合我');
  expect(ensureDerivedMemory('student-a')).not.toContain('睡前呼吸练习帮助我放松');
});

it('deletion remains excluded when vector cleanup fails and is scoped to the student', async () => {
  const id = seedDialog();
  seedDialog('student-b');
  jest.mocked(deleteUserQdrantDialog).mockResolvedValue(false);
  const result = await mutateMemoryItem('student-a', id, null, 0);
  expect(result.cleanupPending).toBe(true);
  expect(getMemoryItems('student-a')).toHaveLength(0);
  expect(getMemoryItems('student-b')).toHaveLength(1);
  expect(() => revealMemoryItem('student-a', id, true)).toThrow('已移除');
  expect(ensureDerivedMemory('student-a')).not.toContain('睡前呼吸');
  expect(jest.mocked(deleteUserQdrantDialog)).toHaveBeenCalledWith('student-a', id.slice(7));
});

it('does not recycle old assistant interpretations through retained vectors after a mutation', async () => {
  const removed = seedDialog();
  seedDialog('student-a', '2026/11/02 10:00:00', '只保留自己的新表达');
  await mutateMemoryItem('student-a', removed, null, 0);
  const hits = filterCurrentMemoryHits('student-a', [{ id: 'retained-split', dialogTime: '2026/11/02 10:00:00',
    source: 'user', similarity: 0.9, question: '旧的自动解释', answer: '助理：已经移除的私密结论' }]);
  expect(hits[0].answer).toBe('用户：只保留自己的新表达');
  expect(JSON.stringify(hits)).not.toContain('私密结论');
});

it('stops using old distilled facts after a source is removed', async () => {
  const id = seedDialog();
  upsertUserFact('student-a', { fact: '这是一条旧的蒸馏记忆', category: 'habit', confidence: 'high' }, id.slice(7), { status: 'active' });
  expect(listUserFacts('student-a')).toHaveLength(1);
  const result = await mutateMemoryItem('student-a', id, null, 0);
  expect(formatUserFactsForPrompt('student-a')).not.toContain('旧的蒸馏记忆');
  expect(ensureDerivedMemory('student-a')).not.toContain('旧的蒸馏记忆');
  expect(JSON.stringify(result)).not.toContain('derivedContext');
});

it('keeps corroborated facts when only one of several sources is removed', async () => {
  const removed = seedDialog('student-a', '2026/11/01 10:00:00', '被移除的来源');
  seedDialog('student-a', '2026/11/02 10:00:00', '仍然保留的来源');
  upsertUserFact('student-a', { fact: '用户睡前习惯散步放松', category: 'habit', confidence: 'high' },
    ['2026/11/01 10:00:00', '2026/11/02 10:00:00'], { status: 'active' });
  upsertUserFact('student-a', { fact: '用户只被移除来源支持的偏好', category: 'preference', confidence: 'low' },
    ['2026/11/01 10:00:00'], { status: 'active' });
  jest.mocked(deleteUserQdrantDialog).mockResolvedValue(true);
  await mutateMemoryItem('student-a', removed, null, 0);
  const facts = listUserFacts('student-a');
  expect(facts.map((fact) => fact.fact)).toEqual(['用户睡前习惯散步放松']);
  expect(facts[0].sourceDialogTimes).toEqual(['2026/11/02 10:00:00']);
  expect(formatUserFactsForPrompt('student-a')).toContain('散步放松');
  // 归档而非物理删除：用户仍可在中心看到并彻底移除
  expect(getMemoryItems('student-a').some((item) => item.kind === 'fact' && item.archived)).toBe(true);
});

it('does not invalidate unrelated older facts after any mutation', async () => {
  upsertUserFact('student-a', { fact: '用户长期保持晨跑习惯', category: 'habit', confidence: 'high' }, undefined, { status: 'active' });
  const id = seedDialog();
  jest.mocked(deleteUserQdrantDialog).mockResolvedValue(true);
  await mutateMemoryItem('student-a', id, null, 0);
  expect(listUserFacts('student-a').map((fact) => fact.fact)).toContain('用户长期保持晨跑习惯');
  expect(formatUserFactsForPrompt('student-a')).toContain('晨跑');
});

it('pauses automatic fact writes while preserving existing facts for use', () => {
  upsertUserFact('student-a', { fact: '散步是我原先保留的偏好', category: 'habit', confidence: 'high' }, undefined, { status: 'active' });
  setMemoryPaused('student-a', true, 0);
  expect(upsertUserFact('student-a', { fact: '暂停时不应写入的新偏好', category: 'habit', confidence: 'high' })).toBeNull();
  expect(listUserFacts('student-a').map((fact) => fact.fact)).toEqual(['散步是我原先保留的偏好']);
});

it('never backfills conversations created during a persisted pause after resuming', () => {
  const insert = getDb().prepare(`INSERT INTO dialogs(user_id, dialog_time, user_text, bot_text, summary) VALUES ('student-a', ?, '测试', '', '')`);
  insert.run('2026/11/01 10:00:00');
  setMemoryPaused('student-a', true, 0);
  insert.run('2026/11/01 10:00:01');
  setMemoryPaused('student-a', false, 1);
  insert.run('2026/11/01 10:00:02');
  expect(canWriteDialogMemory('student-a', '2026/11/01 10:00:00')).toBe(true);
  expect(canWriteDialogMemory('student-a', '2026/11/01 10:00:01')).toBe(false);
  expect(canWriteDialogMemory('student-a', '2026/11/01 10:00:02')).toBe(true);
});

it('keeps structured signals from post-mutation conversations while hiding pre-mutation interpretations', () => {
  const psych = (emotion: string) => JSON.stringify({ emotion, problem: 'academic', risk: 'low', stressLevel: 20, confidence: 0.8 });
  const insert = getDb().prepare(`INSERT INTO dialogs(user_id, dialog_time, user_text, bot_text, summary, psych_json)
    VALUES ('student-a', ?, '表达', '回应', '旧摘要', ?)`);
  insert.run('2026/11/01 10:00:00', psych('anxious'));
  insert.run('2099/01/01 10:00:00', psych('happy'));
  writeMemoryOverride('student-a', 'dialog:2026/11/01 10:00:00', '旧表达', null, 0, true);
  const timeline = getStructuredPsychTimeline('student-a');
  expect(timeline).not.toContain('2026/11/01');
  expect(timeline).toContain('2099/01/01');
  expect(timeline).toContain('开心');
});

it('projects non-leaking topic hints and categories from trigger_tag for normal memories', () => {
  seedDialog('student-a', '2026/11/01 10:00:00', '考试周熬夜复习让我很累', 'anxious_学业压力');
  seedDialog('student-a', '2026/11/02 10:00:00', '随便聊聊天气', 'neutral_其他');
  const items = getMemoryItems('student-a');
  const academic = items.find((item) => item.id === 'dialog:2026/11/01 10:00:00');
  expect(academic).toMatchObject({ sensitivity: 'normal', topicHint: '关于学业压力的对话' });
  expect(academic?.categories).toContain('academic');
  expect(items.find((item) => item.id === 'dialog:2026/11/02 10:00:00')?.topicHint).toBe('一次日常倾诉');
  const serialized = JSON.stringify(items);
  expect(serialized).not.toContain('熬夜复习');
  expect(serialized).not.toContain('天气');
});

it('fully masks only crisis-related memories, including topic and categories leak paths', () => {
  seedDialog('student-a', '2026/11/01 10:00:00', '我有过伤害自己的念头', 'sad_情绪调节');
  seedDialog('student-a', '2026/11/02 10:00:00', '和父母吵架了', 'angry_家庭关系');
  getDb().prepare(`INSERT INTO dialogs(user_id, dialog_time, user_text, bot_text, summary, psych_json)
    VALUES ('student-a', '2026/11/03 10:00:00', '表达', '回应', '摘要', ?)`)
    .run(JSON.stringify({ emotion: 'sad', problem: 'emotion_regulation', risk: 'high' }));
  seedDialog('student-a', '2026/11/03 10:00:00', '持续低落睡不着', 'sad_情绪调节');
  const items = getMemoryItems('student-a');
  const crisis = items.find((item) => item.id === 'dialog:2026/11/01 10:00:00');
  const family = items.find((item) => item.id === 'dialog:2026/11/02 10:00:00');
  const highRisk = items.find((item) => item.id === 'dialog:2026/11/03 10:00:00');
  expect(crisis).toMatchObject({ sensitivity: 'sensitive', topicHint: '' });
  expect(highRisk).toMatchObject({ sensitivity: 'sensitive', topicHint: '' });
  expect(family).toMatchObject({ sensitivity: 'normal', topicHint: '关于家庭关系的对话' });
  expect(JSON.stringify(items)).not.toContain('伤害自己');
});

it('treats distilled facts as normal unless crisis keywords appear', () => {
  upsertUserFact('student-a', { fact: '用户睡前习惯散步放松', category: 'habit', confidence: 'high' }, undefined, { status: 'active' });
  upsertUserFact('student-a', { fact: '用户提到曾有自伤经历', category: 'emotion', confidence: 'low' }, undefined, { status: 'active' });
  const items = getMemoryItems('student-a');
  const walk = items.find((item) => item.kind === 'fact' && item.categories.includes('habit'));
  const crisis = items.find((item) => item.kind === 'fact' && item.categories.includes('emotion'));
  expect(walk).toMatchObject({ sensitivity: 'normal', topicHint: '沉淀的生活习惯事实' });
  expect(crisis).toMatchObject({ sensitivity: 'sensitive', topicHint: '' });
  expect(JSON.stringify(items)).not.toContain('自伤');
});

it('persists a student-specific pause without pausing other students', () => {
  expect(getMemoryControl('student-a').paused).toBe(false);
  const paused = setMemoryPaused('student-a', true, 0);
  expect(paused.paused).toBe(true);
  expect(paused.revision).toBe(1);
  expect(getMemoryControl('student-a').paused).toBe(true);
  expect(getMemoryControl('student-b').paused).toBe(false);
  expect(() => setMemoryPaused('student-a', false, 0)).toThrow('记忆已更新');
  expect(setMemoryPaused('student-a', false, 1).revision).toBe(2);
});
