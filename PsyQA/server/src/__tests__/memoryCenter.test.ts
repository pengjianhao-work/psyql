import express from 'express';
import request from 'supertest';
import { closeDb, getDb } from '../db/database';
import { AuthRequest, assertSelfUserId, requireStudentAccess } from '../middleware/authMiddleware';
import { getStudentMemoryCenter, postRevealMemory, patchStudentMemory, deleteStudentMemory, postPauseMemory } from '../controllers/memoryCenterController';
import { listWikiPages } from '../services/wiki/wikiStore';

jest.mock('../services/wiki/wikiStore');
jest.mock('../services/knowledge/qdrantVectorService', () => ({ deleteUserQdrantDialog: async () => false }));

const app = express();
app.use(express.json());
app.use((req: AuthRequest, _res, next) => {
  req.authUser = { id: 'student-a', username: 'test', role: req.headers['x-test-role'] || 'student' } as AuthRequest['authUser'];
  next();
});
const guards = [requireStudentAccess, assertSelfUserId];
app.get('/center', ...guards, getStudentMemoryCenter);
app.post('/reveal', ...guards, postRevealMemory);
app.patch('/items', ...guards, patchStudentMemory);
app.delete('/items', ...guards, deleteStudentMemory);
app.post('/pause', ...guards, postPauseMemory);
const id = 'dialog:2026/11/01 10:00:00';

beforeEach(() => {
  process.env.PSYQA_DB_PATH = ':memory:';
  closeDb();
  getDb().prepare(`INSERT INTO user_dialog_vectors(user_id, dialog_time, chroma_id, collection_name, content_preview, created_at)
    VALUES ('student-a', '2026/11/01 10:00:00', 'private-index', 'private-collection', '私密的测试正文', '2026-11-01')`).run();
  jest.mocked(listWikiPages).mockReturnValue({ total: 1, page: 1, pageSize: 100, items: [{
    slug: 'stress', title: '压力', summary: '简介', category: 'academic', status: 'published',
    updatedAt: '2026-11-01', sourceCount: 2, sectionCount: 3, hasEmbedding: true
  }] });
});
afterAll(() => { closeDb(); delete process.env.PSYQA_DB_PATH; });

it('only projects safe metadata and forces published Wiki filtering', async () => {
  const res = await request(app).get('/center?userId=student-a&status=draft');
  expect(res.status).toBe(200);
  expect(res.headers['cache-control']).toContain('no-store');
  expect(JSON.stringify(res.body)).not.toMatch(/私密的测试正文|private-index|private-collection|hasEmbedding|sourceCount/);
  expect(res.body.memories[0]).toMatchObject({ id, sensitivity: 'normal', topicHint: '一次日常倾诉', revealRequiresConfirm: true });
  expect(listWikiPages).toHaveBeenCalledWith({ status: 'published', pageSize: 100 });
  expect(res.body.wikis[0]).toEqual({ slug: 'stress', title: '压力', summary: '简介', category: 'academic', updatedAt: '2026-11-01' });
});

it('requires explicit confirmation before revealing and rejects cross-user or staff access', async () => {
  expect((await request(app).post('/reveal').send({ userId: 'student-a', id })).status).toBe(400);
  const revealed = await request(app).post('/reveal').send({ userId: 'student-a', id, confirmed: true });
  expect(revealed.body.displayText).toBe('私密的测试正文');
  expect((await request(app).post('/reveal').send({ userId: 'student-b', id, confirmed: true })).status).toBe(403);
  expect((await request(app).get('/center?userId=student-a').set('x-test-role', 'counselor')).status).toBe(403);
});

it('checks revisions and input before saving a correction or changing pause', async () => {
  expect((await request(app).patch('/items').send({ id, displayText: '', revision: 0 })).status).toBe(400);
  expect((await request(app).patch('/items').send({ id, displayText: '我更喜欢散步放松', revision: 0 })).status).toBe(200);
  expect((await request(app).post('/pause').send({ paused: true, revision: 0 })).status).toBe(409);
  expect((await request(app).post('/pause').send({ paused: true, revision: 1 })).status).toBe(200);
  const revealed = await request(app).post('/reveal').send({ id, confirmed: true });
  expect(revealed.body.displayText).toBe('我更喜欢散步放松');
});

it('returns pending cleanup rather than claiming physical erasure when vectors are unavailable', async () => {
  const deleted = await request(app).delete('/items').send({ id, revision: 0 });
  expect(deleted.status).toBe(200);
  expect(deleted.body.cleanupPending).toBe(true);
  const center = await request(app).get('/center');
  expect(center.body.memories).toEqual([]);
  expect(center.body.pendingCleanup).toEqual([{ id, status: 'deleted' }]);
  expect((await request(app).post('/reveal').send({ id, confirmed: true })).status).toBe(404);
});
