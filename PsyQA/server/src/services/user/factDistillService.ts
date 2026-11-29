import { callLlmGenerate, shouldUseLlm } from '../llm/llmClient';
import { extractJsonObject } from '../llm/ollamaClient';
import { collectUserSignals, UserSignal } from '../signals/userSignalService';
import { getMemoryControl, isMemorySourcePaused } from '../../db/memoryControlStore';
import { memorySourceText } from './memoryGovernanceService';
import {
  upsertUserFact,
  getFactDistillState,
  recordFactDistillRun,
  UserFactCategory,
  UserFactConfidence
} from './userFactService';

/**
 * L2 记忆蒸馏：把最近若干条用户信号交给 LLM，提炼「关于用户的稳定事实」。
 * - 异步 fire-and-forget，不阻塞回答主链路
 * - 去抖：距上次蒸馏累计新增 ≥4 条对话信号才跑
 * - 安全：riskSensitive 的信号不进入蒸馏输入；输出禁止诊断/危机细节
 */

const MIN_NEW_DIALOGS = 4;
const LOOKBACK_DIALOGS = 10;
const VALID_CATEGORIES = new Set<UserFactCategory | 'context'>([
  'academic',
  'relationship',
  'family',
  'romance',
  'emotion',
  'habit',
  'preference',
  'recent',
  'other',
  'context'
]);

const inFlight = new Set<string>();

function buildDistillPrompt(signals: UserSignal[]): string {
  const lines = signals.map((s, i) => `${i + 1}. [${s.occurredAt}] ${s.text}`);

  return `你是心理支持产品的记忆整理助手。下面是同一位用户最近的对话片段与行为记录。
请提炼「关于这个用户的稳定事实、偏好、处境背景」，输出且只输出 JSON：
{"facts":[{"fact":"...","category":"academic|relationship|family|romance|emotion|habit|preference|recent|other","confidence":"low|medium|high"}]}

规则：
- 只提炼跨对话稳定或反复出现的模式、偏好、处境；一次性情绪波动不算
- fact 用简洁第三人称描述用户，20-40 字，不复述对话原文中的敏感细节
- category 含义：academic=学业 relationship=人际 family=家庭 romance=恋爱 emotion=情绪 habit=生活习惯 preference=支持偏好 recent=近况 other=其他
- confidence：仅出现一次=low，反复印证=medium，高度确定=high
- 禁止诊断、禁止心理疾病标签、禁止记录自伤/危机细节、禁止编造
- 没有值得提炼的内容时输出 {"facts":[]}

用户记录：
${lines.join('\n')}`;
}

function parseFactDrafts(raw: string | null): Array<{
  fact: string;
  category: UserFactCategory;
  confidence: UserFactConfidence;
}> {
  if (!raw) return [];
  const obj = extractJsonObject(raw);
  const list = (obj as { facts?: unknown } | null)?.facts;
  if (!Array.isArray(list)) return [];
  const out: Array<{ fact: string; category: UserFactCategory; confidence: UserFactConfidence }> = [];
  for (const item of list.slice(0, 10)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const fact = String(rec.fact ?? '').trim();
    const category = String(rec.category ?? 'other') as UserFactCategory | 'context';
    const confidence = String(rec.confidence ?? 'medium') as UserFactConfidence;
    if (!fact) continue;
    out.push({
      fact,
      category: VALID_CATEGORIES.has(category) ? (category === 'context' ? 'recent' : category) as UserFactCategory : 'other',
      confidence: ['low', 'medium', 'high'].includes(confidence) ? confidence : 'medium'
    });
  }
  return out;
}

/** 执行一次蒸馏（无论来源），返回新写入/合并的事实数。 */
export async function runFactDistillation(userId: string): Promise<number> {
  if (!userId || userId === 'default_user' || !shouldUseLlm()) return 0;
  const control = getMemoryControl(userId);
  if (control.paused) return 0;
  // 精确失效：只排除被删除/纠正/暂停的来源本身；其余信号不因无关记忆变更而废弃。
  const signals = collectUserSignals(userId, { limit: LOOKBACK_DIALOGS }).flatMap((signal) => {
    if (isMemorySourcePaused(userId, signal.occurredAt)) return [];
    if (signal.type !== 'dialog') return [signal];
    const text = memorySourceText(userId, signal.occurredAt, signal.text);
    return text === null ? [] : [{ ...signal, text }];
  });
  if (signals.length < 3) return 0;

  const prompt = buildDistillPrompt(signals);
  const raw = await callLlmGenerate(prompt, {
    provider: 'auto',
    temperature: 0.2,
    maxTokens: 800,
    timeoutMs: 60000
  });
  if (getMemoryControl(userId).revision !== control.revision || getMemoryControl(userId).paused) return 0;
  const drafts = parseFactDrafts(raw);
  const dialogSignalCount = signals.filter((s) => s.type === 'dialog').length;
  if (!drafts.length) {
    recordFactDistillRun(userId, dialogSignalCount);
    return 0;
  }

  // 溯源：LLM 不指明每条事实来自哪些信号，把整批对话时间记录为可能来源（近似上界），
  // 之后任一来源被删除/纠正时按 source 精确摘除，而不是按时间连坐。
  const batchDialogTimes = signals.filter((s) => s.type === 'dialog').map((s) => s.occurredAt);
  let touched = 0;
  for (const draft of drafts) {
    const fact = upsertUserFact(userId, draft, batchDialogTimes);
    if (fact) touched += 1;
  }
  recordFactDistillRun(userId, dialogSignalCount);
  return touched;
}

/**
 * 异步触发蒸馏：距上次蒸馏的累计对话数不足 MIN_NEW_DIALOGS 则跳过。
 * 供 portraitQueue 等后台链路调用，不阻塞主流程。
 */
export function scheduleFactDistillation(userId: string): void {
  if (!userId || userId === 'default_user' || inFlight.has(userId) || getMemoryControl(userId).paused) return;

  const state = getFactDistillState(userId);
  const recentCount = collectUserSignals(userId, {
    limit: 100,
    types: ['dialog'],
    excludeRiskSensitive: true
  }).length;
  const newSinceLast = recentCount - state.distilledCount;
  if (newSinceLast < MIN_NEW_DIALOGS && state.lastDistillAt) return;
  if (recentCount < 3) return;

  inFlight.add(userId);
  void (async () => {
    try {
      const touched = await runFactDistillation(userId);
      if (touched > 0) {
        console.log(`[fact-distill] user=${userId} merged ${touched} fact(s)`);
      }
    } catch (err) {
      console.warn('[fact-distill] failed:', err);
    } finally {
      inFlight.delete(userId);
    }
  })();
}
