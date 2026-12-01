import { EditorView } from '@codemirror/view';

// COMPAT: CodeMirror 6 injects its baseTheme as an unlayered <style>, which beats @layer legacy
// rules in public/notebook.css; keeping all CM6 overrides in EditorView.theme places them in the
// unlayered style-mod cascade above Prec.lowest baseTheme.
// COMPAT: CM6 drawSelection writes inline animationName/animationDuration on .cm-cursorLayer;
// a media-scoped !important theme rule disables blinking under reduced motion without JS DOM hacks.
export const notebookCmTheme = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--desk-ink)',
    background: 'var(--paper)'
  },
  '&.cm-focused': {
    outline: 'none'
  },
  '.cm-scroller': {
    overflow: 'auto',
    scrollbarWidth: 'thin',
    fontFamily: 'inherit',
    fontSize: '13.5px',
    lineHeight: '1.65'
  },
  '.cm-content': {
    padding: '19px 12px 55px',
    caretColor: 'var(--purple)',
    minHeight: '100%'
  },
  '.cm-activeLine': {
    background: 'transparent'
  },
  // COMPAT: .cm-selectionLayer paints behind .cm-content, so --active-line yields to selection.
  '&.cm-focused:not(:has(.cm-selectionBackground)) .cm-activeLine': {
    background: 'var(--active-line)'
  },
  '& > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'var(--selection-bg-muted)'
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'var(--selection-bg)'
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--purple)'
  },
  '.cm-line': {
    padding: '0 3px'
  },
  '@media (prefers-reduced-motion: reduce)': {
    '.cm-scroller > .cm-cursorLayer': {
      animation: 'none !important'
    }
  }
});
