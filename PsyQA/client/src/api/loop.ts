import axios from 'axios';
import { getAuthToken, attachBackendFallback } from './index';

const loopApi = axios.create({ baseURL: '/api/loop', timeout: 20000, withCredentials: true });
loopApi.interceptors.request.use((config) => {
  const t = getAuthToken();
  if (t) config.headers.Authorization = `Bearer ${t}`;
  return config;
});
attachBackendFallback(loopApi, '/api/loop');

export interface LoopCheckin {
  id: number;
  mood: string;
  stress: number | null;
  sleepHours: number | null;
  energy: number | null;
  eventText: string;
  skipped: boolean;
  createdAt: string;
  valence?: number | null;
  emotionWords?: string[];
  wheelVersion?: string | null;
}

export interface LoopEmotionWheel {
  version: string;
  quadrants: Record<string, string[]>;
  disclaimer: string;
}

/** 签到响应：命中高风险词时不落库，返回 GRAY_CLARIFY 引导（PRD v0.3 SEC-13） */
export interface LoopCheckinResult {
  checkin?: LoopCheckin;
  grayClarify?: boolean;
  safety?: string;
  prompt?: string;
  reasonCode?: string;
}

export interface LoopPlanAction {
  id: number;
  planId: number;
  day: string;
  actionText: string;
  status: 'pending' | 'done' | 'partial' | 'skipped';
  doneAt: string | null;
}

export interface LoopPlan {
  id: number;
  weekOf: string;
  goalText: string;
  status: string;
  actions: LoopPlanAction[];
}

/** 微光反馈（FR-16）：仅回顾，无 KPI/排名/断签概念；用户关闭后后端不下发此字段 */
export interface LoopGlow {
  light: 0 | 1 | 2 | 3;
  seeds: number;
  reflections: number;
  copy: string;
}

/** 压力日历主题包（FR-15）：默认关闭、opt-in 展示、可随时关闭 */
export interface LoopThemePack {
  id: string;
  themeKey: string;
  title: string;
  normalizingCopy: string;
  microActions: string[];
  resource: { title: string; body: string; sourceRef: string };
  windowStart: string | null;
  windowEnd: string | null;
  status?: string;
  enabled?: boolean;
}

export interface LoopTodayState {
  date: string;
  checkin: LoopCheckin | null;
  plan: { id: number; goal: string; weekOf: string } | null;
  todayActions: { id: number; text: string; status: string }[];
  eveningReflectionDone: boolean;
  nextStep: string;
  glow?: LoopGlow;
  themePacks?: LoopThemePack[];
}

export interface LoopWeeklySummary {
  period: string;
  weekOf: string;
  metrics: {
    checkinDays: number;
    skippedCheckins: number;
    avgStress: number | null;
    avgEnergy: number | null;
    avgSleepHours: number | null;
    moods: string[];
    actions: { done: number; partial: number; skipped: number; pending: number };
    reflections: { evening: number; weekly: number };
  };
  text: string;
}

export interface LoopTurnResult {
  mode: 'safety' | 'support';
  riskLevel: string;
  reply: string;
  suggestions?: {
    practice: { title: string; body: string | null }[];
    activePlan: { goal: string; pendingActions: string[] } | null;
    recentSignals: number;
  };
}

export const postCheckin = (userId: string, body: Record<string, unknown>) =>
  loopApi.post('/checkin', { userId, ...body }).then((r) => r.data as LoopCheckinResult);

export const fetchEmotionWheel = () =>
  loopApi.get('/emotion-wheel').then((r) => r.data as LoopEmotionWheel);

export const fetchToday = (userId: string) =>
  loopApi.get('/today', { params: { userId } }).then((r) => r.data as LoopTodayState);

export const fetchWeekSummary = (userId: string, weekOf?: string) =>
  loopApi.get('/summary', { params: { userId, weekOf } }).then((r) => r.data as LoopWeeklySummary);

export const createPlan = (userId: string, goalText: string, actions: { day?: string; actionText: string }[]) =>
  loopApi.post('/plan', { userId, goalText, actions }).then((r) => r.data.plan as LoopPlan);

export const setActionStatus = (userId: string, actionId: number, status: LoopPlanAction['status']) =>
  loopApi.post('/plan/action', { userId, actionId, status }).then((r) => r.data.action as LoopPlanAction);

export const postReflection = (userId: string, body: { scope: 'evening' | 'weekly'; lines?: string[]; helped?: string; notHelped?: string; adjustNote?: string }) =>
  loopApi.post('/reflection', { userId, ...body }).then((r) => r.data.reflection);

export const postCompanion = (userId: string, text: string) =>
  loopApi.post('/companion', { userId, text }).then((r) => r.data as LoopTurnResult);

export const putLoopPreferences = (userId: string, body: { glowEnabled: boolean }) =>
  loopApi.put('/preferences', { userId, ...body }).then((r) => r.data as { glowEnabled: boolean });

export const fetchThemePacks = (userId: string) =>
  loopApi.get('/theme-packs', { params: { userId } }).then((r) => (r.data.themePacks ?? []) as LoopThemePack[]);

export const putThemePackOptIn = (userId: string, packId: string, enabled: boolean) =>
  loopApi.put(`/theme-packs/${packId}/optin`, { userId, enabled }).then((r) => r.data as { enabled: boolean });
