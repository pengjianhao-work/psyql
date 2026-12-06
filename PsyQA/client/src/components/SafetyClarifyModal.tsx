import React from 'react';

interface Props {
  hotline?: string;
  onStaySafe: () => void;
  onNeedMore: () => void;
}

/** 灰区澄清弹窗：情绪信号落在灰区（medium）时温和确认，不打断、不丢草稿。 */
export const SafetyClarifyModal: React.FC<Props> = ({ hotline = '400-161-9995', onStaySafe, onNeedMore }) => {
  const digits = hotline.replace(/\D/g, '') || '4001619995';
  return (
    <div className="safety-clarify-mask" role="alertdialog" aria-labelledby="safety-clarify-title">
      <div className="safety-clarify-card">
        <div className="safety-clarify-art" aria-hidden="true">
          <svg viewBox="0 0 120 90" width="96" height="72">
            <ellipse cx="60" cy="78" rx="34" ry="9" fill="rgba(126,163,140,0.25)" />
            <path d="M38 62 Q34 44 48 38 Q44 28 56 26 Q54 16 66 18 Q74 10 80 20 Q92 18 88 30 Q98 34 90 44 Q96 54 84 58 Q86 68 72 66 Q66 74 56 68 Q44 72 38 62 Z"
              fill="rgba(126,163,140,0.35)" stroke="#7ea38c" strokeWidth="1.5" />
            <circle cx="60" cy="44" r="14" fill="rgba(212,164,76,0.3)" />
            <path d="M52 44 q8 -10 16 0" stroke="#d4a44c" strokeWidth="2" fill="none" strokeLinecap="round" />
          </svg>
        </div>
        <h3 id="safety-clarify-title">AI 助手提示</h3>
        <p className="safety-clarify-text">
          刚才的对话里，系统识别到你可能正经历一些比较重的感受。我们不会打断你——草稿和记录都会保留。
          只想确认一下：你现在是安全的吗？
        </p>
        <div className="safety-clarify-tips">
          <p className="safety-clarify-tips-title">安全自查建议</p>
          <a className="safety-clarify-tip" href={`tel:${digits}`}>
            <span className="tip-icon">📞</span> 拨打心理援助热线 {hotline}
          </a>
          <div className="safety-clarify-tip">
            <span className="tip-icon">🧑‍🏫</span> 联系你的辅导员或信任的人说说
          </div>
          <div className="safety-clarify-tip">
            <span className="tip-icon">🌿</span> 做一次 3 分钟呼吸练习，先稳住当下
          </div>
        </div>
        <div className="safety-clarify-actions">
          <button type="button" className="safety-clarify-btn-secondary" onClick={onStaySafe}>
            不需要，我感觉还好
          </button>
          <button type="button" className="safety-clarify-btn-primary" onClick={onNeedMore}>
            我需要更多帮助
          </button>
        </div>
      </div>
    </div>
  );
};
