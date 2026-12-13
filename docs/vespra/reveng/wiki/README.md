# Vespra Code 1.150.0 — Architectural Deep-Dive Wiki

> Citation-backed (`file:line`) subsystem reference across all 7 vertical layers (`base`, `platform`, `editor`, `workbench`, `sessions`, `code`, `server`), the out-of-process `agentHost` runtime, and `extensions/` + OpenVSX.

## Chapters

| Chapter | Scope | Key Highlights |
|---|---|---|
| [01-base.md](01-base.md) | `src/vs/base/` | `Disposable` lifecycle, `Event`/`Emitter`, fine-grained `IObservable`, `CancellationToken`, `URI`, `parts/ipc`, `parts/sandbox` preloads, `parts/storage` SQLite wrapper, custom DOM UI widget library |
| [02-platform.md](02-platform.md) | `src/vs/platform/` | `createDecorator` & `InstantiationService` DI graph, `Commands`/`Menu`/`Keybindings`/`Configuration` registries, `IStorageService` scopes, `IFileService`, built-in `agents` profile, Linux `--password-store=basic` secrets, telemetry kill-switch |
| [03-editor.md](03-editor.md) | `src/vs/editor/` | Monaco standalone boundary, `PieceTreeTextBuffer` & `TextModel`, `NativeEditContext` (why automation must paste), TextMate + Tree-sitter, `DiffEditorWidget` & `diffWorkerMain`, `ILanguageFeaturesService`, Web Workers |
| [04-workbench.md](04-workbench.md) | `src/vs/workbench/` | Desktop/Web entrypoints, `Workbench.startup()` & `LifecyclePhase` 1-4, Layout `Parts` (including `CHAT_PART` / `SESSIONS_PART`), core workbench services, 107 `contrib/*` folders (`chat`, `mcp`, `terminal`, `scm`, `files`) |
| [05-sessions-and-projects.md](05-sessions-and-projects.md) | `src/vs/sessions/` + `workbench/contrib/sessions/` | Two-tier Agents Window architecture, `--agents` default startup, Vespra first-paint branding, provider stack, and full **Vespra Projects (Relay Contexts)** deconstruction (`IProjectsService`, `sessions.projects.relayContexts`, `.vespra/*`) |
| [06-agent-host.md](06-agent-host.md) | `src/vs/platform/agentHost/` | Electron `UtilityProcess` & server transports, **AHP v1.2.0** JSON-RPC channels, `ahp-session:/<uuid>`, `IAgent` harnesses (Copilot SDK, Claude Agent SDK, Codex, BYOK, `MockAgent`), git worktrees/changesets/checkpoints, `agent-host.db` & `session.db` |
| [07-code-and-shared-process.md](07-code-and-shared-process.md) | `src/vs/code/`, `src/main*.ts`, Utility Processes | Boot sequence (`scripts/code.sh` -> `mainImpl.ts` -> `CodeMain` -> `CodeApplication`), single-instance lock, `vespra://`, `ValidatedIpcMain`, CLI, `sharedProcess` `UtilityProcess` + `MessagePort`, `ptyHost` (`node-pty`), `fileWatcher` (`@parcel/watcher`) |
| [08-server.md](08-server.md) | `src/vs/server/` & `platform/remote/` | `code-server.sh` -> `remoteExtensionHostAgentServer`, HTTP/WebSocket multiplexer, connection tokens, Management vs ExtensionHost channels, `agentHostProxy`, and **Detached Frontend Seams** |
| [09-extensions-and-openvsx.md](09-extensions-and-openvsx.md) | `workbench/api/`, `extensions/`, `extensionManagement/` | `NativeLocalProcessExtensionHost`, binary-framed `RPCProtocol`, `MainContext`/`ExtHostContext` `$methods`, 192 proposed APIs, `extensions/copilot`, `extensions/theme-vespra-relay`, and OpenVSX `.vsix` install pipeline |
