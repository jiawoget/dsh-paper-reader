import { useLayoutEffect, useRef } from 'preact/hooks';
import type { DeepSearchCandidate, DeepSearchRoundMetric } from '../../shared/deep-search-types.js';
import { answerMarkdown } from '../answer-markdown.js';
import { message, readerLabel as t, safeWeb, toast } from '../ui.js';
import type { DeepSearchStore } from './deep-search-state.js';
import { researchViewName } from './labels.js';
import { createDegradedInfoButton, mkBtn, renderPaperActions } from './paper-intake.js';

const PILL = 'flex-none inline-flex items-center px-2.5 py-0.5 rounded-pill text-xs font-semibold';
const EXT = { target: '_blank', rel: 'noopener noreferrer' } as const;
export const DS = {
  pill: PILL,
  tag: `${PILL} bg-surface-sunken text-muted border border-line`,
  wrap: 'max-w-[860px] mx-auto grid gap-5',
  row: 'flex items-center flex-wrap gap-2',
  card: 'grid gap-4 px-6 py-5 rounded-lg bg-paper',
  chip: 'btn rounded-pill text-xs px-3 py-1 motion-safe:transition-colors motion-safe:duration-150',
  sel: 'ds-sel-wrap inline-flex items-center gap-1.5 min-h-6 min-w-6 mobile:min-h-11 mobile:min-w-11 mobile:gap-2 cursor-pointer text-[12.5px] font-semibold text-muted',
  chk: 'ds-sel-check size-4 mobile:size-6 m-0 accent-[var(--accent-solid)]'
};
const C = {
  cite: 'ds-cite-ref inline-flex items-center justify-center min-w-6 min-h-6 mobile:min-w-11 mobile:min-h-11 px-1.5 mx-px rounded-sm text-xs font-[650] bg-lavender text-purple hover:bg-lavender-strong hover:underline motion-safe:transition-colors motion-safe:duration-150',
  ov: 'ds-overview-body text-[13.5px] leading-[1.65] text-desk-ink [overflow-wrap:anywhere] [&_p]:m-0 [&_p]:mb-2 [&_ul]:m-0 [&_ul]:mb-2 [&_ul]:ps-5 [&_ol]:m-0 [&_ol]:mb-2 [&_ol]:ps-5',
  item: 'ds-card grid gap-3 px-4 py-5 border-0 border-b border-line rounded-md hover:bg-paper motion-safe:transition-colors motion-safe:duration-150',
  title:
    'm-0 text-base font-semibold leading-[1.4] text-desk-ink text-start no-underline [overflow-wrap:anywhere]',
  act: 'inline-flex items-center py-1 min-h-6 mobile:min-h-11 hover:text-purple hover:underline',
  rat: 'ds-rationale m-0 ps-3 border-0 border-s-2 border-[var(--quote-border)] bg-transparent text-sm leading-[1.55] text-muted [overflow-wrap:anywhere]',
  match:
    'ds-match-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-pill text-xs font-semibold tabular-nums',
  meta: 'ds-card-meta m-0 text-muted text-xs leading-[1.45] [overflow-wrap:anywhere]',
  abs: 'ds-abs-text m-0 text-[13px] leading-[1.6] text-desk-ink [overflow-wrap:anywhere]',
  check: `ds-check-pill ${PILL} bg-warn-bg text-warn border border-warn-border`,
  tier: {
    high: 'bg-[var(--cm-lib-bg)] text-[var(--cm-lib-ink)] border border-[var(--cm-lib)]',
    mid: 'bg-lavender text-purple border border-[var(--quote-border)]',
    low: 'bg-surface-sunken text-muted border border-line'
  }
} as const;
const SVG = {
  grid: { class: 'ds-svg-grid stroke-line', 'stroke-width': 1, 'stroke-dasharray': '3 4' },
  axis: { class: 'ds-svg-axis-line stroke-border-strong', 'stroke-width': 1.2 },
  axE: { class: 'ds-svg-axis fill-muted text-[11px] tabular-nums', 'text-anchor': 'end' },
  axM: { class: 'ds-svg-axis fill-muted text-[11px] tabular-nums', 'text-anchor': 'middle' },
  val: { class: 'ds-svg-val fill-desk-ink text-[11px] font-[650]', 'text-anchor': 'middle' },
  line: {
    class: 'ds-svg-line fill-none stroke-purple',
    'stroke-width': 2.2,
    'stroke-linejoin': 'round',
    'stroke-linecap': 'round'
  },
  dot: { class: 'ds-svg-dot fill-[var(--cm-lib)] stroke-paper', 'stroke-width': 2, r: 4.5 }
} as const;

const matchTier = (s: number): ['high' | 'mid' | 'low', string] => {
  if (s >= 80) {
    return ['high', '★'];
  }
  return s >= 60 ? ['mid', '●'] : ['low', '○'];
};

function linkCiteNode(node: Text, maxRank: number, onJump: (r: number) => void) {
  const txt = node.textContent ?? '';
  const frag = document.createDocumentFragment();
  let [last, hit] = [0, false];
  for (const m of txt.matchAll(/\[#(\d+)\]/g)) {
    const [rank, idx] = [Number(m[1]), m.index ?? 0];
    if (rank < 1 || rank > maxRank) {
      continue;
    }
    hit = true;
    if (idx > last) {
      frag.append(txt.slice(last, idx));
    }
    const b = mkBtn(C.cite, m[0], () => onJump(rank));
    b.dataset.rank = String(rank);
    b.ariaLabel = t(`Jump to result #${rank}`, `定位到第 ${rank} 条结果`);
    frag.append(b);
    last = idx + m[0].length;
  }
  if (hit) {
    if (last < txt.length) {
      frag.append(txt.slice(last));
    }
    node.replaceWith(frag);
  }
}

export function DegradedHost(p: { sources: readonly string[]; store: DeepSearchStore }) {
  const ref = useRef<HTMLSpanElement>(null);
  const key = p.sources.join(',');
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host || !p.sources.length) {
      return;
    }
    const open = p.store.shell?.openSettings;
    host.replaceChildren(
      createDegradedInfoButton(p.sources, open ? () => open('academic') : undefined)
    );
    return () => host.replaceChildren();
  }, [key, p.store]);
  return p.sources.length ? <span ref={ref} class="contents" /> : null;
}

export function SaturationChart(p: {
  curve: readonly DeepSearchRoundMetric[];
  totalRounds: number;
  compact?: boolean;
}) {
  const [w, h, pl, pr, pt, pb] = [460, p.compact ? 112 : 148, 40, 22, 18, 28];
  const [iw, ih] = [w - pl - pr, h - pt - pb];
  const maxR = Math.max(p.totalRounds, ...p.curve.map(c => c.round), 2);
  const maxY = Math.max(4, ...p.curve.map(c => c.matched));
  const sum = p.curve.length
    ? p.curve.map(c => `R${c.round}: ${c.matched}`).join(', ')
    : t('Collecting Round 1', '正在收集第 1 轮');
  const x = (r: number) => pl + (r / maxR) * iw;
  const y = (v: number) => pt + ih - (v / maxY) * ih;
  const pts = [
    { r: 0, m: 0, n: 0 },
    ...p.curve.map(c => ({ r: c.round, m: c.matched, n: c.newMatches }))
  ];
  const poly = pts.map(q => `${x(q.r).toFixed(1)},${y(q.m).toFixed(1)}`).join(' ');
  const base = (pt + ih).toFixed(1);
  const area = `${x(0).toFixed(1)},${base} ${poly} ${x(pts[pts.length - 1].r).toFixed(1)},${base}`;
  const cls = `ds-curve-svg w-full h-auto block ${p.compact ? 'is-compact max-h-[118px]' : 'max-h-[165px]'}`;
  const aria = t(`Discovery saturation curve (${sum})`, `发现饱和度曲线（${sum}）`);
  const wait = t('Evaluating Round 1 candidates…', '正在评估第 1 轮候选文献…');
  return (
    <svg class={cls} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={aria}>
      {[0, 0.5, 1].map(f => {
        const y0 = pt + ih * (1 - f);
        return (
          <g key={f}>
            <line {...SVG.grid} x1={pl} y1={y0} x2={w - pr} y2={y0} />
            <text {...SVG.axE} x={pl - 6} y={y0 + 4}>
              {Math.round(maxY * f)}
            </text>
          </g>
        );
      })}
      <line {...SVG.axis} x1={pl} y1={pt} x2={pl} y2={pt + ih} />
      <line {...SVG.axis} x1={pl} y1={pt + ih} x2={w - pr} y2={pt + ih} />
      {Array.from({ length: maxR + 1 }, (_, r) => (
        <text key={r} {...SVG.axM} x={x(r)} y={h - 8}>{`R${r}`}</text>
      ))}
      {!p.curve.length ? (
        <text
          class="ds-svg-empty fill-muted text-[11px]"
          x={pl + iw / 2}
          y={pt + ih / 2 + 4}
          text-anchor="middle"
        >
          {wait}
        </text>
      ) : (
        <>
          <polygon class="ds-svg-area fill-lavender opacity-65" points={area} />
          <polyline {...SVG.line} points={poly} />
          {pts.slice(1).map(q => (
            <g key={q.r}>
              <circle {...SVG.dot} cx={x(q.r)} cy={y(q.m)} />
              <text {...SVG.val} x={x(q.r)} y={Math.max(12, y(q.m) - 8)}>{`${q.m} (+${q.n})`}</text>
            </g>
          ))}
        </>
      )}
    </svg>
  );
}

export function OverviewBody(p: {
  markdown: string;
  maxRank: number;
  onJump: (r: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = ref.current;
    if (!body) {
      return;
    }
    body.innerHTML = answerMarkdown(p.markdown, 0);
    const nodes: Text[] = [];
    const w = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.textContent?.includes('[#') && !n.parentElement?.closest('code,pre,button,a')) {
        nodes.push(n as Text);
      }
    }
    nodes.forEach(node => linkCiteNode(node, p.maxRank, p.onJump));
  }, [p.markdown, p.maxRank, p.onJump]);
  return <div ref={ref} dir="auto" class={C.ov} />;
}

export function CandidateCard(p: {
  cand: DeepSearchCandidate;
  rank: number;
  store: DeepSearchStore;
}) {
  const { cand, rank, store } = p;
  const s = store.ui.value;
  const [selected, expanded, busy] = [
    s.selected.includes(cand.id),
    s.expanded.includes(cand.id),
    s.saving.includes(cand.id)
  ];
  const focused = store.jump.value?.rank === rank;
  const cardRef = useRef<HTMLElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const openDoc = (docId: string) =>
    void store.shell?.inspectInReader({ docId, page: 1 }).catch(e => toast(message(e)));

  useLayoutEffect(() => {
    const sh = store.shell;
    if (cardRef.current) {
      sh?.paperFloatBar?.attach(cardRef.current, {
        paper: cand,
        onSaved: doc => store.onFloatSaved(cand.id, doc.id)
      });
    }
    if (slotRef.current) {
      renderPaperActions(slotRef.current, cand, {
        prefix: 'ds',
        busy,
        openLabel: t('Open in Reader', '打开精读'),
        arxivFormat: sh?.arxivFormat?.(),
        onOpen: openDoc,
        onSave: fmt => void store.saveCandidate(cand, fmt)
      });
    }
  }, [cand, cand.inLibrary, cand.docId, busy, store]);

  const [tier, mark] = matchTier(cand.matchScore);
  const href =
    safeWeb(cand.url) ??
    (cand.doi ? safeWeb('https://doi.org/' + encodeURIComponent(cand.doi)) : undefined);
  const auth =
    cand.authors.length > 4
      ? `${cand.authors.slice(0, 4).join(', ')} et al.`
      : cand.authors.join(', ');
  const cites =
    cand.citationCount !== undefined
      ? t(`${cand.citationCount} citations`, `${cand.citationCount} 次被引`)
      : '';
  const meta = [auth, cand.year ? String(cand.year) : '', cand.venue ?? '', cites]
    .filter(Boolean)
    .join(' · ');
  let titleEl = <h3 class={`ds-title-text ${C.title}`}>{cand.title}</h3>;
  if (cand.inLibrary && cand.docId) {
    titleEl = (
      <button
        type="button"
        class={`ds-title-btn ${C.title} ${C.act}`}
        onClick={() => openDoc(cand.docId!)}
      >
        {cand.title}
      </button>
    );
  } else if (href) {
    titleEl = (
      <a {...EXT} class={`ds-title-link ${C.title} ${C.act}`} href={href}>
        {cand.title}
      </a>
    );
  }
  const cls = `${C.item} ${focused ? 'is-focused shadow-[0_0_0_2px_var(--focus-ring)] bg-paper' : 'bg-transparent'}`;
  const selLbl = t(`Select result #${rank}`, `勾选第 ${rank} 条结果`);
  const onSel = () => store.toggle('selected', [cand.id]);
  const onAbs = () => store.toggle('expanded', [cand.id]);
  const onMap = () => store.openInCitationMap(cand);
  return (
    <article
      ref={cardRef}
      class={cls}
      data-rank={rank}
      data-paper-id={cand.id}
      tabIndex={focused ? -1 : undefined}
    >
      <div class={`ds-card-top ${DS.row}`}>
        <label class={DS.sel}>
          <input
            type="checkbox"
            class={DS.chk}
            checked={selected}
            aria-label={selLbl}
            onChange={onSel}
          />
          <span class="ds-rank-num">{`#${rank}`}</span>
        </label>
        <span
          class={`${C.match} ${C.tier[tier]}`}
          data-tier={tier}
        >{`${mark} ${cand.matchScore}%`}</span>
        {cand.constraintStatus === 'needs_check' && (
          <span class={C.check}>{t('Needs check', '待核查')}</span>
        )}
        {cand.category && <span class={`ds-cat-tag ${DS.tag}`}>{cand.category}</span>}
        <span class={`ds-round-tag ${DS.tag}`}>
          {t(`R${cand.foundRound}`, `第 ${cand.foundRound} 轮`)}
        </span>
      </div>
      {titleEl}
      <p class={C.rat}>{cand.rationale}</p>
      {cand.matchEvidence && cand.matchEvidence.length > 0 && (
        <div class="ds-evidence-list flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
          {cand.matchEvidence.map((ev, i) => (
            <span key={i} class="ds-evidence-item inline-flex items-center">
              {ev}
            </span>
          ))}
        </div>
      )}
      <p class={C.meta}>{meta}</p>
      {cand.abstract && (
        <div class="ds-abs-wrap grid gap-1.5 justify-items-start">
          <button
            type="button"
            class="text-btn ds-abs-toggle text-[12.5px] min-h-6 mobile:min-h-11 mobile:min-w-11"
            aria-expanded={expanded ? 'true' : 'false'}
            onClick={onAbs}
          >
            {expanded ? t('Hide abstract', '收起摘要') : t('Show abstract', '展开摘要')}
          </button>
          {expanded && <p class={C.abs}>{cand.abstract}</p>}
        </div>
      )}
      <div class="ds-card-actions flex items-center flex-wrap gap-1.5">
        <div ref={slotRef} class="ds-intake-slot flex items-center flex-wrap gap-1.5" />
        <button type="button" class="btn ds-card-map-btn" onClick={onMap}>
          {researchViewName('citation-map')}
        </button>
      </div>
    </article>
  );
}
