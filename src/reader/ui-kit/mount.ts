import { render, type ComponentChild } from 'preact';

export function mountIsland(root: Element, vnode: ComponentChild): () => void {
  render(vnode, root);
  return () => {
    render(null, root);
  };
}
