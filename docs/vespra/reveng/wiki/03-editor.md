# 03 — Editor Architecture (`src/vs/editor/`)

> Citation-backed reverse-engineering reference for **Vespra Code 1.150.0** (`package.json` version `1.150.0`). Every architectural claim below cites a verified `path:line` from the tree. When code and this page disagree, the code wins.

## Table of contents

1. [Architectural boundary](#1-architectural-boundary)
2. [Buffer & model layer](#2-buffer--model-layer)
3. [ViewModel & View](#3-viewmodel--view)
4. [Diff editor](#4-diff-editor)
5. [Language feature services & editor contributions](#5-language-feature-services--editor-contributions)
6. [Editor web workers](#6-editor-web-workers)
7. [Appendix: directory map](#7-appendix-directory-map)

---

## 1. Architectural boundary

### Why `src/vs/editor` cannot import `workbench`

The VS Code / Vespra layered stack is `base → platform → editor → workbench` (documented in `.github/copilot-instructions.md:17-30`). That dependency direction is **machine-enforced** by ESLint rule `local/code-import-patterns` (`.eslint-plugin-local/code-import-patterns.ts:79-91`, message points at the Source Code Organization wiki).

For files under `src/vs/editor/~`, the allowed import targets are only:

- `vs/base/~`
- `vs/base/parts/*/~`
- `vs/platform/*/~`
- `vs/editor/~`
- plus a few named packages (`@vscode/tree-sitter-wasm`, `@vscode/diff`)

(`eslint.config.js:1706-1714`)

`vs/workbench/**` is **not** on that list. Workbench may import editor (`eslint.config.js:1796-1804`: `src/vs/workbench/~` restrictions include `vs/editor/~`), but editor must not import workbench. Contrib packages under `src/vs/editor/contrib/*/~` are likewise restricted to base/platform/editor (`eslint.config.js:1717-1724`).

A concrete accommodation for this one-way rule: the multi-diff widget needs workbench-looking UI (resource labels, toolbars) without importing workbench. It takes an injected `IWorkbenchUIElementFactory` whose comment states the problem explicitly (`src/vs/editor/browser/widget/multiDiffEditor/workbenchUIElementFactory.ts:22-27`).

### Entry points: `editor.all.ts`, `editor.api.ts`, `editor.main.ts`, `standalone/`

| Entry | Role |
|---|---|
| `editor.all.ts` | Side-effect import barrel that loads `CodeEditorWidget`, the diff contribution, and every editor contrib (suggest, hover, folding, inline completions, GPU actions, …) (`src/vs/editor/editor.all.ts:7-68`). |
| `editor.api.ts` | Monaco public API surface: sets standalone-friendly `EditorOptions` defaults, builds `api.editor` / `api.languages` via `createMonacoEditorAPI` / `createMonacoLanguagesAPI`, optionally assigns `globalThis.monaco` (`src/vs/editor/editor.api.ts:13-55`). |
| `editor.main.ts` | Standalone Monaco product entry: imports `editor.all.js`, adds standalone-only contribs (iPad keyboard, inspect tokens, quick access, …), then re-exports `editor.api` (`src/vs/editor/editor.main.ts:6-16`). |
| `standalone/` | Self-contained DI + services (`standaloneServices.ts`), `StandaloneCodeEditor` / diff / languages APIs, theme, Tree-sitter library stub — enough to run Monaco without a workbench. |

`tsconfig.monaco.json` includes `vs/editor/*` plus `vs/base/{common,browser}/*` and `vs/platform/*/ {common,browser}/*` only — no workbench (`src/tsconfig.monaco.json:19-31`). That is the compile-time boundary of the extractable Monaco package.

### Standalone Monaco vs IDE-integrated `CodeEditorWidget`

Both paths share the same widget class:

1. **IDE / workbench**: `AbstractTextCodeEditor.createEditorControl` instantiates `CodeEditorWidget` directly through the workbench instantiation service (`src/vs/workbench/browser/parts/editor/textCodeEditor.ts:40-41`).
2. **Standalone Monaco**: `monaco.editor.create(...)` → `StandaloneServices.initialize` → `StandaloneEditor` / `StandaloneCodeEditor`, which **extends** `CodeEditorWidget` (`src/vs/editor/standalone/browser/standaloneEditor.ts:49-51`, `src/vs/editor/standalone/browser/standaloneCodeEditor.ts:280-303`).

So `CodeEditorWidget` is the shared IDE+Monaco core; standalone wraps it with standalone keybindings/services and a public `create()` factory, while workbench panes own the widget as their editor control.

```mermaid
flowchart TB
  subgraph Boundary["Layer boundary (eslint code-import-patterns)"]
    Base["vs/base"]
    Platform["vs/platform"]
    Editor["vs/editor"]
    WB["vs/workbench"]
    Base --> Platform --> Editor --> WB
  end

  subgraph Entries["Editor entry points"]
    All["editor.all.ts<br/>contrib side-effects"]
    API["editor.api.ts<br/>monaco.* exports"]
    Main["editor.main.ts<br/>Monaco product"]
    Main --> All
    Main --> API
  end

  subgraph Consumers["Consumers of CodeEditorWidget"]
    Standalone["standalone/StandaloneCodeEditor<br/>extends CodeEditorWidget"]
    IDE["workbench AbstractTextCodeEditor<br/>createInstance(CodeEditorWidget)"]
  end

  All --> Standalone
  All --> IDE
  API --> Standalone
```

---

## 2. Buffer & model layer

Primary location: `src/vs/editor/common/model/`.

### Piece tree text buffer

`PieceTreeTextBuffer` implements `ITextBuffer` and owns a `PieceTreeBase` (`src/vs/editor/common/model/pieceTreeTextBuffer/pieceTreeTextBuffer.ts:34-50`).

`PieceTreeBase` is a red-black tree of “pieces” over string buffers:

- Buffer `0` is the mutable change buffer; subsequent buffers hold original chunk text (`src/vs/editor/common/model/pieceTreeTextBuffer/pieceTreeBase.ts:268-270`, create path at `:284-317`).
- Metadata tracked: `_lineCnt`, `_length`, EOL (`\n` / `\r\n`), search cache (`:271-278`).

Edits splice pieces rather than rewriting a contiguous string — that is why large-file editing stays cheap relative to a flat buffer.

### `TextModel`

`TextModel` is the public `ITextModel` implementation (`src/vs/editor/common/model/textModel.ts:186`). Construction wires:

| Field | Role | Citation |
|---|---|---|
| `_buffer: ITextBuffer` | Piece-tree (or empty) content | `:254-255`, assigned `:329-330` |
| `_commandManager: EditStack` | Undo/redo stack bridge | `:273`, created `:382` |
| `_decorations` + `_decorationsTree` | Decoration map + interval trees | `:287-288`, `:379-380` |
| `_tokenizationTextModelPart` | Syntax / semantic tokenization | `:293-294`, created `:360` |
| `@IUndoRedoService` | Platform undo service | `:310` |

Versioning: `_versionId` increases on edits; `_alternativeVersionId` can move backward on undo (`src/vs/editor/common/model/textModel.ts:264-267` comments).

### Decorations interval tree

Low-level structure: `IntervalNode` / `IntervalTree` in `intervalTree.ts` (`src/vs/editor/common/model/intervalTree.ts:141`, `:243`). Operations include `intervalSearch`, `insert`, `delete`, and `acceptReplace` for edit propagation (`:253-291`, edit accept around `:310`).

`TextModel` hosts three trees via `DecorationsTrees` (`src/vs/editor/common/model/textModel.ts:2197-2216`):

- `_decorationsTree0` / `_decorationsTree1` — ordinary decorations (overview-ruler vs non)
- `_injectedTextDecorationsTree` — injected text (ghost-text-like injections at model level)

Searches fan out across trees (`:2239-2242`).

### Undo / redo (`IUndoRedoService`)

`EditStack` pushes `IResourceUndoRedoElement`s into platform `IUndoRedoService` (`src/vs/editor/common/model/editStack.ts:11`, `:24`).

`TextModel` API:

- `pushEditOperations` → `_commandManager.pushEditOperation` (`src/vs/editor/common/model/textModel.ts:1340-1438`)
- `undo()` / `redo()` delegate to `_undoRedoService.undo/redo(this.uri)` (`:1604-1613`)
- Snapshots via `_undoRedoService.createSnapshot(this.uri)` when first stacking (`:1286`, `:1436`)

This keeps multi-resource workspace undos (platform) coordinated with per-model edit stacks (editor).

### Tokenization state (TextMate + Tree-sitter)

`TokenizationTextModelPart` owns the active syntax backend as an observable (`src/vs/editor/common/model/tokens/tokenizationTextModelPart.ts:32-97`):

- If `ITreeSitterLibraryService.supportsLanguage(languageId)` → `TreeSitterSyntaxTokenBackend` (`:65-79`)
- Else → `TokenizerSyntaxTokenBackend` (TextMate / classic tokenizer path; file comment `/** For TextMate */` at `src/vs/editor/common/model/tokens/tokenizerSyntaxTokenBackend.ts:25-26`), driven by `TokenizationRegistry` (`:51-57`)

Tree-sitter library access is the editor-layer service `ITreeSitterLibraryService` (`src/vs/editor/common/services/treeSitter/treeSitterLibraryService.ts:10-25`) — `getParserClass()`, `supportsLanguage()`, `getLanguage()`, highlight/injection queries. Standalone registers `StandaloneTreeSitterLibraryService` (`standaloneServices.ts` import at `src/vs/editor/standalone/browser/standaloneServices.ts:108`, registration `:1176`). There is no file literally named `treeSitterParserService` in this tree; the parser constructor comes from `getParserClass()` on that library service.

Semantic tokens (LSP) live beside syntax tokens in a `SparseTokensStore` on the same part (`src/vs/editor/common/model/tokens/tokenizationTextModelPart.ts:33`, `:109`).

---

## 3. ViewModel & View

### Pipeline overview

```mermaid
flowchart LR
  PT["PieceTreeTextBuffer"] --> TM["TextModel"]
  TM --> VM["ViewModel<br/>viewModelImpl.ts"]
  VM -->|"coordinatesConverter<br/>wrapping / hidden areas"| VL["ViewLayout + view lines"]
  VM --> V["View<br/>view.ts"]
  V --> Lines["ViewLines<br/>viewport virtualization"]
  V --> GPU["ViewLinesGpu / EditorViewGpu<br/>optional"]
  V --> EC["NativeEditContext<br/>or TextAreaEditContext"]
  CEW["CodeEditorWidget"] -->|"_attachModel"| VM
  CEW -->|"_createView"| V
```

### Coordinates conversion, wrapping, folding / hidden areas

`ViewModel` constructs projected lines (`ViewModelLinesFromProjectedModel`) or an identity mapping for huge models (`src/vs/editor/common/viewModel/viewModelImpl.ts:51-124`). It exposes:

- `coordinatesConverter: ICoordinatesConverter` (`:63`, created `:124`) — interface in `src/vs/editor/common/coordinatesConverter.ts:10-29` (`convertViewPositionToModelPosition`, `convertModelPositionToViewPosition`, visibility helpers).
- Line-break computers for wrapping (`createLineBreaksComputer` at `src/vs/editor/common/viewModel/viewModelImpl.ts:189-190`).
- `setHiddenAreas` merges sources and updates line mapping (`src/vs/editor/common/viewModel/viewModelImpl.ts:595-609`). Folding contrib applies collapsed ranges via `editor.setHiddenAreas(hiddenRanges, this)` (`src/vs/editor/contrib/folding/browser/folding.ts:361`), which `CodeEditorWidget` forwards to the view model (`src/vs/editor/browser/widget/codeEditor/codeEditorWidget.ts:638`).

Cursors, decorations, and viewport recovery all go through the converter so model offsets stay consistent when wraps/folds change line numbering in the view.

### `CodeEditorWidget` → `View`

On `setModel` / `_attachModel`, the widget:

1. Builds a `ViewModel` with DOM + monospace line-break factories (`src/vs/editor/browser/widget/codeEditor/codeEditorWidget.ts:1764-1784`).
2. Subscribes to outgoing view-model events and re-fires editor events (`:1789-1891`).
3. Calls `_createView(viewModel)` and appends `view.domNode` (`:1893-1924`).

`_modelData` then holds `{ model, viewModel, view, hasRealView, … }` (`:1924`). Typing/paste/cut go `View → commandDelegate → ViewModel` (`:1927-1948` region).

### Viewport virtualization (`ViewLines`)

`ViewLines.renderText(viewportData)` only materializes the visible viewport (`src/vs/editor/browser/viewParts/viewLines/viewLines.ts:686-695`): `_visibleLines.renderLines(viewportData)` then syncs scroll width/height. Horizontal reveal and max-line-width updates run after lines are in the DOM (`:697-734`). This is the classic Monaco virtualization: off-screen lines are not kept as DOM nodes.

### GPU rendering

Present under `src/vs/editor/browser/gpu/` (`ViewGpuContext` creates a WebGPU canvas/device — `src/vs/editor/browser/gpu/viewGpuContext.ts:31-43`).

`View` reads `EditorOption.experimentalGpuAcceleration` (`src/vs/editor/browser/view.ts:270-277`):

- `'on'` → instantiate `ViewLinesGpu`
- `'editorView'` → full GPU editor view path that can suppress CPU overlays (overview ruler, selections, guides, …) when GPU capabilities cover them (`:290-383`)

GPU mark overlay and atlas/raster/renderStrategy subfolders implement glyph atlas + WGSL rectangle rendering.

### Input: `NativeEditContext` vs legacy `TextAreaEditContext`

`View._instantiateEditContext` picks the implementation from `EditorOption.effectiveEditContext` (`src/vs/editor/browser/view.ts:474-480`):

- **true** → `NativeEditContext`
- **false** → `TextAreaEditContext` (legacy path historically called “TextAreaHandler”)

`effectiveEditContext` is a computed option: `env.editContextSupported && options.editContext` (`src/vs/editor/common/config/editorOptions.ts:2138-2146`).

#### `NativeEditContext` (current default when supported)

- Focus DOM is a **`div.native-edit-context`**, not a textarea (`src/vs/editor/browser/controller/editContext/native/nativeEditContext.ts:92-93`).
- Uses the browser **`EditContext` API** (`EditContext.create(window)` at `:117-118`).
- Syncs model text into EditContext via `updateText` / `updateSelection` (`:438-453`).
- Listens for `textupdate` to emit type events (`:203+`), and separate `paste` / `copy` / `cut` DOM listeners (`:122-196`).
- Keeps a hidden readonly textarea only for IME (`_imeTextArea`, `:58`, `:94-98`).

#### `TextAreaEditContext` (legacy)

- Creates a real **`<textarea>`** and drives it through `TextAreaInput` / `TextAreaWrapper` (`src/vs/editor/browser/controller/editContext/textArea/textAreaEditContext.ts:180`, `:274-275`).
- Still the fallback when EditContext is unsupported or disabled.

#### Why automated tools must **paste** rather than `fill`

Automation `fill()` / `type()` helpers typically set `.value` on an `<input>`/`<textarea>` or use contenteditable execCommand. That does **not** drive Monaco correctly when Native Edit Context is on:

1. The focused node is a **`div`** bound to `EditContext`, not a textarea whose `.value` maps to the buffer (`src/vs/editor/browser/controller/editContext/native/nativeEditContext.ts:92-118`).
2. Buffer mutations are applied only when EditContext fires **`textupdate`** (typed input) or when the **`paste`** listener calls `_viewController.paste(...)` (`:167-196`). Setting DOM text without those events leaves `TextModel` unchanged.
3. Even on the legacy textarea path, Monaco owns textarea state through `TextAreaInput` and continuously reconciles it with the model; raw `.value = …` races that state machine (`src/vs/editor/browser/controller/editContext/textArea/textAreaEditContext.ts:207-275`).

Clipboard **paste** (or the editor’s programmatic `type` / `executeEdits` APIs) goes through the same command delegate as a user paste, so it updates the view model and piece tree. Prefer paste / `editor.trigger('keyboard', 'type', …)` / model `pushEditOperations` in tests and RPA.

---

## 4. Diff editor

### `DiffEditorWidget`

Located at `src/vs/editor/browser/widget/diffEditor/diffEditorWidget.ts`. Class extends `DelegatingEditor` and implements `IDiffEditor` (`:62`). Constructor builds side-by-side DOM (original / modified / accessible viewer) (`:120-124`), scoped context keys, and embeds two code editors via `DiffEditorEditors` (`:92`). Diff state lives in observable `DiffEditorViewModel` (`:125-126`).

Diff computation is not inlined in the widget: `WorkerBasedDocumentDiffProvider.computeDiff` calls `IEditorWorkerService.computeDiff` (`src/vs/editor/browser/widget/diffEditor/diffProviderFactoryService.ts:45-72`, `:124`). Algorithms selectable: `'legacy' | 'advanced' | 'advanced-external' | 'advanced-wasm'` (`:212`, and `DiffAlgorithmName` in `src/vs/editor/common/services/editorWorker.ts:20`).

### Lines diff algorithms

`DefaultLinesDiffComputer` (`src/vs/editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.ts:23-36`):

- Line hashing → `LineSequence`
- Small inputs: `DynamicProgrammingDiffing`; larger: `MyersDiffAlgorithm` (`:77-80` region, imports `:16-17`)
- Optional move detection via `computeMovedLines` (`:18`)
- Heuristic cleanup (`optimizeSequenceDiffs`, short-match removal, …) (`:19`)

Registry facade `linesDiffComputers` exposes legacy / default / external / wasm factories (`src/vs/editor/common/diff/linesDiffComputers.ts:11-16`).

### Multi-file diff

`MultiDiffEditorWidget` (`src/vs/editor/browser/widget/multiDiffEditor/multiDiffEditorWidget.ts:28`) virtualizes many `DiffEditorWidget` instances through `MultiDiffEditorWidgetImpl` + `DiffEditorItemTemplate`, with compressed scroll layout helpers in the same folder. Workbench supplies `IWorkbenchUIElementFactory` so labels stay workbench-themed without an editor→workbench import (`src/vs/editor/browser/widget/multiDiffEditor/workbenchUIElementFactory.ts:28-43`). Standalone can still construct it with an empty factory (`src/vs/editor/standalone/browser/standaloneEditor.ts:103-105`).

### Agent Host `diffWorkerMain.ts` → `vs/editor/common/diff/**`

Normally `vs/platform/*` may **not** import `vs/editor`. An explicit eslint exception exists for the Agent Host diff worker:

```text
target: src/vs/platform/agentHost/node/diffWorkerMain.ts
restrictions: … + 'vs/editor/common/diff/**'
```

(`eslint.config.js:1661-1668`)

That worker imports `DefaultLinesDiffComputer` and the diff algorithm timeout helpers directly (`src/vs/platform/agentHost/node/diffWorkerMain.ts:8-9`) and runs `computeDiffWithRawChanges` for agent-side diff counts / hunks (`:18-23`). This reuses editor diff math inside a Node `worker_threads` context without pulling browser editor UI.

---

## 5. Language feature services & editor contributions

### Language feature registry & worker architecture

```mermaid
flowchart TB
  subgraph Main["Renderer / main thread"]
    LFS["ILanguageFeaturesService<br/>languageFeatures.ts"]
    LFR["LanguageFeatureRegistry&lt;T&gt;<br/>per provider kind"]
    Contrib["Editor contribs<br/>suggest / hover / codeAction /<br/>inlineCompletions …"]
    EWS["EditorWorkerService"]
    LFS --> LFR
    Contrib -->|"all(model) / ordered(model)"| LFR
    Contrib --> EWS
  end

  subgraph Providers["Provider registrars"]
    ExtHost["Extension host<br/>(workbench api)"]
    BuiltIn["Built-in providers<br/>(word-based complete, links)"]
    ExtHost -->|"register(selector, provider)"| LFR
    BuiltIn -->|"register('*', …)"| LFR
  end

  subgraph Worker["Editor web worker"]
    EW["EditorWorker<br/>editorWebWorker.ts"]
    Mirror["WorkerTextModelSyncServer<br/>mirror models"]
    Diff["$computeDiff / links /<br/>unicode / section headers"]
    EW --> Mirror
    EW --> Diff
  end

  EWS -->|"WebWorkerDescriptor<br/>editorWebWorkerMain"| EW
  EWS -->|"sync models + RPC"| Mirror
```

### `ILanguageFeaturesService`

Decorator + interface listing every registry (`src/vs/editor/common/services/languageFeatures.ts:10-83`), including:

- Navigation: `definitionProvider`, `referenceProvider`, `implementationProvider`, …
- Editing aids: `completionProvider`, `codeActionProvider`, `renameProvider`, `documentPasteEditProvider`, …
- Presentation: `hoverProvider`, `inlayHintsProvider`, `codeLensProvider`, …
- AI-adjacent: `inlineCompletionsProvider` (`:68`) — ghost text **and** inline edits / next-edit suggestions share this provider channel
- Structural: `foldingRangeProvider`, `documentSymbolProvider`, `structuralDiffProvider`

Implementation constructs one `LanguageFeatureRegistry` per field and registers as a delayed singleton (`src/vs/editor/common/services/languageFeaturesService.ts:12-48`, `:61`).

`LanguageFeatureRegistry.register(selector, provider)` scores providers by language selector and notebook affinity (`src/vs/editor/common/languageFeatureRegistry.ts:56-90`).

### Completions, hover, code actions, inline completions / ghost text / inline edits

Contribs are pulled in by `editor.all.ts`:

| Feature | Contribution entry | Notes |
|---|---|---|
| Suggest (completions UI) | `contrib/suggest/browser/suggestController.js` (`src/vs/editor/editor.all.ts:57-58`) | Reads `completionProvider` |
| Hover | `contrib/hover/browser/hoverContribution.js` (`src/vs/editor/editor.all.ts:35`) | Reads `hoverProvider` |
| Code actions | `contrib/codeAction/browser/codeActionContributions.js` (`src/vs/editor/editor.all.ts:14`) | Reads `codeActionProvider` |
| Inline completions | `contrib/inlineCompletions/browser/inlineCompletions.contribution.js` (`src/vs/editor/editor.all.ts:28`) | Registers `InlineCompletionsController` (`src/vs/editor/contrib/inlineCompletions/browser/inlineCompletions.contribution.ts:17`) |

Inline completions model distinguishes:

- **Ghost text** completions — `GhostTextView` renders after/overlapping text (`src/vs/editor/contrib/inlineCompletions/browser/view/ghostText/ghostTextView.ts:62`, `:241-250`)
- **Inline edits / next-edit suggestions** — `InlineEditItem` (`isInlineEdit = true`) in `src/vs/editor/contrib/inlineCompletions/browser/model/inlineSuggestionItem.ts:393-459`, with dedicated inline-edit views under `contrib/inlineCompletions/browser/view/inlineEdits/`

Both flow from `inlineCompletionsProvider` registrations; the item factory chooses edit vs completion shape (`src/vs/editor/contrib/inlineCompletions/browser/model/inlineSuggestionItem.ts:31-42`).

### Editor contributions registry

`src/vs/editor/browser/editorExtensions.ts` defines:

- `EditorContributionInstantiation` enum: `Eager`, `AfterFirstRender`, `BeforeFirstInteraction`, `Eventually`, `Lazy` (`:34-65`) — controls when `CodeEditorContributions` constructs each contrib after widget creation.
- `registerEditorContribution(id, ctor, instantiation)` (`:552-553`)
- `registerEditorAction(...)` (`:533-535`)
- `EditorExtensionsRegistry` / `EditorContributionRegistry` store descriptions consumed by `CodeEditorWidget` / `CodeEditorContributions`

Eager contributions alone may participate in view-state save/restore (`:36-38` comment).

---

## 6. Editor web workers

| Piece | Path | Role |
|---|---|---|
| Service (main thread) | `browser/services/editorWorkerService.ts` | `EditorWorkerService` implements `IEditorWorkerService`; owns `WorkerManager` + descriptor (`:61-89`) |
| Contract | `common/services/editorWorker.ts` | `IEditorWorkerService` methods: diff, dirty diff, unicode highlights, word ranges, section headers, … (`:34-65`) |
| Worker implementation | `common/services/editorWebWorker.ts` | Class **`EditorWorker`** (historical name “editorSimpleWorker”) — `$computeDiff`, `$computeLinks`, model sync channels (`:75`, `$computeDiff` at `:133`) |
| Worker entry (bundled) | `common/services/editorWebWorkerMain.ts` | `bootstrapWebWorker(() => new EditorWorker(null))` |
| Monaco hook | `editor.worker.start.ts` | `start(createClient)` for monaco-editor host RPC (`:15-47`) |
| Host channel | `common/services/editorWorkerHost.ts` | Main↔worker host proxy |

Worker descriptor points at `vs/editor/common/services/editorWebWorkerMain.js` (`src/vs/editor/browser/services/editorWorkerService.ts:65-69`). `EditorWorkerClient` creates the client via `IWebWorkerService.createWorkerClient` and falls back to an in-process worker on failure (`:504-512`).

Default providers registered from the service: link provider + word-based completion provider both call into the worker (`:92-103`). Diff editors use the same service for heavy `$computeDiff` work (`:116-118`).

Mirror models are synchronized through `WorkerTextModelSyncServer` inside `EditorWorker` (`src/vs/editor/common/services/editorWebWorker.ts:78`, `:95-100`) so the worker can diff/tokenize without touching DOM.

---

## 7. Appendix: directory map

```text
src/vs/editor/
├── editor.all.ts          # Contrib side-effect barrel
├── editor.api.ts          # monaco.editor / monaco.languages exports
├── editor.main.ts         # Standalone Monaco entry
├── editor.worker.start.ts # monaco-editor worker RPC helper
├── browser/               # DOM widget, View, GPU, services, controller
│   ├── widget/codeEditor/codeEditorWidget.ts
│   ├── widget/diffEditor/
│   ├── widget/multiDiffEditor/
│   ├── view.ts / viewParts/viewLines/
│   ├── gpu/
│   ├── controller/editContext/{native,textArea}/
│   └── editorExtensions.ts
├── common/                # Pure TS: model, viewModel, diff, languages, workers
│   ├── model/             # TextModel, piece tree, interval tree, tokens/
│   ├── viewModel/         # ViewModel, projections, decorations
│   ├── diff/              # DefaultLinesDiffComputer, legacy, external/wasm
│   └── services/          # languageFeatures*, editorWorker*, treeSitter/
├── contrib/               # Feature modules (suggest, hover, folding, inlineCompletions, …)
├── standalone/            # Monaco-without-workbench DI + editors
└── test/                  # Unit tests mirroring the layers above
```

### Related one-way imports (quick reference)

| From | May import | Enforced at |
|---|---|---|
| `vs/editor/~` | `vs/base`, `vs/platform`, `vs/editor` | `eslint.config.js:1706-1714` |
| `vs/workbench/~` | above + `vs/workbench` | `eslint.config.js:1796-1804` |
| `agentHost/.../diffWorkerMain.ts` | platform + **`vs/editor/common/diff/**` only** | `eslint.config.js:1661-1668` |

---

*Generated against Vespra Code `1.150.0`. Re-verify cited lines after large editor refactors (`pnpm run valid-layers-check` when touching import boundaries).*
