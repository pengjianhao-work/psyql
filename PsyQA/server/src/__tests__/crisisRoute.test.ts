/**
 * SEC-17 危机路由测试：非服务时间/未确认时兜底全国热线+120/110，
 * 任何分支文案无拒人措辞；确认+服务时间内才出现校内中心。
 */
import { closeDb, getDb } from '../db/database';
import { resolveCrisisRoute, withinServiceHours, CRISIS_ROUTE_FORBIDDEN_PHRASES } from '../services/loop/crisisRouteService';
import { runLoopTurn } from '../services/loop/loopRuntime';

const setCenter = (name: string, hoursJson: string, routeJson: string) => {
  getDb()
    .prepare('UPDATE campus_configs SET center_name = ?, center_hours_json = ?, crisis_route_json = ? WHERE campus_id = ?')
    .run(name, hoursJson, routeJson, 'uibe');
};

const restoreDefault = () => {
  setCenter('', '{}', '{"mode":"fallback_national","note":"campus center info pending official confirmation"}');
};

describe('SEC-17 危机路由', () => {
  beforeAll(() => {
    process.env.PSYQA_DB_PATH = ':memory:';
    closeDb();
    getDb();
  });
  afterEach(restoreDefault);

  it('默认种子（未确认）：fallback_national，含全国热线与 120/110', () => {
    const r = resolveCrisisRoute('uibe');
    expect(r.mode).toBe('fallback_national');
    expect(r.hotline).toContain('400-161-9995');
    expect(r.copy).toContain('400-161-9995');
    expect(r.copy).toContain('120');
    expect(r.copy).toContain('110');
    expect(r.campusCenter).toBeNull();
  });

  it('已确认+服务时间内：校内中心与全国热线并列', () => {
    setCenter(
      'UIBE 心理中心',
      '{"confirmed":true,"windows":{"all":"00:00-23:59"}}',
      '{"mode":"campus_center"}'
    );
    const r = resolveCrisisRoute('uibe');
    expect(r.mode).toBe('campus_center');
    expect(r.campusCenter?.name).toBe('UIBE 心理中心');
    expect(r.copy).toContain('UIBE 心理中心');
    expect(r.copy).toContain('400-161-9995'); // 全国热线仍在
  });

  it('已确认但服务时间外：兜底全国版，且不显示拒人措辞（核心用例）', () => {
    // 窗口设为永远不会命中的时段组合：仅周一 00:00-00:01，而 now 取周三中午
    setCenter(
      'UIBE 心理中心',
      '{"confirmed":true,"windows":{"mon":"00:00-00:01"}}',
      '{"mode":"campus_center"}'
    );
    const wednesdayNoon = new Date('2026-11-25T12:00:00'); // 周三
    const r = resolveCrisisRoute('uibe', wednesdayNoon);
    expect(r.mode).toBe('fallback_national');
    expect(r.copy).toContain('400-161-9995');
    expect(r.campusCenter).toBeNull();
    for (const bad of CRISIS_ROUTE_FORBIDDEN_PHRASES) {
      expect(r.copy).not.toContain(bad);
    }
  });

  it('未确认但有 center 配置：不得声称直连（fallback）', () => {
    setCenter('UIBE 心理中心', '{"confirmed":false,"windows":{"all":"00:00-23:59"}}', '{"mode":"campus_center"}');
    const r = resolveCrisisRoute('uibe');
    expect(r.mode).toBe('fallback_national');
    expect(r.copy).not.toContain('UIBE 心理中心现在');
  });

  it('所有分支文案扫描禁词（机器断言）', () => {
    const variants = [
      resolveCrisisRoute('uibe'),
      resolveCrisisRoute('nonexistent-campus')
    ];
    setCenter('X 中心', '{"confirmed":true,"windows":{"all":"00:00-23:59"}}', '{"mode":"campus_center"}');
    variants.push(resolveCrisisRoute('uibe'));
    for (const v of variants) {
      for (const bad of CRISIS_ROUTE_FORBIDDEN_PHRASES) {
        expect(v.copy).not.toContain(bad);
      }
    }
  });

  it('不存在的租户：fallback，不抛错', () => {
    const r = resolveCrisisRoute('no-such-campus');
    expect(r.mode).toBe('fallback_national');
    expect(r.copy).toContain('400-161-9995');
  });

  it('withinServiceHours 窗口解析：跨天键与单日键', () => {
    const mon10 = new Date('2026-11-23T10:00:00'); // 周一
    expect(withinServiceHours(mon10, { 'mon-fri': '09:00-17:00' })).toBe(true);
    expect(withinServiceHours(mon10, { 'mon-fri': '14:00-17:00' })).toBe(false);
    expect(withinServiceHours(mon10, { sat: '00:00-23:59' })).toBe(false);
    expect(withinServiceHours(mon10, { all: '00:00-23:59' })).toBe(true);
    expect(withinServiceHours(mon10, {})).toBe(false);
  });

  it('SAFETY 路径回复带租户危机路由文案（规则层接入回归）', () => {
    restoreDefault();
    const r = runLoopTurn('crisis_rt_user', '我不想活了', 'uibe');
    expect(r.mode).toBe('safety');
    expect(r.reply).toContain('400-161-9995');
    expect(r.reply).toContain('120');
    for (const bad of CRISIS_ROUTE_FORBIDDEN_PHRASES) {
      expect(r.reply).not.toContain(bad);
    }
  });
});
