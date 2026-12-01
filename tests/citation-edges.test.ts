import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { buildCitationGraphEdges } from '../src/shared/graph-layout.js';
import type { GraphEdge, GraphNode } from '../src/shared/types.js';
import { exploreCitationGraph } from '../src/server/academic-graph.js';
import { ensureResearchSchema } from '../src/server/research-store.js';
import {
  formatEdgeBasis,
  formatEdgeProviderLabel,
  formatEdgeRelationLabel,
  graphEdgeKey,
  resolveEdgeMeta
} from '../src/reader/research/citation-edge-list.js';

import { makeOaWork } from './helpers/fixtures.js';

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const makeOa = (
  id: string,
  title: string,
  year: number,
  citations: number,
  refs: string[] = [],
  extra: Record<string, unknown> = {}
) => makeOaWork(id, title, year, citations, refs, ['Alice Smith'], extra);

const mkNode = (id: string, isSeed = false, extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  openAlexId: id.startsWith('W') ? id : undefined,
  title: `Paper ${id}`,
  authors: [`Author ${id}`],
  firstAuthor: `Author ${id}`,
  lastAuthor: `Author ${id}`,
  year: 2023,
  citationCount: 50,
  source: 'openalex',
  isSeed,
  ...extra
});

test('buildCitationGraphEdges persists direct_citation, co_citation, bib_coupling, and external_rec metadata order-invariantly', () => {
  const nodes = [
    mkNode('W1', true),
    mkNode('W2'),
    mkNode('W3'),
    mkNode('W4'),
    mkNode('W5'),
    mkNode('W6'),
    mkNode('ISO')
  ];
  const refs = new Map<string, string[]>([
    ['W1', ['W2', 'W3']],
    ['W4', ['W2', 'W3']],
    ['W5', ['EXT1', 'EXT2', 'EXT3']],
    ['W6', ['EXT1', 'EXT2', 'EXT3']]
  ]);
  const fallbacks: GraphEdge[] = [
    {
      source: 'W1',
      target: 'ISO',
      kind: 'related',
      relationType: 'external_rec',
      direction: 'undirected',
      provider: 's2',
      seedIds: ['W9', 'W1'],
      reason: 'Semantic Scholar similar recommendations'
    }
  ];
  const forward = buildCitationGraphEdges(nodes, refs, new Map([['W1', ['W6']]]), fallbacks);
  assert.deepEqual(
    forward,
    buildCitationGraphEdges([...nodes].reverse(), refs, new Map([['W1', ['W6']]]), fallbacks)
  );

  const direct = forward.find(e => e.source === 'W1' && e.target === 'W2');
  assert.deepEqual(
    [direct?.relationType, direct?.direction, direct?.provider, direct?.reason],
    ['direct_citation', 'source_cites_target', 'openalex', 'Direct citation']
  );

  const coCited = forward.find(e => e.source === 'W2' && e.target === 'W3');
  assert.deepEqual(
    [
      coCited?.relationType,
      coCited?.direction,
      coCited?.provider,
      coCited?.sharedCount,
      coCited?.sharedPapers,
      coCited?.reason
    ],
    ['co_citation', 'undirected', 'openalex', 2, ['W1', 'W4'], 'Co-cited by 2 papers']
  );

  const bib = forward.find(e => e.source === 'W5' && e.target === 'W6');
  assert.deepEqual(
    [
      bib?.relationType,
      bib?.direction,
      bib?.provider,
      bib?.sharedCount,
      bib?.sharedPapers,
      bib?.reason
    ],
    ['bib_coupling', 'undirected', 'openalex', 3, ['EXT1', 'EXT2', 'EXT3'], '3 shared references']
  );

  const oaRec = forward.find(e => e.source === 'W1' && e.target === 'W6');
  assert.deepEqual(
    [oaRec?.relationType, oaRec?.direction, oaRec?.provider, oaRec?.seedIds],
    ['external_rec', 'undirected', 'openalex', ['W1']]
  );

  const s2Rec = forward.find(e => e.source === 'W1' && e.target === 'ISO');
  assert.deepEqual(
    [s2Rec?.relationType, s2Rec?.direction, s2Rec?.provider, s2Rec?.seedIds],
    ['external_rec', 'undirected', 's2', ['W1', 'W9']]
  );
});

test('exploreCitationGraph enforces exact Earlier vs Later direction and multi-seed order invariance across S2 and OpenAlex fallback', async () => {
  const s2Bodies: string[] = [];
  const runScenario = async (
    seeds: string[],
    direction: 'earlier' | 'later' | 'similar',
    failS2 = false
  ) => {
    const db = new DatabaseSync(':memory:');
    ensureResearchSchema(db);
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/works/W1?')) {
        return jsonRes(
          makeOa('W1', 'Seed One', 2022, 300, ['W100', 'W101'], {
            doi: 'https://doi.org/10.1000/s1',
            related_works: ['https://openalex.org/W300']
          })
        );
      }
      if (url.includes('/works/W2?')) {
        return jsonRes(
          makeOa('W2', 'Seed Two', 2023, 250, ['W101', 'W102'], {
            doi: 'https://doi.org/10.1000/s2',
            related_works: ['https://openalex.org/W300']
          })
        );
      }
      if (url.includes('filter=openalex')) {
        const ids = decodeURIComponent(new URL(url).searchParams.get('filter') ?? '')
          .replace('openalex:', '')
          .split('|')
          .filter(Boolean);
        return jsonRes({ results: ids.map(id => makeOa(id, `Work ${id}`, 2020, 80)) });
      }
      if (url.includes('filter=cites')) {
        return jsonRes({
          results: [
            makeOa('W200', 'Citer 200', 2024, 90, ['W1']),
            makeOa('W201', 'Citer 201', 2025, 40, ['W2', 'W200'])
          ]
        });
      }
      if (url.includes('recommendations/v1/papers')) {
        s2Bodies.push(String(init?.body ?? ''));
        return failS2
          ? jsonRes({}, 429)
          : jsonRes({
              recommendedPapers: [
                {
                  paperId: 'S2REC1',
                  title: 'Similar Rec One',
                  year: 2024,
                  citationCount: 70,
                  authors: [{ name: 'Eva Chen' }]
                },
                {
                  paperId: 'S2REC2',
                  title: 'Similar Rec Two',
                  year: 2025,
                  citationCount: 55,
                  authors: [{ name: 'Max Wu' }]
                }
              ]
            });
      }
      return jsonRes({ results: [] });
    };
    try {
      return await exploreCitationGraph(
        { seeds, direction, limit: 25 },
        { withDb: (_, run) => run(db), fetchFn, sleepFn: async () => {} }
      );
    } finally {
      db.close();
    }
  };

  const earlierAB = await runScenario(['W1', 'W2'], 'earlier');
  const earlierBA = await runScenario(['W2', 'W1'], 'earlier');
  assert.deepEqual(earlierAB.edges, earlierBA.edges);
  assert.ok(
    earlierAB.edges.some(
      e =>
        e.source === 'W1' &&
        e.target === 'W101' &&
        e.relationType === 'direct_citation' &&
        e.direction === 'source_cites_target'
    )
  );
  assert.ok(
    earlierAB.edges.some(
      e =>
        e.source === 'W2' &&
        e.target === 'W101' &&
        e.relationType === 'direct_citation' &&
        e.direction === 'source_cites_target'
    )
  );

  const laterAB = await runScenario(['W1', 'W2'], 'later');
  const laterBA = await runScenario(['W2', 'W1'], 'later');
  assert.deepEqual(laterAB.edges, laterBA.edges);
  assert.ok(
    laterAB.edges.some(
      e =>
        e.source === 'W200' &&
        e.target === 'W1' &&
        e.relationType === 'direct_citation' &&
        e.direction === 'source_cites_target'
    )
  );
  assert.ok(
    laterAB.edges.some(
      e =>
        e.source === 'W201' &&
        e.target === 'W200' &&
        e.relationType === 'direct_citation' &&
        e.direction === 'source_cites_target'
    )
  );

  const simAB = await runScenario(['W1', 'W2'], 'similar');
  const simBA = await runScenario(['W2', 'W1'], 'similar');
  assert.equal(s2Bodies.length, 2);
  assert.equal(s2Bodies[0], s2Bodies[1]);
  assert.deepEqual(simAB.edges, simBA.edges);
  const s2Edge = simAB.edges.find(e => e.target === 'S2REC1');
  assert.deepEqual(
    [s2Edge?.relationType, s2Edge?.direction, s2Edge?.provider, s2Edge?.seedIds],
    ['external_rec', 'undirected', 's2', ['W1', 'W2']]
  );

  const fbAB = await runScenario(['W1', 'W2'], 'similar', true);
  const fbBA = await runScenario(['W2', 'W1'], 'similar', true);
  assert.ok(fbAB.degraded.includes('s2') && fbBA.degraded.includes('s2'));
  assert.deepEqual(fbAB.edges, fbBA.edges);
  const oaEdge = fbAB.edges.find(e => e.target === 'W300');
  assert.deepEqual(
    [oaEdge?.relationType, oaEdge?.provider, oaEdge?.direction],
    ['external_rec', 'openalex', 'undirected']
  );
});

test('exploreCitationGraph EuropePMC fallback preserves direct citation direction and provider attribution on OpenAlex outage', async () => {
  const runEpmc = async (direction: 'earlier' | 'later') => {
    const db = new DatabaseSync(':memory:');
    ensureResearchSchema(db);
    const fetchFn: typeof fetch = async input => {
      const url = String(input);
      if (url.includes('api.openalex.org')) {
        return jsonRes({}, 429);
      }
      if (url.includes('europepmc') && url.includes('search?')) {
        return jsonRes({
          resultList: {
            result: [
              {
                pmid: '12345',
                title: 'Clinical Seed',
                pubYear: '2023',
                authorString: 'Dr. Seed',
                citedByCount: '12'
              }
            ]
          }
        });
      }
      if (url.includes('/MED/12345/references')) {
        return jsonRes({
          referenceList: {
            reference: [
              {
                id: '67890',
                title: 'Prior Clinical Work',
                pubYear: '2020',
                authorString: 'Dr. Prior'
              }
            ]
          }
        });
      }
      if (url.includes('/MED/12345/citations')) {
        return jsonRes({
          citationList: {
            citation: [
              {
                id: '99999',
                title: 'Followup Clinical Trial',
                pubYear: '2025',
                authorString: 'Dr. Follow'
              }
            ]
          }
        });
      }
      return jsonRes({}, 404);
    };
    try {
      return await exploreCitationGraph(
        { seeds: ['PMID:12345'], direction, limit: 25 },
        { withDb: (_, run) => run(db), fetchFn, sleepFn: async () => {} }
      );
    } finally {
      db.close();
    }
  };
  const earlier = await runEpmc('earlier');
  const later = await runEpmc('later');
  assert.ok(earlier.degraded.includes('openalex') && later.degraded.includes('openalex'));
  assert.deepEqual(
    [
      earlier.edges[0]?.source,
      earlier.edges[0]?.target,
      earlier.edges[0]?.relationType,
      earlier.edges[0]?.direction,
      earlier.edges[0]?.provider
    ],
    ['pmid:12345', 'pmid:67890', 'direct_citation', 'source_cites_target', 'europepmc']
  );
  assert.deepEqual(
    [
      later.edges[0]?.source,
      later.edges[0]?.target,
      later.edges[0]?.relationType,
      later.edges[0]?.direction,
      later.edges[0]?.provider
    ],
    ['pmid:99999', 'pmid:12345', 'direct_citation', 'source_cites_target', 'europepmc']
  );
});

test('citation-edge-list helpers normalize legacy edges and format relation, provider, and basis strings', () => {
  const nodeMap = new Map<string, GraphNode>([
    ['W1', mkNode('W1', true, { firstAuthor: 'Woosuk Kwon', year: 2023 })],
    ['W2', mkNode('W2', false, { firstAuthor: 'Tri Dao', year: 2022, source: 's2' })]
  ]);
  const legacyCites = resolveEdgeMeta({ source: 'W1', target: 'W2', kind: 'cites' }, nodeMap);
  assert.deepEqual(
    [
      legacyCites.key,
      legacyCites.relationType,
      legacyCites.direction,
      legacyCites.provider,
      formatEdgeRelationLabel(legacyCites.relationType),
      formatEdgeProviderLabel(legacyCites.provider),
      formatEdgeBasis(legacyCites, nodeMap)
    ],
    [
      graphEdgeKey({ source: 'W1', target: 'W2', kind: 'cites' }),
      'direct_citation',
      'source_cites_target',
      'openalex',
      'Cites',
      'OpenAlex',
      'Direct citation'
    ]
  );

  const coMeta = resolveEdgeMeta(
    {
      source: 'W1',
      target: 'W2',
      kind: 'related',
      relationType: 'co_citation',
      sharedCount: 3,
      sharedPapers: ['W9', 'W8']
    },
    nodeMap
  );
  assert.deepEqual(
    [
      formatEdgeRelationLabel(coMeta.relationType),
      formatEdgeBasis(coMeta, nodeMap),
      coMeta.sharedPapers
    ],
    ['Co-cited', 'Co-cited by 3 papers', ['W8', 'W9']]
  );

  const bibMeta = resolveEdgeMeta(
    {
      source: 'W1',
      target: 'W2',
      kind: 'related',
      relationType: 'bib_coupling',
      sharedCount: 4,
      sharedPapers: ['R2', 'R1']
    },
    nodeMap
  );
  assert.deepEqual(
    [formatEdgeRelationLabel(bibMeta.relationType), formatEdgeBasis(bibMeta, nodeMap)],
    ['Bib coupling', '4 shared references']
  );

  const recMeta = resolveEdgeMeta(
    {
      source: 'W1',
      target: 'W2',
      kind: 'related',
      relationType: 'external_rec',
      provider: 's2',
      seedIds: ['W2', 'W1']
    },
    nodeMap
  );
  assert.deepEqual(
    [
      formatEdgeRelationLabel(recMeta.relationType),
      formatEdgeProviderLabel(recMeta.provider),
      recMeta.seedIds,
      formatEdgeBasis(recMeta, nodeMap)
    ],
    ['Similar', 'Semantic Scholar', ['W1', 'W2'], 'Recommended from Kwon 2023, Dao 2022']
  );
});
