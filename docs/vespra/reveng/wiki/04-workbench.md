# 04 — Workbench Architecture (`src/vs/workbench/`)

> Citation-backed reverse-engineering reference for **Vespra Code 1.150.0** (`package.json#version`). Every architectural claim below cites a verified `file:line` location under `/agent/repos/vespracode`. When code and this page disagree, the code wins.

## Table of contents

1. [Entrypoints & composition](#1-entrypoints--composition)
2. [Workbench class, lifecycle, and contributions](#2-workbench-class-lifecycle-and-contributions)
3. [Layout & UI parts](#3-layout--ui-parts)
4. [Key workbench services](#4-key-workbench-services)
5. [Major feature contributions (`contrib/`)](#5-major-feature-contributions-contrib)
6. [Vespra fork modifications inside workbench](#6-vespra-fork-modifications-inside-workbench)
7. [Mermaid diagrams](#7-mermaid-diagrams)

---

## 1. Entrypoints & composition

The workbench is assembled by **side-effect import graphs** (main files) plus a **platform bootstrapper** that constructs services and calls `Workbench.startup()`.

### 1.1 Shared composition — `workbench.common.main.ts`

`workbench.common.main.ts` is the shared import root for desktop and web. It pulls in editor/workbench core, actions, API extension points, layout parts, services, and feature contributions.

| Region | Role | Evidence |
|---|---|---|
| Editor/workbench core | `editor.all`, extension host contribution, workbench contribution, agents colors/sizes | `src/vs/workbench/workbench.common.main.ts:6-17` |
| Workbench actions | layout, navigation, window, workspace actions | `src/vs/workbench/workbench.common.main.ts:20-34` |
| Parts | editor, pane composite, banner, statusbar, menubar | `src/vs/workbench/workbench.common.main.ts:46-55` |
| Services | editor, working copy, auth, views, themes, MCP gallery hooks, … | `src/vs/workbench/workbench.common.main.ts:59-120` |
| Chat / MCP / sessions contrib | shared feature wiring | `src/vs/workbench/workbench.common.main.ts:231-260` |

Comment at the top of the desktop/web mains explicitly redirects common imports here:

- Desktop: `src/vs/workbench/workbench.desktop.main.ts:7-11`
- Web: `src/vs/workbench/workbench.web.main.ts:7-11`

### 1.2 Desktop — `workbench.desktop.main.ts` + `electron-browser/desktop.main.ts`

**Import graph.** Desktop main imports common, then desktop bootstrap, then Electron-specific services (native text files, lifecycle, search, MCP gallery, agent host, …):

- Common pull-in: `src/vs/workbench/workbench.desktop.main.ts:13-17`
- Desktop bootstrap import: `src/vs/workbench/workbench.desktop.main.ts:20-23`
- Native services (sample): `src/vs/workbench/workbench.desktop.main.ts:37-100`
- Desktop-only sessions contrib: `src/vs/workbench/workbench.desktop.main.ts:209`

**Runtime bootstrap.** `DesktopMain.open()` initializes services in parallel with DOM ready, constructs `Workbench`, and calls `startup()`:

```125:152:src/vs/workbench/electron-browser/desktop.main.ts
	async open(): Promise<void> {

		// Init services and wait for DOM to be ready in parallel
		const [services] = await Promise.all([this.initServices(), domContentLoaded(mainWindow)]);
		// ...
		const workbench = new Workbench(mainWindow.document.body, {
			extraClasses: this.getExtraClasses(),
			resetLayout: this.configuration['disable-layout-restore'] === true
		}, services.serviceCollection, services.logService);

		// Listeners
		this.registerListeners(workbench, services.storageService);

		// Startup
		const instantiationService = workbench.startup();

		// Window
		this._register(instantiationService.createInstance(NativeWindow));
	}
```

Desktop bootstrap also wires early infrastructure used by workbench services: `WorkspaceService`, agents-mode configuration, native storage/environment, remote authority, disk FS provider (`src/vs/workbench/electron-browser/desktop.main.ts:15-78`, `src/vs/workbench/electron-browser/desktop.main.ts:182+`).

### 1.3 Web — `workbench.web.main.ts` + `browser/web.main.ts`

**Import graph.** Web main imports common, web dialog contribution, `browser/web.main.js`, then browser-specific service implementations:

- Common + web main: `src/vs/workbench/workbench.web.main.ts:14-32`
- Browser services (search, textfile, lifecycle, MCP workbench management, …): `src/vs/workbench/workbench.web.main.ts:35-76`

**Runtime bootstrap.** `BrowserMain.open()` mirrors desktop: init services ∥ DOM ready → create workbench → `startup()` → `BrowserWindow`:

```132:147:src/vs/workbench/browser/web.main.ts
	async open(): Promise<IWorkbench> {

		// Init services and wait for DOM to be ready in parallel
		const [services] = await Promise.all([this.initServices(), domContentLoaded(getWindow(this.domElement))]);

		// Create Workbench
		const workbench = this.createWorkbench(this.domElement, services.serviceCollection, services.logService);

		// Listeners
		this.registerListeners(workbench);

		// Startup
		const instantiationService = workbench.startup();

		// Window
		this._register(instantiationService.createInstance(BrowserWindow));
```

Web uses IndexedDB / HTML / in-memory filesystem providers and browser storage (`src/vs/workbench/browser/web.main.ts:36-43`, `src/vs/workbench/browser/web.main.ts:65-68`).

### 1.4 Composition rule for services

`Workbench.initServices()` refuses ad-hoc service registration in `workbench.ts` and points authors at the main files:

```172:190:src/vs/workbench/browser/workbench.ts
	private initServices(serviceCollection: ServiceCollection): IInstantiationService {

		// Layout Service
		serviceCollection.set(IWorkbenchLayoutService, this);

		// !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!
		//
		// NOTE: Please do NOT register services here. Use `registerSingleton()`
		//       from `workbench.common.main.ts` if the service is shared between
		//       desktop and web or `workbench.desktop.main.ts` if the service
		//       is desktop only.
		//
		// !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!

		// All Contributed Services
		const contributedServices = getSingletonServiceDescriptors();
		for (const [id, descriptor] of contributedServices) {
			serviceCollection.set(id, descriptor);
		}
```

---

## 2. Workbench class, lifecycle, and contributions

### 2.1 `Workbench` extends `Layout`

`Workbench` is declared in `src/vs/workbench/browser/workbench.ts:66` and extends `Layout` (`src/vs/workbench/browser/workbench.ts:38`, `src/vs/workbench/browser/layout.ts`). Constructor marks perf start and installs error handlers (`src/vs/workbench/browser/workbench.ts:74-86`).

### 2.2 `startup()` sequence

`startup()` is the single orchestration entry (`src/vs/workbench/browser/workbench.ts:111-170`):

| Step | What happens | Lines |
|---|---|---|
| 1 | `initServices(serviceCollection)` | `workbench.ts:118` |
| 2 | Set markdown code-block renderer + hover delegates | `workbench.ts:130-136` |
| 3 | `initLayout(accessor)` | `workbench.ts:139` |
| 4 | Start workbench + editor-factory registries | `workbench.ts:142-143` |
| 5 | Context keys, listeners | `workbench.ts:146-149` |
| 6 | `renderWorkbench` → create DOM parts | `workbench.ts:152` |
| 7 | `createWorkbenchLayout()` + `layout()` | `workbench.ts:155-158` |
| 8 | `restore(lifecycleService)` | `workbench.ts:161` |

### 2.3 `initServices()` → `LifecyclePhase.Ready`

After singleton descriptors are applied and `InstantiationService` is created, lifecycle advances to **Ready**:

```195:206:src/vs/workbench/browser/workbench.ts
		instantiationService.invokeFunction(accessor => {
			const lifecycleService = accessor.get(ILifecycleService);
			// ...
			if (configurationService && 'acquireInstantiationService' in configurationService) {
				(configurationService as { acquireInstantiationService: (instantiationService: unknown) => void }).acquireInstantiationService(instantiationService);
			}

			// Signal to lifecycle that services are set
			lifecycleService.phase = LifecyclePhase.Ready;
		});
```

### 2.4 `initLayout()`

`Layout.initLayout` resolves layout-related services (editor, pane composites, views, title, statusbar, banner) and initializes layout state:

```392:435:src/vs/workbench/browser/layout.ts
	protected initLayout(accessor: ServicesAccessor): void {

		// Services
		this.environmentService = accessor.get(IBrowserWorkbenchEnvironmentService);
		this.configurationService = accessor.get(IConfigurationService);
		// ...
		this.editorService = accessor.get(IEditorService);
		this.editorGroupService = accessor.get(IEditorGroupsService);
		this.mainPartEditorService = this.editorService.createScoped(this.editorGroupService.mainPart, this._store);
		this.paneCompositeService = accessor.get(IPaneCompositePartService);
		this.viewDescriptorService = accessor.get(IViewDescriptorService);
		// ...
		this.registerLayoutListeners();

		// State
		this.initLayoutState(accessor.get(ILifecycleService), accessor.get(IFileService));
	}
```

### 2.5 `restore()` → `Restored` → `Eventually`

`restore()` asks parts to restore, then races `whenRestored` against a 2s timeout before setting phases:

```394:441:src/vs/workbench/browser/workbench.ts
	private restore(lifecycleService: ILifecycleService): void {

		// Ask each part to restore
		try {
			this.restoreParts();
		} catch (error) {
			onUnexpectedError(error);
		}

		this.whenReady.finally(() =>
			Promise.race([
				this.whenRestored,
				timeout(2000)
			]).finally(() => {
				// ...
				lifecycleService.phase = LifecyclePhase.Restored;

				const eventuallyPhaseScheduler = this._register(new RunOnceScheduler(() => {
					this._register(runWhenWindowIdle(mainWindow, () => lifecycleService.phase = LifecyclePhase.Eventually, 2500));
				}, 2500));
				eventuallyPhaseScheduler.schedule();
			})
		);
	}
```

`Layout.restoreParts()` restores editors (await groups ready; open instructed editors without blocking ready forever) and other part state (`src/vs/workbench/browser/layout.ts:1098-1169`).

### 2.6 `LifecyclePhase` enum

Defined in `src/vs/workbench/services/lifecycle/common/lifecycle.ts:193-221`:

| Phase | Value | Meaning |
|---|---|---|
| `Starting` | 1 | About to start getting ready; work here blocks editor show |
| `Ready` | 2 | Services ready; UI about to restore; still blocks editor show |
| `Restored` | 3 | Views/panels/editors restored; editors get time to resolve content |
| `Eventually` | 4 | After restore + idle delay (2–5 seconds) |

Default phase on the abstract lifecycle service is `Starting` (`src/vs/workbench/services/lifecycle/common/lifecycleService.ts:38-39`).

### 2.7 `registerWorkbenchContribution2` & `WorkbenchPhase`

`WorkbenchPhase` maps 1:1 onto lifecycle phases (`src/vs/workbench/common/contributions.ts:31-62`):

| `WorkbenchPhase` | Maps to | Semantics |
|---|---|---|
| `BlockStartup` | `LifecyclePhase.Starting` | Blocks editor show |
| `BlockRestore` | `LifecyclePhase.Ready` | Blocks editor show |
| `AfterRestored` | `LifecyclePhase.Restored` | Preferred for most work |
| `Eventually` | `LifecyclePhase.Eventually` | Deferred idle work |

Registration API overloads (`src/vs/workbench/common/contributions.ts:153-157`, exported binder at `src/vs/workbench/common/contributions.ts:409-411`):

- Phase-based: instantiate when lifecycle reaches that phase
- **Lazy**: `{ lazy: true }` — only created via `getWorkbenchContribution(id)` (`src/vs/workbench/common/contributions.ts:64-70`, `src/vs/workbench/common/contributions.ts:196-226`)
- **On-editor**: `{ editorTypeId }` — instantiate when that editor pane is created (`src/vs/workbench/common/contributions.ts:72-78`, `src/vs/workbench/common/contributions.ts:254-262`)

Instantiation strategy by phase (`src/vs/workbench/common/contributions.ts:278-349`):

- `Starting` / `Ready`: **synchronous & blocking**
- `Restored` / `Eventually`: **idle-scheduled** (`runWhenGlobalIdle`), with forced timeouts 500ms / 3000ms; Eventually awaits Restored completion

Registry start is invoked from `Workbench.startup()` (`src/vs/workbench/browser/workbench.ts:142`).

---

## 3. Layout & UI parts

### 3.1 `Parts` enum

Canonical part IDs live in `src/vs/workbench/services/layout/browser/layoutService.ts:21-33`:

```21:33:src/vs/workbench/services/layout/browser/layoutService.ts
export const enum Parts {
	TITLEBAR_PART = 'workbench.parts.titlebar',
	BANNER_PART = 'workbench.parts.banner',
	ACTIVITYBAR_PART = 'workbench.parts.activitybar',
	SIDEBAR_PART = 'workbench.parts.sidebar',
	PANEL_PART = 'workbench.parts.panel',
	AUXILIARYBAR_PART = 'workbench.parts.auxiliarybar',
	SESSIONS_PART = 'workbench.parts.sessions',
	CUSTOM_VIEW_GRID_PART = 'workbench.parts.customViewGrid',
	CHAT_PART = 'workbench.parts.chat',
	EDITOR_PART = 'workbench.parts.editor',
	STATUSBAR_PART = 'workbench.parts.statusbar'
}
```

Classic shell parts (titlebar, banner, activitybar, sidebar, panel, auxiliary bar, editor, statusbar) are always created in `renderWorkbench` (`src/vs/workbench/browser/workbench.ts:325-343`). **`CHAT_PART` is optional** — only created if a feature registered the part at window start (`src/vs/workbench/browser/workbench.ts:331-332`, `src/vs/workbench/browser/layout.ts:1798-1802`).

`SESSIONS_PART` and `CUSTOM_VIEW_GRID_PART` are first-class layout IDs used by the Agents/Sessions shell (see §6).

### 3.2 Grid assembly

`createWorkbenchLayout()` binds part views and deserializes a `SerializableGrid` (`src/vs/workbench/browser/layout.ts:1778-1885`). Chat joins the view map only when present (`src/vs/workbench/browser/layout.ts:1873-1875`).

### 3.3 Editor parts & groups

| Type | Path | Role |
|---|---|---|
| `EditorParts` | `src/vs/workbench/browser/parts/editor/editorParts.ts:75` | Multi-window `IEditorGroupsService` / `IEditorPartsView` |
| `EditorGroupView` | `src/vs/workbench/browser/parts/editor/editorGroupView.ts:68` | One editor group UI/state |
| Main part wiring | imported from common main | `src/vs/workbench/workbench.common.main.ts:48-50` |

`EditorParts` tracks MRU parts across windows and modal editor state (`src/vs/workbench/browser/parts/editor/editorParts.ts:79-118`).

### 3.4 Pane composites (sidebar / panel / auxiliary bar)

`AbstractPaneCompositePart` (`src/vs/workbench/browser/parts/paneCompositePart.ts:126`) implements `IPaneCompositePart` (`src/vs/workbench/browser/parts/paneCompositePart.ts:52-124`): open/close pane composites, pinned view-container bars, visibility. Pane composite service is imported in common main (`src/vs/workbench/workbench.common.main.ts:51`).

### 3.5 `ViewsRegistry` & `ViewContainersRegistry`

Registry IDs (`src/vs/workbench/common/views.ts:35-36`):

- `ViewContainersRegistry` → `IViewContainersRegistry` (`src/vs/workbench/common/views.ts:149-203`), impl registered at `src/vs/workbench/common/views.ts:280`
- `ViewsRegistry` → `IViewsRegistry` (`src/vs/workbench/common/views.ts:408-434`), impl registered at `src/vs/workbench/common/views.ts:588`

Features register containers into a `ViewContainerLocation` (Sidebar / Panel / AuxiliaryBar) and views into those containers — e.g. SCM:

```55:66:src/vs/workbench/contrib/scm/browser/scm.contribution.ts
const viewContainer = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry).registerViewContainer({
	id: VIEWLET_ID,
	title: localize2('source control', 'Source Control'),
	ctorDescriptor: new SyncDescriptor(SCMViewPaneContainer),
	storageId: 'workbench.scm.views.state',
	icon: sourceControlViewIcon,
	alwaysUseContainerInfo: true,
	order: 2,
	hideIfEmpty: true,
}, ViewContainerLocation.Sidebar, { doNotRegisterOpenCommand: true });

const viewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);
```

### 3.6 Chat host & sessions host parts (layout extensions)

- **Chat host part**: `ChatHostPart` — grid part beside the editor that hosts feature-provided chat content (`src/vs/workbench/browser/parts/chat/chatHostPart.ts:17-23`).
- **Sessions part**: `SessionsPart` — card that hosts session grid/list content for a window (`src/vs/workbench/browser/parts/sessions/sessionsPart.ts:24-29`).

---

## 4. Key workbench services

Service interfaces live primarily under `src/vs/workbench/services/` (**97** top-level service folders). Implementations are selected by environment via `registerSingleton` in the main files. Below: the services called out for this page.

### 4.1 `IEditorService`

- Decorator / interface: `src/vs/workbench/services/editor/common/editorService.ts:17`, `src/vs/workbench/services/editor/common/editorService.ts:159+`
- Responsibilities: active/visible editors, open/close events, open APIs (see interface members from `src/vs/workbench/services/editor/common/editorService.ts:163`)
- Browser impl imported in common main: `src/vs/workbench/workbench.common.main.ts:75`

### 4.2 `ITextFileService`

- Decorator / interface: `src/vs/workbench/services/textfile/common/textfiles.ts:23-25`
- Exposes `files` / `untitled` managers, encoding helpers, `isDirty` / `save` / `saveAs` (`src/vs/workbench/services/textfile/common/textfiles.ts:33-60`)
- Desktop: `nativeTextFileService` (`src/vs/workbench/workbench.desktop.main.ts:37`); web: `browserTextFileService` (`src/vs/workbench/workbench.web.main.ts:39`)

### 4.3 `IWorkingCopyService`

- Decorator / interface: `src/vs/workbench/services/workingCopy/common/workingCopyService.ts:15`, `src/vs/workbench/services/workingCopy/common/workingCopyService.ts:25+`
- Dirty/modified tracking and register/unregister/save events (`src/vs/workbench/services/workingCopy/common/workingCopyService.ts:30-80`)
- Wired in common main: `src/vs/workbench/workbench.common.main.ts:107-109`

### 4.4 `IConfigurationService` → `WorkspaceService`

Workbench refines platform configuration as `IWorkbenchConfigurationService` (`src/vs/workbench/services/configuration/common/configuration.ts:70-71`). The primary implementation is:

```68:68:src/vs/workbench/services/configuration/browser/configurationService.ts
export class WorkspaceService extends Disposable implements IWorkbenchConfigurationService, IWorkbenchWorkspaceContextService {
```

It merges default → policy → application/profile user → remote user → workspace → folder configuration (class fields at `src/vs/workbench/services/configuration/browser/configurationService.ts:72-87`). Constructed early in both desktop and web bootstrappers (`src/vs/workbench/electron-browser/desktop.main.ts:15`, `src/vs/workbench/browser/web.main.ts:31`).

### 4.5 `IAuthenticationService`

- Decorator / interface: `src/vs/workbench/services/authentication/common/authentication.ts:137-139`
- Provider registration, sessions change events, declared providers (`src/vs/workbench/services/authentication/common/authentication.ts:142-176`)
- Browser impl imported in common main: `src/vs/workbench/workbench.common.main.ts:115-119`

### 4.6 `ISearchService` (ripgrep)

- Decorator / interface: `src/vs/workbench/services/search/common/search.ts:45-60` (`textSearch`, `fileSearch`, provider registration)
- Native text search engine: `RipgrepTextSearchEngine` (`src/vs/workbench/services/search/node/ripgrepTextSearchEngine.ts:27`)
- File search spawns ripgrep via `spawnRipgrepCmd` (`src/vs/workbench/services/search/node/fileSearch.ts:20`, `src/vs/workbench/services/search/node/ripgrepFileSearch.ts:18`)
- Desktop wires `electron-browser/searchService`; web uses browser search service (`src/vs/workbench/workbench.desktop.main.ts:90`, `src/vs/workbench/workbench.web.main.ts:38`)

### 4.7 `ITerminalService`

Terminal lives primarily as a **contrib**, not under `services/terminal` alone:

- Decorator: `src/vs/workbench/contrib/terminal/browser/terminal.ts:40`
- Interface: `src/vs/workbench/contrib/terminal/browser/terminal.ts:525+` (instances, connection state, create/attach APIs)
- Related decorators in the same file: configuration, editor, group, instance, chat services (`src/vs/workbench/contrib/terminal/browser/terminal.ts:41-46`)

### 4.8 MCP: `IMcpService` vs `services/mcp/`

| Surface | Location | Role |
|---|---|---|
| **`IMcpService`** | `src/vs/workbench/contrib/mcp/common/mcpTypes.ts:406-438` | Runtime MCP servers observable, enablement, autostart, trust/cache reset |
| **`McpService` impl** | `src/vs/workbench/contrib/mcp/common/mcpService.ts:28` | Registered Delayed singleton in `mcp.contribution.ts:56` |
| **`services/mcp/`** | `src/vs/workbench/services/mcp/{browser,common,electron-browser}/` | Gallery manifest + workbench management (desktop/web mains import these) |

`services/mcp/` is the management/gallery layer; **`IMcpService` itself is owned by `contrib/mcp`**.

---

## 5. Major feature contributions (`contrib/`)

### 5.1 Inventory

**107** top-level folders under `src/vs/workbench/contrib/` (verified by directory listing). Alphabetical inventory:

`accessibility`, `accessibilitySignals`, `agentsVoice`, `aiToolUsage`, `authentication`, `bracketPairColorizer2Telemetry`, `browserView`, `bulkEdit`, `callHierarchy`, `canvases`, `chat`, `chatWindow`, `codeActions`, `codeEditor`, `commands`, `comments`, `customEditor`, `debug`, `dropOrPasteInto`, `editSessions`, `editTelemetry`, `emergencyAlert`, `emmet`, `encryption`, `extensions`, `externalTerminal`, `externalUriOpener`, `files`, `folding`, `format`, `git`, `github`, `imageCarousel`, `inlayHints`, `inlineChat`, `inlineCompletions`, `interactive`, `issue`, `keybindings`, `keybindingsExport`, `languageDetection`, `languageStatus`, `limitIndicator`, `list`, `localHistory`, `localization`, `logs`, `markdown`, `markers`, `mcp`, `mediaPreview`, `mergeEditor`, `meteredConnection`, `modernUI`, `multiDiffEditor`, `namedLayouts`, `notebook`, `onboarding`, `opener`, `outline`, `output`, `performance`, `policyExport`, `preferences`, `processExplorer`, `quickaccess`, `relauncher`, `remote`, `remoteCodingAgents`, `remoteTunnel`, `replNotebook`, `sash`, `scm`, `screenshotTool`, `scrollLocking`, `search`, `searchEditor`, `sessionChanges`, `sessions`, `share`, `snippets`, `speech`, `splash`, `surveys`, `tags`, `tasks`, `telemetry`, `terminal`, `terminalContrib`, `testing`, `themes`, `timeline`, `typeHierarchy`, `update`, `url`, `userDataProfile`, `userDataSync`, `webview`, `webviewPanel`, `webviewView`, `welcomeBanner`, `welcomeGettingStarted`, `welcomeOnboarding`, `welcomeViews`, `welcomeWalkthrough`, `workspace`, `workspaces`.

### 5.2 Isolation / layering rules

**Base import-pattern rule** (`local/code-import-patterns` in `eslint.config.js`): a contrib may import `vs/base`, `vs/platform`, `vs/editor`, `vs/workbench` (non-contrib), `vs/workbench/services/*`, and (permissively) `vs/workbench/contrib/*/~` (`eslint.config.js:1889-1915`). Workbench core and services must **not** import contrib outside tests (`eslint.config.js:1796-1851`).

**Stricter horizontal / ownership rules** (enforced, not merely conventional):

| Rule | Mechanism | Evidence |
|---|---|---|
| `chatMustNotImportSessions` | `contrib/chat` must not import `contrib/sessions` (Sessions → Chat only) | `eslint.config.js:51-54`, `eslint.config.js:2520-2538` |
| `localCustomizationServicePaths` | Only Local customization harness may import VS Code’s own prompt/plugin/MCP services | `eslint.config.js:37-49`, applied at `eslint.config.js:2541-2563` and harness contracts `eslint.config.js:2566-2585` |
| Sessions providers isolation | `contrib/sessions/providers/*` may import peers; other code cannot match that path via `contrib/*/~` | `eslint.config.js:1853-1868` |
| `terminalContrib` one-way | `terminalContrib/` may import `terminal/`; not the reverse; eslint keeps `terminalContrib` self-contained | `src/vs/workbench/contrib/terminalContrib/README.md:1-7`, `eslint.config.js:1918-1930` |
| Copilot-only agent sessions service | `IAgentSessionsService` restricted to `contrib/sessions/providers/copilotChatSessions` | `eslint.config.js:2500-2514` |

### 5.3 Deep-dive: `contrib/chat/`

Largest workbench contrib; organization documented in `src/vs/workbench/contrib/chat/chatCodeOrganization.md`.

**Bootstrap imports** (common main): shared contribution, main contribution, agent-host / remote agent-host, chat view, sessions list hooks (`src/vs/workbench/workbench.common.main.ts:231-260`).

| Subsystem | Key types / paths | Citations |
|---|---|---|
| **Participants (“agents”)** | `IChatAgentService`, `IChatAgentData`, register/invoke APIs | `src/vs/workbench/contrib/chat/common/participants/chatAgents.ts:228`, `249-274`; folder docs in `chatCodeOrganization.md:36` |
| **Tools (`languageModelTools`)** | `ILanguageModelToolsService`, `IToolData`, tool sets (`vscode`/`execute`/`read`/`agent`) | `src/vs/workbench/contrib/chat/common/tools/languageModelToolsService.ts:45+`, `678-713`; docs `chatCodeOrganization.md:37-38` |
| **Modes** | `IChatModeService` / `IChatModes`; builtin kinds `Ask` / `Edit` / `Agent` | `src/vs/workbench/contrib/chat/common/chatModes.ts:39-73`; `ChatModeKind` at `src/vs/workbench/contrib/chat/common/constants.ts:362-366` |
| **Customization harness** | `ICustomizationHarness` — Local vs Agent Host own inventory/ops; shared UI never branches on harness | `src/vs/workbench/contrib/chat/common/customizationHarness/customizationHarness.ts:14-51`; ownership lint `eslint.config.js:37-49` |
| **agentSessions** | Sidebar/list of agent sessions, actions, Agent Host UI contributions | `src/vs/workbench/contrib/chat/browser/agentSessions/agentSessions.contribution.ts:1-50`; service registration in same file via `registerSingleton(IAgentSessionsService, …)` (import at lines 15-16) |

Chat service / model / widget structure is summarized in `chatCodeOrganization.md:19-38` (`browser/widget`, `common/chatService`, `common/model`, `common/tools`).

### 5.4 Deep-dive: `contrib/mcp/`

- Types + `IMcpService`: `src/vs/workbench/contrib/mcp/common/mcpTypes.ts:406-438`
- Service implementation: `src/vs/workbench/contrib/mcp/common/mcpService.ts:28`
- Contribution + singleton: `src/vs/workbench/contrib/mcp/browser/mcp.contribution.ts:56`
- View contribution imported from common main: `src/vs/workbench/workbench.common.main.ts:241-242`
- Cross-cutting: MCP language-model tool contribution under `contrib/mcp/common/` (referenced by ESLint path allowlists)

### 5.5 Deep-dive: `contrib/terminal/` + `terminalContrib/`

- Core terminal APIs/services: `src/vs/workbench/contrib/terminal/browser/terminal.ts`
- **`terminalContrib/`** splits standalone features (accessibility, chat, links, suggest, voice, zoom, …) that may only depend on core terminal (`src/vs/workbench/contrib/terminalContrib/README.md:1-9`)
- Export bridges for other contribs: `terminalContribExports` / `terminalContribChatExports` allowed in import patterns (`eslint.config.js:1884-1885`, `1900-1901`)

### 5.6 Deep-dive: `contrib/scm/`

- Contribution registers Source Control view container in the **Sidebar** and welcome content (`src/vs/workbench/contrib/scm/browser/scm.contribution.ts:55-72`)
- Controllers registered `AfterRestored` (`src/vs/workbench/contrib/scm/browser/scm.contribution.ts:146-148`)
- Quick Diff contribution: `src/vs/workbench/contrib/scm/browser/quickDiff.contribution.ts:29`

### 5.7 Deep-dive: `contrib/files/`

`files.contribution.ts` registers early-blocking workbench contributions for Explorer and text-file tracking:

| Contribution | Phase | Line |
|---|---|---|
| `ExplorerViewletViewsContribution` | `BlockStartup` | `src/vs/workbench/contrib/files/browser/files.contribution.ts:108` |
| `TextFileEditorTracker` | `BlockStartup` | `src/vs/workbench/contrib/files/browser/files.contribution.ts:111` |
| `TextFileSaveErrorHandler` | `BlockStartup` | `src/vs/workbench/contrib/files/browser/files.contribution.ts:125` |
| `DirtyFilesIndicator` | `BlockStartup` | `src/vs/workbench/contrib/files/browser/files.contribution.ts:134` |
| `FileEditorWorkingCopyEditorHandler` | `BlockRestore` | `src/vs/workbench/contrib/files/browser/files.contribution.ts:105` |
| `WorkspaceWatcher` | `AfterRestored` | `src/vs/workbench/contrib/files/browser/files.contribution.ts:131` |

---

## 6. Vespra fork modifications inside workbench

These are workbench-layer deltas relative to stock Code OSS identity/layout (verified in-tree). Product identity outside workbench is `product.json` (`nameShort: "Vespra"`, `nameLong: "Vespra Code"`, `applicationName: "vespra"`, `dataFolderName: ".vespra"`).

### 6.1 Theme / configuration defaults

Default color / icon themes are **Vespra Relay**:

```42:49:src/vs/workbench/services/themes/common/workbenchThemeService.ts
export namespace ThemeSettingDefaults {
	export const COLOR_THEME_DARK = 'Vespra Relay Dark';
	export const COLOR_THEME_LIGHT = 'Vespra Relay Light';
	export const COLOR_THEME_HC_DARK = 'Vespra Relay Contrast';
	export const COLOR_THEME_HC_LIGHT = 'Default High Contrast Light';

	export const FILE_ICON_THEME = 'vespra-relay-files';
	export const PRODUCT_ICON_THEME = 'vespra-relay-product';
}
```

Migration from legacy “Vespra Relay Refined *” IDs (`src/vs/workbench/services/themes/common/workbenchThemeService.ts:63-68`). Product icon theme labels also say “Vespra Relay” (`src/vs/workbench/services/themes/common/themeConfiguration.ts:119-120`).

### 6.2 Sessions shared model / UI inside workbench

| Area | What | Evidence |
|---|---|---|
| Layout part IDs | `SESSIONS_PART`, `CUSTOM_VIEW_GRID_PART`, `CHAT_PART` | `layoutService.ts:28-30` |
| `SessionsPart` UI | Sessions card/grid host | `browser/parts/sessions/sessionsPart.ts:24-29` |
| `ChatHostPart` UI | Optional chat grid column | `browser/parts/chat/chatHostPart.ts:17-23` |
| `services/sessions/` | Session grid, host layout, auth gate, recency | `src/vs/workbench/services/sessions/` |
| `contrib/sessions/` | Editor-window sessions, providers (agentHost, remoteAgentHost, copilotChatSessions, agentsView), chat view list | imported extensively from `workbench.common.main.ts:244-260` |
| Auth gate default | Comment: Vespra enables `chat.agentHost.allowSignedOutWhenUsable` by default so Agents window does not force GitHub sign-in | `src/vs/workbench/services/sessions/browser/sessionsAuthGate.ts:38-44` |

### 6.3 Agents / chat stack presence in workbench mains

Common main wires Agent Host chat, MCP, sessions editor-window contributions, worktrees, ports (`src/vs/workbench/workbench.common.main.ts:231-260`). Desktop adds share-this-computer sessions contribution (`src/vs/workbench/workbench.desktop.main.ts:209`) and agent-host / agents-mode services (`src/vs/workbench/workbench.desktop.main.ts:53`, `99-100`).

### 6.4 Modern UI / layout settings (agent-era shell)

`LayoutSettings` includes modern UI / frosted glass / density knobs (`src/vs/workbench/services/layout/browser/layoutService.ts:46-61`) used by the floating-panel Agents-oriented layout.

---

## 7. Mermaid diagrams

### 7.1 Workbench startup & `LifecyclePhase` sequence

```mermaid
sequenceDiagram
    autonumber
    participant Main as DesktopMain / BrowserMain
    participant WB as Workbench
    participant IS as InstantiationService
    participant LC as ILifecycleService
    participant Reg as WorkbenchContributionsRegistry
    participant Lay as Layout

    Note over LC: phase = Starting<br/>(lifecycleService.ts:38)

    Main->>Main: initServices() ∥ domContentLoaded
    Main->>WB: new Workbench(parent, options, ServiceCollection)
    Main->>WB: startup()

    WB->>WB: initServices(serviceCollection)
    WB->>IS: new InstantiationService(descriptors)
    WB->>LC: phase = Ready<br/>(workbench.ts:205)

    WB->>Lay: initLayout(accessor)
    WB->>Reg: Registry.start(accessor)
    Note over Reg: instantiateByPhase(Starting..Eventually)<br/>(contributions.ts:241-243)

    WB->>WB: renderWorkbench() create Parts DOM
    WB->>Lay: createWorkbenchLayout() + layout()
    WB->>WB: restore(lifecycleService)
    WB->>Lay: restoreParts()

    Note over WB,LC: race(whenRestored, 2000ms)<br/>(workbench.ts:412-416)
    WB->>LC: phase = Restored<br/>(workbench.ts:434)
    Note over Reg: idle-instantiate AfterRestored contribs

    WB->>LC: after 2.5s + idle → phase = Eventually<br/>(workbench.ts:437-440)
    Note over Reg: idle-instantiate Eventually contribs<br/>(awaits Restored done)

    Main->>Main: create NativeWindow / BrowserWindow
```

### 7.2 Workbench layout parts & service architecture

```mermaid
flowchart TB
    subgraph Entrypoints["Entrypoints"]
        DCM["workbench.desktop.main.ts"]
        WCM["workbench.web.main.ts"]
        CCM["workbench.common.main.ts"]
        DM["electron-browser/desktop.main.ts"]
        WM["browser/web.main.ts"]
        DCM --> CCM
        DCM --> DM
        WCM --> CCM
        WCM --> WM
    end

    subgraph Shell["Workbench shell"]
        WB["Workbench extends Layout<br/>browser/workbench.ts"]
        DM --> WB
        WM --> WB
    end

    subgraph Parts["Parts enum / grid"]
        TB["TITLEBAR_PART"]
        BN["BANNER_PART"]
        AB["ACTIVITYBAR_PART"]
        SB["SIDEBAR_PART<br/>PaneComposite"]
        ED["EDITOR_PART<br/>EditorParts / EditorGroupView"]
        PN["PANEL_PART<br/>PaneComposite"]
        AX["AUXILIARYBAR_PART<br/>PaneComposite"]
        ST["STATUSBAR_PART"]
        CH["CHAT_PART optional<br/>ChatHostPart"]
        SS["SESSIONS_PART<br/>SessionsPart"]
        CG["CUSTOM_VIEW_GRID_PART"]
    end

    WB --> Parts

    subgraph Registries["View registries"]
        VCR["ViewContainersRegistry"]
        VR["ViewsRegistry"]
        SB --> VCR
        PN --> VCR
        AX --> VCR
        VCR --> VR
    end

    subgraph Services["Key services"]
        ES["IEditorService"]
        TFS["ITextFileService"]
        WCS["IWorkingCopyService"]
        CFG["WorkspaceService<br/>IWorkbenchConfigurationService"]
        AUTH["IAuthenticationService"]
        SRCH["ISearchService → ripgrep"]
        TERM["ITerminalService<br/>contrib/terminal"]
        MCP["IMcpService<br/>contrib/mcp"]
        MCPM["services/mcp/*<br/>gallery / management"]
    end

    WB --> Services
    ED --> ES
    ES --> TFS
    TFS --> WCS

    subgraph Contrib["Feature contrib samples"]
        CHAT["contrib/chat<br/>participants · tools · modes · harness · agentSessions"]
        MCPc["contrib/mcp"]
        TERM2["contrib/terminal + terminalContrib"]
        SCM["contrib/scm"]
        FILES["contrib/files"]
        SESS["contrib/sessions"]
    end

    CCM --> Contrib
    CHAT -.->|must NOT import| SESS
    SESS -->|depends on| CHAT
    MCPc --> MCP
    TERM2 --> TERM
```

---

## Appendix — Quick citation index

| Topic | Primary citation |
|---|---|
| Desktop open + startup | `electron-browser/desktop.main.ts:125-152` |
| Web open + startup | `browser/web.main.ts:132-147` |
| `Workbench.startup` | `browser/workbench.ts:111-170` |
| `initServices` → Ready | `browser/workbench.ts:172-206` |
| `initLayout` | `browser/layout.ts:392-435` |
| `restore` → Restored/Eventually | `browser/workbench.ts:394-441` |
| `LifecyclePhase` | `services/lifecycle/common/lifecycle.ts:193-221` |
| `WorkbenchPhase` / `registerWorkbenchContribution2` | `common/contributions.ts:31-62`, `153-157`, `409-411` |
| `Parts` enum | `services/layout/browser/layoutService.ts:21-33` |
| `EditorParts` / `EditorGroupView` | `browser/parts/editor/editorParts.ts:75`, `editorGroupView.ts:68` |
| Pane composites | `browser/parts/paneCompositePart.ts:52-126` |
| Views registries | `common/views.ts:35-36`, `149+`, `408+` |
| Contrib count | **107** folders under `src/vs/workbench/contrib/` |
| Chat isolation lint | `eslint.config.js:51-54`, `2520-2585` |
| Vespra themes | `services/themes/common/workbenchThemeService.ts:42-49` |

---

*Generated against Vespra Code `1.150.0` workbench tree. Re-verify line numbers after large merges.*
