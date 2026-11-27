/**
 * 心情互助广场测试：匿名性、回应安全管线（复用扔瓶同级防护）、限次、计数。
 */
import { closeDb, getDb } from '../db/database';
import {
  throwBottle,
  respondToBottle,
  listPlazaBottles,
  listBottleResponses
} from '../services/social/driftBottleService';

describe('心情互助广场', () => {
  beforeAll(() => {
    process.env.PSYQA_DB_PATH = ':memory:';
    closeDb();
    getDb();
  });

  it('迁移 v8：bottle_responses 表存在', () => {
    const cols = getDb().prepare('PRAGMA table_info(bottle_responses)').all() as { name: string }[];
    expect(cols.some((c) => c.name === 'bottle_id')).toBe(true);
    expect(cols.some((c) => c.name === 'responder_id')).toBe(true);
  });

  it('广场流匿名且排除自己的瓶子', () => {
    throwBottle('plaza_sender', { body: '今天操场的风很舒服，想分享给陌生人。' });
    throwBottle('plaza_viewer', { body: '我自己的瓶子不该出现在我的广场上。' });
    const plaza = listPlazaBottles('plaza_viewer');
    expect(plaza.length).toBeGreaterThan(0);
    expect(plaza.every((b) => !('sender_id' in b))).toBe(true);
    expect(plaza.some((b) => b.body.includes('我自己的瓶子'))).toBe(false);
    expect(plaza.some((b) => b.body.includes('操场的风'))).toBe(true);
  });

  it('回应成功并计数', () => {
    const plaza = listPlazaBottles('plaza_viewer');
    const target = plaza[0];
    const r = respondToBottle('plaza_viewer', target.id, '抱抱你，明天会更好');
    expect(r).toEqual({ ok: true, intercepted: false, responseCount: 1 });
    const list = listBottleResponses(target.id);
    expect(list.length).toBe(1);
    expect(list[0].body).toContain('抱抱你');
  });

  it('不能回应自己的瓶子（not_found，不泄露存在性）', () => {
    const own = listPlazaBottles('plaza_viewer').find((b) => b.body.includes('操场的风'));
    const r = respondToBottle('plaza_sender', own!.id, '自己回自己');
    expect(r).toEqual({ ok: false, reason: 'not_found' });
  });

  it('联系方式被拦截', () => {
    const target = listPlazaBottles('plaza_viewer')[0];
    const r = respondToBottle('plaza_viewer', target.id, '加我微信 13800138000 细聊');
    expect(r).toEqual({ ok: false, reason: 'contact_info' });
  });

  it('风险回应不入库、走照护路径', () => {
    const target = listPlazaBottles('plaza_viewer')[0];
    const before = listBottleResponses(target.id).length;
    const r = respondToBottle('plaza_viewer2', target.id, '我想死，觉得撑不下去了');
    expect(r.ok).toBe(true);
    if (r.ok && r.intercepted) {
      expect(r.care.message).not.toMatch(/下班|明天再来|休息时间/);
    } else {
      throw new Error('风险回应应被拦截');
    }
    expect(listBottleResponses(target.id).length).toBe(before);
  });

  it('held 瓶子不出现在广场', () => {
    throwBottle('plaza_risky', { body: '我想死，觉得撑不下去了' });
    const plaza = listPlazaBottles('plaza_viewer');
    expect(plaza.some((b) => b.body.includes('撑不下去'))).toBe(false);
  });
});
