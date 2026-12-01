import type { ArticleLayout } from './web-article.js';

export type ReadingSide = 'source' | 'translation';
export type ArxivFormat = 'html' | 'pdf';
export type EvidenceScope = 'crop_only' | 'selection_only' | 'current_page' | 'retrieved_pages';

export interface BookSection {
  slug: string;
  title: string;
  chapterId: string;
  chapterTitle: string;
  url: string;
}

export interface BookInfo {
  slug: string;
  sections: BookSection[];
  anchorPages?: Record<string, number>;
}

export interface DocMetadata {
  paperTitle?: string;
  authors?: string;
  authorList?: string[];
  venue?: string;
  year?: string;
  doi?: string;
  publisher?: string;
  abstract?: string;
}

export type DocStatus = 'unread' | 'reading' | 'done';

export interface DocMeta {
  status: DocStatus;
  starred: boolean;
  tags: string[];
  lastOpenedAt?: number;
  lastPage?: number;
  pageCount?: number;
  scrollFraction?: number;
}

export interface DocPageRecord {
  page: number;
  text: string;
}

export interface DocumentInfo extends DocMetadata {
  id: string;
  kind: 'pdf' | 'web' | 'abstract';
  title: string;
  url?: string;
  paragraphs?: string[];
  articleLayout?: ArticleLayout;
  book?: BookInfo;
  sectionPage?: number;
  defaultPage?: number;
  createdAt?: string;
  isSample?: boolean;
  meta?: DocMeta;
}

export type GraphSource = 'openalex' | 's2' | 'europepmc' | 'arxiv';

export interface GraphPaper {
  id: string;
  title: string;
  authors: string[];
  firstAuthor: string;
  lastAuthor: string;
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  openAlexId?: string;
  s2Id?: string;
  abstract?: string;
  citationCount?: number;
  workType?: string;
  oaPdfUrl?: string;
  url?: string;
  topic?: string;
  source: GraphSource;
  inLibrary?: boolean;
  docId?: string;
  score?: number;
}

export interface SourceRecord {
  docId: string;
  title: string;
  page: number;
  anchor: string;
  label: string;
  sourceUrl: string;
}

export interface ChatSource extends SourceRecord {
  selected: string;
  original: string;
  context: string;
  side: ReadingSide;
}

export interface ChatRequest {
  docId: string;
  requestId: string;
  question: string;
  source?: ChatSource;
  answerQuote?: string;
  answerTurn?: number;
}

export interface ChatExchange extends ChatRequest {
  thread: string;
  answer: string;
  createdAt: string;
  coverage?: { pageCount: number; pagesUsed: number; partial: boolean; inspectedPages?: number[] };
  evidenceScope?: EvidenceScope;
}

export interface PaperEvidence {
  title: string;
  pageCount: number;
  partial: boolean;
  excerpts: { page: number; text: string }[];
}

export interface QuestionModel {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface ZoteroItem {
  key: string;
  title: string;
  type: string;
  creator: string;
  date: string;
  collections: string[];
  url?: string;
  doi?: string;
  webUrl?: string;
}
