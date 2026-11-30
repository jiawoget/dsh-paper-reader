import type { DocumentInfo, GraphPaper } from '../../shared/core-types.js';

export type ResearchViewId =
  'deep-search' | 'citation-map' | 'citations' | 'review-table' | 'field-trends' | 'library-chat';

export type ReviewTriageStep = 'screening' | 'extraction';

export interface ResearchOpenContext {
  docId?: string;
  docIds?: readonly string[];
  doi?: string;
  arxivId?: string;
  stance?: string;
  direction?: string;
  topic?: string;
  filter?: string;
  query?: string;
  seedDocId?: string;
  tableId?: string;
  initialStep?: ReviewTriageStep;
}

export interface PaperFloatTarget {
  paper?: GraphPaper;
  doc?: DocumentInfo;
  inLibrary?: boolean;
  onSaved?: (doc: DocumentInfo) => void;
}

export interface PaperFloatBarPort {
  attach(itemEl: HTMLElement, target: PaperFloatTarget): void;
}
