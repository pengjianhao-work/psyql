import { generateConversationPortrait } from './portraitService';
import {
  getStructuredPsychTimeline,
  updateDialogPortrait,
  PsychSnapshot
} from '../common/historyManager';
import { PsychStatModel } from '../psych/psychStatsService';
import { ConversationPortrait } from '../common/historyManager';
import { scheduleFactDistillation } from './factDistillService';
import { canWriteDialogMemory, getMemoryControl } from '../../db/memoryControlStore';

const inFlight = new Set<string>();

export function schedulePortraitGeneration(params: {
  userId: string;
  dialogTime: string;
  question: string;
  answer: string;
  psychSnapshot: PsychSnapshot;
  statModel: PsychStatModel;
  tryLlm: boolean;
}): void {
  const key = `${params.userId}:${params.dialogTime}`;
  const revision = getMemoryControl(params.userId).revision;
  if (!canWriteDialogMemory(params.userId, params.dialogTime, revision)) {
    updateDialogPortrait(params.userId, params.dialogTime, {
      ...buildPlaceholderPortrait(), summary: '本轮未写入自动画像',
      emotionalPresentation: '记忆设置已更新，本轮仅保留聊天记录和安全报告。'
    });
    return;
  }
  if (inFlight.has(key)) return;
  inFlight.add(key);

  void (async () => {
    try {
      const priorContext = getStructuredPsychTimeline(params.userId, 4);
      const portrait = await generateConversationPortrait({
        userQuery: params.question,
        botReply: params.answer,
        psych: params.psychSnapshot,
        userId: params.userId,
        priorContext,
        statModel: params.statModel,
        tryLlm: params.tryLlm
      });
      if (!canWriteDialogMemory(params.userId, params.dialogTime, revision)) {
        updateDialogPortrait(params.userId, params.dialogTime, {
          ...buildPlaceholderPortrait(), summary: '本轮未写入自动画像',
          emotionalPresentation: '记忆设置已更新，已丢弃旧的自动整理结果。'
        });
        return;
      }
      updateDialogPortrait(params.userId, params.dialogTime, portrait);
      scheduleFactDistillation(params.userId);
    } catch (err) {
      console.warn('Async portrait generation failed:', err);
    } finally {
      inFlight.delete(key);
    }
  })();
}

export function buildPlaceholderPortrait(): ConversationPortrait {
  return {
    summary: '咨询画像生成中…',
    emotionalPresentation: '系统正在根据本轮对话整理情绪呈现，请稍后刷新查看。',
    coreConcerns: [],
    observedPatterns: [],
    strengths: [],
    supportNeeds: [],
    recommendedFocus: '稍后查看完整画像',
    confidence: 'low',
    llmUsed: false,
    generatedAt: new Date().toISOString()
  };
}
