import { Router } from 'express';
import {
  getQuestions,
  getQuestionById,
  askQuestion,
  askQuestionStream,
  getAllCategories,
  getUserProgress,
  getUserProgressText,
  clearUserHistoryData,
  getSystemStats,
  getGroupedHistory,
  getInsightsStatus,
  getPublishedWikiPage,
  postWikiFeedback
} from '../controllers/questionController';
import { postAnalyzePsych } from '../controllers/analyzeController';
import { postSelfRating } from '../controllers/ratingController';
import {
  getKnowledgeUpdateStatus,
  postKnowledgeUpdate,
  getKnowledgeItems,
  postKnowledgeItem,
  getWikiPages,
  getWikiPageDetail,
  patchWikiPageStatus,
  postWikiRebuild,
  getWikiReviewQueue,
  getWikiFeedbackList,
  patchWikiFeedback,
  getWikiVersions,
  postWikiVersion,
  postWikiVersionTransition,
  postWikiVersionRollback
} from '../controllers/knowledgeAdminController';
import {
  getSessionFeedbackForDialog,
  getUserProfileHandler,
  postSessionFeedback
} from '../controllers/feedbackController';
import {
  archiveConversationHandler,
  createConversationHandler,
  getConversationMessagesHandler,
  listConversationsHandler
} from '../controllers/conversationController';
import {
  getUserAgentProfileAdmin,
  getSupportPreferences,
  saveSupportPreferences,
  getUserAgentProfileHandler,
  patchUserAgentProfileHandler,
  exportUserAgentProfileHandler,
  listUserAgentMemoriesHandler,
  deleteUserAgentMemoryHandler
} from '../controllers/agentController';
import {
  getStudentTranscriptRequests,
  postResolveTranscriptRequest
} from '../controllers/transcriptController';
import {
  getEmotionRhythm,
  getCbtModule,
  postCbtComplete,
  getMemoryTags,
  patchMemoryTag,
  postMemoryBatchArchive,
  getMemoryFacts,
  patchMemoryFact,
  deleteMemoryFact,
  postDistillMemoryFacts,
  getSeasonalRag,
  getImplicitNeeds,
  postBatchResolveTranscript
} from '../controllers/innovationController';
import {
  exportUserData,
  getDiaryEntries,
  getMoodCheckins,
  postDiaryEntry,
  postMoodCheckin,
  getTaskBoardHandler,
  postTaskBoardTask,
  postTaskBoardToggle,
  deleteTaskBoardTask,
  getJournals,
  postJournal,
  patchJournal,
  postDeleteJournal,
  postThrowBottle,
  postPickBottle,
  getMyBottles,
  getBottlePlaza,
  getBottleResponseList,
  postBottleRespond
} from '../controllers/userToolsController';
import {
  attachAuth,
  requireAuth,
  requireRole,
  requireStudentAccess,
  assertSelfUserId
} from '../middleware/authMiddleware';
import { createRateLimiter } from '../middleware/rateLimit';

const questionRouter = Router();

questionRouter.use(attachAuth);

// ask 限流：按用户（未登录回退 IP）——短窗 30 次/10 分钟 + 每日 300 次配额
const askBucketKey = (req: Parameters<typeof requireStudentAccess>[0]): string =>
  `ask:${(req as { authUser?: { id?: string } }).authUser?.id || req.ip || 'unknown'}`;
const askBurstLimit = createRateLimiter(30, 10 * 60 * 1000, askBucketKey);
const askDailyQuota = createRateLimiter(300, 24 * 60 * 60 * 1000, askBucketKey);

questionRouter.get('/', getQuestions);
questionRouter.get('/categories', getAllCategories);

import { getStudentMemoryCenter, postRevealMemory, patchStudentMemory, deleteStudentMemory,
  postPauseMemory, postCleanupMemory, getStudentMemoryCenterV2, postMemoryEvent,
  patchMemoryEvent, deleteMemoryEvent, postRecomputePortrait,
  postConfirmEvent, postExcludeEvent, postConfirmFact, postMuteFact,
  getThemePagesHandler, postThemePage, patchThemePage, deleteThemePageHandler,
  postConfirmThemePage, postHideThemePage, getTimelineHandler, postMemoryFact,
  postGenerateNarrative, getNarrativeVersionsHandler, postConfirmNarrative,
  postHideNarrative, postRollbackNarrative,
  patchMemoryFact as patchMemoryFactV2, deleteMemoryFact as deleteMemoryFactV2 } from '../controllers/memoryCenterController';

const studentApi = [requireStudentAccess, assertSelfUserId] as const;

questionRouter.post('/analyze', ...studentApi, postAnalyzePsych);
questionRouter.post('/self-rating', ...studentApi, postSelfRating);
questionRouter.post('/ask', ...studentApi, askBurstLimit, askDailyQuota, askQuestion);
questionRouter.post('/ask/stream', ...studentApi, askBurstLimit, askDailyQuota, askQuestionStream);
questionRouter.get('/insights/status', ...studentApi, getInsightsStatus);
questionRouter.get('/progress', ...studentApi, getUserProgress);
questionRouter.get('/progress/text', ...studentApi, getUserProgressText);
questionRouter.get('/history/grouped', ...studentApi, getGroupedHistory);
questionRouter.post('/history/clear', ...studentApi, clearUserHistoryData);
questionRouter.get('/conversations', ...studentApi, listConversationsHandler);
questionRouter.post('/conversations', ...studentApi, createConversationHandler);
questionRouter.post('/conversations/:id/archive', ...studentApi, archiveConversationHandler);
questionRouter.get('/conversations/:id/messages', ...studentApi, getConversationMessagesHandler);
questionRouter.post('/session-feedback', ...studentApi, postSessionFeedback);
questionRouter.get('/session-feedback', ...studentApi, getSessionFeedbackForDialog);
questionRouter.get('/profile', ...studentApi, getUserProfileHandler);
questionRouter.get('/support-preferences', ...studentApi, getSupportPreferences);
questionRouter.put('/support-preferences', ...studentApi, saveSupportPreferences);
questionRouter.get('/agent-profile', ...studentApi, getUserAgentProfileHandler);
questionRouter.get('/agent-profile/export', ...studentApi, exportUserAgentProfileHandler);
questionRouter.patch('/agent-profile', ...studentApi, patchUserAgentProfileHandler);
questionRouter.get('/memory-center', ...studentApi, getStudentMemoryCenter);
questionRouter.post('/memory-center/reveal', ...studentApi, postRevealMemory);
questionRouter.patch('/memory-center/items', ...studentApi, patchStudentMemory);
questionRouter.delete('/memory-center/items', ...studentApi, deleteStudentMemory);
questionRouter.post('/memory-center/pause', ...studentApi, postPauseMemory);
questionRouter.post('/memory-center/cleanup', ...studentApi, postCleanupMemory);
questionRouter.get('/memory-center/v2', ...studentApi, getStudentMemoryCenterV2);
questionRouter.post('/memory-center/events', ...studentApi, postMemoryEvent);
questionRouter.patch('/memory-center/events/:id', ...studentApi, patchMemoryEvent);
questionRouter.delete('/memory-center/events/:id', ...studentApi, deleteMemoryEvent);
questionRouter.post('/memory-center/events/:id/confirm', ...studentApi, postConfirmEvent);
questionRouter.post('/memory-center/events/:id/exclude', ...studentApi, postExcludeEvent);
questionRouter.patch('/memory-center/facts/:id', ...studentApi, patchMemoryFactV2);
questionRouter.delete('/memory-center/facts/:id', ...studentApi, deleteMemoryFactV2);
questionRouter.post('/memory-center/facts/:id/confirm', ...studentApi, postConfirmFact);
questionRouter.post('/memory-center/facts/:id/mute', ...studentApi, postMuteFact);
questionRouter.post('/memory-center/recompute', ...studentApi, postRecomputePortrait);
questionRouter.post('/memory-center/facts', ...studentApi, postMemoryFact);
questionRouter.get('/memory-center/theme-pages', ...studentApi, getThemePagesHandler);
questionRouter.post('/memory-center/theme-pages', ...studentApi, postThemePage);
questionRouter.patch('/memory-center/theme-pages/:id', ...studentApi, patchThemePage);
questionRouter.delete('/memory-center/theme-pages/:id', ...studentApi, deleteThemePageHandler);
questionRouter.post('/memory-center/theme-pages/:id/confirm', ...studentApi, postConfirmThemePage);
questionRouter.post('/memory-center/theme-pages/:id/hide', ...studentApi, postHideThemePage);
questionRouter.post('/memory-center/theme-pages/:id/generate-narrative', ...studentApi, postGenerateNarrative);
questionRouter.get('/memory-center/theme-pages/:id/narrative-versions', ...studentApi, getNarrativeVersionsHandler);
questionRouter.post('/memory-center/theme-pages/:id/narrative-rollback', ...studentApi, postRollbackNarrative);
questionRouter.post('/memory-center/narrative-versions/:vid/confirm', ...studentApi, postConfirmNarrative);
questionRouter.post('/memory-center/narrative-versions/:vid/hide', ...studentApi, postHideNarrative);
questionRouter.get('/memory-center/timeline', ...studentApi, getTimelineHandler);
questionRouter.get('/agent-memories', ...studentApi, listUserAgentMemoriesHandler);
questionRouter.delete('/agent-memory', ...studentApi, deleteUserAgentMemoryHandler);
questionRouter.get('/transcript-requests', ...studentApi, getStudentTranscriptRequests);
questionRouter.post('/transcript-requests/resolve', ...studentApi, postResolveTranscriptRequest);
questionRouter.post('/transcript-requests/batch-resolve', ...studentApi, postBatchResolveTranscript);
questionRouter.get('/emotion-rhythm', ...studentApi, getEmotionRhythm);
questionRouter.get('/cbt-module', ...studentApi, getCbtModule);
questionRouter.post('/cbt-complete', ...studentApi, postCbtComplete);
questionRouter.get('/memory-tags', ...studentApi, getMemoryTags);
questionRouter.patch('/memory-tag', ...studentApi, patchMemoryTag);
questionRouter.post('/memory-batch-archive', ...studentApi, postMemoryBatchArchive);
questionRouter.get('/memory-facts', ...studentApi, getMemoryFacts);
questionRouter.patch('/memory-fact', ...studentApi, patchMemoryFact);
questionRouter.post('/memory-fact/delete', ...studentApi, deleteMemoryFact);
questionRouter.post('/memory-facts/distill', ...studentApi, postDistillMemoryFacts);
questionRouter.get('/implicit-needs', ...studentApi, getImplicitNeeds);
questionRouter.get('/seasonal-rag', getSeasonalRag);
questionRouter.get('/export', ...studentApi, exportUserData);
questionRouter.post('/mood-checkin', ...studentApi, postMoodCheckin);
questionRouter.get('/mood-checkins', ...studentApi, getMoodCheckins);
questionRouter.get('/diary-entries', ...studentApi, getDiaryEntries);
questionRouter.post('/diary-entry', ...studentApi, postDiaryEntry);
questionRouter.get('/task-board', ...studentApi, getTaskBoardHandler);
questionRouter.post('/task-board/tasks', ...studentApi, postTaskBoardTask);
questionRouter.post('/task-board/toggle', ...studentApi, postTaskBoardToggle);
questionRouter.post('/task-board/tasks/delete', ...studentApi, deleteTaskBoardTask);
questionRouter.get('/journals', ...studentApi, getJournals);
questionRouter.post('/journals', ...studentApi, postJournal);
questionRouter.patch('/journal', ...studentApi, patchJournal);
questionRouter.post('/journal/delete', ...studentApi, postDeleteJournal);
questionRouter.post('/bottle/throw', ...studentApi, postThrowBottle);
questionRouter.post('/bottle/pick', ...studentApi, postPickBottle);
questionRouter.get('/bottle/mine', ...studentApi, getMyBottles);
questionRouter.get('/bottle/plaza', ...studentApi, getBottlePlaza);
questionRouter.get('/bottle/:bottleId/responses', ...studentApi, getBottleResponseList);
questionRouter.post('/bottle/:bottleId/respond', ...studentApi, postBottleRespond);
questionRouter.get('/wiki/:slug', ...studentApi, getPublishedWikiPage);
questionRouter.post('/wiki/:slug/feedback', ...studentApi, postWikiFeedback);

questionRouter.get('/stats', requireAuth, requireRole('admin'), getSystemStats);
questionRouter.get('/admin/agent-profile', requireAuth, requireRole('admin'), getUserAgentProfileAdmin);
questionRouter.get('/admin/knowledge-status', requireAuth, requireRole('admin'), getKnowledgeUpdateStatus);
questionRouter.get('/admin/knowledge-items', requireAuth, requireRole('admin'), getKnowledgeItems);
questionRouter.post('/admin/knowledge-items', requireAuth, requireRole('admin'), postKnowledgeItem);
questionRouter.post('/admin/knowledge-update', requireAuth, requireRole('admin'), postKnowledgeUpdate);
questionRouter.get('/admin/wiki', requireAuth, requireRole('admin'), getWikiPages);
// 静态路径必须先于 /admin/wiki/:slug，否则被 :slug 吞掉
questionRouter.get('/admin/wiki/review-queue', requireAuth, requireRole('admin'), getWikiReviewQueue);
questionRouter.get('/admin/wiki/feedback', requireAuth, requireRole('admin'), getWikiFeedbackList);
questionRouter.patch('/admin/wiki/feedback/:id', requireAuth, requireRole('admin'), patchWikiFeedback);
questionRouter.get('/admin/wiki/:slug/versions', requireAuth, requireRole('admin'), getWikiVersions);
questionRouter.post('/admin/wiki/:slug/versions', requireAuth, requireRole('admin'), postWikiVersion);
questionRouter.post('/admin/wiki/:slug/versions/:version/transition', requireAuth, requireRole('admin'), postWikiVersionTransition);
questionRouter.post('/admin/wiki/:slug/versions/:version/rollback', requireAuth, requireRole('admin'), postWikiVersionRollback);
questionRouter.get('/admin/wiki/:slug', requireAuth, requireRole('admin'), getWikiPageDetail);
questionRouter.patch('/admin/wiki/:slug', requireAuth, requireRole('admin'), patchWikiPageStatus);
questionRouter.post('/admin/wiki/rebuild', requireAuth, requireRole('admin'), postWikiRebuild);
questionRouter.get('/:id', getQuestionById);

export { questionRouter };
