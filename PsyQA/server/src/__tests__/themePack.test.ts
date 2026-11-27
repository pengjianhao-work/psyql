/**
 * 压力日历主题包（FR-15）测试：默认关闭、审核状态机（SEC-15）、文案词表、
 * 跨租户拒绝+审计（SEC-18）、窗口过滤、/today 下发语义、campus-config。
 */
import { closeDb, getDb } from '../db/database';
import {
  activeForToday,
  createThemePack,
  getCampusConfigView,
  listForStudent,
  setThemePackOptIn,
  transitionThemePack,
  validateThemePackCopy,
  THEME_PACK_FORBIDDEN
} from '../services/loop/themePackService';
import { getTodayState } from '../services/loop/loopOrchestrator';

const input = (over: Record<string, unknown> = {}) => ({
  id: 'pack-test-1',
  themeKey: 'finals_week',
  title: '期末周陪伴',
  normalizingCopy: '很多人这段时间都会觉得紧张，这很常见。',
  microActions: ['睡前十分钟放下手机'],
  resource: { title: '呼吸练习', body: '慢呼吸几分钟。', sourceRef: 'psyqa-resource:breathing' },
  windowStart: null,
  windowEnd: null,
  ...over
});

const auditRows = (packId: string) =>
  getDb().prepare('SELECT * FROM theme_pack_audit WHERE pack_id = ?').all(packId) as Record<string, unknown>[];

describe('themePack：压力日历（FR-15 / SEC-15 / SEC-18）', () => {
  beforeAll(() => {
    process.env.PSYQA_DB_PATH = ':memory:';
    closeDb();
    getDb();
  });

  it('默认关闭：未 opt-in 时 /today 不下发 themePacks 字段', () => {
    createThemePack(input(), 'uibe', 'counselor-1');
    transitionThemePack('pack-test-1', 'submit', 'counselor-1', 'uibe');
    transitionThemePack('pack-test-1', 'publish', 'counselor-1', 'uibe');
    const s = getTodayState('tp_user1', undefined, 'uibe');
    expect(s.themePacks).toBeUndefined();
    // 发现面可见但未开启
    const list = listForStudent('tp_user1', 'uibe');
    expect(list.length).toBe(1);
    expect(list[0].enabled).toBe(false);
  });

  it('opt-in 后 /today 下发主题卡；关闭后字段整个消失且无挽回文案', () => {
    setThemePackOptIn('tp_user1', 'pack-test-1', true, 'uibe');
    const s1 = getTodayState('tp_user1', undefined, 'uibe');
    expect(s1.themePacks?.length).toBe(1);
    expect(s1.themePacks?.[0].id).toBe('pack-test-1');
    expect(JSON.stringify(s1)).not.toContain('错过');

    setThemePackOptIn('tp_user1', 'pack-test-1', false, 'uibe');
    expect(getTodayState('tp_user1', undefined, 'uibe').themePacks).toBeUndefined();
  });

  it('SEC-15：draft/in_review 内容不下发；draft 直接 publish 被状态机拒绝', () => {
    createThemePack(input({ id: 'pack-draft' }), 'uibe', 'counselor-1');
    expect(listForStudent('tp_user2', 'uibe').find((p) => p.id === 'pack-draft')).toBeUndefined();
    expect(() => transitionThemePack('pack-draft', 'publish', 'counselor-1', 'uibe')).toThrow(/状态机不允许/);
    transitionThemePack('pack-draft', 'submit', 'counselor-1', 'uibe');
    // in_review 仍不下发
    expect(listForStudent('tp_user2', 'uibe').find((p) => p.id === 'pack-draft')).toBeUndefined();
  });

  it('状态机只允许相邻转换：published→submit、archived→任何动作均拒绝', () => {
    expect(() => transitionThemePack('pack-test-1', 'submit', 'counselor-1', 'uibe')).toThrow(/状态机不允许/);
    transitionThemePack('pack-test-1', 'archive', 'counselor-1', 'uibe');
    expect(() => transitionThemePack('pack-test-1', 'archive', 'counselor-1', 'uibe')).toThrow(/状态机不允许/);
    // archived 不再下发
    expect(listForStudent('tp_user1', 'uibe').find((p) => p.id === 'pack-test-1')).toBeUndefined();
  });

  it('文案词表：诊断/药物/绝对化表达在创建时拦截', () => {
    expect(() => validateThemePackCopy('你一定会焦虑，要提前准备')).toThrow(/禁用表达/);
    expect(() => validateThemePackCopy('这可能是抑郁症的表现')).toThrow(/禁用表达/);
    expect(() => validateThemePackCopy('建议咨询医生调整药物')).toThrow(/禁用表达/);
    expect(() => validateThemePackCopy('很多人都会有类似感受，慢慢来')).not.toThrow();
    expect(() => createThemePack(input({ id: 'pack-bad', normalizingCopy: '你必须提前准备' }), 'uibe', 'c')).toThrow(/禁用表达/);
  });

  it('禁用词表本身不含误伤正常文案的短词', () => {
    for (const w of THEME_PACK_FORBIDDEN) expect(w.length).toBeGreaterThanOrEqual(2);
  });

  it('SEC-18：跨租户操作返回 null 并落审计', () => {
    createThemePack(input({ id: 'pack-xtenant' }), 'uibe', 'counselor-1');
    transitionThemePack('pack-xtenant', 'submit', 'counselor-1', 'uibe');
    const r = transitionThemePack('pack-xtenant', 'publish', 'evil-actor', 'other-campus');
    expect(r).toBeNull();
    const rows = auditRows('pack-xtenant');
    expect(rows.some((a) => String(a.action) === 'cross_tenant_publish_denied')).toBe(true);
    // 状态未被改变
    expect(listForStudent('tp_user3', 'uibe').find((p) => p.id === 'pack-xtenant')).toBeUndefined();
  });

  it('校历窗口：窗口外的包不下发', () => {
    createThemePack(input({ id: 'pack-future', windowStart: '2999-01-01', windowEnd: '2999-12-31' }), 'uibe', 'counselor-1');
    transitionThemePack('pack-future', 'submit', 'counselor-1', 'uibe');
    transitionThemePack('pack-future', 'publish', 'counselor-1', 'uibe');
    expect(listForStudent('tp_user4', 'uibe').find((p) => p.id === 'pack-future')).toBeUndefined();
    // 窗口内则可见
    expect(listForStudent('tp_user4', 'uibe', '2999-06-01').find((p) => p.id === 'pack-future')).toBeDefined();
  });

  it('非 uibe 租户：主题包列表为空（通用包后置）', () => {
    expect(listForStudent('tp_user5', 'other-campus')).toEqual([]);
    expect(getCampusConfigView('other-campus').themePackIds).toEqual([]);
  });

  it('campus-config：uibe 返回已发布且在窗口内的包 id 与 center 信息结构', () => {
    const cfg = getCampusConfigView('uibe');
    expect(cfg.campusId).toBe('uibe');
    expect(Array.isArray(cfg.themePackIds)).toBe(true);
    expect(cfg.themePackIds).not.toContain('pack-future'); // 窗口外不下发
  });

  it('种子包为 draft 且文案过词表（SEC-15 审核覆盖率）', () => {
    const seeds = getDb().prepare("SELECT * FROM theme_packs WHERE id LIKE 'uibe-%'").all() as Record<string, unknown>[];
    expect(seeds.length).toBeGreaterThanOrEqual(2);
    for (const s of seeds) {
      expect(s.status).toBe('draft');
      expect(() =>
        validateThemePackCopy([s.title, s.normalizing_copy, s.micro_actions_json, s.resource_json].join('\n'))
      ).not.toThrow();
    }
  });

  it('activeForToday 与 listForStudent 租户一致：跨租户 opt-in 不可见', () => {
    createThemePack(input({ id: 'pack-iso' }), 'uibe', 'counselor-1');
    transitionThemePack('pack-iso', 'submit', 'counselor-1', 'uibe');
    transitionThemePack('pack-iso', 'publish', 'counselor-1', 'uibe');
    setThemePackOptIn('tp_user6', 'pack-iso', true, 'uibe');
    expect(activeForToday('tp_user6', 'uibe').length).toBe(1);
    expect(activeForToday('tp_user6', 'other-campus').length).toBe(0);
  });
});
