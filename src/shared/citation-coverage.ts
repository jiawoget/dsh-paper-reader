import type {
  CitationCoverage,
  CitationDirection,
  CitationStance,
  CitationStatement,
  CitationTallies
} from './citation-stance-types.js';

interface CitationCoverageOptions {
  scope?: CitationCoverage['scope'];
  offline?: boolean;
  fromCache?: boolean;
  hasCachedExternal?: boolean;
}

interface StanceCountDisplay {
  text: string;
  detail: string;
  pending: boolean;
}

const STANCE_EN: Record<CitationStance, string> = {
  supporting: 'Supporting',
  extending: 'Extending',
  contrasting: 'Contrasting',
  mentioning: 'Mentioning',
  unclassified: 'Unclassified'
};
const STANCE_ZH: Record<CitationStance, string> = {
  supporting: '支持',
  extending: '拓展',
  contrasting: '反驳',
  mentioning: '提及',
  unclassified: '未分类'
};

const normTitleKey = (s?: string): string =>
  (s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const paperKeyOf = (s: CitationStatement): string => {
  const doi = s.citingDoi?.trim();
  const arxiv = s.citingArxiv?.trim();
  const docId = s.citingDocId?.trim();
  const nt = normTitleKey(s.citingTitle);
  return doi
    ? 'doi:' + doi.toLowerCase()
    : arxiv
      ? 'arxiv:' + arxiv.toLowerCase()
      : docId
        ? 'doc:' + docId
        : nt
          ? 'title:' + nt
          : s.citingKey.replace(/#\d+$/, '');
};

const resolveCoverageState = (
  total: number,
  classified: number
): CitationCoverage['coverageState'] =>
  total === 0
    ? 'none'
    : classified === 0
      ? 'unclassified'
      : classified < total
        ? 'partial'
        : 'complete';

export function computeCitationTallies(statements: readonly CitationStatement[]): CitationTallies {
  const papers = new Set<string>();
  const c = {
    supporting: 0,
    extending: 0,
    contrasting: 0,
    mentioning: 0,
    unclassified: 0,
    localBackCitations: 0
  };
  for (const s of statements) {
    papers.add(paperKeyOf(s));
    if (s.source === 'local') {
      c.localBackCitations++;
    }
    c[s.stance]++;
  }
  return { citingPapers: papers.size, citationStatements: statements.length, ...c };
}

export function computeCitationCoverage(
  items: readonly CitationStatement[],
  opts?: CitationCoverageOptions
): CitationCoverage {
  const papers = new Set<string>();
  let readableContexts = 0;
  let classifiedCount = 0;
  for (const s of items) {
    papers.add(paperKeyOf(s));
    if (s.context.trim().length > 0) {
      readableContexts++;
    }
    if (s.stance !== 'unclassified') {
      classifiedCount++;
    }
  }
  const totalStatements = items.length;
  const missingContexts = totalStatements - readableContexts;
  const unclassifiedCount = totalStatements - classifiedCount;
  const scope: CitationCoverage['scope'] =
    opts?.scope ??
    (opts?.offline
      ? 'local_only'
      : opts?.fromCache
        ? 'cached_external'
        : opts?.offline === false
          ? 'external_and_local'
          : opts?.hasCachedExternal !== undefined
            ? opts.hasCachedExternal
              ? 'cached_external'
              : 'local_only'
            : items.some(s => s.source !== 'local')
              ? 'external_and_local'
              : 'local_only');
  return {
    citingPapers: papers.size,
    totalStatements,
    readableContexts,
    missingContexts,
    classifiedCount,
    unclassifiedCount,
    coverageState: resolveCoverageState(totalStatements, classifiedCount),
    scope
  };
}

export function coverageFromTallies(
  tallies: CitationTallies,
  hasCachedExternal: boolean
): CitationCoverage {
  const totalStatements = tallies.citationStatements;
  const unclassifiedCount = Math.min(totalStatements, tallies.unclassified);
  const classifiedCount = Math.max(0, totalStatements - unclassifiedCount);
  return {
    citingPapers: tallies.citingPapers,
    totalStatements,
    readableContexts: classifiedCount,
    missingContexts: unclassifiedCount,
    classifiedCount,
    unclassifiedCount,
    coverageState: resolveCoverageState(totalStatements, classifiedCount),
    scope: hasCachedExternal ? 'cached_external' : 'local_only'
  };
}

export function formatCitationCoverageSummary(
  coverage: CitationCoverage,
  zh: boolean,
  direction: CitationDirection = 'cited_by'
): string {
  const p = coverage.citingPapers;
  const n = coverage.totalStatements;
  const c = coverage.classifiedCount;
  if (zh) {
    const pLabel = direction === 'references' ? '篇参考文献' : '篇施引论文';
    return n === 0
      ? `${p} ${pLabel} · 0 条记录`
      : `${p} ${pLabel} · ${n} 条记录 · 已分类 ${c}/${n}`;
  }
  const pWord =
    direction === 'references'
      ? p === 1
        ? 'referenced paper'
        : 'referenced papers'
      : p === 1
        ? 'citing paper'
        : 'citing papers';
  return n === 0
    ? `${p} ${pWord} · 0 statements`
    : `${p} ${pWord} · ${n} ${n === 1 ? 'statement' : 'statements'} · ${c}/${n} classified`;
}

export function formatCitationCoverageNote(
  coverage: CitationCoverage,
  degraded: readonly string[],
  zh: boolean
): string {
  const parts: string[] = [];
  const llmDown = degraded.includes('llm');
  const pendingWithCtx = Math.max(0, coverage.unclassifiedCount - coverage.missingContexts);
  if (coverage.missingContexts > 0) {
    parts.push(
      zh
        ? `${coverage.missingContexts} 条缺少上游语境`
        : `${coverage.missingContexts} missing upstream context`
    );
  }
  if (llmDown) {
    parts.push(
      pendingWithCtx > 0
        ? zh
          ? `${pendingWithCtx} 条待判断（分类模型暂不可用）`
          : `${pendingWithCtx} pending (AI classifier unavailable)`
        : zh
          ? '分类模型暂不可用'
          : 'AI classifier unavailable'
    );
  } else if (pendingWithCtx > 0) {
    parts.push(zh ? `${pendingWithCtx} 条待判断` : `${pendingWithCtx} pending classification`);
  }
  if (coverage.scope === 'local_only') {
    parts.push(zh ? '仅本地文献库范围' : 'Local library only');
  }
  return parts.join(' · ');
}

export function formatStanceCount(
  stance: CitationStance,
  count: number,
  coverage: CitationCoverage,
  zh: boolean
): StanceCountDisplay {
  if (stance === 'unclassified') {
    const uncMissing = Math.min(count, coverage.missingContexts);
    const detail =
      count === 0
        ? zh
          ? '未分类 0 条'
          : '0 unclassified'
        : uncMissing > 0 && uncMissing === count
          ? zh
            ? `${count} 条未分类（缺少上游语境）`
            : `${count} unclassified (missing upstream context)`
          : uncMissing > 0
            ? zh
              ? `${count} 条未分类（${uncMissing} 条缺语境）`
              : `${count} unclassified (${uncMissing} missing context)`
            : zh
              ? `${count} 条待判断`
              : `${count} pending classification`;
    return { text: String(count), detail, pending: false };
  }
  if (coverage.classifiedCount === 0 && coverage.unclassifiedCount > 0) {
    return {
      text: zh ? '待判断' : 'Pending',
      detail: zh
        ? `待判断（已分类 0/${coverage.totalStatements}）`
        : `Pending (0/${coverage.totalStatements} classified)`,
      pending: true
    };
  }
  if (coverage.coverageState === 'partial') {
    return {
      text: String(count),
      detail: zh
        ? `已分类 ${coverage.classifiedCount} 条中${STANCE_ZH[stance]} ${count} 条（${coverage.unclassifiedCount} 条待判）`
        : `${count} of ${coverage.classifiedCount} classified (${coverage.unclassifiedCount} pending)`,
      pending: false
    };
  }
  if (coverage.coverageState === 'complete') {
    return {
      text: String(count),
      detail: zh
        ? `已分类 ${coverage.classifiedCount} 条中${STANCE_ZH[stance]} ${count} 条`
        : `${count} of ${coverage.classifiedCount} classified`,
      pending: false
    };
  }
  return {
    text: '0',
    detail: zh ? `${STANCE_ZH[stance]} 0 条` : `${STANCE_EN[stance]}: 0`,
    pending: false
  };
}
