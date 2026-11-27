import React from 'react';

/**
 * 手绘水彩风瓶子插画：四个变体按瓶子 id 哈希分配。
 * 软木塞 + 斜置玻璃瓶 + 柔和渐变色液体，个别瓶内插枝叶。
 * 纯 SVG 无素材依赖，低透明度叠色模拟水彩晕染。
 */

interface BottleArtProps {
  seed: number;
}

const LIQUIDS = [
  { a: '#a8c5b2', b: '#7ba896' },   // 鼠尾草
  { a: '#e8c9a8', b: '#d9a06c' },   // 琥珀
  { a: '#a9c4ce', b: '#7ba7bc' },   // 海蓝
  { a: '#ece4d0', b: '#d4c8a8' }    // 米白
];

export const BottleArt: React.FC<BottleArtProps> = ({ seed }) => {
  const variant = Math.abs(seed) % 4;
  const liquid = LIQUIDS[variant];
  const tilt = variant % 2 === 0 ? -14 : 12;
  const gid = `bl-${variant}`;
  return (
    <svg viewBox="0 0 120 130" className="bottle-art" aria-hidden="true">
      <defs>
        <radialGradient id={`${gid}-glass`} cx="42%" cy="38%" r="72%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.85" />
          <stop offset="55%" stopColor="#e8f0ea" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#c9dcd0" stopOpacity="0.3" />
        </radialGradient>
        <linearGradient id={`${gid}-liq`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={liquid.a} stopOpacity="0.75" />
          <stop offset="100%" stopColor={liquid.b} stopOpacity="0.9" />
        </linearGradient>
      </defs>
      <g transform={`rotate(${tilt} 60 68)`}>
        {/* 瓶身 */}
        <path
          d="M52 18 h16 v10 c10 6 16 18 16 32 v44 c0 10 -8 18 -18 18 h-12 c-10 0 -18 -8 -18 -18 v-44 c0 -14 6 -26 16 -32 z"
          fill={`url(#${gid}-glass)`}
          stroke="#8fae9c"
          strokeOpacity="0.55"
          strokeWidth="1.6"
        />
        {/* 液体：液面略斜，水彩感 */}
        <path
          d={variant === 3
            ? 'M38 84 q11 -7 22 -2 q11 5 22 -1 v23 c0 10 -8 18 -18 18 h-12 c-10 0 -18 -8 -18 -18 z'
            : 'M37 78 q12 -8 23 -2 q11 6 23 -1 v29 c0 10 -8 18 -18 18 h-12 c-10 0 -18 -8 -18 -18 z'}
          fill={`url(#${gid}-liq)`}
        />
        {/* 瓶内小枝叶（变体 2/3） */}
        {variant >= 2 && (
          <g stroke="#5d8870" strokeWidth="1.3" strokeLinecap="round" fill="none" opacity="0.75">
            <path d="M58 100 q-2 -14 4 -24" />
            <path d="M62 84 q6 -2 8 -7" />
            <path d="M60 90 q-6 -1 -9 -6" />
          </g>
        )}
        {/* 软木塞 */}
        <rect x="51" y="8" width="18" height="14" rx="3" fill="#c9a57a" stroke="#a9855c" strokeWidth="1" opacity="0.95" />
        {/* 高光 */}
        <path d="M46 40 q-4 14 -2 30" stroke="#ffffff" strokeWidth="3" strokeLinecap="round" fill="none" opacity="0.5" />
      </g>
    </svg>
  );
};
