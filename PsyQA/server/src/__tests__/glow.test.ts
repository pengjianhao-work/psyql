/**
 * 微光反馈（FR-16）测试：可关闭、无惩罚、反依赖文案、无 streak、租户隔离。
 */
import { closeDb, getDb } from '../db/database';
import { computeGlow, glowCopy, isGlowEnabled, lightOf, setGlowEnabled, GLOW_FORBIDDEN_PHRASES } from '../services/loop/glowService';
import { getTodayState } from '../services/loop/loopOrchestrator';
import { createSupportPlan, updateActionStatus } from '../services/loop/supportPlanService';
import { addReflection } from '../services/loop/reflectionService';

const insertAccount = (id: string) => {
  getDb()
    .prepare('INSERT INTO accounts (id, username, password_hash, data_json, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, id, 'x', '{}', new Date().toISOString());
};

describe('glow：微光反馈（FR-16）', () => {
  beforeAll(() => {
    process.env.PSYQA_DB_PATH = ':memory:';
    closeDb();
    getDb();
  });

  it('新账号默认开启微光（迁移 v6 默认值）', () => {
    insertAccount('glow_u1');
    expect(isGlowEnabled('glow_u1')).toBe(true);
    const s = getTodayState('glow_u1');
    expect(s.glow).toBeDefined();
    expect(s.glow?.light).toBe(0);
  });

  it('关闭后 /today 不再返回 glow 字段；重开后恢复', () => {
    insertAccount('glow_u2');
    setGlowEnabled('glow_u2', false);
    expect(isGlowEnabled('glow_u2')).toBe(false);
    const s = getTodayState('glow_u2');
    expect(s.glow).toBeUndefined();
    expect('glow' in s && s.glow !== undefined).toBe(false);

    setGlowEnabled('glow_u2', true);
    expect(getTodayState('glow_u2').glow).toBeDefined();
  });

  it('亮度只由正向累积决定：行动 done/partial + 复盘计数', () => {
    insertAccount('glow_u3');
    expect(computeGlow('glow_u3')).toMatchObject({ light: 0, seeds: 0, reflections: 0 });

    const plan = createSupportPlan('glow_u3', '睡好一点', [{ actionText: '睡前不刷手机' }, { actionText: '午休十分钟' }]);
    updateActionStatus('glow_u3', plan.actions[0].id, 'done');
    updateActionStatus('glow_u3', plan.actions[1].id, 'partial');
    addReflection('glow_u3', { scope: 'evening', lines: ['a', 'b', 'c'] });

    const g = computeGlow('glow_u3');
    expect(g.seeds).toBe(2);
    expect(g.reflections).toBe(1);
    expect(g.light).toBe(lightOf(3));
    expect(g.copy).toContain('照顾了自己 3 次');
  });

  it('跳过/未完成不计入 seeds，且不产生任何负向文案', () => {
    insertAccount('glow_u4');
    const plan = createSupportPlan('glow_u4', '动起来', [{ actionText: '走一圈' }]);
    updateActionStatus('glow_u4', plan.actions[0].id, 'skipped');
    const g = computeGlow('glow_u4');
    expect(g.seeds).toBe(0);
    expect(g.light).toBe(0);
    expect(g.copy).toContain('安静');
    expect(g.copy).not.toContain('跳过');
    expect(g.copy).not.toContain('没完成');
  });

  it('反依赖断言：全部亮度档文案不含诱导/依赖/惩罚措辞', () => {
    for (const light of [0, 1, 2, 3]) {
      const copy = glowCopy(light, 3);
      for (const phrase of GLOW_FORBIDDEN_PHRASES) {
        expect(copy).not.toContain(phrase);
      }
    }
  });

  it('数据结构无 streak/连续天数概念，字段最小', () => {
    insertAccount('glow_u5');
    const g = computeGlow('glow_u5');
    expect(Object.keys(g).sort()).toEqual(['copy', 'light', 'reflections', 'seeds']);
    expect(JSON.stringify(g)).not.toContain('streak');
  });

  it('computeGlow 纯聚合幂等：两次调用结果一致', () => {
    insertAccount('glow_u6');
    expect(computeGlow('glow_u6')).toEqual(computeGlow('glow_u6'));
  });

  it('租户隔离：其他 campus 的行动不计入本 campus 的 glow', () => {
    insertAccount('glow_u7');
    const plan = createSupportPlan('glow_u7', '跨租户测试', [{ actionText: '别校行动' }], 'manual', 'test_other');
    updateActionStatus('glow_u7', plan.actions[0].id, 'done');
    expect(computeGlow('glow_u7', 'uibe').seeds).toBe(0);
    expect(computeGlow('glow_u7', 'test_other').seeds).toBe(1);
  });
});
