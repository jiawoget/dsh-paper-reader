import type { DocResourceKind } from '../../shared/doc-resources.js';
import { readerLabel as t, removeLabel } from '../ui.js';
import type { ResearchViewId } from './view-types.js';
export type { ResearchViewId } from './view-types.js';

export const RESEARCH_VIEWS: readonly {
  id: ResearchViewId;
  en: string;
  zh: string;
  dense: boolean;
}[] = [
  { id: 'deep-search', en: 'Deep Search', zh: '深度检索', dense: false },
  { id: 'citation-map', en: 'Citation Map', zh: '引文脉络', dense: true },
  { id: 'citations', en: 'Citations', zh: '引用分析', dense: false },
  { id: 'review-table', en: 'Review Table', zh: '文献筛选与提取', dense: true },
  { id: 'field-trends', en: 'Field Trends', zh: '研究趋势', dense: true },
  { id: 'library-chat', en: 'Library Chat', zh: '文献库对话', dense: false }
];

export function researchViewMeta(id: ResearchViewId) {
  return RESEARCH_VIEWS.find(view => view.id === id) ?? RESEARCH_VIEWS[0];
}

export function researchViewName(id: ResearchViewId): string {
  const view = researchViewMeta(id);
  return t(view.en, view.zh);
}

export const researchText = {
  workspace: () => t('Research Workspace', '科研工作台'),
  readMode: () => t('Read', '精读'),
  researchMode: () => t('Research', '科研'),
  modeSwitch: () => t('Workspace mode', '工作模式'),
  expandWithKey: () => t('Research Workspace (Ctrl/Cmd+Shift+R)', '科研工作台 (Ctrl/Cmd+Shift+R)'),
  collapse: () => t('Back to Reader', '返回精读'),
  expandRail: () => t('Expand navigation rail', '展开导航栏'),
  collapseRail: () => t('Collapse navigation rail', '折叠导航栏'),
  viewsNav: () => t('Research views', '科研视图'),
  returnTo: (viewName: string) => t(`Back to ${viewName}`, `返回${viewName}`),
  dismissReturn: () => t('Stay in reader', '留在精读模式'),
  askAi: () => t('Ask AI', '问 AI'),
  savePaper: () => t('Save', '入库'),
  paperActions: () => t('Paper actions', '论文操作'),
  infoLabel: () => t('More information', '功能说明'),
  saveTopic: () => t('Save', '保存'),
  all: () => t('All', '全部'),
  open: () => t('Open', '打开'),
  pageBadge: (page: number) => t(`p. ${page}`, `第 ${page} 页`),
  importPaper: () => t('Import', '导入'),
  importSelected: () => t('Import selected', '批量导入'),
  arxivFormat: () => t('arXiv import format', 'arXiv 导入格式'),
  arxivHtmlDefault: () => t('HTML (default)', 'HTML（默认）'),
  arxivHtmlFallback: () =>
    t(
      'arXiv HTML unavailable; imported PDF instead.',
      '该 arXiv 论文暂无 HTML 版本，已自动导入 PDF。'
    ),
  importedHtml: () => t('Imported full-text HTML into library.', '已导入全文 HTML 至资料库。'),
  importedPdf: () => t('Imported PDF into library.', '已导入 PDF 至资料库。'),
  savedAbstractFallback: () =>
    t(
      'No public full text found — saved abstract. You can attach a PDF anytime.',
      '未找到公开全文，已保存摘要；可随时手动关联 PDF。'
    ),
  savedAbstract: () => t('Saved abstract into library.', '已保存摘要至资料库。'),
  attachPdfAction: () => t('Attach PDF', '附加 PDF'),
  chartView: () => t('Chart', '趋势图'),
  matrixView: () => t('Matrix', '热力表'),
  myLibrary: () => t('My Library', '我的文库'),
  blindSpot: () => t('Unmatched in library', '库内未匹配'),
  trendsGuide: () =>
    t(
      'Compare publication volume, YoY growth, citation heat, and unmatched library topics across years. Dashed tail marks partial YTD data; hollow gaps mark unavailable years; n < 10 low-base growth is muted.',
      '跨年份对比发文量、同比增速、引文热度与本地库未匹配方向；末端虚线表示当年截至目前 (YTD) 数据，空心断点表示缺测年份，低基数 (n < 10) 增速淡显。'
    ),
  ytdGrowthNote: () => t('Partial YTD year (YoY N/A)', '当年为截至目前 (YTD) 数据，暂无同比增速'),
  missingValue: () => t('N/A', '未取得'),
  missingPriorYoy: () => t('N/A (missing prior year)', '不可计算（上年缺测）'),
  growthUnavailable: () => t('Growth N/A', '增速不可算'),
  missingCellTip: (error?: string) =>
    error
      ? t(`Unavailable (${error}) — click to retry`, `未取得（${error}）— 点击补取`)
      : t('Data unavailable — click to retry', '数据未取得 — 点击补取'),
  missingYearsNotice: (years: readonly number[]) =>
    t(`Missing: ${years.join(', ')}`, `缺测年份：${years.join('、')}`),
  retryMissing: () => t('Retry missing', '补取缺测年'),
  retryingMissing: () => t('Retrying…', '补取中…'),
  linkLocalPaper: () => t('Link local paper', '关联已读文献'),
  localMatchCriteria: () => t('Local match: tags, title, abstract', '本地匹配：标签、标题、摘要'),
  linkedLocalToast: (title: string, topic: string) =>
    t(`Linked "${title}" to ${topic}.`, `已将「${title}」关联至「${topic}」。`),
  lowBaseTag: () => t('Low base (n < 10)', '低基数 (n < 10)'),
  resetSeries: () => t('Reset series', '显示全部曲线'),
  screeningStep: () => t('1. Screening', '1. 文献筛选'),
  extractionStep: () => t('2. Extraction', '2. 数据提取'),
  screeningTip: () =>
    t(
      'Define inclusion criteria and screen papers as Yes, Maybe, or No before extraction.',
      '设置纳入标准并将文献初筛为纳入、待定或排除，再进入数据提取。'
    ),
  extractionTip: () =>
    t(
      'Extract structured evidence across papers with verifiable quotes, or click any paper title for a quick summary.',
      '按列提取多篇文献的结构化信息与可核验原文引句，点击任意论文标题可查看右侧概览。'
    ),
  exportLabel: () => t('Export', '导出'),
  exportMenu: () => t('Export format', '选择导出格式'),
  exportMd: () => t('Markdown (.md)', 'Markdown (.md)'),
  exportCsv: () => t('CSV (.csv)', 'CSV (.csv)'),
  templates: () => t('Templates', '列模板'),
  presetGeneral: () => t('General', '通用研究'),
  presetCsAi: () => t('CS / AI', 'CS / AI'),
  presetPico: () => t('Clinical PICO', '临床 PICO'),
  presetCustom: () => t('Custom', '自定义'),
  paperSummary: () => t('Paper Summary', '论文概览'),
  openInReader: () => t('Open in Reader', '在阅读器中打开'),
  abstractHeading: () => t('Abstract', '摘要'),
  tagsHeading: () => t('Tags', '标签'),
  noAbstract: () => t('No abstract available for this paper.', '该文献暂无摘要。'),
  abstractLoading: () => t('Loading abstract…', '正在读取摘要…'),
  abstractLoadFailed: () => t('Could not load abstract.', '摘要读取失败。'),
  paperQuickActions: () => t('Quick actions', '快捷操作'),
  selectPaper: () => t('Select paper', '勾选文献'),
  stop: () => t('Stop', '停止'),
  translatingRow: () => t('Translating…', '正在翻译…'),
  translatingProgress: (done: number, total: number) =>
    t(`Translating ${done} / ${total}…`, `正在翻译 ${done} / ${total}…`),
  pausedProgress: (done: number, total: number) =>
    t(`Paused (${done} / ${total})`, `已暂停（${done} / ${total}）`),
  resumeTranslation: () => t('Resume', '继续翻译'),
  longSectionPrompt: (total: number) =>
    t(`Long section (${total} paragraphs)`, `较长章节（${total} 段）`),
  longSectionProgress: (done: number, total: number) =>
    t(`${done} / ${total} translated`, `已译 ${done} / ${total} 段`),
  screenTranslated: (done: number, total: number) =>
    t(`Screen translated (${done} / ${total})`, `当前屏已译（${done} / ${total}）`),
  translateScreen: () => t('Translate this screen', '翻译当前屏'),
  translateAll: () => t('Translate all', '翻译全部'),
  autoTranslateScroll: () => t('Auto-translate on scroll', '滚动自动翻译'),
  longTranslationTip: (blocks: number, chars: number) =>
    t(
      `Sections up to ${blocks} paragraphs (${chars.toLocaleString()} chars) auto-translate in Bilingual mode. Longer sections translate per screen on demand.`,
      `不超过 ${blocks} 段（${chars.toLocaleString()} 字）的章节在双语模式下自动翻译；较长章节默认按屏按需翻译。`
    ),
  translationGuidanceLocalOnly: (lang: string) =>
    t(
      `The built-in offline translator only supports Simplified Chinese. Connect a translation model in Connections to translate into ${lang}.`,
      `内置离线翻译仅支持简体中文。请在连接设置中配置翻译模型以翻译为${lang}。`
    ),
  translationGuidanceConnect: (lang: string) =>
    t(
      `Connect a translation model in Connections to translate into ${lang}.`,
      `请连接翻译模型以将本页翻译为${lang}。`
    ),
  openFile: () => t('Open file', '打开文件'),
  openFileHint: () =>
    t(
      'Open PDF, PPTX, DOCX, Markdown, or HTML file',
      '打开 PDF、PPTX、DOCX、Markdown 或 HTML 文件'
    ),
  dropFilesToImport: () =>
    t(
      'Drop PDF, PPTX, DOCX, Markdown, or HTML files to import',
      '松开以导入 PDF、PPTX、DOCX、Markdown 或 HTML 文件'
    ),
  chooseSupportedFile: () =>
    t(
      'Choose a PDF, PPTX, DOCX, Markdown, or HTML file.',
      '请选择 PDF、PPTX、DOCX、Markdown 或 HTML 文件。'
    ),
  fileTooLarge32Mb: () => t('Choose a file of up to 32 MB.', '请选择不超过 32 MB 的文件。'),
  localDocument: () => t('Local document', '本地文档'),
  speakerNotes: () => t('Speaker notes', '演讲者备注'),
  legacyPptUnsupported: () =>
    t(
      'Legacy binary .ppt files are not supported directly. Save or export as .pptx or PDF, then import again.',
      '暂不支持旧版二进制 .ppt 格式，请另存或导出为 .pptx 或 PDF 后再导入。'
    ),
  resourcesHeading: () => t('Resources', '关联资源'),
  findLinks: () => t('Find links', '查找链接'),
  findingLinks: () => t('Finding…', '查找中…'),
  addLink: () => t('+ Add link', '+ 添加链接'),
  resourceUrlMode: () => t('URL', '网页链接'),
  resourceDocMode: () => t('Library doc', '本地文档'),
  resourceModeGroup: () => t('Link type', '链接方式'),
  resourceUrlLabel: () => t('Resource URL', '资源链接'),
  resourceTitleLabel: () => t('Title (optional)', '标题（可选）'),
  resourceKindLabel: () => t('Type', '类型'),
  resourceDocLabel: () => t('Companion document', '关联本地文档'),
  resourceDocPlaceholder: () => t('Select a library document…', '选择资料库文档…'),
  resourceNoOtherDocs: () => t('No other library documents available.', '资料库中暂无其他文档。'),
  resourceAddSubmit: () => t('Link', '关联'),
  resourceCancel: () => t('Cancel', '取消'),
  resourceAccept: () => t('Accept', '采纳'),
  resourceDismiss: () => t('Dismiss', '忽略'),
  resourceRemove: () => t('Remove link', '移除链接'),
  resourceLinkedFrom: () => t('Linked from', '关联文献'),
  resourceSuggested: () => t('Suggestions', '待确认推荐'),
  resourcePendingBadge: (n: number) => t(`${n} suggested`, `${n} 条推荐`),
  resourceFoundToast: (n: number) =>
    n > 0
      ? t(`Found ${n} new link${n === 1 ? '' : 's'}.`, `发现 ${n} 条新链接。`)
      : t('No new links found.', '未发现新链接。'),
  resourceInvalidUrl: () =>
    t('Enter a valid http or https URL.', '请输入有效的 http 或 https 链接。'),
  resourceNeedTarget: () =>
    t('Provide a URL or choose a library document.', '请输入链接或选择一个本地文档。'),
  resourceKind: (kind: DocResourceKind) =>
    kind === 'code'
      ? t('Code', '代码')
      : kind === 'talk'
        ? t('Talk', '报告视频')
        : kind === 'slides'
          ? t('Slides', '幻灯片')
          : kind === 'project'
            ? t('Project', '项目主页')
            : kind === 'dataset'
              ? t('Dataset', '数据集')
              : t('Other', '其他'),
  pickerFilterPlaceholder: () => t('Filter library papers…', '筛选本地文献…'),
  pickerFilterLabel: () => t('Filter library papers', '筛选本地文献'),
  pickerEmpty: () => t('No matching library papers.', '未找到匹配的本地文献。'),
  pickerCount: (shown: number, matched: number, total: number) =>
    matched < total
      ? shown < matched
        ? t(
            `Showing ${shown} of ${matched} (${total} total)`,
            `显示 ${shown} / ${matched}（共 ${total} 篇）`
          )
        : t(`${matched} of ${total}`, `${matched} / ${total} 篇`)
      : shown < total
        ? t(`Showing ${shown} of ${total}`, `显示 ${shown} / ${total} 篇`)
        : t(`${total} papers`, `共 ${total} 篇`),
  pickerCurrentPaper: () => t('Current reading paper', '当前精读文献'),
  pickerSearching: () => t('Searching…', '检索中…'),
  pickerExternalHeading: () => t('External matches', '外部文献'),
  pickerExternalDegraded: () =>
    t(
      'External search unavailable — enter a DOI or arXiv ID, or retry.',
      '外部文献检索暂不可用 — 可直接输入 DOI 或 arXiv 编号，或稍后重试。'
    ),
  citedCount: (n: number) =>
    t(
      n >= 1000
        ? `${n >= 10_000 ? Math.round(n / 1000) : (n / 1000).toFixed(1).replace(/\.0$/, '')}k cited`
        : `${n} cited`,
      n >= 10_000 ? `${(n / 10_000).toFixed(1).replace(/\.0$/, '')}万被引` : `${n} 被引`
    ),
  citationsSearchPlaceholder: () =>
    t('Title, DOI, arXiv ID, or library…', '搜索标题、DOI、arXiv 编号或本地文献…'),
  citationsSearchLabel: () => t('Search or switch analyzed paper', '搜索或切换分析文献'),
  citationsPickPaper: () => t('Search or pick paper…', '搜索或选择文献…'),
  citationsRecent: () => t('Recent', '最近分析'),
  citationsRecentLabel: () => t('Recently analyzed papers', '最近分析的文献'),
  citationsPromptSelect: () =>
    t(
      'Search any paper by title, DOI, arXiv ID, or pick from your library.',
      '输入标题、DOI、arXiv 编号或从本地文库选择文献以分析引用。'
    ),
  zoomOut: () => t('Zoom out', '缩小'),
  zoomIn: () => t('Zoom in', '放大'),
  fitGraph: () => t('Fit', '重置'),
  fitGraphLabel: () => t('Fit graph to view', '重置图谱视图'),
  clustersLabel: () => t('Topic clusters', '主题聚类'),
  seedNode: () => t('Seed', '种子'),
  inLibraryNode: () => t('In library', '已在库'),
  yearRampLabel: () => t('Older → Newer', '较早 → 较新'),
  pathFocusLabel: () => t('Path to seed', '溯源路径'),
  triageTopicPlaceholder: () => t('Filter by research topic or question…', '按研究主题或问题筛选…'),
  triageTopicLabel: () => t('Filter by research topic', '按研究主题筛选'),
  triageTagAll: () => t('All tags & topics', '全部标签与主题'),
  triageTagLabel: () => t('Filter by tag or topic', '按标签或主题筛选'),
  triageMatches: (n: number) => t(`Topic matches (${n})`, `主题匹配 (${n})`),
  triageAllLibrary: (n: number) => t(`All library (${n})`, `全部文献 (${n})`),
  triageAiRerank: () => t('AI Rerank', 'AI 重排'),
  triageReranking: () => t('Reranking…', '正在重排…'),
  triageRerankDegraded: () =>
    t(
      'AI Rerank unavailable. Configure a model in Connections.',
      'AI 重排暂不可用，请在连接设置中配置模型。'
    ),
  triageRerankDone: (n: number) =>
    t(`AI reranked ${n} paper${n === 1 ? '' : 's'}.`, `已完成 ${n} 篇文献 AI 重排。`),
  triageIncludeTop: (n: number) => t(`Include top ${n}`, `纳入前 ${n} 篇`),
  triageIncludeMatches: (n: number) => t(`Include matches (${n})`, `纳入匹配 (${n})`),
  triageSelectVisible: () => t('Select visible', '全选当前页'),
  triageSelectMatched: (n: number) => t(`Select matched (${n})`, `全选匹配 (${n})`),
  triageClearSel: () => t('Clear', '清空选择'),
  triageSelectedCount: (n: number) => t(`${n} selected`, `已选 ${n} 篇`),
  triageIncludeN: (n: number) => t(`Include (${n})`, `纳入 (${n})`),
  triageMaybeN: (n: number) => t(`Maybe (${n})`, `待定 (${n})`),
  triageExcludeN: (n: number) => t(`Exclude (${n})`, `排除 (${n})`),
  triageAiScreenN: (n: number) => t(`AI Screen Selected (${n})`, `AI 筛选已选 (${n})`),
  triageExtractN: (n: number) => t(`Extract Selected (${n})`, `提取已选 (${n})`),
  triageExportMdN: (n: number) => t(`Export MD (${n})`, `导出 MD (${n})`),
  triageExportCsvN: (n: number) => t(`Export CSV (${n})`, `导出 CSV (${n})`),
  triageMoveExcluded: () => t('Move to Excluded', '移至排除'),
  triageUnscreened: () => t('Unscreened', '未筛选'),
  triageUnscreenedPill: () => t('Unscreened', '未评分'),
  triageUnscreenedToggle: (n: number) => t(`Unscreened (${n})`, `未筛选 (${n})`),
  triageMaybeToggle: (n: number) => t(`Maybe (${n})`, `待定 (${n})`),
  triageIncludedToggle: (n: number) => t(`Included (${n})`, `已纳入 (${n})`),
  triageExcludedToggle: (n: number) => t(`Excluded (${n})`, `已排除 (${n})`),
  triageNonExcludedToggle: (n: number) => t(`All non-excluded (${n})`, `全部未排除 (${n})`),
  triageAllToggle: (n: number) => t(`All (${n})`, `全部 (${n})`),
  triagePilotN: (n: number) => t(`Pilot (${n})`, `Pilot 试跑 (${n})`),
  triageRunAllN: (n: number) => t(`Run all (${n})`, `全量提取 (${n})`),
  triageNoIncluded: (total: number) =>
    t(
      `0 of ${total} papers included. Mark papers as Yes in Screening or switch scope.`,
      `已纳入 0 / ${total} 篇。请在文献筛选中标记为“纳入”，或切换范围。`
    ),
  triageNoNonExcluded: (total: number) =>
    t(`0 of ${total} non-excluded papers.`, `未排除文献 0 / ${total} 篇。`),
  triageNoScreenFilter: (total: number) =>
    t(`0 of ${total} papers in this status.`, `当前筛选状态下有 0 / ${total} 篇文献。`),
  triageGoScreening: () => t('Go to Screening', '前往文献筛选'),
  triageShowing: (shown: number, filtered: number, total: number) =>
    shown === 0
      ? t(`0 of ${total} papers`, `0 / ${total} 篇文献`)
      : t(
          `Showing 1–${shown} of ${filtered} (${total} total)`,
          `显示 1–${shown} / ${filtered}（共 ${total} 篇）`
        ),
  triageShowMore: (step: number) => t(`Show more (+${step})`, `加载更多 (+${step})`),
  triageBulkUpdated: (n: number) =>
    t(`Updated ${n} paper${n === 1 ? '' : 's'}.`, `已更新 ${n} 篇文献。`),
  triageNoMatches: () =>
    t('No papers match the current topic or tag filter.', '当前主题或标签筛选下暂无匹配文献。'),
  triageShowAll: () => t('Show all papers', '显示全部文献'),
  triageSelectedBatch: (n: number) => t(`Selected batch (${n})`, `已选批次 (${n})`),
  triageBatchScopeLabel: () => t('Selected batch filter', '已选批次筛选'),
  triageBatchShowAll: () => t('Show all', '显示全部'),
  triageBatchShowAllTip: () =>
    t('Clear selected batch filter and show all papers', '清除已选批次筛选并显示全部文献'),
  triageBatchEmpty: () => t('Selected batch has no remaining papers.', '已选批次中暂无剩余文献。'),
  triageRelTitle: (score: number, ai: boolean, rationale?: string) => {
    const kind = ai ? t('AI relevance', 'AI 语义相关度') : t('Keyword relevance', '关键词相关度');
    return rationale ? `${kind} ${score}% — ${rationale}` : `${kind} ${score}%`;
  },
  libraryBulkBar: () => t('Bulk library actions', '批量操作'),
  libraryAddTag: () => t('Add tag', '添加标签'),
  libraryTagInput: () => t('Tag name…', '输入标签名…'),
  libraryApplyTag: () => t('Apply', '应用'),
  libraryOpenReview: () => t('Open in Review Table', '在筛选表中打开'),
  libraryDeleteN: (n: number) => t(`Delete (${n})`, `删除 (${n})`),
  libraryConfirmDeleteN: (n: number) => t(`Confirm delete (${n})`, `确认删除 (${n})`),
  libraryBulkTagged: (n: number, tag: string) =>
    t(
      `Tagged ${n} paper${n === 1 ? '' : 's'} with "${tag}".`,
      `已为 ${n} 篇文献添加标签“${tag}”。`
    ),
  libraryBulkUntagged: (n: number, tag: string) =>
    t(
      `Removed "${tag}" from ${n} paper${n === 1 ? '' : 's'}.`,
      `已从 ${n} 篇文献移除标签“${tag}”。`
    ),
  libraryAddMode: () => t('Add', '添加'),
  libraryRemoveMode: removeLabel,
  libraryBulkNoTags: () => t('No tags on selected papers.', '所选文献暂无标签。'),
  tagAddBtn: () => t('+ Tag', '+ 标签'),
  tagManageLabel: () => t('Manage tags', '管理标签'),
  tagRemoveLabel: (tag: string) => t(`Remove tag ${tag}`, `移除标签 ${tag}`),
  tagSearchPlaceholder: () => t('Add or create tag…', '输入或新建标签…'),
  tagCreate: (tag: string) => t(`Create "${tag}"`, `新建“${tag}”`),
  tagAiSuggest: () => t('AI Suggest', 'AI 推荐'),
  tagAiSuggesting: () => t('Suggesting…', '推荐中…'),
  tagSuggestedHeading: () => t('Suggested', '推荐标签'),
  tagLibraryHeading: () => t('Library tags', '已有标签'),
  tagNoMatches: () => t('No matching tags.', '无匹配标签。'),
  tagMoreHidden: (n: number) => t(`+${n} more — type to filter`, `还有 ${n} 个 — 输入关键词筛选`),
  tagLimitReached: () => t('Maximum 20 tags per paper.', '每篇文献最多添加 20 个标签。'),
  libraryBulkDeleted: (deleted: number, skipped: number) =>
    deleted > 0 && skipped > 0
      ? t(
          `Deleted ${deleted} paper${deleted === 1 ? '' : 's'} (${skipped} protected/skipped).`,
          `已删除 ${deleted} 篇文献（跳过 ${skipped} 篇受保护或已移除文献）。`
        )
      : deleted > 0
        ? t(`Deleted ${deleted} paper${deleted === 1 ? '' : 's'}.`, `已删除 ${deleted} 篇文献。`)
        : t('Protected sample paper cannot be deleted.', '内置示例论文不可删除。'),
  lcTopicsSection: () => t('Topics & Collections', '主题与合集'),
  lcSmartScope: () => t('Smart scope', '智能选篇'),
  lcTopMatching: (n: number) => t(`Top ${n} matching`, `最相关前 ${n} 篇`),
  lcStarred: () => t('Starred', '星标文献'),
  lcIncludedReview: () => t('Included (Review)', '已纳入（筛选表）'),
  lcShowMoreGroup: (rem: number) => t(`Show more (${rem} remaining)`, `展开更多（剩余 ${rem} 篇）`),
  lcSmartSelected: (n: number) =>
    t(`Selected ${n} paper${n === 1 ? '' : 's'}.`, `已选中 ${n} 篇文献。`),
  lcSmartEmpty: () => t('No papers match this quick scope.', '当前快捷范围下暂无匹配文献。'),
  reviewDraftUnsaved: () => t('Unsaved', '未保存'),
  reviewDraftDiscard: () => t('Discard', '放弃更改'),
  reviewDraftRetry: () => t('Retry', '重试'),
  reviewDraftEmptyError: () => t('Enter a value before saving.', '保存前请输入覆写内容。'),
  lcBranchesLabel: () => t('Conversation scopes', '对话范围分支'),
  lcBranchChip: (lead: string, papers: number, turns: number) =>
    `${lead ? (papers > 1 ? `${lead} +${papers - 1}` : lead) : t(`${papers} paper${papers === 1 ? '' : 's'}`, `${papers} 篇`)}${turns > 0 ? ` (${turns})` : t(' · new', ' · 新对话')}`,
  lcTurnScope: (papers: number) =>
    t(`${papers} paper${papers === 1 ? '' : 's'}`, `${papers} 篇文献`),
  lcTurnCapped: (cap: number, extra: number) =>
    t(`First ${cap} (+${extra})`, `前 ${cap} 篇 (+${extra})`),
  lcSaveTargetLabel: () => t('Save note to paper', '选择存入文献'),
  reviewStateNotRun: () => t('Not run', '未提取'),
  reviewStateAbstractOnly: () => t('Abstract only', '仅摘要'),
  reviewStateNotReported: () => t('Not reported', '未报告'),
  reviewStateFailed: () => t('Failed', '失败'),
  reviewQuoteLocatedPage: (page: number) =>
    t(`◇ Quote located on p. ${page}`, `◇ 引句已定位于第 ${page} 页`),
  reviewQuoteLocatedAbstract: () => t('◇ Quote located in abstract', '◇ 引句已定位于摘要'),
  reviewQuoteLocated: () => t('◇ Quote located', '◇ 引句已定位'),
  reviewQuoteUnlocated: () => t('⚠ Quote not located', '⚠ 引句未定位'),
  reviewQuoteNone: () => t('⚠ No quote captured', '⚠ 未捕获引句'),
  reviewHumanPending: () => t('Awaiting human verification', '待人工核实'),
  reviewHumanVerified: () => t('✓ Human verified', '✓ 已人工核实'),
  reviewHumanVerifiedManual: () =>
    t('✓ Human verified · Manual override', '✓ 已人工核实 · 人工覆写'),
  reviewVerifyAction: () => t('Verify value & conditions', '确认数值与条件'),
  reviewUnverifyAction: () => t('Unverify', '取消核实'),
  reviewUnverifyHint: () => t('Click to mark as awaiting human verification', '点击取消人工核实'),
  reviewOpenPaper: () => t('Open paper ↗', '打开文献 ↗'),
  reviewOpenAbstract: () => t('Open Abstract ↗', '打开摘要 ↗'),
  reviewJumpPage: (page: number) => t(`Jump to p. ${page} ↗`, `跳原文第 ${page} 页 ↗`),
  edgesToggle: (n: number) => (n > 0 ? t(`Edges (${n})`, `关系 (${n})`) : t('Edges', '关系')),
  edgesMobileTab: () => t('Edges', '关系'),
  edgesHeading: () => t('Citation edges', '引文关系清单'),
  edgesClose: () => t('Close edges panel', '关闭关系清单'),
  edgesTip: () =>
    t(
      'Inspect why papers are connected: direct citations, co-citations, bibliographic coupling, or similarity recommendations with source provider.',
      '查看文献间的关联依据：直接引用、共被引、文献耦合或相似推荐及其来源服务。'
    ),
  edgesEmpty: () => t('No edges match the current filter.', '当前筛选下暂无关联边。'),
  edgesFilterNode: (name: string) => t(`Connected to ${name}`, `关联：${name}`),
  edgesClearNodeFilter: () => t('Clear paper filter', '清除文献筛选'),
  edgeRelCites: () => t('Cites', '引用'),
  edgeRelCoCited: () => t('Co-cited', '共被引'),
  edgeRelBibCoupling: () => t('Bib coupling', '文献耦合'),
  edgeRelSimilar: () => t('Similar', '相似推荐'),
  edgeDirDirect: () => t('Source cites target', '源文献引用目标文献'),
  edgeDirUndirected: () => t('Undirected peer relation', '无向关联关系'),
  edgeProviderLocal: () => t('Local', '本地'),
  edgeBasisDirect: () => t('Direct citation', '直接引用'),
  edgeBasisCoCited: (n: number) =>
    t(`Co-cited by ${n} paper${n === 1 ? '' : 's'}`, `被 ${n} 篇文献共引`),
  edgeBasisBibCoupling: (n: number) =>
    t(`${n} shared reference${n === 1 ? '' : 's'}`, `共享 ${n} 篇参考文献`),
  edgeBasisSeeds: (seeds: string) => t(`Recommended from ${seeds}`, `基于种子推荐：${seeds}`),
  edgeBasisS2: () => t('Semantic Scholar similarity', 'Semantic Scholar 相似推荐'),
  edgeBasisOaRelated: () => t('OpenAlex related works', 'OpenAlex 相关文献'),
  edgeSharedRefsDetail: (n: number, items: string) =>
    t(`Shared references (${n}): ${items}`, `共享参考文献 (${n})：${items}`),
  edgeCoCitersDetail: (n: number, items: string) =>
    t(`Co-citing papers (${n}): ${items}`, `共引文献 (${n})：${items}`),
  edgeSeedsDetail: (n: number, items: string) =>
    t(`Seed set (${n}): ${items}`, `种子文献 (${n})：${items}`),
  edgeInspectPaper: () => t('Inspect paper', '查看详情')
};
