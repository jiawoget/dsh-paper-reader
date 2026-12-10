import { defaultTranslationConnection } from '../shared/translation-connection.js';
import { useRef, useState } from 'preact/hooks';
import * as lng from '../shared/languages.js';
import type { Settings } from '../shared/types.js';
import {
  AUTO_TRANSLATE_MAX_BLOCKS,
  AUTO_TRANSLATE_MAX_CHARS
} from './article-translation-controller.js';
import { researchText } from './research/labels.js';
import * as ui from './ui.js';
import { SecretField, SelectField, TextAreaField, TextField } from './ui-kit/fields.js';
import { InfoTip } from './ui-kit/Popover.js';

export const CUSTOM_LANGUAGE = '__custom__';
const L = ui.readerLabel;
const DISC =
  'group my-3 p-3 rounded-md border border-[var(--disclosure-border,var(--line))] bg-[var(--disclosure-bg,var(--surface-sunken))]';
const SUM =
  'cursor-pointer text-xs font-semibold text-[var(--disclosure-ink,var(--purple))] group-open:mb-3';

export function formField(form: HTMLFormElement | null, name: string) {
  const item = form?.elements.namedItem(name);
  return item instanceof HTMLInputElement || item instanceof HTMLSelectElement ? item : null;
}

export function readZotero(form: HTMLFormElement, mode: 'desktop' | 'web') {
  const fd = new FormData(form);
  return {
    zoteroMode: mode,
    zoteroLibraryType:
      fd.get('zoteroLibraryType') === 'group' ? ('group' as const) : ('user' as const),
    zoteroLibraryId: formField(form, 'zoteroLibraryId')?.value ?? '',
    zoteroApiKey: String(fd.get('zoteroApiKey') ?? ''),
    clearZoteroKey: fd.has('clearZoteroKey')
  };
}

type KeySpec = readonly [string, string, boolean, string, string?, string?, string?];
function keyField([
  name,
  clearName,
  saved,
  brand,
  clearEn = brand,
  clearZh = clearEn,
  ph
]: KeySpec) {
  return (
    <SecretField
      key={name}
      name={name}
      clearName={clearName}
      label={brand ? L(`${brand} API key`, `${brand} API 密钥`) : L('API key', 'API 密钥')}
      saved={saved}
      savedPlaceholder={L('Key saved', '已保存密钥')}
      placeholder={ph ?? L('Optional', '选填')}
      clearLabel={L(`Remove saved ${clearEn} key`, `移除已保存的${clearZh}密钥`)}
    />
  );
}

function aiStatus(d: Settings): string {
  if (d.aiMode === 'dsh') {
    return L(
      `New translations use the DSH model ${d.hostModel || d.hostProvider || ''}.`,
      `新翻译使用 DSH 模型 ${d.hostModel || d.hostProvider || ''}。`
    );
  }
  if (d.aiMode === 'api') {
    return L(
      `New translations use the configured API model ${d.model}.`,
      `新翻译使用已配置的 API 模型 ${d.model}。`
    );
  }
  return d.localTranslationAvailable
    ? L(
        'No online model connected. English to Simplified Chinese uses the installed local model. Other languages need a connected model.',
        '尚未连接在线模型。英文译为简体中文使用已安装的本地模型；其他语言需要连接模型。'
      )
    : L('Connect a model to translate new passages.', '连接模型后即可翻译新段落。');
}

export function AiTab({
  data: d,
  lang,
  onLang
}: {
  data: Settings;
  lang: string;
  onLang: (v: string) => void;
}) {
  const cur = d.targetLanguage || lng.DEFAULT_TARGET_LANGUAGE;
  const custom = lang === CUSTOM_LANGUAGE;
  const langs: [string, string][] = [
    ...lng.TARGET_LANGUAGE_PRESETS.map((x): [string, string] => [x.id, L(x.labelEn, x.labelZh)]),
    [CUSTOM_LANGUAGE, L('Custom…', '自定义…')]
  ];
  const tip = researchText.longTranslationTip(AUTO_TRANSLATE_MAX_BLOCKS, AUTO_TRANSLATE_MAX_CHARS);
  const result = document.getElementById('translationProvenance');
  const resultLabel = result && !result.hidden ? result.textContent : '';
  const resetRoute = (form: HTMLFormElement | null) => {
    const url = formField(form, 'baseUrl');
    const model = formField(form, 'model');
    const key = formField(form, 'apiKey');
    const clear = formField(form, 'clearApiKey');
    if (url && model && key && clear instanceof HTMLInputElement) {
      url.value = defaultTranslationConnection.baseUrl;
      model.value = defaultTranslationConnection.model;
      key.value = '';
      clear.checked = true;
    }
  };
  const apiFields = (
    <>
      <TextField
        name="baseUrl"
        type="url"
        label={L('API base URL', 'API 接口地址')}
        defaultValue={d.baseUrl}
      />
      <TextField name="model" label={L('Model', '模型')} defaultValue={d.model} />
      {keyField([
        'apiKey',
        'clearApiKey',
        d.hasApiKey,
        '',
        'model',
        '模型',
        L('Optional for local models', '本地模型可留空')
      ])}
      <button type="button" class="btn" onClick={e => resetRoute(e.currentTarget.form)}>
        {L('Restore automatic route on save', '保存时恢复自动路由')}
      </button>
    </>
  );
  return (
    <>
      <div class="flex items-center gap-1 mt-3 mb-2">
        <h3 class="m-0">{L('Language model', '语言模型')}</h3>
        <InfoTip text={tip} label={L('Auto-translation threshold', '自动翻译阈值')} />
      </div>
      <p class="hint">{aiStatus(d)}</p>
      <p class="hint">
        {L('Displayed translation', '当前显示的译文')} ·{' '}
        {resultLabel || L('No result displayed', '尚无译文')}
      </p>
      <p class="hint">
        {L(
          'Save connections to apply changes to future requests. The translation pane identifies existing results. Paper Chat has a separate question-model selector.',
          '保存连接后，新请求使用此设置。已有译文的来源见译文栏；论文聊天另有提问模型选择器。'
        )}
      </p>
      {d.aiMode === 'dsh' ? (
        <details class={`settings-advanced ${DISC}`}>
          <summary class={SUM}>{L('Override with custom API', '使用自定义 API 覆盖')}</summary>
          {apiFields}
        </details>
      ) : (
        apiFields
      )}
      <SelectField
        name="langPreset"
        label={L('Translation language', '翻译目标语言')}
        value={lang}
        options={langs}
        onChange={onLang}
      />
      <TextField
        name="customLang"
        label={L('Custom target language', '自定义目标语言')}
        defaultValue={lng.findTargetLanguagePreset(cur) ? '' : cur}
        placeholder={L('e.g. Portuguese, Italian, Arabic', '例如：葡萄牙语、意大利语、阿拉伯语')}
        maxLength={lng.TARGET_LANGUAGE_MAX_LENGTH}
        hidden={!custom}
        required={custom}
        disabled={!custom}
      />
      <TextAreaField
        id="settingsGlossary"
        name="glossary"
        label={L('Translation glossary', '翻译术语表')}
        rows={3}
        defaultValue={d.glossary ?? ''}
        placeholder={L(
          'One entry per line: KV = key-value cache (term only to keep unchanged)',
          '每行一条：KV = 键值缓存（仅填术语则保留原文）'
        )}
      />
      <p class="hint">
        {L(
          'Applies to Online model & Local EN→ZH on new or re-translated pages (cached pages need Re-translate); # lines ignored.',
          '适用于在线模型与本地英译中（新译或重译生效，缓存页需重译）；忽略 # 行。'
        )}
      </p>
      <details class={`settings-prompts ${DISC}`}>
        <summary class={SUM}>{L('Custom research prompts', '自定义学术提示词')}</summary>
        <TextAreaField
          id="settingsCustomPrompts"
          name="customPrompts"
          label={L('Prompt templates', '提示词模板')}
          rows={4}
          defaultValue={d.customPrompts ?? ''}
          placeholder={L(
            'One per line: Label | Prompt (prefix paper: or selection: to scope)',
            '每行一条：标签 | 提示词（可加 paper: 或 selection: 限定范围）'
          )}
        />
        <p class="hint mb-1">
          {L(
            'Shown as 1-click chips in empty Paper chat and Selection chat. Lines starting with # are ignored.',
            '会在空的全文问答与选段讨论中显示为快捷提示词，以 # 开头的行会被忽略。'
          )}
        </p>
      </details>
    </>
  );
}

export function ZoteroTab(p: {
  data: Settings;
  mode: 'desktop' | 'web';
  onMode: (v: 'desktop' | 'web') => void;
  formRef: { current: HTMLFormElement | null };
  heading: boolean;
}) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState('');
  const ver = useRef(0);
  const web = p.mode === 'web';
  const clear = () => {
    ver.current += 1;
    setResult('');
  };
  const onTest = async () => {
    const form = p.formRef.current;
    if (!form || (web && !formField(form, 'zoteroLibraryId')?.reportValidity())) {
      return;
    }
    const id = ++ver.current;
    setTesting(true);
    setResult(L('Checking library access…', '正在连接资料库…'));
    try {
      const res = await ui.api('zotero.status', readZotero(form, p.mode));
      if (id === ver.current) {
        setResult(ui.zoteroStatusText(res));
      }
    } catch (e) {
      if (id === ver.current) {
        setResult(ui.message(e));
      }
    } finally {
      setTesting(false);
    }
  };
  return (
    <div onInput={clear} onChange={clear}>
      {p.heading && <h3>Zotero</h3>}
      <SelectField
        name="zoteroMode"
        label={L('Zotero connection', '连接方式')}
        value={p.mode}
        options={[
          ['desktop', L('Desktop app on this computer', '本机 Zotero')],
          ['web', L('Web library', 'Zotero 网页资料库')]
        ]}
        onChange={v => p.onMode(v === 'desktop' ? 'desktop' : 'web')}
      />
      <p class="hint" hidden={web}>
        {L(
          'Open Zotero and enable “Allow other applications on this computer to communicate with Zotero” in Settings → Advanced.',
          '打开 Zotero，在「设置 → 高级」中启用「允许此计算机上的其他应用程序与 Zotero 通信」。'
        )}
      </p>
      <div hidden={!web}>
        <SelectField
          name="zoteroLibraryType"
          label={L('Library type', '资料库类型')}
          defaultValue={p.data.zoteroLibraryType || 'user'}
          options={[
            ['user', L('Personal library', '个人资料库')],
            ['group', L('Group library', '群组资料库')]
          ]}
        />
        <TextField
          name="zoteroLibraryId"
          label={L('Zotero library ID', 'Zotero 资料库 ID')}
          defaultValue={p.data.zoteroLibraryId}
          inputMode="numeric"
          pattern="[1-9][0-9]*"
          maxLength={24}
          required={web}
          disabled={!web}
        />
        {keyField([
          'zoteroApiKey',
          'clearZoteroKey',
          p.data.hasZoteroKey,
          'Zotero',
          'Zotero',
          ' Zotero ',
          L('Optional for public libraries', '公开资料库可留空')
        ])}
        <p class="hint">
          {L(
            'Enter a library ID to browse public items. Private libraries also need a key with read access.',
            '公开资料库填写 ID 即可浏览。私有资料库还需要具有读取权限的密钥。'
          )}
        </p>
        <a
          class="external"
          href="https://www.zotero.org/settings/keys"
          target="_blank"
          rel="noopener noreferrer"
        >
          {L('Zotero library IDs and API keys ↗', '查看 Zotero 资料库 ID 和密钥 ↗')}
        </a>
      </div>
      <div class="flex items-center flex-wrap gap-x-2 gap-y-1 text-xs">
        <button type="button" class="btn" disabled={testing} onClick={() => void onTest()}>
          {L('Test Zotero connection', '测试 Zotero 连接')}
        </button>
        <span role="status">{result}</span>
      </div>
    </div>
  );
}

export function AcademicTab({ data: d }: { data: Settings }) {
  const keys: KeySpec[] = [
    [
      'openAlexApiKey',
      'clearOpenAlexApiKey',
      Boolean(d.hasOpenAlexApiKey),
      'OpenAlex',
      'OpenAlex',
      ' OpenAlex '
    ],
    [
      'semanticScholarApiKey',
      'clearSemanticScholarApiKey',
      Boolean(d.hasSemanticScholarApiKey),
      'Semantic Scholar',
      'Semantic Scholar',
      ' Semantic Scholar '
    ],
    ['ncbiApiKey', 'clearNcbiApiKey', Boolean(d.hasNcbiApiKey), 'NCBI / PubMed', 'NCBI', ' NCBI ']
  ];
  return (
    <>
      <h3>{L('Academic graph APIs', '学术图谱接口')}</h3>
      <p class="hint">
        {L(
          'All citation graph features work keyless. Optional free keys raise rate limits.',
          '所有学术图谱功能默认免密钥可用，选填免费密钥可提高速率上限。'
        )}
      </p>
      <SelectField
        id="settingsArxivFormat"
        name="arxivFormat"
        label={researchText.arxivFormat()}
        defaultValue={d.arxivFormat === 'pdf' ? 'pdf' : 'html'}
        options={[
          ['html', researchText.arxivHtmlDefault()],
          ['pdf', 'PDF']
        ]}
      />
      <TextField
        name="openAlexEmail"
        type="email"
        label={L('OpenAlex email (polite pool)', 'OpenAlex 邮箱（高速通道）')}
        defaultValue={d.openAlexEmail ?? ''}
        placeholder={L('you@university.edu', '选填，例如：邮箱地址')}
      />
      {keys.map(keyField)}
    </>
  );
}
