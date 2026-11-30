# 三层记忆、个人记忆册与 LLM Wiki 工程落地

> 版本：v0.1（工程落地稿）  
> 日期：2026-11-29  
> 范围：学生端记忆与知识中心、L1/L2/L3、个人记忆册、公共 LLM Wiki、真实 citation  
> 原则：先契约、后接口、再前端；个人记忆册是 L2 投影，不是新的事实源

---

## 0. 结论先行

### 0.1 目标架构

```text
个人记忆轴
L1 原始对话
  ↓ 抽取 + 用户确认
L2 事实 + 事件（canonical）
  ├→ L3 阶段画像（派生）
  └→ 个人记忆册（时间线 / 主题页，投影）

公共知识轴
来源 → 审核 → 公共 LLM Wiki → 发布版本 → 检索 chunks

回答时汇合：
安全预检 → 当前问题 → L1 最近 → L2 事实/事件 → L3 维度 → 公共 Wiki chunks → 回答 + citations
```

### 0.2 关键决策

1. L2Event 是 L2 canonical 记录，不是投影；时间线/主题页才是投影。
2. 主题页的展示摘要不进入 prompt，不充当事实。
3. L2 删除不能整份清空 L3；按 derivedFrom 精确标记脏维度。
4. 回答 citation 必须真实持久化；不用 UI 预览冒充引用。
5. 公共 Wiki 与个人记忆零写入关系。
6. 先做 L2/L3 契约与级联，再做中心 UI，最后做 citation 与个人记忆册。

### 0.3 本期不做

- 全国公共模式、语音优先、同侪社群；
- 临床量表/诊断；
- 教师端个人记忆；
- 自动把个人对话发布成公共 Wiki；
- 星图作为默认首页。

---

## 1. 现状与差距

### 1.1 已有资产

后端：

- memoryCenterController.ts：记忆中心 API
- memoryGovernanceService.ts：投影、reveal、mutate、ensureDerivedMemory
- memoryControlStore.ts：revision、pause、audit、cleanup
- userFactService.ts：L2 事实
- userAgentStore.ts：L3 画像/人设
- wikiStore.ts：wiki_documents 与发布缓存
- answerOrchestrator.ts：回答编排

前端：

- MemoryKnowledgeCenter.tsx：中心壳
- MemoryDetailDrawer.tsx：事实详情/纠正
- MemoryWikiDrawer.tsx：Wiki 阅读
- MemoryStarGraph.tsx / MemoryGraphPanel.tsx：星图
- MemoryCitationPreview.tsx：citation 预览（演示）
- AgentProfileCard.tsx：人设 + L3/L2/L1 混排
- StudentApp.tsx：入口挂载

### 1.2 必须修的差距

| 差距 | 现状 | 影响 |
|---|---|---|
| API 扁平 | memories 只有 dialog/fact，无 L1/L2/L3/event 分层 | 前端无法按层展示 |
| 全量遮罩 | 所有项 sensitivity=sensitive | 39 条记忆全同质，透明变成高摩擦 |
| L3 过度重置 | 任一记忆变更即清空情绪时间线/干预/月报 | 删一条像整体失忆 |
| 假引用 | 预览浮层明确不是真实引用 | 不能支撑“本次参考来源” |
| Wiki 无版本 | wiki_documents 就地 upsert | 历史引用无法定位版本 |
| Wiki 来源混杂 | 论坛问答标为参考来源 | 权威性与合规风险 |
| 入口重复 | AgentProfileCard + 知识阅读 + 中心 | 用户不知道去哪 |
| 星图默认 | 桌面默认 3D | 认知负担高、信息价值低 |

---

## 2. 数据契约

### 2.1 L1 对话记忆

沿用 user_dialog_vectors / dialogs，不新增存储。

前端只读投影：

```ts
interface L1SessionView {
  sessionId: string;
  date: string;
  messageCount: number;
  themes: string[];
  linkedFactCount: number;
  linkedEventCount: number;
}
```

规则：

- 不在列表返回原文；
- 查看来源时按需拉取；
- 删除会话触发 L2/L3 级联。

### 2.2 L2 事实

在 user_facts 上扩展：

```sql
ALTER TABLE user_facts ADD COLUMN source_refs_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE user_facts ADD COLUMN valid_from TEXT;
ALTER TABLE user_facts ADD COLUMN valid_to TEXT;
ALTER TABLE user_facts ADD COLUMN superseded_by TEXT;
ALTER TABLE user_facts ADD COLUMN sensitivity TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE user_facts ADD COLUMN author TEXT NOT NULL DEFAULT 'system';
ALTER TABLE user_facts ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
```

状态：

```text
pending_confirm -> active -> muted / superseded / deleted
active -> superseded（被新事实替代）
任意 -> deleted（用户明确删除）
active -> expired（valid_to 到期）
```

规则：

- superseded 保留可追溯，但不进入 prompt；
- deleted 必须清除内容并停止检索；
- 全局暂停在 user_memory_control，不放在每条 fact 上；
- 用户删除时不能只用 superseded 冒充删除。

### 2.3 L2 事件（新增）

```sql
CREATE TABLE IF NOT EXISTS user_memory_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  start_date TEXT,
  end_date TEXT,
  time_precision TEXT NOT NULL CHECK(time_precision IN ('day','month','season','unknown')),
  themes_json TEXT NOT NULL DEFAULT '[]',
  people_json TEXT NOT NULL DEFAULT '[]',
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK(status IN ('draft','confirmed','hidden','orphaned','deleted')),
  author TEXT NOT NULL DEFAULT 'system',
  sensitivity TEXT NOT NULL DEFAULT 'normal',
  included_in_answer INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_memory_events_user ON user_memory_events(user_id, status);
```

规则：

- draft/hidden/orphaned/deleted 不进入 L3 和回答；
- confirmed + included_in_answer=1 才可用；
- 敏感事件默认不自动进入 prompt；
- 不编造日期，unknown 显示“近期/未注明”。

### 2.4 主题页（投影，新增）

```sql
CREATE TABLE IF NOT EXISTS user_memory_theme_pages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('theme','person','period')),
  status TEXT NOT NULL CHECK(status IN ('draft','confirmed','hidden')),
  display_summary TEXT NOT NULL DEFAULT '',
  event_refs_json TEXT NOT NULL DEFAULT '[]',
  fact_refs_json TEXT NOT NULL DEFAULT '[]',
  sensitivity TEXT NOT NULL DEFAULT 'normal',
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

规则：

- display_summary 只展示，不作为事实证据；
- 主题页不单独进入 prompt；
- 删除主题页不删除事件/事实；
- 主题页编辑若产生新事实，必须显式“添加为事实”，走 L2 确认。

### 2.5 L3 阶段画像

新增结构化画像表，保留 user_agent_profile 的人设字段：

```sql
CREATE TABLE IF NOT EXISTS user_memory_portraits (
  user_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('ready','dirty','recomputing','failed')),
  trigger_reason TEXT,
  dirty_dimensions_json TEXT NOT NULL DEFAULT '[]',
  dimensions_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
```

维度：

```ts
type PortraitDimension = {
  key: 'current_focus' | 'support_preference' | 'recent_change' | 'strengths';
  summary: string;
  derivedFrom: string[];   // L2 fact/event ids
  confidence: number;
  updatedAt: string;
};
```

规则：

- L3 只从 L2 的 active fact / confirmed event 派生；
- 不读主题页摘要；
- 删除/修改 L2 只标记 derivedFrom 命中的维度；
- dirty 维度不进入 prompt；
- 生成失败保留旧版本但标记 failed，不假装 ready。

### 2.6 公共 Wiki

保留 wiki_documents 作为当前页，新增版本表：

```sql
CREATE TABLE IF NOT EXISTS wiki_page_versions (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  summary TEXT NOT NULL,
  sections_json TEXT NOT NULL,
  related_json TEXT NOT NULL DEFAULT '[]',
  sources_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK(status IN ('draft','in_review','published','deprecated')),
  reviewer_id TEXT,
  reviewed_at TEXT,
  published_at TEXT,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(page_id, version)
);
```

来源结构：

```ts
type WikiSource = {
  sourceId: string;
  kind: 'professional' | 'institutional' | 'editorial' | 'peer_material';
  title: string;
  url?: string;
  quote?: string;
  retrievedAt?: string;
};
```

规则：

- 只有 published 版本可进入学生端与 RAG；
- peer_material 不作为“专业参考来源”展示；
- 发布新版本不改旧版本；
- 下架用 deprecated，不物理删除历史。

### 2.7 Citation

```sql
CREATE TABLE IF NOT EXISTS answer_citations (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('memory','wiki')),
  layer TEXT CHECK(layer IN ('L1','L2','L3','event')),
  item_id TEXT,
  page_id TEXT,
  version INTEGER,
  section_id TEXT,
  trust_tier TEXT,
  quote_hash TEXT,
  status TEXT NOT NULL DEFAULT 'fresh',
  created_at TEXT NOT NULL
);
```

状态：

- fresh：正常；
- updated：Wiki 有新版本；
- removed：记忆已删除；
- deprecated：Wiki 下架；
- missing：数据不存在但保留 tombstone。

---

## 3. 状态机与级联

### 3.1 用户操作

| 操作 | 写什么 | 级联 |
|---|---|---|
| 确认 L2 事实 | status=active | 仅相关 L3 维度 dirty |
| 纠正 L2 事实 | 旧条 superseded，新条 active | 相关维度 dirty |
| 删除 L2 事实 | status=deleted，清内容 | 事件 sourceRefs 清理；相关维度 dirty |
| 确认事件 | event.status=confirmed | 相关维度 dirty |
| 隐藏事件 | event.status=hidden | 相关维度 dirty |
| 删除事件 | event.status=deleted | 主题页移除；不删事实；相关维度 dirty |
| 删除主题页 | 删除投影 | 不删除事件/事实；L3 通常不变 |
| 不用于回答 | included_in_answer=0 | 检索硬过滤；相关维度 dirty |
| 暂停写入 | user_memory_control.paused=1 | 只阻止新抽取，不影响读取 |

### 3.2 L1 删除

```text
删除 L1
→ 移除 L2 事件的 sourceRef
→ 无来源事件标记 orphaned
→ 未确认 L2 事实失效
→ 已确认 L2 事实保留但标记 source_unavailable
→ 并行 L3 dirty
```

产品必须给用户选择：

- 只删除原始对话；
- 同时删除由它派生的事实/事件；
- 取消。

### 3.3 L3 重算

```text
L2 变更
→ 找到 derivedFrom 包含该 id 的维度
→ dirty_dimensions = 命中维度
→ 合并 300ms 内连续变更
→ 只重算 dirty 维度
→ version + 1
→ 旧版本不进入 prompt
```

---

## 4. 后端接口

### 4.1 学生端

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | /api/memory-center/v2 | 分层数据；替代扁平接口 |
| POST | /api/memory-center/reveal | 显式确认后读取正文 |
| PATCH | /api/memory-center/facts/:id | 纠正/确认/静音 |
| DELETE | /api/memory-center/facts/:id | 删除事实 |
| POST | /api/memory-center/events | 新增/确认事件 |
| PATCH | /api/memory-center/events/:id | 编辑/隐藏/不用于回答 |
| DELETE | /api/memory-center/events/:id | 删除事件 |
| GET | /api/memory-center/theme-pages | 主题页投影 |
| POST | /api/memory-center/theme-pages/:id/confirm | 确认主题页 |
| POST | /api/memory-center/pause | 暂停/恢复写入 |
| POST | /api/memory-center/recompute | 手动重算 L3 |
| GET | /api/wiki/pages | 仅 published |
| GET | /api/wiki/pages/:slug | 默认当前 published 版本 |
| GET | /api/wiki/pages/:slug/versions/:v | 历史引用回看 |
| POST | /api/wiki/pages/:slug/feedback | 有帮助/有错误 |

### 4.2 MemoryCenterDataV2

```ts
interface MemoryCenterDataV2 {
  settings: { paused: boolean; revision: number };
  portrait: {
    version: number;
    status: 'ready' | 'dirty' | 'recomputing' | 'failed';
    triggerReason?: string;
    dimensions: PortraitDimension[];
    dirtyDimensions: string[];
  } | null;
  facts: L2FactView[];
  events: L2EventView[];
  themePages: ThemePageView[];
  dialogs: L1SessionView[];
  wikis: WikiCardView[];
  pendingCleanup: Array<{ id: string; status: 'edited' | 'deleted' }>;
}
```

规则：

- 列表不返回 L1 原文；
- 事实必须带 status/author/sensitivity/sourceDate；
- 不返回原始 prompt、风险评分、链式推理；
- no-store。

### 4.3 错误码

| 状态 | 场景 |
|---|---|
| 400 | 参数错误/未确认展开 |
| 403 | 非本人/非学生 |
| 404 | 已删除/tombstone |
| 409 | revision 冲突 |
| 422 | 级联需要用户选择 |
| 503 | 重算/检索依赖不可用 |

---

## 5. 后端改造清单

### 5.1 文件与任务

| 文件 | 改动 |
|---|---|
| server/src/db/database.ts | migration：facts 扩展、events、theme_pages、portraits、wiki_versions、answer_citations |
| server/src/db/memoryControlStore.ts | revision、audit target_type、pause、portrait state |
| server/src/services/user/memoryGovernanceService.ts | 拆分 getFacts/getEvents/getPortrait；删除宽泛 ensureDerivedMemory；精确级联 |
| server/src/services/user/memoryPortraitService.ts（新） | 维度重算、dirty 合并、版本 |
| server/src/services/user/memoryEventService.ts（新） | 事件 CRUD、时间精度、orphan |
| server/src/services/user/memoryThemePageService.ts（新） | 主题页投影与确认 |
| server/src/services/user/userFactService.ts | status/validity/sourceRefs/superseded |
| server/src/controllers/memoryCenterController.ts | v2 接口与错误码 |
| server/src/routes/question.ts | 路由注册 |
| server/src/services/wiki/wikiStore.ts | 版本化、published-only |
| server/src/services/wiki/wikiReviewService.ts（新） | 审核/发布/下架/回滚 |
| server/src/services/question/answerOrchestrator.ts | 分层上下文、citation 持久化 |
| server/src/services/common/historyManager.ts | 消息 citations 读取 |
| server/src/controllers/wikiController.ts | 学生阅读/反馈/历史版本 |

### 5.2 关键实现顺序

1. migration 与契约；
2. L2 fact 状态机；
3. L2 event CRUD；
4. L3 维度重算；
5. v2 读取接口；
6. citation 写入；
7. Wiki 版本与审核；
8. 前端接入。

### 5.3 级联伪代码

```ts
async function deleteFact(userId, factId, expectedRevision) {
  return db.transaction(() => {
    assertRevision(userId, expectedRevision);
    markFactDeleted(userId, factId);
    unlinkFactFromEvents(userId, factId);
    markOrphanedEvents(userId);
    markPortraitDimensionsDirty(userId, factId);
    enqueueRecompute(userId, 'l2_deleted', affectedDimensions);
    audit(userId, 'fact.deleted', factId);
  });
}
```

---

## 6. 前端改造

### 6.1 信息架构

```text
记忆与知识（侧栏唯一入口）
├─ 关于我
│  ├─ 阶段画像 L3
│  ├─ 时间线（个人记忆册）
│  ├─ 事实 L2
│  └─ 对话 L1（折叠，仅来源）
└─ 知识库（公共 Wiki）
对话消息下方：本次参考来源
```

桌面双栏；移动端两个 tab。不要把 L1/L2/L3 和知识阅读拆成独立入口。

### 6.2 组件拆分

| 新组件 | 职责 |
|---|---|
| MemoryKnowledgeCenter.tsx | 壳、数据加载、视图切换 |
| MemoryCenterHeader.tsx | 标题、仅你可见、暂停 |
| PortraitCard.tsx | L3、骨架、查看依据、这不像我 |
| TimelineView.tsx | 按年月的时间线 |
| TimelineEventCard.tsx | 事件、精度、来源、编辑/隐藏 |
| FactGroup.tsx / FactCard.tsx | L2 分组与状态 |
| FactEditorDrawer.tsx | 纠正/删除/不用于回答 |
| DialogSessionList.tsx | L1 按会话折叠 |
| ThemePageDrawer.tsx | 主题页投影与确认 |
| WikiLibrary.tsx | 公共知识列表 |
| WikiArticleDrawer.tsx | 审核信息、来源分级、反馈 |
| AnswerSourceBlock.tsx | 回答下方真实 citation |
| CitationBadge.tsx | 记忆/知识不同标签 |
| useMemoryCenter.ts | 请求、revision、重算轮询 |
| memoryTypes.ts | 前端契约 |

### 6.3 前端状态

| 状态 | 表现 |
|---|---|
| loading | 中心骨架，不显示旧数据 |
| empty | 记忆/知识各自空态 |
| paused | banner：只阻止新增写入 |
| portrait dirty | 骨架 + 正在根据仍保留记忆更新 |
| recomputing | 禁用重复重算，保留列表可用 |
| citation removed | 该记忆已移除 |
| citation updated | 参考条目已更新至 vX |
| error | 重试，不白屏 |

### 6.4 交互细节

- 连续删除事实：按 revision 合并重算，旧响应丢弃；
- 抽屉关闭焦点回触发按钮；
- “这不像我” → 展示 derivedFrom 事实 → 选择纠正/静音 → 确认 → 重算；
- 移动端 tab 保留各自滚动位置；
- 星图只在用户主动切换时 lazy load，默认列表；
- 不做阅读记录追踪。

---

## 7. 测试计划

### 7.1 后端单测

- L2 状态迁移；
- 删除事实只影响相关 L3 维度；
- 删除事件不误删事实；
- L1 删除产生 orphaned 事件；
- 主题页删除不删事实/事件；
- 全量列表不含正文；
- 跨用户/教师 403；
- revision 冲突 409；
- citation removed/updated/deprecated；
- Wiki 草稿不进学生接口。

### 7.2 前端/端到端

- 三视图加载与空态；
- 敏感遮罩确认；
- L3 dirty 骨架；
- 连续删除合并重算；
- citation 标签区分；
- 移动端 tabs、焦点恢复；
- 1440/390 截图走查。

### 7.3 命令

```powershell
cd PsyQA
npm run check
npm run test
npm run build
npm run eval:safety
```

---

## 8. 发布与灰度

### 8.1 Feature flags

- MEMORY_CENTER_V2：新中心/API；
- MEMORY_EVENTS_ENABLED：时间线；
- WIKI_REVIEW_V2：版本与审核；
- WIKI_CITATIONS：真实 citation 展示。

默认关闭；内部账号先开。

### 8.2 数据迁移

1. 备份 SQLite；
2. 运行 migration；
3. 旧 L2 facts 映射 status/sourceRefs；
4. 旧 published wiki 生成 version 1，标记 legacy_import；
5. 旧 L3 不迁移为可信画像，首次进入标记 dirty；
6. 观察 24h 再开前端。

### 8.3 回滚

- 关闭 flag；
- 旧 v1 API 保留；
- migration 只增不改，旧代码忽略新表；
- 不删除旧 wiki_documents 当前数据。

---

## 9. 排期建议

| 阶段 | 内容 | 估算 |
|---|---|---|
| Sprint 1 | 契约、migration、L2 fact 状态机、event CRUD | 5–7 人日 |
| Sprint 2 | L3 维度重算、v2 API、前端三视图 | 6–8 人日 |
| Sprint 3 | 真实 citation、个人记忆册时间线 | 5–7 人日 |
| Sprint 4 | Wiki 版本/审核/来源分级、测试与灰度 | 7–10 人日 |

总计约 23–32 人日，按 1–2 名后端 + 1 名前端并行可压缩到 3–4 周。

---

## 10. Definition of Done

- 所有 P0 验收用例通过；
- 旧扁平接口仍可用但前端已切 v2；
- 删除一条 L2 不导致 L3 整体清空；
- 回答 citation 可回跳、可失效、可更新；
- Wiki 只展示 published 版本，来源有 trust tier；
- 教师/其他学生无法读取个人记忆；
- 1440/390 无溢出、焦点不丢；
- 无新增 high/critical 安全问题；
- 备份、回滚、flag 可用；
- 试点班级可关闭/开启新中心。

---

## 11. 待拍板

1. L1 删除时是否默认保留已确认 L2，还是强制用户选择？
2. 个人记忆册 P0 是否只做时间线，主题页放 P1？
3. Wiki 首发是否只展示“专业来源+校内来源”，论坛素材完全隐藏？
4. L3 重算同步（回答前）还是异步（后台+骨架）？建议异步，dirty 维度不进入 prompt。
5. 旧 demo 数据是否生成示例事件，还是保持空态？
