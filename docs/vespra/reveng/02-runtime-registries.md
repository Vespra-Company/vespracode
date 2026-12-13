# 02 — Live Runtime Registries (DI Singletons, Commands, Menus & Keybindings)

> Empirical runtime registry snapshot captured from live Vespra Code `1.150.0` desktop windows (**Standard Editor Workbench** and **Vespra `--agents` Window**) after `LifecyclePhase.Restored` and real UI activation.
> Raw JSON dumps: `.reveng-dumps/runtime/{di-services,commands,menus,keybindings,agents-di-services,agents-commands,agents-menus,agents-keybindings,runtime-and-ipc-summary}.json`.
> Repeatable instrumentation patch (kept reverted in `src/vs/*`): `scripts/reveng/runtime-trace.patch`.

---

## 1. Static AST vs Live Runtime Registry Comparison

Static AST scanning sees every source file on disk (`807` `createDecorator` declarations), whereas live runtime dumps reflect **which composition root (`workbench.desktop.main.ts` vs `sessions.desktop.main.ts`) actually loaded**, plus dynamic commands contributed at runtime by activated extensions, views, and keybinding rules:

| Registry | Static AST (`src/`) | Live Editor Workbench (`workbench-dev.html`) | Live Vespra `--agents` Window (`sessions-dev.html`) | Why Static & Runtime Differ |
|---|---:|---:|---:|---|
| **DI Singleton Descriptors** (`getSingletonServiceDescriptors()`) | `807` decorators / `1,268` bindings | **`572`** (`39` Eager, `533` Delayed) | **`585`** (`45` Eager, `540` Delayed) | Bootstrap services (`ILogService`, `IFileService`, `IStorageService`, etc.) are added directly to `ServiceCollection`; `electron-main`, `sharedProcess`, `agentHost`, and `server` services never load in a renderer |
| **Registered Commands** (`CommandsRegistry.getCommands()`) | `633` direct + `2,005` `Action2` | **`3,392`** | **`3,210`** | Views, pane containers, dynamic context actions, and activated extensions (`typescript-language-features`, `git`, `markdown-language-features`) register hundreds of commands dynamically at runtime |
| **Menu Surfaces** (`MenuRegistry._menuItems`) | `699` `appendMenuItem` + `Action2` menus | **`272` menus** (`3,997` items) | **`354` menus** (`3,993` items) | `--agents` mounts `82` additional session/automation/customization menu surfaces |
| **Default Keybindings** (`KeybindingsRegistry.getDefaultKeybindings()`) | Static rules across `Action2` & keymaps | **`1,205`** | **`1,231`** | Includes platform-filtered Linux chords + built-in extension keybindings |

---

## 2. Eager vs Delayed DI Instantiation Discipline

Both windows enforce VS Code's lazy-proxy DI rule (`InstantiationType.Delayed` wraps the descriptor in an `IdleValue` + ES `Proxy` inside `InstantiationService._createAndCacheServiceInstance` so construction waits until first method/property access):

- **Editor Workbench**: **`93.2%` Delayed** (`533` Delayed vs `39` Eager).
- **Vespra `--agents` Window**: **`92.3%` Delayed** (`540` Delayed vs `45` Eager).

### Exclusive DI Singletons Registered Only in Vespra `--agents` (`sessions.desktop.main.ts`)

Comparing `agents-di-services.json` against `di-services.json` isolates the **29 singleton descriptors unique to the Agents Window**:

| Service ID | Concrete Class | Instantiation | Role in Vespra `--agents` Window |
|---|---|---|---|
| **`projectsService`** | **`ProjectsService`** | `Delayed` | **Vespra Fork**: Relay Contexts (`sessions.projects.relayContexts` + `.vespra/{project.json,INSTRUCTIONS.md,knowledge/*}`) |
| `sessionsSetUpService` | `SessionsSetUpService` | `Delayed` | **Vespra Fork-Modified**: First-paint Vespra welcome flow without mandatory Copilot sign-in gate |
| `sessionsPartService` | `SessionsParts` | `Eager` | Central multi-session card surface (`Parts.SESSIONS_PART`) |
| `customViewGridPartService` | `CustomViewGridParts` | `Eager` | Right-side docked/split detail & editor grid (`Parts.CUSTOM_VIEW_GRID_PART`) |
| `mobileVisualViewport` | `MobileVisualViewport` | `Eager` | Responsive phone/desktop viewport observer |
| `sessionsWindowUsageService` | `SessionsWindowUsageService` | `Eager` | Session window activity tracker |
| `chatDashboardService` | `ChatDashboardServiceImpl` | `Delayed` | Multi-session inbox/dashboard aggregation |
| `sessionsTasksService` / `sessionTaskRunnerRegistry` | `SessionsTasksService` / `SessionTaskRunnerRegistry` | `Delayed` | Task execution bound to agent sessions |
| `sessionComparisonViewService` | `SessionComparisonViewService` | `Delayed` | Side-by-side multi-agent run comparison |
| `automationDialogService` | `DefaultAutomationDialogService` | `Delayed` | Scheduled/triggered agent automations |
| `windowCanvasService` / `sessionCanvasRegistryService` / `sessionCanvasCatalogService` | `WindowCanvasService` / `SessionCanvas*` | `Delayed` | Interactive artifact canvas surfaces |
| `sessionEditorWorkingSetService` | `SessionEditorWorkingSetService` | `Delayed` | Per-session open file/diff working set |
| `chatWindowTerminalsService` | `SessionsChatWindowTerminals` | `Delayed` | Per-session terminal multiplexing |
| `remoteSessionService` / `remoteSessionChatService` / `remoteWorkspaceHandoffService` | `RemoteSession*` | `Delayed` | Local <-> remote/cloud session handoff |
| `sshRelayClientFactory` / `sshRemoteAgentHostService` / `sshHostKeyTrustService` | `SSH*` | `Delayed` | Direct SSH relay to remote Agent Hosts |
| `wslRelayClientFactory` / `wslRemoteAgentHostService` | `WSL*` | `Delayed` | WSL Agent Host bridge |
| `tunnelAgentHostService` | `TunnelAgentHostService` | `Delayed` | Dev-tunnel Agent Host bridge |
| `agentsLauncherService` / `connectionDiagnosticsService` / `getStartedChecklistService` | `AgentsLauncherService` / etc. | `Delayed` | Window handoff, connection health, onboarding |

Conversely, the **Editor Workbench** exclusively registers `20` editor-only singletons (`editorWindowSessionsRuntime`, `editorWindowChatPartService`, `inlineChatSessionResolver`, `testCoverageService`, `testingContinuousRunService`, `searchViewModelWorkbenchService`, `namedLayoutsService`, `workspaceEditingService`, etc.).

---

## 3. Vespra Runtime Commands Verified in `--agents` (`agents-commands.json`)

All **8 Vespra Projects commands** registered by `src/vs/sessions/contrib/sessions/browser/projects.contribution.ts` were verified live in `agents-commands.json`:

1. `vespra.projects.new` — Create a new Relay Context project (QuickInput name + optional workspace folder)
2. `vespra.projects.openHome` — Open `ProjectHomeEditor` (`ProjectHomeEditorInput`) in the right detail pane
3. `vespra.projects.newChat` — Focus/create a new agent session scoped to the active project's workspace
4. `vespra.projects.moveSession` — Assign or move an existing session into a Vespra Project
5. `vespra.projects.rename` — Rename project and sync `.vespra/project.json`
6. `vespra.projects.delete` — Delete project from `sessions.projects.relayContexts`
7. `vespra.projects.addKnowledge` — Copy or attach files into `.vespra/knowledge/`
8. `vespra.projects.removeKnowledge` — Unlink/delete tracked knowledge file from `.vespra/knowledge/`

---

## 4. Sandbox-Safe Instrumentation Architecture & Linux Dev-Build Finding

### 4.1 Why Direct `node:fs` Fails in `workbench.ts`

In `1.150.0`, both `workbench-dev.html` and `sessions-dev.html` execute in **Chromium-sandboxed renderers** (`preload.ts` exposes only `window.vscode` via `contextBridge`). Importing `fs` in `src/vs/workbench/browser/workbench.ts` fails both `valid-layers-check` and runtime module resolution.

`scripts/reveng/runtime-trace.patch` solves this cleanly:
- Reads `env.VSCODE_REVENG_TRACE` via `src/vs/base/common/process.ts` (`window.vscode.process.env`).
- Serializes registries in-renderer and writes `.reveng-dumps/runtime/*.json` asynchronously through `IFileService.writeFile(URI.file(...), VSBuffer.fromString(...))`, which proxies over the `localFilesystem` IPC channel to `DiskFileSystemProvider` in `electron-main`.
- Exposes `window.__vespraRevengExport()` so Playwright CDP automation can re-snapshot registries after opening editors, terminals, search, and extensions.

### 4.2 Important Linux Cloud VM Discovery: `vscode-file://` Dev-Mode Module Burst (`#3,848` Limit)

During Phase 2 live startup on Linux (`6.12.113+`, Electron `43.8.13`), unbundled dev builds (`!environmentService.isBuilt`) load **~5,280 separate `.js` ES modules** concurrently via `vscode-file://vscode-app/...` with `Cache-Control: no-store` (`src/vs/platform/protocol/electron-main/protocolMainService.ts:130-135`).

- Under Electron 43's legacy `defaultSession.protocol.registerFileProtocol` (`FileURLLoader`), requests `1..3,847` succeed and request `#3,848` onward fail with `net::ERR_FAILED`, aborting `import('workbench.desktop.main.js')` and `import('sessions.desktop.main.js')` in unbundled dev mode (packaged production builds bundle via esbuild and are unaffected).
- Serving `vscode-file://` through `defaultSession.protocol.handle(Schemas.vscodeFileResource, ...)` with a memory-backed `Response` eliminates the `FileURLLoader` bottleneck completely (`0` failed requests; `CDP ready` in ~370ms). That handler is included under `if (process.env.VSCODE_REVENG_TRACE === '1')` inside `scripts/reveng/runtime-trace.patch`.
