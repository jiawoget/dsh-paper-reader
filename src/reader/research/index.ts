import type { ResearchViewId } from './labels.js';
import type { ResearchViewLoader } from './state.js';

const VIEW_LOADERS: Record<ResearchViewId, ResearchViewLoader> = {
  'deep-search': () => import('./deep-search-view.js').then(m => m.createDeepSearchView()),
  'citation-map': () => import('./citation-map-view.js').then(m => m.createCitationMapView()),
  citations: () => import('./citations-view.js').then(m => m.createCitationsView()),
  'field-trends': () => import('./field-trends-view.js').then(m => m.createFieldTrendsView()),
  'library-chat': () => import('./library-chat-view.js').then(m => m.createLibraryChatView()),
  'review-table': () => import('./review-table-view.js').then(m => m.createReviewTableView())
};

export function registerResearchViews(workspace: {
  registerView(id: ResearchViewId, loader: ResearchViewLoader): void;
}): void {
  for (const [id, loader] of Object.entries(VIEW_LOADERS) as [
    ResearchViewId,
    ResearchViewLoader
  ][]) {
    workspace.registerView(id, loader);
  }
}
