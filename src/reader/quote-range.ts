export function textNodes(root: Element): Text[] {
  const nodes: Text[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Text && n.data) {
      nodes.push(n);
    }
  }
  return nodes;
}

/** Prefer the selected occurrence, even when the same term appears twice in a paragraph. */
export function textRange(
  node: Node | null | undefined,
  quote: string,
  offset?: number
): Range | null {
  if (!node || !quote) {
    return null;
  }
  const nodes = node instanceof Element ? textNodes(node) : [];
  if (node instanceof Text) {
    nodes.push(node);
  }
  const text = node.textContent ?? '';
  const at =
    offset !== undefined &&
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    text.startsWith(quote, offset)
      ? offset
      : text.indexOf(quote);
  if (at < 0) {
    return null;
  }
  const range = nodes[0]?.ownerDocument.createRange();
  if (!range) {
    return null;
  }
  let position = 0;
  for (const part of nodes) {
    const end = position + part.length;
    if (position <= at && at < end) {
      range.setStart(part, at - position);
    }
    if (position < at + quote.length && at + quote.length <= end) {
      range.setEnd(part, at + quote.length - position);
      return range;
    }
    position = end;
  }
  return null;
}

export function clipToText(range: Range, node: Node | null): Range | undefined {
  if (!(node instanceof Text) || !range.intersectsNode(node)) {
    return;
  }
  const start = range.startContainer === node ? range.startOffset : 0;
  const end = range.endContainer === node ? range.endOffset : node.length;
  if (end <= start) {
    return;
  }
  const clipped = node.ownerDocument.createRange();
  clipped.setStart(node, start);
  clipped.setEnd(node, end);
  return clipped;
}
