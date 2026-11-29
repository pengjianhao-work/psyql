/**
 * 压力日历主题包（PRD v0.3 FR-15）：按校历窗口下发的可选内容包。
 *
 * 红线：
 * - 默认关闭、用户主动开启、可随时关闭；不因未开启/未完成产生任何提示；
 * - 审核状态机 draft → in_review → published → archived，未审核不可发布（SEC-15）；
 * - 文案禁诊断/药物/绝对化恐吓词，创建/更新/发布三处机器断言；
 * - 跨租户写操作拒绝并落审计（SEC-18）；
 * - 不做诊断、不预测，每条资源带稳定引用 id。
 */
import { getDb } from '../../db/database';

export type ThemePackStatus = 'draft' | 'in_review' | 'published' | 'archived';
export type ThemePackAction = 'submit' | 'publish' | 'reject' | 'archive';

export interface ThemePack {
  id: string;
  campusId: string;
  themeKey: string;
  title: string;
  normalizingCopy: string;
  microActions: string[];
  resource: { title: string; body: string; sourceRef: string };
  windowStart: string | null;
  windowEnd: string | null;
  status: ThemePackStatus;
  version: number;
  reviewedBy: string | null;
  reviewedAt: string | null;
}

/** 文案禁用词表：诊断/药物/绝对化恐吓（FR-15 文案安全 AC），导出供测试扫描 */
export const THEME_PACK_FORBIDDEN = [
  '抑郁', '焦虑症', '焦虑障碍', '强迫症', '双相', '失眠症', '心理疾病', '精神病',
  '吃药', '服药', '药物', '剂量', '停药',
  '你一定会', '你肯定会', '你必须', '你一定要', '不得不', '就完了', '来不及', '再不'
];

export function validateThemePackCopy(text: string): void {
  for (const w of THEME_PACK_FORBIDDEN) {
    if (text.includes(w)) throw new Error(`文案包含禁用表达「${w}」：主题包不做诊断、不制造压力`);
  }
}

const rowToPack = (r: Record<string, unknown>): ThemePack => ({
  id: String(r.id),
  campusId: String(r.campus_id),
  themeKey: String(r.theme_key),
  title: String(r.title),
  normalizingCopy: String(r.normalizing_copy),
  microActions: JSON.parse(String(r.micro_actions_json ?? '[]')),
  resource: JSON.parse(String(r.resource_json ?? '{}')),
  windowStart: (r.window_start as string | null) ?? null,
  windowEnd: (r.window_end as string | null) ?? null,
  status: r.status as ThemePackStatus,
  version: Number(r.version ?? 1),
  reviewedBy: (r.reviewed_by as string | null) ?? null,
  reviewedAt: (r.reviewed_at as string | null) ?? null
});

const audit = (packId: string, actorId: string, actorCampus: string, action: string, detail: string): void => {
  getDb()
    .prepare('INSERT INTO theme_pack_audit (pack_id, actor_id, actor_campus, action, detail, created_at) VALUES (?,?,?,?,?,?)')
    .run(packId, actorId, actorCampus, action, detail.slice(0, 200), new Date().toISOString());
};

export function createThemePack(
  input: {
    id: string;
    themeKey: string;
    title: string;
    normalizingCopy: string;
    microActions: string[];
    resource: { title: string; body: string; sourceRef: string };
    windowStart?: string | null;
    windowEnd?: string | null;
  },
  campusId: string,
  actorId: string
): ThemePack {
  validateThemePackCopy([input.title, input.normalizingCopy, ...input.microActions, input.resource.title, input.resource.body].join('\n'));
  if (!Array.isArray(input.microActions) || input.microActions.length < 1 || input.microActions.length > 2) {
    throw new Error('每个主题包含 1–2 个可选微行动');
  }
  if (!input.resource.sourceRef) throw new Error('资源必须带稳定引用 id（sourceRef）');
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO theme_packs (id, campus_id, theme_key, title, normalizing_copy, micro_actions_json, resource_json, window_start, window_end, status, version, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      input.id,
      campusId,
      input.themeKey,
      input.title.slice(0, 60),
      input.normalizingCopy.slice(0, 300),
      JSON.stringify(input.microActions.map((a) => String(a).slice(0, 100))),
      JSON.stringify(input.resource),
      input.windowStart ?? null,
      input.windowEnd ?? null,
      'draft',
      1,
      now,
      now
    );
  audit(input.id, actorId, campusId, 'create_draft', 'created');
  return getThemePack(input.id)!;
}

export function getThemePack(id: string): ThemePack | null {
  const r = getDb().prepare('SELECT * FROM theme_packs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? rowToPack(r) : null;
}

/** 状态机：只允许相邻转换；publish 必须经 in_review（SEC-15 机器断言） */
const TRANSITIONS: Record<ThemePackAction, { from: ThemePackStatus; to: ThemePackStatus }> = {
  submit: { from: 'draft', to: 'in_review' },
  publish: { from: 'in_review', to: 'published' },
  reject: { from: 'in_review', to: 'draft' },
  archive: { from: 'published', to: 'archived' }
};

/**
 * 状态转换。跨租户：返回 null 并写审计（SEC-18）；非法跳转：抛错。
 * publish 时再次跑文案词表——审核后的内容不允许绕过机器断言。
 */
export function transitionThemePack(packId: string, action: ThemePackAction, actorId: string, actorCampus: string): ThemePack | null {
  const pack = getThemePack(packId);
  if (!pack) throw new Error('主题包不存在');
  if (pack.campusId !== actorCampus) {
    audit(packId, actorId, actorCampus, `cross_tenant_${action}_denied`, `pack campus=${pack.campusId}`);
    return null;
  }
  const t = TRANSITIONS[action];
  if (!t) throw new Error(`未知操作 ${action}`);
  if (pack.status !== t.from) {
    throw new Error(`状态机不允许 ${pack.status} → ${action}（${action} 只能从 ${t.from} 发起）`);
  }
  if (action === 'publish') {
    validateThemePackCopy([pack.title, pack.normalizingCopy, ...pack.microActions, pack.resource.title, pack.resource.body].join('\n'));
  }
  const now = new Date().toISOString();
  getDb()
    .prepare('UPDATE theme_packs SET status = ?, reviewed_by = ?, reviewed_at = ?, version = version + 1, updated_at = ? WHERE id = ?')
    .run(
      t.to,
      action === 'publish' ? actorId : pack.reviewedBy,
      action === 'publish' ? now : pack.reviewedAt,
      now,
      packId
    );
  audit(packId, actorId, actorCampus, action, `${t.from} → ${t.to}`);
  return getThemePack(packId);
}

const inWindow = (p: ThemePack, today: string): boolean =>
  (!p.windowStart || p.windowStart <= today) && (!p.windowEnd || p.windowEnd >= today);

export interface ThemePackWithOptin extends ThemePack {
  enabled: boolean;
}

/** 发现面：本 campus 已发布且在窗口内的全部主题包 + 用户 opt-in 状态 */
export function listForStudent(userId: string, campusId: string, today = new Date().toISOString().slice(0, 10)): ThemePackWithOptin[] {
  const rows = getDb()
    .prepare("SELECT * FROM theme_packs WHERE campus_id = ? AND status = 'published' ORDER BY created_at DESC")
    .all(campusId) as Record<string, unknown>[];
  const optins = new Map(
    (
      getDb()
        .prepare('SELECT pack_id, enabled FROM theme_pack_optins WHERE user_id = ?')
        .all(userId) as { pack_id: string; enabled: number }[]
    ).map((o) => [o.pack_id, o.enabled === 1])
  );
  return rows.map(rowToPack).filter((p) => inWindow(p, today)).map((p) => ({ ...p, enabled: optins.get(p.id) === true }));
}

/** 卡片面：仅用户已 opt-in 的包；未开启返回空数组（调用方据此决定字段是否下发） */
export function activeForToday(userId: string, campusId: string, today = new Date().toISOString().slice(0, 10)): ThemePack[] {
  return listForStudent(userId, campusId, today)
    .filter((p) => p.enabled)
    .map((p) => {
      const { enabled: _enabled, ...pack } = p;
      return pack;
    });
}

export function setThemePackOptIn(userId: string, packId: string, enabled: boolean, campusId: string): void {
  // 租户校验：包不属于本 campus 时按「不存在」处理，不泄露包的存在性（SEC-14/18）
  const pack = getDb().prepare('SELECT campus_id FROM theme_packs WHERE id = ?').get(packId) as { campus_id: string } | undefined;
  if (!pack || pack.campus_id !== campusId) throw new Error('主题包不存在或不可用');
  getDb()
    .prepare(
      `INSERT INTO theme_pack_optins (user_id, pack_id, enabled, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(user_id, pack_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`
    )
    .run(userId, packId, enabled ? 1 : 0, new Date().toISOString());
}

/** campus-config 下发（M1 门禁）：campus 信息 + 当前窗口内已发布主题包 id；非 uibe 自然为空 */
export function getCampusConfigView(campusId: string, today = new Date().toISOString().slice(0, 10)) {
  const db = getDb();
  const cfg = db.prepare('SELECT center_name, crisis_route_json, version FROM campus_configs WHERE campus_id = ?').get(campusId) as
    | { center_name: string; crisis_route_json: string; version: string }
    | undefined;
  const rows = db.prepare("SELECT * FROM theme_packs WHERE campus_id = ? AND status = 'published'").all(campusId) as Record<string, unknown>[];
  const themePackIds = rows.map(rowToPack).filter((p) => inWindow(p, today)).map((p) => p.id);
  return {
    campusId,
    centerName: cfg?.center_name ?? '',
    crisisRoute: cfg ? JSON.parse(cfg.crisis_route_json ?? '{}') : null,
    themePackIds,
    version: cfg?.version ?? null
  };
}
