# 06 — Agent Host Process & AHP Protocol

> Citation-backed reverse-engineering reference for Vespra Code **1.150.0** (`package.json#version`).
> Scope: `src/vs/platform/agentHost/` plus the remote-server integration in `src/vs/server/node/`.
> Every architectural claim below cites a verified `file:line` location. When this page and the code disagree, the code wins.

---

## Table of contents

1. [Executive summary](#1-executive-summary)
2. [Process lifecycle & transports](#2-process-lifecycle--transports)
3. [Agent Host Protocol (AHP)](#3-agent-host-protocol-ahp)
4. [Multi-backend `IAgent` harnesses](#4-multi-backend-iagent-harnesses)
5. [Worktrees, changesets, checkpoints, auto-approval & persistence](#5-worktrees-changesets-checkpoints-auto-approval--persistence)
6. [Diagrams](#6-diagrams)
7. [Source map](#7-source-map)

---

## 1. Executive summary

The **Agent Host** is an isolated Node process that owns AI agent sessions, provider SDKs (Copilot / Claude / Codex), Git worktrees, checkpoints, permissions, and SQLite persistence. Workbench windows and remote clients speak the **Agent Host Protocol (AHP)** — JSON-RPC 2.0 over MessagePort, WebSocket, Unix domain socket, or named pipe.

| Concern | Mechanism | Primary sources |
|---|---|---|
| Desktop spawn | Electron `UtilityProcess` + MessagePort | `electron-main/electronAgentHostStarter.ts` |
| Renderer client | `LocalAgentHostServiceClient` acquires MessagePort; AHP on Protocol channel | `electron-browser/localAgentHostService.ts` |
| Web stub | `NullAgentHostService` rejects local host ops | `browser/nullAgentHostService.ts` |
| Entrypoint | `agentHostMain.ts` → `createAgentHostRuntime` → providers | `node/agentHostMain.ts`, `node/agentHostBootstrap.ts` |
| Server / remote | `NodeAgentHostStarter` child process + `ServerAgentHostManager` + `AgentHostChannel` proxy | `node/nodeAgentHostStarter.ts`, `server/node/serverAgentHostManager.ts`, `server/node/agentHostChannel.ts` |
| External local clients | Discoverable socket/pipe endpoint + metadata registry | `LOCAL_ENDPOINT.md`, `node/localAgentHostMetadata.ts` |
| Wire protocol | JSON-RPC 2.0; current `PROTOCOL_VERSION = '1.2.0'` | `common/state/protocol/version/registry.ts`, `common/state/protocol/common/messages.ts` |
| Session identity | Immutable `ahp-session:/<uuid>` (plus legacy provider schemes) | `common/agent.ts` (`AgentSession`), `common/agentHostSessionIdentity.ts` |
| Harnesses | `IAgent` + `IAgentChats`; Copilot / Claude / Codex + `MockAgent` | `common/agent.ts`, `node/{copilot,claude,codex}/`, `test/node/mockAgent.ts` |
| Persistence | Central `agent-host.db`, per-session `session.db`, OTel `agent-host-traces.db` | `node/agentHostDatabase.ts`, `common/sessionDataService.ts`, `OTEL.md` |

Living in-tree companion docs (not this wiki, but authoritative for multi-chat ownership): `src/vs/platform/agentHost/AGENTS.md`, `LOCAL_ENDPOINT.md`, `OTEL.md`, `PERFORMANCE.md`.

---

## 2. Process lifecycle & transports

### 2.1 Desktop: Electron main → UtilityProcess

`ElectronAgentHostStarter` implements `IAgentHostStarter` and owns one shared local Agent Host utility process for the desktop app.

- Listens for renderer MessagePort requests on `vscode:createAgentHostMessageChannel` and for restarts on `vscode:restartAgentHost` (`AgentHostRestartIpcChannel`).  
  Citations: `electron-main/electronAgentHostStarter.ts:111-125`, `common/agentService.ts:551-555`.
- `start()` refuses a second concurrent utility process, resolves shell env / SDK / OTel env, then constructs `UtilityProcess` and starts it with:
  - `type: 'agentHost'`
  - `entryPoint: 'vs/platform/agentHost/node/agentHostMain'`
  - `VSCODE_ESM_ENTRYPOINT` pointing at the same module
  - launch kind `AgentHostLaunchKind.VSCodeMainProcess`  
  Citations: `electron-main/electronAgentHostStarter.ts:148-250`.
- After spawn it `connect()`s a MessagePort and wraps it as `MessagePortClient` with context `AgentHostMainProcessConnectionContext` (`'agentHost'`), then proxies the Management channel.  
  Citations: `electron-main/electronAgentHostStarter.ts:252-299`, `common/agentService.ts:101-104`.
- On OTel policy change or explicit restart IPC it notifies windows (`AgentHostWillRestartIpcChannel`) and fires `onRequestRestart`.  
  Citations: `electron-main/electronAgentHostStarter.ts:97-125`, `476+` (`_notifyWindowsWillRestart`).

### 2.2 Desktop renderer: `LocalAgentHostServiceClient`

`electron-browser/localAgentHostService.ts` is the renderer-side `IAgentHostService`:

- AHP state/request traffic rides the Protocol MessagePort channel; Management stays on a narrow non-AHP IPC channel.  
  Citation: `electron-browser/localAgentHostService.ts:190-194`.
- MessagePort acquisition: `acquirePort('vscode:createAgentHostMessageChannel', 'vscode:createAgentHostMessageChannelResult')`.  
  Citation: `electron-browser/localAgentHostService.ts:369-398`.
- Restart: `ipcRenderer.send(AgentHostRestartIpcChannel)` → `'vscode:restartAgentHost'`.  
  Citation: `electron-browser/localAgentHostService.ts:973-975`.
- Local reconnect policy: fixed 1s delay, 75 attempts (~2.5 min budget) while the utility process comes up.  
  Citation: `electron-browser/localAgentHostService.ts:112-123`.

### 2.3 Web stub

Browsers cannot spawn a local Agent Host. `NullAgentHostService` implements `IAgentHostService` but throws `"Local agent host is not supported in the browser."` for mutating operations and returns empty/no-op for listing.  
Citations: `browser/nullAgentHostService.ts:26-32`, `46-55`.

### 2.4 Process entrypoint & bootstrap

`node/agentHostMain.ts` is the process entry:

1. Installs exit diagnostics and startup-phase markers on stderr for the parent.  
   Citations: `node/agentHostMain.ts:81-140`.
2. Detects utility-process vs child-process (`isUtilityProcess`) and opens `UtilityProcessServer` or later `ChildProcessServer`.  
   Citations: `node/agentHostMain.ts:143-144`, `317-327`.
3. Calls `createAgentHostRuntime(...)` from `agentHostBootstrap.ts` with Codex provider configuration, BYOK renderer bridge, and `localModel: { kind: 'localUtilityProcess' }` only for the local utility host.  
   Citations: `node/agentHostMain.ts:186-201`, `node/agentHostBootstrap.ts:52-72`, `115-195`.
4. Registers providers: always `CopilotAgent`; conditionally `ClaudeAgent` / `CodexAgent` from env toggles + SDK availability.  
   Citations: `node/agentHostMain.ts:246-283`.
5. Registers Management + (utility) Protocol MessagePort server; starts the discoverable local endpoint; optionally starts a configured WebSocket ingress.  
   Citations: `node/agentHostMain.ts:441-592`, `608-638`.

Bootstrap opens the orchestrator SQLite at  
`{appSettingsHome}/globalStorage/agent-host.db` via `CompatibleAgentHostDatabase`, then builds the DI graph through `registerAgentHostCoreServices` / `registerAgentHostHostServices`.  
Citations: `node/agentHostBootstrap.ts:123-195`.

Shared synchronous service registration lives in `node/agentHostServices.ts` (referenced from bootstrap comments at `agentHostBootstrap.ts:105-113`).

### 2.5 Local external endpoint (socket / named pipe)

Documented in `LOCAL_ENDPOINT.md`:

- Transport for *external* same-user clients is WebSocket over a **Unix domain socket** (macOS/Linux) or **named pipe** (Windows). The workbench itself uses MessagePort.  
  Citations: `LOCAL_ENDPOINT.md:1-5`, `129-143`.
- Discovery registry: `<userDataPath>/agent-host/local-endpoint/entries/<identity>.json` (schema v2); legacy read-only `metadata.json` array.  
  Citations: `LOCAL_ENDPOINT.md:27-45`, `47-78`.
- Connection requires `?tkn=<connectionToken>`; wrong/missing token → HTTP 403. Clients still negotiate AHP `initialize` after upgrade.  
  Citations: `LOCAL_ENDPOINT.md:93-103`.
- Path shapes:  
  - Windows: `\\.\pipe\vscode-agent-host-<user-data-hash>-<instance-id>`  
  - POSIX: `<tmpdir>/vscode-ah-<user-data-hash>/<instance-id>.sock`  
  Citations: `LOCAL_ENDPOINT.md:129-143`.

Runtime wiring: after Protocol channel registration, `startLocalAgentHostEndpoint` + `publishLocalAgentHostEndpointMetadata` publish the entry; failures fall back to MessagePort-only.  
Citation: `node/agentHostMain.ts:545-586`.

Dynamic on-demand sockets (Management `startWebSocketServer`) use `vscode-agent-host-<uuid>.sock` / named pipe without the registry hash layout.  
Citation: `node/agentHostMain.ts:350-392`.

### 2.6 Remote server integration

**Spawn (server):** `NodeAgentHostStarter` forks `agentHostMain` as a Node child process (`VSCODE_ESM_ENTRYPOINT`), launch kind `VSCodeCLI`, with optional `setWebSocketConfig({ port | socketPath, connectionToken, ... })` for standalone WebSocket ingress.  
Citations: `node/nodeAgentHostStarter.ts:57-80`, `88-116`.

**Lifecycle manager:** `ServerAgentHostManager` starts the host (eager/lazy), tracks crash restarts (`MaxRestarts = 5`), and holds a server lifetime token while sessions / WebSocket clients / GitHub environment registration are active. Renderer proxy connections deliberately do **not** participate in that lifetime.  
Citations: `src/vs/server/node/serverAgentHostManager.ts:28-43`, `127-147`, `115-118`.

**Renderer ↔ server AHP proxy:** `AgentHostChannel` opens one upstream WebSocket per renderer IPC context and pipes raw JSON frames. Renderer counterpart is `AgentHostIpcChannelTransport`. Channel name: `AgentHostIpcChannels.RemoteProxy` (`'agentHostProxy'`).  
Citations: `src/vs/server/node/agentHostChannel.ts:6-13`, `28-38`, `110-114`; `common/agentService.ts:92-97`.

`UnavailableAgentHostChannel` keeps the IPC channel present so missing upstream fails explicitly instead of `Unknown channel: agentHostProxy`.  
Citation: `src/vs/server/node/agentHostChannel.ts:82-108`.

---

## 3. Agent Host Protocol (AHP)

### 3.1 JSON-RPC 2.0 wire framing

AHP messages are JSON-RPC 2.0 objects (`jsonrpc: '2.0'`) — requests (`method` + `id`), success/error responses, and notifications (`method`, no `id`).  
Citations: `common/state/protocol/common/messages.ts:26-73`; wrappers in `common/state/sessionProtocol.ts:6`, `143-151`.

Transports are pluggable: MessagePort, WebSocket, or stdio. Implementations own serialization/framing; the shared contract is `IProtocolTransport` (`onMessage` / `send`). Received message sizes are preserved as UTF-16 byte counts for windowed delivery accounting.  
Citations: `common/state/sessionTransport.ts:6-11`, `20-37`, `60-109`.

Windowed delivery / TCP framing (`channel/frame`, `channel/credit`, `channel/snapshot`, `tcp/*`) is part of AHP ≥ 1.1 and documented in `LOCAL_ENDPOINT.md:105-127` with version map entries in `NOTIFICATION_INTRODUCED_IN`.  
Citation: `common/state/protocol/version/registry.ts:240-255`.

### 3.2 Protocol version negotiation

| Constant | Value (verified) | File |
|---|---|---|
| `PROTOCOL_VERSION` | `'1.2.0'` | `common/state/protocol/version/registry.ts:19` |
| `SUPPORTED_PROTOCOL_VERSIONS` | `['1.0.0', '0.9.0']` (compatibility baselines, most preferred first) | `registry.ts:36-39` |

`negotiateProtocolVersion(offered)` picks the highest client-offered version in a caret-compatible range of either baseline; mismatch → `UnsupportedProtocolVersion` and close.  
Citation: `common/state/protocol/version/registry.ts:64-79`.

`ACTION_INTRODUCED_IN` / `NOTIFICATION_INTRODUCED_IN` map every action and server notification to the SemVer that introduced it (compile-enforced exhaustiveness). Notable recent actions: `ChatConfigChanged` / `ChatMoved` at `1.1.0`; model-source root actions at `1.2.0`.  
Citations: `registry.ts:102-214`, `168-169`, `190-192`.

> Note: older Vespra docs sometimes quote `PROTOCOL_VERSION = '1.1.0'`. The synced registry in this tree currently speaks **`1.2.0`**.

### 3.3 Older-host compatibility (client)

`browser/agentHostOlderHostCompatibility.ts` adapts older native VS Code hosts at the protocol boundary so the rest of the client sees current-protocol shapes: legacy skill completions, derived default-chat URIs, and shaped subagent chat URIs when `vscode.ahpChatUris` is absent.  
Citations: `browser/agentHostOlderHostCompatibility.ts:6-11`, `25-53`.

Session minting helpers in `common/agentHostSessionIdentity.ts` choose `ahp-session` vs legacy provider schemes and opaque vs shaped chat URIs from `InitializeResult` capabilities.  
Citations: `common/agentHostSessionIdentity.ts:22-37`.

### 3.4 Typed protocol channels

Generated under `common/state/protocol/` (synced from the sibling `agent-host-protocol` repo; see `common/state/AGENTS.md`):

| Channel package | Role | Example URI / command |
|---|---|---|
| `channels-root` | Global catalogue, agents, config | `ahp-root://` — `listSessions`, `resolveSessionConfig` |
| `channels-session` | Session lifecycle | `ahp-session:/<uuid>` — `createSession`, `disposeSession`, `fetchTurns` |
| `channels-chat` | Chat lifecycle / moves | `ahp-chat:/<uuid>` — `createChat`, `moveChat`, `disposeChat` |
| `channels-changeset` | Diff catalogue operations | expanded `<session>/changeset/<id>` — `invokeChangesetOperation` |
| `channels-terminal` | PTY terminals | terminal channel URIs — `createTerminal`, `disposeTerminal` |
| `channels-automation` / `channels-automation-run` | Automations | `ahp-automation:` resources |
| `channels-otlp` | Telemetry export fan-out | `ahp-otlp://logs|traces|metrics` |
| `channels-annotations` | Review annotations | annotations channel |
| `channels-canvas` | Canvas surface state | canvas channel |
| `channels-resource-watch` | FS watches | `createResourceWatch` on root |
| `channels-tcp` | Host-side TCP sockets | `createTcpConnection`, `tcp/data` |

Citations (examples):  
- Root state: `channels-root/state.ts:28`  
- Session create: `channels-session/commands.ts:34-48`  
- Chat create: `channels-chat/commands.ts:91`  
- OTLP: `channels-otlp/notifications.ts:35-121`, `channels-otlp/state.ts:21`  
- Automation scheme: `channels-automation/actions.ts:64`

IPC channel names that carry AHP vs management are enumerated in `AgentHostIpcChannels`.  
Citation: `common/agentService.ts:81-98`.

### 3.5 Immutable session identity (`ahp-session:/<uuid>`)

`AgentSession.uri(provider, rawSessionId)` builds `{ scheme: provider, path: '/' + id }`. For standard hosts the provider argument is `'ahp-session'`, yielding **`ahp-session:/<uuid>`**. Legacy rows keep provider schemes (`copilot:`, `claude:`, `codex:`). `AgentSession.provider()` returns `undefined` for `ahp-session` so routing uses explicit registry metadata.  
Citations: `common/agent.ts:2100-2125`; minting: `common/agentHostSessionIdentity.ts:22-26`.

Chat channels are separate (`ahp-chat:/…`); never overload session vs chat URIs (invariant I2 in `AGENTS.md`). Folder-scoped changesets use `ahp-folder-changeset://scope/...`.  
Citation: `common/changesetUri.ts:185-213`.

---

## 4. Multi-backend `IAgent` harnesses

### 4.1 Core `IAgent` contract

Provider model lives in `common/agent.ts` (must not import `agentService.ts`):

- **`IAgentDescriptor`**: `provider`, `displayName`, `description`, optional `capabilities`.  
  Citation: `common/agent.ts:863-870`.
- **`IAgentChats`**: chat-addressed create / send / abort / history / release / dispose (plus optional warm/prepare/resume).  
  Citation: `common/agent.ts:1573-1666`.
- **`IAgent`**: identity (`id: AgentProvider` where `AgentProvider = string`), `agentHostCapabilities`, `getDescriptor()`, models, auth, plugins, canvases, MCP, and the chat surface (`chats`, `materializeChat`, progress events).  
  Citations: `common/agent.ts:346`, `2318-2528`.

Orchestration resolves `(session, chat) → (agent, URIs)` and never switches on provider id for feature gates; capabilities flow from `getDescriptor().capabilities`. Registration is through `IAgentHostProviderService.registerProvider`.  
Citations: `node/agentHostProviderService.ts:27-34`, `94-117`.

### 4.2 Plugging in a fourth Vespra-native harness

Blueprint (matches production registration and `MockAgent`):

1. Implement `IAgent` (+ `IAgentChats`) with a unique `id` string and advertise capabilities via `getDescriptor()`.  
   Reference harness: `test/node/mockAgent.ts:56-160` (`MockAgent implements IAgent`, tracks calls, fires progress).
2. Optionally add a provider configuration registration for customizations (Codex uses `createCodexProviderConfiguration` passed into bootstrap).  
   Citation: `node/agentHostMain.ts:195`.
3. At host startup, `providerService.registerProvider(instantiationService.createInstance(YourAgent))` beside Copilot/Claude/Codex. First registered provider becomes the default.  
   Citations: `node/agentHostMain.ts:247`, `node/agentHostProviderService.ts:94-116`.
4. Keep harness logic behind the chat-surface seam; do not inject `AgentHostStateManager` (invariants in `AGENTS.md` §2 / §3). Use `test/node/mockAgent.ts` as the behavioral stand-in in unit tests before wiring a real SDK.

### 4.3 Copilot (`node/copilot/copilotAgent.ts`)

- SDK: `@microsoft/copilot-sdk` (`CopilotClient`, `RuntimeConnection`, session types).  
  Citation: `node/copilot/copilotAgent.ts:8`.
- CAPI / model catalogue helpers: `@vscode/copilot-api` via `node/shared/copilotApiService.ts`.  
  Citation: `node/shared/copilotApiService.ts:7`.
- BYOK: setting `chat.agentHost.byokModels.enabled` (`AgentHostByokModelsEnabledSettingId`); synced into root config key `byokModelsEnabled` without restart. Models arrive through `ByokLmBridgeRegistry` and merge into the Copilot model list.  
  Citations: `common/agentService.ts:266`, `common/agentHostStarter.config.contribution.ts:449`, `node/copilot/copilotAgent.ts:5323-5344`.
- Always registered in `agentHostMain`.  
  Citation: `node/agentHostMain.ts:247`.

### 4.4 Claude (`node/claude/claudeAgent.ts`)

- SDK: `@anthropic-ai/claude-agent-sdk`.  
  Citations: `node/claude/claudeAgent.ts:7`, `node/claude/claudeAgentSdkService.ts:6`.
- Session-event mapping: `claudeMapSessionEvents.ts` (SDK messages → `AgentSignal`s; client-tool MCP awareness).  
  Citations: `node/claude/claudeMapSessionEvents.ts:6`, `627-629`.
- Proxy auth helper: `claudeProxyAuth.ts` (`parseProxyBearer`).  
  Citation: `node/claude/claudeProxyAuth.ts:38`.
- Client tools are exposed to the SDK as an in-process MCP server; workbench-registered tools round-trip through parked MCP handlers / yield-restart (see `claudeAgentSession.ts` Phase 10 region comments).  
  Citations: `node/claude/claudeAgentSession.ts:297`, `864`, `1456-1494`.
- Gated by `AgentHostClaudeAgentEnabledEnvVar` (default on) and SDK availability in built products.  
  Citation: `node/agentHostMain.ts:248-263`.

### 4.5 Codex (`node/codex/codexAgent.ts`)

- App-server protocol types are **generated** under `node/codex/protocol/generated/` (e.g. `InitializeResponse`, `v2/CommandExecutionRequestApprovalParams`, turn-diff notifications) and imported by `codexAgent.ts`.  
  Citations: `node/codex/codexAgent.ts:56`, `124-140`.
- Enablement is one-way: env `AgentHostCodexAgentEnabledEnvVar` or root config `codexAgentEnabled`; disabling requires host restart.  
  Citation: `node/agentHostMain.ts:265-282`.
- SDK package resolution via `CodexSdkPackage` / downloader in built products; `createCodexProviderConfiguration` registered at bootstrap.  
  Citations: `node/agentHostMain.ts:195`, `262-268`.

---

## 5. Worktrees, changesets, checkpoints, auto-approval & persistence

### 5.1 Changesets & Git worktrees

- Protocol surface: session/chat changeset catalogues + `invokeChangesetOperation`; URIs via `common/changesetUri.ts` (`buildChangesetUri`, `buildBranchChangesetUri`, `ahp-folder-changeset`).  
  Citations: `common/changesetUri.ts:185-213`, `310`; `common/state/AGENTS.md` “Current changeset surface”.
- Node orchestration: `node/agentHostChangeset*.ts` (service, coordinator, file monitor, operations, subscription, summary, telemetry, state cache).
- Git worktree add/remove/copy uses `@vscode/fs-copyfile` (`cp as copyFile`) inside `agentHostGitService.ts`.  
  Citation: `node/agentHostGitService.ts:9`.
- Diff CPU work runs in a worker thread entry `diffWorkerMain.ts` (`computeDiffCounts`, detailed hunks).  
  Citation: `node/diffWorkerMain.ts:6-36`.
- Pending removals after archive/delete are recorded in `pending_worktree_removals` (migration 18) and executed by `IAgentHostWorktreeCleanupService` — archive/delete never run Git inline.  
  Citations: `node/agentHostWorktreeRemovalDatabase.ts:11-36`; overview in `AGENTS.md` §3b “Worktree clean-up”.

### 5.2 Checkpoints

`AgentHostCheckpointService` captures per-turn Git tree checkpoints when the experiment/setting allows, stores refs on turn rows (`checkpoint_ref` in `session.db`), and skips non-git / disabled cases. Providers may opt into `IAgentChats.awaitsTurnStartCheckpoint` so the host overlaps capture with send preparation.  
Citations: `node/agentHostCheckpointService.ts:40`, `164-165`, `234-276`; `common/agent.ts:1575-1579`; `sessionDatabase.ts` migration v5 adds `checkpoint_ref` (`node/sessionDatabase.ts:136-138`).

### 5.3 Command auto-approval (tree-sitter)

`CommandAutoApprover` loads `@vscode/tree-sitter-wasm` once (`tree-sitter.wasm` + bash/PowerShell grammars), parses compound shell lines into sub-commands, and applies allow/ask rules before implicit defaults. Parse failures and unsafe writes require confirmation. Wired from session permissions / side-effects initialization.  
Citations: `node/commandAutoApprover.ts:6`, `201-271`; `node/sessionPermissions.ts:239`.

### 5.4 SQLite: `agent-host.db` (central orchestrator)

**Path:** `{appSettingsHome}/globalStorage/agent-host.db`  
Citation: `node/agentHostBootstrap.ts:126-128`.

**Migration table** (`node/agentHostDatabase.ts:805-889` plus helpers):

| Version | What it introduces |
|---|---|
| 1 | `sessions`, `metadata` |
| 2 | `sessions.external` |
| 3 | `sessions.registration_source` |
| 4 | `sessions.modified_time` |
| 5 | `sessions_v2`, `session_chat_catalogs`, `session_chats` |
| 6–11 | Pre-release catalog schemas (normalized; new code resumes at 12) |
| 12 | `session_chats.archived` |
| 13 | `session_chats.is_read` |
| 14 | Chat v2 header columns + `chats_v2` (via special-case migrate) |
| 15 | Session state tables (`SESSION_STATE_SCHEMA_SQL`) |
| 16 | (pending worktree removals created with later migrate path; see comments) |
| 17 | `chats_v2.origin_session_uri` |
| 18 | `pending_worktree_removals` |
| 19 | `session_chat_catalogs.projected_revision` |
| 20 | `worktree_co_owners` (+ rebuild removals for `coOwned`) |
| 21 | `scratch_folders` |
| 22 | worktree removal status columns (`last_attempt_state/message`) |

**Exact tables (current schema):**

From early migrations / v5:

- `sessions` (legacy), `metadata`
- `sessions_v2` — citation: `agentHostDatabase.ts:698-712`
- `session_chat_catalogs`, `session_chats` — `715-729`
- `chats_v2` (+ indexes) — `756-791`

From migration 15 (`agentHostSessionStateDatabase.ts:19-65`):

- `session_state`
- `session_state_values`
- `session_folder_state`
- `session_chat_state`
- `chat_row_mirror`

From worktree / scratch migrations:

- `pending_worktree_removals` — `agentHostWorktreeRemovalDatabase.ts:22-36`
- `worktree_co_owners` — `55-63`
- `scratch_folders` — `agentHostScratchFolderDatabase.ts:18-28`

### 5.5 SQLite: per-session `session.db`

**Path:** `{userDataPath}/agentSessionData/{sessionId}/session.db`  
Citations: `common/sessionDataService.ts:16-17`, `625-652`.

**Tables** via `sessionDatabaseMigrations` (`node/sessionDatabase.ts:79-314`):

| Version | Tables / changes |
|---|---|
| 1 | `turns`, `file_edits` |
| 2 | `session_metadata` |
| 3 | recreate `file_edits` (edit_type, nullable blobs) |
| 4 | `turns.event_id` |
| 5 | `turns.checkpoint_ref` |
| 6 | `chat_drafts` |
| 7 | `reviewed_files` |
| 8 | `local_turns` |
| 9 | `turn_usage` |
| 10 | `turn_delegation` |
| 11–12 | `turn_workspace_transition` (+ marker) |
| 13 | converge `turn_delegation` + `catalog_sync_snapshot` |
| 14 | `terminal_outputs` |
| 15 | `local_turns.kind` |
| 16 | `tool_result_resources` |
| 17 | `reasoning_timing` |
| 18 | `assistant_response_parts` |
| 19–20 | fold `turn_completion_references` into turn-scoped `session_metadata` |

Central session state is authoritative in `agent-host.db`; `session.db` holds chat-owned rows and a compatibility mirror for older builds (`AGENTS.md` §3b).

### 5.6 OpenTelemetry

Authoritative contract: `OTEL.md`.

- Settings → env via `buildAgentHostOTelEnv` in the starters; DB span exporter path:  
  **`<userData>/agent-host/otel/agent-host-traces.db`**.  
  Citations: `OTEL.md:23`, `343`, `460-463`.
- Implementation under `node/otel/` (e.g. `agentHostOTelService.ts`) plus SQLite store helpers referenced from `OTEL.md:505`.
- Host also exposes OTLP over AHP (`ahp-otlp://…`) and optional JSONL file export (`agent-host-traces.jsonl`).  
  Citations: `OTEL.md:93`, `channels-otlp/*`.

---

## 6. Diagrams

### 6.1 Agent Host process / transport topology

```mermaid
flowchart TB
  subgraph Desktop["Desktop (Electron)"]
    R1["Renderer window\nLocalAgentHostServiceClient"]
    R2["Other windows"]
    MAIN["Electron main\nElectronAgentHostStarter"]
    UP["UtilityProcess\nagentHostMain"]
    R1 -->|"acquirePort\nvscode:createAgentHostMessageChannel"| MAIN
    R2 -->|"MessagePort per window"| MAIN
    MAIN -->|"UtilityProcess.start\nentryPoint agentHostMain"| UP
    R1 -->|"AHP JSON-RPC\nAgentHostIpcChannels.Protocol"| UP
    R1 -->|"Management IPC\nvscode:restartAgentHost"| MAIN
    MAIN -.->|"restart / willRestart"| R1
  end

  subgraph ExternalLocal["External local clients"]
    CLI["CLI / other same-user processes"]
    META["entries/*.json registry\nLOCAL_ENDPOINT.md"]
    SOCK["Unix socket / named pipe\nWebSocket + tkn"]
    CLI --> META --> SOCK --> UP
  end

  subgraph Server["Remote server"]
    SR["Remote renderer\nAgentHostIpcChannelTransport"]
    SCH["server AgentHostChannel\nagentHostProxy"]
    SM["ServerAgentHostManager"]
    NS["NodeAgentHostStarter\nchild process"]
    AH2["agentHostMain\n(WebSocket ingress)"]
    SR -->|"IPC frames"| SCH
    SCH -->|"AHP over ws"| AH2
    SM --> NS --> AH2
  end

  subgraph Web["Browser workbench"]
    NULL["NullAgentHostService\nno local process"]
  end
```

### 6.2 AHP turn execution, tools/MCP, worktree & checkpoint sequence

```mermaid
sequenceDiagram
  participant UI as Client (AHP)
  participant Proto as ProtocolServerHandler
  participant AS as AgentService / StateManager
  participant Agent as IAgent harness<br/>(Copilot/Claude/Codex)
  participant Perm as SessionPermissions<br/>+ CommandAutoApprover
  participant Git as Git / Changesets<br/>+ CheckpointService
  participant DB as agent-host.db<br/>+ session.db

  UI->>Proto: initialize { protocolVersions }
  Proto-->>UI: InitializeResult (PROTOCOL_VERSION negotiated)
  UI->>Proto: createSession / subscribe(ahp-session:/uuid)
  Proto->>AS: create + restore catalogue
  AS->>DB: sessions_v2 / chats_v2 writes
  AS->>Agent: chats.createChat / materializeChat
  Agent-->>AS: providerData (+ optional backingSession)

  UI->>Proto: dispatch ChatTurnStarted / send path
  AS->>Git: turn-start checkpoint (trees / refs)
  AS->>Agent: chats.sendMessage(chat, prompt, workingDirectories)
  Agent-->>AS: onDidChatProgress (deltas, tool_start, …)

  alt Shell / tool needs approval
    Agent-->>AS: pending_confirmation (shell/write)
    AS->>Perm: evaluate (tree-sitter parse)
    alt auto-approved
      Perm-->>AS: allow
      AS->>Agent: respondToPermission(approved)
    else needs user
      AS-->>UI: ChatToolCallConfirmed / input request
      UI->>AS: confirm / deny
    end
  end

  opt MCP / client tools
    Agent->>Agent: MCP server / client-tool handlers
    Agent-->>UI: mcp:// side-channel notifications (optional)
  end

  opt Worktree isolation
    AS->>Git: add worktree / update workingDirectories
    Git-->>DB: session working dir + pending_worktree_removals later
  end

  Agent-->>AS: turn complete signals
  AS->>Git: capture end checkpoint / changeset fileSet
  AS->>DB: mirror chat rows + central session_state
  AS-->>UI: action envelopes (ChatTurnComplete, Changeset*)
```

---

## 7. Source map

| Area | Paths |
|---|---|
| Process starters | `electron-main/electronAgentHostStarter.ts`, `node/nodeAgentHostStarter.ts` |
| Renderer / web clients | `electron-browser/localAgentHostService.ts`, `browser/nullAgentHostService.ts`, `browser/agentHostProtocolClient.ts`, `browser/agentHostIpcChannelTransport.ts` |
| Entrypoint / DI | `node/agentHostMain.ts`, `node/agentHostBootstrap.ts`, `node/agentHostServices.ts` |
| Protocol | `common/state/protocol/**`, `common/state/sessionProtocol.ts`, `common/state/sessionTransport.ts`, `node/protocolServerHandler.ts`, `node/messagePortProtocolServer.ts`, `node/webSocketTransport.ts` |
| Server glue | `src/vs/server/node/serverAgentHostManager.ts`, `src/vs/server/node/agentHostChannel.ts` |
| Provider seam | `common/agent.ts`, `node/agentHostProviderService.ts`, `node/agentService.ts`, `node/agentHostStateManager.ts` |
| Harnesses | `node/copilot/`, `node/claude/`, `node/codex/`, `test/node/mockAgent.ts` |
| Git / changesets / checkpoints | `node/agentHostGitService.ts`, `node/agentHostChangeset*.ts`, `node/agentHostCheckpointService.ts`, `node/diffWorkerMain.ts`, `common/changesetUri.ts` |
| Permissions | `node/sessionPermissions.ts`, `node/commandAutoApprover.ts` |
| Persistence | `node/agentHostDatabase.ts`, `node/agentHostSessionStateDatabase.ts`, `node/agentHostWorktreeRemovalDatabase.ts`, `node/sessionDatabase.ts`, `common/sessionDataService.ts` |
| OTel | `OTEL.md`, `node/otel/` |
| Local endpoint | `LOCAL_ENDPOINT.md`, `node/localAgentHostMetadata.ts`, `common/agentHostEndpointRegistry.ts` |
| Living multi-chat spec | `AGENTS.md`, `common/state/AGENTS.md` |

---

*Generated from a thorough read of the Vespra Code 1.150.0 tree. Prefer updating citations when re-syncing `scripts/sync-agent-host-protocol.ts` or changing process starters.*
