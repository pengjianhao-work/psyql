import axios from 'axios';
import { AgentPersona, BottlePickResult, BottleThrowResult, GroupedHistoryItem, JournalEntry, MyBottle, PickedBottle, QuestionResponse, UserProgress, VideoItem } from '../types';

const API_BASE_URL = '/api/questions';
const API_TIMEOUT = 30000;
const ASK_TIMEOUT = 120000;

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: API_TIMEOUT,
  withCredentials: true
});

const AUTH_STORAGE_KEY = 'psyqa_auth_token';

/** 会话 token 仅保存在内存；持久化认证依赖 httpOnly Cookie（降低 XSS 窃取风险） */
let cachedAuthToken: string | null = null;

if (typeof window !== 'undefined') {
  try {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function getAuthToken(): string | null {
  return cachedAuthToken;
}

export function setAuthToken(token: string | null): void {
  cachedAuthToken = token;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

api.interceptors.request.use((config) => {
  const t = getAuthToken();
  if (t) {
    config.headers.Authorization = `Bearer ${t}`;
  }
  return config;
});
attachBackendFallback(api, '/api/questions');

export type GenerationHint = 'llm_ok' | 'retrieval_miss' | 'kb_empty' | 'llm_fallback' | 'rule_only' | 'fast_kb';

export interface RuntimeHealth {
  status: string;
  llmMode: 'zhipu' | 'ollama' | 'fallback' | 'fast';
  llmProvider?: 'zhipu' | 'ollama' | null;
  zhipuConfigured?: boolean;
  ollamaAvailable: boolean;
  llmAvailable?: boolean;
  model?: string;
  fastAnswer?: boolean;
  reactDemo?: boolean;
  knowledge?: {
    knowledgeCount: number;
    datasetUpdatedAt?: string;
    chromaConnected: boolean;
    chromaCount?: number;
    qdrantConnected?: boolean;
    qdrantCount?: number;
    embedReady: boolean;
  };
  build?: {
    version: string;
    startedAt: string;
    nodeVersion: string;
  };
  load?: {
    activeAskRequests: number;
    maxAskRequests: number;
  };
  reportQueue?: {
    pending: number;
    inFlight: number;
  };
}

const BACKEND_ORIGIN =
  (typeof process !== 'undefined' && process.env.REACT_APP_BACKEND_ORIGIN) || '';

function resolveBackendOrigin(): string {
  return (BACKEND_ORIGIN || 'http://localhost:3001').replace(/\/$/, '');
}

/** SSE 走同源路径（开发走 CRA proxy，生产走 Express 同域），避免直连 3001 的 CORS/credentials 问题 */
function resolveStreamUrl(): string {
  if (typeof window !== 'undefined') {
    return '/api/questions/ask/stream';
  }
  return `${resolveBackendOrigin()}/api/questions/ask/stream`;
}

function shouldTryDirectBackend(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  if (error.response) {
    const status = error.response.status;
    // CRA 代理在后端不可达时返回 502，仍应尝试直连 3001
    if (status === 502 || status === 504) {
      return process.env.NODE_ENV === 'development' || Boolean(BACKEND_ORIGIN);
    }
    return false;
  }
  return process.env.NODE_ENV === 'development' || Boolean(BACKEND_ORIGIN);
}

/** 开发环境：代理失败时自动直连 3001（与 /health 回退一致） */
export function attachBackendFallback(client: ReturnType<typeof axios.create>, apiPrefix: string): void {
  client.interceptors.response.use(
    (response) => response,
    async (error) => {
      const cfg = error.config as (typeof error.config & { __directRetry?: boolean }) | undefined;
      if (!cfg || cfg.__directRetry || !shouldTryDirectBackend(error)) {
        return Promise.reject(error);
      }
      cfg.__directRetry = true;
      const path = String(cfg.url || '').replace(/^\//, '');
      const directUrl = `${resolveBackendOrigin()}${apiPrefix}/${path}`;
      const token = getAuthToken();
      return axios.request({
        method: cfg.method,
        url: directUrl,
        data: cfg.data,
        params: cfg.params,
        timeout: cfg.timeout,
        withCredentials: true,
        headers: {
          ...(cfg.headers as Record<string, string>),
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        }
      });
    }
  );
}

async function fetchHealthFrom(url: string): Promise<RuntimeHealth> {
  const { data } = await axios.get<RuntimeHealth>(url, { timeout: 5000 });
  return data;
}

/** 优先走 CRA 代理 /health；失败时在开发环境直连 3001 */
export async function fetchRuntimeHealth(): Promise<RuntimeHealth> {
  try {
    return await fetchHealthFrom('/health');
  } catch (first) {
    const origin = resolveBackendOrigin();
    if (process.env.NODE_ENV === 'development' || BACKEND_ORIGIN) {
      try {
        return await fetchHealthFrom(`${origin}/health`);
      } catch {
        throw first;
      }
    }
    throw first;
  }
}

export type UserRole = 'student' | 'counselor' | 'admin' | 'teacher';

export type StudentGender = 'male' | 'female' | 'other' | 'prefer_not_say';

export const GENDER_OPTIONS: Array<{ value: StudentGender | ''; label: string }> = [
  { value: '', label: '请选择' },
  { value: 'male', label: '男' },
  { value: 'female', label: '女' },
  { value: 'other', label: '其他' },
  { value: 'prefer_not_say', label: '不愿透露' }
];

export const GENDER_LABELS: Record<StudentGender, string> = {
  male: '男',
  female: '女',
  other: '其他',
  prefer_not_say: '不愿透露'
};

export function formatGender(g?: StudentGender | string): string {
  if (!g) return '未填写';
  return GENDER_LABELS[g as StudentGender] ?? '未填写';
}

export interface AuthUserPublic {
  id: string;
  username: string;
  displayName: string;
  avatar: string;
  role: UserRole;
  orgId?: string;
  orgName?: string;
  schoolName?: string;
  className?: string;
  studentNo?: string;
  realName?: string;
  gender?: StudentGender;
  allowSchoolTranscriptView?: boolean;
  managedOrgIds?: string[];
  permissions?: string[];
  createdAt: string;
}

export function isAskInFlightError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 429;
}

export function isBackendNetworkError(error: unknown): boolean {
  if (axios.isAxiosError(error) && !error.response) return true;
  if (error instanceof TypeError) return true;
  if (error instanceof Error && /failed to fetch|network error|load failed/i.test(error.message)) {
    return true;
  }
  return false;
}

export function getErrorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const serverMessage = error.response?.data?.error;
    if (typeof serverMessage === 'string' && serverMessage.trim()) {
      return serverMessage;
    }
    if (error.code === 'ECONNABORTED') {
      return '请求超时，请稍后重试。';
    }
    if (!error.response) {
      return '无法连接后端。请确认已运行「一键启动.bat」或 npm run dev，并访问 http://localhost:3000/login 后刷新重试。';
    }
    if (error.response.status === 502 || error.response.status === 504) {
      return '后端未启动或正在重启。请关闭旧窗口后重新运行「一键启动.bat」，或在 PsyQA 目录执行 npm run dev。';
    }
    if (error.response.status === 503) {
      return '服务繁忙，请等待几秒后重试（上一条咨询可能仍在处理中）。';
    }
    if (error.response.status === 429) {
      return '上一条消息还在处理中，请稍候再发。';
    }
    if (error.response.status === 500) {
      return '生成回复失败，请重试；若仍失败请重启后端（端口 3001 是否被占用）。';
    }
    return '服务暂时不可用，请稍后重试。';
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return '发生未知错误，请稍后重试。';
}

const AUTH_API_BASE = '/api/auth';
const authApi = axios.create({
  baseURL: AUTH_API_BASE,
  timeout: 20000,
  withCredentials: true
});

authApi.interceptors.request.use((config) => {
  const t = getAuthToken();
  if (t) {
    config.headers.Authorization = `Bearer ${t}`;
  }
  return config;
});
attachBackendFallback(authApi, '/api/auth');

export async function logoutRequest(): Promise<void> {
  try {
    await authApi.post('/logout');
  } catch {
    /* cookie clear best-effort */
  }
  setAuthToken(null);
}

export async function loginRequest(username: string, password: string): Promise<{ token: string; user: AuthUserPublic }> {
  try {
    const { data } = await authApi.post('/login', { username, password });
    setAuthToken(data.token);
    return data;
  } catch (error) {
    if (shouldTryDirectBackend(error)) {
      const { data } = await axios.post(`${resolveBackendOrigin()}/api/auth/login`, { username, password }, {
        timeout: 20000,
        withCredentials: true
      });
      setAuthToken(data.token);
      return data;
    }
    throw error;
  }
}

export async function registerRequest(
  username: string,
  password: string,
  displayName?: string
): Promise<{ token: string; user: AuthUserPublic }> {
  const payload = { username, password, displayName };
  try {
    const { data } = await authApi.post('/register', payload);
    setAuthToken(data.token);
    return data;
  } catch (error) {
    if (shouldTryDirectBackend(error)) {
      const { data } = await axios.post(`${resolveBackendOrigin()}/api/auth/register`, payload, {
        timeout: 20000,
        withCredentials: true
      });
      setAuthToken(data.token);
      return data;
    }
    throw error;
  }
}

export async function fetchCurrentUser(): Promise<{ user: AuthUserPublic }> {
  const { data } = await authApi.get('/me');
  return data;
}

export async function updateStudentProfileRequest(payload: {
  className?: string;
  orgId?: string;
  displayName?: string;
  avatar?: string;
  studentNo?: string;
  realName?: string;
  gender?: string;
  allowSchoolTranscriptView?: boolean;
}): Promise<{ user: AuthUserPublic }> {
  const { data } = await authApi.patch('/profile', payload);
  return data;
}

export const AVATAR_PRESETS = ['👦', '👧', '👨', '👩', '🧑', '🙋', '😊', '🌟', '🎓', '💚', '🌈', '🐱', '🐶', '🦊', '🐼'];

export interface CollegeOption {
  id: string;
  name: string;
  schoolName: string;
}

export async function fetchCollegeOptions(): Promise<{ colleges: CollegeOption[] }> {
  const { data } = await authApi.get('/colleges');
  return data;
}

export const askQuestion = async (
  question: string,
  description?: string,
  userId?: string,
  mode?: import('../types').CounselMode
): Promise<QuestionResponse & { portraitPending?: boolean }> => {
  const body: { question: string; description?: string; userId?: string; mode?: import('../types').CounselMode } = { question, description };
  if (userId) body.userId = userId;
  if (mode) body.mode = mode;
  const response = await api.post('/ask', body, { timeout: ASK_TIMEOUT });
  return response.data;
};

/** 学生端 Wiki 主题页详情（仅已发布页） */
export interface MemoryCenterItem {
  id: string;
  kind: 'dialog' | 'fact';
  sourceDate: string;
  categories: string[];
  archived: boolean;
  status: 'stored' | 'edited';
  sensitivity: 'normal' | 'sensitive';
  /** 不泄露正文的主题提示；敏感记忆为空串，前端渲染通用遮罩。 */
  topicHint: string;
  revealRequiresConfirm: boolean;
  updatedAt: string;
  cleanupPending: boolean;
}

export interface MemoryCenterWiki {
  slug: string; title: string; summary: string; category: string; updatedAt: string;
}

export interface StudentMemoryCenterData {
  managementAvailable: boolean;
  settings: { paused: boolean; revision: number; portraitState: 'dirty' | 'ready' };
  memories: MemoryCenterItem[];
  pendingCleanup: Array<{ id: string; status: 'edited' | 'deleted' }>;
  wikis: MemoryCenterWiki[];
  wikiTotal: number;
}

export async function fetchStudentMemoryCenter(userId: string): Promise<StudentMemoryCenterData> {
  const { data } = await api.get('/memory-center', { params: { userId } });
  return data;
}

export interface MemoryCenterFact {
  id: string; statement: string; category: string;
  status: 'pending_confirm' | 'active' | 'muted' | 'superseded' | 'deleted' | 'expired';
  sensitivity: 'normal' | 'sensitive'; author: 'system' | 'user';
  confidence: number; sourceRefs: string[];
  validFrom: string; validTo?: string; supersededBy?: string;
  revision: number; createdAt: string; updatedAt: string;
}

export interface MemoryCenterEvent {
  id: string; title: string; summary: string; startDate: string; endDate?: string;
  timePrecision: 'day' | 'month' | 'season' | 'unknown';
  themes: string[]; people?: string[]; sourceRefs: string[];
  status: 'draft' | 'confirmed' | 'hidden' | 'orphaned' | 'deleted';
  author: 'system' | 'user'; sensitivity: 'normal' | 'sensitive';
  includedInAnswer: boolean; revision: number; createdAt: string; updatedAt: string;
}

export interface MemoryCenterPortrait {
  version: number; status: 'ready' | 'dirty' | 'recomputing' | 'failed';
  triggerReason?: string; dirtyDimensions: string[];
  dimensions: Array<{ key: string; summary: string; derivedFrom: string[]; confidence: number; updatedAt: string }>;
}

export interface MemoryCenterThemePage {
  id: string;
  userId: string;
  title: string;
  kind: 'theme' | 'person' | 'period';
  status: 'draft' | 'confirmed' | 'hidden';
  displaySummary: string;
  eventRefs: string[];
  factRefs: string[];
  sensitivity: 'normal' | 'sensitive';
  revision: number;
}

export interface MemoryCenterDialogItem extends MemoryCenterItem {
  linkedFacts?: number;
  linkedEvents?: number;
}

export interface NarrativeSection {
  heading: string;
  body: string;
  sourceRefs: string[];
}

export interface NarrativeVersion {
  id: string;
  userId: string;
  pageId: string;
  version: number;
  title: string;
  sections: NarrativeSection[];
  sourceIds: string[];
  sourceFingerprint: string;
  status: 'draft' | 'confirmed' | 'hidden';
  stale: boolean;
  error: string;
  createdAt: string;
  confirmedAt: string | null;
}

export interface StudentMemoryCenterDataV2 {
  managementAvailable: boolean;
  settings: { paused: boolean; revision: number; portraitState: 'dirty' | 'ready' };
  portrait: MemoryCenterPortrait | null;
  facts: MemoryCenterFact[];
  events: MemoryCenterEvent[];
  themePages: MemoryCenterThemePage[];
  narrativeOverview?: Record<string, { version: number; status: string; stale: boolean; title: string }>;
  dialogs: MemoryCenterDialogItem[];
  wikis: MemoryCenterWiki[];
  wikiTotal: number;
  pendingCleanup: Array<{ id: string; status: 'edited' | 'deleted' }>;
}

export async function generateNarrative(
  userId: string,
  pageId: string
): Promise<{ version: NarrativeVersion; skipped: boolean }> {
  const { data } = await api.post(`/memory-center/theme-pages/${encodeURIComponent(pageId)}/generate-narrative`, { userId });
  return data;
}

export async function fetchNarrativeVersions(userId: string, pageId: string): Promise<{ versions: NarrativeVersion[] }> {
  const { data } = await api.get(`/memory-center/theme-pages/${encodeURIComponent(pageId)}/narrative-versions`, { params: { userId } });
  return data;
}

export async function confirmNarrative(userId: string, versionId: string): Promise<{ version: NarrativeVersion }> {
  const { data } = await api.post(`/memory-center/narrative-versions/${encodeURIComponent(versionId)}/confirm`, { userId });
  return data;
}

export async function hideNarrative(userId: string, versionId: string): Promise<void> {
  await api.post(`/memory-center/narrative-versions/${encodeURIComponent(versionId)}/hide`, { userId });
}

export async function rollbackNarrative(userId: string, pageId: string, version: number): Promise<{ version: NarrativeVersion }> {
  const { data } = await api.post(`/memory-center/theme-pages/${encodeURIComponent(pageId)}/narrative-rollback`, { userId, version });
  return data;
}

export async function fetchStudentMemoryCenterV2(userId: string): Promise<StudentMemoryCenterDataV2> {
  const { data } = await api.get('/memory-center/v2', { params: { userId } });
  return data;
}

export async function revealStudentMemory(userId: string, id: string): Promise<{ displayText: string; revision: number }> {
  const { data } = await api.post('/memory-center/reveal', { userId, id, confirmed: true });
  return data;
}

export async function correctStudentMemory(userId: string, id: string, displayText: string, revision: number) {
  const { data } = await api.patch('/memory-center/items', { userId, id, displayText, revision });
  return data as { cleanupPending: boolean; revision: number };
}

export async function removeStudentMemory(userId: string, id: string, revision: number) {
  const { data } = await api.delete('/memory-center/items', { data: { userId, id, revision } });
  return data as { cleanupPending: boolean; revision: number };
}

export async function pauseStudentMemory(userId: string, paused: boolean, revision: number): Promise<void> {
  await api.post('/memory-center/pause', { userId, paused, revision });
}

export async function cleanupStudentMemory(userId: string, id: string): Promise<{ complete: boolean }> {
  const { data } = await api.post('/memory-center/cleanup', { userId, id });
  return data;
}

export async function fetchPublishedWikiPage(slug: string, userId?: string, version?: number): Promise<import('../types').WikiPageDetail> {
  const params: Record<string, unknown> = {};
  if (userId) params.userId = userId;
  if (version !== undefined) params.version = version;
  const { data } = await api.get(`/wiki/${encodeURIComponent(slug)}`, { params: Object.keys(params).length ? params : undefined });
  return data;
}

// ---- M2/M3/M4 学生端记忆中心操作 ----

export async function createStudentFact(userId: string, payload: { fact: string; category: string; sourceRefs?: string[] }) {
  const { data } = await api.post('/memory-center/facts', { userId, ...payload });
  return data as MemoryCenterFact;
}

export async function supersedeStudentFact(userId: string, id: string, payload: { fact: string; category?: string }) {
  const { data } = await api.patch(`/memory-center/facts/${encodeURIComponent(id)}`, { userId, ...payload });
  return data;
}

export async function confirmStudentFact(userId: string, id: string) {
  const { data } = await api.post(`/memory-center/facts/${encodeURIComponent(id)}/confirm`, { userId });
  return data as MemoryCenterFact;
}

export async function muteStudentFact(userId: string, id: string) {
  const { data } = await api.post(`/memory-center/facts/${encodeURIComponent(id)}/mute`, { userId });
  return data as MemoryCenterFact;
}

export async function deleteStudentFactV2(userId: string, id: string) {
  const { data } = await api.delete(`/memory-center/facts/${encodeURIComponent(id)}`, { data: { userId } });
  return data as { ok: boolean };
}

export interface StudentEventDraft {
  title: string;
  summary: string;
  startDate: string;
  endDate?: string;
  timePrecision: 'day' | 'month' | 'season' | 'unknown';
  themes?: string[];
  people?: string[];
  sensitivity?: 'normal' | 'sensitive';
}

export async function createStudentEvent(userId: string, payload: StudentEventDraft) {
  const { data } = await api.post('/memory-center/events', { userId, ...payload });
  return data as MemoryCenterEvent;
}

export async function patchStudentEvent(userId: string, id: string, payload: Partial<StudentEventDraft & { status: string; includedInAnswer: boolean }>) {
  const { data } = await api.patch(`/memory-center/events/${encodeURIComponent(id)}`, { userId, ...payload });
  return data as MemoryCenterEvent;
}

export async function confirmStudentEvent(userId: string, id: string) {
  const { data } = await api.post(`/memory-center/events/${encodeURIComponent(id)}/confirm`, { userId });
  return data as MemoryCenterEvent;
}

export async function excludeStudentEvent(userId: string, id: string) {
  const { data } = await api.post(`/memory-center/events/${encodeURIComponent(id)}/exclude`, { userId });
  return data as MemoryCenterEvent;
}

export async function deleteStudentEvent(userId: string, id: string, factIds?: string[]) {
  const { data } = await api.delete(`/memory-center/events/${encodeURIComponent(id)}`, { data: { userId, factIds } });
  return data as { ok: boolean; deletedFacts: number };
}

export async function recomputeStudentPortrait(userId: string) {
  const { data } = await api.post('/memory-center/recompute', { userId });
  return data as { portrait: MemoryCenterPortrait };
}

export async function projectStudentThemePages(userId: string) {
  const { data } = await api.post('/memory-center/theme-pages', { userId });
  return data as { themePages: MemoryCenterThemePage[] } | MemoryCenterThemePage;
}

export async function patchStudentThemePage(userId: string, id: string, payload: { title?: string; displaySummary?: string; status?: string; eventRefs?: string[]; factRefs?: string[] }) {
  const { data } = await api.patch(`/memory-center/theme-pages/${encodeURIComponent(id)}`, { userId, ...payload });
  return data as MemoryCenterThemePage;
}

export async function confirmStudentThemePage(userId: string, id: string) {
  const { data } = await api.post(`/memory-center/theme-pages/${encodeURIComponent(id)}/confirm`, { userId });
  return data as MemoryCenterThemePage;
}

export async function hideStudentThemePage(userId: string, id: string) {
  const { data } = await api.post(`/memory-center/theme-pages/${encodeURIComponent(id)}/hide`, { userId });
  return data as MemoryCenterThemePage;
}

export async function deleteStudentThemePage(userId: string, id: string) {
  const { data } = await api.delete(`/memory-center/theme-pages/${encodeURIComponent(id)}`, { data: { userId } });
  return data as { ok: boolean };
}

export async function submitWikiFeedback(slug: string, payload: { userId?: string; helpful: boolean; comment?: string; version?: number }) {
  const { data } = await api.post(`/wiki/${encodeURIComponent(slug)}/feedback`, payload);
  return data as { ok: boolean; id?: string };
}

// ---- M5 管理端 Wiki 版本 / 审核 / 反馈 ----

export interface WikiVersionEntry {
  id: string;
  pageId: string;
  version: number;
  title: string;
  category: string;
  summary: string;
  sections: Array<{ sectionId: string; heading: string; body: string }>;
  relatedQuestions: string[];
  sources: Array<{ sourceId: string; kind: 'professional' | 'institutional' | 'editorial' | 'peer_material'; title: string; url?: string; quote?: string }>;
  status: 'draft' | 'in_review' | 'published' | 'deprecated';
  reviewerId?: string;
  reviewedAt?: string;
  publishedAt?: string;
  contentHash: string;
  publishScope?: string;
  expiresAt?: string;
  createdAt: string;
}

export interface WikiReviewQueue {
  pending: Array<{
    pageId: string; version: number; title: string; status: string;
    publishScope?: string; expiresAt?: string; expired: boolean; sourceCount: number; createdAt: string;
  }>;
  sourceCoverage: { published: number; withSources: number; ratio: number };
  openFeedback: number;
}

export interface WikiFeedbackEntry {
  id: string;
  pageId: string;
  version: number;
  userId: string;
  helpful: boolean;
  comment: string;
  status: string;
  createdAt: string;
}

export async function fetchAdminWikiReviewQueue(): Promise<WikiReviewQueue> {
  const { data } = await api.get('/admin/wiki/review-queue');
  return data;
}

export async function fetchAdminWikiVersions(slug: string): Promise<{ versions: WikiVersionEntry[] }> {
  const { data } = await api.get(`/admin/wiki/${encodeURIComponent(slug)}/versions`);
  return data;
}

export async function createAdminWikiDraft(slug: string, payload: {
  title: string; category?: string; summary?: string;
  sections: Array<{ heading: string; body: string }>;
  relatedQuestions?: string[];
  sources?: Array<{ sourceId: string; kind?: string; title: string; url?: string; quote?: string }>;
  status?: 'draft' | 'in_review';
}): Promise<{ version: number; quality: { ok: boolean; issues: string[] } }> {
  const { data } = await api.post(`/admin/wiki/${encodeURIComponent(slug)}/versions`, payload);
  return data;
}

export async function transitionAdminWikiVersion(slug: string, version: number, payload: { status: 'in_review' | 'published' | 'deprecated'; publishScope?: string; expiresAt?: string }) {
  const { data } = await api.post(`/admin/wiki/${encodeURIComponent(slug)}/versions/${version}/transition`, payload);
  return data as WikiVersionEntry;
}

export async function rollbackAdminWikiVersion(slug: string, version: number) {
  const { data } = await api.post(`/admin/wiki/${encodeURIComponent(slug)}/versions/${version}/rollback`, {});
  return data as WikiVersionEntry;
}

export async function fetchAdminWikiFeedback(status?: string): Promise<{ feedback: WikiFeedbackEntry[] }> {
  const { data } = await api.get('/admin/wiki/feedback', { params: status ? { status } : undefined });
  return data;
}

export async function resolveAdminWikiFeedback(id: string): Promise<void> {
  await api.patch(`/admin/wiki/feedback/${encodeURIComponent(id)}`, {});
}

/** SSE 流式咨询（智谱/Ollama 逐字输出 + ReAct 步骤） */
export async function askQuestionStream(
  question: string,
  description: string | undefined,
  userId: string | undefined,
  handlers: {
    onToken: (text: string) => void;
    onReactStep?: (step: import('../types').ReActStep) => void;
    onAnswer?: (text: string) => void;
    onReset?: () => void;
    onDone: (payload: QuestionResponse & { portraitPending?: boolean }) => void;
    onError: (message: string, code?: string) => void;
  },
  options?: { signal?: AbortSignal; conversationId?: string; sceneId?: string; mode?: import('../types').CounselMode }
): Promise<{ aborted: boolean }> {
  const token = getAuthToken();
  let res: Response;
  try {
    res = await fetch(resolveStreamUrl(), {
      method: 'POST',
      credentials: 'include',
      signal: options?.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({
        question,
        description,
        ...(userId ? { userId } : {}),
        ...(options?.conversationId ? { conversationId: options.conversationId } : {}),
        ...(options?.sceneId ? { sceneId: options.sceneId } : {}),
        ...(options?.mode ? { mode: options.mode } : {})
      })
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { aborted: true };
    }
    handlers.onError(
      err instanceof Error && err.message ? err.message : '无法连接后端，请确认 npm run dev 已启动'
    );
    return { aborted: false };
  }

  if (!res.ok || !res.body) {
    let msg = `请求失败 (${res.status})`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) msg = errJson.error;
    } catch {
      /* ignore */
    }
    handlers.onError(msg);
    return { aborted: false };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      if (options?.signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        return { aborted: true };
      }
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';
      for (const chunk of chunks) {
        const line = chunk.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        try {
          const payload = JSON.parse(line.slice(5).trim()) as {
            type?: string;
            text?: string;
            error?: string;
            code?: string;
            step?: import('../types').ReActStep;
          } & QuestionResponse;
          if (payload.type === 'token' && payload.text) {
            handlers.onToken(payload.text);
          } else if (payload.type === 'answer' && payload.text) {
            handlers.onAnswer?.(payload.text);
          } else if (payload.type === 'reset') {
            handlers.onReset?.();
          } else if (payload.type === 'react_step' && payload.step) {
            handlers.onReactStep?.(payload.step);
          } else if (payload.type === 'error') {
            handlers.onError(payload.error || '生成失败', payload.code);
          } else if (payload.type === 'done') {
            handlers.onDone(payload as QuestionResponse & { portraitPending?: boolean });
          }
        } catch {
          /* skip malformed sse */
        }
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { aborted: true };
    }
    throw err;
  }
  return { aborted: false };
}

export interface InsightsStatus {
  ready: boolean;
  reportPending: boolean;
  portraitPending: boolean;
  dialogTime?: string;
}

export const getInsightsStatus = async (userId: string): Promise<InsightsStatus> => {
  const response = await api.get('/insights/status', { params: { userId } });
  return response.data;
};

function isInsightsNotReady(status: InsightsStatus): boolean {
  return status.reportPending || status.portraitPending;
}

/** 画像异步生成完成后轮询进度 */
export async function pollPortraitUntilReady(
  userId: string,
  maxAttempts = 12,
  intervalMs = 2500
): Promise<UserProgress | null> {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, intervalMs));
    try {
      const status = await getInsightsStatus(userId);
      if (!status.portraitPending) {
        return getUserProgress(userId);
      }
    } catch {
      return null;
    }
  }
  return null;
}

/** 报告与画像均就绪后返回进度（用于异步报告 + 画像） */
export async function pollInsightsUntilReady(
  userId: string,
  maxAttempts = 16,
  intervalMs = 2500
): Promise<UserProgress | null> {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, intervalMs));
    try {
      const status = await getInsightsStatus(userId);
      if (status.ready || !isInsightsNotReady(status)) {
        return getUserProgress(userId);
      }
    } catch {
      return null;
    }
  }
  return null;
}

export interface CategoryInfo {
  id: string;
  name: string;
  icon: string;
  count: number;
}

export const fetchVideoLibrary = async (params: {
  emotion?: string;
  topic?: string;
  q?: string;
  limit?: number;
} = {}): Promise<{ total: number; videos: VideoItem[] }> => {
  const response = await axios.get('/api/videos', {
    params,
    withCredentials: true,
    timeout: API_TIMEOUT
  });
  return response.data;
};

export const getCategories = async (): Promise<CategoryInfo[]> => {
  const response = await api.get('/categories');
  return response.data;
};

export const getUserProgress = async (userId: string = 'default_user'): Promise<UserProgress> => {
  const response = await api.get('/progress', {
    params: { userId }
  });
  return response.data;
};

export const getUserProgressText = async (userId: string = 'default_user'): Promise<{ progress: string }> => {
  const response = await api.get('/progress/text', {
    params: { userId }
  });
  return response.data;
};

export const clearUserHistory = async (userId: string = 'default_user'): Promise<{ message: string }> => {
  const response = await api.post('/history/clear', { userId });
  return response.data;
};

export const getGroupedHistory = async (userId: string): Promise<{ userId: string; groups: Record<string, GroupedHistoryItem[]> }> => {
  const response = await api.get('/history/grouped', { params: { userId } });
  return response.data;
};

export type ConversationItem = {
  id: string;
  title: string;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
  turns: number;
};

export async function listConversations(userId: string): Promise<ConversationItem[]> {
  const response = await api.get('/conversations', { params: { userId } });
  return (response.data.conversations || []) as ConversationItem[];
}

export async function createConversation(userId: string): Promise<ConversationItem> {
  const response = await api.post('/conversations', { userId });
  return response.data.conversation as ConversationItem;
}

export async function archiveConversation(userId: string, conversationId: string): Promise<void> {
  await api.post(`/conversations/${conversationId}/archive`, { userId });
}

export async function getConversationMessages(userId: string, conversationId: string) {
  const response = await api.get(`/conversations/${conversationId}/messages`, { params: { userId } });
  return (response.data.history || []) as import('../types').UserProgress['history'];
}

export interface CarePlanSuggestion {
  categoryName: string;
  suggestion: string;
}

export interface PsychAnalyzeResponse {
  emotion: QuestionResponse['emotion'];
  risk: QuestionResponse['risk'];
  problem: QuestionResponse['problem'];
  sources: { emotion: string; risk: string; problem: string };
  llmUsed: boolean;
  llmRationale?: string;
  carePlan: CarePlanSuggestion & { category: string };
  intervention: { frameworkId: string; frameworkName: string };
  report: string;
}

export const analyzePsychText = async (
  text: string,
  tryLlm = true
): Promise<PsychAnalyzeResponse> => {
  const response = await api.post('/analyze', { text, tryLlm });
  return response.data;
};

export const submitSelfRating = async (payload: {
  userId: string;
  dialogTime?: string;
  moodRating?: number;
  stressRating?: number;
  anxietyRating?: number;
}): Promise<{
  message: string;
  statModel?: import('../types').PsychStatModel;
  report?: string;
  emotion?: import('../types').EmotionAnalysis;
  risk?: import('../types').RiskAssessment;
  problem?: import('../types').ProblemAnalysis;
}> => {
  const response = await api.post('/self-rating', payload);
  return response.data;
};

export interface UserProfilePayload {
  userId: string;
  sessionCount: number;
  feedbackCount: number;
  avgRating: number | null;
  helpfulRate: number | null;
  topConcerns: Array<{ category: string; label: string; count: number }>;
  dominantEmotion: string | null;
  dominantEmotionLabel: string | null;
  avgStressLevel: number | null;
  avgAnxietyLevel: number | null;
  recentThemes: string[];
  summary: string;
  updatedAt: string;
}

export const submitSessionFeedback = async (payload: {
  userId: string;
  dialogTime: string;
  rating?: number;
  helpful?: boolean;
  comment?: string;
}): Promise<{ message: string; profile: UserProfilePayload }> => {
  const response = await api.post('/session-feedback', payload);
  return response.data;
};

export const getUserProfile = async (
  userId: string,
  refresh = false
): Promise<UserProfilePayload> => {
  const response = await api.get('/profile', {
    params: { userId, refresh: refresh ? '1' : undefined }
  });
  return response.data;
};

export type AgentPhase = 'collect' | 'shape' | 'mature';

export interface UserStaticProfile {
  age?: number | string;
  occupation?: string;
  familyBackground?: string;
  majorLifeEvents?: string[];
  notes?: string;
  persona?: AgentPersona;
}

export interface InterventionProfile {
  effectiveApproaches: string[];
  avoidPhrases: string[];
  sensitiveTopics: string[];
  preferredTone?: string;
}

export interface AgentProfilePayload {
  userId: string;
  basicJson: UserStaticProfile | null;
  emotionTimelineJson: Array<{
    month: string;
    dominantEmotions: string[];
    triggers: string[];
    notes?: string;
  }>;
  interventionJson: InterventionProfile | null;
  agentSystemPrompt: string | null;
  agentPhase: AgentPhase;
  firstDialogAt: string | null;
  monthlySummariesJson: Array<{ month: string; summary: string; createdAt: string }>;
  annualReportsJson: Array<{ year: string; report: string; createdAt: string }>;
  updatedAt: string;
  phase: AgentPhase;
  ragWeights: {
    user: number;
    public: number;
    phase: AgentPhase;
    label: string;
    monthsElapsed: number;
    memoryCount: number;
    timelineUser: number;
    memoryBoost: number;
  };
}

export const getAgentProfile = async (userId: string): Promise<AgentProfilePayload> => {
  const response = await api.get('/agent-profile', { params: { userId } });
  return response.data;
};

export const patchAgentProfile = async (payload: {
  userId: string;
  basic?: UserStaticProfile;
  intervention?: Partial<InterventionProfile>;
  agentSystemPrompt?: string;
}): Promise<{ message: string; profile: AgentProfilePayload; phase: AgentPhase; ragWeights: AgentProfilePayload['ragWeights'] }> => {
  const response = await api.patch('/agent-profile', payload);
  return response.data;
};

export interface AgentMemoryRow {
  dialogTime: string;
  chromaId: string;
  month: string;
  emotion: string | null;
  contentPreview: string | null;
  createdAt: string;
  tags?: string[];
  locked?: boolean;
  archived?: boolean;
}

export const listAgentMemories = async (userId: string): Promise<AgentMemoryRow[]> => {
  const response = await api.get('/agent-memories', { params: { userId } });
  return response.data.memories;
};

export const deleteAgentMemory = async (userId: string, dialogTime: string): Promise<void> => {
  await api.delete('/agent-memory', { data: { userId, dialogTime } });
};

export async function batchArchiveMemories(
  userId: string,
  dialogTimes: string[],
  archived = true
): Promise<void> {
  await api.post('/memory-batch-archive', { userId, dialogTimes, archived });
}

export type KnowledgeCategoryFilter =
  | 'all'
  | 'academic_stress'
  | 'interpersonal'
  | 'crisis'
  | 'emotion_regulation'
  | 'family_relationship';

export interface KnowledgeCatalogItem {
  index: number;
  question: string;
  answer: string;
  categoryLabels: string[];
  tags?: { problems: string[]; emotions: string[] };
}

export async function fetchKnowledgeItems(params: {
  category?: KnowledgeCategoryFilter;
  q?: string;
  page?: number;
}): Promise<{ total: number; page: number; pageSize: number; items: KnowledgeCatalogItem[] }> {
  const { data } = await api.get('/admin/knowledge-items', { params });
  return data;
}

export async function createKnowledgeItem(body: {
  question: string;
  answer: string;
  category: KnowledgeCategoryFilter;
}): Promise<void> {
  await api.post('/admin/knowledge-items', body);
}

export async function fetchKnowledgeUpdateStatus(): Promise<{
  live: { knowledgeBaseCount: number; vectorDbCount: number };
}> {
  const { data } = await api.get('/admin/knowledge-status');
  return data;
}

export async function submitKnowledgeReview(body: {
  question: string;
  answerPreview: string;
  verdict: 'correct' | 'incorrect' | 'partial';
  comment?: string;
}): Promise<void> {
  await schoolApi.post('/knowledge-reviews', body);
}

// ── LLM Wiki 管理端 API ─────────────────────────────────────────

export type WikiStatus = 'draft' | 'published' | 'archived';

export interface WikiSection {
  heading: string;
  body: string;
}

export interface WikiSourceRef {
  docId: string;
  question: string;
  answer: string;
}

export interface WikiPageSummary {
  slug: string;
  title: string;
  category: string;
  summary: string;
  status: WikiStatus;
  updatedAt: string;
  sourceCount: number;
  sectionCount: number;
  hasEmbedding: boolean;
}

export interface WikiPageDetail extends WikiPageSummary {
  sections: WikiSection[];
  relatedQuestions: string[];
  sourceRefs: WikiSourceRef[];
  model: string;
  promptHash: string;
}

export interface WikiBuildState {
  running: boolean;
  startedAt?: string;
  finishedAt?: string;
  ok?: boolean;
  summary?: string;
}

export interface WikiListResponse {
  total: number;
  page: number;
  pageSize: number;
  items: WikiPageSummary[];
  totals: { total: number; published: number; draft: number; archived: number };
  build: WikiBuildState;
}

export async function fetchWikiPages(params: {
  category?: string;
  status?: WikiStatus | 'all';
  q?: string;
  page?: number;
  pageSize?: number;
}): Promise<WikiListResponse> {
  const { data } = await api.get('/admin/wiki', { params });
  return data;
}

export async function fetchWikiPage(slug: string): Promise<WikiPageDetail> {
  const { data } = await api.get('/admin/wiki/' + encodeURIComponent(slug));
  return data;
}

export async function updateWikiStatus(slug: string, status: WikiStatus): Promise<void> {
  await api.patch('/admin/wiki/' + encodeURIComponent(slug), { status });
}

export async function rebuildWiki(body: {
  category?: string;
  perCategory?: number;
  force?: boolean;
}): Promise<WikiBuildState> {
  const { data } = await api.post('/admin/wiki/rebuild', body);
  return data;
}

export async function downloadAgentProfileExport(userId: string): Promise<void> {
  const token = getAuthToken();
  const res = await fetch(
    `${typeof window !== 'undefined' ? '' : resolveBackendOrigin()}/api/questions/agent-profile/export?userId=${encodeURIComponent(userId)}`,
    {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    }
  );
  if (!res.ok) throw new Error(`导出失败 (${res.status})`);
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/);
  const filename = match?.[1] || `psyqa-agent-${userId}.json`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const schoolApi = axios.create({
  baseURL: '/api/school',
  timeout: 20000,
  withCredentials: true
});

schoolApi.interceptors.request.use((config) => {
  const t = getAuthToken();
  if (t) {
    config.headers.Authorization = `Bearer ${t}`;
  }
  return config;
});
attachBackendFallback(schoolApi, '/api/school');

export interface SchoolDashboardStats {
  totalConsultations: number;
  activeStudents: number;
  highRiskDialogCount?: number;
  highRiskCount: number;
  highRiskStudentCount?: number;
  pendingAlerts: number;
  problemTop3: Array<{ category: string; count: number; share: number }>;
  emotionTop3: Array<{ emotion: string; count: number; share: number }>;
  avgStress: number;
  recentStudents?: Array<{
    id: string;
    displayName: string;
    lastConsultTime?: string;
    lastRisk?: string;
    pendingAlerts: number;
  }>;
}

export interface SchoolStudentItem {
  id: string;
  displayName: string;
  realName?: string;
  gender?: string;
  genderLabel?: string;
  maskName: string;
  username?: string;
  studentNo?: string;
  avatar?: string;
  orgId: string;
  orgName?: string;
  schoolName?: string;
  className?: string;
  lastConsultTime?: string;
  lastEmotion?: string;
  lastEmotionLabel?: string;
  lastRisk?: string;
  lastRiskLabel?: string;
  lastProblem?: string;
  lastProblemLabel?: string;
  lastStressLevel?: number;
  lastAnxietyLevel?: number;
  lastMoodStability?: number;
  consultCount: number;
  pendingAlerts: number;
  createdAt?: string;
  allowSchoolTranscriptView?: boolean;
  transcriptMasked?: boolean;
}

export interface SchoolStudentDialog {
  time: string;
  user: string;
  bot: string;
  summary: string;
  report?: string;
  psych?: {
    emotion: string;
    emotionLabel: string;
    risk: string;
    riskLabel: string;
    problem: string;
    problemLabel: string;
    confidence: number;
    stressLevel: number;
    anxietyLevel: number;
    moodStability: number;
    frameworkId?: string;
  };
  portrait?: {
    summary: string;
    emotionalPresentation: string;
    coreConcerns: string[];
    observedPatterns: string[];
    strengths: string[];
    supportNeeds: string[];
    recommendedFocus: string;
    llmUsed: boolean;
  };
}

export interface SchoolStudentDetail {
  profile: SchoolStudentItem;
  dialogs: SchoolStudentDialog[];
  alerts: SchoolAlertItem[];
}

export interface SchoolAlertItem {
  id: string;
  studentId: string;
  studentMask: string;
  studentDisplayName?: string;
  studentNo?: string;
  className?: string;
  orgId: string;
  orgName?: string;
  level: 'critical' | 'high' | 'medium';
  tier?: 1 | 2 | 3;
  slaHours?: number;
  slaDueAt?: string;
  source: string;
  summary: string;
  riskKeywords: string[];
  dialogId: string;
  dialogTime: string;
  status: string;
  isFalsePositive?: boolean;
  assignee?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export async function fetchSchoolDashboard(): Promise<SchoolDashboardStats> {
  const { data } = await schoolApi.get('/dashboard');
  return data;
}

export interface SchoolWeatherTrendPoint {
  day: string;
  count: number;
  avgMoodScore?: number;
}

export interface SchoolWeatherGroup {
  groupKey: string;
  label: string;
  activeUsers: number;
  kOk: boolean;
  moodDistribution: Record<string, number>;
  trend7d: SchoolWeatherTrendPoint[];
  alerts: { pending: number; total30d: number };
}

export interface SchoolWeather {
  scope: string;
  generatedAt: string;
  groups: SchoolWeatherGroup[];
  mergedSmallGroups?: SchoolWeatherGroup;
  total: {
    activeUsers: number;
    checkins7d: number;
    checkins30d: number;
    alertsPending: number;
    alerts30d: number;
  };
}

/** 情绪气象：仅院系级聚合数据（k-匿名抑制小样本院系） */
export async function fetchSchoolWeather(): Promise<SchoolWeather> {
  const { data } = await schoolApi.get('/weather');
  return data;
}

export async function fetchSchoolStudents(): Promise<{ students: SchoolStudentItem[] }> {
  const { data } = await schoolApi.get('/students');
  return data;
}

export async function fetchSchoolStudentDetail(studentId: string): Promise<SchoolStudentDetail> {
  const { data } = await schoolApi.get(`/students/${encodeURIComponent(studentId)}`);
  return data;
}

export async function fetchSchoolAlerts(params?: {
  status?: string;
  level?: string;
  tier?: string;
  from?: string;
  to?: string;
}): Promise<{ count: number; alerts: SchoolAlertItem[] }> {
  const { data } = await schoolApi.get('/alerts', { params: params ?? {} });
  return data;
}

export async function patchSchoolAlert(
  alertId: string,
  payload: {
    status?: string;
    assignee?: string;
    notes?: string;
    isFalsePositive?: boolean;
  }
): Promise<{ message: string; alert: SchoolAlertItem }> {
  const { data } = await schoolApi.patch(`/alerts/${encodeURIComponent(alertId)}`, payload);
  return data;
}

export interface AdminUserItem {
  id: string;
  username: string;
  displayName: string;
  avatar: string;
  role: UserRole;
  orgId?: string;
  orgName?: string;
  className?: string;
  studentNo?: string;
  realName?: string;
  gender?: string;
  managedOrgIds?: string[];
  allowSchoolTranscriptView?: boolean;
  createdAt: string;
}

export async function fetchAdminUsers(): Promise<{ count: number; users: AdminUserItem[] }> {
  const { data } = await schoolApi.get('/admin/users');
  return data;
}

export async function createAdminUser(payload: {
  username: string;
  password: string;
  displayName?: string;
  role: UserRole;
  orgId?: string;
  managedOrgIds?: string[];
  className?: string;
  studentNo?: string;
  realName?: string;
  gender?: string;
  allowSchoolTranscriptView?: boolean;
}): Promise<{ message: string; user: AdminUserItem }> {
  const { data } = await schoolApi.post('/admin/users', payload);
  return data;
}

export async function patchAdminUser(
  userId: string,
  payload: {
    displayName?: string;
    role?: UserRole;
    orgId?: string;
    className?: string;
    studentNo?: string;
    managedOrgIds?: string[];
    allowSchoolTranscriptView?: boolean;
    realName?: string;
    gender?: string;
    newPassword?: string;
  }
): Promise<{ message: string; user: AdminUserItem }> {
  const { data } = await schoolApi.patch(`/admin/users/${encodeURIComponent(userId)}`, payload);
  return data;
}

export async function downloadSchoolReport(format: 'json' | 'csv' = 'csv'): Promise<void> {
  const response = await schoolApi.get('/admin/report', {
    params: { format },
    responseType: format === 'csv' ? 'blob' : 'json'
  });
  if (format === 'csv') {
    const blob = response.data as Blob;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `全校心理报表_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    return;
  }
  const json = JSON.stringify(response.data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `全校心理报表_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function downloadSchoolMonthlyLedger(month?: string): Promise<void> {
  const m = month || new Date().toISOString().slice(0, 7);
  const response = await schoolApi.get('/admin/report/monthly-ledger', {
    params: { month: m, format: 'xlsx' },
    responseType: 'blob'
  });
  const blob = response.data as Blob;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `psyqa-monthly-ledger-${m}.xls`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export interface SchoolNotificationItem {
  id: string;
  type: 'tier1_alert';
  alertId: string;
  studentMask: string;
  summary: string;
  orgId: string;
  tier: 1;
  createdAt: string;
}

export async function fetchSchoolNotifications(): Promise<{ notifications: SchoolNotificationItem[] }> {
  const { data } = await schoolApi.get('/notifications');
  return data;
}

export async function markSchoolNotificationsRead(ids: string[]): Promise<void> {
  await schoolApi.post('/notifications/read', { ids });
}

export interface TranscriptViewRequest {
  id: string;
  studentId: string;
  counselorId: string;
  counselorName: string;
  orgId: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  resolvedAt?: string;
}

export async function postCounselorTranscriptRequest(
  studentId: string,
  reason?: string
): Promise<{ message: string; request: TranscriptViewRequest }> {
  const { data } = await schoolApi.post('/transcript-requests', { studentId, reason });
  return data;
}

export async function fetchCounselorTranscriptRequests(): Promise<{ requests: TranscriptViewRequest[] }> {
  const { data } = await schoolApi.get('/transcript-requests');
  return data;
}

export async function fetchStudentTranscriptRequests(
  userId: string
): Promise<{ requests: TranscriptViewRequest[] }> {
  const { data } = await api.get('/transcript-requests', { params: { userId } });
  return data;
}

export async function resolveStudentTranscriptRequest(
  userId: string,
  requestId: string,
  approve: boolean
): Promise<{ message: string; request: TranscriptViewRequest }> {
  const { data } = await api.post('/transcript-requests/resolve', { userId, requestId, approve });
  return data;
}

// —— 创新功能 API ——

export interface EmotionRhythmPayload {
  month: string;
  days: Array<{ date: string; level: string; score: number; ewma: number; sessions: number }>;
  periodicDips: Array<{ label: string; description: string; carePlan: string }>;
  summary: string;
}

export async function fetchEmotionRhythm(userId: string, month?: string): Promise<EmotionRhythmPayload> {
  const { data } = await api.get('/emotion-rhythm', { params: { userId, month } });
  return data;
}

export interface CbtMicroModule {
  id: string;
  title: string;
  topic: string;
  framework: string;
  steps: Array<{
    scenario: string;
    thought: string;
    choices: Array<{ id: string; text: string; isAdaptive: boolean; feedback: string }>;
  }>;
}

export async function fetchCbtModule(problem?: string, emotion?: string): Promise<{ module: CbtMicroModule }> {
  const { data } = await api.get('/cbt-module', { params: { problem, emotion } });
  return data;
}

export async function submitCbtComplete(body: {
  problem?: string;
  emotion?: string;
  selections: Record<number, string>;
}): Promise<{ score: number; message: string }> {
  const { data } = await api.post('/cbt-complete', body);
  return data;
}

export interface MemoryTagEntry {
  dialogTime: string;
  tags: string[];
  locked: boolean;
  archived: boolean;
}

export async function fetchMemoryTags(userId: string, tag?: string): Promise<{ memories: MemoryTagEntry[] }> {
  const { data } = await api.get('/memory-tags', { params: { userId, tag } });
  return data;
}

export async function patchMemoryTag(
  userId: string,
  dialogTime: string,
  patch: { locked?: boolean; archived?: boolean; tags?: string[] }
): Promise<void> {
  await api.patch('/memory-tag', { userId, dialogTime, ...patch });
}

export type UserFactCategory =
  | 'emotion'
  | 'relationship'
  | 'academic'
  | 'habit'
  | 'preference'
  | 'context';

export interface UserFact {
  id: string;
  fact: string;
  category: UserFactCategory;
  confidence: 'low' | 'medium' | 'high';
  occurrences: number;
  sourceDialogTimes: string[];
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface MemoryFactsResponse {
  facts: UserFact[];
  distill: { lastDistillAt?: string; distilledCount: number; totalFacts: number };
}

export async function getMemoryFacts(userId: string, includeArchived = false): Promise<MemoryFactsResponse> {
  const { data } = await api.get('/memory-facts', {
    params: { userId, includeArchived: includeArchived ? 1 : undefined }
  });
  return data;
}

export async function patchMemoryFact(
  userId: string,
  factId: string,
  patch: { fact?: string; status?: 'active' | 'archived' }
): Promise<{ fact: UserFact }> {
  const { data } = await api.patch('/memory-fact', { userId, factId, ...patch });
  return data;
}

export async function deleteMemoryFact(userId: string, factId: string): Promise<void> {
  await api.post('/memory-fact/delete', { userId, factId });
}

export async function distillMemoryFacts(userId: string): Promise<{ touched: number; facts: UserFact[] }> {
  const { data } = await api.post('/memory-facts/distill', { userId });
  return data;
}

export interface HeatmapCell {
  orgId: string;
  className: string;
  studentCount: number;
  consultCount: number;
  highRiskCount: number;
  pendingAlerts: number;
  avgStress: number;
  heatLevel: 'low' | 'medium' | 'high' | 'critical';
  topIssue?: string;
}

export async function fetchSchoolHeatmap(month?: string): Promise<{
  month: string;
  cells: HeatmapCell[];
  groupInsight: string;
}> {
  const { data } = await schoolApi.get('/heatmap', { params: { month } });
  return data;
}

export interface InterventionRecord {
  id: string;
  alertId: string;
  studentMask: string;
  tier: number;
  slaDueAt: string;
  status: string;
  meetingNotes: string[];
}

export async function fetchInterventionLedgers(): Promise<{
  records: InterventionRecord[];
  overdue: InterventionRecord[];
}> {
  const { data } = await schoolApi.get('/intervention-ledgers');
  return data;
}

export async function patchInterventionLedger(
  id: string,
  patch: Partial<{ status: string; meetingNotes: string[]; measures: string[]; nextFollowUpAt: string }>
): Promise<void> {
  await schoolApi.patch(`/intervention-ledgers/${encodeURIComponent(id)}`, patch);
}

export async function batchTranscriptRequest(studentIds: string[], reason?: string): Promise<{ message: string }> {
  const { data } = await schoolApi.post('/transcript-requests/batch', { studentIds, reason });
  return data;
}

export async function batchResolveTranscript(
  userId: string,
  requestIds: string[],
  approve: boolean
): Promise<{ message: string; count: number }> {
  const { data } = await api.post('/transcript-requests/batch-resolve', { userId, requestIds, approve });
  return data;
}

export type SupportAnswers = Record<string, string[]>;

export interface SupportQuestion {
  id: string;
  title: string;
  max: number;
  options: Array<{ id: string; label: string }>;
}

export async function getSupportPreferences(userId: string, signal: AbortSignal) {
  const { data } = await api.get<{ questions: SupportQuestion[]; answers: SupportAnswers }>(
    '/support-preferences',
    { params: { userId }, signal }
  );
  return data;
}

export async function saveSupportPreferences(userId: string, answers: SupportAnswers) {
  const { data } = await api.put<{ answers: SupportAnswers }>('/support-preferences', {
    userId,
    answers
  });
  return data.answers;
}


export interface MoodCheckin {
  id: number;
  userId: string;
  mood: string;
  note: string | null;
  createdAt: string;
}

export async function submitMoodCheckin(
  userId: string,
  mood: string,
  note?: string,
  date?: string
): Promise<{ checkin: MoodCheckin }> {
  const { data } = await api.post('/mood-checkin', { userId, mood, note, date });
  return data;
}

export async function fetchMoodCheckins(userId: string, limit = 10): Promise<{ checkins: MoodCheckin[] }> {
  const { data } = await api.get('/mood-checkins', { params: { userId, limit } });
  return data;
}

export interface DiaryEntry {
  date: string;
  content: string;
  updatedAt: string;
}

export async function fetchDiaryEntries(
  userId: string,
  month?: string
): Promise<{ entries: DiaryEntry[] }> {
  const { data } = await api.get('/diary-entries', { params: { userId, month } });
  return data;
}

/** 保存当天日记；content 为空时后端会删除当天记录，返回 entry 为 null。 */
export async function saveDiaryEntry(
  userId: string,
  date: string,
  content: string
): Promise<{ entry: DiaryEntry | null }> {
  const { data } = await api.post('/diary-entry', { userId, date, content });
  return data;
}

export type WellnessTaskKind = 'mood' | 'training' | 'custom';

export interface WellnessTask {
  id: number;
  title: string;
  kind: WellnessTaskKind;
  kindLabel?: string;
  doneDates: string[];
  createdAt: string;
}

export interface TaskBoardPayload {
  tasks: WellnessTask[];
  stats: {
    today: string;
    doneToday: number;
    totalActive: number;
    streakDays: number;
    week: Array<{ date: string; done: boolean }>;
  };
}

export async function fetchTaskBoard(userId: string): Promise<TaskBoardPayload> {
  const { data } = await api.get('/task-board', { params: { userId } });
  return data;
}

export async function addTaskBoardTask(
  userId: string,
  title: string,
  kind: WellnessTaskKind = 'custom'
): Promise<{ task: WellnessTask }> {
  const { data } = await api.post('/task-board/tasks', { userId, title, kind });
  return data;
}

export async function toggleTaskBoardTask(userId: string, taskId: number): Promise<{ task: WellnessTask }> {
  const { data } = await api.post('/task-board/toggle', { userId, taskId });
  return data;
}

export async function deleteTaskBoardTask(userId: string, taskId: number): Promise<void> {
  await api.post('/task-board/tasks/delete', { userId, taskId });
}

export type { JournalEntry };

export interface JournalPatch {
  title?: string;
  body?: string;
  moodTag?: string | null;
}

export async function fetchJournals(userId: string, limit = 50): Promise<{ journals: JournalEntry[] }> {
  const { data } = await api.get('/journals', { params: { userId, limit } });
  return data;
}

export async function createJournal(
  userId: string,
  input: { title?: string; body: string; moodTag?: string | null }
): Promise<{ journal: JournalEntry }> {
  const { data } = await api.post('/journals', { userId, ...input });
  return data;
}

export async function updateJournal(
  userId: string,
  journalId: number,
  patch: JournalPatch
): Promise<{ journal: JournalEntry }> {
  const { data } = await api.patch('/journal', { userId, journalId, ...patch });
  return data;
}

export async function deleteJournal(userId: string, journalId: number): Promise<void> {
  await api.post('/journal/delete', { userId, journalId });
}

export type { BottlePickResult, BottleThrowResult, MyBottle, PickedBottle };

export async function throwBottle(
  userId: string,
  input: { body: string; moodTag?: string | null }
): Promise<BottleThrowResult> {
  const { data } = await api.post('/bottle/throw', { userId, ...input });
  return data;
}

export async function pickBottle(userId: string): Promise<BottlePickResult> {
  const { data } = await api.post('/bottle/pick', { userId });
  return data;
}

export async function fetchMyBottles(userId: string): Promise<MyBottle[]> {
  const { data } = await api.get('/bottle/mine', { params: { userId } });
  return data.bottles ?? [];
}

export interface PlazaBottle {
  id: number;
  body: string;
  mood_tag: string | null;
  created_at: string;
  response_count: number;
}

export interface BottleResponseView {
  body: string;
  created_at: string;
}

export type BottleRespondResult =
  | { ok: true; intercepted: false; responseCount: number }
  | { ok: true; intercepted: true; care: { message: string; hotline: string } }
  | { ok: false; reason: 'rate_limited' | 'contact_info' | 'not_found' };

export async function fetchBottlePlaza(userId: string): Promise<PlazaBottle[]> {
  const { data } = await api.get('/bottle/plaza', { params: { userId } });
  return data.bottles ?? [];
}

export async function fetchBottleResponses(
  userId: string,
  bottleId: number
): Promise<BottleResponseView[]> {
  const { data } = await api.get(`/bottle/${bottleId}/responses`, { params: { userId } });
  return data.responses ?? [];
}

export async function respondToBottle(
  userId: string,
  bottleId: number,
  body: string
): Promise<BottleRespondResult> {
  const { data } = await api.post(`/bottle/${bottleId}/respond`, { userId, body });
  return data;
}

export async function downloadUserDataExport(userId: string, format: 'json' | 'md'): Promise<void> {
  const { data } = await api.get('/export', {
    params: { userId, format },
    responseType: 'blob'
  });
  const blob = data as Blob;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `psyqa-export-${new Date().toISOString().slice(0, 10)}.${format === 'md' ? 'md' : 'json'}`;
  a.click();
  URL.revokeObjectURL(url);
}
