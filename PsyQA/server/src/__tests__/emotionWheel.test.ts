import { closeDb, getDb } from '../db/database';
import { createWellbeingCheckin, listWellbeingCheckins } from '../services/loop/checkinService';
import { validateEmotionWords, validateValence, detectHighRiskWord, wheelByQuadrant, WHEEL_VERSION } from '../services/loop/emotionWheel';
import { postCheckin } from '../controllers/loopController';
import type { AuthRequest } from '../middleware/authMiddleware';
import type { Response } from 'express';

function mockRes() {
  const res = {
    statusCode: 200,
    body: null as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    }
  };
  return res as unknown as Response & { body: Record<string, unknown> };
}

describe('情绪轮盘（PRD v0.3 FR-02 / SEC-13）', () => {
  const u = 'wheel_user';

  beforeAll(() => {
    process.env.PSYQA_DB_PATH = ':memory:';
    closeDb();
    getDb();
  });

  it('词表 24 词分四象限，无诊断/疾病词', () => {
    const q = wheelByQuadrant();
    const all = [...q.high_energy_pleasant, ...q.high_energy_unpleasant, ...q.low_energy_pleasant, ...q.low_energy_unpleasant];
    expect(all.length).toBe(24);
    for (const banned of ['抑郁', '抑郁症', '焦虑障碍', '强迫症', '双相']) {
      expect(all).not.toContain(banned);
    }
  });

  it('选词校验：词表外拒绝、超过 3 个拒绝', () => {
    expect(validateEmotionWords(['疲惫', '焦虑'])).toEqual(['疲惫', '焦虑']);
    expect(() => validateEmotionWords(['不存在的词'])).toThrow();
    expect(() => validateEmotionWords(['疲惫', '焦虑', '平静', '开心'])).toThrow('最多选择 3 个');
    expect(validateEmotionWords(null)).toEqual([]);
  });

  it('valence 校验：-2..2 整数', () => {
    expect(validateValence(-2)).toBe(-2);
    expect(validateValence(2)).toBe(2);
    expect(validateValence(null)).toBeNull();
    expect(() => validateValence(3)).toThrow();
    expect(() => validateValence(1.5)).toThrow();
  });

  it('轮盘签到落库 valence/emotion_words/wheel_version，可按周聚合读取', () => {
    const c = createWellbeingCheckin(u, {
      valence: -1,
      energy: 2,
      emotionWords: ['疲惫', '低落'],
      wheelVersion: WHEEL_VERSION
    }, 'uibe');
    expect(c.valence).toBe(-1);
    expect(c.emotionWords).toEqual(['疲惫', '低落']);
    expect(c.wheelVersion).toBe(WHEEL_VERSION);
    const list = listWellbeingCheckins(u, undefined, 'uibe');
    expect(list[0].emotionWords).toContain('疲惫');
  });

  it('兼容：旧客户端只传 mood 仍可用，新字段缺失不报错', () => {
    const c = createWellbeingCheckin(u, { mood: '还行' }, 'uibe');
    expect(c.mood).toBe('还行');
    expect(c.emotionWords).toEqual([]);
    expect(c.valence).toBeNull();
  });

  it('SEC-13：轮盘/文本命中高风险词可被规则层检出', () => {
    expect(detectHighRiskWord(['绝望'])).toBe('绝望');
    expect(detectHighRiskWord(['平静'])).toBeNull();
    expect(detectHighRiskWord(['今天有点撑不下去的感觉'])).toBe('撑不下去');
    expect(detectHighRiskWord(['疲惫', '焦虑', '考试周'])).toBeNull();
  });

  it('跳过不写轮盘字段', () => {
    const c = createWellbeingCheckin(u, { skipped: true, emotionWords: ['疲惫'], valence: -1 }, 'uibe');
    expect(c.skipped).toBe(true);
    expect(c.emotionWords).toEqual([]);
    expect(c.valence).toBeNull();
  });

  it('SEC-13 controller：命中高风险词返回 GRAY_CLARIFY 且不写签到', async () => {
    const before = listWellbeingCheckins('wheel_ctrl', 50, 'uibe').length;
    const req = {
      authUser: { id: 'wheel_ctrl', role: 'student', campusId: 'uibe' },
      body: { userId: 'wheel_ctrl', emotionWords: ['疲惫'], eventText: '觉得一切都没有意义' }
    } as unknown as AuthRequest;
    const res = mockRes();
    await postCheckin(req, res);
    expect((res.body as Record<string, unknown>).grayClarify).toBe(true);
    expect((res.body as Record<string, unknown>).prompt).toContain('担心');
    expect((res.body as Record<string, unknown>).checkin).toBeUndefined();
    expect(listWellbeingCheckins('wheel_ctrl', 50, 'uibe').length).toBe(before); // 未落库

    // 正常词不受影响
    const okReq = {
      authUser: { id: 'wheel_ctrl', role: 'student', campusId: 'uibe' },
      body: { userId: 'wheel_ctrl', emotionWords: ['疲惫'], valence: -1 }
    } as unknown as AuthRequest;
    const okRes = mockRes();
    await postCheckin(okReq, okRes);
    expect((okRes.body as Record<string, unknown>).checkin).toBeDefined();
  });
});
