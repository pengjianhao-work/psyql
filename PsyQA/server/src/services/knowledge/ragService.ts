import * as fs from 'fs';
import {
  buildRetrievalQuery,
  computeTextRelevance,
  computeTextRelevanceWithFeatures,
  buildRelevanceTargetFeatures,
  type RelevanceTargetFeatures,
  extractChineseNGrams,
  preprocessText
} from '../../utils/textProcessor';
import { EmotionType, ProblemCategory, PROBLEM_KEYWORDS } from '../psych/emotionService';
import { scoreKeywordMatches } from '../../utils/psychTextAnalysis';
import { resolveDataFile } from '../../config/paths';
import { polishKnowledgeAnswer } from './answerQuality';
import { SearchResult } from './searchTypes';
import { cacheGet, cacheSet } from '../../utils/memoryCache';
import { applySeasonalScoreMultiplier } from './seasonalRagPolicy';

export interface KnowledgeTags {
  problems: ProblemCategory[];
  emotions: EmotionType[];
  interventionTypes: string[];
}

export interface KnowledgeItem {
  /** 知识库文档 id：合并排序全程透传，不得丢失（工程第 8 条） */
  id?: string;
  question: string;
  answer: string;
  tags?: KnowledgeTags;
  relevance?: number;
}

let knowledgeBase: KnowledgeItem[] = [];

/** 校园问答（100 例）的 question 集合，用于单独召回 */
let campusQuestionSet = new Set<string>();

const MIN_KNOWLEDGE_SCORE = 3;
const MIN_RELATIVE_RATIO = 0.5;
const RAG_CACHE_TTL_MS = 120_000;
/** 标题含「怎么/如何/方法/技巧」等求助信号的知识条目 */
const ACTIONABLE_HINT = /(怎么|如何|方法|技巧|步骤|话术|练习|调节|缓解|应对)/;

function ragCacheKey(
  query: string,
  topK: number,
  problemCategory?: ProblemCategory,
  emotion?: EmotionType
): string {
  return `rag:${topK}:${problemCategory ?? ''}:${emotion ?? ''}:${query.slice(0, 200)}`;
}

function retrieveKnowledgeUncached(
  query: string,
  topK: number,
  problemCategory?: ProblemCategory,
  emotion?: EmotionType
): KnowledgeItem[] {
  if (knowledgeBase.length === 0) return [];

  let scanFeaturesArr = knowledgeFeaturesCache.get(knowledgeBase);
  if (!scanFeaturesArr) {
    scanFeaturesArr = knowledgeBase.map((item) => buildKnowledgeScanFeatures(item));
    knowledgeFeaturesCache.set(knowledgeBase, scanFeaturesArr);
  }

  const scoredItems = knowledgeBase.map((item, idx) => ({
    ...item,
    score: scoreKnowledgeItemWithFeatures(query, item, scanFeaturesArr[idx], { problemCategory, emotion })
  }));

  const filtered = filterByRelativeScore(scoredItems, MIN_KNOWLEDGE_SCORE);

  return filtered.slice(0, topK).map(({ score, ...item }) => ({
    ...item,
    relevance: score
  }));
}

const resolveKnowledgePath = (): string => resolveDataFile('mental_dataset.json');

const resolveCampusKnowledgePath = (): string => resolveDataFile('campus_qa_dataset.json');

/** 贸大校园场景问答（100 例），与主知识库合并检索 */
function loadCampusKnowledge(): KnowledgeItem[] {
  try {
    const campusPath = resolveCampusKnowledgePath();
    if (!fs.existsSync(campusPath)) return [];
    const dataset = JSON.parse(fs.readFileSync(campusPath, 'utf-8')) as { knowledge?: KnowledgeItem[] };
    return dataset.knowledge || [];
  } catch (error) {
    console.error('Error loading campus QA dataset:', error);
    return [];
  }
}

export const getKnowledgeBaseCount = (): number => knowledgeBase.length;

/** 按问题领域定向检索 */
export function retrieveKnowledgeByCategory(
  query: string,
  topK: number,
  category: ProblemCategory,
  emotion?: EmotionType
): KnowledgeItem[] {
  return retrieveKnowledgeUncached(query, topK * 3, category, emotion)
    .filter((item) => !item.tags?.problems?.length || item.tags.problems.includes(category))
    .slice(0, topK);
}

export const reloadKnowledgeBase = (): void => {
  loadKnowledgeBase();
};

export const loadKnowledgeBase = (): void => {
  const dataPath = resolveKnowledgePath();

  try {
    const content = fs.readFileSync(dataPath, 'utf-8');
    const dataset = JSON.parse(content);

    const core = (dataset.knowledge || []) as KnowledgeItem[];
    const campus = loadCampusKnowledge();
    // 按 question 去重：主知识库优先，校园问答补充进来
    const merged = new Map<string, KnowledgeItem>();
    for (const item of core) merged.set(item.question, item);
    for (const item of campus) {
      if (!merged.has(item.question)) merged.set(item.question, item);
    }
    knowledgeBase = Array.from(merged.values());
    campusQuestionSet = new Set(campus.map((item) => item.question));

    console.log(
      `Loaded ${knowledgeBase.length} knowledge items (campus: ${campus.length}, tagged: ${knowledgeBase.filter((k) => k.tags).length})`
    );
  } catch (error) {
    console.error('Error loading knowledge base:', error);
  }
};

function tagBoost(
  item: KnowledgeItem,
  problemCategory?: ProblemCategory,
  emotion?: EmotionType
): number {
  let boost = 0;
  if (!item.tags) return boost;
  if (problemCategory && problemCategory !== 'other' && item.tags.problems.includes(problemCategory)) {
    boost += 2.5;
  }
  if (emotion && emotion !== 'neutral' && item.tags.emotions.includes(emotion)) {
    boost += 1.5;
  }
  return boost;
}

export interface KnowledgeScanFeatures {
  relevance: RelevanceTargetFeatures;
  combinedText: string;
}

/** 按 knowledgeBase 数组对象缓存条目级预计算特征；reloadKnowledgeBase 重载后自动失效重建 */
const knowledgeFeaturesCache = new WeakMap<KnowledgeItem[], KnowledgeScanFeatures[]>();

const buildKnowledgeScanFeatures = (item: KnowledgeItem): KnowledgeScanFeatures => ({
  relevance: buildRelevanceTargetFeatures(item.question, item.answer),
  combinedText: preprocessText(`${item.question} ${item.answer}`)
});

function scoreKnowledgeItemWithFeatures(
  query: string,
  item: KnowledgeItem,
  scanFeatures: KnowledgeScanFeatures,
  options?: {
    problemCategory?: ProblemCategory;
    emotion?: EmotionType;
    vectorSimilarity?: number;
  }
): number {
  let score = computeTextRelevanceWithFeatures(query, scanFeatures.relevance);

  if (options?.problemCategory && options.problemCategory !== 'other') {
    const { score: catScore } = scoreKeywordMatches(
      scanFeatures.combinedText,
      PROBLEM_KEYWORDS[options.problemCategory] || []
    );
    score += catScore * 0.8;
  }

  score += tagBoost(item, options?.problemCategory, options?.emotion);

  // 标题带「怎么/如何/方法」等求助信号的条目小幅加权，让回答能引用更具体的方法/话术
  if (ACTIONABLE_HINT.test(item.question)) {
    score += 0.5;
  }

  if (options?.vectorSimilarity) {
    score += options.vectorSimilarity * 5;
  }

  score = applySeasonalScoreMultiplier(
    score,
    item.tags?.problems,
    item.tags?.emotions,
    options?.problemCategory,
    options?.emotion
  );

  return score;
}

function scoreKnowledgeItem(
  query: string,
  item: KnowledgeItem,
  options?: {
    problemCategory?: ProblemCategory;
    emotion?: EmotionType;
    vectorSimilarity?: number;
  }
): number {
  return scoreKnowledgeItemWithFeatures(query, item, buildKnowledgeScanFeatures(item), options);
}

function filterByRelativeScore<T extends { score: number }>(items: T[], minAbsolute: number): T[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => b.score - a.score);
  const topScore = sorted[0].score;
  const minScore = Math.max(minAbsolute, topScore * MIN_RELATIVE_RATIO);
  return sorted.filter((item) => item.score >= minScore);
}

export const retrieveKnowledge = (
  query: string,
  topK: number = 3,
  problemCategory?: ProblemCategory,
  emotion?: EmotionType
): KnowledgeItem[] => {
  const key = ragCacheKey(query, topK, problemCategory, emotion);
  const cached = cacheGet<KnowledgeItem[]>(key);
  if (cached) return cached;

  const result = retrieveKnowledgeUncached(query, topK, problemCategory, emotion);
  cacheSet(key, result, RAG_CACHE_TTL_MS);
  return result;
};

/**
 * 校园问答专属打分：问题命中权重高于答案，适配口语化短问句。
 */
function campusOverlapScore(query: string, item: KnowledgeItem): number {
  const q = query.replace(/[^\u4e00-\u9fa5]/g, '');
  if (!q) return 0;
  const grams: string[] = [];
  for (let i = 0; i < q.length - 1; i += 1) grams.push(q.slice(i, i + 2));
  if (grams.length === 0) grams.push(q);

  let score = 0;
  for (const gram of grams) {
    if (item.question.includes(gram)) score += 3;
    else if (item.answer.includes(gram)) score += 1;
  }
  return (score / grams.length) * 20;
}

/**
 * 只在校园问答（100 例）子集内检索。
 * 主知识库有 1300+ 条通用问答，口语化的短问句（如“最近复习好累”）容易被通用条目挤掉，
 * 因此校园问答单独召回，由调用方优先注入。
 */
export function retrieveCampusKnowledge(query: string, topK: number = 2): KnowledgeItem[] {
  if (!query.trim() || campusQuestionSet.size === 0) return [];
  const scored = knowledgeBase
    .filter((item) => campusQuestionSet.has(item.question))
    .map((item) => ({ item, score: campusOverlapScore(query, item) }))
    .sort((a, b) => b.score - a.score)
    .filter((entry) => entry.score >= 8);
  if (scored.length === 0) return [];

  // 只保留与最佳分数接近的条目，避免弱相关混入
  const relativeCut = scored[0].score * 0.55;
  return scored
    .filter((entry) => entry.score >= relativeCut)
    .slice(0, topK)
    .map((entry) => ({ ...entry.item, relevance: entry.score }));
}

export function mergeRankedReferences(
  query: string,
  retrievedKnowledge: KnowledgeItem[],
  vectorResults: SearchResult[],
  problemCategory?: ProblemCategory,
  emotion?: EmotionType,
  topK: number = 3
): KnowledgeItem[] {
  const merged = new Map<string, KnowledgeItem & { score: number }>();

  for (const item of retrievedKnowledge) {
    const polished = { ...item, answer: polishKnowledgeAnswer(item.answer) };
    const score = polished.relevance ?? scoreKnowledgeItem(query, polished, { problemCategory, emotion });
    const existing = merged.get(polished.question);
    if (!existing || score > existing.score) {
      merged.set(polished.question, { ...polished, score });
    }
  }

  for (const result of vectorResults) {
    const item: KnowledgeItem = { id: result.id, question: result.question, answer: polishKnowledgeAnswer(result.answer) };
    const score = scoreKnowledgeItem(query, item, {
      problemCategory,
      emotion,
      vectorSimilarity: result.similarity
    });
    const existing = merged.get(item.question);
    if (!existing || score > existing.score) {
      merged.set(item.question, { ...item, score });
    }
  }

  const ranked = filterByRelativeScore(Array.from(merged.values()), MIN_KNOWLEDGE_SCORE);

  return ranked.slice(0, topK).map(({ score, ...item }) => ({
    ...item,
    relevance: score
  }));
}

const RRF_K = 60;

/** Reciprocal Rank Fusion：合并 TF-IDF/向量两路排序 */
export function mergeRankedReferencesRRF(
  query: string,
  retrievedKnowledge: KnowledgeItem[],
  vectorResults: SearchResult[],
  problemCategory?: ProblemCategory,
  emotion?: EmotionType,
  topK: number = 3
): KnowledgeItem[] {
  const scores = new Map<string, { item: KnowledgeItem; score: number }>();

  retrievedKnowledge.forEach((raw, rank) => {
    const item = { ...raw, answer: polishKnowledgeAnswer(raw.answer) };
    const key = item.question.slice(0, 80);
    const rrf = 1 / (RRF_K + rank + 1);
    const textScore = (item.relevance ?? scoreKnowledgeItem(query, item, { problemCategory, emotion })) / 100;
    const prev = scores.get(key);
    const total = (prev?.score ?? 0) + rrf + textScore * 0.15;
    scores.set(key, { item: { ...item, relevance: item.relevance }, score: total });
  });

  vectorResults.forEach((result, rank) => {
    const key = result.question.slice(0, 80);
    const rrf = 1 / (RRF_K + rank + 1);
    const vecBoost = result.similarity * 0.25;
    const prev = scores.get(key);
    const item: KnowledgeItem = {
      ...(prev?.item ?? {}),
      id: result.id,
      question: result.question,
      answer: polishKnowledgeAnswer(result.answer)
    };
    const total = (prev?.score ?? 0) + rrf + vecBoost;
    scores.set(key, { item, score: total });
  });

  return Array.from(scores.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map(({ item, score }) => ({ ...item, relevance: score * 100 }));
}

export const generateRAGAnswer = (
  question: string,
  retrievedKnowledge: KnowledgeItem[]
): string => {
  if (retrievedKnowledge.length === 0) {
    return generateDefaultAnswer(question);
  }

  const knowledgeText = retrievedKnowledge
    .map((k, i) => `${i + 1}. ${k.answer}`)
    .join('\n\n');

  return `
根据专业心理知识库，我为您提供以下建议：

${knowledgeText}

针对您的问题"${question}"，希望这些建议对您有所帮助。记住，寻求帮助是勇敢的表现。
  `.trim();
};

function generateDefaultAnswer(question: string): string {
  return `
感谢您的信任。关于"${question}"，我建议您：

1. 首先接纳自己的感受，这是正常的
2. 尝试与信任的人分享您的困扰
3. 如果情况持续，可以寻求学校心理咨询中心的帮助

您并不孤单，很多人都经历过类似的困扰。
  `.trim();
}

loadKnowledgeBase();
