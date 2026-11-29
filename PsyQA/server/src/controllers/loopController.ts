import { Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import { resolveStudentUserId } from '../utils/resolveUserId';
import { resolveCampusId } from '../utils/campus';
import { createWellbeingCheckin, listWellbeingCheckins } from '../services/loop/checkinService';
import {
  adjustPlan,
  createSupportPlan,
  getActivePlan,
  listPlans,
  updateActionStatus,
  ActionStatus
} from '../services/loop/supportPlanService';
import {
  addReflection,
  getSafetyPlan,
  listReflections,
  upsertSafetyPlan,
  ReflectionScope
} from '../services/loop/reflectionService';
import { createResource, listResources, setResourceActive, ResourceKind } from '../services/loop/resourceService';
import { runLoopTurn } from '../services/loop/loopRuntime';
import { getTodayState, getWeeklySummary } from '../services/loop/loopOrchestrator';
import { setGlowEnabled } from '../services/loop/glowService';
import {
  createThemePack,
  getCampusConfigView,
  getThemePack,
  listForStudent,
  setThemePackOptIn,
  transitionThemePack,
  ThemePackAction
} from '../services/loop/themePackService';
import { detectHighRiskWord, wheelByQuadrant, GRAY_CLARIFY_PROMPT, WHEEL_VERSION } from '../services/loop/emotionWheel';
import { resolveCrisisRoute } from '../services/loop/crisisRouteService';

const uid = (req: AuthRequest, res: Response): string | null => resolveStudentUserId(req, res, req.body?.userId);
const campus = (req: AuthRequest): string => resolveCampusId(req);

export const postCheckin = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = uid(req, res);
  if (!userId) return;
  try {
    const b = req.body ?? {};
    // 高风险词预检（规则层，不依赖 LLM）：命中则不完成普通签到，进入 GRAY_CLARIFY（PRD v0.3 §7.1 / SEC-13）
    if (b.skipped !== true) {
      const words: string[] = Array.isArray(b.emotionWords) ? b.emotionWords.map(String) : [];
      const hit = detectHighRiskWord([...words, b.eventText, b.mood, b.note]);
      if (hit) {
        res.json({
          grayClarify: true,
          safety: 'gray',
          prompt: GRAY_CLARIFY_PROMPT,
          reasonCode: 'wheel_high_risk_word'
        });
        return;
      }
    }
    const c = createWellbeingCheckin(userId, {
      mood: b.mood,
      stress: b.stress,
      sleepHours: b.sleepHours,
      energy: b.energy,
      eventText: b.eventText,
      skipped: b.skipped === true,
      valence: b.valence,
      emotionWords: b.emotionWords,
      wheelVersion: b.wheelVersion ?? (Array.isArray(b.emotionWords) && b.emotionWords.length ? WHEEL_VERSION : null)
    }, campus(req));
    res.json({ checkin: c });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
};

/** 轮盘词表下发：情绪觉察词，非临床量表 */
export const getEmotionWheel = async (_req: AuthRequest, res: Response): Promise<void> => {
  res.json({ version: WHEEL_VERSION, quadrants: wheelByQuadrant(), disclaimer: '情绪觉察词，非临床量表评估' });
};

export const getCheckins = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;
  res.json({ checkins: listWellbeingCheckins(userId, Number(req.query.limit) || 14, campus(req)) });
};

export const postPlan = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = uid(req, res);
  if (!userId) return;
  try {
    const b = req.body ?? {};
    const plan = createSupportPlan(userId, b.goalText, Array.isArray(b.actions) ? b.actions : [], 'manual', campus(req));
    res.json({ plan });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
};

export const getPlans = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;
  res.json({ active: getActivePlan(userId, campus(req)), plans: listPlans(userId, 8, campus(req)) });
};

export const postActionStatus = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = uid(req, res);
  if (!userId) return;
  try {
    const action = updateActionStatus(userId, Number(req.body?.actionId), req.body?.status as ActionStatus, campus(req));
    if (!action) {
      res.status(404).json({ error: '行动不存在' });
      return;
    }
    res.json({ action });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
};

export const postAdjustPlan = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = uid(req, res);
  if (!userId) return;
  try {
    const b = req.body ?? {};
    const plan = adjustPlan(userId, Number(b.planId), b.goalText, Array.isArray(b.actions) ? b.actions : [], campus(req));
    if (!plan) {
      res.status(404).json({ error: '计划不存在' });
      return;
    }
    res.json({ plan });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
};

export const postReflection = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = uid(req, res);
  if (!userId) return;
  try {
    const b = req.body ?? {};
    const r = addReflection(userId, {
      scope: b.scope as ReflectionScope,
      lines: Array.isArray(b.lines) ? b.lines : [],
      helped: b.helped,
      notHelped: b.notHelped,
      adjustNote: b.adjustNote
    }, campus(req));
    res.json({ reflection: r });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
};

export const getReflections = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;
  res.json({ reflections: listReflections(userId, req.query.scope as ReflectionScope | undefined, 20, campus(req)) });
};

export const getMySafetyPlan = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;
  res.json({ safetyPlan: getSafetyPlan(userId) });
};

export const putSafetyPlan = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = uid(req, res);
  if (!userId) return;
  const b = req.body ?? {};
  res.json({
    safetyPlan: upsertSafetyPlan(userId, {
      contacts: Array.isArray(b.contacts) ? b.contacts : [],
      coping: Array.isArray(b.coping) ? b.coping : [],
      warningSigns: Array.isArray(b.warningSigns) ? b.warningSigns : []
    }, campus(req))
  });
};

export const getResources = async (req: AuthRequest, res: Response): Promise<void> => {
  res.json({ resources: listResources(req.query.kind as ResourceKind | undefined) });
};

export const postResource = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const b = req.body ?? {};
    res.json({ resource: createResource({ kind: b.kind, title: b.title, body: b.body, sourceRef: b.sourceRef }) });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
};

export const patchResource = async (req: AuthRequest, res: Response): Promise<void> => {
  const ok = setResourceActive(Number(req.params.id), req.body?.active === true);
  res.status(ok ? 200 : 404).json({ ok });
};

export const postCompanion = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = uid(req, res);
  if (!userId) return;
  const text = String(req.body?.text ?? '').slice(0, 2000);
  res.json(runLoopTurn(userId, text, campus(req)));
};

export const getToday = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = resolveStudentUserId(req, res, req.query.userId as string | undefined);
  if (!userId) return;
  res.json(getTodayState(userId, undefined, campus(req)));
};

export const getWeekSummary = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = resolveStudentUserId(req, res, req.query.userId as string | undefined);
  if (!userId) return;
  const weekOf = typeof req.query.weekOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.weekOf)
    ? req.query.weekOf
    : undefined;
  res.json(getWeeklySummary(userId, weekOf, campus(req)));
};

/** 闭环偏好设置（目前只有微光开关，FR-16 可关闭断言） */
export const putPreferences = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = uid(req, res);
  if (!userId) return;
  const enabled = req.body?.glowEnabled;
  if (typeof enabled !== 'boolean') {
    res.status(400).json({ error: 'glowEnabled 需要是布尔值' });
    return;
  }
  setGlowEnabled(userId, enabled);
  res.json({ glowEnabled: enabled });
};

/** 主题包发现列表（学生，FR-15）：published + 窗口内 + 本 campus，附 opt-in 状态 */
export const getThemePacks = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = resolveStudentUserId(req, res, req.query.userId as string | undefined);
  if (!userId) return;
  res.json({ themePacks: listForStudent(userId, campus(req)) });
};

/** opt-in/out：默认关闭，用户主动开启，可随时关闭；不产生任何「错过」提示 */
export const putThemePackOptIn = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = uid(req, res);
  if (!userId) return;
  const pack = getThemePack(String(req.params.id ?? ''));
  if (!pack || pack.campusId !== campus(req) || pack.status !== 'published') {
    res.status(404).json({ error: '主题包不存在或未发布' });
    return;
  }
  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean') {
    res.status(400).json({ error: 'enabled 需要是布尔值' });
    return;
  }
  setThemePackOptIn(userId, pack.id, enabled, campus(req));
  res.json({ enabled });
};

/** 审核面（counselor/admin）：建草稿，文案词表在 service 层断言 */
export const postThemePack = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = req.authUser;
  if (!actor) {
    res.status(401).json({ error: '未登录' });
    return;
  }
  try {
    const b = req.body ?? {};
    const pack = createThemePack(
      {
        id: String(b.id ?? ''),
        themeKey: String(b.themeKey ?? ''),
        title: String(b.title ?? ''),
        normalizingCopy: String(b.normalizingCopy ?? ''),
        microActions: Array.isArray(b.microActions) ? b.microActions.map(String) : [],
        resource: {
          title: String(b.resource?.title ?? ''),
          body: String(b.resource?.body ?? ''),
          sourceRef: String(b.resource?.sourceRef ?? '')
        },
        windowStart: b.windowStart ?? null,
        windowEnd: b.windowEnd ?? null
      },
      campus(req),
      actor.id
    );
    res.json({ themePack: pack });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
};

/** 状态机转换：submit/publish/reject/archive；跨租户 403 且落审计（SEC-18） */
export const postThemePackTransition = async (req: AuthRequest, res: Response): Promise<void> => {
  const actor = req.authUser;
  if (!actor) {
    res.status(401).json({ error: '未登录' });
    return;
  }
  try {
    const pack = transitionThemePack(String(req.params.id ?? ''), req.body?.action as ThemePackAction, actor.id, campus(req));
    if (!pack) {
      res.status(403).json({ error: '无权操作其他租户的主题包' });
      return;
    }
    res.json({ themePack: pack });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
};

/** campus-config 下发（M1 门禁）：center 信息 + 当前窗口内已发布主题包 id */
export const getCampusConfig = async (req: AuthRequest, res: Response): Promise<void> => {
  // SEC-17：危机路由随配置下发——校内资源未确认/非服务时间时恒为全国热线兜底
  res.json({ ...getCampusConfigView(campus(req)), crisisRoute: resolveCrisisRoute(campus(req)) });
};
