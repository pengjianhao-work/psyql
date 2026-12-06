import { SimilarQuestion } from '../../types';
import { getMemoryControl } from '../../db/memoryControlStore';
import { retrieveKnowledge, retrieveCampusKnowledge, KnowledgeItem, mergeRankedReferencesRRF } from '../knowledge/ragService';
import { SearchResult, searchVectorDb } from '../knowledge/vectorDBService';
import { formatEpisodeInstruction, planEpisode } from '../user/episodeLink';
import {
  saveDialog,
  getUserSummaries,
  getRecentDialogTranscript,
  buildWorkingMemory,
  generateSummary,
  getLastPsychSnapshot,
  getUserPsychSnapshots,
  PsychSnapshot
} from '../common/historyManager';
import { refreshUserProfile } from '../user/userProfileService';
import { noteConversationTurn, resolveConversation } from '../../db/conversationStore';
import { saveAnswerCitations } from '../../db/historyStore';
import { getLatestPublishedVersion } from '../wiki/wikiVersionService';
import type { Citation } from '../../types/memoryCenter';
import {
  buildAgentPromptContext,
  formatPersonalMemories,
  pickPersonalMemories,
  formatDurableMemory,
  rememberTurnExperience,
  scheduleUserDialogIndex,
  searchPersonalMemories,
  setDialogIndexPaused
} from '../user/userMemoryService';
import {
  buildPsychStatModel,
  applyStatisticalFusion,
  refineMetricsWithSignals,
  PsychStatModel
} from '../psych/psychStatsService';
import { ConversationPortrait } from '../user/portraitService';
import { buildPlaceholderPortrait } from '../user/portraitQueue';
import { buildPlaceholderReport, scheduleReportEnrichment } from '../common/reportQueue';
import {
  getEmotionStyle,
  getCategoryName,
  EmotionAnalysis,
  RiskAssessment,
  ProblemAnalysis,
  EmotionType,
  analyzeEmotion,
  assessRisk,
  analyzeProblem
} from '../psych/emotionService';
import { getInterventionPlan, ETHICS_FOOTER, HIGH_RISK_CLARIFICATION } from '../psych/interventionService';
import { analyzePsychState, PsychAnalysisBundle } from '../psych/psychAnalysisService';
import {
  classifyIntent,
  formatIntentDirective,
  intentKnowledgeLimit,
  intentMemoryLimit,
  needsPsychModel,
  IntentAnalysis
} from '../psych/intentService';
import { getCarePlanSuggestion } from '../psych/carePlanHints';
import { getOllamaModel, resolveOllamaGenerateUrl } from '../llm/ollamaClient';
import { markOllamaUnavailable } from '../llm/ollamaAvailability';
import { callLlmGenerate, getLastActiveLlmProvider, isLlmAvailable, shouldUseLlm } from '../llm/llmClient';
import { shouldRunCounselAgent, runCounselAgent, type ReActStep } from '../llm/counselAgent';
import { isValidCounselAnswer, sanitizeCounselAnswer } from '../llm/counselAnswerSanitizer';
import { getZhipuModel as getZhipuModelFromEnv } from '../llm/zhipuClient';
import { enhanceQueryWithKeywords } from './questionCatalog';
import {
  filterSimilarQuestionsForDisplay,
  filterKnowledgeForDisplay,
  hasDirectTopicOverlap
} from '../../utils/relevanceFilter';
import { stripUserQuestionEcho } from '../../utils/answerSanitizer';
import { sanitizeForumStyle } from '../../utils/forumStyleSanitizer';
import { mineImplicitNeeds } from '../psych/implicitNeedsService';
import { getSeasonalRagBoost } from '../knowledge/seasonalRagPolicy';
import {
  getCampusScene,
  buildCampusScenePromptBlock
} from '../knowledge/campusSceneService';
import { searchWiki, formatWikiForPrompt } from '../wiki/wikiService';
import type { WikiHit } from '../wiki/wikiTypes';
import { listActiveTrendTerms, formatTrendContext } from '../trend/trendService';
import {
  searchWeb,
  needsFreshWebSearch,
  formatWebResultsForPrompt,
  type WebResult
} from '../search/webSearchService';
import { resolveCounselSkill, shouldPrefetchWeb, isSafetyContext } from '../skills/counselSkills';
import { COUNSEL_REPLY_GUIDANCE } from '../llm/counselReplyPrompt';
import { getUserAgentProfile } from '../../db/userAgentStore';
import { buildSupportReplyGuidance } from '../user/supportPreferences';
import { env } from '../../config/env';

export interface CombinedAnswer {
  answer: string;
  knowledgeSources: KnowledgeItem[];
  similarQuestions: SimilarQuestion[];
  vectorDbResults?: SearchResult[];
  summary?: string;
  emotion?: EmotionAnalysis;
  risk?: RiskAssessment;
  problem?: ProblemAnalysis;
  intent?: IntentAnalysis;
  emotionStyle?: { greeting: string; tone: string; color: string; emoji: string };
  intervention?: { frameworkId: string; frameworkName: string };
  carePlan?: { categoryName: string; suggestion: string };
  analysisSources?: PsychAnalysisBundle['sources'];
  llmUsed?: boolean;
  report?: string;
  statModel?: PsychStatModel;
  modelUsed?: string;
  responseTime?: number;
  dialogId?: string;
  conversationId?: string;
  portrait?: ConversationPortrait;
  /** 完整评估报告异步生成中 */
  reportPending?: boolean;
  /** ReAct 推理链 */
  reactUsed?: boolean;
  reactMode?: 'full' | 'prefetch' | 'planner' | 'tot' | 'loop' | 'off';
  reactTrace?: ReActStep[];
  /** 生成路径提示：检索未命中 / 知识库空 / LLM 回退等 */
  generationHint?: 'llm_ok' | 'retrieval_miss' | 'kb_empty' | 'llm_fallback' | 'rule_only' | 'fast_kb';
  /** 对话结束即时简易报告（完整版异步生成） */
  briefReport?: string;
  /** 隐性心理诉求挖掘 */
  implicitNeeds?: Array<{
    id: string;
    implicitConcern: string;
    suggestedPrompt: string;
    confidence: number;
  }>;
  /** 当前季节 RAG 策略标签 */
  seasonalRagLabel?: string;
  /** 本轮回答注入的 Wiki 主题页（供前端"延伸阅读"溯源，安全路径为 null） */
  wikiSource?: { slug: string; title: string; summary: string } | null;
  /** 本次回答实际注入的记忆/Wiki 引用快照 */
  citations?: import('../../types/memoryCenter').Citation[];
}

interface ModelConfig {
  name: string;
  apiUrl: string;
  options: {
    temperature: number;
    num_predict: number;
    top_p: number;
    top_k: number;
    repeat_penalty: number;
    stop?: string[];
  };
}

const OLLAMA_GENERATE_URL = resolveOllamaGenerateUrl();

const MODEL_CONFIGS: Record<string, ModelConfig> = {
  'qwen:7b': {
    name: 'Qwen-7B',
    apiUrl: OLLAMA_GENERATE_URL,
    options: {
      temperature: 0.45,
      num_predict: 1024,
      top_p: 0.92,
      top_k: 40,
      repeat_penalty: 1.05
    }
  },
  'qwen:14b': {
    name: 'Qwen-14B',
    apiUrl: OLLAMA_GENERATE_URL,
    options: {
      temperature: 0.4,
      num_predict: 1200,
      top_p: 0.9,
      top_k: 30,
      repeat_penalty: 1.05
    }
  },
  'deepseek-chat:6.7b': {
    name: 'DeepSeek-Chat-6.7B',
    apiUrl: OLLAMA_GENERATE_URL,
    options: {
      temperature: 0.45,
      num_predict: 1200,
      top_p: 0.95,
      top_k: 50,
      repeat_penalty: 1.04
    }
  }
};

/** 聊天区展示上限（不含 ethics 页脚）*/
const MAX_ANSWER_CHARS = 900;
const MIN_ANSWER_CHARS = 120;

const CURRENT_MODEL = getOllamaModel();
const MAX_RETRIES = 3;
const RETRY_DELAY = 1000;

const cache = new Map<string, { answer: string; timestamp: number }>();
const CACHE_TTL = env.answerCacheTtlMs;
const CACHE_MAX_SIZE = 1000;
const QUESTION_REPEAT_WINDOW_MS = 30 * 60 * 1000;
const recentQuestionAsks = new Map<string, { count: number; lastAt: number }>();

function normalizeQuestionKey(question: string): string {
  return question.trim().replace(/\s+/g, '');
}

let lastRepeatSweep = 0;

/** 定期清理超出重复窗口的条目，避免长运行无界增长 */
function sweepRecentQuestionAsks(now: number): void {
  if (now - lastRepeatSweep < 10 * 60 * 1000) return;
  lastRepeatSweep = now;
  for (const [key, value] of recentQuestionAsks) {
    if (now - value.lastAt > QUESTION_REPEAT_WINDOW_MS) recentQuestionAsks.delete(key);
  }
}

/** 同一用户重复问相同问题时递增；用于跳过缓存并提示换表述 */
function trackQuestionRepeat(userId: string, question: string): number {
  const key = `${userId}:${normalizeQuestionKey(question)}`;
  const now = Date.now();
  sweepRecentQuestionAsks(now);
  const prev = recentQuestionAsks.get(key);
  if (!prev || now - prev.lastAt > QUESTION_REPEAT_WINDOW_MS) {
    recentQuestionAsks.set(key, { count: 1, lastAt: now });
    return 1;
  }
  const count = prev.count + 1;
  recentQuestionAsks.set(key, { count, lastAt: now });
  return count;
}

function buildAnswerVariationHint(askRepeat: number): string {
  if (askRepeat <= 1) return '';
  const styles = [
    '从身体感受（失眠、胸闷、走神）切入，再谈学业压力',
    '用「小步行动」角度给 2–3 条不同建议（如番茄钟、和室友聊一句、写 3 行日记）',
    '先肯定「愿意反复来问」本身，再换一组放松/时间管理技巧',
    '用宿舍或课堂具体场景举例，避免空泛鸡汤'
  ];
  const style = styles[(askRepeat - 2) % styles.length];
  return `【重要】用户第 ${askRepeat} 次提出相同或非常相似的问题。请换一种说法与结构，${style}；勿复制「亲爱的同学」等模板开头，避免与上次回复雷同。`;
}

function getCacheKey(
  userId: string,
  question: string,
  riskLevel: string,
  intentKind: string,
  context: string,
  memoryRevision: number
): string {
  return `v7:${userId}:${memoryRevision}:${riskLevel}:${intentKind}:${question}:${context}`.substring(0, 360);
}

function shouldSkipAnswerCache(riskLevel: string): boolean {
  return riskLevel === 'high' || riskLevel === 'critical';
}

function shouldUseAnswerCache(riskLevel: string, askRepeat: number): boolean {
  if (!env.answerCacheEnabled || CACHE_TTL <= 0) return false;
  if (shouldSkipAnswerCache(riskLevel)) return false;
  if (askRepeat > 1) return false;
  return true;
}

/** 统一回复结构：共情详、建议简；去掉「今日3步」与正文内专业参考长段*/
function normalizeAnswerStructure(answer: string): string {
  let text = answer.trim();

  text = text.replace(
    /\*\*今天就能开始的\s*3\s*个小步骤\*\*[\s\S]*?(?=\n\n\*\*|\n\n---|\n\n【重要说明】|$)/gi, '');
  text = text.replace(/\*\*今天\s*可做的\s*3\s*步\*\*[\s\S]*?(?=\n\n|$)/gi, '');
  text = text.replace(/\*\*今天\s*3\s*步\*\*[\s\S]*?(?=\n\n|$)/gi, '');

  text = text.replace(/\*\*专业参考\*\*[\s\S]*?(?=\n\n\*\*今天|\n\n---|\n\n【重要说明】|$)/gi, '');
  text = text.replace(
    /(?:\*\*参考建议\s*\d+\*\*[\s\S]*?)(?=(?:\n\n\*\*参考建议\s*\d+|\n\n\*\*今天|\n\n---|\n\n【重要说明】|$))/gi, '');

  text = text.replace(
    /\*\*我们可以这样理解当下\*\*\s*\n+[\s\S]*?(?=\n\n\*\*)/,
    '困扰往往与压力、人际或自我期待交织；先让情绪被看见，再慢慢找办法，会比逼自己立刻好起来更可持续。\n\n');

  text = text.replace(/\n{3,}/g, '\n\n').trim();
  return text;
}

/** 去掉 LLM 开头复述用户原话 — 见 utils/answerSanitizer.ts */

/** 模型常把「· 建议」写在同一行，这里拆成独立行，恢复分点排版 */
function normalizeBulletLines(text: string): string {
  let out = text;
  out = out.replace(/([。！？；])\s*·\s*/g, '$1\n· ');
  out = out.replace(/(^|\n)\s*·\s*/g, '$1· ');
  out = out.replace(/\n{3,}/g, '\n\n');
  return out.trim();
}

function truncateSnippet(text: string, maxLen: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= maxLen) return t;
  return `${t.slice(0, maxLen)}…`;
}

function formatKnowledgeForPrompt(knowledge: KnowledgeItem[]): string {
  return knowledge
    .map((k, i) => {
      const question = sanitizeForumStyle(k.question);
      const answer = sanitizeForumStyle(k.answer);
      return `${i + 1}. 问：${truncateSnippet(question, 40)}\n   要点：${truncateSnippet(answer, 180)}`;
    })
    .join('\n\n');
}

function clampAnswerLength(answer: string, maxLen = MAX_ANSWER_CHARS): string {
  const trimmed = answer.trim();
  if (trimmed.length <= maxLen) return trimmed;
  const cut = trimmed.slice(0, maxLen);
  const lastBreak = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('。'), cut.lastIndexOf('！'));
  if (lastBreak > maxLen * 0.55) {
    return cut.slice(0, lastBreak + 1).trim();
  }
  return `${cut.trim()}…`;
}

function getCachedAnswer(key: string): string | null {
  if (CACHE_TTL <= 0) return null;
  const cached = cache.get(key);
  if (!cached) {
    return null;
  }

  if (Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.answer;
  }
  cache.delete(key);
  return null;
}

function setCachedAnswer(key: string, answer: string): void {
  cache.set(key, { answer, timestamp: Date.now() });
  if (cache.size > CACHE_MAX_SIZE) {
    let oldestKey: string | undefined;
    let oldestTimestamp = Number.POSITIVE_INFINITY;

    for (const [currentKey, value] of cache.entries()) {
      if (value.timestamp < oldestTimestamp) {
        oldestTimestamp = value.timestamp;
        oldestKey = currentKey;
      }
    }

    if (oldestKey) {
      cache.delete(oldestKey);
    }
  }
}

async function callLlmServiceWithRetry(
  prompt: string,
  config: ModelConfig,
  temperatureOverride?: number
): Promise<string> {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const text = await callLlmGenerate(prompt, {
        temperature: temperatureOverride ?? config.options.temperature,
        maxTokens: config.options.num_predict,
        timeoutMs: 45_000
      });
      if (text) return text;
      markOllamaUnavailable();
    } catch (error) {
      console.warn(`LLM 调用失败 (尝试 ${attempt}/${MAX_RETRIES}):`, error);
      markOllamaUnavailable();
    }
    if (attempt < MAX_RETRIES) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY * attempt));
    }
  }
  return '';
}

/** 回退答案里的建议段：用自然语言，绝不输出「框架名 / 共情：/澄清命名：」这类内部标签 */
function buildNaturalAdvice(_structureHint: string): string {
  return '可以先从小处着手：把此刻最压着你的一点写下来，分清哪些是你能控制的、哪些暂时控制不了；再挑一件今天能完成的小事，比如和对方约一次很短的沟通，或先照顾好自己的休息。';
}

function buildExpandedFallbackAnswer(
  question: string,
  intervention: { openingPhrase: string; closingPhrase: string; frameworkName: string; structureHint: string },
  description?: string
): string {
  const empathyBlock = [
    `听到你说「${truncateSnippet(question, 80)}」，能感觉到这件事确实压在心上。愿意把它说出来，本身就是在认真对待自己。`,
    description
      ? `你还补充提到「${truncateSnippet(description, 100)}」，这些细节说明你已经在很努力地面对它了。`
      : '',
    '先别急着给自己下结论，也不必逼自己马上好起来；把情绪放一放、被看见，往往更容易找到下一步。'
  ]
    .filter(Boolean)
    .join('\n\n');

  const adviceBlock = buildNaturalAdvice(intervention.structureHint);

  const body = [empathyBlock, adviceBlock, intervention.closingPhrase].join('\n\n');
  return clampAnswerLength(normalizeAnswerStructure(body));
}

function ensureAnswerLength(
  answer: string,
  question: string,
  intervention: { openingPhrase: string; closingPhrase: string; frameworkName: string; structureHint: string },
  description?: string
): string {
  let trimmed = clampAnswerLength(answer.trim());
  if (trimmed.length >= MIN_ANSWER_CHARS) {
    return trimmed;
  }
  const tail = intervention.closingPhrase.trim();
  trimmed = trimmed
    ? `${trimmed}\n\n${tail}`
    : buildExpandedFallbackAnswer(question, intervention, description);
  return clampAnswerLength(normalizeAnswerStructure(trimmed));
}

/** 贸大校内锚点词：只保留强贸大指向的，避免「图书馆/辅导员」这类泛词误判已回答到位 */
const CAMPUS_ANCHOR_RE =
  /(数分|高数|线代|概统|计量|国贸|货银|四六级|熄灯|虹远|宏远|静远|汇远|求索|宁远|博学|宿管|贸大)/;

const CAMPUS_ACTION_HINT = /(试|可以|建议|每天|先|拆|定|约|改|用|别|找|组|刷)/;

/** 校园主题词组：句子里若出现某组词，但用户这次完全没提，就认为该句在讲无关话题 */
const CAMPUS_TOPIC_GROUPS: string[][] = [
  ['室友', '舍友', '宿舍', '寝室'],
  ['熄灯', '断电', '作息'],
  ['恋爱', '对象', '男朋友', '女朋友', '分手', '异地'],
  ['考研', '保研', '出国', '留学', '实习', '求职', '就业', '秋招'],
  ['家庭', '父母', '爸妈', '家里'],
  ['身材', '体重', '外貌', '容貌'],
  ['绩点', '挂科', '四六级', '成绩']
];

/** 学习类信号词：用户没聊学习时，不把校园问答里的「复习/课程/考试」内容带进回答 */
const STUDY_HINT = /(复习|学习|上课|课程|考试|作业|数分|高数|线代|概统|计量|国贸|货银|四六级|绩点|挂科|论文|考研|保研)/;

/**
 * 贸大回答风格档案（从 100 例校园问答离线蒸馏，见 scripts/distill_style_profile.py）。
 * 只约束语气与结构，不携带事实；校内词仍需按用户实际提到的场景取用。
 * 危机路径不注入，避免稀释安全回答。
 */
const CAMPUS_STYLE_PROFILE = `【贸大回答风格 · 从 100 例真实回答蒸馏】
- 平等的「你」，像熟悉的学长/学姐，不用敬语，不居高临下
- 开场先点出「这件事为什么难」，不复述原话，不写「我理解你的感受」这类空话
- 把感受放进「很多人都会这样」的框架里，降低羞耻感，而不是简单安慰
- 用一句可验证的判断解释原因（如「核心往往不是…而是…」），不空泛归因
- 建议写成「动作+数量+时间点」，具体到今晚能做的一步；涉及人际时给一句能直接照说的话
- 校内词只在用户确实提到相关场景时使用，没提的不展开
- 收尾落到「持续多久/影响到什么程度就找谁」，不喊口号`;

/**
 * 判断某句校园问答是否「只讲用户这次提到的主题」。
 * 1) 句子若涉及用户没提的主题（如用户只问复习、句子却讲室友/熄灯），丢弃；
 * 2) 学习类句子只在用户确实问到学习时保留，避免问室友矛盾却大谈复习方法。
 * 其余句子保留（同一问答的主题是否相关已由检索层保证）。
 */
function isCampusSentenceRelevant(sentence: string, query: string): boolean {
  for (const group of CAMPUS_TOPIC_GROUPS) {
    if (!group.some((w) => sentence.includes(w))) continue;
    if (!group.some((w) => query.includes(w))) return false;
  }
  if (STUDY_HINT.test(sentence) && !STUDY_HINT.test(query)) return false;
  return true;
}

/**
 * 从命中的校园问答里抽出 2–3 条「含贸大具体细节 + 可执行」的短句，
 * 用作 prompt 里的微步骤参考——替换掉通用话术，让模型想抄也只能抄贸大内容。
 * 关键：只取「和用户这次提问有主题重合」的句子，用户没提室友/熄灯就不抽取，避免答非所问。
 */
function buildCampusActionSteps(
  campusKnowledge: KnowledgeItem[],
  question: string,
  max = 3
): string[] {
  if (campusKnowledge.length === 0) return [];
  const scored: Array<{ s: string; score: number }> = [];
  for (const item of campusKnowledge) {
    for (const s of item.answer.split(/(?<=[。！？；])/)) {
      const t = s.trim();
      if (t.length < 12 || t.length > 90) continue;
      // 必须与用户这次提问有直接主题重合，且不能涉及用户没提到的主题
      if (!isCampusSentenceRelevant(t, question)) continue;
      let score = 0;
      if (CAMPUS_ANCHOR_RE.test(t)) score += 3;
      if (CAMPUS_ACTION_HINT.test(t)) score += 1;
      scored.push({ s: t, score });
    }
  }
  const seen = new Set<string>();
  return scored
    .sort((a, b) => b.score - a.score)
    .filter((x) => {
      const key = x.s.slice(0, 16);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, max)
    .map((x) => x.s);
}

/** 归一化：去掉空白与标点，只留汉字/字母/数字，便于判断两段话是否在讲同一件事 */
function normalizeForOverlap(text: string): string {
  return text.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
}

/**
 * 候选句是否已被现有文本覆盖：整句包含，或存在 >= minRun 字的连续重合。
 * 用于避免兜底补充把回答里已经说过的建议再追加一遍。
 */
function isSentenceCovered(text: string, candidate: string, minRun = 8): boolean {
  const haystack = normalizeForOverlap(text);
  const needle = normalizeForOverlap(candidate);
  if (!needle) return true;
  if (haystack.includes(needle)) return true;
  if (needle.length < minRun) return false;
  const grams = new Set<string>();
  for (let i = 0; i + minRun <= needle.length; i += 1) grams.add(needle.slice(i, i + minRun));
  for (let i = 0; i + minRun <= haystack.length; i += 1) {
    if (grams.has(haystack.slice(i, i + minRun))) return true;
  }
  return false;
}

/**
 * 兜底：命中了校园问答、但模型回答里没有出现贸大具体细节时，
 * 从命中的校园问答里挑 1–2 句最相关且含校内锚点的原话补进去，保证回答有贸大语境。
 * 只在“问题确实和校园问答高度相关”时才会命中（campusKnowledge 已做相关性过滤），不会硬塞。
 */
function ensureCampusSpecifics(
  answer: string,
  campusKnowledge: KnowledgeItem[],
  question: string,
  maxTotal = 450
): string {
  if (campusKnowledge.length === 0) return answer;
  // 开头可能复述了用户原话（含「熄灯/室友」等词），判断「是否已有校内细节」前先剔除引号里的复述，避免误判
  const withoutEcho = answer.replace(/「[^」]*」/g, '');
  if (CAMPUS_ANCHOR_RE.test(withoutEcho)) return answer;

  const picked: string[] = [];
  for (const item of campusKnowledge) {
    const sentences = item.answer
      .split(/(?<=[。！？；])/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 8);
    const ranked: Array<{ idx: number; score: number }> = [];
    sentences.forEach((s, idx) => {
      // 只补「和这次提问字面相关、且不涉及用户没提主题」的句子，避免兜底时塞入无关内容
      if (!hasDirectTopicOverlap(question, s, 2)) return;
      if (!isCampusSentenceRelevant(s, question)) return;
      let score = CAMPUS_ANCHOR_RE.test(s) ? 3 : 0;
      if (CAMPUS_ACTION_HINT.test(s)) score += 1;
      if (score >= 1) ranked.push({ idx, score });
    });
    ranked.sort((a, b) => b.score - a.score);
    for (const { idx } of ranked) {
      // 带上前一句（仅当前一句也相关时），读起来更连贯；过长则只用命中句
      const prevRelated =
        idx > 0 &&
        hasDirectTopicOverlap(question, sentences[idx - 1], 2) &&
        isCampusSentenceRelevant(sentences[idx - 1], question);
      const window = (prevRelated ? sentences.slice(idx - 1, idx + 1) : [sentences[idx]]).join('');
      const candidate = window.length <= 180 ? window : sentences[idx];
      // 回答里已经讲过同一条建议时不再追加，避免出现两遍几乎相同的话
      if (isSentenceCovered(answer, candidate) || picked.some((p) => isSentenceCovered(p, candidate))) {
        continue;
      }
      picked.push(candidate);
      break;
    }
    if (picked.length >= 2) break;
  }
  if (picked.length === 0) return answer;

  const extra = `\n\n结合贸大同学常遇到的情况，还可以参考：${picked.join('')}`;
  // 补充后可能超过字数上限，先压缩正文腾出空间，避免把校园细节挤掉
  const room = Math.max(200, maxTotal - extra.length);
  const base = answer.length > room ? clampAnswerLength(answer, room) : answer;
  return `${base}${extra}`;
}

const buildPsychSnapshot = (
  emotion: EmotionAnalysis,
  risk: RiskAssessment,
  problem: ProblemAnalysis,
  frameworkId?: string,
  sources?: PsychAnalysisBundle['sources']
): PsychSnapshot => {
  const metrics = refineMetricsWithSignals(emotion, risk, problem);
  return {
    emotion: emotion.emotion,
    risk: risk.level,
    problem: problem.category,
    confidence: emotion.confidence,
    stressLevel: metrics.stressLevel,
    anxietyLevel: metrics.anxietyLevel,
    moodStability: metrics.moodStability,
    modelStressLevel: metrics.stressLevel,
    modelAnxietyLevel: metrics.anxietyLevel,
    modelMoodStability: metrics.moodStability,
    frameworkId,
    analysisSources: sources
  };
};

function ruleOnlyPsychBundle(
  emotion: EmotionAnalysis,
  risk: RiskAssessment,
  problem: ProblemAnalysis,
  intent: IntentAnalysis
): PsychAnalysisBundle {
  return {
    emotion,
    risk,
    problem,
    intent,
    sources: { emotion: 'rule', risk: 'rule', problem: 'rule', intent: 'rule' },
    llmUsed: false
  };
}

function buildIntentShortcutAnswer(kind: 'greeting' | 'offtopic', greeting: string): string {
  if (kind === 'greeting') {
    return `${greeting}\n\n我在。你可以直接说说最近让你难受、紧张，或者不知道怎么办的事。${ETHICS_FOOTER}`;
  }
  return `我主要陪你聊心情、学业、人际和压力。写作业、写代码或查无关信息，我帮不上忙。\n\n如果这件事让你烦、累或者不知道怎么办，可以直接说感受。${ETHICS_FOOTER}`;
}

function finishLightweightTurn(input: {
  userId: string;
  question: string;
  answer: string;
  emotion: EmotionAnalysis;
  risk: RiskAssessment;
  problem: ProblemAnalysis;
  intent: IntentAnalysis;
  similarQuestions: SimilarQuestion[];
  startTime: number;
  conversationId?: string;
}): CombinedAnswer {
  const sources = {
    emotion: 'rule' as const,
    risk: 'rule' as const,
    problem: 'rule' as const,
    intent: 'rule' as const
  };
  const intervention = getInterventionPlan(input.emotion.emotion, input.problem.category, input.risk.level);
  const carePlan = getCarePlanSuggestion(input.problem.category);
  const emotionStyle = getEmotionStyle(input.emotion.emotion);
  const psychSnapshot = buildPsychSnapshot(
    input.emotion,
    input.risk,
    input.problem,
    intervention.frameworkId,
    sources
  );
  const report =
    input.intent.kind === 'greeting'
      ? '本次是寒暄，还没有进入具体困扰。'
      : '本次问题和情绪陪伴无关，已把对话轻轻拉回来。';
  const summary = generateSummary(input.question, input.answer, psychSnapshot);
  const dialogId = saveDialog(
    input.userId,
    input.question,
    input.answer,
    summary,
    psychSnapshot,
    report,
    input.conversationId
  );
  if (input.conversationId) noteConversationTurn(input.userId, input.conversationId, input.question);
  scheduleUserDialogIndex({
    userId: input.userId,
    dialogTime: dialogId,
    userText: input.question,
    botText: input.answer,
    psych: psychSnapshot
  });
  try {
    refreshUserProfile(input.userId);
  } catch {
    /* profile refresh is best-effort */
  }
  const metrics = refineMetricsWithSignals(input.emotion, input.risk, input.problem);
  const statModel = buildPsychStatModel(
    input.emotion,
    input.risk,
    input.problem,
    metrics,
    getUserPsychSnapshots(input.userId)
  );
  return {
    answer: input.answer,
    knowledgeSources: [],
    similarQuestions: input.similarQuestions,
    vectorDbResults: [],
    summary,
    emotion: input.emotion,
    risk: input.risk,
    problem: input.problem,
    intent: input.intent,
    emotionStyle,
    intervention: { frameworkId: intervention.frameworkId, frameworkName: intervention.frameworkName },
    carePlan: { categoryName: carePlan.categoryName, suggestion: carePlan.suggestion },
    analysisSources: sources,
    llmUsed: false,
    generationHint: 'rule_only',
    briefReport: `${report}\n意图：${input.intent.label}`,
    report,
    reportPending: false,
    statModel,
    modelUsed: 'Intent-Shortcut',
    responseTime: Date.now() - input.startTime,
    dialogId,
    conversationId: input.conversationId,
    portrait: buildPlaceholderPortrait()
  };
}

export type AnswerStreamCallbacks = {
  onToken?: (chunk: string) => void;
  onReactStep?: (step: ReActStep) => void;
  onAnswerReady?: (answer: string) => void;
  onStreamReset?: () => void;
};

/** 前端可选的对话模式；crisis/high/critical 安全路径一律忽略，只走安全回答 */
export type CounselMode = 'companion' | 'guided' | 'insight' | 'reading';

export const COUNSEL_MODES: readonly CounselMode[] = ['companion', 'guided', 'insight', 'reading'];

const MODE_DIRECTIVES: Partial<Record<CounselMode, string>> = {
  guided: `【当前模式 · 疏导练习】
像一位耐心的引导者：一次只推进一步，用开放式提问帮用户自己看见感受；少下结论、少给清单，多陪伴。仍要先接住情绪再引导，不要变成审问。`,
  insight: `【当前模式 · 自我认知】
帮用户看清情绪、想法与处境之间的关系；可以温和指出反复出现的模式（如「你可能在……的时候……」），但不用诊断词、不贴标签、不替用户下结论。`,
  reading: `【当前模式 · 知识阅读】
以清晰的知识讲解为主：结构化、要点化，可引用【参考知识】提炼的内容；仍然避免诊断口吻和医疗建议，结尾保留一句支持性的话。`
};

const generateAIAnswerBody = async (
  question: string,
  description: string | undefined,
  similarQuestions: SimilarQuestion[],
  userId: string = 'default_user',
  stream?: AnswerStreamCallbacks,
  conversationId?: string,
  sceneId?: string,
  mode: CounselMode = 'companion'
): Promise<CombinedAnswer> => {
  const startTime = Date.now();
  const loadTestFast = process.env.PSYQA_LOAD_TEST === '1';
  const fullText = question + (description || '');
  const session =
    userId && userId !== 'default_user' ? resolveConversation(userId, conversationId) : null;

  const lastPsych = getLastPsychSnapshot(userId, session?.id);
  const priorEmotion = lastPsych
    ? { emotion: lastPsych.emotion, confidence: lastPsych.confidence }
    : undefined;

  const ruleEmotion = analyzeEmotion(fullText, priorEmotion);
  const ruleRisk = assessRisk(fullText);
  const ruleProblem = analyzeProblem(fullText);

  if (ruleRisk.level === 'critical') {
    const metrics = refineMetricsWithSignals(ruleEmotion, ruleRisk, ruleProblem);
    const historySnapshots = getUserPsychSnapshots(userId);
    const statModel = buildPsychStatModel(ruleEmotion, ruleRisk, ruleProblem, metrics, historySnapshots);
    const intervention = getInterventionPlan(ruleEmotion.emotion, ruleProblem.category, ruleRisk.level);
    const carePlan = getCarePlanSuggestion(ruleProblem.category);
    const emotionStyle = getEmotionStyle(ruleEmotion.emotion);
    const crisisIntent = classifyIntent(fullText, { hasHistory: Boolean(lastPsych) });
    const psychSnapshot = buildPsychSnapshot(ruleEmotion, ruleRisk, ruleProblem, intervention.frameworkId, {
      emotion: 'rule',
      risk: 'rule',
      problem: 'rule',
      intent: 'rule'
    });
    const placeholderReport = buildPlaceholderReport(psychSnapshot);
    const priorityAnswer = `
⚠️ 我非常重视你现在的状态，你的安全是第一位的。

【安全计划 · 请按顺序完成】
1. 环境安全：远离可能伤害自己或他人的物品或场景
2. 当下冷静：离开冲突现场，深呼吸 10 次
3. 支持资源：联系辅导员或信任的同伴，并拨打 ${ruleRisk.hotline}
4. 如有受伤或持续冲突：拨打 120 / 110

你不是一个人。请先确保人身安全，再考虑沟通与和解。${ETHICS_FOOTER}
    `.trim();
    const summary = generateSummary(question, priorityAnswer, psychSnapshot);
    const dialogId = saveDialog(
      userId,
      question,
      priorityAnswer,
      summary,
      psychSnapshot,
      placeholderReport,
      session?.id
    );
    if (session) noteConversationTurn(userId, session.id, question);
    try {
      refreshUserProfile(userId);
      rememberTurnExperience({
        userId,
        dialogTime: dialogId,
        problem: getCategoryName(ruleProblem.category),
        emotion: ruleEmotion.emotion,
        framework: intervention.frameworkName,
        userText: question
      });
      scheduleUserDialogIndex({
        userId,
        dialogTime: dialogId,
        userText: question,
        botText: priorityAnswer,
        psych: psychSnapshot
      });
    } catch {
      /* profile refresh is best-effort */
    }
    scheduleReportEnrichment({
      userId,
      dialogTime: dialogId,
      question,
      answer: priorityAnswer,
      fullText,
      priorEmotion,
      psychSnapshot,
      frameworkId: intervention.frameworkId,
      frameworkName: intervention.frameworkName,
      loadTestFast
    });
    return {
      answer: priorityAnswer,
      knowledgeSources: [],
      similarQuestions,
      vectorDbResults: [],
      summary,
      emotion: ruleEmotion,
      risk: ruleRisk,
      problem: ruleProblem,
      intent: crisisIntent,
      emotionStyle,
      intervention: { frameworkId: intervention.frameworkId, frameworkName: intervention.frameworkName },
      carePlan: { categoryName: carePlan.categoryName, suggestion: carePlan.suggestion },
      analysisSources: { emotion: 'rule', risk: 'rule', problem: 'rule', intent: 'rule' },
      llmUsed: false,
      report: placeholderReport,
      reportPending: true,
      statModel,
      modelUsed: 'Safety-Priority-Fast',
      responseTime: Date.now() - startTime,
      dialogId,
      conversationId: session?.id,
      portrait: buildPlaceholderPortrait()
    };
  }

  const hasHistory = session ? session.turns > 0 : Boolean(lastPsych);
  const ruleIntent = classifyIntent(fullText, { hasHistory });
  console.log(`[intent] ${ruleIntent.label} ${(ruleIntent.confidence * 100).toFixed(0)}%`);

  if (ruleIntent.kind === 'greeting' || ruleIntent.kind === 'offtopic') {
    const emotionStyle = getEmotionStyle(ruleEmotion.emotion);
    return finishLightweightTurn({
      userId,
      question,
      answer: buildIntentShortcutAnswer(ruleIntent.kind, emotionStyle.greeting),
      emotion: ruleEmotion,
      risk: ruleRisk,
      problem: ruleProblem,
      intent: ruleIntent,
      similarQuestions,
      startTime,
      conversationId: session?.id
    });
  }

  const memoryRevision = getMemoryControl(userId).revision;
  const useLlm = !loadTestFast && shouldUseLlm();
  const llmPromise = useLlm ? isLlmAvailable() : Promise.resolve(false);

  const ruleBundle = ruleOnlyPsychBundle(ruleEmotion, ruleRisk, ruleProblem, ruleIntent);
  const recentDialogs = getRecentDialogTranscript(userId, 2, session?.id);
  const previousUser = recentDialogs.match(/用户：([^\n]+)/)?.[1]?.slice(0, 80) ?? '';
  const continueForRetrieval = ruleIntent.kind === 'followup' && Boolean(previousUser);
  const retrievalText = continueForRetrieval ? `${previousUser} ${fullText}` : fullText;
  const ruleRetrievalQuery = enhanceQueryWithKeywords(retrievalText, [
    ...ruleProblem.keywords,
    ...ruleProblem.subcategories,
    ...(ruleIntent.kind === 'followup' && lastPsych?.problem ? [getCategoryName(lastPsych.problem)] : [])
  ]);

  const psychPromise: Promise<PsychAnalysisBundle> = llmPromise.then((ok) => {
    if (ok && needsPsychModel(ruleIntent, ruleRisk.level)) {
      return analyzePsychState(fullText, priorEmotion, { tryLlm: true, hasHistory });
    }
    if (ok) console.log('[intent] 规则已足够，跳过情绪 JSON');
    return ruleBundle;
  });

  const retrievalPromise = Promise.resolve(
    retrieveKnowledge(
      ruleRetrievalQuery,
      intentKnowledgeLimit(ruleIntent.kind),
      ruleProblem.category,
      ruleEmotion.emotion
    )
  );
  const knowledgeLimit = intentKnowledgeLimit(ruleIntent.kind);
  const vectorPromise =
    knowledgeLimit > 0
      ? searchVectorDb(retrievalText, Math.max(knowledgeLimit, 3)).catch(() => [] as SearchResult[])
      : Promise.resolve([] as SearchResult[]);

  const memoryLimit = intentMemoryLimit(ruleIntent.kind);
  const memoryPromise =
    memoryLimit > 0
      ? searchPersonalMemories(userId, retrievalText, Math.max(memoryLimit, 4)).catch(
          () => [] as SearchResult[]
        )
      : Promise.resolve([] as SearchResult[]);
  // skill 决定这轮允许注入哪些背景（危机只留安全路径）；时效性问题联网补背景
  const freshInfo = needsFreshWebSearch(fullText);
  const skill = resolveCounselSkill({
    riskLevel: ruleRisk.level,
    intentKind: ruleIntent.kind,
    category: ruleProblem.category,
    freshInfo
  });
  const wikiPromise = skill.topicBackground
    ? searchWiki(ruleRetrievalQuery, { category: ruleProblem.category, topK: 2 })
    : Promise.resolve([] as WikiHit[]);
  const webPromise = shouldPrefetchWeb(skill, freshInfo)
    ? searchWeb(question, { budgetMs: 3_500, maxResults: 5 }).catch(() => [] as WebResult[])
    : Promise.resolve([] as WebResult[]);

  const [llmOk, psychBundle, retrievedKnowledge, vectorHits, personalMemoryHits, wikiPrefetched, webPrefetched] =
    await Promise.all([
      llmPromise,
      psychPromise,
      retrievalPromise,
      vectorPromise,
      memoryPromise,
      wikiPromise,
      webPromise
    ]);
  const {
    emotion: rawEmotion,
    risk: rawRisk,
    problem: rawProblem,
    intent,
    sources,
    llmUsed: psychLlmUsed,
    llmRationale
  } = psychBundle;
  const intentDirective = formatIntentDirective(intent);

  const historySnapshots = getUserPsychSnapshots(userId);
  const metrics = refineMetricsWithSignals(rawEmotion, rawRisk, rawProblem);
  const statModel = buildPsychStatModel(rawEmotion, rawRisk, rawProblem, metrics, historySnapshots);
  const { emotion, risk, problem } = applyStatisticalFusion(rawEmotion, rawRisk, rawProblem, statModel);
  statModel.compositeScores.riskLevel = risk.level;
  const intervention = getInterventionPlan(emotion.emotion, problem.category, risk.level);
  const carePlan = getCarePlanSuggestion(problem.category);
  const emotionStyle = getEmotionStyle(emotion.emotion);
  const modelConfig = MODEL_CONFIGS[CURRENT_MODEL] ?? MODEL_CONFIGS['qwen:7b'];
  const psychSnapshot = buildPsychSnapshot(emotion, risk, problem, intervention.frameworkId, sources);
  const placeholderReport = buildPlaceholderReport(psychSnapshot);

  const workingMemory = buildWorkingMemory(userId, session?.id);
  const durableMemory = formatDurableMemory(userId);
  const historySummaryRaw = getUserSummaries(userId);
  const historySummary =
    historySummaryRaw.length > 400 ? `…${historySummaryRaw.slice(-400)}` : historySummaryRaw;
  const retrievalQuery = enhanceQueryWithKeywords(fullText, [
    ...problem.keywords,
    ...problem.subcategories
  ]);

  const genericKnowledge = filterKnowledgeForDisplay(
    fullText,
    mergeRankedReferencesRRF(
      retrievalQuery,
      retrievedKnowledge,
      vectorHits,
      problem.category,
      emotion.emotion,
      3
    ),
    2
  );
  // 校园问答优先：命中时先注入，余下名额再给通用知识
  const campusKnowledge = retrieveCampusKnowledge(fullText, 2);
  const rerankedKnowledge = [
    ...campusKnowledge,
    ...genericKnowledge.filter((item) => !campusKnowledge.some((c) => c.question === item.question))
  ].slice(0, 2);

  // 校园问答命中时，只保留与本次提问相关的句子；用户没提到的方面（如室友、熄灯）不进入 prompt，
  // 同时把组合型问题的标题换成中性标签，避免标题里的「室友/熄灯」把模型带偏。
  const campusPromptItems = campusKnowledge
    .map((item) => {
      const relevant = item.answer
        .split(/(?<=[。！？；])/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 6 && isCampusSentenceRelevant(s, fullText))
        .join('');
      return relevant ? { ...item, question: '贸大校园问答', answer: relevant } : null;
    })
    .filter((x): x is KnowledgeItem => x !== null);

  const knowledgeContext = formatKnowledgeForPrompt(
    [
      ...campusPromptItems,
      ...genericKnowledge.filter((item) => !campusKnowledge.some((c) => c.question === item.question))
    ].slice(0, 2)
  );
  // 命中校园问答且确实存在相关句子时，给模型一个「校内锚点」指令，但不引导它展开用户没提的方面
  const campusAnchorBlock =
    campusPromptItems.length > 0
      ? `【校内锚点 · 参考知识已命中贸大校园问答】
用户这次的问题和贸大校园问答相关。请只挑与用户这次提问直接相关的 1–2 个具体校内细节（如具体课程名、学习方法、相关校园场景），用你自己的话融入共情或建议。
- 用户这次没提到的方面（例如没提室友、没提熄灯、没提某门课），不要主动展开，避免答非所问
- 参考知识里若有具体课程名（数分/高数/线代/概统/计量/国贸/货银等），优先写具体的
- 不要整段照抄，也不要堆成多篇`
      : '';
  // 命中校园问答时，用校园问答里的具体建议替换 prompt 里的通用微步骤，避免模型照抄通用话术
  const campusActionSteps = buildCampusActionSteps(campusKnowledge, fullText, 3);
  // 融合后风险再过一次安全守卫（rule 信号可能低估）；只影响注入，不影响预取
  const safetyPath = isSafetyContext(risk.level, intent.kind);
  // 高风险/危机不走 wiki 背景，避免稀释安全路径；wiki 查询失败也不影响回答
  const wikiHits = safetyPath ? [] : wikiPrefetched;
  const wikiContext = formatWikiForPrompt(wikiHits);
  // 趋势词条是本地 SQLite 读取，成本可忽略；与 wiki 同样的安全守卫
  const trendContext = safetyPath ? '' : formatTrendContext(listActiveTrendTerms(8));
  // 联网结果同样过融合后风险守卫；只进提示词，不进 knowledgeSources
  const webContext = safetyPath ? '' : formatWebResultsForPrompt(webPrefetched);
  const personalMemoryText = formatPersonalMemories(personalMemoryHits, recentDialogs, {
    question: fullText,
    continuePrevious: intent.kind === 'followup'
  });
  const episodeNote = formatEpisodeInstruction(planEpisode(fullText));
  
  const tone = emotionStyle.tone;
  const intensityLabel =
    emotion.confidence >= 0.75 ? '较强' : emotion.confidence >= 0.45 ? '中等' : '轻度';
  const emotionDescription = ({
    happy: '用户心情不错，保持积极、鼓励的回应',
    sad: '用户情绪低落，需要温柔安抚和情感支持',
    anxious: '用户感到焦虑，需要耐心引导和放松建议',
    angry: '用户感到愤怒，需要冷静包容和情绪疏导',
    lonely: '用户感到孤独，需要温暖陪伴和情感连接',
    neutral: '用户情绪平稳，可以正常交流',
    hopeful: '用户充满希望，给予积极鼓励和支持',
    confused: '用户感到迷茫，需要耐心引导和分析',
    frustrated: '用户感到挫败，需要理解和鼓励',
    guilty: '用户感到内疚，需要宽容和接纳',
    shameful: '用户感到羞愧，需要包容和支持',
    proud: '用户感到自豪，给予肯定和赞赏'
  } as Record<EmotionType, string>)[emotion.emotion];
  
  const systemPrompt = `
[SYSTEM_MARKER_UIBE_2026]
你是一位温柔、耐心、共情的大学生心理健康陪伴 AI，服务于对外经济贸易大学（UIBE/贸大）在校学生。
不可违反的边界：
- 不做医疗诊断，只提供心理支持和调节建议
- 危机时只说全国心理援助热线 400-161-9995，不编造贸大官方资源（心理中心地址、校医室电话等）
- 知识库来自论坛帖子：不要使用「楼主/楼楼/题主/层主/亲爱的楼主」这类称呼，也不要模仿原帖作者的自称或昵称，直接对用户说「你」
- 短期会话、工作记忆、长期习惯只用来认识这个人；这轮没接着上一轮说时，不要把旧事写进回答
- 回答温暖真诚，避免生硬专业术语；尊重用户感受，不评判；不确定时坦诚说明并建议专业人士`.trim();

  const recentRiskNote =
    lastPsych && (lastPsych.risk === 'medium' || lastPsych.risk === 'high')
      ? '近几次对话风险偏高，请缩短建议、优先提供可联系的支持资源，语气稳定克制。'
      : '';

  const campusSceneBlock = buildCampusScenePromptBlock(getCampusScene(sceneId));
  console.log('[orchestrator] sceneId=', sceneId, 'blockLen=', campusSceneBlock.length, 'blockHead=', campusSceneBlock.slice(0, 80));

  const agentContext = buildAgentPromptContext(userId);
  // sceneId 命中时：如果用户问题真的和校内场景贴，可以自然提一下增加代入感；驴不对马嘴就别硬塞
  const sceneAnchorLine = campusSceneBlock
    ? '- 可选：如果用户问题确实贴近贸大校内场景，可自然提一下增加代入感；用户根本没提的内容别硬塞'
    : '';

  // 个人支持偏好 → 回复风格指引（仅低风险普通对话；高风险走安全路径不使用）
  const replyGuidance =
    risk.level === 'low' && ruleRisk.level === 'low' && intent.kind !== 'crisis'
      ? buildSupportReplyGuidance(getUserAgentProfile(userId)?.basicJson?.supportPreferences)
      : '';
  // 低风险对话不强制最小长度，允许按偏好指引自由长短
  const minAnswerChars = risk.level === 'low' ? 1 : MIN_ANSWER_CHARS;
  const answerShape =
    intent.kind === 'venting'
      ? `【回答篇幅与结构 · 以倾诉为准】
- 全文约 300–450 汉字
${sceneAnchorLine}
- 第一块用 3–4 段回应用户原话，约 130–200 字：优先点出用户没说出口的更准确情绪（如「听起来是委屈多过生气」），正常化感受、去病耻（「这不是你的错」类表达），不要诊断
- 第二块给 3–5 条具体建议（用「·」分行，每条 25–60 字）；其中 1 条可以是「可以直接发给对方/照做」的话术或微步骤，须贴合用户原话改写
- 最后一句：${intervention.closingPhrase}`
      : intent.kind === 'followup'
        ? `【回答篇幅与结构 · 以追问为准】
- 顺着上一轮往下说，约 350–550 汉字，不要重开话题
${sceneAnchorLine}
- 先接住对方的追问，再给 3–4 条具体建议（用「·」分行，每条 25–60 字）；其中 1 条可以是可直接使用的话术
- 最后一句：${intervention.closingPhrase}`
        : intent.kind === 'crisis'
          ? `【回答篇幅与结构 · 以安全为准】
- 先写人身安全和可以联系的人，再简短共情
${sceneAnchorLine}
- 不要长篇分析，不要步骤清单
- 最后一句：${intervention.closingPhrase}`
          : '';

  // 情绪细读脚手架：模拟 reward model 的偏好，让模型先"想"再答；crisis 安全路径不需要
  const empathyScaffold =
    intent.kind === 'crisis'
      ? ''
      : `【回答前的情绪细读 · 内部完成，不要写进回答】
动笔前先在心里完成三步：
1. 情绪粒度：用户说的情绪背后更准确的词是什么？（如「烦」可能是委屈、「不想上课」可能是无力感或被比较后的羞耻）
2. 潜在需求：用户真正想被看见/被回应的是什么？（被理解？被允许休息？被支持做决定？）
3. 奖励自检：好回答会因为什么被奖励？
   - 说出了用户没说出口的那层感受（+）
   - 跳过情绪直接给方法（−）
   - 用模板化安慰糊弄过去（−）
`;

  // 模式只影响普通路径的语气与结构；安全路径（crisis/high）忽略模式（critical 已在上方提前返回）
  const isSafetyPath = intent.kind === 'crisis' || ruleRisk.level === 'high';
  const modeDirective = isSafetyPath ? '' : MODE_DIRECTIVES[mode] ?? '';
  const guidedAnswerShape =
    mode === 'guided' && !isSafetyPath && intent.kind !== 'followup'
      ? `【回答篇幅与结构 · 疏导练习模式】
- 先用 1–2 段接住情绪（约 100–180 字），点出用户没说出口的感受
- 然后只问 1 个最关键的引导性开放式问题，帮助用户自己往下想；不要一次给完整建议清单
- 若对方明显需要立刻可做的事，结尾可补 1 条最小动作（不超过 1 条）
- 最后一句：${intervention.closingPhrase}`
      : '';

  const askRepeat = trackQuestionRepeat(userId, question);
  const answerVariationHint = buildAnswerVariationHint(askRepeat);
  const genTemperature = Math.min(
    0.85,
    modelConfig.options.temperature + (askRepeat > 1 ? 0.2 : 0.06)
  );

  // 风格档案只用于普通/倾诉/追问路径；危机路径保持精简，避免稀释安全信息
  const campusStyleBlock = intent.kind === 'crisis' ? '' : CAMPUS_STYLE_PROFILE;

  const prompt = `
${systemPrompt}
${campusStyleBlock ? `\n${campusStyleBlock}\n` : ''}
${agentContext ? `\n${agentContext}\n` : ''}
${modeDirective ? `\n${modeDirective}\n` : ''}
${COUNSEL_REPLY_GUIDANCE}
${replyGuidance
    ? `【个人支持偏好 · 篇幅与语气以此为准】${replyGuidance}\n`
    : `未设置个人支持偏好：篇幅与结构按下文【回答篇幅与结构】执行。\n【话术参考 · 开场】${intervention.openingPhrase}`}

【短期会话记忆】
${recentDialogs
    ? intent.kind === 'followup'
      ? `用户在接着上一轮说。接这些原话往下说。\n${recentDialogs}`
      : `这是上一轮，只供认识对方。这轮如果换了话题，不要把这些内容写进回答。\n${recentDialogs}`
    : '这是第一轮。'}

【工作记忆】
${workingMemory
    ? intent.kind === 'followup'
      ? `沿着上一轮议题往下做。\n${workingMemory}`
      : `下面是上一轮的议题和情绪，不是这轮要回答的问题。\n${workingMemory}`
    : '还没有进行中的议题。'}

【长期记忆 · 习惯与做过的事】
${durableMemory
    ? `只用来调整语气、避开敏感点、沿用对方觉得有用的做法。不要把旧议题当成这轮的问题。\n${durableMemory}`
    : '还没有沉淀下来的习惯。'}

【用户历史心理状态 · 摘要】${historySummary || '暂无历史记录'}
摘要只说明这个人，不要把里面的旧事写进这轮回答。

【问题领域】主要类型「${getCategoryName(problem.category)}」
可能涉及：${problem.subcategories.length > 0 ? problem.subcategories.join('、') : '暂无'}
问题相关词：${problem.keywords.length > 0 ? problem.keywords.join('、') : '无'}

${intentDirective}

【当前情绪状态 · 大模型与规则融合】${emotionDescription}
情绪强度：${intensityLabel}
检测到的情绪关键词：${emotion.keywords.length > 0 ? emotion.keywords.join('、') : '无'}
情绪置信度：${(emotion.confidence * 100).toFixed(0)}%（若偏低请谨慎推断）
${llmRationale ? `智能分析要点：${llmRationale}` : ''}

${replyGuidance
    ? `【咨询干预框架 · 供参考】${intervention.frameworkName}\n仅在贴合当前需求时使用适合的部分，无须展示框架名称。`
    : `【咨询干预框架】框架：${intervention.frameworkName}\n请按以下结构展开（每一段都要写完整句子，不要只写标题或关键词）：${intervention.structureHint}`}
${campusActionSteps.length ? `
【可直接使用的话术/微步骤参考 · 已按贸大校园语境挑选】（挑 1–2 条贴合用户处境改写进建议，不要照抄、不要全列）
${campusActionSteps.map((s) => `· ${s}`).join('\n')}` : intervention.actionScripts?.length ? `
【可直接使用的话术/微步骤参考】（挑 1 条贴合用户处境改写进建议；若例子里的具体场景与用户不符，要换成用户对应的场景，不要照抄、不要全列）
${intervention.actionScripts.map((s) => `· ${s}`).join('\n')}` : ''}
${recentRiskNote}
${answerVariationHint ? `\n${answerVariationHint}\n` : ''}
${empathyScaffold}
${guidedAnswerShape || (replyGuidance ? '' : answerShape || `【回答篇幅与结构 · 必须遵守】
- 全文约 **300–450 汉字**，分 **两大块**，不要第三块行动清单
${sceneAnchorLine}
- **第一块（心理疏导，约 130–200 字）**：用 3–4 段回应用户原话，做到：① 命名情绪——优先使用用户没说出口的更准确情绪词，并说明为什么这样理解（如「听起来你不是懒，是被『必须优秀』的期待压住了」）；② 正常化（说明这种感受在类似处境很常见）；③ 去病耻（「这不是你的错/不是你不够好」类表达）；④ 可点到宿舍/人际/学业等具体情境，但不要诊断
- **第二块（具体建议，约 140–220 字）**：写框架名「${intervention.frameworkName}」+ **3–5 条**具体建议（用「·」分行，每条 25–60 字）；其中 **1 条**可以是「可以直接发给对方/照做」的话术或微步骤（注明说给谁听/怎么做）；若命中贸大校园问答，把其中 1–2 个校内具体细节（课程名、熄灯作息、宿舍场景）自然写进建议，不要只写「详见参考」
- 最后单独一句结尾：${intervention.closingPhrase}
- **禁止**：「我们可以这样理解当下」长段论述、「专业参考/参考建议」标题、粘贴知识库原文、**「今天就能开始的 3 个小步骤」或任何多步清单**`)}

【长期向量记忆】
${personalMemoryText || '没有检索到更早的相关原话。不要编造过去。'}

${episodeNote ? `【这轮有几件事】\n${episodeNote}\n` : ''}
【参考知识 · 借鉴专业思路与贸大校内细节，按用户具体情况改写，不要整段照抄】${knowledgeContext || '暂无'}${wikiContext ? `

【内部主题背景 · 仅供你组织思路，不要复述、不要改变对用户的共情】
${wikiContext}
（先回应用户原话和记忆里的具体细节；主题背景只用来把握方向，不要写成通用科普。）` : ''}${trendContext ? `

【当下热点 · 仅供你理解流行语和时事语境，不要照搬复述、不要硬塞进回答】
${trendContext}` : ''}${webContext ? `

【实时检索 · 联网背景】
${webContext}` : ''}

【用户提问】
问题：${question}
${description ? `补充描述：${description}` : ''}

【回答要求】
${campusSceneBlock ? `\n${campusSceneBlock}\n` : ''}${campusAnchorBlock ? `\n${campusAnchorBlock}\n` : ''}
${replyGuidance ? '- 语气和篇幅按【个人支持偏好】，像辅导员面对面交流' : `- 以${tone}的语气，像辅导员面对面简短交流`}
- 先共情疏导，再给建议；不做医疗诊断
- 疏导部分注意：命名情绪、正常化感受、去病耻，不要只重复「我理解你的感受」
- **禁止**以重复或复述用户原话作为开头（不要写「${question.slice(0, 30)}…」这类开场）
- 若【参考知识】里有具体校内细节（课程名、熄灯与作息、宿舍/校园场景），且和用户问题相关，必须在回答里自然带入 1–2 个，并据此调整建议；对不上就略过，不要硬塞
- 借鉴参考知识的共情角度与分析层次（先接住情绪，再点出可能机制，最后给可执行的下一步），但要用自己的话贴合用户改写，不要原样复制、不要堆砌成多篇
- 语气、敏感点和以前有用的做法要符合这个人。这轮没提到的旧事不要写进回答

请直接开始回答（不要元话语、不用 Markdown 小标题堆砌）：`.trim();

  // 调试：确认校园锚点/场景块真的被注入到回答要求区
  if (campusSceneBlock || campusAnchorBlock) {
    console.log('[orchestrator] campusAnchor=', campusAnchorBlock ? 'yes' : 'no', 'blockLen=', campusAnchorBlock.length);
    console.log('[orchestrator] prompt tail=', prompt.slice(-700));
  }

  let displaySimilarQuestions = filterSimilarQuestionsForDisplay(
    question,
    description,
    similarQuestions,
    2
  );

  const cacheKey = getCacheKey(userId, question, risk.level, intent.kind, historySummary.substring(0, 80), memoryRevision);
  let answer: string | undefined;
  let answerLlmUsed = false;
  let reactUsed = false;
  let reactMode: CombinedAnswer['reactMode'] = 'off';
  let reactTrace: ReActStep[] | undefined;

  const cachedAnswer =
    !replyGuidance && shouldUseAnswerCache(risk.level, askRepeat) ? getCachedAnswer(cacheKey) : null;
  if (cachedAnswer && cachedAnswer.length >= minAnswerChars) {
    const cleanedCache = sanitizeCounselAnswer(cachedAnswer);
    if (isValidCounselAnswer(cleanedCache)) {
      console.log('使用缓存答案');
      answer = normalizeAnswerStructure(cleanedCache);
      answerLlmUsed = llmOk;
    }
  }

  if (answer === undefined && loadTestFast) {
    answer = buildExpandedFallbackAnswer(question, intervention, description);
  } else if (answer === undefined && llmOk) {
    let llmAnswer = '';
    // 普通问答走主 LLM 路径（共情+分点建议更稳定）；ReAct 只保留给高风险/危机或显式演示
    const tryAgent =
      shouldRunCounselAgent() &&
      (risk.level === 'high' ||
        risk.level === 'critical' ||
        intent.kind === 'crisis' ||
        process.env.PSYQA_REACT_DEMO === '1');

    if (tryAgent) {
      try {
        const agentResult = await runCounselAgent(
          {
            userId,
            question,
            description,
            emotion,
            risk,
            problem,
            intervention,
            historySummary,
            recentDialogs,
            workingMemory,
            durableMemory,
            continuePrevious: intent.kind === 'followup',
            agentContext,
            replyGuidance: replyGuidance || undefined,
            tone,
            llmRationale,
            prefetchedKnowledge: rerankedKnowledge,
            prefetchedMemory: personalMemoryHits,
            prefetchedWiki: wikiHits,
            answerVariationHint: answerVariationHint || undefined,
            intentDirective
          },
          {
            temperature: genTemperature,
            timeoutMs: 90_000,
            onToken: stream?.onToken,
            onStep: stream?.onReactStep,
            onStreamReset: stream?.onStreamReset
          }
        );
        reactTrace = agentResult.steps;
        reactMode = agentResult.reactMode;
        reactUsed =
          agentResult.reactMode === 'full' ||
          agentResult.reactMode === 'planner' ||
          agentResult.reactMode === 'tot';
        if (agentResult.success && agentResult.answer.length >= minAnswerChars) {
          const cleaned = sanitizeCounselAnswer(agentResult.answer);
          llmAnswer = isValidCounselAnswer(cleaned) ? cleaned : '';
        }
      } catch (err) {
        console.warn('[counsel-agent]', err instanceof Error ? err.message : err);
      }
    }

    if (!llmAnswer) {
      try {
        if (stream?.onToken) {
          const { callLlmGenerateStream } = await import('../llm/llmClient');
          llmAnswer =
            (await callLlmGenerateStream(prompt, {
              temperature: genTemperature,
              maxTokens: modelConfig.options.num_predict,
              timeoutMs: 90_000,
              onToken: stream.onToken
            })) || '';
        } else {
          llmAnswer = await callLlmServiceWithRetry(prompt, modelConfig, genTemperature);
        }
      } catch {
        llmAnswer = '';
        const { markZhipuUnavailable } = await import('../llm/zhipuClient');
        markZhipuUnavailable();
      }
    }

    if (llmAnswer) {
      const cleanedDirect = sanitizeCounselAnswer(llmAnswer);
      if (!isValidCounselAnswer(cleanedDirect)) {
        llmAnswer = '';
      } else {
        llmAnswer = cleanedDirect;
      }
    }

    if (llmAnswer) {
      answerLlmUsed = true;
      const normalizedAnswer = stripUserQuestionEcho(normalizeAnswerStructure(llmAnswer), question);
      answer =
        replyGuidance && normalizedAnswer.trim()
          ? normalizedAnswer
          : ensureAnswerLength(normalizedAnswer, question, intervention, description);
      if (!replyGuidance && answer.length >= minAnswerChars && shouldUseAnswerCache(risk.level, askRepeat)) {
        setCachedAnswer(cacheKey, answer);
      }
    } else if (rerankedKnowledge.length > 0) {
      answer = buildExpandedFallbackAnswer(question, intervention, description);
    } else if (displaySimilarQuestions.length > 0) {
      const contextAnswers = displaySimilarQuestions.flatMap((sq) =>
        sq.answers.map((a) => a.answer_text)
      );
      answer = generateAnswerWithContext(question, description, contextAnswers, intervention);
    } else {
      answer = buildExpandedFallbackAnswer(question, intervention, description);
    }
  } else if (answer === undefined) {
    answer = buildExpandedFallbackAnswer(question, intervention, description);
  }

  answer = answer!;

  if (risk.level === 'high' || risk.level === 'critical' || intent.kind === 'crisis') {
    const safetyLine = risk.warningMessage || '你的安全最重要，请先联系身边可信的人或专业支持。';
    answer = `
⚠️ ${safetyLine}

📞 ${risk.hotline}

${HIGH_RISK_CLARIFICATION}

---

${answer}
    `.trim();
  }

  answer = clampAnswerLength(stripUserQuestionEcho(normalizeAnswerStructure(answer), question));

  // 知识库原文来自论坛，模型偶尔会模仿“亲爱的楼楼/楼主你好”之类称呼；顺手把同一行的分点拆行
  answer = normalizeBulletLines(sanitizeForumStyle(answer));

  // 兜底：命中校园问答却没有贸大细节时，补上相关的校内建议，保证“贸大特色”稳定出现
  answer = ensureCampusSpecifics(answer, campusKnowledge, question);

  // 字数兜底：正文控制在 450 字以内（模型偶发超长时按句号截断）
  answer = clampAnswerLength(answer, 450);

  if (!answer.includes('不能替代医疗诊断')) {
    // ETHICS_FOOTER 自带 \n\n---\n，这里不要再补一条分隔线
    answer = answer.replace(/\n?-{3,}\s*$/, '').trim();
    answer = `${answer}${ETHICS_FOOTER}`;
  }

  stream?.onAnswerReady?.(answer);

  const agentTag =
    reactMode === 'tot' ? '+ToT' : reactMode === 'planner' ? '+Planner' : reactUsed ? '+ReAct' : '';
  const activeModelLabel =
    getLastActiveLlmProvider() === 'zhipu'
      ? `Zhipu-${getZhipuModelFromEnv()}${agentTag}`
      : answerLlmUsed
        ? `${modelConfig.name}${agentTag}`
        : 'Rule+Knowledge';

  const summary = generateSummary(question, answer, psychSnapshot);
  const dialogId = saveDialog(
    userId,
    question,
    answer,
    summary,
    psychSnapshot,
    placeholderReport,
    session?.id
  );
  if (session) noteConversationTurn(userId, session.id, question);
  let answerCitations: Citation[] = [];
  try {
    if (safetyPath) {
      // 安全路径：危机/高风险回答绝不生成记忆或 Wiki citation，只走求助资源。
      answerCitations = [];
    } else {
      // 真实引用快照：只记录实际注入 prompt 的记忆/Wiki，不是检索到的全部。
      const citedMemories = pickPersonalMemories(personalMemoryHits, recentDialogs, {
        question: fullText,
        continuePrevious: intent.kind === 'followup'
      });
      const memoryDateLabel = (time?: string): string => {
        const match = time?.match(/^(\d{4})\/(\d{2})\/(\d{2})/);
        return match ? `对话记录 · ${match[1]}-${match[2]}-${match[3]}` : '对话记忆';
      };
      const memoryCitations: Citation[] = citedMemories.slice(0, 3).map(
        (hit): Citation => ({
          kind: 'memory',
          layer: 'L1',
          itemId: `dialog:${hit.dialogTime}`,
          // 安全标签：绝不直接放 L1 原始对话全文，不超过 30 字
          label: (hit.episodeTitle || memoryDateLabel(hit.dialogTime)).slice(0, 30),
          status: 'fresh'
        })
      );
      const wikiCitations: Citation[] = wikiHits.slice(0, 2).map((hit): Citation => {
        const published = getLatestPublishedVersion(hit.slug);
        return {
          kind: 'wiki',
          pageId: hit.slug,
          version: published?.version ?? 1,
          sectionId: '',
          trustTier: published?.sources[0]?.kind ?? 'peer_material',
          label: hit.title,
          status: 'fresh'
        };
      });
      answerCitations = [...memoryCitations, ...wikiCitations].slice(0, 5);
    }
    saveAnswerCitations(userId, dialogId, answerCitations);
  } catch {
    /* 引用快照尽力而为，不影响回答主链路 */
  }
  try {
    refreshUserProfile(userId);
    rememberTurnExperience({
      userId,
      dialogTime: dialogId,
      problem: getCategoryName(problem.category),
      emotion: emotion.emotion,
      framework: intervention.frameworkName,
      userText: question
    });
    scheduleUserDialogIndex({
      userId,
      dialogTime: dialogId,
      userText: question,
      botText: answer,
      psych: psychSnapshot
    });
  } catch {
    /* profile refresh is best-effort */
  }
  scheduleReportEnrichment({
    userId,
    dialogTime: dialogId,
    question,
    answer,
    fullText,
    priorEmotion,
    psychSnapshot,
    frameworkId: intervention.frameworkId,
    frameworkName: intervention.frameworkName,
    loadTestFast
  });
  const responseTime = Date.now() - startTime;

  let generationHint: CombinedAnswer['generationHint'] = 'llm_ok';
  if (!useLlm || loadTestFast) {
    generationHint = rerankedKnowledge.length > 0 ? 'fast_kb' : 'rule_only';
  } else if (!llmOk) {
    generationHint = 'rule_only';
  } else if (!answerLlmUsed) {
    generationHint = rerankedKnowledge.length === 0 ? 'kb_empty' : 'llm_fallback';
  }

  const implicitHints = mineImplicitNeeds(userId, question);
  const seasonal = getSeasonalRagBoost();

  const briefReportLines = [
    `【即时简易报告】`,
    summary,
    `情绪：${emotion.emotion}（置信 ${(emotion.confidence * 100).toFixed(0)}%）`,
    `风险：${risk.level}${risk.warningMessage ? ` · ${risk.warningMessage.slice(0, 40)}` : ''}`,
    `关注领域：${getCategoryName(problem.category)}`,
    `意图：${intent.label}`,
    `干预框架：${intervention.frameworkName}`
  ];
  if (implicitHints.length) {
    briefReportLines.push('', '【隐性关注提示】', ...implicitHints.map((h) => `· ${h.implicitConcern}`));
  }
  briefReportLines.push('', '完整评估报告正在后台生成，稍后可在侧栏查看。');
  const briefReport = briefReportLines.join('\n');

  return {
    answer,
    knowledgeSources: rerankedKnowledge,
    similarQuestions: displaySimilarQuestions,
    vectorDbResults: personalMemoryHits,
    summary,
    emotion,
    risk,
    problem,
    intent,
    emotionStyle,
    intervention: {
      frameworkId: intervention.frameworkId,
      frameworkName: intervention.frameworkName
    },
    carePlan: { categoryName: carePlan.categoryName, suggestion: carePlan.suggestion },
    analysisSources: sources,
    llmUsed: answerLlmUsed || psychLlmUsed,
    reactUsed,
    reactMode,
    reactTrace,
    generationHint,
    briefReport,
    implicitNeeds: implicitHints.map((h) => ({
      id: h.id,
      implicitConcern: h.implicitConcern,
      suggestedPrompt: h.suggestedPrompt,
      confidence: h.confidence
    })),
    seasonalRagLabel: seasonal.label,
    wikiSource: wikiHits.length
      ? { slug: wikiHits[0].slug, title: wikiHits[0].title, summary: wikiHits[0].summary }
      : null,
    citations: answerCitations,
    report: placeholderReport,
    reportPending: true,
    statModel,
    modelUsed: activeModelLabel,
    responseTime,
    dialogId,
    conversationId: session?.id,
    portrait: buildPlaceholderPortrait()
  };
};

export const generateAIAnswer = async (
  ...args: Parameters<typeof generateAIAnswerBody>
): Promise<CombinedAnswer> => {
  setDialogIndexPaused(true);
  try {
    return await generateAIAnswerBody(...args);
  } finally {
    setDialogIndexPaused(false);
  }
};

const generateAnswerWithContext = (
  question: string,
  description: string | undefined,
  contextAnswers: string[],
  intervention: { openingPhrase: string; closingPhrase: string; frameworkName: string; structureHint: string }
): string => {
  const empathyBlock = [
    `听到你说「${truncateSnippet(question, 80)}」，不少同学也会在类似情境里感到为难。你的感受很重要，也值得被认真看见。`,
    description ? `你提到：${truncateSnippet(description, 100)}。` : '',
    '愿意把这些讲出来本身就需要勇气，不必急着给自己贴标签或立刻找到完美答案。'
  ]
    .filter(Boolean)
    .join('\n\n');

  const refLine =
    contextAnswers.length > 0
      ? `（相似情境要点见下方参考：${truncateSnippet(contextAnswers[0], 60)}）`
      : '';

  const body = [
    empathyBlock,
    buildNaturalAdvice(intervention.structureHint),
    refLine,
    intervention.closingPhrase
  ]
    .filter(Boolean)
    .join('\n\n');

  return clampAnswerLength(normalizeAnswerStructure(body));
};

