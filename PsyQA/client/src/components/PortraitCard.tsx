import React, { useRef, useState } from 'react';
import {
  deleteStudentFactV2,
  MemoryCenterFact,
  MemoryCenterPortrait,
  muteStudentFact,
  recomputeStudentPortrait,
  supersedeStudentFact
} from '../api';
import { FactCorrectionEditor } from './FactSection';

const DIM_LABEL: Record<string, string> = {
  current_focus: '当前关注',
  support_preference: '支持偏好',
  recent_change: '近期变化',
  strengths: '优势资源'
};
const DIM_ORDER = ['current_focus', 'support_preference', 'recent_change', 'strengths'];

interface Props {
  userId: string;
  portrait: MemoryCenterPortrait | null;
  facts: MemoryCenterFact[];
  paused: boolean;
  onChanged: (message?: string) => void;
  onError: (message: string) => void;
}

/** M3 阶段画像卡：4 维度展示 + 证据溯源 + 「这不像我」纠正入口。 */
export const PortraitCard: React.FC<Props> = ({ userId, portrait, facts, paused, onChanged, onError }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [evidenceFor, setEvidenceFor] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState<string | null>(null);
  const [recomputing, setRecomputing] = useState(false);

  const recompute = async () => {
    setRecomputing(true);
    try {
      await recomputeStudentPortrait(userId);
      onChanged('画像已开始重新整理…');
    } catch {
      onError('重算暂时失败，请稍后重试。');
    } finally {
      setRecomputing(false);
    }
  };

  const focusBack = () => {
    onChanged();
    window.setTimeout(() => containerRef.current?.focus(), 350);
  };

  if (!portrait) {
    return (
      <div className="memory-empty">
        <strong>还没有阶段画像</strong>
        <p>{paused ? '已暂停新增写入，画像不会更新；已有记忆仍可查看。' : '聊过几轮、确认一些事实后，这里会整理出阶段性画像。'}</p>
      </div>
    );
  }

  const failed = portrait.status === 'failed';
  const recomputingNow = portrait.status === 'recomputing' || recomputing;

  return (
    <div className="portrait-card" ref={containerRef} tabIndex={-1} aria-label="阶段画像">
      <div className="memory-list-heading">
        <span className="memory-heading-dot" />
        <h3>阶段画像</h3>
        <em>v{portrait.version}</em>
        <small>由事实与事件整理 · 不是诊断</small>
        {!recomputingNow && (
          <button type="button" className="memory-inline-button" disabled={recomputingNow} onClick={() => void recompute()}>
            手动重算
          </button>
        )}
      </div>
      {failed && <p className="memory-center-notice">上次更新没有完成，下面保留的是上一版本内容，可以重试重算。</p>}
      <div className="memory-layer-cards">
        {DIM_ORDER.map((key) => {
          const dim = portrait.dimensions.find((d) => d.key === key);
          const dirty = portrait.dirtyDimensions.includes(key) || recomputingNow;
          const evidenceCount = dim?.derivedFrom?.length ?? 0;
          if (dirty && !failed) {
            return (
              <div key={key} className="memory-layer-card is-dirty portrait-skeleton" aria-busy="true">
                <small>{DIM_LABEL[key]} · 更新中</small>
                <p className="portrait-skeleton-line" />
                <p className="portrait-skeleton-line short" />
              </div>
            );
          }
          return (
            <div key={key} className="memory-layer-card">
              <small>{DIM_LABEL[key]}</small>
              <p>{dim?.summary ?? '暂未形成'}</p>
              {dim && (
                <div className="portrait-card-actions">
                  <span className="memory-center-caption">由 {evidenceCount} 条事实/事件整理</span>
                  {evidenceCount > 0 && (
                    <button type="button" className="memory-inline-button" onClick={() => setEvidenceFor(evidenceFor === key ? null : key)}>
                      {evidenceFor === key ? '收起依据' : '查看依据'}
                    </button>
                  )}
                  <button type="button" className="memory-inline-button" onClick={() => setCorrecting(correcting === key ? null : key)}>
                    这不像我
                  </button>
                </div>
              )}
              {(evidenceFor === key || correcting === key) && dim && (
                <ul className="portrait-evidence-list">
                  {dim.derivedFrom.map((ref) => {
                    const factId = ref.startsWith('fact:') ? ref.slice(5) : ref;
                    const fact = facts.find((f) => f.id === factId || `fact:${f.id}` === ref);
                    if (!fact) {
                      return <li key={ref} className="portrait-evidence-item"><span className="memory-center-caption">来源事件 · {ref.replace(/^event:/, '')}</span></li>;
                    }
                    return (
                      <li key={ref} className="portrait-evidence-item">
                        {correcting === key ? (
                          <FactEvidenceEditor
                            userId={userId}
                            fact={fact}
                            onDone={() => focusBack()}
                            onError={onError}
                          />
                        ) : (
                          <span>{fact.sensitivity === 'sensitive' ? '敏感内容已遮罩' : fact.statement}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/** 「这不像我」展开后，对单条事实提供替代纠正 / 静音 / 删除。 */
const FactEvidenceEditor: React.FC<{
  userId: string;
  fact: MemoryCenterFact;
  onDone: () => void;
  onError: (message: string) => void;
}> = ({ userId, fact, onDone, onError }) => {
  const [mode, setMode] = useState<'idle' | 'correct'>('idle');
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    try {
      await action();
      onDone();
    } catch {
      onError(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="portrait-fact-editor">
      <span className="portrait-fact-text">{fact.sensitivity === 'sensitive' ? '敏感内容已遮罩' : fact.statement}</span>
      {mode === 'correct' ? (
        <FactCorrectionEditor
          initial={fact.statement}
          busy={busy}
          onCancel={() => setMode('idle')}
          onSubmit={(text) => void run(() => supersedeStudentFact(userId, fact.id, { fact: text, category: fact.category }), '替代纠正失败，请重试。')}
        />
      ) : (
        <span className="portrait-fact-actions">
          <button type="button" className="memory-inline-button" disabled={busy} onClick={() => setMode('correct')}>替代纠正</button>
          <button type="button" className="memory-inline-button" disabled={busy}
            onClick={() => void run(() => muteStudentFact(userId, fact.id), '静音失败，请重试。')}>静音（不参与回答）</button>
          <button type="button" className="memory-inline-button" disabled={busy}
            onClick={() => void run(() => deleteStudentFactV2(userId, fact.id), '删除失败，请重试。')}>删除</button>
        </span>
      )}
    </span>
  );
};
