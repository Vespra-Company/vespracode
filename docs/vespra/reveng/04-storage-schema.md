# 04 — SQLite Persistence Architecture (`state.vscdb`, `agent-host.db` & `session.db`)

> Combined static audit of **`1,365` `IStorageService` call sites** across `src/vs/` (`.reveng-dumps/db/static-storage-keys.json`) and live SQLite inspection of **`16` databases** (`8` `state.vscdb` key-value databases + `8` `agent-host.db` / `session.db` relational databases) generated during the Phase 2–3 desktop runs (`.reveng-dumps/db/storage-cross-reference.json`).

---

## 1. Two-Engine SQLite Persistence Architecture

Vespra Code `1.150.0` uses `@vscode/sqlite3` (`5.1.12-vscode`) across **two completely separate SQLite persistence layers**:

```mermaid
flowchart LR
    subgraph Renderer["Workbench & --agents Renderers"]
        ISS["IStorageService<br/>(1,365 static call sites)"]
        PS["ProjectsService<br/>(Vespra Relay Contexts)"]
        AHC["AgentHostProtocolClient"]
    end

    subgraph Main["Electron Main Process (StorageMainService)"]
        DB_SH[("~/.vespra-shared/sharedStorage/state.vscdb<br/>StorageScope.APPLICATION_SHARED (45 sites)")]
        DB_APP[("~/.config/Vespra/User/globalStorage/state.vscdb<br/>StorageScope.APPLICATION (499 sites)")]
        DB_PROF[(".../User/profiles/builtin/agents/globalStorage/state.vscdb<br/>StorageScope.PROFILE (523 sites)")]
        DB_WS[(".../User/workspaceStorage/<hash>/state.vscdb<br/>StorageScope.WORKSPACE (289 sites)")]
    end

    subgraph AH["Agent Host UtilityProcess (node/)"]
        DB_AH[(".../User/globalStorage/agent-host.db<br/>14 Relational Tables (Migration v22)")]
        DB_SESS[(".../agentSessionData/<id>/session.db<br/>14 Relational Tables (Migration v20)")]
        DB_OTEL[(".../agent-host/otel/agent-host-traces.db<br/>OTel Spans (opt-in)")]
    end

    subgraph Repo["Workspace Companion Files (Git-Shareable)"]
        VESPRA[(".vespra/project.json<br/>.vespra/INSTRUCTIONS.md<br/>.vespra/knowledge/*")]
    end

    PS --> ISS
    PS <-->|"IFileService / ITextFileService"| VESPRA
    ISS <-- "IPC channel: storage" --> DB_SH & DB_APP & DB_PROF & DB_WS
    AHC <-- "AHP v1.2.0 JSON-RPC" --> DB_AH & DB_SESS & DB_OTEL
```

---

## 2. `state.vscdb` Key-Value Databases (`ItemTable`)

Every `state.vscdb` file is managed by `SQLiteStorageDatabase` (`src/vs/base/parts/storage/node/storage.ts`) with a single key-value table:

```sql
CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);
```

### 2.1 Static `IStorageService` Call Distribution (`1,365` Call Sites in `src/vs/`)

| Scope / Target | Static Call Sites | Backing `state.vscdb` File | Semantic Purpose |
|---|---:|---|---|
| `StorageScope.PROFILE` | **523** | Default profile shares `User/globalStorage/state.vscdb`; named/built-in profiles (like **`--agents`**!) write to `User/profiles/builtin/agents/globalStorage/state.vscdb` | Theme cache (`colorThemeData`), UI mementos, pinned viewlets, **Vespra Projects (`sessions.projects.relayContexts`)** |
| `StorageScope.APPLICATION` | **499** | `User/globalStorage/state.vscdb` | Cross-profile machine state (`storage.serviceMachineId`, `welcomeOnboarding.state`, `extensionsIdentifiers/disabled`, `secret://` fallback) |
| `StorageScope.WORKSPACE` | **289** | `User/workspaceStorage/<id>/state.vscdb` (`-1360fafe` for `agent-sessions.code-workspace`) | Open editors, panel sizes, explorer tree expansion, per-workspace chat/terminal history |
| `StorageScope.APPLICATION_SHARED` | **45** | `~/.vespra-shared/sharedStorage/state.vscdb` (`--shared-data-dir` in isolated dev launches) | Cross-edition shared secrets on Windows (`CROSS_APP_SHARED_SECRET_KEYS`, `secrets.ts`), fallback-chained to `APPLICATION` |
| `StorageTarget.MACHINE` (on `store`) | **396** | Tracked in `__$__targetStorageMarker` JSON map (`value: 1`) | Device-local state excluded from Settings Sync |
| `StorageTarget.USER` (on `store`) | **239** | Tracked in `__$__targetStorageMarker` JSON map (`value: 0`) | Roaming user state eligible for Settings Sync / profile export |

### 2.2 High-Signal Live Keys Verified in `state.vscdb` (`104` Unique Keys Across `8` Live DBs)

| Persisted Key | Live DB(s) | Bytes | Owning Service & Source Citation | Value / Architectural Role |
|---|---|---:|---|---|
| **`sessions.projects.relayContexts`** | `agents` (`profiles/builtin/agents/globalStorage/state.vscdb`) | `365` | **`ProjectsService`** (`src/vs/workbench/contrib/sessions/browser/projectsService.ts:362, 409`) | **Vespra Fork (`StorageScope.PROFILE`, `StorageTarget.USER`)**: `{ projects: [{ id, name, createdAt, workspaceUris, knowledgeUris, instructionsUri, mcpServerIds }], membership, activeProjectId }` |
| `colorThemeData` | `workbench` & `agents` (`globalStorage` + `agents` profile) | `11,195` | `WorkbenchThemeService` (`workbenchThemeService.ts`) | Cached **`Vespra Relay Dark`** token & workbench colors for instant zero-flicker first paint |
| `iconThemeData` | `workbench` & `agents` | `77,738` | `WorkbenchThemeService` | Cached **`Vespra Relay Files`** (`vespra.theme-vespra-relay-vespra-relay-files`) CSS rules |
| `productIconThemeData` | `workbench` & `agents` | `48,102` | `WorkbenchThemeService` | Cached **`Vespra Relay Product`** (`vespra-relay-product`) icon font metadata |
| `__$__targetStorageMarker` | All `state.vscdb` files | `908`–`1,372` | `AbstractStorageService` (`src/vs/platform/storage/common/storage.ts`) | Maps every stored key -> `0` (`USER`) or `1` (`MACHINE`) |
| `agentSessions.newSession.welcomePhraseIndex` | `agents` profile | `1` | `NewChatWidget` / `welcomePhrases.ts` | Cycles Vespra Agents welcome subtitle phrases |
| `sessions.quickChat.lastUsedSessionType` | `agents` profile | `10` | `SessionsManagementService` | Last selected agent backend (`copilotcli`, `claude`, `codex`) |
| `workbench.agentsession.panel.pinnedPanels` | `agents` profile | `313` | `PaneCompositePart` (`sessions`) | Pinned panels in `--agents` (`output`, `chatDebugContainer`, `terminal`) |
| `encryption.migratedToGnomeLibsecret` | `workbench` `globalStorage` | `4` | `EncryptionMainService` (`encryptionMainService.ts`) | Linux keyring migration marker (kept inert under Vespra's `--password-store=basic` default) |
| `extensionsIdentifiers/disabled` | `workbench` `globalStorage` | `30` | `DisabledExtensionsStorage` (`extensionsStorage.ts`) | Disabled extension IDs |
| `chat.setupContext` | `workbench` & `agents` | `96`–`129` | `ChatEntitlementService` (`chatEntitlementService.ts`) | Copilot entitlement & setup state |
| `releaseNotes/lastVersion` | `workbench` `globalStorage` | `7` | `ReleaseNotesContribution` | `"1.150.0"` |
| `storage.serviceMachineId` | `workbench` `globalStorage` | `36` | `machineId.ts` | Local UUID (`removeTelemetryMachineId: true` in `product.json` prevents outbound telemetry attachment) |

---

## 3. Vespra Projects (`Relay Contexts`) Dual-Store Contract

Vespra Projects intentionally splits state between **profile SQLite** (cross-workspace index & session membership) and **workspace `.vespra/` files** (repo-portable context that will map 1:1 to Vespra Gateway `/profile`):

1. **Profile SQLite (`sessions.projects.relayContexts` in `User/profiles/builtin/agents/globalStorage/state.vscdb`)**:
   - Owned by `ProjectsService` (`src/vs/workbench/contrib/sessions/browser/projectsService.ts`).
   - Important operational rule: because `--agents` runs under the built-in `agents` profile (`profiles/builtin/agents`), `StorageScope.PROFILE` resolves to `profiles/builtin/agents/globalStorage/state.vscdb`, **not** `User/globalStorage/state.vscdb`.
2. **Workspace Companion Files (`<workspace>/.vespra/`)**:
   - `.vespra/project.json`: Mirrored whenever a project has a local `file://` workspace URI.
   - `.vespra/INSTRUCTIONS.md`: Loaded and prepended on prompt send (`projectContext.ts` -> `newChatWidget.ts`), falling back to `<workspace>/AGENTS.md`.
   - `.vespra/knowledge/*`: Up to `8` files attached automatically per prompt send.

---

## 4. Agent Host Relational SQLite Schemas (`agent-host.db` & `session.db`)

Unlike `state.vscdb`'s schemaless `ItemTable`, the Agent Host maintains **28 normalized relational tables** across two database tiers (`src/vs/platform/agentHost/node/agentHostDatabase.ts`):

### 4.1 Central Orchestrator Catalog: `User/globalStorage/agent-host.db` (`14` Tables, Schema v22)

| Table Name | Primary Key | Role in Agent Host |
|---|---|---|
| `metadata` | `(key)` | Schema version (`22`), migration markers, attachment-copy progress (`chatAttachmentCopy:<chat>`) |
| `sessions` | `(session_uri)` | Legacy v1 session index mirror (`provider`, `start_time`, `external`, `registration_source`) |
| `sessions_v2` | `(session_uri)` | Authoritative session registry (`ahp-session:/<uuid>`, `payload`, `is_chat_backing`, `verified`) |
| `session_chat_catalogs` | `(session_uri)` | Multi-chat catalog header (`authority_version` 1\|2, `default_chat_uri`, `revision`) |
| `session_chats` | `(session_uri, chat_uri)` | Legacy-compatible ordered peer-chat projection |
| `chats_v2` | `(chat_uri)` | Normalized multi-chat authority (`owner_session_uri`, `origin_session_uri`, `chat_order`, `provider_data`, `working_directories`, `tombstoned`) |
| `session_state` | `(session_uri)` | Revision watermarks for central session state & older-build reconciliation |
| `session_state_values` | `(session_uri, key)` | Key-value session flags (`configValues`, `isArchived`, `customizationEnablement`, `sessionArtifacts`) |
| `session_chat_state` | `(session_uri, chat_uri)` | Fast list-view chat summaries (`title`, `title_source`, `is_read`, `changes_summary`) |
| `session_folder_state` | `(session_uri, folder_key, kind)` | Per-folder `git`, `github`, and `baseBranch` metadata |
| `chat_row_mirror` | `(session_uri, chat_uri, kind)` | Merge bases for `draft` and `localTurns` older-build compatibility |
| `pending_worktree_removals` | `(kind, owner)` | Async git worktree cleanup queue (`commit`, `synced`, `delete` modes) |
| `worktree_co_owners` | `(worktree_path, session_uri)` | Refcounting shared worktrees across peer/forked sessions |
| `scratch_folders` | `(folder)` | Ephemeral workspaceless agent scratch directories |

### 4.2 Per-Session / Per-Chat Transcript Store: `agentSessionData/<id>/session.db` (`14` Tables, Schema v20)

Verified from live `user-data/agentSessionData/*/session.db`:
- `session_metadata`: Per-chat config (`agentHost.chatConfigValues`), provider backing markers, checkpoints.
- `turns`, `local_turns`, `assistant_response_parts`, `reasoning_timing`, `turn_usage`, `turn_delegation`, `turn_workspace_transition`: Full structured conversation turns, model token accounting, subagent delegation links, and streaming parts.
- `chat_drafts`: Unsent composer text & attachments.
- `file_edits`, `reviewed_files`: Changeset diffs and user review state.
- `terminal_outputs`, `tool_result_resources`: Captured shell outputs and large tool blobs served over `resourceRead`.
