import React, { useEffect, useRef, useState } from 'react';

interface Props {
  title: string;
  onFinish: (elapsedSec: number) => void;
  onClose: () => void;
}

const INHALE_SEC = 4;
const EXHALE_SEC = 6;
const SESSION_SEC = 5 * 60;

/** 3-8 分钟呼吸稳定训练：吸气 4 秒 / 呼气 6 秒循环，跟随缩放圆节律。 */
export const BreathingTrainingModal: React.FC<Props> = ({ title, onFinish, onClose }) => {
  const [running, setRunning] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const [phase, setPhase] = useState<'inhale' | 'exhale'>('inhale');
  const [phaseSec, setPhaseSec] = useState(0);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!running) return;
    timerRef.current = window.setInterval(() => {
      setElapsed((e) => e + 1);
      setPhaseSec((s) => {
        const limit = phase === 'inhale' ? INHALE_SEC : EXHALE_SEC;
        if (s + 1 >= limit) {
          setPhase(phase === 'inhale' ? 'exhale' : 'inhale');
          return 0;
        }
        return s + 1;
      });
    }, 1000);
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, [running, phase]);

  const mm = Math.floor(elapsed / 60);
  const ss = String(elapsed % 60).padStart(2, '0');
  const remain = Math.max(0, SESSION_SEC - elapsed);
  const rmm = Math.floor(remain / 60);
  const rss = String(remain % 60).padStart(2, '0');
  const phaseLimit = phase === 'inhale' ? INHALE_SEC : EXHALE_SEC;
  const phasePct = Math.min(100, (phaseSec / phaseLimit) * 100);

  return (
    <div className="breathing-mask" role="dialog" aria-label="呼吸训练">
      <div className="breathing-card">
        <p className="breathing-subtitle">3-8 分钟短期心理训练 · {title}</p>
        <div className={`breathing-orb ${phase}${running ? '' : ' paused'}`} aria-hidden="true">
          <div className="breathing-orb-inner" />
        </div>
        <p className="breathing-guide">{running ? (phase === 'inhale' ? '跟随指引，深深吸气…' : '慢慢呼出，放松下来…') : '已暂停'}</p>
        <div className="breathing-bars">
          <div className="breathing-bar-row">
            <span>吸气（{INHALE_SEC}秒）</span>
            <div className="breathing-bar-track">
              <div className="breathing-bar-fill inhale" style={{ width: phase === 'inhale' ? `${phasePct}%` : '100%' }} />
            </div>
          </div>
          <div className="breathing-bar-row">
            <span>呼气（{EXHALE_SEC}秒）</span>
            <div className="breathing-bar-track">
              <div className="breathing-bar-fill exhale" style={{ width: phase === 'exhale' ? `${phasePct}%` : '0%' }} />
            </div>
          </div>
        </div>
        <p className="breathing-meta">
          本次训练：{mm}:{ss} · 建议时长 5 分钟{remain > 0 ? `（剩余 ${rmm}:${rss}）` : '（已达成）'}
        </p>
        <div className="breathing-actions">
          <button type="button" className="safety-clarify-btn-secondary" onClick={() => setRunning((r) => !r)}>
            {running ? '暂停训练' : '继续训练'}
          </button>
          <button type="button" className="safety-clarify-btn-primary" onClick={() => onFinish(elapsed)}>
            结束训练并记录
          </button>
        </div>
        <button type="button" className="breathing-close" onClick={onClose} aria-label="关闭">
          ×
        </button>
      </div>
    </div>
  );
};
