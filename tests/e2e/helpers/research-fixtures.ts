import type { CitationStatement } from '../../../src/shared/citation-stance-types.js';
import type { AbstractSeedSpec } from './research-routes.js';

export type TrendCellSpec = [
  number,
  number | null,
  number | null,
  boolean,
  number,
  ('ok' | 'missing' | 'ytd')?
];

export const TWO_ABSTRACT_SEEDS: readonly AbstractSeedSpec[] = [
  {
    title: 'FlashAttention: Fast and Memory-Efficient Attention',
    authors: 'Tri Dao; Christopher Re',
    year: '2022',
    doi: '10.48550/arXiv.2205.14135',
    abstract: 'IO-aware exact attention.'
  },
  {
    title: 'Draft-Verify Decoding for Fast LLMs',
    authors: 'Jane Doe; John Roe',
    year: '2025',
    abstract: 'Speculative decoding accelerates generation.'
  }
];

export function adaptiveBlockSeed(yr = new Date().getFullYear()): AbstractSeedSpec {
  return {
    title: 'Adaptive Block Scheduling for Serving Pipelines',
    authors: 'Dana Park; Woosuk Kwon',
    year: String(yr - 1),
    doi: '10.1000/adaptive-kv',
    abstract:
      'Building on arXiv:2309.06180 PagedAttention, we observe high page-table lookup latency under heterogeneous request batches.'
  };
}

export function mkPaper(
  id: string,
  title: string,
  authors: string[],
  year: number,
  extra: Record<string, unknown> = {}
) {
  return {
    id,
    openAlexId: id,
    title,
    authors,
    firstAuthor: authors[0] ?? '',
    lastAuthor: authors.at(-1) ?? '',
    year,
    citationCount: 100,
    source: 'openalex' as const,
    inLibrary: false,
    ...extra
  };
}

export function mkStmt(
  partial: Partial<CitationStatement> &
    Pick<CitationStatement, 'citingKey' | 'source' | 'citingTitle' | 'stance'>
): CitationStatement {
  return {
    targetKey: 'arxiv:2309.06180',
    direction: 'cited_by',
    docId: 'pagedattention',
    citingAuthors: ['Ada Lovelace'],
    section: 'Results',
    context: 'PagedAttention divides the KV cache into blocks.',
    rationale: 'Grounded snippet.',
    isInfluential: false,
    isSelfCitation: false,
    manualOverride: false,
    updatedAt: '2026-01-01T00:00:00Z',
    ...partial
  };
}

function resolveCellStatus(
  year: number,
  volume: number | null,
  explicit?: 'ok' | 'missing' | 'ytd'
): 'ok' | 'missing' | 'ytd' {
  if (explicit) {
    return explicit;
  }
  if (volume === null) {
    return 'missing';
  }
  return year === 2026 ? 'ytd' : 'ok';
}

export function mkTrendsCells(spec: readonly TrendCellSpec[]) {
  return spec.map(([year, volume, yoyGrowth, lowBase, citationHeat, st]) => ({
    year,
    volume,
    status: resolveCellStatus(year, volume, st),
    ...(st === 'missing' ? { error: 'HTTP 500' } : {}),
    isYtd: year === 2026,
    yoyGrowth,
    lowBase,
    citations: citationHeat * 20,
    citationHeat
  }));
}

const CLUSTER_SPECS: readonly [string, string, string, number, number, string][] = [
  ['W5', 'FlashAttention-2 Hardware Tiling', 'Tri Dao', 2023, 1600, 'Flash Attention'],
  ['W6', 'Speculative Decoding Draft Trees', 'Chen Li', 2024, 640, 'Speculative Decoding'],
  [
    'W7',
    'Parallel Speculative Decoding Verification',
    'Mina Sun',
    2025,
    220,
    'Speculative Decoding'
  ],
  ['W8', 'Weight Quantization Kernels INT4', 'Leo Wu', 2024, 380, 'Weight Quantization'],
  ['W10', 'SmoothQuant Weight Quantization Scaling', 'Kai Tan', 2023, 950, 'Weight Quantization']
];

const CLUSTER_EDGES = [
  { source: 'W2', target: 'W5', kind: 'cites', weight: 1 },
  { source: 'W6', target: 'W7', kind: 'cites', weight: 1 },
  { source: 'W8', target: 'W10', kind: 'cites', weight: 1 },
  { source: 'W5', target: 'W6', kind: 'related', weight: 0.25 },
  { source: 'W7', target: 'W8', kind: 'related', weight: 0.2 }
];

export function buildGraphFixtures(localDocId = 'local-alt', yr = new Date().getFullYear()) {
  const seedP = mkPaper(
    'W1',
    'PagedAttention: Efficient Memory Management',
    ['Woosuk Kwon', 'Ion Stoica'],
    2023,
    {
      venue: 'SOSP',
      doi: '10.1145/3600006.3613165',
      citationCount: 900,
      inLibrary: true,
      docId: 'pagedattention',
      abstract: 'Seed paper abstract.'
    }
  );
  const mapAlt = mkPaper(
    'W9',
    'Adaptive Block Scheduling for Serving Pipelines',
    ['Dana Park'],
    yr - 1,
    {
      citationCount: 120,
      inLibrary: true,
      docId: localDocId
    }
  );
  const mapNbr = mkPaper('W2', 'FlashAttention', ['Tri Dao'], 2022, { citationCount: 2400 });
  const mapArxiv = mkPaper('W4', 'Lean4Agent: Formal Modeling', ['Jane Doe'], 2026, {
    arxivId: '2606.06523v3',
    oaPdfUrl: 'https://arxiv.org/pdf/2606.06523v3.pdf',
    citationCount: 40,
    source: 'arxiv' as const
  });
  const mapFar = mkPaper('W3', 'Unrelated Kernel Paper', ['Sam Lee'], 2021, { citationCount: 30 });
  const clusterNodes = CLUSTER_SPECS.map(([id, title, author, year, citationCount, topic]) =>
    mkPaper(id, title, [author], year, { citationCount, topic })
  );
  return { seedP, mapAlt, mapNbr, mapArxiv, mapFar, clusterNodes, clusterEdges: CLUSTER_EDGES };
}

type ShortStmtSpec = [
  string,
  string,
  CitationStatement['stance'],
  CitationStatement['section'],
  string?
];

function mkOaStmts(targetKey: string, docId: string | undefined, rows: readonly ShortStmtSpec[]) {
  return rows.map(([citingKey, citingTitle, stance, section, rationale]) =>
    mkStmt({
      targetKey,
      docId,
      citingKey,
      source: 'openalex',
      citingTitle,
      stance,
      section,
      ...(rationale !== undefined ? { rationale } : {})
    })
  );
}

const LONG_CONTRAST_CTX =
  'Unlike Kwon et al. (2023), PagedAttention incurs noticeable page-table indirection overhead on very long multi-turn prompts and degrades throughput when batch sequences mix short chat queries with 32k-token document contexts across heterogeneous worker GPUs in production serving clusters.';

export function buildCitationFixtures(localDocId: string, yr = new Date().getFullYear()) {
  const target = {
    targetKey: 'arxiv:2309.06180',
    docId: 'pagedattention',
    title: 'PagedAttention: Efficient Memory Management',
    authors: ['Woosuk Kwon', 'Zhuohan Li'],
    year: 2023,
    arxivId: '2309.06180',
    sciteUrl: 'https://scite.ai/search?q=PagedAttention'
  };
  const citedStmts: CitationStatement[] = [
    mkStmt({
      citingKey: `local:${localDocId}:p1`,
      source: 'local',
      citingDocId: localDocId,
      citingPage: 1,
      citingTitle: 'Adaptive Block Scheduling for Serving Pipelines',
      citingAuthors: ['Dana Park', 'Woosuk Kwon'],
      citingYear: yr - 1,
      section: 'Methods',
      context: LONG_CONTRAST_CTX,
      stance: 'contrasting',
      rationale: 'Notes lookup overhead.',
      isInfluential: true,
      isSelfCitation: true
    }),
    mkStmt({
      citingKey: 'local:pagedattention:p6',
      source: 'local',
      citingDocId: 'pagedattention',
      citingPage: 6,
      citingTitle: 'Local Block Table Verification Note',
      citingAuthors: ['Elena Cho'],
      citingYear: yr,
      stance: 'supporting',
      rationale: 'Validates block tables.'
    }),
    mkStmt({
      citingKey: 's2:ext1',
      source: 's2',
      citingTitle: 'Disaggregated Prefix Paging',
      citingAuthors: ['Sam Patel'],
      citingYear: yr - 1,
      citingDoi: '10.1000/disagg-prefix',
      section: 'Introduction',
      context: 'We extend PagedAttention with prefix-aware remote KV pools.',
      stance: 'extending',
      rationale: 'Extends paging.',
      isInfluential: true
    }),
    mkStmt({
      citingKey: 's2:ext1#1',
      source: 's2',
      citingTitle: 'Disaggregated Prefix Paging',
      citingAuthors: ['Sam Patel'],
      citingYear: yr - 1,
      citingDoi: '10.1000/disagg-prefix',
      section: 'Discussion',
      context: 'PagedAttention is widely deployed in LLM serving frameworks.',
      stance: 'mentioning',
      rationale: 'Background mention.'
    }),
    mkStmt({
      citingKey: 's2:noctx',
      source: 's2',
      citingTitle: 'Survey of Inference Engines',
      citingAuthors: ['Lin Wu'],
      citingYear: yr - 5,
      citingDoi: '10.1000/survey-inf',
      section: 'Unknown',
      context: '',
      stance: 'unclassified',
      rationale: ''
    })
  ];
  const refStmts = [
    mkStmt({
      direction: 'references',
      citingKey: 'local:ref1:p6',
      source: 'local',
      citingDocId: localDocId,
      citingPage: 6,
      citingTitle: 'Orca: Iteration-Level Scheduling',
      citingAuthors: ['Gyeong-In Yu'],
      citingYear: 2022,
      section: 'Introduction',
      context: 'Continuous batching from Orca motivates paged KV management.',
      stance: 'extending',
      rationale: 'Builds on Orca.'
    })
  ];
  const paperBTarget = {
    targetKey: 'doi:10.1000/adaptive-kv',
    docId: localDocId,
    title: 'Adaptive Block Scheduling for Serving Pipelines',
    authors: ['Dana Park'],
    year: yr - 1,
    doi: '10.1000/adaptive-kv',
    sciteUrl: 'https://scite.ai/search?q=Adaptive'
  };
  const extTarget = {
    targetKey: 'arxiv:1706.03762',
    title: 'Attention Is All You Need',
    authors: ['Ashish Vaswani'],
    year: 2017,
    arxivId: '1706.03762',
    sciteUrl: 'https://scite.ai/search?q=Attention'
  };
  const directDoiTarget = {
    targetKey: 'doi:10.1000/ext-direct',
    title: 'Direct DOI Benchmark Paper',
    authors: ['Grace Hopper'],
    year: 2024,
    doi: '10.1000/ext-direct',
    sciteUrl: 'https://scite.ai/reports/10.1000%2Fext-direct'
  };
  return {
    target,
    citedStmts,
    refStmts,
    paperBTarget,
    paperBStmts: mkOaStmts(paperBTarget.targetKey, localDocId, [
      ['oa:b1', 'Paper B Support One', 'supporting', 'Results'],
      ['oa:b2', 'Paper B Mention Two', 'mentioning', 'Discussion']
    ]),
    extTarget,
    extStmts: mkOaStmts(extTarget.targetKey, undefined, [
      ['oa:att1', 'BERT Pre-training', 'extending', 'Introduction']
    ]),
    directDoiTarget,
    directDoiStmts: mkOaStmts(directDoiTarget.targetKey, undefined, [
      ['oa:dir1', 'Followup on Direct DOI', 'unclassified', 'Results', ''],
      ['oa:dir2', 'Second Direct DOI Citer', 'unclassified', 'Discussion', '']
    ])
  };
}
