import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatDiagnosticsReport } from '../shared/diagnostics.js';
import * as lng from '../shared/languages.js';
import type { Operations } from '../shared/types.js';
import * as st from './settings-tabs.js';
import * as ui from './ui.js';
import { closeDialog, DialogFooter, openDialog } from './ui-kit/dialog.js';
import { TextField } from './ui-kit/fields.js';
import { InfoTip } from './ui-kit/Popover.js';
import { TabPanel, Tabs } from './ui-kit/tabs.js';

type SettingsTab = 'ai' | 'obsidian' | 'zotero' | 'academic';
type FocusReq = { name: string; report?: boolean; openAdv?: boolean };
const L = ui.readerLabel;
const INITIAL_FOCUS: Partial<Record<SettingsTab, string>> = {
  zotero: 'zoteroMode',
  obsidian: 'vaultPath',
  academic: 'arxivFormat'
};

function initTab(f: boolean | SettingsTab): SettingsTab {
  if (typeof f === 'string') {
    return f;
  }
  return f ? 'obsidian' : 'ai';
}

function readSavePayload(
  form: HTMLFormElement,
  zotMode: 'desktop' | 'web',
  targetLanguage?: string
): Operations['settings.save'][0] {
  const zot = st.readZotero(form, zotMode);
  if (targetLanguage === undefined) {
    return zot;
  }
  const fd = new FormData(form);
  const s = (k: string) => String(fd.get(k) ?? '');
  return {
    ...zot,
    targetLanguage,
    arxivFormat: fd.get('arxivFormat') === 'pdf' ? 'pdf' : 'html',
    baseUrl: s('baseUrl'),
    model: s('model'),
    apiKey: s('apiKey'),
    clearApiKey: fd.has('clearApiKey'),
    glossary: s('glossary'),
    customPrompts: s('customPrompts'),
    vaultPath: s('vaultPath'),
    openAlexEmail: s('openAlexEmail'),
    openAlexApiKey: s('openAlexApiKey'),
    clearOpenAlexApiKey: fd.has('clearOpenAlexApiKey'),
    semanticScholarApiKey: s('semanticScholarApiKey'),
    clearSemanticScholarApiKey: fd.has('clearSemanticScholarApiKey'),
    ncbiApiKey: s('ncbiApiKey'),
    clearNcbiApiKey: fd.has('clearNcbiApiKey')
  };
}

function SettingsForm(p: {
  app: ui.ReaderPort;
  initialTab: SettingsTab;
  returnToLibrary?: () => void;
}) {
  const { app, initialTab, returnToLibrary } = p;
  const data = app.state.settings;
  const preset = lng.findTargetLanguagePreset(data.targetLanguage || lng.DEFAULT_TARGET_LANGUAGE);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [lang, setLang] = useState(preset ? preset.id : st.CUSTOM_LANGUAGE);
  const [zotMode, setZotMode] = useState<'desktop' | 'web'>(
    data.zoteroMode ?? (data.zoteroLibraryId ? 'web' : 'desktop')
  );
  const [busy, setBusy] = useState<'save' | 'diag' | null>(null);
  const [focusReq, setFocusReq] = useState<FocusReq | null>(() => {
    const name = INITIAL_FOCUS[initialTab];
    return name ? { name } : null;
  });
  const formRef = useRef<HTMLFormElement | null>(null);

  useLayoutEffect(() => {
    if (!focusReq) {
      return;
    }
    const adv = focusReq.openAdv
      ? formRef.current?.querySelector<HTMLDetailsElement>('.settings-advanced')
      : null;
    if (adv) {
      adv.open = true;
    }
    const el = st.formField(formRef.current, focusReq.name);
    if (focusReq.report) {
      el?.reportValidity();
    } else {
      el?.focus();
    }
    setFocusReq(null);
  }, [focusReq]);

  const onCopyDiag = async () => {
    setBusy('diag');
    try {
      const ok = await ui.copyText(
        formatDiagnosticsReport(await ui.api('diagnostics.summary', {}))
      );
      const msg = ok
        ? L('Diagnostics copied.', '已复制诊断信息。')
        : L('Could not copy diagnostics.', '无法复制诊断信息。');
      ui.toast(msg);
    } catch (e) {
      ui.toast(ui.message(e));
    } finally {
      setBusy(null);
    }
  };

  const validate = (form: HTMLFormElement, targetLang: string): boolean => {
    const fail = (t: SettingsTab, name: string, report = true, openAdv = false) => {
      setTab(t);
      setFocusReq({ name, report, openAdv });
      return false;
    };
    if (!returnToLibrary) {
      const base = st.formField(form, 'baseUrl');
      if (base?.value && !base.checkValidity()) {
        return fail('ai', 'baseUrl', true, true);
      }
      const parsed = lng.parseTargetLanguage(targetLang);
      if (!parsed.ok) {
        ui.toast(ui.message(new Error(parsed.error)));
        return fail('ai', 'customLang', false);
      }
      const oa = st.formField(form, 'openAlexEmail');
      if (oa?.value && !oa.checkValidity()) {
        return fail('academic', 'openAlexEmail');
      }
    }
    return zotMode === 'web' && !st.formField(form, 'zoteroLibraryId')?.checkValidity()
      ? fail('zotero', 'zoteroLibraryId')
      : true;
  };

  const onSubmit = async (e: Event) => {
    e.preventDefault();
    const form = formRef.current;
    const targetLang =
      lang === st.CUSTOM_LANGUAGE ? (st.formField(form, 'customLang')?.value ?? '') : lang;
    if (!form || !validate(form, targetLang)) {
      return;
    }
    setBusy('save');
    try {
      await ui.api(
        'settings.save',
        readSavePayload(form, zotMode, returnToLibrary ? undefined : targetLang)
      );
      await app.refresh();
      if (ui.byId('refsTab').getAttribute('aria-selected') === 'true') {
        app.repaintNotes();
      }
      if (returnToLibrary) {
        if (form.isConnected && ui.byId<HTMLDialogElement>('dialog').open) {
          returnToLibrary();
        }
      } else {
        closeDialog();
        ui.toast(L('Connections saved.', '连接设置已保存。'));
      }
    } catch (err) {
      ui.toast(ui.message(err));
    } finally {
      setBusy(null);
    }
  };

  const zot = (
    <st.ZoteroTab
      data={data}
      mode={zotMode}
      onMode={setZotMode}
      formRef={formRef}
      heading={!returnToLibrary}
    />
  );
  const sec = (key: SettingsTab, label: string, view: ComponentChildren) => ({
    key,
    id: `settings-tab-${key}`,
    label,
    controls: `settings-panel-${key}`,
    view
  });
  const tabs = [
    sec(
      'ai',
      L('AI & Translation', 'AI 与翻译'),
      <st.AiTab data={data} lang={lang} onLang={setLang} />
    ),
    sec(
      'obsidian',
      'Obsidian',
      <>
        <h3>Obsidian</h3>
        <TextField
          name="vaultPath"
          label={L('Obsidian vault folder', 'Obsidian 笔记库文件夹')}
          defaultValue={data.vaultPath}
          placeholder={L('Absolute path to your vault', '填写 Obsidian 笔记库的绝对路径')}
        />
        <p class="hint">
          {L(
            'Choose a vault from the Obsidian desktop app. Paper Reader keeps each book’s chapter notes together in a folder.',
            '选择 Obsidian 桌面应用中的笔记库。Paper Reader 会将同一本书的章节笔记放在一个文件夹中。'
          )}
        </p>
      </>
    ),
    sec('zotero', 'Zotero', zot),
    sec('academic', L('Academic APIs', '学术图谱'), <st.AcademicTab data={data} />)
  ];
  const diagTip = L(
    'Copies app version, SQLite status, and recent sanitized errors (no API keys or file paths).',
    '复制应用版本、本地数据库状态与近期脱敏错误（不含密钥与本地路径）。'
  );
  const saveTxt = returnToLibrary
    ? L('Save connection', '保存连接')
    : L('Save connections', '保存连接设置');
  const cancelTxt = returnToLibrary ? L('Back to library', '返回资料库') : L('Cancel', '取消');

  return (
    <form ref={formRef} noValidate onSubmit={e => void onSubmit(e)}>
      {!returnToLibrary ? (
        <>
          <Tabs
            items={tabs}
            active={tab}
            onChange={setTab}
            ariaLabel={L('Connection sections', '连接设置分组')}
          />
          {tabs.map(t => (
            <TabPanel key={t.key} id={t.controls} labelledBy={t.id} hidden={tab !== t.key}>
              {t.view}
            </TabPanel>
          ))}
          <div class="flex items-center gap-2 mt-4">
            <button
              id="copyDiagnostics"
              type="button"
              class="btn"
              disabled={busy === 'diag'}
              onClick={() => void onCopyDiag()}
            >
              {L('Copy diagnostics', '复制诊断信息')}
            </button>
            <InfoTip placement="top" text={diagTip} label={L('Diagnostics info', '诊断信息说明')} />
          </div>
        </>
      ) : (
        zot
      )}
      <DialogFooter>
        <button type="submit" class="btn primary" disabled={busy === 'save'}>
          {saveTxt}
        </button>
        <button type="button" class="btn" onClick={returnToLibrary ?? closeDialog}>
          {cancelTxt}
        </button>
      </DialogFooter>
    </form>
  );
}

export function settingsDialog(
  app: ui.ReaderPort,
  focus: boolean | SettingsTab = 'ai',
  returnToLibrary?: () => void
): void {
  const title = returnToLibrary
    ? L('Zotero connection', 'Zotero 连接')
    : L('Connections', '连接设置');
  openDialog(title, () => (
    <SettingsForm app={app} initialTab={initTab(focus)} returnToLibrary={returnToLibrary} />
  ));
}
