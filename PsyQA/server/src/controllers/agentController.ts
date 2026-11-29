import { Response } from 'express';
import { AuthRequest } from '../middleware/authMiddleware';
import { resolveStudentUserId } from '../utils/resolveUserId';
import { governedAgentProfile } from '../services/user/memoryGovernanceService';
import { listMemoryOverrides } from '../db/memoryControlStore';
import {
  ensureUserAgentProfile,
  getUserAgentProfile,
  updateUserAgentProfile
} from '../db/userAgentStore';
import type { InterventionProfile, UserStaticProfile } from '../types/userAgent';
import {
  getRagBlendWeights,
  resolveAgentPhase,
  buildAgentExportBundle,
  listUserDialogMemories,
  deleteUserDialogMemory
} from '../services/user/userMemoryService';
import {
  parseSupportAnswers,
  supportQuestions
} from '../services/user/supportPreferences';
import {
  PersonaValidationError,
  validatePersona
} from '../services/user/personaService';

export function getSupportPreferences(req: AuthRequest, res: Response): void {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;

  const profile = ensureUserAgentProfile(userId);
  const answers = parseSupportAnswers(profile.basicJson?.supportPreferences ?? {}) ?? {};
  res.json({
    questions: supportQuestions,
    answers
  });
}

export function saveSupportPreferences(req: AuthRequest, res: Response): void {
  const userId = resolveStudentUserId(req, res, req.body?.userId);
  if (!userId) return;

  const parsed = parseSupportAnswers(req.body?.answers);
  if (!parsed) {
    res.status(400).json({ error: '支持偏好格式无效' });
    return;
  }

  const current = ensureUserAgentProfile(userId);
  const updated = updateUserAgentProfile(userId, {
    basicJson: {
      ...(current.basicJson ?? {}),
      supportPreferences: parsed
    }
  });
  res.json({
    answers: updated.basicJson?.supportPreferences ?? parsed
  });
}

export function getUserAgentProfileHandler(req: AuthRequest, res: Response): void {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;

  const profile = ensureUserAgentProfile(userId);
  const weights = getRagBlendWeights(userId);
  const phase = resolveAgentPhase(userId);

  res.json({
    ...governedAgentProfile(profile),
    phase,
    ragWeights: weights
  });
}

export function patchUserAgentProfileHandler(req: AuthRequest, res: Response): void {
  const userId = resolveStudentUserId(req, res, req.body?.userId);
  if (!userId) return;

  const body = req.body as {
    basic?: UserStaticProfile;
    intervention?: Partial<InterventionProfile>;
    agentSystemPrompt?: string;
  };

  const current = ensureUserAgentProfile(userId);
  const patch: Parameters<typeof updateUserAgentProfile>[1] = {};

  if (body.basic !== undefined) {
    // 形象卡先过服务端校验再入库；persona: null 表示清空
    const rawPersona = (body.basic as { persona?: unknown }).persona;
    if (rawPersona !== undefined) {
      try {
        body.basic = {
          ...body.basic,
          persona: rawPersona === null ? undefined : validatePersona(rawPersona)
        };
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof PersonaValidationError
              ? err.message
              : '形象设定格式无效'
        });
        return;
      }
    }
    patch.basicJson = { ...(current.basicJson ?? {}), ...body.basic };
  }

  if (body.intervention !== undefined) {
    patch.interventionJson = {
      effectiveApproaches: body.intervention.effectiveApproaches ?? current.interventionJson?.effectiveApproaches ?? [],
      avoidPhrases: body.intervention.avoidPhrases ?? current.interventionJson?.avoidPhrases ?? [],
      sensitiveTopics: body.intervention.sensitiveTopics ?? current.interventionJson?.sensitiveTopics ?? [],
      preferredTone: body.intervention.preferredTone ?? current.interventionJson?.preferredTone
    };
  }

  if (body.agentSystemPrompt !== undefined) {
    patch.agentSystemPrompt = body.agentSystemPrompt;
  }

  const updated = updateUserAgentProfile(userId, patch);
  res.json({
    message: '专属画像已更新',
    profile: updated,
    phase: resolveAgentPhase(userId),
    ragWeights: getRagBlendWeights(userId)
  });
}

export function getUserAgentProfileAdmin(req: AuthRequest, res: Response): void {
  const userId = String(req.query.userId || '');
  if (!userId) {
    res.status(400).json({ error: '缺少 userId' });
    return;
  }
  const profile = getUserAgentProfile(userId);
  if (!profile) {
    res.status(404).json({ error: '用户画像不存在' });
    return;
  }
  res.json({
    ...profile,
    phase: resolveAgentPhase(userId),
    ragWeights: getRagBlendWeights(userId)
  });
}

export function exportUserAgentProfileHandler(req: AuthRequest, res: Response): void {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;

  const bundle = buildAgentExportBundle(userId);
  const filename = `psyqa-agent-${userId}-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(JSON.stringify(bundle, null, 2));
}

export function listUserAgentMemoriesHandler(req: AuthRequest, res: Response): void {
  const userId = resolveStudentUserId(req, res, req.query.userId);
  if (!userId) return;
  res.json({ memories: listUserDialogMemories(userId) });
}

export async function deleteUserAgentMemoryHandler(req: AuthRequest, res: Response): Promise<void> {
  const userId = resolveStudentUserId(req, res, req.body?.userId);
  if (!userId) return;
  const dialogTime = String(req.body?.dialogTime || '');
  if (!dialogTime) {
    res.status(400).json({ error: '缺少 dialogTime' });
    return;
  }
  const result = await deleteUserDialogMemory(userId, dialogTime);
  res.json({ message: result.deleted ? '记忆已删除' : '未找到该记忆', ...result });
}
