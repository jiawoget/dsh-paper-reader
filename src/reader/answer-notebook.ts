import {
  getAnswerNotebookController,
  type AnswerNotebookSource
} from './chat/answer-notebook-action.js';
import { button, el, readerLabel as label, undoLabel, type ReaderPort } from './ui.js';

const activeLegacyUnsub = new WeakMap<ReaderPort, Map<string, () => void>>();

export class AnswerNotebookAction {
  readonly root = el('div', 'answer-notebook');
  private readonly add = el('button', 'text-btn');
  private readonly feedback = el('span', 'answer-notebook-status');
  private readonly undo = button(undoLabel(), () => this.ctrl.remove(this.excerpt), 'text-btn');
  private readonly view = button(
    label('View', '查看'),
    () => this.ctrl.snapshot(this.excerpt).entry?.reveal(),
    'text-btn'
  );
  private readonly ctrl: ReturnType<typeof getAnswerNotebookController>;
  private excerpt?: string;

  constructor(
    app: ReaderPort,
    source: AnswerNotebookSource,
    answer: string,
    requestId: string,
    surface: 'discussion' | 'archive'
  ) {
    this.ctrl = getAnswerNotebookController(app, source, answer, requestId);
    const key = `${surface}:${requestId}`;
    const map = activeLegacyUnsub.get(app) ?? new Map<string, () => void>();
    activeLegacyUnsub.set(app, map);
    map.get(key)?.();
    map.set(
      key,
      this.ctrl.subscribe(() => this.render())
    );
    this.add.type = 'button';
    this.add.onclick = () => void this.ctrl.save(this.excerpt);
    this.feedback.setAttribute('role', 'status');
    this.root.addEventListener('mousedown', event => {
      if (event.target instanceof Element && event.target.closest('button')) {
        event.preventDefault();
      }
    });
    this.root.append(this.add, this.feedback, this.undo, this.view);
    this.ctrl.restoreSaved(this.excerpt, () => {
      if (this.root.isConnected) {
        this.refresh();
      }
    });
    this.render();
  }

  select(text?: string): void {
    if (text === this.excerpt) {
      return;
    }
    this.excerpt = text;
    this.refresh();
  }

  refresh(): void {
    this.ctrl.restoreSaved(this.excerpt);
    this.render();
  }

  private render(): void {
    const snap = this.ctrl.snapshot(this.excerpt);
    this.add.hidden = snap.addHidden;
    this.add.disabled = this.undo.disabled = snap.busy;
    this.add.textContent = snap.addLabel;
    this.feedback.textContent = snap.feedbackText;
    this.feedback.hidden = !snap.feedbackText;
    this.undo.hidden = this.view.hidden = !snap.entry;
  }
}
