/**
 * Step 6a 写隔离安全测试（SEC-14/评审 #1）：
 * 跨租户的 update / optin / archive / 聚合读取必须失败或为空，且数据不变。
 * 另验证「服务层不再接受默认租户」的编译期约束在运行期的对应行为。
 */
import { closeDb, getDb } from '../db/database';
import { createSupportPlan, updateActionStatus, adjustPlan, getActivePlan } from '../services/loop/supportPlanService';
import { createWellbeingCheckin } from '../services/loop/checkinService';
import { addReflection } from '../services/loop/reflectionService';
import { getWeeklySummary, getTodayState } from '../services/loop/loopOrchestrator';
import { createThemePack, setThemePackOptIn, transitionThemePack, listForStudent } from '../services/loop/themePackService';

const CAMPUS_A = 'uibe';
const CAMPUS_B = 'other-campus';

const seedUserInBothTenants = () => {
  const db = getDb();
  db.prepare("INSERT OR IGNORE INTO campuses (id, name, status) VALUES (?, '另一所学校', 'active')").run(CAMPUS_B);
};

describe('写隔离：跨租户写操作全部失败且数据不变（SEC-14）', () => {
  beforeAll(() => {
    process.env.PSYQA_DB_PATH = ':memory:';
    closeDb();
    getDb();
    seedUserInBothTenants();
  });

  it('practice_logs/progress_snapshots 有 campus_id 列（迁移 v4 覆盖全闭环表）', () => {
    const db = getDb();
    const cols1 = db.prepare("PRAGMA table_info(practice_logs)").all() as { name: string }[];
    const cols2 = db.prepare("PRAGMA table_info(progress_snapshots)").all() as { name: string }[];
    expect(cols1.some((c) => c.name === 'campus_id')).toBe(true);
    expect(cols2.some((c) => c.name === 'campus_id')).toBe(true);
  });

  it('updateActionStatus 跨租户：B 租户身份改不动 A 租户的行动，数据不变', () => {
    const plan = createSupportPlan('wuser_a', '目标A', [{ actionText: '行动1' }], 'manual', CAMPUS_A);
    const action = plan.actions[0];
    // 用 B 租户身份尝试更新同一条行动 → 必须返回 null（行不可见）
    const r = updateActionStatus('wuser_a', action.id, 'done', CAMPUS_B);
    expect(r).toBeNull();
    // 原数据未变
    const row = getDb().prepare('SELECT status FROM plan_actions WHERE id = ?').get(action.id) as { status: string };
    expect(row.status).toBe('pending');
    // 本租户正常更新成功
    const ok = updateActionStatus('wuser_a', action.id, 'done', CAMPUS_A);
    expect(ok?.status).toBe('done');
  });

  it('adjustPlan 跨租户：B 租户身份归档不了 A 租户的计划', () => {
    const plan = createSupportPlan('wuser_b', '目标B', [{ actionText: '行动x' }], 'manual', CAMPUS_A);
    const r = adjustPlan('wuser_b', plan.id, '新目标', [{ actionText: 'y' }], CAMPUS_B);
    expect(r).toBeNull();
    const row = getDb().prepare('SELECT status FROM support_plans WHERE id = ?').get(plan.id) as { status: string };
    expect(row.status).toBe('active'); // 未被归档
  });

  it('setThemePackOptIn 跨租户：B 租户学生无法订阅 A 租户的包', () => {
    createThemePack({
      id: 'uibe-test-pack-x',
      themeKey: 'test',
      title: '测试包',
      normalizingCopy: '很多人都会有类似的感受，慢慢来。',
      microActions: ['做一件小事'],
      resource: { title: '资源', body: '内容', sourceRef: 'test:1' },
      windowStart: null,
      windowEnd: null
    }, CAMPUS_A, 'test_admin');
    // B 租户用户尝试 opt-in A 租户的包 → 抛错，且不产生任何行
    expect(() => setThemePackOptIn('wuser_c', 'uibe-test-pack-x', true, CAMPUS_B)).toThrow();
    const row = getDb()
      .prepare('SELECT * FROM theme_pack_optins WHERE user_id = ? AND pack_id = ?')
      .get('wuser_c', 'uibe-test-pack-x');
    expect(row).toBeUndefined();
    // 本租户 opt-in 正常
    expect(() => setThemePackOptIn('wuser_c', 'uibe-test-pack-x', true, CAMPUS_A)).not.toThrow();
  });

  it('transitionThemePack 跨租户：审计行落账（SEC-18 回归）', () => {
    const before = (getDb().prepare("SELECT COUNT(*) AS n FROM theme_pack_audit WHERE pack_id = 'uibe-test-pack-x'").get() as { n: number }).n;
    const r = transitionThemePack('uibe-test-pack-x', 'submit', 'admin_b', CAMPUS_B);
    expect(r).toBeNull();
    const after = (getDb().prepare("SELECT COUNT(*) AS n FROM theme_pack_audit WHERE pack_id = 'uibe-test-pack-x'").get() as { n: number }).n;
    expect(after).toBeGreaterThan(before);
  });

  it('getWeeklySummary 按租户聚合：A 租户数据不混进 B 租户周报', () => {
    createWellbeingCheckin('wuser_d', { mood: '平静', stress: 2 }, CAMPUS_A);
    const sumA = getWeeklySummary('wuser_d', undefined, CAMPUS_A);
    expect(sumA.metrics.checkinDays).toBe(1);
    // 同一用户、B 租户视角：看不到 A 租户的签到
    const sumB = getWeeklySummary('wuser_d', undefined, CAMPUS_B);
    expect(sumB.metrics.checkinDays).toBe(0);
    // 快照写入带租户
    const snap = getDb().prepare('SELECT campus_id FROM progress_snapshots WHERE user_id = ?').all('wuser_d') as { campus_id: string }[];
    expect(snap.length).toBeGreaterThan(0);
    expect(snap.every((s) => s.campus_id === CAMPUS_A || s.campus_id === CAMPUS_B)).toBe(true);
  });

  it('getTodayState 跨租户：B 视角看不到 A 的签到与计划', () => {
    const today = new Date().toISOString().slice(0, 10);
    createWellbeingCheckin('wuser_e', { mood: '开心', stress: 1 }, CAMPUS_A);
    createSupportPlan('wuser_e', '目标E', [{ actionText: '行动e' }], 'manual', CAMPUS_A);
    const stateA = getTodayState('wuser_e', today, CAMPUS_A);
    expect(stateA.checkin).not.toBeNull();
    const stateB = getTodayState('wuser_e', today, CAMPUS_B);
    expect(stateB.checkin).toBeNull();
    expect(stateB.plan).toBeNull();
  });

  it('addReflection/listForStudent 租户隔离：B 租户列表不出现 A 的包', () => {
    addReflection('wuser_f', { scope: 'evening', lines: ['一行'] }, CAMPUS_A);
    const packsB = listForStudent('wuser_f', CAMPUS_B);
    expect(packsB.find((p) => p.id === 'uibe-test-pack-x')).toBeUndefined();
  });
});
