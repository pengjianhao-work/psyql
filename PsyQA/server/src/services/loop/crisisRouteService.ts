/**
 * 危机路由（PRD v0.3 §7.4 / SEC-17）：按租户配置解析危机时刻该给的求助资源。
 *
 * 不变量：
 * - 校内中心信息必须经官方确认（center_hours_json.confirmed）且在服务时间内，
 *   才与全国热线并列展示；否则一律兜底全国热线 + 120/110；
 * - 任何分支的文案不得出现「下班/明天再来/休息时间」类拒人措辞——
 *   危机路由的兜底永远是「现在就有地方可去」；
 * - 不把校内资源写成 24 小时；未确认时仅可给公开页面链接，不声称直连；
 * - 纯函数 + 规则层使用，不进 LLM prompt（PRD §4：Agent 提示词不内嵌校内资源）。
 */
import { getDb } from '../../db/database';
import { CRISIS_HOTLINE } from '../psych/emotionService';

export interface CrisisRouteView {
  mode: 'campus_center' | 'fallback_national';
  /** 全国心理援助热线：任何分支都带 */
  hotline: string;
  /** 紧急电话提示：任何分支都带 */
  emergency: string;
  /** 校内中心（仅官方确认且在服务时间内才非空） */
  campusCenter: { name: string; note: string } | null;
  /** 规则层资源卡文案（不含拒人措辞） */
  copy: string;
}

/** 拒人措辞词表：任何分支文案不得出现，测试逐条断言（SEC-17） */
export const CRISIS_ROUTE_FORBIDDEN_PHRASES = ['下班', '明天再来', '休息时间', '工作时间外', '非服务时间请'];

interface CenterHours {
  confirmed?: boolean;
  /** 例：{ "mon-fri": "09:00-17:00" }；空或无法解析视为未配置 */
  windows?: Record<string, string>;
  publicLink?: string;
}

const parseJson = <T>(raw: string | undefined, fallback: T): T => {
  try {
    return raw ? ({ ...fallback, ...JSON.parse(raw) } as T) : fallback;
  } catch {
    return fallback;
  }
};

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** 是否处于服务时间窗。窗口字符串例："09:00-17:00"；键支持 mon / mon-fri / all */
export function withinServiceHours(now: Date, windows: Record<string, string>): boolean {
  const day = DAY_KEYS[now.getDay()];
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  for (const [key, span] of Object.entries(windows)) {
    const keys = key.split('-');
    const covered =
      key === 'all' ||
      key === day ||
      (keys.length === 2 &&
        DAY_KEYS.indexOf(keys[0]) >= 0 &&
        DAY_KEYS.indexOf(keys[1]) >= DAY_KEYS.indexOf(keys[0]) &&
        DAY_KEYS.indexOf(day) >= DAY_KEYS.indexOf(keys[0]) &&
        DAY_KEYS.indexOf(day) <= DAY_KEYS.indexOf(keys[1]));
    if (!covered) continue;
    const m = span.match(/^(\d{2}:\d{2})-(\d{2}:\d{2})$/);
    if (m && hhmm >= m[1] && hhmm <= m[2]) return true;
  }
  return false;
}

export function resolveCrisisRoute(campusId: string, now = new Date()): CrisisRouteView {
  const row = getDb()
    .prepare('SELECT center_name, center_hours_json, crisis_route_json FROM campus_configs WHERE campus_id = ?')
    .get(campusId) as { center_name: string; center_hours_json: string; crisis_route_json: string } | undefined;

  const hours = parseJson<CenterHours>(row?.center_hours_json, {});
  const route = parseJson<{ mode?: string; publicLink?: string }>(row?.crisis_route_json, {});
  const centerName = (row?.center_name ?? '').trim();
  const confirmed = hours.confirmed === true && centerName.length > 0;
  const inHours = confirmed && hours.windows ? withinServiceHours(now, hours.windows) : false;

  const emergency = '情况紧急时请直接拨打 120 或 110。';
  if (route.mode === 'campus_center' && inHours) {
    return {
      mode: 'campus_center',
      hotline: CRISIS_HOTLINE,
      emergency,
      campusCenter: { name: centerName, note: '校内心理中心现在可以联系' },
      copy: `现在就可以联系${centerName}；也可以随时拨打${CRISIS_HOTLINE}。${emergency}`
    };
  }

  // 兜底分支：未确认 / 未配置 / 服务时间外——永远指向现在就可用的资源
  const linkNote = hours.publicLink || route.publicLink ? `学校心理中心的公开信息可以看这里：${hours.publicLink || route.publicLink}。` : '';
  return {
    mode: 'fallback_national',
    hotline: CRISIS_HOTLINE,
    emergency,
    campusCenter: null,
    copy: `${CRISIS_HOTLINE}，随时有人接听。${linkNote}${emergency}`
  };
}
