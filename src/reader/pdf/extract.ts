import type { PDFPageProxy, TextContent, TextItem } from 'pdfjs-dist/types/src/display/api.js';
import {
  box,
  type Box,
  type PageGraphics,
  type PageLayout,
  type Passage,
  type PassageRole
} from './model.js';

type Viewport = Pick<
  ReturnType<PDFPageProxy['getViewport']>,
  'width' | 'height' | 'transform' | 'convertToViewportPoint'
>;
interface Run {
  index: number;
  text: TextItem;
  baseX: number;
  baseY: number;
  size: number;
  box: Box;
  rotated: boolean;
}
interface Line {
  text: string;
  runs: Run[];
  box: Box;
  size: number;
  rotated: boolean;
}

function union(boxes: Box[]): Box {
  const left = Math.min(...boxes.map(b => b.x));
  const top = Math.min(...boxes.map(b => b.y));
  return box(
    left,
    top,
    Math.max(...boxes.map(b => b.x + b.width)) - left,
    Math.max(...boxes.map(b => b.y + b.height)) - top
  );
}

function collectRuns(content: TextContent, view: Viewport, legacyMetrics = false): Run[] {
  const result: Run[] = [];
  const [a, b, c, d] = view.transform;
  let nativeIndex = 0;
  for (const item of content.items) {
    if (!('str' in item)) {
      continue;
    }
    const index = nativeIndex++;
    if (!item.str) {
      continue;
    }
    const [m, n, u, v, x, y] = item.transform.map(Number);
    const [baseX, baseY] = view.convertToViewportPoint(x, y);
    const size = Math.max(0.1, Math.hypot(a * u + c * v, b * u + d * v));
    const style = content.styles[item.fontName];
    const angle = Math.atan2(b * m + d * n, a * m + c * n) + (style?.vertical ? Math.PI / 2 : 0);
    const cx = Math.cos(angle);
    const cy = Math.sin(angle);
    // WHY: Embedded fonts may report zero for both metrics when the descriptor is incomplete.
    const ascent = style?.ascent || (style?.descent ? 1 + style.descent : 0.8);
    const rise = size * (legacyMetrics ? (style?.ascent ?? 0.8) : ascent);
    const x0 = baseX + cy * rise;
    const y0 = baseY - cx * rise;
    const advance = (style?.vertical ? item.height : item.width) * Math.hypot(a, b);
    const xs = [x0, x0 + cx * advance, x0 - cy * size, x0 + cx * advance - cy * size];
    const ys = [y0, y0 + cy * advance, y0 + cx * size, y0 + cy * advance + cx * size];
    result.push({
      index,
      text: item,
      baseX,
      baseY,
      size,
      rotated: !style?.vertical && Math.abs(Math.sin(angle)) > 0.7,
      box: box(
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs) - Math.min(...xs),
        Math.max(...ys) - Math.min(...ys)
      )
    });
  }
  return result;
}

function continuesRow(
  before: Run,
  run: Run,
  rowBaseY: number,
  rowSize: number,
  rowTop: number,
  rowBottom: number
): boolean {
  if (before.rotated !== run.rotated) {
    return false;
  }
  const maxSize = Math.max(rowSize, run.size);
  const minSize = Math.min(rowSize, run.size);
  const gapX = run.box.x - before.box.x - before.box.width;
  if (gapX > maxSize * 2.7 || before.box.x - run.box.x > maxSize * 0.67) {
    return false;
  }
  const baseDelta = Math.abs(run.baseY - rowBaseY);
  if (baseDelta <= Math.max(2.5, maxSize * 0.39)) {
    return true;
  }
  // WHY: Keep smaller superscript/subscript runs attached to their row's main baseline.
  return (
    minSize < maxSize * 0.85 &&
    baseDelta <= maxSize * 0.6 &&
    run.box.y < rowBottom &&
    run.box.y + run.box.height > rowTop - maxSize * 0.25
  );
}

function readLines(runs: Run[]): Line[] {
  const result: Line[] = [];
  let row: Run[] = [];
  let rowBaseY = 0;
  let rowSize = 0;
  let rowTop = 0;
  let rowBottom = 0;
  const end = () => {
    if (!row.length) {
      return;
    }
    const parts: string[] = [];
    for (let i = 0; i < row.length; i++) {
      const run = row[i];
      const before = row[i - 1];
      if (
        before &&
        run.box.x - before.box.x - before.box.width > Math.max(before.size, run.size) * 0.13 &&
        !/\s$/.test(before.text.str) &&
        !/^\s/.test(run.text.str)
      ) {
        parts.push(' ');
      }
      parts.push(run.text.str);
    }
    const text = parts.join('').trim();
    if (text) {
      result.push({
        text,
        runs: row,
        box: union(row.map(r => r.box)),
        size: Math.max(...row.map(r => r.size)),
        rotated: row.every(r => r.rotated)
      });
    }
    row = [];
    rowBaseY = 0;
    rowSize = 0;
    rowTop = 0;
    rowBottom = 0;
  };
  for (const run of runs) {
    const before = row.at(-1);
    if (before && !continuesRow(before, run, rowBaseY, rowSize, rowTop, rowBottom)) {
      end();
    }
    if (!row.length || run.size >= rowSize * 0.85) {
      rowBaseY = run.baseY;
      rowSize = Math.max(rowSize, run.size);
      rowTop = !row.length ? run.box.y : Math.min(rowTop, run.box.y);
      rowBottom = !row.length
        ? run.box.y + run.box.height
        : Math.max(rowBottom, run.box.y + run.box.height);
    }
    row.push(run);
    if (run.text.hasEOL) {
      end();
    }
  }
  end();
  return result;
}

function prose(lines: Line[]): string {
  return lines
    .map(line => line.text)
    .join('\n')
    .replace(/\b(self|cross|fine|multi|single|real|large|fixed|end)-\n(?=\p{Ll})/gu, '$1-')
    .replace(/(\p{L})-\n(?=\p{Ll})/gu, '$1')
    .replace(/\s+/g, ' ')
    .replace(/([1-3])\s*○/g, (_, digit: string) => '①②③'[Number(digit) - 1])
    .trim();
}

function isChineseUi(): boolean {
  return typeof navigator !== 'undefined' && /^zh(?:-|$)/i.test(navigator.language || '');
}

function dominantSize(lines: Line[]): number {
  const histogram = new Map<number, number>();
  for (const line of lines) {
    const size = Math.max(1, Math.round(line.size * 2) / 2);
    histogram.set(size, (histogram.get(size) ?? 0) + Math.min(125, line.text.length));
  }
  return [...histogram].sort((one, two) => two[1] - one[1])[0]?.[0] ?? 10;
}

/** Printed reading order and glyph geometry, without building a translated page. */
export function printedLines(content: TextContent, view: Viewport) {
  const lines = readLines(collectRuns(content, view));
  return { lines, bodySize: dominantSize(lines) };
}

function column(r: Box, width: number): number {
  if (r.x > width * 0.47) {
    return 2;
  }
  if (r.x + r.width < width * 0.55) {
    return 1;
  }
  return 0;
}

function adjacent(first: Line, previous: Line, next: Line): boolean {
  const gap = next.box.y - previous.box.y;
  const size = Math.max(previous.size, next.size);
  if (
    gap <= size * 0.45 ||
    gap >= size * 1.6 ||
    Math.abs(previous.size - next.size) > size * 0.23
  ) {
    return false;
  }
  if (Math.abs(first.box.x - next.box.x) > size * 1.6) {
    return false;
  }
  return !(
    next.box.x - previous.box.x > size * 0.68 && /[.!?\u3002\uff01\uff1f]$/.test(previous.text)
  );
}

/** Test whether consecutive printed lines flow together in the same typeface. */
export function sameTextFlow(previous: Line | undefined, next: Line | undefined): boolean {
  return Boolean(
    previous &&
    next &&
    previous.runs[0].text.fontName === next.runs[0].text.fontName &&
    adjacent(previous, previous, next)
  );
}

interface FigureCaption {
  id: string;
  label: string;
  illustration?: Box;
}
const captionStart = /^(Figure|Fig\.?|Table|\u56fe|\u8868)\s*(\d+[a-z]?)\s*[.:\uff1a\uff0e]/i;

function overlapsHorizontally(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width;
}

/** Join collinear cell borders, then find repeated rules spanning the same columns. */
function ruledAreas(rules: Box[], captions: Box[], size: number): Box[] {
  const rows = Map.groupBy(rules, r => Math.round(r.y + r.height / 2));
  const joined: Box[] = [];
  for (const row of rows.values()) {
    let span: Box | undefined;
    for (const r of row.sort((a, b) => a.x - b.x)) {
      if (span && r.x <= span.x + span.width + 1.5) {
        span = union([span, r]);
      } else {
        if (span) {
          joined.push(span);
        }
        span = r;
      }
    }
    if (span) {
      joined.push(span);
    }
  }
  const columns = Map.groupBy(
    joined.filter(r => r.width >= size * 3),
    r => Math.round(r.x) + ':' + Math.round(r.x + r.width)
  );
  const areas: Box[] = [];
  for (const column of columns.values()) {
    let group: Box[] = [];
    for (const r of column.sort((a, b) => a.y - b.y)) {
      const prev = group.at(-1);
      if (
        prev &&
        (r.y - prev.y > size * 10 ||
          captions.some(c => c.y > prev.y && c.y < r.y && overlapsHorizontally(c, r)))
      ) {
        if (group.length >= 3) {
          areas.push(union(group));
        }
        group = [];
      }
      group.push(r);
    }
    if (group.length >= 3) {
      areas.push(union(group));
    }
  }
  return areas;
}

function nearestArtwork(caption: Box, candidates: Box[], size: number): Box | undefined {
  const aligned = candidates
    .filter(r => overlapsHorizontally(r, caption))
    .map(r => {
      const above = caption.y - r.y - r.height;
      const below = r.y - caption.y - caption.height;
      return { r, above: above > below, gap: Math.max(above, below) };
    });
  const nearby = aligned
    .filter(item => item.gap >= -size * 0.45 && item.gap <= size * 2.5)
    .sort((a, b) => Math.abs(a.gap) - Math.abs(b.gap));
  const closest = nearby[0];
  if (!closest) {
    return undefined;
  }
  const cTop = closest.r.y;
  const cBottom = closest.r.y + closest.r.height;
  return union(
    aligned
      .filter(
        item =>
          item.above === closest.above &&
          item.gap >= -size * 0.45 &&
          (Math.abs(item.gap - closest.gap) < size ||
            (item.r.y < cBottom && item.r.y + item.r.height > cTop))
      )
      .map(item => item.r)
  );
}

function expandFigureSpan(
  illustration: Box,
  captionBox: Box,
  proseLines: readonly Line[],
  printedCaption: readonly Line[],
  size: number
): Box {
  if (illustration.y + illustration.height > captionBox.y + size * 0.5) {
    return illustration;
  }
  const left = Math.min(captionBox.x, illustration.x);
  const right = Math.max(captionBox.x + captionBox.width, illustration.x + illustration.width);
  if (right - left <= illustration.width + 1) {
    return illustration;
  }
  const band = box(left, illustration.y, right - left, captionBox.y - illustration.y);
  const captionSet = new Set(printedCaption);
  const hasProse = proseLines.some(line => {
    const mx = line.box.x + line.box.width / 2;
    const inOriginal = mx >= illustration.x && mx <= illustration.x + illustration.width;
    return (
      !captionSet.has(line) &&
      !inOriginal &&
      overlapsHorizontally(line.box, band) &&
      line.box.y < band.y + band.height &&
      line.box.y + line.box.height > band.y
    );
  });
  return hasProse ? illustration : box(left, illustration.y, right - left, illustration.height);
}

function displayedMath(line: Line): boolean {
  // Keep ordinary sentences containing inline math in their paragraphs.
  const words = line.text.match(/\p{L}{3,}/gu) ?? [];
  return (
    words.length <= 2 &&
    !/\p{L}{2,}\s+\p{L}{2,}/u.test(line.text) &&
    /[\p{Sm}^_{}]|\p{L}\(\p{L}\)/u.test(line.text)
  );
}

function identifyCaptions(
  lines: Line[],
  view: Viewport,
  size: number,
  graphics?: PageGraphics,
  tables: Box[] = []
): Map<Line, FigureCaption> {
  const result = new Map<Line, FigureCaption>();
  const zh = isChineseUi();
  const proseLines = lines.filter(line => line.text.length >= 18 && line.size >= size * 0.83);
  for (const [index, caption] of lines.entries()) {
    const match = caption.text.match(captionStart);
    if (!match) {
      continue;
    }
    const isTable = /^(Table|\u8868)/i.test(match[1]);
    const entry: FigureCaption = {
      id: (isTable ? 'table-' : 'figure-') + match[2],
      label: (isTable ? (zh ? '表 ' : 'Table ') : zh ? '图 ' : 'Figure ') + match[2]
    };
    if (graphics) {
      const printedCaption = [caption];
      for (
        let i = index + 1;
        i < lines.length &&
        !captionStart.test(lines[i].text) &&
        adjacent(caption, printedCaption.at(-1)!, lines[i]);
        i++
      ) {
        printedCaption.push(lines[i]);
      }
      const candidates = isTable ? tables : graphics.forms;
      const captionUnion = union(printedCaption.map(line => line.box));
      const matched =
        nearestArtwork(caption.box, candidates, size) ??
        nearestArtwork(captionUnion, candidates, size);
      if (matched) {
        entry.illustration = isTable
          ? matched
          : expandFigureSpan(matched, captionUnion, proseLines, printedCaption, size);
        result.set(caption, entry);
        continue;
      }
    }
    const band = column(caption.box, view.width);
    const neighbors = proseLines.filter(
      line => line !== caption && (!band || column(line.box, view.width) === band)
    );
    const above = neighbors.filter(line => line.box.y + line.box.height < caption.box.y - 2);
    const start = Math.max(
      view.height * 0.032,
      caption.box.y - view.height * 0.42,
      ...above.map(line => line.box.y + line.box.height + 3)
    );
    const height = caption.box.y - start - 2;
    if (!isTable && height > size * 1.5) {
      const x = Math.min(caption.box.x, ...neighbors.map(line => line.box.x));
      const right = Math.max(
        caption.box.x + caption.box.width,
        ...neighbors.map(line => line.box.x + line.box.width)
      );
      entry.illustration = box(x, start, right - x, height);
    }
    result.set(caption, entry);
  }
  return result;
}

function padWithoutOverlap(areas: readonly Box[], index: number): Box {
  const area = areas[index];
  let left = Math.max(0, area.x - 0.6);
  let right = area.x + area.width + 0.6;
  let top = Math.max(0, area.y - 0.8);
  let bottom = area.y + area.height + 1.0;
  for (let i = 0; i < areas.length; i++) {
    if (i === index) {
      continue;
    }
    const other = areas[i];
    if (other.y < area.y + area.height && area.y < other.y + other.height) {
      if (other.x + other.width <= area.x + 0.01) {
        left = Math.max(left, (other.x + other.width + area.x) / 2);
      } else if (other.x >= area.x + area.width - 0.01) {
        right = Math.min(right, (area.x + area.width + other.x) / 2);
      }
    }
    if (overlapsHorizontally(area, other)) {
      if (other.y < area.y && other.y + other.height <= area.y + area.height * 0.25) {
        top = Math.max(top, (other.y + other.height + area.y) / 2);
      } else if (area.y < other.y && area.y + area.height <= other.y + other.height * 0.25) {
        bottom = Math.min(bottom, (area.y + area.height + other.y) / 2);
      }
    }
  }
  return box(left, top, Math.max(1, right - left), Math.max(1, bottom - top));
}

function sameCenteredTitle(
  previous: Line,
  next: Line,
  bodySize: number,
  pageWidth: number
): boolean {
  const size = Math.max(previous.size, next.size);
  const gap = next.box.y - previous.box.y;
  if (
    size <= bodySize * 1.35 ||
    Math.abs(previous.size - next.size) > size * 0.15 ||
    gap <= size * 0.45 ||
    gap >= size * 1.65
  ) {
    return false;
  }
  const center = pageWidth / 2;
  const prevCenter = previous.box.x + previous.box.width / 2;
  const nextCenter = next.box.x + next.box.width / 2;
  return (
    Math.abs(prevCenter - center) < pageWidth * 0.08 &&
    Math.abs(nextCenter - center) < pageWidth * 0.08
  );
}

function automatic(
  lines: Line[],
  view: Viewport,
  page: number,
  graphics?: PageGraphics
): Passage[] {
  const size = dominantSize(lines);
  const tables = graphics
    ? ruledAreas(
        graphics.horizontalRules,
        lines.filter(l => captionStart.test(l.text)).map(l => l.box),
        size
      )
    : [];
  const captions = identifyCaptions(lines, view, size, graphics, tables);
  const diagrams = [
    ...tables,
    ...[...captions.values()].flatMap(entry => (entry.illustration ? [entry.illustration] : []))
  ];
  const groups: { lines: Line[]; role: PassageRole; caption?: FigureCaption }[] = [];
  for (const line of lines) {
    const caption = captions.get(line);
    if (!caption && line.rotated) {
      continue;
    }
    const mx = line.box.x + line.box.width / 2;
    const my = line.box.y + line.box.height / 2;
    if (
      !caption &&
      diagrams.some(r => r.x < mx && mx < r.x + r.width && r.y < my && my < r.y + r.height)
    ) {
      continue;
    }
    if (graphics && !caption && displayedMath(line)) {
      continue;
    }
    if (
      !caption &&
      (/^[\s\d.,+−°–%()]+$/u.test(line.text) || (line.size < size * 0.65 && line.text.length < 24))
    ) {
      continue;
    }
    const isHeading =
      line.text.length < 110 &&
      (line.size > size * 1.18 || /^\d+(?:\.\d+)*\s+\p{Lu}/u.test(line.text));
    const previous = groups.at(-1);
    const mergeTitle =
      previous &&
      !caption &&
      isHeading &&
      previous.role === 'heading' &&
      sameCenteredTitle(previous.lines[previous.lines.length - 1], line, size, view.width);
    if (
      mergeTitle ||
      (previous &&
        !caption &&
        !isHeading &&
        previous.role !== 'heading' &&
        adjacent(previous.lines[0], previous.lines[previous.lines.length - 1], line))
    ) {
      previous.lines.push(line);
    } else {
      groups.push({
        lines: [line],
        role: caption ? 'caption' : isHeading ? 'heading' : 'paragraph',
        caption
      });
    }
  }
  const areas = groups.map(({ lines: rows }) => union(rows.map(line => line.box)));
  const used = new Set<string>();
  return groups.map(({ lines: rows, role, caption }, index) => {
    const text = prose(rows);
    const id = caption && !used.has(caption.id) ? caption.id : `p${page}-b${index + 1}`;
    used.add(id);
    const zh = isChineseUi();
    return {
      id,
      text,
      role,
      label:
        caption?.label ??
        (role === 'heading'
          ? text
          : zh
            ? `第 ${page} 页 · 第 ${index + 1} 段`
            : `Page ${page} · Paragraph ${index + 1}`),
      illustration: caption?.illustration,
      indices: rows.flatMap(line => line.runs.map(r => r.index)),
      fontSize: rows[0].size,
      box: padWithoutOverlap(areas, index)
    };
  });
}

export function extractLayout(
  content: TextContent,
  view: Viewport,
  page: number,
  graphics?: PageGraphics,
  tagged?: TextContent
): PageLayout {
  const runs = collectRuns(content, view);
  const window = box(0, 0, view.width, view.height);
  const lines = readLines(runs);
  const hasMissingAscent = Object.values(content.styles).some(style => style.ascent === 0);
  // COMPAT: Cached ordinal IDs belong to the paragraphs formed with the original metrics.
  const legacyLines = hasMissingAscent ? readLines(collectRuns(content, view, true)) : lines;
  const previous = automatic(legacyLines, view, page);
  const sourceOnly: Passage[] = [];
  // Marked and unmarked text streams can split words at different points.
  // Match them in page coordinates, including contiguous cells sharing one run.
  const taggedRows = Map.groupBy(tagged ? collectRuns(tagged, view) : [], run =>
    Math.round(run.baseY)
  );
  const proseRuns = taggedRows.size
    ? runs.filter(
        run =>
          !taggedRows
            .get(Math.round(run.baseY))
            ?.some(art => overlapsHorizontally(art.box, run.box))
      )
    : runs;
  const passages = automatic(
    proseRuns === runs ? lines : readLines(proseRuns),
    view,
    page,
    graphics ?? { forms: [], horizontalRules: [] }
  );
  // Imported caches contain only an ID and a translation. Reuse a legacy ID
  // only for its original text; old table/equation entries can then be ignored.
  const byStart = new Map(previous.map(p => [p.indices[0], p]));
  for (const p of passages) {
    const old = byStart.get(p.indices[0]);
    p.id = old?.text === p.text ? old.id : `p${page}-r${p.indices[0]}-${p.indices.at(-1)}`;
  }
  const aliases = new Map<string, string[]>();
  const owners = new Map(passages.flatMap(p => p.indices.map(index => [index, p.id] as const)));
  for (const old of previous) {
    const overlap = new Map<string, number>();
    for (const index of old.indices) {
      const id = owners.get(index);
      if (id) {
        overlap.set(id, (overlap.get(id) ?? 0) + 1);
      }
    }
    if (overlap.size) {
      aliases.set(
        old.id,
        [...overlap].sort((a, b) => b[1] - a[1]).map(([id]) => id)
      );
    } else {
      sourceOnly.push(old);
    }
  }
  return {
    window,
    passages,
    sourceOnly,
    aliases
  };
}
