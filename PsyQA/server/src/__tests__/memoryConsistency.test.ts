import { closeDb, getDb } from '../db/database';
import { cacheDeletePrefix } from '../utils/memoryCache';
import { getMemoryControl, setMemoryPaused, writeMemoryOverride } from '../db/memoryControlStore';
import { indexUserDialogMemory, searchPersonalMemories } from '../services/user/userMemoryService';
import { deleteUserQdrantDialog, searchUserQdrant, upsertUserQdrantDialog } from '../services/knowledge/qdrantVectorService';
import type { SearchResult } from '../services/knowledge/searchTypes';

jest.mock('../services/knowledge/qdrantVectorService', () => ({
  isQdrantEnabled: () => true, searchUserQdrant: jest.fn(), upsertUserQdrantDialog: jest.fn(),
  deleteUserQdrantDialog: jest.fn(), getUserQdrantCollectionName: () => 'test-memory'
}));
jest.mock('../services/knowledge/localBgeClient', () => ({ embedMultiLocal: async () => ({ dense: [0.1, 0.2] }) }));
jest.mock('../services/knowledge/embeddingService', () => ({ embedText: async () => [0.1, 0.2] }));
jest.mock('../services/user/episodeLink', () => ({
  warmEpisodeTopics: async () => undefined,
  planEpisode: () => ({ mode: 'single' }), topicFromVector: () => '学业', topicOfText: () => '学业'
}));

const time = '2026/11/01 10:00:00';
const hit: SearchResult = { id: 'split_0', question: '考试安排', answer: '用户：考试安排', dialogTime: time, source: 'user', similarity: 0.9 };
beforeEach(() => {
  process.env.PSYQA_DB_PATH = ':memory:';
  closeDb();
  cacheDeletePrefix('pmem:');
  jest.clearAllMocks();
  jest.mocked(searchUserQdrant).mockResolvedValue([hit]);
  jest.mocked(deleteUserQdrantDialog).mockResolvedValue(true);
});
afterAll(() => { closeDb(); delete process.env.PSYQA_DB_PATH; });

function seedVector() {
  getDb().prepare(`INSERT INTO user_dialog_vectors(user_id, dialog_time, chroma_id, collection_name, created_at)
    VALUES ('student-a', ?, 'split_0', 'test-memory', '2026-11-01')`).run(time);
}

it('does not serve a warmed personal-memory cache after deletion', async () => {
  seedVector();
  expect(await searchPersonalMemories('student-a', '考试')).toHaveLength(1);
  writeMemoryOverride('student-a', `dialog:${time}`, '考试安排', null, 0, true);
  expect(await searchPersonalMemories('student-a', '考试')).toHaveLength(0);
});

it('discards retrieval that began before a correction was saved', async () => {
  let finish!: (hits: SearchResult[]) => void;
  jest.mocked(searchUserQdrant).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = searchPersonalMemories('student-a', '考试');
  writeMemoryOverride('student-a', `dialog:${time}`, '考试安排', '我现在更关心散步安排', 0, true);
  finish([hit]);
  expect(await pending).toEqual([]);
});

it('does not index deleted memory or a job captured before pause/resume', async () => {
  writeMemoryOverride('student-a', `dialog:${time}`, '旧内容', null, 0, true);
  expect(await indexUserDialogMemory({ userId: 'student-a', dialogTime: time, userText: '旧内容', botText: '' })).toBe(false);
  setMemoryPaused('student-b', true, 0);
  setMemoryPaused('student-b', false, 1);
  expect(await indexUserDialogMemory({ userId: 'student-b', dialogTime: time, userText: '旧内容', botText: '', memoryRevision: 0 })).toBe(false);
  expect(upsertUserQdrantDialog).not.toHaveBeenCalled();
});

it('cleans a vector that finished writing after a pause and does not record its metadata', async () => {
  let started!: () => void;
  const writing = new Promise<void>((resolve) => { started = resolve; });
  let finish!: (ok: boolean) => void;
  jest.mocked(upsertUserQdrantDialog).mockImplementationOnce(() => {
    started();
    return new Promise((resolve) => { finish = resolve; });
  });
  const pending = indexUserDialogMemory({ userId: 'student-a', dialogTime: time, userText: '考试安排', botText: '' });
  await writing;
  setMemoryPaused('student-a', true, getMemoryControl('student-a').revision);
  finish(true);
  expect(await pending).toBe(false);
  expect(deleteUserQdrantDialog).toHaveBeenCalledWith('student-a', time);
  expect(getDb().prepare('SELECT COUNT(*) AS count FROM user_dialog_vectors').get()).toEqual({ count: 0 });
});
