import { closeDb } from '../db/database';
import { setMemoryPaused, writeMemoryOverride } from '../db/memoryControlStore';
import { runFactDistillation } from '../services/user/factDistillService';
import { listUserFacts } from '../services/user/userFactService';
import { callLlmGenerate } from '../services/llm/llmClient';
import { collectUserSignals } from '../services/signals/userSignalService';

jest.mock('../services/llm/llmClient', () => ({ callLlmGenerate: jest.fn(), shouldUseLlm: () => true }));
jest.mock('../services/signals/userSignalService', () => ({ collectUserSignals: jest.fn() }));
jest.mock('../services/knowledge/qdrantVectorService', () => ({ deleteUserQdrantDialog: jest.fn() }));

const userId = 'student-derivation';
const factResponse = JSON.stringify({ facts: [{ fact: '用户现在更喜欢散步', category: 'habit', confidence: 'medium' }] });
beforeEach(() => {
  process.env.PSYQA_DB_PATH = ':memory:';
  closeDb();
  jest.clearAllMocks();
  jest.mocked(callLlmGenerate).mockResolvedValue(factResponse);
  jest.mocked(collectUserSignals).mockReturnValue([
    { type: 'journal', occurredAt: '2000-01-01T00:00:00.000Z', text: '旧日记里的表达' },
    { type: 'mood', occurredAt: '2000-01-02T00:00:00.000Z', text: '旧心情里的表达' },
    { type: 'dialog', occurredAt: '2000-01-03T00:00:00.000Z', text: '旧对话里的表达' }
  ]);
});
afterEach(() => { closeDb(); delete process.env.PSYQA_DB_PATH; });

it('keeps redistilling intact signals when an unrelated fact is removed', async () => {
  writeMemoryOverride(userId, 'fact:removed', '旧的事实', null, 0, false);
  expect(await runFactDistillation(userId)).toBe(1);
  const prompt = jest.mocked(callLlmGenerate).mock.calls[0]?.[0] || '';
  expect(prompt).toContain('旧日记里的表达');
  expect(prompt).toContain('旧心情里的表达');
  expect(prompt).toContain('旧对话里的表达');
  // 自动蒸馏事实默认 pending_confirm，在待确认队列（includeArchived）中可见
  const facts = listUserFacts(userId, { includeArchived: true });
  expect(facts).toHaveLength(1);
  expect(facts[0].sourceDialogTimes).toContain('2000-01-03T00:00:00.000Z');
});

it('excludes only the deleted dialog source itself while keeping every other signal', async () => {
  jest.mocked(collectUserSignals).mockReturnValue([
    { type: 'journal', occurredAt: '2000-01-01T00:00:00.000Z', text: '旧日记里的表达' },
    { type: 'mood', occurredAt: '2000-01-02T00:00:00.000Z', text: '旧心情里的表达' },
    { type: 'dialog', occurredAt: '2000-01-03T00:00:00.000Z', text: '被删除对话里的表达' },
    { type: 'dialog', occurredAt: '2000-01-04T00:00:00.000Z', text: '无关对话里的表达' }
  ]);
  writeMemoryOverride(userId, 'dialog:2000-01-03T00:00:00.000Z', '被删除对话里的表达', null, 0, true);
  await runFactDistillation(userId);
  const prompt = jest.mocked(callLlmGenerate).mock.calls[0]?.[0] || '';
  expect(prompt).not.toContain('被删除对话里的表达');
  expect(prompt).toContain('旧日记里的表达');
  expect(prompt).toContain('无关对话里的表达');
});

it('distills the corrected text rather than the original after a memory correction', async () => {
  writeMemoryOverride(userId, 'dialog:2000-01-03T00:00:00.000Z', '旧对话里的表达', '纠正后的表达', 0, false);
  await runFactDistillation(userId);
  const prompt = jest.mocked(callLlmGenerate).mock.calls[0]?.[0] || '';
  expect(prompt).toContain('纠正后的表达');
  expect(prompt).not.toContain('旧对话里的表达');
});

it('does not treat a pause-resume cycle as a reason to drop older signals', async () => {
  setMemoryPaused(userId, true, 0);
  setMemoryPaused(userId, false, 1);
  expect(await runFactDistillation(userId)).toBe(1);
  const prompt = jest.mocked(callLlmGenerate).mock.calls[0]?.[0] || '';
  expect(prompt).toContain('旧对话里的表达');
});

it('discards an LLM fact result if memory is paused while generation is in flight', async () => {
  let finish!: (value: string) => void;
  jest.mocked(callLlmGenerate).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = runFactDistillation(userId);
  setMemoryPaused(userId, true, 0);
  finish(factResponse);
  expect(await pending).toBe(0);
  expect(listUserFacts(userId)).toEqual([]);
});
