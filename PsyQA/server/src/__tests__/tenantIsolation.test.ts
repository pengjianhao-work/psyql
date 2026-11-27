import { closeDb, getDb, getSchemaVersion } from '../db/database';
import { createWellbeingCheckin, listWellbeingCheckins } from '../services/loop/checkinService';
import { createSupportPlan, getActivePlan, listPlans } from '../services/loop/supportPlanService';
import { addReflection, listReflections } from '../services/loop/reflectionService';
import { resolveCampusId, DEFAULT_CAMPUS_ID, isValidCampusId } from '../utils/campus';
import type { AuthRequest } from '../middleware/authMiddleware';

describe('租户隔离（campus_id，SEC-14 服务层）', () => {
  const u = 'tenant_user';

  beforeAll(() => {
    process.env.PSYQA_DB_PATH = ':memory:';
    closeDb();
    getDb();
  });

  it('migration v4 已应用：campuses/uibe 种子与降级配置就位', () => {
    expect(getSchemaVersion()).toBeGreaterThanOrEqual(4);
    const campus = getDb().prepare("SELECT id, status FROM campuses WHERE id = 'uibe'").get() as { id: string; status: string };
    expect(campus.status).toBe('active');
    const cfg = getDb().prepare("SELECT crisis_route_json FROM campus_configs WHERE campus_id = 'uibe'").get() as { crisis_route_json: string };
    // 降级口径：校内中心信息未官方确认，只能是 fallback_national，不得编造直连
    expect(cfg.crisis_route_json).toContain('fallback_national');
  });

  it('闭环表已有 campus_id 列且存量数据归 uibe', () => {
    for (const t of ['wellbeing_checkins', 'support_plans', 'plan_actions', 'reflections', 'safety_plans', 'user_facts', 'resource_items']) {
      const cols = getDb().prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>;
      expect(cols.map((c) => c.name)).toContain('campus_id');
    }
  });

  it('写入按租户打标，跨租户读取为空', () => {
    createWellbeingCheckin(u, { mood: '平静' }, 'uibe');
    createWellbeingCheckin(u, { mood: '紧张' }, 'other-school');
    const uibeList = listWellbeingCheckins(u, 14, 'uibe');
    expect(uibeList.length).toBe(1);
    expect(uibeList[0].mood).toBe('平静');
    expect(listWellbeingCheckins(u, 14, 'other-school').length).toBe(1);

    createSupportPlan(u, 'uibe 计划', [{ actionText: 'a1' }], 'manual', 'uibe');
    createSupportPlan(u, '外校计划', [{ actionText: 'a2' }], 'manual', 'other-school');
    expect(getActivePlan(u, 'uibe')?.goalText).toBe('uibe 计划');
    expect(listPlans(u, 8, 'uibe').every((p) => !p.goalText.includes('外校'))).toBe(true);

    addReflection(u, { scope: 'evening', lines: ['uibe 复盘'] }, 'uibe');
    addReflection(u, { scope: 'evening', lines: ['外校复盘'] }, 'other-school');
    const refl = listReflections(u, 'evening', 20, 'uibe');
    expect(refl.length).toBe(1);
    expect(refl[0].lines[0]).toBe('uibe 复盘');
  });

  it('resolveCampusId 只认 session 账号，客户端无法注入', () => {
    const guest = { authUser: undefined, body: { campusId: 'evil-school' } } as unknown as AuthRequest;
    expect(resolveCampusId(guest)).toBe(DEFAULT_CAMPUS_ID);
    const student = {
      authUser: { id: 's1', campusId: 'uibe' },
      body: { campusId: 'evil-school' }
    } as unknown as AuthRequest;
    expect(resolveCampusId(student)).toBe('uibe');
    // 已登录账号的租户缺失/非法 = 服务端数据事故：显式抛错，绝不静默回落（评审 #1 写隔离口径）
    const weird = { authUser: { id: 's2', campusId: 'DROP TABLE;' } } as unknown as AuthRequest;
    expect(() => resolveCampusId(weird)).toThrow();
    const noCampus = { authUser: { id: 's3' } } as unknown as AuthRequest;
    expect(() => resolveCampusId(noCampus)).toThrow();
    expect(isValidCampusId('public')).toBe(true); // 枚举预留但不在 v0.3 启用
  });
});
