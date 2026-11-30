export const RATCHET_SLACK = 10;
export const CSS_MAX_LINE_CHARS = 240;
export const CSS_OVERLAP_CAP = 0;
export const DUP_WINDOW = 8;
export const SRC_DUP_CAP = 40;
export const TEST_DUP_CAP = 63;
export const I18N_REPEAT_CAP = 7;

export const SRC_RATCHET: Record<string, number> = {
  'src/reader/annotation-layer.ts': 469,
  'src/reader/annotations.ts': 661,
  'src/reader/app.ts': 1749,
  'src/reader/article-translation-controller.ts': 791,
  'src/reader/article-view.ts': 577,
  'src/reader/citation-preview.ts': 509,
  'src/reader/contents.ts': 356,
  'src/reader/doc-resources-panel.ts': 397,
  'src/reader/doc-search.ts': 624,
  'src/reader/library-dialog.ts': 532,
  'src/reader/library-triage.ts': 593,
  'src/reader/notebook.ts': 861,
  'src/reader/paper-chat.ts': 646,
  'src/reader/pdf/extract.ts': 469,
  'src/reader/pdf/selection.ts': 370,
  'src/reader/pdf-view.ts': 1026,
  'src/reader/question-model.ts': 446,
  'src/reader/reading-desk.ts': 453,
  'src/reader/reference-panel.ts': 601,
  'src/reader/region-picker.ts': 358,
  'src/reader/research/citation-edge-list.ts': 475,
  'src/reader/research/citation-map-svg.ts': 605,
  'src/reader/research/citation-map-view.ts': 826,
  'src/reader/research/citations-view.ts': 985,
  'src/reader/research/citations-workbench.ts': 459,
  'src/reader/research/deep-search-view.ts': 1170,
  'src/reader/research/field-trends-chart.ts': 650,
  'src/reader/research/field-trends-drilldown.ts': 507,
  'src/reader/research/field-trends-view.ts': 774,
  'src/reader/research/labels.ts': 401,
  'src/reader/research/library-chat-scope.ts': 475,
  'src/reader/research/library-chat-view.ts': 827,
  'src/reader/research/paper-float-bar.ts': 412,
  'src/reader/research/review-table-inspector.ts': 460,
  'src/reader/research/review-table-view.ts': 1094,
  'src/reader/research/review-triage-bar.ts': 614,
  'src/reader/research/watchlist-drawer.ts': 456,
  'src/reader/research/workspace-shell.ts': 405,
  'src/reader/selection-card.ts': 638,
  'src/reader/selection-chat.ts': 901,
  'src/reader/selection-notes.ts': 441,
  'src/reader/settings-dialog.ts': 500,
  'src/reader/tag-picker.ts': 399,
  'src/reader/ui.ts': 526,
  'src/reader/zotero-browser.ts': 523,
  'src/server/academic-graph.ts': 913,
  'src/server/citation-stance.ts': 1114,
  'src/server/deep-search.ts': 813,
  'src/server/doc-trash.ts': 424,
  'src/server/field-trends.ts': 819,
  'src/server/host-tools.ts': 495,
  'src/server/index.ts': 381,
  'src/server/library-chat.ts': 627,
  'src/server/library.ts': 600,
  'src/server/notebook.ts': 389,
  'src/server/ooxml-parser.ts': 414,
  'src/server/public-resource.ts': 367,
  'src/server/reader-model.ts': 623,
  'src/server/reader-store.ts': 682,
  'src/server/research-store.ts': 574,
  'src/server/review-table.ts': 880,
  'src/server/services.ts': 622,
  'src/server/watchlist.ts': 463,
  'src/server/zotero.ts': 416,
  'src/shared/citation-export.ts': 431,
  'src/shared/graph-clusters.ts': 362,
  'src/shared/graph-layout.ts': 478,
  'src/shared/review-types.ts': 429,
  'src/shared/types.ts': 724,
  'src/shared/web-article.ts': 540
};

export const TEST_RATCHET: Record<string, number> = {
  'tests/academic-graph.test.ts': 1070,
  'tests/citation-export.test.ts': 581,
  'tests/citation-stance.test.ts': 583,
  'tests/deep-search.test.ts': 772,
  'tests/e2e/book-reading.ts': 814,
  'tests/e2e/citation-export.ts': 624,
  'tests/e2e/collections-delete-hygiene.ts': 900,
  'tests/e2e/dark-theme-a11y.ts': 1293,
  'tests/e2e/discussion-continuity.ts': 710,
  'tests/e2e/helpers/dom-probes.ts': 812,
  'tests/e2e/integrations.ts': 736,
  'tests/e2e/notebook-scenarios.ts': 771,
  'tests/e2e/passage-links.ts': 502,
  'tests/e2e/reader-selection.ts': 937,
  'tests/e2e/reading-a-question.ts': 603,
  'tests/e2e/reading-layout.ts': 707,
  'tests/e2e/region-discussion.ts': 644,
  'tests/e2e/research-citations.ts': 1420,
  'tests/e2e/research-workspace.ts': 1510,
  'tests/e2e/selection-note-discussion.ts': 537,
  'tests/e2e/shortcuts-i18n.ts': 883,
  'tests/e2e/tier3-cross-feature.ts': 869,
  'tests/e2e/tier4-real-world.ts': 1210,
  'tests/extension-browser.test.ts': 578,
  'tests/field-trends.test.ts': 959,
  'tests/host-tools.test.ts': 797,
  'tests/library-chat.test.ts': 611,
  'tests/library-delete-cascade.test.ts': 722,
  'tests/notebook.test.ts': 730,
  'tests/pdf-browser.test.ts': 746,
  'tests/region-model.test.ts': 664,
  'tests/research-tool-denominators.test.ts': 545,
  'tests/review-table.test.ts': 1241,
  'tests/services-local-translation.test.ts': 522,
  'tests/services.test.ts': 664,
  'tests/web-article.test.ts': 580
};

export const SCRIPT_RATCHET: Record<string, number> = {
  'scripts/check-hygiene.ts': 415,
  'scripts/verify-research-ground-truth.ts': 665
};

export const CSS_RATCHET: Record<string, number> = {
  'public/reading-desk.css': 928,
  'public/research-workspace.css': 1046
};

export const CSS_LONG_LINE_CAP: Record<string, number> = {};

export const AS_UNKNOWN_RATCHET: Record<string, number> = {
  'src/server/library.ts': 2,
  'src/reader/pdf/extract.ts': 1,
  'tests/pdf-outline-extraction.test.ts': 2
};
