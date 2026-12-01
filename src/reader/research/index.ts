import { createCitationMapView } from './citation-map-view.js';
import { createCitationsView } from './citations-view.js';
import { createDeepSearchView } from './deep-search-view.js';
import { createFieldTrendsView } from './field-trends-view.js';
import { createLibraryChatView } from './library-chat-view.js';
import { createReviewTableView } from './review-table-view.js';
import type { ResearchViewModule } from './state.js';

export function registerResearchViews(workspace: {
  registerView(view: ResearchViewModule): void;
}): void {
  workspace.registerView(createDeepSearchView());
  workspace.registerView(createCitationMapView());
  workspace.registerView(createCitationsView());
  workspace.registerView(createFieldTrendsView());
  workspace.registerView(createLibraryChatView());
  workspace.registerView(createReviewTableView());
}
