import { getDb } from './database';
import { ensureConversationSchema } from './conversationStore';
import type { ConversationPortrait, PsychSnapshot } from '../services/historyManager';

export interface DialogRow {
  time: string;
  user: string;
  bot: string;
  summary: string;
  report?: string;
  psych?: PsychSnapshot;
  portrait?: ConversationPortrait;
}

export interface UserData {
  dialogs: DialogRow[];
  summaries: Array<{ time: string; summary: string }>;
  total_times: number;
}

function parseDialog(row: {
  dialog_time: string;
  user_text: string;
  bot_text: string;
  summary: string;
  report: string | null;
  psych_json: string | null;
  portrait_json: string | null;
}): DialogRow {
  return {
    time: row.dialog_time,
    user: row.user_text,
    bot: row.bot_text,
    summary: row.summary,
    report: row.report ?? undefined,
    psych: row.psych_json ? (JSON.parse(row.psych_json) as PsychSnapshot) : undefined,
    portrait: row.portrait_json ? (JSON.parse(row.portrait_json) as ConversationPortrait) : undefined
  };
}

export function getUserHistoryFromDb(user_id: string): UserData | null {
  const dialogs = getDb()
    .prepare(
      `SELECT dialog_time, user_text, bot_text, summary, report, psych_json, portrait_json
       FROM dialogs WHERE user_id = ? ORDER BY id ASC`
    )
    .all(user_id) as Array<{
    dialog_time: string;
    user_text: string;
    bot_text: string;
    summary: string;
    report: string | null;
    psych_json: string | null;
    portrait_json: string | null;
  }>;

  if (!dialogs.length) {
    const summaryOnly = getDb()
      .prepare('SELECT summary_time, summary FROM dialog_summaries WHERE user_id = ?')
      .all(user_id) as Array<{ summary_time: string; summary: string }>;
    if (!summaryOnly.length) return null;
    return { dialogs: [], summaries: summaryOnly.map((s) => ({ time: s.summary_time, summary: s.summary })), total_times: 0 };
  }

  const summaries = getDb()
    .prepare('SELECT summary_time, summary FROM dialog_summaries WHERE user_id = ? ORDER BY id ASC')
    .all(user_id) as Array<{ summary_time: string; summary: string }>;

  return {
    dialogs: dialogs.map(parseDialog),
    summaries: summaries.map((s) => ({ time: s.summary_time, summary: s.summary })),
    total_times: dialogs.length
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 统一 dialog_time 格式：YYYY/MM/DD HH:mm:ss，与历史数据和前端展示保持一致 */
function formatDialogTime(date: Date): string {
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/**
 * dialogs 表对 (user_id, dialog_time) 有唯一约束。同一用户在同一秒内发两次请求时，
 * 逐秒后移直到找到空位，避免 UNIQUE constraint failed 让整轮回答直接 500。
 */
function nextAvailableDialogTime(db: ReturnType<typeof getDb>, user_id: string, base: string): string {
  const matched = base.match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
  if (!matched) return base;
  const exists = db.prepare('SELECT 1 FROM dialogs WHERE user_id = ? AND dialog_time = ? LIMIT 1');
  const date = new Date(
    Number(matched[1]),
    Number(matched[2]) - 1,
    Number(matched[3]),
    Number(matched[4]),
    Number(matched[5]),
    Number(matched[6])
  );
  let candidate = base;
  for (let i = 0; i < 120 && exists.get(user_id, candidate); i += 1) {
    date.setSeconds(date.getSeconds() + 1);
    candidate = formatDialogTime(date);
  }
  return candidate;
}

export function saveDialogToDb(
  user_id: string,
  user_query: string,
  assistant_reply: string,
  summary: string,
  psych?: PsychSnapshot,
  report?: string,
  dialogTime?: string,
  conversationId?: string
): string {
  ensureConversationSchema();
  const db = getDb();
  const now = nextAvailableDialogTime(db, user_id, dialogTime ?? formatDialogTime(new Date()));

  db.prepare(
    `INSERT INTO dialogs(user_id, dialog_time, user_text, bot_text, summary, report, psych_json, portrait_json, conversation_id)
     VALUES(?, ?, ?, ?, ?, ?, ?, NULL, ?)`
  ).run(
    user_id,
    now,
    user_query,
    assistant_reply,
    summary,
    report ?? null,
    psych ? JSON.stringify(psych) : null,
    conversationId ?? null
  );
  db.prepare('INSERT INTO dialog_summaries(user_id, summary_time, summary) VALUES(?, ?, ?)').run(user_id, now, summary);
  return now;
}

export function clearUserHistoryInDb(user_id: string): void {
  const db = getDb();
  ensureConversationSchema();
  db.prepare('DELETE FROM dialogs WHERE user_id = ?').run(user_id);
  db.prepare('DELETE FROM dialog_summaries WHERE user_id = ?').run(user_id);
  db.prepare('DELETE FROM conversations WHERE user_id = ?').run(user_id);
}

export function getDialogsByConversation(userId: string, conversationId: string): DialogRow[] {
  ensureConversationSchema();
  const rows = getDb()
    .prepare(
      `SELECT dialog_time, user_text, bot_text, summary, report, psych_json, portrait_json
       FROM dialogs WHERE user_id = ? AND conversation_id = ? ORDER BY id ASC`
    )
    .all(userId, conversationId) as Array<{
    dialog_time: string;
    user_text: string;
    bot_text: string;
    summary: string;
    report: string | null;
    psych_json: string | null;
    portrait_json: string | null;
  }>;
  return rows.map(parseDialog);
}

export function updateDialogPsychInDb(
  user_id: string,
  dialogTime: string | undefined,
  psych: PsychSnapshot
): boolean {
  const db = getDb();
  let row: { dialog_time: string; psych_json: string | null } | undefined;
  if (dialogTime) {
    row = db
      .prepare('SELECT dialog_time, psych_json FROM dialogs WHERE user_id = ? AND dialog_time = ?')
      .get(user_id, dialogTime) as typeof row;
  } else {
    row = db
      .prepare('SELECT dialog_time, psych_json FROM dialogs WHERE user_id = ? ORDER BY id DESC LIMIT 1')
      .get(user_id) as typeof row;
  }
  if (!row?.psych_json) return false;
  db.prepare('UPDATE dialogs SET psych_json = ? WHERE user_id = ? AND dialog_time = ?').run(
    JSON.stringify(psych),
    user_id,
    row.dialog_time
  );
  return true;
}

export function updateDialogPortraitInDb(
  user_id: string,
  dialogTime: string,
  portrait: ConversationPortrait
): boolean {
  const result = getDb()
    .prepare('UPDATE dialogs SET portrait_json = ? WHERE user_id = ? AND dialog_time = ?')
    .run(JSON.stringify(portrait), user_id, dialogTime);
  if (result.changes > 0) return true;
  const last = getDb()
    .prepare('SELECT dialog_time FROM dialogs WHERE user_id = ? ORDER BY id DESC LIMIT 1')
    .get(user_id) as { dialog_time: string } | undefined;
  if (!last) return false;
  getDb()
    .prepare('UPDATE dialogs SET portrait_json = ? WHERE user_id = ? AND dialog_time = ?')
    .run(JSON.stringify(portrait), user_id, last.dialog_time);
  return true;
}
