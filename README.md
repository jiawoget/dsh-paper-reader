# DSH Paper Reader

[中文使用与交付说明](交付说明.md)

Paper Reader runs inside the DeepSeek Harness (DSH) Web sidebar for side-by-side reading of PDFs, web articles, and OpenStax books. You can translate passages into your chosen language, ask questions about a passage, figure, or whole paper, keep source-linked Notes and Marks, and export BibTeX or RIS citations. A companion Chrome and Edge extension adds selection lookup and page capture on ordinary websites.

The interface switches automatically between English and Simplified Chinese based on your browser locale. Dark mode follows DSH Web (`body[data-ds-dark-theme]`) or your system `prefers-color-scheme: dark` setting in standalone tabs, including the extension popup and floating card. PDF pages default to a white paper surface, and you can switch page surfaces under `Aa` between Paper, Warm Sepia, Low-Glare Dim, and Smart Dark.

## Install in DSH

Requires Node.js `>=24.9`. Tested with DeepSeek Harness Web `0.2.2-rc.5`.

1. Open **Plugins → Add plugin** in the DSH sidebar.
2. Paste `github:jiawoget/dsh-paper-reader` and choose **Install**. When DSH prompts for `dsh-paper-reader`'s git build script (`prepare`, which compiles `dist/` locally) and then install scripts from `onnxruntime-node` or `protobufjs`, review the list and choose **Allow these scripts and retry**.
3. Choose **Enable now** (and restart DSH if prompted), then open **Paper Reader** in the sidebar to view the bundled bilingual paper.

To install from a terminal instead, stop any running `dsh web` process and run:

```sh
dsh plugin --profile web add github:jiawoget/dsh-paper-reader --allow-build=onnxruntime-node --allow-build=protobufjs
dsh web
```

The `--allow-build` flags cover the two production dependencies with install scripts (`onnxruntime-node` and `protobufjs`). Because `dsh-paper-reader` builds `dist/` locally via its git `prepare` script, pnpm blocks that step on first run and prints an exact commit-pinned key (`dsh-paper-reader@git+https://github.com/jiawoget/dsh-paper-reader.git#<commit-sha>: true`). Add that key under `allowBuilds:` in `<DSH_HOME>/profiles/web/pnpm-workspace.yaml` (or pass it verbatim as `--allow-build=<printed-key>`) and re-run the command. To uninstall later, open **Plugins → Installed plugins → dsh-paper-reader → Uninstall**.

### Windows Installation, Proxy & Recovery

Installing Paper Reader does not require the browser extension ZIP; load the [optional browser extension](#optional-browser-extension) separately only if you need lookup or capture on external websites.

**GUI install (fresh DSH profile):**

1. Open DSH Web, choose **Continue** on Preview Notice, and click **Close** on Get started.
2. Open **Plugins → Add plugin**, enter `github:jiawoget/dsh-paper-reader`, keep the default source, and choose **Install**.
3. When prompted for build/install scripts, allow `dsh-paper-reader`'s git `prepare` build script and verify `onnxruntime-node` and `protobufjs`, then choose **Allow these scripts and retry**.
4. Choose **Enable now**, open **Paper Reader** in the sidebar, and verify the bundled sample opens immediately (page 6/16) with working **Bilingual** view and no LLM credentials required.

**CLI install (PowerShell):**

If PowerShell blocks `dsh` scripts, allow local signed scripts once with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` (or `Set-ExecutionPolicy -Scope Process Bypass` for the current session only). Stop any running `dsh web` process and run without a local source `--patch` (if pnpm prints a commit-pinned `allowBuilds` key for `dsh-paper-reader`, add it to `%DSH_HOME%\profiles\web\pnpm-workspace.yaml` and re-run):

```powershell
dsh plugin --profile web add github:jiawoget/dsh-paper-reader --allow-build=onnxruntime-node --allow-build=protobufjs
dsh web --host localhost --port 0 --no-open
```

To prepare offline English-to-Chinese translation weights before disconnecting from the internet, run:

```powershell
dsh plugin --profile web exec paper-reader-install-model
```

**Network, proxy, Git, and mainland China mirror recovery:**

| Symptom | Cause | Recovery |
|---|---|---|
| `Cannot access GitHub`, `ENOTFOUND`, `ERR_PNPM_GIT_RESOLVE_FAILED`, `Could not resolve host: github.com` | GitHub DNS unreachable or proxy not inherited by Node/pnpm | Set process-scoped `HTTP_PROXY`, `HTTPS_PROXY`, `NODE_USE_ENV_PROXY=1`, and loopback `NO_PROXY`, then rerun `dsh`. |
| `missing config key GIT_CONFIG_KEY_0` | Stray `GIT_CONFIG_*` variables injected into the shell | Clear `Env:GIT_CONFIG_*` in the current shell and retry. |
| **Use mainland China mirror** clears the URL into an empty package-name field (`Install` disabled) | DSH host GUI behavior (tracked in DSH host core, outside this plugin repo) | Keep the default source with the proxy variables below, or install via the PowerShell CLI commands above. |

```powershell
$env:HTTP_PROXY = "http://<proxy-host>:<port>"
$env:HTTPS_PROXY = "http://<proxy-host>:<port>"
$env:NODE_USE_ENV_PROXY = "1"
$env:NO_PROXY = "127.0.0.1,localhost"
Remove-Item Env:GIT_CONFIG_* -ErrorAction SilentlyContinue
```

**Uninstall and clean-restart check:**

1. Open **Plugins → Installed plugins → dsh-paper-reader → Uninstall**, confirm, and reload the Plugins page.
2. Stop and restart `dsh web`, then confirm 0 Paper Reader sidebar entries and 0 installed `dsh-paper-reader` entries.
3. Uninstalling removes the plugin package; local reading data lives separately under `%DSH_HOME%\paper-reader` (default `%USERPROFILE%\.dsh\paper-reader`, overridable via `PAPER_READER_HOME`).

## Library and reading modes

### Sources and local document management

Open **Library** to load five kinds of sources:

- **Local PDFs**: Choose Open a PDF to import one or more files (up to 80 MB each), or drag and drop PDFs onto the reader or Library dialog. Paper Reader extracts embedded PDF metadata, arXiv IDs, DOIs, and per-page text into a local SQLite FTS5 index (`doc_pages_fts`). The bundled 16-page PagedAttention paper opens on page 6 with a prebuilt Simplified Chinese translation.
- **Abstract only and bulk references**: Import paywalled papers as `Abstract only` records (from citation views, Deep Search, Field Trends, or bulk `.bib`, `.ris`, and CSV import in Library). Drag and drop a PDF onto the `Attach PDF` dropzone later to upgrade the record in place while keeping its `docId`, tags, notes, screening decisions, and extraction cells. Library also exports selected or full libraries to `.bib`, `.ris`, or CSV.
- **Web articles, arXiv, and DOIs**: Choose Open web page and paste an HTTP/HTTPS article URL, a bare arXiv ID (such as `2309.06180`), an `arxiv.org/abs/` or `arxiv.org/pdf/` URL, or a bare DOI (`10.xxxx/...`). Bare arXiv IDs and `arxiv.org/abs/` URLs prefer arXiv HTML by default (switchable to PDF in the import toggle or Connections) and fall back to PDF when HTML is unavailable; explicit `arxiv.org/pdf/` URLs import PDF directly; DOIs import an open-access PDF when available and fall back to readable HTML; ordinary webpages extract prose, code blocks, figures, tables, and equations with offline figure caching.
- **OpenStax books**: Paste an OpenStax book or section URL and choose Open book. The Contents tab groups sections by chapter, downloads each section on demand, and resumes at the last paragraph you read.
- **Zotero libraries**: Open Library → Zotero to browse desktop or web collections, filter by title, author, or year, and open attached PDFs or linked webpages.

On this device (the default Library tab when Zotero is not connected) stores opened documents for offline access. Filter by reading status (Unread, Reading, Done, Starred) or type (PDF, Web, Book), sort by recently read, recently added, or title, and organize items with stars and tags. Each row tracks reading progress (`p. N / M` for PDFs, `%` scroll progress for web articles, and section resume for OpenStax books). The search bar searches across local documents, notes, and marks; click any hit to jump straight to that document, note, or highlight. You can rename or delete any imported document there; deleting removes its files, cached translations across languages, SQLite records (Notes, Marks, Paper chat, vocabulary entries, outlines, citations, and triage/progress metadata), and saved browser reading state. The bundled PagedAttention sample stays protected from renaming and deletion.

### Bilingual reading, navigation, PDF controls, and offline model

Papers start in Original view. Select text in either language to highlight its counterpart, or switch to Bilingual view (Translation on narrow screens) to compare both columns side by side. On phones (`<= 520px`), the reader switches to a compact topbar (`<= 52px`) and a thumb-reachable bottom bar with `>= 44×44px` touch targets.

For PDFs, choose translation scope between Full page, Active column, and Active passage, or toggle between Read text and View PDF page. When a bilingual pane is narrower than 500 px, Full page automatically switches to Active column to keep translated text legible. Use the inline language selector and Re-translate button in the translation header to switch target languages or re-run the current page (or pick Re-translate passage from the selection card's More menu). Figure lettering, table cells, and display equations remain in their printed form while prose and captions translate.

Adjust PDF display with `Aa` (Paper, Warm Sepia, Low-Glare Dim, Smart Dark), zoom presets (Fit page, `75%`, Fit width, `125%`, `150%`, `200%`), `-`/`+` buttons, or `Ctrl/Cmd+Wheel`. Move through long papers with 50-step jump history (`<` / `>`, `Alt+←` / `Alt+→`), native PDF internal links, Contents bookmarks (or Generate contents with AI when a PDF has none), and cross-page full-text search (`Ctrl/Cmd+F`) across PDFs, web articles, OpenStax books, and cached translations. To restore default pane widths after resizing, use More actions → Reset reading layout.

Open **Connections** (More actions → Connections) to manage settings across four tabs (AI & Translation, Obsidian, Zotero, Academic APIs) with a sticky Save connections footer. Under AI & Translation, choose from eight built-in translation languages (Simplified Chinese, Traditional Chinese, English, Japanese, Korean, French, German, Spanish) or Custom… (up to 64 characters), define a Translation glossary (`term = translation`, or `term` alone to keep it unchanged) to lock terms during AI translation, and add custom research prompt templates. Under Academic APIs, optionally enter free keys for OpenAlex (email or key), Semantic Scholar, or NCBI/PubMed to raise public API rate limits. Cached pages are stored per language, so switching back reuses prior translations without repeating model requests. When a translation request fails, the translated header offers Retry translation and Connections.

Both the bundled PagedAttention translation and the optional local CPU translator apply only when Translation language is Simplified Chinese; other languages require a connected DSH or custom LLM. To install the optional offline English-to-Chinese OPUS-MT model (about 120 MB, SHA-256 verified, pinned to commit `046f55ae`), run:

```sh
dsh plugin --profile web exec paper-reader-install-model
```

From a local clone, run `npm run install:translation-model` instead. Without configured LLM credentials, Paper Reader falls back to this local model for imported PDFs. Override its weights directory with `PAPER_READER_MT_MODEL_DIR`. ([OPUS-MT model card](https://huggingface.co/Helsinki-NLP/opus-mt-en-zh) · [Pinned model files](https://huggingface.co/Xenova/opus-mt-en-zh/tree/046f55aec303cdee3e0318604406d4df20f1e8ea))

### Skins

Paper Reader uses a pluggable multi-skin system (`src/reader/skin/`, `public/skins/<id>/`) shipping **Blue Ink** (default) and **Classic**. Switch under **More actions → Skin** (radio selector listing all registered skins). The choice is stored in this browser (`localStorage["reader.skin"]`), initialized before paint via `public/skin-init.js`, and applies to both light and dark themes.

Blue Ink follows one rule: the paper is printed in black, and everything the reader adds is in a second ink. Navigation, translations, notes, and answers are set in blue; text quoted from the paper stays black. Pages already read fan out behind the left edge of the sheet and pages still to come behind the right edge, and the page number sits large in the outer margin. Highlights and selections on a PDF page go on like marker ink: they tint the paper and leave the type black. Headings use the Newsreader typeface (SIL OFL 1.1), self-hosted under `public/assets/fonts/` so the skin works offline.

The live interface only fades or unrolls. A page turn or layout change flies a bitmap snapshot of the sheet rather than moving the sheet, so selections and page notes keep their exact positions. All animation is off under `prefers-reduced-motion: reduce`, and switching to Classic unmounts all Blue Ink observers and margin marks cleanly.

## Questions, Marks, and Notes

### Selection card, screenshots, and Paper chat

Selecting text opens a selection card with up to four primary actions: Highlight (with one-click Yellow/Key point, Green/Method, and Purple/Question dots), Ask AI (with Explain inside the discussion panel), Write note, and More (Save word, Re-translate passage, Insert passage link, Locate, and view switching). While drafting a note, Insert into note places selected text from an AI reply at the cursor, and saved notes become context for later questions about that passage.

For figures, tables, or equations in a PDF, web article, or OpenStax book, choose **Capture** in the top toolbar (or press `s`) and drag a box over the cutout overlay. From the capture bar you can Ask, Explain, Write note, Pin, Copy PNG, Save PNG, or Cancel. Pin creates up to three draggable, collapsible, zoomable floating figure cards that stay on screen across page turns and jump back to the source page through jump history. Choose Add a screenshot beside a follow-up to compare two regions together. Vision-capable models read cropped images directly; text-only models use selectable text inside the crop.

Open **Paper chat** at the bottom of the reader (**Section chat** for OpenStax books) to ask about the whole document. Replies stream incrementally with live Markdown and KaTeX rendering, and clicking Stop keeps the partial reply with Retry, Copy, and Delete controls. You can also copy or delete individual exchanges and reset threads with Clear chat. Clickable `(p. N)` chips inside AI answers jump directly to the cited page.

Use the inline Question model popover (shared with passage questions) to pick a DSH model and reasoning effort by name, and attach the active selection with Use selected passage. Empty threads offer built-in bilingual research prompt chips (Structured Brief, Datasets & Metrics, Methodology Critique, Key Equations & Notation in Paper chat; Explain Step-by-Step, Extract Equation (LaTeX), Extract Table (Markdown), Intuition & Example in Selection/Region chat) alongside custom templates defined under Connections → AI & Translation → Custom research prompts. Unsent passage discussion drafts also appear under Unsent questions. Save any reply with Add to Notes, or highlight a sentence to Save selection (with Undo and View), and reopen the original thread later via View discussion.

### Notes, Marks, Reading Pack export, and Obsidian sync

The sidebar organizes study panels across four tabs: Contents, Notes, Marks, and Reference. Dock the sidebar on the left or right, float it over the paper, or let narrow screens switch it to a bottom sheet.

- **Notes**: a Markdown editor with a Markdown source toggle, Refresh notes, and bidirectional passage links. Place the cursor in a sentence or table cell, select a passage in the paper, and choose Insert passage link to jump back later.
- **Marks**: collects Yellow (Key point), Green (Method), and Purple (Question) highlights alongside page pins (Add page note / Pin on PDF), with All, Highlights, and Page notes tabs, color filter pills, keyword search, and Cite in Notes.
- **Reading Pack Markdown export**: both Notes and Marks include Copy Markdown and Download .md actions that export YAML frontmatter, notes, vocabulary, and page-grouped highlights and page notes.
- **Highlight display**: under Notes, set Highlights to In Notes to show highlights alongside matching notes, or In Marks only to keep the writing area clear.
- **Vocabulary and history**: open More actions → Vocabulary and history to search saved words and prior lookups across documents.

To sync notes with Obsidian, choose **Connect Obsidian** (or Connections → Obsidian) and pick your local vault folder. Paper Reader edits `.md` files directly under `<vault>/Paper Reader/` (one file per paper, or one file per chapter for OpenStax books such as `Paper Reader/principles-finance/1 Introduction to Finance.md`) and stores linked source copies under `Paper Reader/Sources/`. Export to Obsidian writes notes and Marks together while preserving bidirectional sync; Saved to vault confirms writes, Refresh notes loads external edits, and Compare latest resolves conflicting edits side by side.

## Citations and Zotero

Hover, click, or keyboard-focus numbered citations in the text to open the citation popover with Jump to References (p. N), Copy, and Open / Import (which imports linked arXiv, DOI, or web references straight into the reader). Open the **Reference** tab to edit document metadata inline (Edit metadata for title, authors, venue, year, and DOI), inspect the compact Smart Citations mini-badge (clicking any stance tally opens `Citations` pre-filtered, alongside a Scite report link) and `Earlier / Later / Similar` graph triggers, preview formatted BibTeX / RIS output, and export via Copy BibTeX, Download .bib, Copy RIS, or Download .ris. Exports build deterministic ASCII citekeys, escape LaTeX special characters, detect arXiv IDs, extract academic HTML `<meta>` tags (`citation_*` and `dc.*`) from imported webpages, and merge fields from linked Zotero items.

For desktop Zotero access, turn on "Allow other applications on this computer to communicate with Zotero" in Zotero's advanced settings. For remote access, open Connections → Zotero (or Library → Zotero → Connection settings), switch to Web library, and enter your library ID (plus a read-access API key for private libraries). From Reference, you can link a document to an existing Zotero item or file it into collections. ([Zotero Local API](https://www.zotero.org/support/dev/web_api/v3/local_api) · [Zotero Web API](https://www.zotero.org/support/dev/web_api/v3/basics))

## Research Workspace and DSH host tools

Click `⤢` in the sidebar header, press `Ctrl/Cmd+Shift+R`, or use the Library dialog entry to open the full-page **Research Workspace** without adding buttons to the reading topbar. Press `⤡` or `Esc` to return to the exact paper and page you left; clicking any cited paper or quote inside the workspace opens that passage and shows a floating return pill to restore your workspace view and filters.

The workspace hosts six flat views behind an auto-collapsing SVG icon rail:

- **Deep Search**: 2-3 round interruptible non-keyword literature search (Scoping questions, live round telemetry with Stop, and ranked results with Match %, rationale, inline abstracts, and Watchlist incremental tracking).
- **Citation Map**: Seed-based `Earlier`, `Later`, and `Similar` paper exploration over OpenAlex, Semantic Scholar, Europe PMC/PubMed, and arXiv, with breadcrumb history, `Network | Timeline` SVG graph, and in-place `Abstract only` or OA PDF saving.
- **Citations**: Smart citation stance tallies (`Supporting`, `Extending`, `Contrasting`, `Mentioning`, `Unclassified`) from Semantic Scholar and Europe PMC alongside 100% offline local-library back-citations, section/source/year facets, local reclassification, and Scite report links.
- **Review Table**: Two-step `Screening` and `Extraction` workflow with CS/AI and Medicine/Pharmacy PICO presets, custom columns, Pilot (3 papers) and Run all execution with Stop/Retry, deterministic quote verification against indexed pages, manual override locks, keyboard-navigable Evidence Inspector, and CSV/Markdown export.
- **Field Trends**: `Topic × Year` heatmap over OpenAlex and Europe PMC/PubMed with Volume, Growth, and Citation Heat modes, `My Library` coverage counts, blind-spot filtering, and per-cell paper drilldown.
- **Library Chat**: Three-pane library synthesis (navigation rail, streaming chat with preset prompts and clickable `(Author, Year, p. N)` jump citations, and a categorized paper-scope selector) backed by cached paper cards and FTS5 excerpts.

When running inside DSH with the host `tools` service active, Paper Reader registers four read-only tools via `ctx.inject(['tools'], ...)` and `ctx.tools.register()` that never write to SQLite:

- `paper_reader_search`: searches local FTS5 pages, document metadata, notes, and highlights (`query`, optional `topic`, `limit` `1..50`).
- `paper_reader_topic_summary`: summarizes a topic or the whole library from documents, cached paper cards, saved review tables, and aggregated limitations/open problems (`topic` optional).
- `paper_reader_citation_stance`: returns citation stance tallies, cached external stances, Scite report URL, and live offline local back-citations (`docId`, `doi`, `arxivId`, or `query`, plus optional `direction`).
- `paper_reader_field_trends`: queries read-only field trends across OpenAlex and/or Europe PMC with local library coverage (`query`, optional `windowYears` `3|5|8`, `metric`, `sources`).

## Keyboard shortcuts

Press `?` or open **More actions → Keyboard shortcuts** inside the reader to open the two-column shortcut modal. Single-key shortcuts pause automatically while typing in inputs, the Notes editor, or open dialogs.

| Area | Key | Action |
|---|---|---|
| Reading | `←` / `→` | Previous or next PDF page / OpenStax book section |
| Reading | `g` | Go to page |
| Reading | `Alt+←` / `Alt+→` | Jump back or forward in reading history |
| Reading | `Ctrl/Cmd+F` | Find in document |
| Reading | `b` | Toggle Original and Bilingual view |
| Reading | `s` | Ask with a screenshot (Capture) |
| Reading | `+` / `=` / `-` | Zoom in or zoom out |
| Reading | `?` | Open keyboard shortcuts |
| Reading | `Esc` | Cancel screenshot, close menu, card, search, or dialog |
| Panels | `l` | Open Library |
| Panels | `Ctrl/Cmd+Shift+R` | Toggle Research Workspace |
| Panels | `n` / `c` / `m` / `r` | Toggle Notes, Contents, Marks, or Reference sidebar |
| Panels | `←` / `→` / `Home` / `End` | Switch tabs in sidebar, Library, Connections, or Vocabulary and history |
| Notes editor | `Ctrl/Cmd+S`, `Ctrl/Cmd+B`, `Ctrl/Cmd+I` | Save notes, bold text, italic text |
| Notes editor | `Ctrl/Cmd+Z` / `Ctrl/Cmd+Y` | Undo or redo |
| Composers | `Enter` / `Shift+Enter` | Send Paper chat or selection message / new line |
| Composers | `Ctrl/Cmd+Enter` | Save selection note or mark |

## Optional browser extension

To look up passages or capture login-gated pages on any website, clone the repository (or download and extract the [repository ZIP](https://github.com/jiawoget/dsh-paper-reader/archive/refs/heads/main.zip)) and build locally with `npm ci && npm run build`. Then open the extensions page in Chrome or Edge, turn on Developer mode, choose **Load unpacked**, and select `dist/extension`.

The extension reuses your signed-in DSH Web session in the same browser profile and needs no separate pairing token. Open the extension popup, expand **Connection settings**, enter your Local DSH address (default `http://127.0.0.1:29812`), and keep that DSH Web tab open.

In the popup, choose Enable selection cards to show the floating card (Translate, Explain in context, Ask, ☆ Save word, Add to Notes, Read ↗) when you highlight text, Open in Paper Reader to capture and open the active page, or Save silently to library to save the page in the background without switching tabs and flash a `✓` badge on the extension icon. On `arxiv.org/abs/`, `arxiv.org/pdf/`, and `.pdf` tabs, capture imports the paper directly instead of scraping the browser PDF viewer. Right-clicking a page or selection also exposes Translate selection with DSH and Open in Paper Reader.

## Development and testing

Source code, build scripts, and tests use strict TypeScript (`Node.js >=24.9`). Build artifacts under `dist/` are gitignored and built locally via `npm run build` (and automatically via `prepare` on install). Static assets live in `public/` and `extension/`.

```sh
npm ci
npm run format:check
npm run typecheck
npm run build
npm run check
npm run metrics
npm run dev
npm start
npm test
npm run test:components
npm run test:pw
npm run test:coverage
npm run check:ux-smoke
npm run test:e2e
```

- `npm run format` / `npm run format:check` formats and verifies `src/`, `public/`, `extension/`, `tests/`, and `scripts/` with Prettier (`printWidth: 100`).
- `npm run build` runs `npm run typecheck` and bundles all server, web, client, and extension targets into `dist/`. `npm run dev` watches source and asset files.
- `npm run check` runs the 4-layer static quality gate: ESLint + SonarJS (`lint:ts`), Stylelint (`lint:css`), `ast-grep` policy scan (`lint:ast`), `dependency-cruiser` architecture/cycle rules (`lint:deps`), Knip dead-code check (`lint:dead`), and `jscpd` token-based clone detection (`lint:dup`).
- `npm run metrics` reports 4D anti-gaming metrics (Prettier LoC, AST statements, AST non-trivia nodes, and gzipped `dist/` bundle sizes) compared against `.ci/metrics-baseline.json`.
- `npm run check:ux-smoke` runs deterministic desktop (`1024–1440px`) and mobile (`390×844`) Light/Dark geometry, touch-target, and overflow checks across `ink` and `classic` skins.
- `npm start` launches local DSH Web with `paper-reader.patch.yml` on `http://127.0.0.1:29812`.
- `npm test` runs the pure-Node `node:test` unit and integration suites under `tests/*.test.ts`.
- `npm run test:components` runs the Chromium-backed browser component tests under `tests/components/*.test.ts`.
- `npm run test:pw` runs `@playwright/test` E2E specs (`tests/e2e/*.spec.ts`) with worker-scoped isolated DSH hosts.
- `npm run test:coverage` runs `tests/*.test.ts` with Node's built-in V8 coverage report over `src/**`.
- `npm run test:e2e` runs the Playwright suites in 4-way parallel inside isolated Chrome profiles against ephemeral DSH hosts (`--port 0` and temporary `DSH_HOME`).

To run a single default E2E suite, invoke scripts from `package.json` such as `npm run test:browser`, `npm run test:extension`, `npm run test:integrations`, `npm run test:target-language`, `npm run test:citation-export`, `npm run test:dark-theme-a11y`, or `npm run test:shortcuts-i18n`.

Three default `npm run test:e2e` suites (`npm run test:reader-selection`, `npm run test:paper-chat`, and `npm run test:zotero-desktop`) also accept optional local-PDF or live-service environment variables, while `npm run test:passage-links` and `npm run test:reading-layout` accept an optional local PDF path as a CLI argument.

Four opt-in suites stay outside `npm run test:e2e` because they require an external PDF, live internet access, or a live model: `npm run test:pdf-artwork`, `npm run test:floating-selection`, `npm run test:zotero-public`, and `npm run test:sidebar-model`.

Runtime data defaults to `$DSH_HOME/paper-reader` (or `~/.dsh/paper-reader`). Key environment variables:

- `PAPER_READER_HOME`: overrides the plugin data directory.
- `PAPER_READER_MT_MODEL_DIR`: overrides the local OPUS-MT weights directory.
- `PAPER_READER_HEADED=1`, `CHROME_PATH`, `DSH_ENTRY`: controls visible Playwright runs and binary paths for E2E suites.
- `PAPER_READER_LIVE_CHAT=1`, `PAPER_READER_SELECTION_PDF`, `PAPER_READER_LIVE_ZOTERO_DESKTOP=1`: enables live-model, external-PDF, or Windows desktop Zotero write tests.

Browse acceptance walkthroughs and screenshots for [OpenStax and Google Research](docs/acceptance/books-and-blog/ACCEPTANCE.md), [web reading and Zotero](docs/acceptance/web-zotero/ACCEPTANCE.md), and [the contents sidebar and PDF outline](docs/acceptance/sidebar-contents/ACCEPTANCE.md).

Kwon and colleagues' PagedAttention paper is distributed under CC BY 4.0; the bundled Simplified Chinese edition is an adaptation. See [Paper attribution and license](public/assets/paper-attribution.txt).
