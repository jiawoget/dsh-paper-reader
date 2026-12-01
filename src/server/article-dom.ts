import { parse, type DefaultTreeAdapterTypes as Dom } from 'parse5';
import { extractArticleMeta, type ArticleMeta, type ArticleTree } from '../shared/web-article.js';

function nodeText(node: Dom.Node): string {
  if ('value' in node) {
    return node.value;
  }
  if ('childNodes' in node) {
    return node.childNodes.map(child => nodeText(child)).join('');
  }
  return '';
}

export const htmlTree: ArticleTree<Dom.Node> = {
  tag: node => node.nodeName,
  attr: (node, key) =>
    'attrs' in node ? (node.attrs.find(attribute => attribute.name === key)?.value ?? null) : null,
  children: node => ('childNodes' in node ? node.childNodes : []),
  text: nodeText
};

export function extractHtmlMeta(html: string, address = ''): ArticleMeta {
  return extractArticleMeta(parse(html, { scriptingEnabled: false }), htmlTree, address);
}
