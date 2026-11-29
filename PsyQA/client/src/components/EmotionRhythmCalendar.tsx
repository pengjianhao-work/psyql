import React, { useCallback, useEffect, useState } from 'react';
import {
  DiaryEntry,
  fetchDiaryEntries,
  fetchEmotionRhythm,
  EmotionRhythmPayload,
  getErrorMessage,
  saveDiaryEntry,
  submitMoodCheckin
} from '../api';
import { MOOD_OPTIONS } from './MoodCheckinCard';

const LEVEL_CLASS: Record<string, string> = {
  green: 'mood-green',
  yellow: 'mood-yellow',
  red: 'mood-red',
  none: 'mood-none'
};

const MAX_DIARY_LEN = 2000;

function todayKey(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

interface Props {
  userId: string;
}

function todayStr(): string {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${mm}-${dd}`;
}

/** 智能情绪节律日历：点击任意不晚于今天的格子，可以为那一天补记心情。 */
export const EmotionRhythmCalendar: React.FC<Props> = ({ userId }) => {
  const [data, setData] = useState<EmotionRhythmPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [diaries, setDiaries] = useState<Record<string, DiaryEntry>>({});
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [mood, setMood] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    void fetchEmotionRhythm(userId)
      .then(setData)
      .catch(() => setData(null))
      .finally(() => setLoading(false));
    setSelectedDate(null);
    setDraft('');
    setError(null);
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!data?.month) return;
    let cancelled = false;
    void fetchDiaryEntries(userId, data.month)
      .then(({ entries }) => {
        if (!cancelled) {
          setDiaries(Object.fromEntries(entries.map((e) => [e.date, e])));
        }
      })
      .catch(() => {
        /* 日记加载失败不影响日历展示 */
      });
    return () => {
      cancelled = true;
    };
  }, [userId, data?.month]);

  if (loading) return <p className="muted">加载情绪节律…</p>;
  if (!data) return <p className="muted">暂无节律数据</p>;

  const today = todayKey();
  const weekdayHeaders = ['日', '一', '二', '三', '四', '五', '六'];
  const firstWd = new Date(`${data.month}-01`).getDay();
  const padded = [...Array(firstWd).fill(null), ...data.days];
  const selectedDay = selectedDate ? data.days.find((d) => d.date === selectedDate) : undefined;
  const existingDiary = selectedDate ? diaries[selectedDate] : undefined;

  const handleSelect = (date: string) => {
    if (selectedDate === date) {
      setSelectedDate(null);
      return;
    }
    setSelectedDate(date);
    setDraft(diaries[date]?.content ?? '');
    setError(null);
  };

  const handleSave = async () => {
    if (!selectedDate) return;
    const targetDate = selectedDate;
    setSaving(true);
    setError(null);
    try {
      const { entry } = await saveDiaryEntry(userId, targetDate, draft);
      setDiaries((prev) => {
        const next = { ...prev };
        if (entry) {
          next[entry.date] = entry;
        } else {
          delete next[targetDate];
        }
        return next;
      });
      if (!entry) setDraft('');
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handlePick = (date: string) => {
    if (date > today) return;
    setSelected(date);
    setFeedback(null);
    setMood('');
    setNote('');
  };

  const handleSubmit = async () => {
    if (!selected || !mood) return;
    setBusy(true);
    setFeedback(null);
    try {
      await submitMoodCheckin(userId, mood, note.trim() || undefined, selected);
      setFeedback('已记下这一天的心情。');
      setMood('');
      setNote('');
      load();
    } catch {
      setFeedback('没存上，稍后再试试。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="emotion-rhythm-calendar">
      <p className="emotion-rhythm-summary">{data.summary}</p>
      <div className="emotion-rhythm-grid">
        {weekdayHeaders.map((w) => (
          <span key={w} className="emotion-rhythm-wd">
            {w}
          </span>
        ))}
        {padded.map((d, i) =>
          d ? (
            <button
              key={d.date}
              type="button"
              className={`emotion-rhythm-day ${LEVEL_CLASS[d.level]}${d.date > today ? ' future' : ''}${
                d.date === selectedDate || selected === d.date ? ' selected' : ''
              }${diaries[d.date] ? ' has-diary' : ''}`}
              disabled={d.date > today}
              aria-pressed={d.date === selectedDate}
              title={`${d.date} · 分 ${d.score || '-'} · EWMA ${d.ewma || '-'} · ${d.sessions} 次${
                diaries[d.date] ? ' · 已写日记' : ''
              }${d.date > today ? ' · 未来日期' : ' · 点我记一笔'}`}
              onClick={() => {
                handleSelect(d.date);
                handlePick(d.date);
              }}
            >
              {Number(d.date.slice(-2))}
            </button>
          ) : (
            <div key={`pad-${i}`} className="emotion-rhythm-day mood-none empty" />
          )
        )}
      </div>

      {selectedDate && (
        <div className="emotion-rhythm-diary">
          <div className="emotion-rhythm-diary-head">
            <strong>{selectedDate} 的日记</strong>
            {selectedDay && selectedDay.sessions > 0 && (
              <span className="emotion-rhythm-diary-mood">
                当天情绪分 {selectedDay.score} · {selectedDay.sessions} 次咨询
              </span>
            )}
            <button
              type="button"
              className="emotion-rhythm-diary-close"
              onClick={() => setSelectedDate(null)}
            >
              收起
            </button>
          </div>
          <textarea
            className="emotion-rhythm-diary-input"
            rows={5}
            maxLength={MAX_DIARY_LEN}
            placeholder="今天发生了什么？此刻想留下什么？"
            aria-label={`${selectedDate} 的日记内容`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="emotion-rhythm-diary-actions">
            <span className="emotion-rhythm-diary-hint">
              只保存在你的记录里，不会进入咨询对话 · {draft.length}/{MAX_DIARY_LEN}
            </span>
            <button
              type="button"
              className="save-care-btn"
              disabled={saving || (!draft.trim() && !existingDiary)}
              onClick={() => void handleSave()}
            >
              {saving ? '保存中…' : existingDiary && !draft.trim() ? '删除' : '保存'}
            </button>
          </div>
          {error && <p className="session-feedback-error">{error}</p>}
        </div>
      )}

      <div className="emotion-rhythm-legend">
        <span className="mood-green">绿·良好</span>
        <span className="mood-yellow">黄·关注</span>
        <span className="mood-red">红·预警</span>
      </div>

      {selected && (
        <div className="rhythm-day-panel">
          <p className="rhythm-day-title">
            为 {Number(selected.slice(5, 7))} 月 {Number(selected.slice(-2))} 日记一笔
            <button type="button" className="rhythm-day-close" onClick={() => setSelected(null)}>
              收起
            </button>
          </p>
          <div className="bottle-mood-capsules" role="group" aria-label="心情">
            {MOOD_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                className={`bottle-mood-cap${mood === option ? ' active' : ''}`}
                onClick={() => setMood(option)}
              >
                {option}
              </button>
            ))}
          </div>
          <input
            type="text"
            className="rhythm-day-note"
            maxLength={60}
            placeholder="想记一句也可以（可选）"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            type="button"
            className="bottle-btn-primary rhythm-day-submit"
            disabled={busy || !mood}
            onClick={() => void handleSubmit()}
          >
            {busy ? '记录中…' : '记好这一天'}
          </button>
          {feedback && <p className="rhythm-day-feedback">{feedback}</p>}
        </div>
      )}

      {data.periodicDips.length > 0 && (
        <ul className="emotion-rhythm-dips">
          {data.periodicDips.map((d) => (
            <li key={d.label}>
              <strong>{d.label}</strong>
              <p>{d.description}</p>
              <em>{d.carePlan}</em>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
