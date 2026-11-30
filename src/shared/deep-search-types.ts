import type { GraphPaper, GraphSource, QuestionModel } from './core-types.js';

export interface DeepSearchHardFilters {
  excludeSurveys?: boolean;
  peerReviewedOnly?: boolean;
  yearFrom?: number;
  yearTo?: number;
  excludeTerms?: string[];
}
export type DeepSearchConstraintStatus = 'pass' | 'needs_check';
export type DeepSearchCompletionStatus = 'complete' | 'partial_failure' | 'all_failed' | 'stopped';
export interface DeepSearchQuestion {
  id: string;
  question: string;
  options: string[];
}
export interface DeepSearchClarifyInput {
  query: string;
  locale?: string;
  questionModel?: QuestionModel | null;
}
export interface DeepSearchClarifyResult {
  query: string;
  questions: DeepSearchQuestion[];
}
export interface DeepSearchRunInput {
  query: string;
  answers?: Record<string, string>;
  hardFilters?: DeepSearchHardFilters;
  locale?: string;
  rounds?: number;
  maxResults?: number;
  questionModel?: QuestionModel | null;
}
export interface DeepSearchRoundMetric {
  round: number;
  evaluated: number;
  matched: number;
  newMatches: number;
}
export interface DeepSearchCandidate extends GraphPaper {
  matchScore: number;
  rationale: string;
  category: string;
  foundRound: number;
  constraintStatus?: DeepSearchConstraintStatus;
  matchEvidence?: string[];
}
export type DeepSearchStage = 'decompose' | 'recall' | 'score' | 'expand' | 'overview';
export interface DeepSearchProgressEvent {
  type: 'progress';
  round: number;
  totalRounds: number;
  stage: DeepSearchStage;
  evaluatedCount: number;
  matchedCount: number;
  newMatches: number;
  saturationCurve: DeepSearchRoundMetric[];
  degraded: string[];
  message: string;
  candidates?: DeepSearchCandidate[];
}
export interface DeepSearchResult {
  query: string;
  overview: string;
  categories: string[];
  candidates: DeepSearchCandidate[];
  roundsCompleted: number;
  totalEvaluated: number;
  saturationCurve: DeepSearchRoundMetric[];
  degraded: string[];
  aborted: boolean;
  excludedByConstraints?: number;
  completionStatus?: DeepSearchCompletionStatus;
  appliedFilters?: DeepSearchHardFilters;
}
export type WatchlistKind = 'topic' | 'paper';
export type WatchlistCheckStatus = 'idle' | 'up_to_date' | 'partial_failure' | 'failed';
export interface WatchlistScope {
  hardFilters?: DeepSearchHardFilters;
  preferences?: string[];
  uninheritedCriteria?: string[];
}
export interface WatchlistItem {
  key: string;
  paper: GraphPaper;
  foundAt: string;
  read?: boolean;
}
export interface WatchlistEntry extends WatchlistScope {
  id: string;
  kind: WatchlistKind;
  label: string;
  query: string;
  docId?: string;
  workId?: string;
  sources: GraphSource[];
  cursorDate: string;
  cursorsBySource?: Partial<Record<GraphSource, string>>;
  lastCheckStatus?: WatchlistCheckStatus;
  lastFailedSources?: GraphSource[];
  seenKeys: string[];
  unread: WatchlistItem[];
  lastCheckedAt?: string;
  createdAt: string;
  updatedAt: string;
}
export interface WatchlistSaveInput extends WatchlistScope {
  id?: string;
  kind: WatchlistKind;
  label?: string;
  query?: string;
  docId?: string;
  workId?: string;
  sources?: GraphSource[];
  cursorDate?: string;
}
export interface WatchlistCheckResult {
  entries: WatchlistEntry[];
  checkedCount: number;
  newItemsCount: number;
  degraded: string[];
  status?: Exclude<WatchlistCheckStatus, 'idle'>;
}
