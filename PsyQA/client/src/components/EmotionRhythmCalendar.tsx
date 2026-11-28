import React, { useCallback, useEffect, useState } from 'react';
import { fetchEmotionRhythm, EmotionRhythmPayload, submitMoodCheckin } from '../api';
import { MOOD_OPTIONS } from './MoodCheckinCard';

const LEVEL_CLASS: Record<string, string> = {
  green: 'mood-green',
  yellow: 'mood-yellow',
  red: 'mood-red',
  none: 'mood-none'
};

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
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) return <p className="muted">加载情绪节律…</p>;
  if (!data) return <p className="muted">暂无节律数据</p>;

  const weekdayHeaders = ['日', '一', '二', '三', '四', '五', '六'];
  const firstWd = new Date(`${data.month}-01`).getDay();
  const padded = [...Array(firstWd).fill(null), ...data.days];
  const today = todayStr();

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
              className={`emotion-rhythm-day ${LEVEL_CLASS[d.level]}${d.date > today ? ' future' : ''}${selected === d.date ? ' selected' : ''}`}
              title={d.date > today ? '未来的日子还不能记' : `${d.date} · 点我为这一天记一笔`}
              onClick={() => handlePick(d.date)}
            >
              {Number(d.date.slice(-2))}
            </button>
          ) : (
            <div key={`pad-${i}`} className="emotion-rhythm-day mood-none empty" />
          )
        )}
      </div>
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
