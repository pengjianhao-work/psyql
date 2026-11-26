import type { AuthRequest } from '../middleware/authMiddleware';

export const DEFAULT_CAMPUS_ID = 'uibe';
/** 公共租户仅枚举预留，v0.3 不开放注册与写入 */
export const PUBLIC_CAMPUS_ID = 'public';

const CAMPUS_ID_PATTERN = /^[a-z0-9-]{2,32}$/;

export function isValidCampusId(raw: unknown): raw is string {
  return typeof raw === 'string' && CAMPUS_ID_PATTERN.test(raw);
}

/**
 * 租户解析：只从服务端 session 账号派生，绝不接受客户端传入的 campusId。
 * 游客/未登录一律回落默认租户 uibe（v0.3 单校首发）。
 */
export function resolveCampusId(req: AuthRequest): string {
  const campus = req.authUser?.campusId;
  return isValidCampusId(campus) ? campus : DEFAULT_CAMPUS_ID;
}
