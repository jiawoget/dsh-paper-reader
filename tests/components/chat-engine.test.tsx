import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ChatComposer,
  ClearChatButton,
  StoppedReplyNote
} from '../../src/reader/chat/chat-primitives.js';
import { ChatStreamingRow, MarkdownBody } from '../../src/reader/chat/markdown-body.js';
import { useChatStream, type StreamPhase } from '../../src/reader/chat/use-chat-stream.js';
import { COMPONENT_BROWSER, openComponentPage } from './browser-harness.js';

const HARNESS = `
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { ChatComposer, ClearChatButton, StoppedReplyNote } from './src/reader/chat/chat-primitives.tsx';
import { ChatStreamingRow, MarkdownBody } from './src/reader/chat/markdown-body.tsx';
import { useChatStream } from './src/reader/chat/use-chat-stream.ts';

function Demo() {
  const stream = useChatStream(10);
  const [draft, setDraft] = useState('');
  const [submits, setSubmits] = useState([]);
  const [stopped, setStopped] = useState('');
  const [cleared, setCleared] = useState(0);
  const [jumped, setJumped] = useState(0);
  const start = () => {
    setStopped('');
    stream.start('Reading paper…');
  };
  const stop = () => {
    stream.abort();
    const partial = stream.finish();
    setStopped(partial);
  };
  return (
    <div style="padding:16px">
      <div id="phase">{stream.streamPhase.value}</div>
      <div id="submits">{submits.join('|')}</div>
      <div id="cleared">{cleared}</div>
      <div id="jumped">{jumped}</div>
      <button id="startStream" type="button" onClick={start}>Start</button>
      <button id="pushDelta" type="button" onClick={() => stream.push('### Key Finding\\n\\n**Bold** result on p. 2.')}>Push</button>
      {stream.busy.value && (
        <ChatStreamingRow rowClass="paper-chat-reply" speakerClass="paper-chat-speaker" speaker="AI" text={stream.renderedText.value} waitingText={stream.statusText.value} maxPage={5} onJumpPage={setJumped} />
      )}
      {stopped && (
        <StoppedReplyNote rowClass="paper-chat-reply" speakerClass="paper-chat-speaker" answer={stopped} maxPage={5} onJumpPage={setJumped} onRetry={start} onDelete={() => setStopped('')} />
      )}
      <MarkdownBody className="paper-answer" text="See (p. 2) for details." maxPage={5} onJumpPage={setJumped} />
      <ClearChatButton visible busy={false} onClear={async () => setCleared(c => c + 1)} />
      <ChatComposer
        formClass="paper-chat-form"
        rowClass="paper-chat-input"
        value={draft}
        ariaLabel="Chat input"
        placeholder="Ask…"
        pending={stream.busy.value}
        canSend={Boolean(draft.trim())}
        onInput={setDraft}
        onSubmit={() => { setSubmits(s => [...s, draft.trim()]); setDraft(''); }}
        onStop={stop}
      />
    </div>
  );
}
render(<Demo />, document.getElementById('root'));
`;

test(
  'Chat engine streams markdown, preserves partial output on Stop, guards IME, and confirms clear',
  { skip: COMPONENT_BROWSER ? false : 'browser unavailable' },
  async t => {
    assert.equal(typeof useChatStream, 'function');
    assert.equal(typeof ChatComposer, 'function');
    assert.equal(typeof ClearChatButton, 'function');
    assert.equal(typeof StoppedReplyNote, 'function');
    assert.equal(typeof ChatStreamingRow, 'function');
    assert.equal(typeof MarkdownBody, 'function');
    const idle: StreamPhase = 'idle';
    assert.equal(idle, 'idle');

    const page = await openComponentPage(t, {
      origin: 'http://chat-engine.test',
      scriptPath: '/chat-harness.js',
      stdinContents: HARNESS,
      bodyHtml: '<div id="root"></div><script type="module" src="/chat-harness.js"></script>'
    });

    // Citation chip click delegation
    await page.locator('.paper-answer .page-cite-chip[data-page="2"]').click();
    assert.equal(await page.locator('#jumped').textContent(), '2');

    // Streaming lifecycle + Stop preserving partial rendered Markdown
    await page.locator('#startStream').click();
    assert.equal(await page.locator('#phase').textContent(), 'waiting');
    await page.locator('.chat-stream-wait').waitFor({ state: 'visible' });
    await page.locator('#pushDelta').click();
    await page.locator('.chat-stream-body h3').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#phase').textContent(), 'streaming');
    assert.equal(await page.locator('.chat-stream-body strong').textContent(), 'Bold');
    assert.ok(!(await page.locator('.chat-stream-body').innerText()).includes('###'));

    await page.locator('.chat-stop').click();
    await page.locator('.chat-stopped-bar').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.chat-stopped-body h3').textContent(), 'Key Finding');
    assert.equal(await page.locator('.chat-stopped-body strong').textContent(), 'Bold');

    // ChatComposer: IME guard + Shift+Enter newline + Enter submit
    const area = page.locator('textarea[aria-label="Chat input"]');
    await area.fill('Hello');
    await area.evaluate(el =>
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
      )
    );
    assert.equal(await page.locator('#submits').textContent(), '');
    await area.press('Shift+Enter');
    assert.equal(await page.locator('#submits').textContent(), '');
    await area.press('Enter');
    assert.equal(await page.locator('#submits').textContent(), 'Hello');

    // ClearChatButton: 2-step confirm + Escape focus restore + blur reset
    const clearBtn = page.locator('.chat-clear-btn');
    const confirmBtn = page.locator('.chat-clear-group .chat-delete-btn');
    await clearBtn.click();
    await confirmBtn.waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await confirmBtn.waitFor({ state: 'hidden' });
    assert.equal(
      await page.evaluate(() => document.activeElement?.className ?? ''),
      'text-btn mobile:min-h-11 mobile:min-w-11 mobile:justify-center chat-clear-btn'
    );
    await clearBtn.click();
    await confirmBtn.waitFor({ state: 'visible' });
    await area.focus();
    await confirmBtn.waitFor({ state: 'hidden' });
    await clearBtn.click();
    await page.locator('.chat-clear-group button', { hasText: 'Cancel' }).click();
    assert.equal(await page.locator('#cleared').textContent(), '0');
    await clearBtn.click();
    await confirmBtn.click();
    assert.equal(await page.locator('#cleared').textContent(), '1');
  }
);
