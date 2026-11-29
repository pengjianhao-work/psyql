import React, { useEffect, useMemo, useState } from 'react';
import { fetchEmotionWheel, type LoopEmotionWheel } from '../api/loop';

export type WheelQuadrant = 'high_energy_pleasant' | 'high_energy_unpleasant' | 'low_energy_pleasant' | 'low_energy_unpleasant';

/** 与 server emotionWheel.ts v1 一致的离线兜底词表：接口不可用时仍可选词（版本标 fallback） */
const FALLBACK_QUADRANTS: Record<WheelQuadrant, string[]> = {
  high_energy_pleasant: ['兴奋', '充满活力', '期待', '振奋', '开心', '有干劲'],
  high_energy_unpleasant: ['焦虑', '烦躁', '紧绷', '慌乱', '压力大', '易怒'],
  low_energy_pleasant: ['平静', '放松', '满足', '踏实', '安心', '惬意'],
  low_energy_unpleasant: ['疲惫', '低落', '沮丧', '无力', '空虚', '闷闷不乐']
};

const QUADRANT_LABEL: Record<WheelQuadrant, string> = {
  high_energy_pleasant: '高能量 · 愉快',
  high_energy_unpleasant: '高能量 · 不愉快',
  low_energy_pleasant: '低能量 · 愉快',
  low_energy_unpleasant: '低能量 · 不愉快'
};

const QUADRANT_ORDER: WheelQuadrant[] = [
  'high_energy_pleasant',
  'high_energy_unpleasant',
  'low_energy_pleasant',
  'low_energy_unpleasant'
];

const isPleasant = (q: WheelQuadrant) => q.endsWith('_pleasant');

/**
 * 由选词推导 valence（-2..2）：愉快词 +1、不愉快词 -1，求和后夹取。
 * 只是情绪觉察的自评方向指示，不是评分或诊断。
 */
export function deriveValence(words: string[], quadrants: Record<WheelQuadrant, string[]>): number | null {
  if (!words.length) return null;
  let sum = 0;
  for (const w of words) {
    for (const q of QUADRANT_ORDER) {
      if ((quadrants[q] ?? []).includes(w)) {
        sum += isPleasant(q) ? 1 : -1;
        break;
      }
    }
  }
  return Math.min(2, Math.max(-2, sum));
}

interface EmotionWheelProps {
  selected: string[];
  onChange: (words: string[], valence: number | null, wheelVersion: string | null) => void;
  disabled?: boolean;
  max?: number;
}

export const EmotionWheel: React.FC<EmotionWheelProps> = ({ selected, onChange, disabled, max = 3 }) => {
  const [wheel, setWheel] = useState<LoopEmotionWheel | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchEmotionWheel()
      .then((w) => {
        if (!cancelled) setWheel(w);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const quadrants = useMemo(
    () => (wheel?.quadrants as Record<WheelQuadrant, string[]> | undefined) ?? FALLBACK_QUADRANTS,
    [wheel]
  );
  const version = wheel?.version ?? 'fallback';

  const toggle = (word: string) => {
    if (disabled) return;
    const has = selected.includes(word);
    let next: string[];
    if (has) {
      next = selected.filter((w) => w !== word);
    } else {
      if (selected.length >= max) return;
      next = [...selected, word];
    }
    onChange(next, deriveValence(next, quadrants), version);
  };

  return (
    <div className="loop-wheel">
      <div className="loop-wheel-head">
        <span className="loop-wheel-title">现在的感觉最接近哪些词？（最多 {max} 个，可不选）</span>
        {selected.length > 0 && <span className="loop-wheel-count">已选 {selected.length}/{max}</span>}
      </div>
      <div className="loop-wheel-grid">
        {QUADRANT_ORDER.map((q) => (
          <div key={q} className={`loop-wheel-quadrant q-${q}`}>
            <div className="loop-wheel-quadrant-label">{QUADRANT_LABEL[q]}</div>
            <div className="loop-wheel-words">
              {(quadrants[q] ?? []).map((w) => {
                const active = selected.includes(w);
                const capped = !active && selected.length >= max;
                return (
                  <button
                    key={w}
                    type="button"
                    className={`loop-wheel-word${active ? ' active' : ''}`}
                    disabled={disabled || capped}
                    aria-pressed={active}
                    onClick={() => toggle(w)}
                  >
                    {w}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {loadFailed && <p className="loop-wheel-disclaimer">情绪词库暂时使用内置版本，不影响本次选择。</p>}
      <p className="loop-wheel-disclaimer">这些是情绪觉察词，帮助留意状态，不是量表评估或诊断。</p>
    </div>
  );
};
