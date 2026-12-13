# Vespra Code 1.150.0 — Master Reverse-Engineering & Architecture Reference

> Definitive end-to-end static + live runtime reverse-engineering synthesis of **Vespra Code `1.150.0`** (`vespra-company/vespracode`, forked from Code - OSS `1.150.0`).
> Backed by `12,411` AST-indexed TypeScript modules (`4,559,828` LOC), `13,189` live captured IPC/RPC/AHP wire frames, `16` audited SQLite databases, and `9` citation-backed layer wiki chapters.

---

## 1. Full 7-Layer, 7+ Process & 3-Protocol Runtime Topology

Vespra Code combines a **machine-enforced 7-layer modular monolith** (`base -> platform -> editor -> workbench -> {sessions, code, server}`) with **strict OS process isolation** across three wire protocols (**Binary VQL Channel IPC**, **Extension Host `RPCProtocol`**, and **Agent Host Protocol `AHP v1.2.0` JSON-RPC 2.0**):

```mermaid
flowchart TB
    subgraph VerticalLayers["Enforced Compile-Time Layer Hierarchy (src/vs/*)"]
        direction BT
        L1["1. vs/base (1,417 edges, 0 upward)<br/>Disposable, Event, IObservable, URI, parts/ipc, parts/sandbox, parts/storage, UI Widgets"]
        L2["2. vs/platform (16,822 edges)<br/>DI Engine (createDecorator / InstantiationService), Config, Storage, Files, Secrets, Telemetry<br/>+ vs/platform/agentHost (AHP v1.2.0 Orchestrator & Harnesses)"]
        L3["3. vs/editor (7,504 edges)<br/>Monaco PieceTreeTextBuffer, TextModel, NativeEditContext, Diff, Tree-sitter, Workers"]
        L4["4. vs/workbench (65,715 edges)<br/>IDE Shell, Parts, services/*, 107 contrib/* (incl. shared contrib/sessions & Vespra Projects), api/*"]
        L5A["5a. vs/sessions (8,003 edges)<br/>Vespra Agents Window Shell"]
        L5B["5b. vs/code (554 edges)<br/>Electron Main, CLI, SharedProcess"]
        L5C["5c. vs/server (406 edges)<br/>Remote Extension Host & Web Server"]

        L1 --> L2 --> L3 --> L4
        L4 --> L5A & L5B & L5C
    end

    subgraph RuntimeProcesses["Live Desktop & Server OS Process Topology"]
        EM["Electron Main Process (src/vs/code/electron-main)<br/>CodeApplication, WindowsMainService, ValidatedIpcMain (61 vscode:* channels),<br/>StorageMainService (state.vscdb), EncryptionMainService (--password-store=basic),<br/>ElectronAgentHostStarter"]
        R_WB["Renderer 1: Editor Workbench<br/>(workbench-dev.html -> desktop.main.ts)<br/>572 DI Singletons | 3,392 Commands | 272 Menus"]
        R_AG["Renderer 2: Vespra Agents Window (--agents default)<br/>(sessions-dev.html -> sessions.desktop.main.ts)<br/>585 DI Singletons | 3,210 Commands | 354 Menus<br/>Vespra Relay Dark + ProjectsService + ProjectHomeEditor"]
        UP_SP["UtilityProcess: Shared Process<br/>OpenVSX Gallery & VSIX Installer, MCP Mgmt, Tunnels, UserDataSync"]
        UP_EH["UtilityProcess / Worker: Extension Host<br/>97 In-Tree + 3 Downloaded Built-In Extensions + OpenVSX Extensions<br/>157 MainContext/ExtHostContext Actors"]
        UP_AH["UtilityProcess / Server: Agent Host (agentHostMain.ts)<br/>AgentService + AgentHostStateManager<br/>Harnesses: Copilot SDK | Claude Agent SDK | OpenAI Codex | BYOK<br/>SQLite: agent-host.db (14 tables) + session.db (14 tables)"]
        UP_PTY["UtilityProcess: ptyHost (node-pty)<br/>Persistent Pseudo-Terminals"]
        UP_FW["UtilityProcess: fileWatcher (@parcel/watcher)<br/>Recursive Filesystem Events"]
        SRV["Optional Headless Server (src/vs/server)<br/>HTTP + Management WS + ExtHost WS + agentHostProxy"]

        EM -- "spawns + window config" --> R_WB & R_AG
        EM -- "spawns UtilityProcesses" --> UP_SP & UP_AH & UP_PTY & UP_FW
        R_WB & R_AG <-- "VQL Channel IPC (8,037 live frames)" --> EM & UP_SP & UP_PTY & UP_FW
        R_WB & R_AG <-- "RPCProtocol $methods (4,288 live calls)" --> UP_EH
        R_WB & R_AG <-- "AHP v1.2.0 JSON-RPC over MessagePort (864 live frames)" --> UP_AH
        R_WB & R_AG <-- "PersistentConnection WS + agentHostProxy" --> SRV
    end
```

---

## 2. Top 56 Core DI Services Reference Table

Extracted deterministically from `8,551` non-test TypeScript modules by `scripts/reveng/extract-codegraph.mts` and ranked by **non-test constructor `@IService` Reverse-DI dependent class count** (plus Vespra's fork-added `IProjectsService`):

| # | Decorator / Interface | Service ID | Layer / Partition | Interface Declaration (`file:line`) | Primary Runtime Implementation (`file:line`) | Primary Process(es) | Reverse-DI Classes |
|---:|---|---|---|---|---|---|---:|
| 1 | `IInstantiationService` | `instantiationService` | `platform/common` | `src/vs/platform/instantiation/common/instantiation.ts:41` | `InstantiationService` (`src/vs/platform/instantiation/common/instantiationService.ts:46`) | All DI processes | **1,444** |
| 2 | `IConfigurationService` | `configurationService` | `platform/common` | `src/vs/platform/configuration/common/configuration.ts:15` | `WorkspaceService` (`src/vs/workbench/services/configuration/browser/configurationService.ts`) / `ConfigurationService` (`main.ts:276`) | All processes | **1,248** |
| 3 | `ILogService` | `logService` | `platform/common` | `src/vs/platform/log/common/log.ts:21` | `LogService` / `MultiplexLogService` (`desktop.main.ts:215`, `main.ts:193`) | All processes | **1,062** |
| 4 | `IContextKeyService` | `contextKeyService` | `platform/common` | `src/vs/platform/contextkey/common/contextkey.ts:2071` | `ContextKeyService` (`src/vs/workbench/workbench.common.main.ts:190`) | Renderers (`workbench`, `sessions`) | **751** |
| 5 | `IStorageService` | `storageService` | `platform/common` | `src/vs/platform/storage/common/storage.ts:19` | `NativeWorkbenchStorageService` (`desktop.main.ts:333`) -> `StorageMainService` (`storageMain.ts`) | Renderers, Main, SharedProcess | **653** |
| 6 | `ITelemetryService` | `telemetryService` | `platform/common` | `src/vs/platform/telemetry/common/telemetry.ts:9` | `NullTelemetryService` / disabled `TelemetryService` (`product.json#enableTelemetry: false`) | All processes (inert in Vespra) | **563** |
| 7 | `IFileService` | `fileService` | `platform/common` | `src/vs/platform/files/common/files.ts:26` | `FileService` + `DiskFileSystemProvider` (`desktop.main.ts:268`, `main.ts:197`) | All processes | **500** |
| 8 | `IThemeService` | `themeService` | `platform/common` | `src/vs/platform/theme/common/themeService.ts:17` | `WorkbenchThemeService` (`src/vs/workbench/services/themes/browser/workbenchThemeService.ts`) | Renderers (defaults to Vespra Relay) | **375** |
| 9 | `INotificationService` | `notificationService` | `platform/common` | `src/vs/platform/notification/common/notification.ts:17` | `NotificationService` (`src/vs/workbench/services/notification/common/notificationService.ts`) | Renderers | **373** |
| 10 | `ICommandService` | `commandService` | `platform/common` | `src/vs/platform/commands/common/commands.ts:15` | `CommandService` (`src/vs/workbench/services/commands/common/commandService.ts`) | Renderers | **370** |
| 11 | `IHoverService` | `hoverService` | `platform/browser` | `src/vs/platform/hover/browser/hover.ts:14` | `HoverService` (`src/vs/platform/hover/browser/hoverService.ts:862`) | Renderers | **368** |
| 12 | `IEditorService` | `editorService` | `workbench/common` | `src/vs/workbench/services/editor/common/editorService.ts:17` | `EditorService` (`src/vs/workbench/services/editor/browser/editorService.ts:1187`) | Renderers | **363** |
| 13 | `IKeybindingService` | `keybindingService` | `platform/common` | `src/vs/platform/keybinding/common/keybinding.ts:47` | `WorkbenchKeybindingService` (`src/vs/workbench/services/keybinding/browser/keybindingService.ts`) | Renderers | **349** |
| 14 | `IProductService` | `productService` | `platform/common` | `src/vs/platform/product/common/productService.ts:9` | `ProductService` (`main.ts:174`, `product.json`) | All processes | **331** |
| 15 | `IWorkspaceContextService` | `contextService` | `platform/common` | `src/vs/platform/workspace/common/workspace.ts:16` | `WorkspaceService` (`src/vs/workbench/services/configuration/browser/configurationService.ts`) | Renderers | **306** |
| 16 | `IContextMenuService` | `contextMenuService` | `platform/browser` | `src/vs/platform/contextview/browser/contextView.ts:68` | `ContextMenuService` (`src/vs/platform/contextview/browser/contextMenuService.ts`) | Renderers | **304** |
| 17 | `IUriIdentityService` | `IUriIdentityService` | `platform/common` | `src/vs/platform/uriIdentity/common/uriIdentity.ts:11` | `UriIdentityService` (`main.ts:203`, `workbench.common.main.ts`) | All processes | **291** |
| 18 | `IOpenerService` | `openerService` | `platform/common` | `src/vs/platform/opener/common/opener.ts:12` | `OpenerService` (`src/vs/editor/browser/services/openerService.ts`) | Renderers | **251** |
| 19 | `ILabelService` | `labelService` | `platform/common` | `src/vs/platform/label/common/label.ts:12` | `LabelService` (`src/vs/workbench/services/label/common/labelService.ts`) | Renderers | **228** |
| 20 | `IDialogService` | `dialogService` | `platform/common` | `src/vs/platform/dialogs/common/dialogs.ts:290` | `DialogService` (`src/vs/workbench/services/dialogs/browser/dialogService.ts`) | Renderers | **197** |
| 21 | `IExtensionService` | `extensionService` | `workbench/common` | `src/vs/workbench/services/extensions/common/extensions.ts:39` | `NativeExtensionService` / `ExtensionService` (`extensionService.ts:361`) | Renderers <-> ExtHost | **196** |
| 22 | `IModelService` | `modelService` | `editor/common` | `src/vs/editor/common/services/model.ts:14` | `ModelService` (`src/vs/editor/common/services/modelService.ts`) | Renderers | **164** |
| 23 | `IMenuService` | `menuService` | `platform/common` | `src/vs/platform/actions/common/actions.ts:433` | `MenuService` (`src/vs/platform/actions/common/menuService.ts`) | Renderers | **163** |
| 24 | `IHostService` | `hostService` | `workbench/browser` | `src/vs/workbench/services/host/browser/host.ts:13` | `NativeHostService` / `BrowserHostService` (`browserHostService.ts:764`) | Renderers | **154** |
| 25 | `IEditorGroupsService` | `editorGroupsService` | `workbench/common` | `src/vs/workbench/services/editor/common/editorGroupsService.ts:22` | `EditorParts` (`editorParts.ts` / `sessions/browser/parts/editorParts.ts:82`) | Renderers | **148** |
| 26 | `IAccessibilityService` | `accessibilityService` | `platform/common` | `src/vs/platform/accessibility/common/accessibility.ts:10` | `NativeAccessibilityService` / `AccessibilityService` | Renderers | **147** |
| 27 | `IChatService` | `IChatService` | `workbench/common` | `src/vs/workbench/contrib/chat/common/chatService/chatService.ts:2201` | `ChatService` (`chat.shared.contribution.ts:3551`) | Renderers | **146** |
| 28 | `ILanguageService` | `languageService` | `editor/common` | `src/vs/editor/common/languages/language.ts:12` | `WorkbenchLanguageService` / `LanguageService` | Renderers | **144** |
| 29 | `IChatWidgetService` | `chatWidgetService` | `workbench/browser` | `src/vs/workbench/contrib/chat/browser/chat.ts:85` | `ChatWidgetService` (`chat.shared.contribution.ts:3552`) | Renderers | **141** |
| 30 | `IQuickInputService` | `quickInputService` | `platform/common` | `src/vs/platform/quickinput/common/quickInput.ts:961` | `QuickInputService` (`src/vs/workbench/services/quickinput/browser/quickInputService.ts`) | Renderers | **138** |
| 31 | `ISessionsManagementService` | `sessionsManagementService` | `workbench/common` | `src/vs/workbench/contrib/sessions/common/sessionsManagement.ts:887` | `SessionsManagementService` (`sessionsCoreServices.registration.ts:58`) | Renderers (`sessions` + `workbench`) | **138** |
| 32 | `ITextModelService` | `textModelService` | `editor/common` | `src/vs/editor/common/services/resolverService.ts:15` | `TextModelResolverService` (`textModelResolverService.ts`) | Renderers | **125** |
| 33 | `IChatEntitlementService` | `chatEntitlementService` | `workbench/common` | `src/vs/workbench/services/chat/common/chatEntitlementService.ts:78` | `ChatEntitlementService` (`chatEntitlementService.ts:1827`) | Renderers | **123** |
| 34 | `ILifecycleService` | `lifecycleService` | `workbench/common` | `src/vs/workbench/services/lifecycle/common/lifecycle.ts:10` | `NativeLifecycleService` / `BrowserLifecycleService` (`lifecycleService.ts:222`) | Renderers | **118** |
| 35 | `IEnvironmentService` | `environmentService` | `platform/common` | `src/vs/platform/environment/common/environment.ts:10` | `NativeWorkbenchEnvironmentService` / `NativeEnvironmentService` | All processes | **106** |
| 36 | `ILanguageFeaturesService` | `ILanguageFeaturesService` | `editor/common` | `src/vs/editor/common/services/languageFeatures.ts:10` | `LanguageFeaturesService` (`languageFeaturesService.ts:61`) | Renderers | **104** |
| 37 | `ICodeEditorService` | `codeEditorService` | `editor/browser` | `src/vs/editor/browser/services/codeEditorService.ts:15` | `WorkbenchCodeEditorService` (`codeEditorService.ts`) | Renderers | **95** |
| 38 | `IViewDescriptorService` | `viewDescriptorService` | `workbench/common` | `src/vs/workbench/common/views.ts:605` | `ViewDescriptorService` (`viewDescriptorService.ts:1013`) | Renderers | **95** |
| 39 | `IUserDataProfilesService` | `IUserDataProfilesService` | `platform/common` | `src/vs/platform/userDataProfile/common/userDataProfile.ts:137` | `UserDataProfilesMainService` / IPC proxy (`sharedProcessMain.ts:278`) | Main, SharedProcess, Renderers | **94** |
| 40 | `IExtensionsWorkbenchService` | `extensionsWorkbenchService` | `workbench/common` | `src/vs/workbench/contrib/extensions/common/extensions.ts:116` | `ExtensionsWorkbenchService` (`sessions.common.main.ts:342`) | Renderers | **91** |
| 41 | `ISessionsProvidersService` | `sessionsProvidersService` | `workbench/browser` | `src/vs/workbench/contrib/sessions/browser/sessionsProvidersService.ts:15` | `SessionsProvidersService` (`sessionsCoreServices.registration.ts:39`) | Renderers (`sessions` + `workbench`) | **91** |
| 42 | `IRemoteAgentService` | `remoteAgentService` | `workbench/common` | `src/vs/workbench/services/remote/common/remoteAgentService.ts:15` | `RemoteAgentService` (`sessions.main.ts:297`, `desktop.main.ts`) | Renderers <-> `vs/server` | **88** |
| 43 | `IContextViewService` | `contextViewService` | `platform/browser` | `src/vs/platform/contextview/browser/contextView.ts:17` | `ContextViewService` (`contextViewService.ts`) | Renderers | **87** |
| 44 | `IAgentHostStateManager` | `agentHostStateManager` | `platform/node` | `src/vs/platform/agentHost/node/agentHostStateManager.ts:365` | `AgentHostStateManager` (`agentHostBootstrap.ts`) | `agentHost` UtilityProcess / Server | **79** |
| 45 | `IWorkspaceTrustManagementService` | `workspaceTrustManagementService` | `platform/common` | `src/vs/platform/workspace/common/workspaceTrust.ts:67` | `WorkspaceTrustManagementService` (`workspaceTrust.ts`) | Renderers | **78** |
| 46 | `IChatSessionsService` | `chatSessionsService` | `workbench/common` | `src/vs/workbench/contrib/chat/common/chatSessionsService.ts:1044` | `ChatSessionsService` (`chatSessions.contribution.ts:1829`) | Renderers | **76** |
| 47 | `IProgressService` | `progressService` | `platform/common` | `src/vs/platform/progress/common/progress.ts:16` | `ProgressService` (`progressService.ts`) | Renderers | **74** |
| 48 | `IUserDataProfileService` | `IUserDataProfileService` | `workbench/common` | `src/vs/workbench/services/userDataProfile/common/userDataProfile.ts:26` | `UserDataProfileService` (`sessions.main.ts:286`) | Renderers | **74** |
| 49 | `INativeHostService` | `nativeHostService` | `platform/common` | `src/vs/platform/native/common/native.ts:614` | `ProxyChannel.toService` -> `NativeHostMainService` (`nativeHostMainService.ts`) | Renderers <-> Main / SharedProcess | **72** |
| 50 | `IMarkdownRendererService` | `markdownRendererService` | `platform/browser` | `src/vs/platform/markdown/browser/markdownRenderer.ts:36` | `MarkdownRendererService` (`markdownRenderer.ts:116`) | Renderers | **70** |
| 51 | `IAgentHostConnectionsService` | `agentHostConnectionsService` | `platform/common` | `src/vs/platform/agentHost/common/agentHostConnectionsService.ts:99` | `AgentHostConnectionsService` (`agentHostConnectionsService.ts:385`) | Renderers <-> `agentHost` | **69** |
| 52 | `ILanguageModelsService` | `ILanguageModelsService` | `workbench/common` | `src/vs/workbench/contrib/chat/common/languageModels.ts:605` | `LanguageModelsService` (`chat.shared.contribution.ts:3567`) | Renderers | **69** |
| 53 | `IPathService` | `pathService` | `platform/common` | `src/vs/platform/path/common/pathService.ts:12` | `NativePathService` / `BrowserPathService` (`pathService.ts:59`) | Renderers | **66** |
| 54 | `ILanguageModelToolsService` | `ILanguageModelToolsService` | `workbench/common` | `src/vs/workbench/contrib/chat/common/tools/languageModelToolsService.ts:678` | `LanguageModelToolsService` (`chat.shared.contribution.ts:3579`) | Renderers | **66** |
| 55 | `ISessionsService` | `sessionsService` | `workbench/browser` | `src/vs/workbench/contrib/sessions/browser/sessionsService.ts:559` | `SessionsService` (`sessionsCoreServices.registration.ts:48`) | Renderers (`sessions` + `workbench`) | **66** |
| 56 | **`IProjectsService`** *(Vespra)* | `projectsService` | `workbench/common` | `src/vs/workbench/contrib/sessions/common/projects.ts:104` | `ProjectsService` (`sessionsServices.registration.ts:17` -> `projectsService.ts`) | Vespra `--agents` Window | **3** |

*( note: core workbench editing/terminal/SCM services like `ITextFileService`, `IWorkingCopyService`, `ITerminalService`, `ISearchService`, `ISecretStorageService`, `IAuthenticationService`, `IMcpService`, and `IExtensionGalleryService` can be inspected at any time with `node --experimental-strip-types scripts/reveng/query-codegraph.mts service <Name>`.)*

---

## 3. Architectural Extension Seams

### 3.1 Seam A — Embedded UI & Native Vespra Agent Harness Seam (Zero Upstream Conflict)

To add a first-party Vespra agent UI surface and a native Vespra model/gateway harness **without modifying existing upstream files**:

1. **Out-of-Process Harness (`src/vs/platform/agentHost/node/vespra/vespraAgent.ts`)**:
   - Implement `IAgent` (`src/vs/platform/agentHost/common/agent.ts`; use `src/vs/platform/agentHost/test/node/mockAgent.ts` as the minimal reference skeleton).
   - Map Vespra Gateway SSE/WebSocket events into standard AHP `AgentSignal` / `Turn` structures.
   - Register via a single line in `src/vs/platform/agentHost/node/agentHostMain.ts:247`: `providerService.registerProvider(instantiationService.createInstance(VespraAgent))`.
   - Because `AgentService`, `AgentHostStateManager`, `agent-host.db`, worktrees, checkpoints, and the entire `--agents` UI are provider-agnostic over AHP, a registered `VespraAgent` immediately gains multi-chat, forks, diffs, worktrees, and Vespra Projects support with zero UI rewrites.
2. **Renderer Service + Contribution (`src/vs/sessions/contrib/vespraOrchestrator/` or `src/vs/workbench/contrib/vespraOrchestrator/`)**:

```ts
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';

export const IVespraOrchestratorService = createDecorator<IVespraOrchestratorService>('vespraOrchestratorService');

export interface IVespraOrchestratorService {
	readonly _serviceBrand: undefined;
	readonly onDidSyncProfile: Event<string>;
	syncRelayProfile(projectId: string, token: CancellationToken): Promise<void>;
}

export class VespraOrchestratorService extends Disposable implements IVespraOrchestratorService {
	declare readonly _serviceBrand: undefined;
	private readonly _onDidSyncProfile = this._register(new Emitter<string>());
	readonly onDidSyncProfile = this._onDidSyncProfile.event;

	constructor(@IStorageService private readonly _storageService: IStorageService) {
		super();
	}

	async syncRelayProfile(projectId: string, token: CancellationToken): Promise<void> {
		if (token.isCancellationRequested) {
			return;
		}
		void this._storageService;
		this._onDidSyncProfile.fire(projectId);
	}
}

registerSingleton(IVespraOrchestratorService, VespraOrchestratorService, InstantiationType.Delayed);

export class VespraOrchestratorContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.vespraOrchestrator';

	constructor(@IVespraOrchestratorService private readonly _orchestrator: IVespraOrchestratorService) {
		super();
		void this._orchestrator;
	}
}

registerWorkbenchContribution2(VespraOrchestratorContribution.ID, VespraOrchestratorContribution, WorkbenchPhase.AfterRestored);
```

   - Wire in with **one** side-effect import line in `src/vs/sessions/sessions.common.main.ts` (for `--agents`) or `src/vs/workbench/workbench.common.main.ts` (for all windows).

### 3.2 Seam B — Detached External Frontend Seam (Headless Web / React / Mobile Client)

If Vespra builds a standalone external frontend (e.g. a Vite + React + Tailwind cloud dashboard or native mobile app) that wants to drive Vespra Code workspaces and agent sessions **without Electron**:

| Seam Endpoint | Source File (`file:line`) | Protocol | Capabilities Exposed to External Frontend |
|---|---|---|---|
| **1. Direct Local Agent Host Socket (Recommended for Local CLI / Companion App)** | `src/vs/platform/agentHost/node/agentHostMain.ts:653-675` (`LOCAL_ENDPOINT.md`, `./scripts/code-agent-host.sh`) | Raw **AHP v1.2.0 JSON-RPC 2.0** over Unix Socket / TCP WebSocket (`VSCODE_AGENT_HOST_PORT` + `VSCODE_AGENT_HOST_CONNECTION_TOKEN`) | Full session CRUD (`createSession`, `listSessions`, `subscribe`, `dispatchAction`), streaming turns, diffs, approvals, worktrees, OTLP logs — **zero Electron or Workbench required** |
| **2. Remote Server Management WebSocket + `agentHostProxy` (Recommended for Cloud / Remote Container)** | `src/vs/server/node/remoteExtensionHostAgentServer.ts` + `src/vs/server/node/agentHostChannel.ts` (`./scripts/code-server.sh`) | VS Code `PersistentConnection` WebSocket (`?reconnectionToken=...&reconnection=false`) multiplexing `remoteFilesystem`, `remoteTerminal`, `extensions`, and **`agentHostProxy`** | Gives a browser client simultaneous access to remote files, PTY terminals, extensions, AND raw AHP v1.2.0 agent streams over one authenticated TLS/WS port |
| **3. Standalone Web Agents Entrypoint** | `src/vs/sessions/sessions.web.main.ts` & `src/vs/sessions/agents.web.mobile.main.ts` (`./scripts/code-sessions-web.sh`) | Browser ESM bundle talking to `vscode-reh-web` | Ships the existing `vs/sessions` Agents UI directly in a standard browser tab or mobile viewport |

---

## 4. Vespra Fork Deconstruction & Pruning Blueprint

Using `scripts/reveng/query-codegraph.mts`, any engineer or cloud agent can compute exact dependency slices and upstream conflict blast radius before refactoring.

### 4.1 Current Vespra Feature Isolation Score (`272` Fork Delta Files)

- **`75.7%` (`206` / `272` files) are standalone added files** (`extensions/theme-vespra-relay/*`, `docs/vespra/*`, `projects.ts`, `projectsService.ts`, `projectHomeEditor.ts`, `projectsSidebarWidget.ts`, `projects.contribution.ts`) with **zero** upstream merge conflict risk.
- **Vespra Projects (`Relay Contexts`) coupling surface is surgical**:
  - `node --experimental-strip-types scripts/reveng/query-codegraph.mts service IProjectsService` confirms `IProjectsService` has **only 3 Reverse-DI dependents** (`ProjectsMigrationContribution`, `ProjectHomeEditor`, `ProjectsSidebarWidget`) and touches upstream `sessionsView.ts` in **only 4 lines** (`+4/-0`), `sessionsServices.registration.ts` in **3 lines** (`+3/-0`), and `sessions.contribution.ts` in **1 import line** (`+1/-0`).
- **Highest-value deconstruction targets to shrink future merge conflicts**:
  1. **`workbenchThemeService.ts` (`+103/-97`)**: Currently edits multiple fallback branches inline. Extracting theme default constants into a tiny `vespraThemeDefaults.ts` helper reduces `workbenchThemeService.ts` diff from 200 lines to ~6 lines.
  2. **Git merge-base repair (`c1c08d4bc39`)**: Run `git merge -s ours refs/tags/1.150.0` before the next upstream release merge (`1.151.0`) to heal the single-parent squash merge from PR #23 (`b55c4378fcc`).
  3. **`build/hygiene.ts:96` OpenVSX rule**: Narrow the `product.extensionsGallery` error check so OpenVSX (`https://open-vsx.org/...`) passes full-repo `pnpm run hygiene` while Microsoft's proprietary gallery URL remains blocked.

### 4.2 Safe Upstream `contrib/*` Pruning Workflow

To evaluate whether an unused upstream `src/vs/workbench/contrib/<feature>` (out of `107` contrib folders) can be unhooked from `workbench.common.main.ts` or `sessions.common.main.ts`:

```bash
# 1. Inspect external module importers and Reverse-DI consumers of a contrib folder:
node --experimental-strip-types scripts/reveng/query-codegraph.mts slice workbench/contrib/welcomeWalkthrough

# 2. Check transitive blast radius of removing a service or entrypoint import:
node --experimental-strip-types scripts/reveng/query-codegraph.mts dependents IWalkthroughsService
```

If `deconstructionSeam.externalImporterModules` contains **only** `src/vs/workbench/workbench.common.main.ts` (and `externalReverseDiConsumersCount === 0`), commenting out that single import line in `workbench.common.main.ts` or `sessions.common.main.ts` cleanly omits the entire contribution from the runtime bundle without deleting upstream files or causing merge conflicts.

---

## 5. Complete Reverse-Engineering Artifact Index

| Document / Script | Location | Contents |
|---|---|---|
| Tooling & Playbook Audit | [00-tooling-and-playbook-audit.md](00-tooling-and-playbook-audit.md) | Verification of skills/CLIs (`madge`, `webcrack`, `hexvero`, `microsoft/skills`) & 1.150.0 adaptations |
| Vespra vs `1.150.0` Fork Delta | [00-vespra-fork-delta.md](00-vespra-fork-delta.md) | All `272` changed files (`+11,166/-329`), per-feature grouping, telemetry/endpoint/license audit, merge-base fix |
| Enforced Layer Rules | [01-layer-rules.md](01-layer-rules.md) | 7 vertical layers, 7 horizontal partitions, `eslint.config.js` + `layersChecker.ts` + `layersTypeCheck.ts`, verified edge matrix |
| Live Runtime Registries | [02-runtime-registries.md](02-runtime-registries.md) | `572` vs `585` DI singletons, `3,392` vs `3,210` commands, `272` vs `354` menus, Linux `vscode-file://` `#3,848` finding |
| Cross-Process IPC, RPC & AHP | [03-ipc-and-rpc-topology.md](03-ipc-and-rpc-topology.md) | `13,189` live frames across VQL IPC, `RPCProtocol`, and `AHP v1.2.0` + `hexvero` security audit |
| SQLite Persistence Schema | [04-storage-schema.md](04-storage-schema.md) | `8` `state.vscdb` + `8` `agent-host.db`/`session.db` databases, `1,365` `IStorageService` sites, `sessions.projects.relayContexts` |
| Built-In Extensions & OpenVSX | [05-builtin-extensions.md](05-builtin-extensions.md) | `97` in-tree + `3` downloaded extensions, `192` proposed APIs, `theme-vespra-relay`, OpenVSX `.vsix` install trace |
| 9-Chapter Subsystem Wiki | [wiki/README.md](wiki/README.md) | Deep `file:line`-cited chapters (`01-base` through `09-extensions-and-openvsx`, ~4,900 lines + 19 Mermaid diagrams) |
| AST Codegraph CLI | `scripts/reveng/query-codegraph.mts` | Query `summary`, `service`, `dependents`, `callers`, `callees`, `slice`, `top-services`, `ipc`, `violations` |
| Opt-In Runtime Trace Patch | `scripts/reveng/runtime-trace.patch` | Reproducible `VSCODE_REVENG_TRACE=1` hooks (kept reverted on `src/vs/*`) |
