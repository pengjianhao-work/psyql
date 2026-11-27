import React from 'react';

/**
 * 全局水彩植物背景：叶片素材提取自设计目标稿（左上角为左右镜像变体），
 * multiply 混合 + 边缘羽化融入页面底色，z-index -1 沉到内容之下。
 */
const BotanicalBackdrop: React.FC = () => (
  <div className="botanical-backdrop" aria-hidden="true">
    <img className="bb-leaf bb-tl" src="/assets/botanical/leaf-tl.webp" alt="" />
    <img className="bb-leaf bb-tr" src="/assets/botanical/leaf-tr.webp" alt="" />
    <img className="bb-leaf bb-bl" src="/assets/botanical/leaf-bl.webp" alt="" />
    <img className="bb-leaf bb-br" src="/assets/botanical/leaf-br.webp" alt="" />
  </div>
);

export default BotanicalBackdrop;
