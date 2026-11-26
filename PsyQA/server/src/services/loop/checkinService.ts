import { getDb } from '../../db/database';
import { DEFAULT_CAMPUS_ID } from '../../utils/campus';
import { validateEmotionWords, validateValence } from './emotionWheel';

export interface WellbeingCheckin {
  id: number;
  mood: string;
  stress: number | null;
  sleepHours: number | null;
  energy: number | null;
  eventText: string;
  skipped: boolean;
  createdAt: string;
  valence: number | null;
  emotionWords: string[];
  wheelVersion: string | null;
}

const clamp15 = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(5, Math.max(1, Math.round(v))) : null;

const clampSleep = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(24, Math.max(0, v)) : null;

const parseWords = (json: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(json ?? '[]');
    return Array.isArray(v) ? v.map(String).slice(0, 3) : [];
  } catch {
    return [];
  }
};

export function createWellbeingCheckin(
  userId: string,
  input: {
    mood?: string;
    stress?: number | null;
    sleepHours?: number | null;
    energy?: number | null;
    eventText?: string;
    skipped?: boolean;
    valence?: number | null;
    emotionWords?: unknown;
    wheelVersion?: string | null;
  },
  campusId: string = DEFAULT_CAMPUS_ID
): WellbeingCheckin {
  const now = new Date().toISOString();
  const skipped = input.skipped === true;
  const mood = String(input.mood ?? '').slice(0, 30);
  const eventText = String(input.eventText ?? '').slice(0, 500);
  const valence = validateValence(input.valence);
  const emotionWords = validateEmotionWords(input.emotionWords);
  const wheelVersion = input.wheelVersion ? String(input.wheelVersion).slice(0, 20) : null;
  if (!skipped && !mood.trim() && input.stress == null && input.energy == null && emotionWords.length === 0) {
    throw new Error('打卡至少要写一点内容，或者选择跳过');
  }
  const res = getDb()
    .prepare(
      `INSERT INTO wellbeing_checkins (user_id, mood, stress, sleep_hours, energy, event_text, skipped, created_at, campus_id, valence, emotion_words, wheel_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      userId,
      skipped ? '' : mood,
      skipped ? null : clamp15(input.stress),
      skipped ? null : clampSleep(input.sleepHours),
      skipped ? null : clamp15(input.energy),
      skipped ? '' : eventText,
      skipped ? 1 : 0,
      now,
      campusId,
      skipped ? null : valence,
      skipped ? '[]' : JSON.stringify(emotionWords),
      skipped ? null : wheelVersion
    );
  return {
    id: Number(res.lastInsertRowid),
    mood: skipped ? '' : mood,
    stress: skipped ? null : clamp15(input.stress),
    sleepHours: skipped ? null : clampSleep(input.sleepHours),
    energy: skipped ? null : clamp15(input.energy),
    eventText: skipped ? '' : eventText,
    skipped,
    createdAt: now,
    valence: skipped ? null : valence,
    emotionWords: skipped ? [] : emotionWords,
    wheelVersion: skipped ? null : wheelVersion
  };
}

export function listWellbeingCheckins(
  userId: string,
  limit = 14,
  campusId: string = DEFAULT_CAMPUS_ID
): WellbeingCheckin[] {
  const rows = getDb()
    .prepare(
      `SELECT id, mood, stress, sleep_hours, energy, event_text, skipped, created_at, valence, emotion_words, wheel_version
       FROM wellbeing_checkins WHERE user_id = ? AND campus_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`
    )
    .all(userId, campusId, limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: r.id as number,
    mood: String(r.mood ?? ''),
    stress: (r.stress as number | null) ?? null,
    sleepHours: (r.sleep_hours as number | null) ?? null,
    energy: (r.energy as number | null) ?? null,
    eventText: String(r.event_text ?? ''),
    skipped: r.skipped === 1,
    createdAt: String(r.created_at),
    valence: (r.valence as number | null) ?? null,
    emotionWords: parseWords(r.emotion_words as string),
    wheelVersion: (r.wheel_version as string | null) ?? null
  }));
}
