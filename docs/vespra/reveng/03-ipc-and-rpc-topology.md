# 03 — Cross-Process IPC, Extension Host RPC & Agent Host Protocol (AHP) Topology

> Synthesized from **407 static IPC/RPC/AHP AST entries** (`.reveng-dumps/static/electron-ipc-triage.json`), **hexvero@0.12.0** static bundle audit (`61` literal `vscode:*` channels + `12` `contextBridge` globals), and **13,189 live wire frames** captured across `electron-ipc.ndjson` (`8,037`), `exthost-rpc.ndjson` (`4,288`), and `agenthost-ahp.ndjson` (`864`).

---

## 1. Multi-Process Wire Topology (Vespra Code 1.150.0)

Vespra Code separates state and fault domains across **three distinct wire protocols** spanning **7+ OS processes**:

```mermaid
flowchart TB
    subgraph Main["1. Electron Main Process (electron-main)"]
        VIPC["validatedIpcMain<br/>(61 vscode:* channels)"]
        IPCS["Main IPCServer<br/>(localFilesystem, storage, nativeHost,<br/>workspaces, encryption, policy, update)"]
        Starter["ElectronAgentHostStarter"]
    end

    subgraph Renderers["2 & 3. Sandboxed Renderers (contextBridge: window.vscode)"]
        WB["Editor Workbench<br/>(workbench-dev.html)"]
        AW["Vespra Agents Window<br/>(sessions-dev.html)"]
    end

    subgraph Shared["4. Shared Process (UtilityProcess)"]
        SP["UtilityProcessServer<br/>(extensionGallery -> OpenVSX,<br/>extensions, mcpManagement,<br/>remoteTunnel, userDataSync)"]
    end

    subgraph ExtHost["5. Extension Host (UtilityProcess / WebWorker)"]
        EH["RPCProtocol Binary/JSON Framing<br/>MainContext <-> ExtHostContext ($methods)"]
    end

    subgraph AgentHost["6. Agent Host (UtilityProcess / Server / Socket)"]
        AH["ProtocolServerHandler<br/>AHP v1.2.0 JSON-RPC 2.0<br/>(Copilot / Claude / Codex / BYOK)"]
    end

    subgraph NativeUtils["7+. Native I/O UtilityProcesses"]
        PTY["ptyHost (node-pty)<br/>localPty / ptyHostWindow"]
        FW["fileWatcher (@parcel/watcher)<br/>watcher channel"]
    end

    WB & AW <-- "Protocol A: VS Code Binary VQL IPC\n(ipcRenderer <-> validatedIpcMain)" --> IPCS
    WB & AW <-- "Protocol A over MessagePort\n(vscode:createSharedProcessMessageChannel)" --> SP
    WB & AW <-- "Protocol A over MessagePort / IPC" --> PTY
    WB & AW <-- "Protocol A over UtilityProcess" --> FW
    WB & AW <-- "Protocol B: RPCProtocol ($methods)\n(MessagePort / Socket)" --> EH
    WB & AW <-- "Protocol C: AHP v1.2.0 JSON-RPC 2.0\n(agentHostProtocol MessagePort / WS)" --> AH
    Starter -- "spawns + heartbeats + Management IPC" --> AH
```

---

## 2. Protocol A — VS Code Channel IPC (`src/vs/base/parts/ipc/common/ipc.ts`)

### 2.1 Wire Framing

`ChannelClient` and `ChannelServer` (`ipc.ts:242-325`) use a compact binary envelope over `Electron.ipcMain`/`ipcRenderer`, `MessagePort`, Unix domain sockets, or WebSockets:
- Header & body values are prefixed with a 1-byte `DataType` tag (`Undefined=0`, `String=1`, `Buffer=2`, `VSBuffer=3`, `Array=4`, `Object=5`, `Int=6`) and 7-bit variable-quantity length (`writeInt32VQL`).
- Request header tuple: `[RequestType (Promise=100 | EventListen=102), requestId, channelName, methodName]`.
- `ProxyChannel.fromService` / `ProxyChannel.toService` (`91` static proxy bridges in `electron-ipc-triage.json`) reflectively turns any `IFooService` (`camelCase` async methods + `onDid*` `Event<T>` properties) into an `IServerChannel` without handwritten marshalling boilerplate.

### 2.2 Preload Security Boundary (`contextBridge`)

Static AST + `hexvero` confirmed exact preload exposure across the entire codebase:
1. **`window.vscode`** (`src/vs/base/parts/sandbox/electron-browser/preload.ts:252`): `ipcRenderer` (restricted to channels prefixed with `vscode:`), `ipcMessagePort` (`acquire`), `webFrame`, `webUtils`, `process` (sandboxed `platform`, `arch`, `env`, `versions`, `cwd`), `context` (`configuration()`, `resolveConfiguration()`).
2. **`window.vscode`** (auxiliary windows, `preload-aux.ts`): minimal subset for detached floating editor/canvas windows.
3. **`window.browserViewAPI`** (`src/vs/platform/browserView/electron-browser/preload-browserView.ts:177`): integrated browser element/selection inspection bridge.

### 2.3 Live Captured IPC Traffic (`8,037` Frames in `.reveng-dumps/ipc/electron-ipc.ndjson`)

| Rank | Channel | Live Frames | Owning Process | Top Methods Observed Live |
|---:|---|---:|---|---|
| 1 | `localFilesystem` | **4,480** | `electron-main` | `stat` (`3,029`), `readFile` (`1,059`), `readdir` (`298`), `writeFile` (`39`), `watch` (`30`), `mkdir` (`12`) |
| 2 | `logger` | **1,742** | `electron-main` / `sharedProcess` | `log` (`1,553`), `registerLogger` (`98`), `createLogger` (`56`) |
| 3 | `agentHostProtocol` | **873** | `agentHost` (`UtilityProcess`) | `send` (`864` AHP JSON-RPC envelopes tunnelled over `MessagePortProtocolServer`) |
| 4 | `nativeHost` | **169** | `electron-main` | `getActiveWindowId` (`18`), `updateWindowControls` (`15`), `onDidOpenMainWindow` (`12`) |
| 5 | `localPty` / `ptyHost` / `ptyHostWindow` | **172** | `ptyHost` (`UtilityProcess`) | `acceptPtyHostResolvedVariables` (`77`), `getDefaultSystemShell` (`35`) |
| 6 | `storage` | **128** | `electron-main` (`StorageMainService`) | `updateItems` (`76`), `getItems` (`24`), `onDidChangeStorage` (`21`) |
| 7 | `extensions` / `extensionTipsService` | **71** | `sharedProcess` | `getInstalled` (`29`), `getExtensionsControlManifest` (`22` -> OpenVSX) |
| 8 | `workspaces` | **58** | `electron-main` | `getRecentlyOpened` (`55`) |
| 9 | `remoteTunnel` | **46** | `sharedProcess` | `getTunnelStatus` (`11`), `getMode` (`10`) |
| 10 | `watcher` | **36** | `fileWatcher` (`UtilityProcess`) | `watch` (`24`) |
| 11 | `agentHostLogger` / `agentHostManagement` | **45** | `agentHost` | Out-of-band logger & management control plane (`getInspectInfo`, connection count) |
| 12 | `mcpManagement` | **21** | `sharedProcess` | Installed MCP server configuration & discovery |
| 13 | `policy` / `*ManagedSettings` | **42** | `electron-main` | Enterprise/OS policy & managed settings watchers |
| 14 | `userDataProfiles` / `userDataSync` | **36** | `electron-main` / `sharedProcess` | Profile enumeration (`builtin/agents`) & sync status |
| 15 | `encryption` | **6** | `electron-main` | `safeStorage` / `--password-store=basic` secret encryption |

---

## 3. Protocol B — Extension Host `RPCProtocol` (`src/vs/workbench/services/extensions/common/rpcProtocol.ts`)

### 3.1 Wire Framing & Proxy Model

Unlike `ProxyChannel`, the Renderer <-> Extension Host boundary uses `RPCProtocol` (`157` static `createProxyIdentifier` actors in `src/vs/workbench/api/common/extHost.protocol.ts`):
- Binary header: `1-byte MessageType` (`RequestJSONArgs=1`, `RequestMixedArgs=3`, `Acknowledged=5`, `Cancel=6`, `ReplyOKEmpty=7`, `ReplyOKJSON=9`, `ReplyOKJSONWithBuffers=10`, `ReplyErrError=11`) + `4-byte big-endian reqId` + `1-byte numeric rpcId`.
- Binary `VSBuffer` payloads travel out-of-line alongside JSON via `SerializableObjectWithBuffers` (`$$ref$$` markers) so file contents, notebook outputs, and LSP payloads avoid Base64 bloat.
- Responsiveness watchdog (`RPCProtocol.UNRESPONSIVE_TIME = 3s`) tracks unacknowledged `reqId`s without false-firing when idle.

### 3.2 Live Captured Extension Host Traffic (`4,288` `$` Calls in `.reveng-dumps/ipc/exthost-rpc.ndjson`)

- **Direction split**: **`2,478` `MainThread -> ExtHost`** calls vs **`1,810` `ExtHost -> MainThread`** calls.
- **Top Live RPC Methods**:
  1. `ExtHostAuthentication.$getSessions` (`1,641` calls — signed-out auth checks across chat/GitHub/Microsoft providers)
  2. `MainThreadCommands.$registerCommand` (`832` calls — extensions registering commands into Workbench/Agents `CommandsRegistry`)
  3. `ExtHostFileSystemEventService.$onFileEvent` (`473` calls — workspace file events fanned out to extensions)
  4. `MainThreadTextEditors.$registerTextEditorDecorationType` / `$removeTextEditorDecorationType` (`245` calls)
  5. `MainThreadCommands.$executeCommand` (`67`) & `$fireCommandActivationEvent` (`66`)
  6. `MainThreadTelemetry.$publicLog2` (`52` — extensions forwarding telemetry to MainThread, where Vespra's `enableTelemetry: false` drops it at the sink!)
  7. `MainThreadLanguageFeatures.$registerCompletionsProvider` (`51`) & `ExtHostLanguageFeatures.$provideCodeActions` (`19`)
  8. `MainThreadStorage.$initializeExtensionStorage` (`50`) & `MainThreadSecretState.$getPassword` (`23`)
  9. `ExtHostChatAgents.$onDidChange{SlashCommands,Skills,CustomAgents,Instructions}` (`60` calls combined)

---

## 4. Protocol C — Agent Host Protocol (`AHP v1.2.0` JSON-RPC 2.0)

### 4.1 Wire Framing & Versioning (`src/vs/platform/agentHost/`)

- **Version**: `PROTOCOL_VERSION = '1.2.0'`, backward-compatible with `SUPPORTED_PROTOCOL_VERSIONS = ['1.0.0', '0.9.0']` (`src/vs/platform/agentHost/common/state/protocol/version/registry.ts`). Note: `docs/vespra/ARCHITECTURE_BLUEPRINT.md` previously listed `1.1.0` from `1.143.0`.
- **Transports**:
  1. **Desktop Renderer <-> UtilityProcess**: JSON-RPC 2.0 frames carried over `MessagePortProtocolServer` (`AgentHostIpcChannels.Protocol = 'agentHostProtocol'`).
  2. **External Local CLI / Tools**: WebSocket over Unix domain socket (`<userDataDir>/.../*.sock`) advertised via `LOCAL_ENDPOINT.md` metadata with connection-token authentication.
  3. **Remote Server (`vscode-reh`)**: Bridged through `AgentHostChannel` (`agentHostProxy` on the Management WebSocket) by `ServerAgentHostManager`.

### 4.2 Live Captured AHP Traffic (`864` Frames in `.reveng-dumps/ipc/agenthost-ahp.ndjson`)

| AHP JSON-RPC Method | Count | Purpose Observed During Live `--agents` & Workbench Runs |
|---|---:|---|
| `dispatchAction` | **308** | Redux-style state synchronization actions (`root/*`, `session/*`, `chat/*` config & state updates) |
| `vscode/listPluginInstallations` | **156** | Extension RPC querying installed agent plugins |
| `vscode/listPluginMarketplaces` | **146** | Extension RPC querying configured plugin marketplaces |
| `vscode/listCustomizationInstallations` | **146** | Extension RPC enumerating skills, instructions, and MCP customizations (`Customizations 63` in sidebar!) |
| *(JSON-RPC responses, `method: null`)* | **65** | Request completion responses (`initialize`, `listSessions`, `subscribe`, etc.) |
| `channel/credit` | **9** | Backpressure flow-control credit grants on subscribed state channels |
| `subscribe` | **7** | Subscribing renderer projections to `root`, `session`, and `otlp` channels |
| `ping` | **7** | Stateless `ProtocolLivenessMonitor` heartbeat |
| `listSessions` | **6** | Reading `sessions_v2` catalog from `agent-host.db` |
| `initialize` | **3** | AHP v1.2.0 capability negotiation handshake (`vscode.ahpSessionUris`, `vscode.ahpChatUris`) |
| `setClientManagedSettingsPermissions` / `resolveSessionConfig` / `createSession` | **9** | Initial default draft session provisioning & policy sync |
| `resourceRead` / `resourceResolve` | **2** | Reading host-side customization/session resources |

---

## 5. `hexvero@0.12.0` Static Security Triage Summary (`.reveng-dumps/static/hexvero-audit-out.json`)

Running `hexvero audit out` surfaced `44` Electronegativity-class static observations, all of which map to intentional VS Code architecture patterns worth knowing when modifying `electron-main`:
1. **`shell.openExternal(url)` (`nativeHostMainService.ts:607`)**: Guarded upstream by `IOpenerService` + `linkProtectionTrustedDomains` (`https://open-vsx.org` in `product.json:266`) + untrusted domain confirmation dialog.
2. **Conditional `--no-sandbox` / `--disable-gpu-sandbox` (`src/mainImpl.ts:31-34`)**: Triggered only when the user explicitly passes `--no-sandbox` on the CLI.
3. **Custom `setCertificateVerifyProc` (`browserSessionTrust.ts:26`)**: Scoped to the isolated integrated `BrowserView` session, not main renderer network requests.
4. **`ipcMain` validation**: Enforced at compile time by `build/checker/layersChecker.ts:93-98`, which bans raw `ipcMain` imports and mandates `validatedIpcMain` (`senderFrame` origin check for `vscode-file://`).
