// 记忆与知识中心 v2 数据契约：L2 事实/事件、主题页投影、L3 维度画像、Wiki 版本与回答级引用。
export type L2FactStatus =
  | 'pending_confirm'
  | 'active'
  | 'muted'
  | 'superseded'
  | 'deleted'
  | 'expired';

export interface L2Fact {
  id: string;
  userId: string;
  statement: string;
  category: string;
  status: L2FactStatus;
  sensitivity: 'normal' | 'sensitive';
  sourceRefs: string[];
  validFrom: string;
  validTo?: string;
  supersededBy?: string;
  confidence: number;
  author: 'system' | 'user';
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export type L2EventStatus = 'draft' | 'confirmed' | 'hidden' | 'orphaned' | 'deleted';

export interface L2Event {
  id: string;
  userId: string;
  title: string;
  summary: string;
  startDate: string;
  endDate?: string;
  timePrecision: 'day' | 'month' | 'season' | 'unknown';
  themes: string[];
  people?: string[];
  sourceRefs: string[];
  status: L2EventStatus;
  author: 'system' | 'user';
  sensitivity: 'normal' | 'sensitive';
  includedInAnswer: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface ThemePage {
  id: string;
  userId: string;
  title: string;
  kind: 'theme' | 'person' | 'period';
  status: 'draft' | 'confirmed' | 'hidden';
  displaySummary: string;
  eventRefs: string[];
  factRefs: string[];
  sensitivity: 'normal' | 'sensitive';
  revision: number;
}

export type PortraitDimensionKey =
  | 'current_focus'
  | 'support_preference'
  | 'recent_change'
  | 'strengths';

export interface PortraitDimension {
  key: PortraitDimensionKey;
  summary: string;
  derivedFrom: string[];
  confidence: number;
  updatedAt: string;
}

export type PortraitStatus = 'ready' | 'dirty' | 'recomputing' | 'failed';

export interface L3Portrait {
  userId: string;
  version: number;
  status: PortraitStatus;
  triggerReason?: string;
  dirtyDimensions: string[];
  dimensions: PortraitDimension[];
  updatedAt: string;
}

export type WikiStatus = 'draft' | 'in_review' | 'published' | 'deprecated';
export type WikiTrustTier = 'professional' | 'institutional' | 'editorial' | 'peer_material';

export interface WikiPageVersion {
  id: string;
  pageId: string;
  version: number;
  title: string;
  category: string;
  summary: string;
  sections: Array<{ sectionId: string; heading: string; body: string }>;
  relatedQuestions: string[];
  sources: Array<{ sourceId: string; kind: WikiTrustTier; title: string; url?: string; quote?: string }>;
  status: WikiStatus;
  reviewerId?: string;
  reviewedAt?: string;
  publishedAt?: string;
  contentHash: string;
  createdAt: string;
}

export type Citation =
  | {
      kind: 'memory';
      layer: 'L1' | 'L2' | 'L3' | 'event';
      itemId: string;
      label: string;
      status: 'fresh' | 'removed';
    }
  | {
      kind: 'wiki';
      pageId: string;
      version: number;
      sectionId: string;
      trustTier: WikiTrustTier;
      label: string;
      status: 'fresh' | 'updated' | 'deprecated';
    };
