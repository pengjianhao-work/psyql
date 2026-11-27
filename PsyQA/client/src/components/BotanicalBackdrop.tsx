import React from 'react';

interface Pt {
  x: number;
  y: number;
}

// 二次贝塞尔取点
const qPoint = (p0: Pt, p1: Pt, p2: Pt, t: number): Pt => {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y
  };
};

// 沿茎干曲线布置成对叶片的尤加利枝
const EucalyptusBranch: React.FC<{
  p0: Pt;
  p1: Pt;
  p2: Pt;
  pairs: number;
  leafSize: number;
  flip?: boolean;
}> = ({ p0, p1, p2, pairs, leafSize, flip }) => {
  const leaves: React.ReactNode[] = [];
  for (let i = 0; i < pairs; i++) {
    const t = 0.18 + (0.78 * i) / Math.max(pairs - 1, 1);
    const pos = qPoint(p0, p1, p2, t);
    const ahead = qPoint(p0, p1, p2, Math.min(t + 0.02, 1));
    const angle = (Math.atan2(ahead.y - pos.y, ahead.x - pos.x) * 180) / Math.PI;
    const size = leafSize * (1 - t * 0.45);
    const spread = size * 1.15;
    const dir = flip ? -1 : 1;
    leaves.push(
      <ellipse
        key={`l${i}`}
        cx={pos.x}
        cy={pos.y}
        rx={size}
        ry={size * 0.62}
        transform={`rotate(${angle + 52 * dir} ${pos.x} ${pos.y}) translate(${spread * dir} 0)`}
        className="botanical-leaf"
      />,
      <ellipse
        key={`r${i}`}
        cx={pos.x}
        cy={pos.y}
        rx={size}
        ry={size * 0.62}
        transform={`rotate(${angle - 52 * dir} ${pos.x} ${pos.y}) translate(${-spread * dir} 0)`}
        className="botanical-leaf"
      />
    );
  }
  return (
    <g>
      <path
        d={`M ${p0.x} ${p0.y} Q ${p1.x} ${p1.y} ${p2.x} ${p2.y}`}
        className="botanical-stem"
      />
      {leaves}
    </g>
  );
};

// 几根草叶，原点在草丛根部
const GrassTuft: React.FC<{ x: number; y: number; scale?: number }> = ({ x, y, scale = 1 }) => (
  <g transform={`translate(${x} ${y}) scale(${scale})`}>
    <path d="M 0 0 Q -6 -34 -18 -52" className="botanical-stem" />
    <path d="M 0 0 Q 2 -38 -4 -66" className="botanical-stem" />
    <path d="M 0 0 Q 10 -30 22 -46" className="botanical-stem" />
    <path d="M 0 0 Q -14 -22 -30 -30" className="botanical-stem botanical-stem-thin" />
    <path d="M 0 0 Q 16 -20 30 -26" className="botanical-stem botanical-stem-thin" />
  </g>
);

/**
 * 全局植物线条背景：手写 SVG 线稿，四角锚定不随视口裁切，
 * 不抢内容、不遮文字，用令牌色低透明度衬托疗愈感。
 */
const BotanicalBackdrop: React.FC = () => (
  <div className="botanical-backdrop" aria-hidden="true">
    {/* 左上垂下的枝条 */}
    <svg className="bb-tl" viewBox="0 0 200 320" width="200" height="320">
      <EucalyptusBranch
        p0={{ x: 96, y: -10 }}
        p1={{ x: 128, y: 130 }}
        p2={{ x: 78, y: 300 }}
        pairs={6}
        leafSize={16}
      />
    </svg>
    {/* 右下升起的大枝 */}
    <svg className="bb-br" viewBox="0 0 220 400" width="220" height="400">
      <EucalyptusBranch
        p0={{ x: 110, y: 410 }}
        p1={{ x: 84, y: 260 }}
        p2={{ x: 138, y: 60 }}
        pairs={7}
        leafSize={19}
        flip
      />
    </svg>
    {/* 右上角小枝点缀 */}
    <svg className="bb-tr" viewBox="0 0 180 150" width="180" height="150">
      <EucalyptusBranch
        p0={{ x: 176, y: 8 }}
        p1={{ x: 120, y: 46 }}
        p2={{ x: 52, y: 118 }}
        pairs={4}
        leafSize={11}
      />
    </svg>
    {/* 左下角草丛 */}
    <svg className="bb-bl" viewBox="0 0 150 120" width="150" height="120">
      <GrassTuft x={52} y={118} scale={1.5} />
      <GrassTuft x={96} y={120} scale={1.05} />
    </svg>
  </div>
);

export default BotanicalBackdrop;
