import React, { useCallback, useEffect, useState } from 'react';
import {
  BottleThrowResult,
  fetchBottlePlaza,
  fetchBottleResponses,
  getErrorMessage,
  PlazaBottle,
  respondToBottle,
  throwBottle
} from '../api';
import { MOOD_OPTIONS } from './MoodCheckinCard';
import { BottleArt } from './BottleArt';

interface DriftBottlePanelProps {
  userId: string;
  /** 扔瓶成功后通知父级刷新「我投递过的瓶子」 */
  onThrown?: () => void;
}

/**
 * 心情互助广场：瀑布流瓶卡墙。
 * - 回应走与扔瓶同级的安全管线；被拦截时展示温和照护卡片而非错误
 * - 扔瓶器默认收起，中央「我也要投递一个瓶子」展开
 */
export const DriftBottlePanel: React.FC<DriftBottlePanelProps> = ({ userId, onThrown }) => {
  const [bottles, setBottles] = useState<PlazaBottle[]>([]);
  const [loading, setLoading] = useState(true);
  const [composerOpen, setComposerOpen] = useState(false);
  const [body, setBody] = useState('');
  const [moodTag, setMoodTag] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [care, setCare] = useState<{ message: string; hotline: string } | null>(null);
  // 回应展开状态：bottleId -> { responses, draft, busy }
  const [openId, setOpenId] = useState<number | null>(null);
  const [responses, setResponses] = useState<Record<number, { body: string; created_at: string }[]>>({});
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [respondBusy, setRespondBusy] = useState<number | null>(null);

  const loadPlaza = useCallback(() => {
    setLoading(true);
    fetchBottlePlaza(userId)
      .then(setBottles)
      .catch(() => setBottles([]))
      .finally(() => setLoading(false));
  }, [userId]);

  useEffect(() => {
    loadPlaza();
  }, [loadPlaza]);

  const handleThrow = async () => {
    const trimmed = body.trim();
    if (!trimmed) return;
    setBusy(true);
    setNotice(null);
    setCare(null);
    try {
      const res: BottleThrowResult = await throwBottle(userId, {
        body: trimmed,
        moodTag: moodTag || null
      });
      if (res.ok && res.intercepted && res.care) {
        setCare(res.care);
      } else if (res.ok) {
        setNotice('瓶子已经丢进海里了，愿它遇见温柔的人。');
        setComposerOpen(false);
        onThrown?.();
      } else if (res.reason === 'rate_limited') {
        setNotice('今天的瓶子已经扔满啦，明天再来吧。');
      } else if (res.reason === 'contact_info') {
        setNotice('瓶子里好像有联系方式或链接，匿名之海不接受这些哦。');
      }
      if (res.ok && !res.intercepted) {
        setBody('');
        setMoodTag('');
      } else if (res.ok && res.intercepted) {
        setBody('');
      }
    } catch (e) {
      setNotice(getErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleResponses = async (bottleId: number) => {
    if (openId === bottleId) {
      setOpenId(null);
      return;
    }
    setOpenId(bottleId);
    if (!responses[bottleId]) {
      try {
        const list = await fetchBottleResponses(userId, bottleId);
        setResponses((prev) => ({ ...prev, [bottleId]: list }));
      } catch {
        setResponses((prev) => ({ ...prev, [bottleId]: [] }));
      }
    }
  };

  const handleRespond = async (bottleId: number) => {
    const text = (drafts[bottleId] || '').trim();
    if (!text) return;
    setRespondBusy(bottleId);
    setNotice(null);
    setCare(null);
    try {
      const res = await respondToBottle(userId, bottleId, text);
      if (res.ok && res.intercepted && res.care) {
        setCare(res.care);
      } else if (res.ok) {
        setDrafts((prev) => ({ ...prev, [bottleId]: '' }));
        setBottles((prev) =>
          prev.map((b) => (b.id === bottleId ? { ...b, response_count: res.intercepted ? b.response_count : res.responseCount } : b))
        );
        const list = await fetchBottleResponses(userId, bottleId);
        setResponses((prev) => ({ ...prev, [bottleId]: list }));
      } else if (res.reason === 'rate_limited') {
        setNotice('今天送出的暖意已经够多啦，把海风留给明天吧。');
      } else if (res.reason === 'contact_info') {
        setNotice('回应里好像有联系方式或链接，匿名之海不接受这些哦。');
      } else {
        setNotice('这只瓶子已经漂远了。');
      }
    } catch (e) {
      setNotice(getErrorMessage(e));
    } finally {
      setRespondBusy(null);
    }
  };

  return (
    <div className="plaza">
      <div className="plaza-head">
        <h2 className="plaza-title">心情互助广场</h2>
        <p className="plaza-sub">陌生人写下的心事在海里漂流，拾起一只，也可以留一句温暖的话。</p>
      </div>

      {care && (
        <div className="bottle-care">
          <p className="bottle-care-message">{care.message}</p>
          <p className="bottle-care-hotline">{care.hotline}</p>
        </div>
      )}
      {notice && <p className="bottle-note">{notice}</p>}

      {composerOpen ? (
        <div className="plaza-composer">
          <textarea
            className="bottle-body-input"
            rows={3}
            maxLength={500}
            placeholder="写一句想丢进海里的话（5–500 字，保持匿名哦）…"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <div className="bottle-mood-capsules" role="group" aria-label="心情（可选）">
            {MOOD_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                className={`bottle-mood-cap${moodTag === option ? ' active' : ''}`}
                onClick={() => setMoodTag(moodTag === option ? '' : option)}
              >
                {option}
              </button>
            ))}
          </div>
          <div className="bottle-btn-row">
            <button
              type="button"
              className="bottle-btn-primary"
              disabled={busy || body.trim().length < 5}
              onClick={() => void handleThrow()}
            >
              {busy ? '扔出中…' : '丢进海里'}
            </button>
            <button type="button" className="bottle-btn-secondary" onClick={() => setComposerOpen(false)}>
              先不扔了
            </button>
          </div>
        </div>
      ) : (
        <div className="plaza-cta-row">
          <button type="button" className="plaza-cta" onClick={() => setComposerOpen(true)}>
            我也要投递一个瓶子
          </button>
        </div>
      )}

      {loading && <p className="bottle-history-empty">海风正在赶来…</p>}
      {!loading && bottles.length === 0 && (
        <p className="bottle-history-empty">海上还没有瓶子，做第一个把心事丢进海里的人吧。</p>
      )}

      <div className="plaza-wall">
        {bottles.map((b) => (
          <article key={b.id} className="plaza-card">
            <div className="plaza-card-art">
              <BottleArt seed={b.id} />
            </div>
            <p className="plaza-card-body">{b.body.length > 80 ? `${b.body.slice(0, 80)}…` : b.body}</p>
            {b.mood_tag && <span className="group-tag plaza-card-mood">{b.mood_tag}</span>}
            <div className="plaza-card-foot">
              <button
                type="button"
                className="plaza-respond-btn"
                onClick={() => void toggleResponses(b.id)}
              >
                我也想回应
              </button>
              <span className="plaza-count">{b.response_count} 个回应</span>
            </div>
            {openId === b.id && (
              <div className="plaza-responses">
                <div className="bottle-temperature" aria-hidden="true">
                  <span className="bottle-temp-label">情绪温度</span>
                  <div className="bottle-temp-track">
                    <div className="bottle-temp-fill" />
                  </div>
                  <span className="bottle-temp-hint">如果这个瓶子让你想起自己的难受，回到「对话」和我们说说，不用一个人扛。</span>
                </div>
                {(responses[b.id] ?? []).map((r, i) => (
                  <p key={i} className="plaza-response-item">{r.body}</p>
                ))}
                <div className="plaza-respond-form">
                  <textarea
                    rows={2}
                    maxLength={300}
                    placeholder="留一句温暖的话（匿名）…"
                    value={drafts[b.id] ?? ''}
                    onChange={(e) => setDrafts((prev) => ({ ...prev, [b.id]: e.target.value }))}
                  />
                  <button
                    type="button"
                    className="bottle-btn-primary plaza-send"
                    disabled={respondBusy === b.id || (drafts[b.id] ?? '').trim().length < 2}
                    onClick={() => void handleRespond(b.id)}
                  >
                    {respondBusy === b.id ? '送出中…' : '送出'}
                  </button>
                </div>
              </div>
            )}
          </article>
        ))}
      </div>
    </div>
  );
};
