# Agents Window & Vespra Projects (Relay Contexts)

> Reverse-engineering reference for Vespra Code 1.150.0. Every architectural claim cites verified `file:line` locations under `/agent/repos/vespracode`.

## 1. Why two trees: `vs/workbench/contrib/sessions` vs `vs/sessions`

The Agents Window is a **top-level layer above `vs/workbench`**. Shared session contracts, models, and reusable UI live in workbench so editor windows can host them; the standalone Agents shell, entrypoints, and window-only contributions live in `src/vs/sessions/`.

| Layer | Role | Import rule |
| --- | --- | --- |
| `vs/workbench/services/sessions/` | Provider-neutral session model (`session.ts`, hosts, layout contracts) | Workbench service rules; no contributions |
| `vs/workbench/browser/parts/sessions/` | Sessions part frame / grid widgets | Workbench part rules |
| `vs/workbench/contrib/sessions/` | Management + provider contracts, services, UI, providers | Workbench contrib rules; **never imports `vs/sessions`** |
| `vs/sessions/` | Agents Window shell, layout, entrypoints, window-only contribs | May import workbench (including shared sessions); workbench must not import back |

Authoritative statements:

- `vs/sessions` may import `vs/workbench`; the reverse is forbidden. (`src/vs/sessions/README.md:50-51`)
- Shared sessions code lives in workbench so other workbench windows can host it; every `vs/sessions` layer may import it; it never imports `vs/sessions`. (`src/vs/sessions/LAYERS.md:120-132`)
- ESLint encodes the same one-way rule: shared sessions are what the Agents window builds on, never the reverse. (`eslint.config.js:1873-1886`)
- Shared modules register nothing at module level; services/actions/menus are registered from `vs/sessions` entrypoints so only windows that import those modules load them. (`src/vs/sessions/LAYERS.md:131-132`)

Internal sessions layering (core → services → contrib → providers), also ESLint-enforced:

```
Entry points (sessions.*.main.ts)
        │
   ┌────┼────┐
   ▼    ▼    ▼
 contrib/*   contrib/providers/*   services/*
   │              │                    │
   └──────────────┴────────────────────┘
                    ▼
              sessions/~ (browser/, common/, electron-browser/)
```

- Non-provider contribs must not import providers. (`src/vs/sessions/LAYERS.md:78-89`, `src/vs/sessions/LAYERS.md:134-142`)
- Providers are the most permissive contrib layer and register with `ISessionsProvidersService`. (`src/vs/sessions/LAYERS.md:93-103`)
- Desktop bootstrap `electron-browser/sessions.ts` is more restrictive: only base/platform/sessions + `sessions.desktop.main.js`. (`src/vs/sessions/LAYERS.md:53`, `eslint.config.js:1976-1983`)

### Mermaid: two-tier layer / provider architecture

```mermaid
flowchart TB
  subgraph Entry["Entry points"]
    D["sessions.desktop.main.ts"]
    W["sessions.web.main.ts"]
    C["sessions.common.main.ts"]
    Core["sessions.core.main.ts"]
    Mobile["agents.web.mobile.main.ts"]
  end

  subgraph SessionsShell["src/vs/sessions — Agents Window shell"]
    SessCore["sessions/~ core<br/>browser / common / electron-browser"]
    SessSvc["sessions/services/*"]
    SessContrib["sessions/contrib/*<br/>chat, sessions, layout, automations…"]
    SessProv["sessions/contrib/providers/*<br/>agentHost, remoteAgentHost, copilotChatSessions"]
  end

  subgraph SharedWB["src/vs/workbench — shared (editor + Agents)"]
    WBSvc["services/sessions<br/>ISession / IChat model"]
    WBParts["browser/parts/sessions<br/>Sessions part / grid"]
    WBContrib["contrib/sessions<br/>ISessionsManagementService<br/>ISessionsProvidersService<br/>UI, Projects, shared providers"]
    WBProv["contrib/sessions/providers/*"]
  end

  D --> C
  W --> C
  Mobile --> Core
  C --> SessContrib
  C --> SessProv
  C --> SessSvc
  SessContrib --> SessSvc --> SessCore
  SessProv --> SessContrib
  SessCore --> WBContrib
  SessCore --> WBSvc
  SessCore --> WBParts
  SessProv --> WBProv
  WBContrib -.->|"✕ forbidden"| SessCore
  SessContrib -.->|"✕ forbidden"| SessProv
```

Related subsystem specs (owned under `src/vs/sessions/`): `SESSIONS.md` (model/services/providers), `AUTOMATIONS.md`, `LAYOUT.md`, `AI_CUSTOMIZATIONS.md`, provider specs under `workbench/contrib/sessions/providers/*/`. (`src/vs/sessions/README.md:28-46`)

---

## 2. Entrypoints & desktop boot path

| File | Role |
| --- | --- |
| `sessions.core.main.ts` | Mobile allow-list core: editor/workbench services subset without full desktop contrib surface (`src/vs/sessions/sessions.core.main.ts:7-24`) |
| `sessions.common.main.ts` | Shared Agents contributions for all platforms; imports editor/workbench core, panels theme remap, then sessions contribs including providers and `sessions.contribution` (`src/vs/sessions/sessions.common.main.ts:6-22`, `:503-509`) |
| `sessions.desktop.main.ts` | Desktop entry: imports `sessions.common.main`, electron services, desktop layout/canvases, agent-host electron contributions (`src/vs/sessions/sessions.desktop.main.ts:15-32`, `:264-296`) |
| `sessions.web.main.ts` | Web entry: imports `sessions.common.main`, web dialogs/layout, browser service equivalents (`src/vs/sessions/sessions.web.main.ts:15-35`) |
| `agents.web.mobile.main.ts` | Phone allow-list: imports `sessions.core.main` + `sessions.core.web.main` only — **must not** import `sessions.common.main` / `sessions.web.main` (`src/vs/sessions/agents.web.mobile.main.ts:9-26`) |
| `electron-browser/sessions.html` | Desktop Agents HTML shell; loads `sessions.desktop.main.css` + `./sessions.js` (`src/vs/sessions/electron-browser/sessions.html:73-81`) |
| `electron-browser/sessions.ts` | Sandbox renderer bootstrap: splash, then dynamic import of `sessions.desktop.main.js` (`src/vs/sessions/electron-browser/sessions.ts:121-130`) |
| `electron-browser/sessions.main.ts` | `SessionsMain.open()` builds `createSessionsWorkbench(...)` and starts it (`src/vs/sessions/electron-browser/sessions.main.ts:125-142`) |

`createSessionsWorkbench` chooses `DesktopWorkbench` vs `MobileWorkbench` from viewport/platform (`src/vs/sessions/browser/workbenchFactory.ts:23-31`).

ESLint entry-point allow-lists mirror `LAYERS.md` (`eslint.config.js:2122-2246`).

---

## 3. How `--agents` opens `SessionsWorkbench`

### CLI / startup

1. CLI flag `'agents'` (boolean; deprecates `'sessions'`) opens the Agents window; optional folder selects a new session workspace. (`src/vs/platform/environment/node/argv.ts:111`, `src/vs/platform/environment/common/argv.ts:57`)
2. On first windows open, if `args['agents']` **or** Vespra default-open policy matches, main process calls `windowsMainService.openAgentsWindow`. (`src/vs/code/electron-main/app.ts:1554-1560`)
3. Vespra default: with nothing to open and `window.openAgentsWindowOnStartup !== false`, open Agents instead of restoring editor windows. (`src/vs/code/electron-main/app.ts:1690-1716`)
4. Protocol links for agent sessions / new-session also route through `openAgentsWindow`. (`src/vs/code/electron-main/app.ts:1095-1110`, `:1564-1576`)

### Window materialization

```text
app.ts (--agents / default / protocol)
  → IWindowsMainService.openAgentsWindow
  → ensureAgentsWindow (agent-sessions.code-workspace)
  → open() → CodeWindow with isSessionsWindow=true
  → doOpenInBrowserWindow assigns builtin agents profile
  → window.load → sessions.html → sessions.ts → sessions.desktop.main
  → createSessionsWorkbench → DesktopWorkbench / MobileWorkbench
```

Citations:

- `openAgentsWindow` ensures `environmentMainService.agentSessionsWorkspace` exists (empty `{ folders: [] }` workspace file), then opens it with `forceNewWindow: true`. (`src/vs/platform/windows/electron-main/windowsMainService.ts:304-342`)
- Workspace URI for agent sessions: `appSettingsHome/agent-sessions.code-workspace`. (`src/vs/platform/environment/common/environmentService.ts:286-288`)
- `isSessionsWindow` is true when the workspace config path equals that agent-sessions workspace. (`src/vs/platform/windows/electron-main/windowsMainService.ts:1670`)
- Sessions windows load `vs/sessions/electron-browser/sessions[.html|-dev.html]` instead of workbench HTML. (`src/vs/platform/windows/electron-main/windowImpl.ts:1391-1395`)
- Sessions windows force the Agents profile: find `isAgentsWindowProfile` or `createAgentsWindowProfile()`. (`src/vs/platform/windows/electron-main/windowsMainService.ts:1800-1801`)

### Builtin profile `agents` (`profiles/builtin/agents`)

- Profile id constant: `AGENTS_WINDOW_PROFILE_ID = 'agents'`. (`src/vs/platform/userDataProfile/common/userDataProfile.ts:24`)
- Created under `profilesHome/builtin/agents` (`SYSTEM_PROFILES_HOME = 'builtin'`). (`src/vs/platform/userDataProfile/common/userDataProfile.ts:232`, `:399-405`)
- `createAgentsWindowProfile()` creates id `'agents'`, name `'Agents'`. (`src/vs/platform/userDataProfile/electron-main/userDataProfile.ts:56-62`)
- Workspace → profile routing: `agentSessionsWorkspace` maps to the agents-window profile. (`src/vs/platform/userDataProfile/common/userDataProfile.ts:595-599`)
- Agents profile is internal / not user-updatable. (`src/vs/platform/userDataProfile/common/userDataProfile.ts:209-210`, `:432-433`)
- Default flags (when applied on stored profiles) share settings/keybindings/prompts/mcp/languageModels/snippets/tasks/extensions with the default profile. (`src/vs/platform/userDataProfile/common/userDataProfile.ts:26-35`, `:300`)

### `product.json#sessionsWindowAllowedExtensions`

- Product field: `sessionsWindowAllowedExtensions?: readonly string[]` (`src/vs/base/common/product.ts:299`)
- Vespra ships an empty allow-list array. (`product.json:255`)
- `ExtensionManifestPropertiesService` builds an identifier set from that product list; gallery ids in the set may execute on the sessions window even without declared support. (`src/vs/workbench/services/extensions/common/extensionManifestPropertiesService.ts:236-247`)
- Broader gate: declaration `capabilities.agentsWindow.supported`, builtin contribution heuristics, or no executable code. (`src/vs/workbench/services/extensions/common/extensionManifestPropertiesService.ts:240-267`)

---

## 4. Session management & provider architecture

### Service stack (provider-neutral)

From `SESSIONS.md`:

```text
Sessions UI / contributions
        → ISessionsService              (visible/active grid, navigation)
        → ISessionsManagementService    (model orchestration)
        → ISessionsProvidersService     (provider registry)
              → ISessionsProvider (Copilot Chat / Agent Host / Remote Agent Host)
```

(`src/vs/sessions/SESSIONS.md:13-28`)

Registrations happen in Agents entry service modules (not at shared module load):

- `ISessionsProvidersService` → `SessionsProvidersService` (`src/vs/sessions/services/sessions/browser/sessionsCoreServices.registration.ts:25`, `:39`)
- `ISessionsManagementService` → `SessionsManagementService` (Eager) (`sessionsCoreServices.registration.ts:29-30`, `:58`)
- `ISessionsService` → `SessionsService` (Eager) (`sessionsCoreServices.registration.ts:12`, `:48`)

#### `ISessionsProvidersService`

Registry only: register/unregister, ordered enumeration, id/backend lookup, change events. Does not aggregate sessions or own UI state. (`src/vs/sessions/SESSIONS.md:34-47`; interface `src/vs/workbench/contrib/sessions/browser/sessionsProvidersService.ts:22-38`)

Logical providers vs internal session backends: backends share the operation contract but are not creation targets; they stay available only while their owner is registered. (`src/vs/sessions/SESSIONS.md:42-45`; `registerSessionBackend` at `sessionsProvidersService.ts:30-31`, `:112+`)

#### `ISessionsManagementService`

Aggregates sessions/types, resolves workspaces, routes lifecycle ops to owning providers, owns drafts / quick-chat / automation drafts, emits operation lifecycle events — not active/visible/focus/layout. (`src/vs/sessions/SESSIONS.md:49-60`; interface starts `src/vs/workbench/contrib/sessions/common/sessionsManagement.ts:321`)

#### `ISessionsService`

Owns main-window grid visibility, opens sessions/chats, composers, Back/Forward — delegates model ops to management. (`src/vs/sessions/SESSIONS.md:70-77`)

Provider contract: `ISessionsProvider` in `vs/workbench/contrib/sessions/common/sessionsProvider.ts`. (`src/vs/sessions/SESSIONS.md:203-205`)

### Provider contributions under `contrib/providers/`

| Provider family | Agents Window wiring | Shared implementation docs |
| --- | --- | --- |
| Agent Host | `sessions/contrib/providers/agentHost/**` — e.g. desktop `agentHost.contribution.ts`, `localAgentHost.contribution.ts` imported from `sessions.desktop.main.ts:287-296` | `workbench/contrib/sessions/providers/agentHost/AGENT_HOST_SESSIONS_PROVIDER.md` |
| Remote Agent Host | `sessions/contrib/providers/remoteAgentHost/**` — `remoteAgentHost.contribution.ts` from desktop/web mains (`sessions.desktop.main.ts:264`, `sessions.web.main.ts:173`) | `…/remoteAgentHost/REMOTE_AGENT_HOST_SESSIONS_PROVIDER.md` |
| Copilot Chat Sessions | `sessions/contrib/providers/copilotChatSessions/browser/copilotChatSessions.contribution.ts` from `sessions.common.main.ts:508` | `…/copilotChatSessions/COPILOT_CHAT_SESSIONS_PROVIDER.md` |

Shared provider code also lives under `vs/workbench/contrib/sessions/providers/*`; ESLint isolates those modules so only provider contribs / entrypoints import them. (`src/vs/sessions/LAYERS.md:131`, `eslint.config.js:1854-1867`)

### Adjacent Agents Window specs

| Spec | Ownership |
| --- | --- |
| `AI_CUSTOMIZATIONS.md` | Shared customization editor under workbench chat; Agents contributes tree/adapters/sidebar entry points without reverse deps (`src/vs/sessions/AI_CUSTOMIZATIONS.md:11-24`) |
| `AUTOMATIONS.md` | Definitions UI in Agents; execution authority on Agent Host / cloud providers — not browser timers (`src/vs/sessions/AUTOMATIONS.md:5-9`) |
| `LAYOUT.md` | `DesktopWorkbench` / `MobileWorkbench` topology; sidebar owns sessions list; omits standard Activity/Status/Banner (`src/vs/sessions/LAYOUT.md:13-50`) |

---

## 5. Vespra Agents first-paint branding

Commit `28ba8fcf7c` (*Make Agents first paint clearly Vespra-branded*, #17) changed shared new-session chrome (not `sessions.html` itself — the HTML shell remains a blank CSP/bootstrap document).

| Change | Location |
| --- | --- |
| Lead welcome phrases with “Welcome to Vespra” | `src/vs/workbench/contrib/sessions/common/welcomePhrases.ts:21-38` |
| Brand eyebrow `"Vespra"` above welcome title | `src/vs/workbench/contrib/sessions/browser/chat/newChatWidget.ts:1071-1074` |
| Soft focal glow behind empty composer | `src/vs/workbench/contrib/sessions/browser/chat/media/chatWidget.css:202-209` |
| Uppercase brand label styling | `chatWidget.css:232-239` |
| Earlier Vespra gate: signed-out Agents proceeds when `allowSignedOutWhenUsable` is on (desktop+web) | git history for `sessionsAuthGate` / `#8` Open Agents by default |

`sessions.html` is intentionally product-agnostic (CSP + CSS + `sessions.js`); branding is painted by the workbench after `createSessionsWorkbench`. (`src/vs/sessions/electron-browser/sessions.html:1-82`)

---

## 6. Vespra Projects (Relay Contexts) — full deconstruction

Product intent (discussion note): a Project is a durable pack — name, workspace, instructions, knowledge, MCP enablement — stored in the Agents profile and mirrored to `.vespra/` when a local workspace is linked. (`docs/vespra/discussions/2026-11-13-vespra-projects.md:1-17`)

Introduced in `e36f9663c27` (*Add Vespra Projects as Relay Contexts*), polished in `a728164e017` / `7e3141344ff` / `2cf2c25f5d1`.

### 6.1 Data contract & types

Primary module: `src/vs/workbench/contrib/sessions/common/projects.ts`.

| Symbol | Meaning | Cite |
| --- | --- | --- |
| `PROJECT_MANIFEST_PATH` | `.vespra/project.json` | `projects.ts:15` |
| `PROJECT_INSTRUCTIONS_PATH` | `.vespra/INSTRUCTIONS.md` | `projects.ts:16` |
| `PROJECT_KNOWLEDGE_DIR` | `.vespra/knowledge` | `projects.ts:17` |
| `PROJECT_AGENTS_PATH` | `AGENTS.md` fallback | `projects.ts:18` |
| `MAX_PROJECT_KNOWLEDGE_FILES` | `8` attachments per send | `projects.ts:21` |
| `IVespraProject` | id, name, createdAt, icon/color, workspaceUris, knowledgeUris, defaultAgentId, instructionsUri, mcpServerIds | `projects.ts:27-38` |
| `IProjectManifest` | On-disk JSON shape | `projects.ts:40-47` |
| `IProjectsService` | CRUD, membership, migration, context/MCP resolution | `projects.ts:68-102` |
| `IProjectsService` decorator | `'projectsService'` | `projects.ts:104` |

**Persistence key / scope:** implementation stores JSON under `sessions.projects.relayContexts` with `StorageScope.PROFILE` + `StorageTarget.USER`. (`src/vs/workbench/contrib/sessions/browser/projectsService.ts:20`, `:362`, `:409`)

**State shape:** there is no exported `IVespraProjectsState` type; the private `ISerializedState` is the profile payload:

```ts
interface ISerializedState {
  projects: readonly ISerializedProject[];
  membership: Readonly<Record<string, string>>; // sessionId → projectId
  activeProjectId?: string;
  migratedGroupIds?: readonly string[];
}
```

(`projectsService.ts:35-40`, serialize at `:403-409`)

Companion workspace files written on create/rename: `.vespra/` folder, `project.json`, knowledge dir, instructions stub if missing. (`projectsService.ts:341-358`)

Instruction candidate order: project `instructionsUri`, then `.vespra/INSTRUCTIONS.md`, then root `AGENTS.md`. (`projects.ts:221-237`)

Knowledge candidates are capped with `MAX_PROJECT_KNOWLEDGE_FILES`. (`projects.ts:240-241`)

### Mermaid: Relay Context dataflow & persistence lifecycle

```mermaid
flowchart TD
  UI["Projects UI<br/>Sidebar / Project Home / Commands"] --> Svc["ProjectsService<br/>IProjectsService"]
  Svc -->|save/load| Profile["IStorageService<br/>key sessions.projects.relayContexts<br/>StorageScope.PROFILE"]
  Svc -->|writeWorkspaceFiles| Disk["Workspace .vespra/<br/>project.json<br/>INSTRUCTIONS.md<br/>knowledge/*"]
  Svc -->|migratePlaceholderGroups| Groups["ISessionGroupsService<br/>legacy 'Projects' group"]
  Contrib["projects.contribution.ts<br/>AfterRestored migration"] --> Svc
  Contrib --> Groups
  NewChat["NewChatWidget._attachProjectContext"] --> Svc
  NewChat -->|resolveContextEntries| Attach["Chat attachments<br/>instructions + ≤8 knowledge"]
  NewChat -->|applyMcp| MCP["IEnablementModel<br/>EnabledWorkspace per mcpServerId"]
  NewChat -->|assignSession| Membership["membership map<br/>sessionId → projectId"]
  Home["ProjectHomeEditor"] --> Svc
  Home --> Mgmt["ISessionsManagementService<br/>resolveProjectSessions"]
  Sidebar["ProjectsSidebarWidget"] --> Svc
  Sidebar --> Cmds["vespra.projects.* commands"]
  Cmds --> Contrib
```

### 6.2 Service implementation (`projectsService.ts`)

| Operation | Behavior | Cite |
| --- | --- | --- |
| `createProject` | UUID, optional workspace → knowledge/instructions URIs, set active, `save()`, `writeWorkspaceFiles` | `projectsService.ts:89-106` |
| `renameProject` | Trimmed name, save, rewrite workspace files | `:108-118` |
| `deleteProject` | Drop project + membership; clear active if needed; **does not delete `.vespra` on disk** (UI copy confirms this) | `:121-138`; delete prompt `projects.contribution.ts:255` |
| `assignSession` / `getProjectOfSession` / `getSessionIds` | Membership map in profile storage | `:140-168` |
| `addKnowledge` | Ensure knowledge folder; copy dirty workspace text models into `.vespra/knowledge/` | `:170-204` |
| `removeKnowledge` | Drop tracked URI or delete file inside knowledge folder | `:206-226` |
| `listKnowledgeFiles` | Enumerate tracked knowledge URIs/files | `:227-233` |
| `migratePlaceholderGroups` | One-shot: top-level group named “Projects” → child groups become projects | `:235-263`; planner `projects.ts:110-131` |
| `readWorkspaceManifest` | Parse `.vespra/project.json` without writing profile | `:265-280` |
| `resolveContextEntries` | First existing instructions candidate + up to 8 knowledge files → chat variable entries | `:282-298`; builders in `projectContext.ts:16-24` |
| `applyMcp` | Enable each `mcpServerIds` entry for workspace | `:301-303`; `projectContext.ts:34-41` |
| Instructions stub | Written only if missing | `projectsService.ts:42-45`, `:352-355` |

Load/save tolerate corrupt JSON; empty projects + no migrations remove the storage key. (`projectsService.ts:361-410`)

### 6.3 UI surfaces

| Surface | Role | Cite |
| --- | --- | --- |
| `projectsSidebarWidget.ts` | Sidebar list: New / empty CTA / active project / session counts | `:16-83` |
| `media/projectsSidebar.css` | `.agent-sessions-projects`, `.vespra-projects*`, project home styles | `:6-16` |
| Mount in `sessionsView.ts` | Container `.agent-sessions-projects` above sessions list | `:741-742` |
| `projectHomeEditor.ts` | Editor pane: rename/delete, new chat, workspace/instructions/knowledge/sessions/MCP sections | `:47-196` |
| `projectHomeEditorInput.ts` | Editor input keyed by project id | (paired with pane registry) |
| `projectCommands.ts` | Command ids under `vespra.projects.*` | `:6-13` |
| `projects.contribution.ts` | Registers editor pane, AfterRestored migration, Action2 commands | `:31-52`, `:63+` |
| Imported from `sessions.contribution.ts` | Side-effect import loads Projects into Agents window | `sessions.contribution.ts:22` |
| Singleton registration | `registerSingleton(IProjectsService, ProjectsService, Delayed)` | `sessionsServices.registration.ts:17` |
| Composer join path | `_attachProjectContext` on send | `newChatWidget.ts:3588-3618` |
| Tests | `test/browser/projects.test.ts` suite `Vespra Projects` | migration, membership resolve, manifest round-trip, persist/MCP/knowledge | `:19-143` |

Command catalogue (`projectCommands.ts:6-13`):

- `vespra.projects.new`
- `vespra.projects.openHome`
- `vespra.projects.newChat`
- `vespra.projects.moveSession`
- `vespra.projects.rename`
- `vespra.projects.delete`
- `vespra.projects.addKnowledge`
- `vespra.projects.removeKnowledge`

`New Chat in Project` opens a new session with the project folder, applies MCP, assigns membership. (`projects.contribution.ts:119-152`)

### 6.4 Upstream coupling vs standalone Vespra additions

From the introducing commit `e36f9663c27` and follow-ups:

#### Standalone Vespra additions (new files)

| Path |
| --- |
| `src/vs/workbench/contrib/sessions/common/projects.ts` |
| `src/vs/workbench/contrib/sessions/browser/projectsService.ts` |
| `src/vs/workbench/contrib/sessions/browser/projectContext.ts` |
| `src/vs/workbench/contrib/sessions/browser/projectCommands.ts` |
| `src/vs/workbench/contrib/sessions/browser/projectsSidebarWidget.ts` |
| `src/vs/workbench/contrib/sessions/browser/projectHomeEditor.ts` |
| `src/vs/workbench/contrib/sessions/browser/projectHomeEditorInput.ts` |
| `src/vs/workbench/contrib/sessions/browser/media/projectsSidebar.css` |
| `src/vs/sessions/contrib/sessions/browser/projects.contribution.ts` |
| `src/vs/workbench/contrib/sessions/test/browser/projects.test.ts` (moved from `test/common` in `2cf2c25f5d1`) |
| `docs/vespra/discussions/2026-11-13-vespra-projects.md` |

#### Upstream / shared files touched to wire Projects

| File | Coupling |
| --- | --- |
| `src/vs/sessions/contrib/sessions/browser/sessions.contribution.ts` | `import './projects.contribution.js'` (`:22`) |
| `src/vs/sessions/services/sessions/browser/sessionsServices.registration.ts` | `registerSingleton(IProjectsService, …)` (`:8-9`, `:17`) |
| `src/vs/workbench/contrib/sessions/browser/views/sessionsView.ts` | Mount `ProjectsSidebarWidget` (`:53`, `:741-742`) |
| `src/vs/workbench/contrib/sessions/browser/chat/newChatWidget.ts` | `_attachProjectContext` on send (`:104`, `:3588-3618`) |

Later branding (`28ba8fcf7c`) also touched shared welcome surfaces (`welcomePhrases.ts`, `newChatWidget.ts`, `chatWidget.css`) independently of Projects.

**Architectural rule preserved:** Projects *implementation* lives in `workbench/contrib/sessions` (shareable), while *registration/commands* load only through the Agents `vs/sessions` contribution entry — matching LAYERS’ “register from vs/sessions” pattern (`LAYERS.md:131-132`).

---

## 7. Quick navigation map

```text
CLI --agents / default open
  app.ts → windowsMainService.openAgentsWindow
    agent-sessions.code-workspace + profile agents (profiles/builtin/agents)
    windowImpl loads sessions.html
      sessions.ts → sessions.desktop.main → createSessionsWorkbench
        sessions.common.main → sessions.contribution → projects.contribution
        sessionsServices.registration → IProjectsService
        SessionsView → ProjectsSidebarWidget
        NewChatWidget → Relay Context attachments
```

---

## 8. Citation index (high-signal)

| Topic | Primary cites |
| --- | --- |
| Layer split rationale | `README.md:50-56`, `LAYERS.md:120-132`, `eslint.config.js:1873-1886` |
| Entrypoints | `sessions.*.main.ts`, `agents.web.mobile.main.ts:9-26`, `sessions.html:73-81`, `sessions.ts:121-130` |
| `--agents` path | `argv.ts:111`, `app.ts:1554-1560`, `windowsMainService.ts:304-342`, `windowImpl.ts:1391-1395` |
| Agents profile | `userDataProfile.ts:24`, `:232`, `:402`, `electron-main/userDataProfile.ts:56-62`, `windowsMainService.ts:1800-1801` |
| Extension allow-list | `product.json:255`, `extensionManifestPropertiesService.ts:236-247` |
| Management/providers | `SESSIONS.md:13-77`, `sessionsProvidersService.ts:22-38`, `sessionsCoreServices.registration.ts:39-58` |
| Projects contract | `projects.ts:14-104`, `projectsService.ts:20-410` |
| Projects UI | `sessionsView.ts:741-742`, `projects.contribution.ts`, `newChatWidget.ts:3588-3618` |
| Branding | `welcomePhrases.ts:21-38`, `newChatWidget.ts:1071-1074`, `chatWidget.css:202-239` |
