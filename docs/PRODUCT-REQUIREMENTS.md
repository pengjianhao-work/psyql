# 心理港湾（PsyQA）产品需求与全生命周期文档

> 本文档由历史会话与记忆蒸馏整理（截至 2026-11-26），作为立项调研 → 开发 → 维护全流程的总纲。
> 工程条目以 `.cursor/rules/psyqa.md` 编号为准，伦理红线见 `.cursor/rules/psyqa-ethics.mdc`。

## 一、产品定位

**心理港湾 —— 高校双端智能心理健康服务平台**

### 学生端：情绪陪伴周期

1. **倾诉问答**：核心链路。共情优先的咨询式回答（非 ReAct 严格推理，ReAct 仅保留高风险/危机/demo）
   - 回答风格定稿（11-14）：2-3 段共情 150-220 字、分点细、更长版本（用户偏好"第一张"风格）
   - 不许出现"楼主/楼楼/题主"等论坛腔——RAG 语料来自 PsyQA 论坛，需 sanitizer 过滤
2. **自定义 Agent 形象**：名字/头像/性格/语气/口头禅
3. **日记、漂流瓶、激励视频、心理短期训练**
4. **心情打卡**（mood_checkins 已落地，MoodCheckinCard 在 insights 面板）
5. 所有输入进入 **factDistillService 蒸馏管线**生成用户画像

### 学校端：聚合匿名看板

- 班级/年级情绪聚合（匿名，不可逆溯个人）
- 院系预警热力图（SchoolHeatmap）、SchoolAlerts、SchoolStudents、SchoolWikiAdmin 审核
- 整套 `client/src/school/` SchoolApp 已存在

### 已落地的新架构（11-23，feat/deeptutor-workspace 未提交）

- **信号层** `server/src/services/signals/userSignalService.ts`：registerSignalCollector + collectUserSignals

## 二、技术架构（现状基线）

```
React/CRA 5.0.1 前端（client，学生端+学校端，主题 theme.css 令牌）
Express/TS 后端（server/src）
SQLite + Chroma + Qdrant(6333) + bge-m3(8091) + bge-rerank(8092)
```

**核心链路**：
- 问答编排 `services/question/answerOrchestrator.ts`：个人记忆+wiki 预取并入首个 Promise.all，high/critical/crisis 时丢弃预取（双层安全守卫）
- 咨询 Agent：`counselAgent` / `reactCounselAgent`（四工具：search_wiki/get_user_profile/suggest_counseling_resource/log_mood_checkin）/ `totCounselAgent`
- 检索 `services/knowledge/ragService.ts` + rerankService
- 风险分级 `services/psych/emotionService.ts`：low/medium/high/critical，热线 400-161-9995
- LLM Wiki 知识层：wiki_documents 80 页，draft 需审核发布
- 每周趋势词条管线：trend_terms + 热榜抓取 + 智谱提炼，`npm run trends:build`
- 症状筛查+危机支持组件（11-25 队友更新已合入，branch teammate/screening-support）

## 三、评测基线（ragas，11-14）

faithfulness 0.9571 / context_precision 0.9583 / context_recall 1.0 / hitAt3 1.0 / **answer_relevancy 0.0911（异常低，疑评测口径问题，待查）**

11-29 队友提示词合并后复测：faithfulness 0.9583 / context_precision 0.9583 / context_recall 1.0 / hitAt3 1.0 / answer_relevancy 0.1601——四项持平或微升，relevancy 仍受同一口径问题影响（绝对值不可比，趋势上升），无退化。

评测纪律：改 prompt/检索/重排 → 必跑 `npm run eval:ragas`，只引用当次分数；`PYTHONIOENCODING=utf-8` 防 ⚠ 字符崩溃

## 四、工程纪律（已有体系）

- 四步流：`/architect` 方案 → 人看 → 写码 → `/review`；改动评测参数后 `/eval-run`
- 单次改写 ≤300 行；大功能独立会话
- `.cursor/agents/`：coder/designer/evaluator/reviewer + 新增 security-reviewer/doc-updater（11-26）
- `.cursor/skills/`：counsel-agent/counsel-empathy/rag-eval/model-eval/safety-review/wiki-admin
- hooks：eslint-fix.py / pre-commit.py

## 五、生命周期全景与工具映射

| 阶段 | 现状 | 工具 |
|---|---|---|
| 立项调研 | 已完成（高校心理痛点+双端定位） | — |
| 架构设计 | 已定（上图） | /architect |
| 开发迭代 | 进行中（队友并行，走 PR） | coder/designer agents + 四步流 |
| 质量保障 | ragas+jest 129/129 | evaluator + rag-eval skill |
| 安全审查 | 临床安全✅ 数据安全✅(11-26 补) | safety-review + security-reviewer |
| 文档维护 | README+AGENTS.md+本文档 | doc-updater agent |
| 知识维护 | wiki 80 页+趋势管线 | wiki-admin skill |
| 部署运维 | 未开始 | 待定（下一阶段重点） |

## 六、待办/风险

1. `feat/deeptutor-workspace` 的信号层工作未提交——尽快整理提交
2. `.cursor/` 文件被队友网页上传覆盖的老问题——已写 git/PR 协作指南，需队友遵守
3. answer_relevancy 0.0911 异常——评测口径排查
4. 部署方案未定：Qdrant+bge 双模型服务的生产化是最大运维挑战
5. 双副本问题：D:\code\PsyQA1 与桌面副本并存，需确认唯一正主
