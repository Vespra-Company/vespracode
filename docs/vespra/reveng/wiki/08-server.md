# 08 — Remote Server & Platform Remote

> Citation-backed architectural reference for Vespra Code `1.150.0` (`package.json#version`).
> Scope: `src/vs/server/`, `src/vs/platform/remote/`, plus the Agent Host seams the remote server exposes.
> Every architectural claim cites verified `file:line` ranges. When code and this page disagree, the code wins.

---

## Table of contents

1. [System role](#1-system-role)
2. [Server bootstrap](#2-server-bootstrap)
3. [HTTP & WebSocket core](#3-http--websocket-core)
4. [Management IPC channel catalog](#4-management-ipc-channel-catalog)
5. [Remote Extension Host](#5-remote-extension-host)
6. [Remote Agent Host (AHP)](#6-remote-agent-host-ahp)
7. [Detached frontend seam analysis](#7-detached-frontend-seam-analysis)
8. [Platform remote client stack](#8-platform-remote-client-stack)
9. [Diagrams](#9-diagrams)
10. [Source index](#10-source-index)

---

## 1. System role

The remote server is a long-lived Node process that:

1. Binds an HTTP listener and upgrades selected connections to WebSockets (`src/server-main.ts:100–120`).
2. Multiplexes those WebSockets into **Management**, **ExtensionHost**, and **Tunnel** connection types (`src/vs/platform/remote/common/remoteAgentConnection.ts:26–30`, `src/vs/server/node/remoteExtensionHostAgentServer.ts:409–517`).
3. Hosts a VS Code IPC router (`SocketServer`) that exposes remote filesystem, terminal, extensions, telemetry, and **Agent Host Protocol (AHP) proxy** channels to connected renderers (`src/vs/server/node/serverServices.ts:114–438`).
4. Optionally serves the browser workbench HTML/static assets (`src/vs/server/node/webClientServer.ts:165–216`).
5. Spawns or discovers a local Agent Host process and bridges AHP JSON frames onto the Management IPC pipe (`src/vs/server/node/serverServices.ts:253–390`, `src/vs/server/node/agentHostChannel.ts:6–13`).

Product identity for the server data directory is `.vespra-server` (`product.json:15`).

---

## 2. Server bootstrap

### 2.1 Dev launcher → entrypoint

| Layer | Path | Role |
|---|---|---|
| Shell wrapper | `scripts/code-server.sh` | Ensures Node via `build/lib/node.ts`, sets `VSCODE_DEV=1`, invokes `scripts/code-server.js` (`scripts/code-server.sh:10–31`). |
| Node launcher | `scripts/code-server.js` | Spawns `out/server-main.js`, defaults `VSCODE_SERVER_PORT=9888`, watches stdout for `Web UI available at …` (`scripts/code-server.js:31–54`). |
| Process entry | `src/server-main.ts` | Creates the Node `http.Server`, lazy-loads `server.main`, routes `request` / `upgrade` / `error` to `IServerAPI` (`src/server-main.ts:100–120`, `359–362`). |
| Standalone CLI entry | `src/server-cli.ts` | Bootstraps ESM and loads `server.cli` for remote-terminal / WSL CLI use (`src/server-cli.ts:27–30`). |

`src/server-main.ts` decides CLI vs server mode from argv (`--help`, `--version`, extension install/list flags without `--start-server`) (`src/server-main.ts:41–44`, `57–63`). Agent-host certificate CLI (`--agent-host-ca`) is a third path (`src/server-main.ts:48–56`).

Default listen port when `--port` is omitted is `8000` (`src/server-main.ts:321`). Host defaults to `localhost` unless `compatibility=1.63` (`src/server-main.ts:122`).

### 2.2 `server.main` — data directories & exports

`src/vs/server/node/server.main.ts` parses argv with `serverOptions`, then materializes the remote data tree:

```41:59:src/vs/server/node/server.main.ts
const REMOTE_DATA_FOLDER = args['server-data-dir'] || process.env['VSCODE_AGENT_FOLDER'] || join(os.homedir(), product.serverDataFolderName || '.vscode-remote');
const USER_DATA_PATH = args['user-data-dir'] || join(REMOTE_DATA_FOLDER, 'data');
const APP_SETTINGS_HOME = join(USER_DATA_PATH, 'User');
const GLOBAL_STORAGE_HOME = join(APP_SETTINGS_HOME, 'globalStorage');
const LOCAL_HISTORY_HOME = join(APP_SETTINGS_HOME, 'History');
const MACHINE_SETTINGS_HOME = join(USER_DATA_PATH, 'Machine');
args['user-data-dir'] = USER_DATA_PATH;
// ...
args['extensions-dir'] = args['extensions-dir'] || join(REMOTE_DATA_FOLDER, 'extensions');

[REMOTE_DATA_FOLDER, args['extensions-dir'], USER_DATA_PATH, APP_SETTINGS_HOME, MACHINE_SETTINGS_HOME, GLOBAL_STORAGE_HOME, LOCAL_HISTORY_HOME].forEach(f => {
	try {
		if (!fs.existsSync(f)) {
			fs.mkdirSync(f, { mode: 0o700, recursive: true });
		}
	} catch (err) { console.error(err); }
});
```

For Vespra, `product.serverDataFolderName` is `.vespra-server` (`product.json:15`), so the default tree is:

```
~/.vespra-server/
  data/
    User/            # settings, globalStorage, History
    Machine/         # machine settings
    token            # persisted connection token (see §3.2)
  extensions/
```

Exports consumed by `server-main.ts`:

- `spawnCli()` → `remoteExtensionHostAgentCli.run` (`src/vs/server/node/server.main.ts:64–66`).
- `createServer(address)` → `doCreateServer(address, args, REMOTE_DATA_FOLDER)` (`src/vs/server/node/server.main.ts:71–73`).

`VSCODE_AGENT_HOST_BRIDGE_CONNECTION_TOKEN` is deleted from the environment so child processes do not inherit a stale bridge token (`src/vs/server/node/server.main.ts:38–39`).

### 2.3 `server.cli` — remote terminal / WSL CLI

`src/vs/server/node/server.cli.ts` is a **client** of an already-running workbench, not the HTTP server itself:

- Requires `VSCODE_IPC_HOOK_CLI` (pipe to integrated terminal) or `VSCODE_CLIENT_COMMAND` (WSL → Windows desktop) (`src/vs/server/node/server.cli.ts:87–97`).
- Rejects the `agent` subcommand on the remote CLI (`src/vs/server/node/server.cli.ts:99–103`).
- Pipe mode POSTs JSON `PipeCommand`s over a Unix socket (`src/vs/server/node/server.cli.ts:422–475`).

### 2.4 `createServer` → `setupServerServices`

`createServer` in `remoteExtensionHostAgentServer.ts`:

1. Resolves the connection token (`src/vs/server/node/remoteExtensionHostAgentServer.ts:614–618`).
2. Calls `setupServerServices(connectionToken, args, REMOTE_DATA_FOLDER, disposables)` (`src/vs/server/node/remoteExtensionHostAgentServer.ts:652–653`).
3. Detects web workbench bits (`vs/code/browser/workbench/workbench.html`) and prints `Web UI available at …` (`src/vs/server/node/remoteExtensionHostAgentServer.ts:728–734`).
4. Instantiates `RemoteExtensionHostAgentServer` and returns it as `IServerAPI` (`src/vs/server/node/remoteExtensionHostAgentServer.ts:736`, `593–610`).

`setupServerServices` builds the DI `ServiceCollection` + `InstantiationService`, creates the `SocketServer<RemoteAgentConnectionContext>`, and registers all Management channels (see §4) (`src/vs/server/node/serverServices.ts:114–438`).

`SocketServer` is a thin `IPCServer` subclass that exposes `acceptConnection(protocol, onDidClientDisconnect)` for Management WebSocket handshakes (`src/vs/server/node/serverServices.ts:450–463`).

---

## 3. HTTP & WebSocket core

### 3.1 HTTP endpoints (`RemoteExtensionHostAgentServer.handleRequest`)

Only `GET` is accepted (`src/vs/server/node/remoteExtensionHostAgentServer.ts:116–119`). Pathnames are stripped of optional `server-base-path` and `/{quality}-{commit}` product segment (`src/vs/server/node/remoteExtensionHostAgentServer.ts:135–142`, `src/vs/base/common/network.ts:274–276`).

| Path | Auth | Behavior | Citation |
|---|---|---|---|
| `/version` | **No** token check | Returns `product.commit` as plain text | `remoteExtensionHostAgentServer.ts:145–148` |
| `/delay-shutdown` | **No** token check | Calls `IServerLifetimeService.delay()` | `remoteExtensionHostAgentServer.ts:151–155` |
| *(all routes below)* | Token required via query `tkn` or cookie `vscode-tkn` | 403 if invalid | `remoteExtensionHostAgentServer.ts:157–160`, `serverConnectionToken.ts:122–132`, `network.ts:199–200` |
| `/vscode-remote-resource?path=` | Token | Serves a single workspace/extension file with CORS for web-endpoint origins | `remoteExtensionHostAgentServer.ts:162–189` |
| *(web client routes)* | Token | Delegated to `WebClientServer.handle` when web bits exist | `remoteExtensionHostAgentServer.ts:191–195` |

`WebClientServer` routes (after token validation by the agent server):

| Path | Behavior | Citation |
|---|---|---|
| `/static/resources/server/manifest.json` | Rewrites `start_url` for reverse-proxy prefixes | `webClientServer.ts:191–193`, `218–237` |
| `/static/*` | Serves files under app root with path traversal guard | `webClientServer.ts:194–195`, `243–255` |
| `/` | Renders `workbench.html` / `workbench-dev.html` | `webClientServer.ts:197–198`, `411` |
| `/callback` | Serves OAuth-style `callback.html` | `webClientServer.ts:200–202`, `559–562` |
| `/web-extension-resource/*` | Proxies gallery extension resources | `webClientServer.ts:204–206`, `266+` |

### 3.2 Connection token modes

```17:42:src/vs/server/node/serverConnectionToken.ts
export const enum ServerConnectionTokenType {
	None,
	Optional,// TODO: Remove this soon
	Mandatory
}

export class NoneServerConnectionToken {
	public readonly type = ServerConnectionTokenType.None;
	public validate(connectionToken: unknown): boolean {
		return true;
	}
}

export class MandatoryServerConnectionToken {
	public readonly type = ServerConnectionTokenType.Mandatory;
	constructor(public readonly value: string) { }
	public validate(connectionToken: unknown): boolean {
		return (connectionToken === this.value);
	}
}

export type ServerConnectionToken = NoneServerConnectionToken | MandatoryServerConnectionToken;
```

**Runtime modes actually produced by the parser:**

| Mode | How obtained | Citation |
|---|---|---|
| `None` | `--without-connection-token` (incompatible with token args) | `serverConnectionToken.ts:55–59` |
| `Mandatory` from file | `--connection-token-file` | `serverConnectionToken.ts:62–78` |
| `Mandatory` from argv | `--connection-token` | `serverConnectionToken.ts:81–86` |
| `Mandatory` generated | Default: read/write `<user-data-dir>/token` (mode `0o600`), else ephemeral UUID | `serverConnectionToken.ts:92–119` |

`Optional` remains in the enum with a remove-soon comment but is **not** returned by `parseServerConnectionToken` (`serverConnectionToken.ts:18–19`, `50–89`). The exported union is only `None | Mandatory` (`serverConnectionToken.ts:42`).

HTTP validation accepts the token from query param `tkn` **or** cookie `vscode-tkn` (`serverConnectionToken.ts:122–132`, `network.ts:199–200`). WebSocket auth validates the first handshake `auth` control message against the mandatory token (`remoteExtensionHostAgentServer.ts:308–310`).

### 3.3 WebSocket upgrade multiplexing

`handleUpgrade` parses query flags (`reconnectionToken`, `reconnection=true`, `skipWebSocketFrames=true`), upgrades the socket, then enters the handshake state machine (`remoteExtensionHostAgentServer.ts:201–237`).

**Connection types** (`remoteAgentConnection.ts:26–30`):

| `ConnectionType` | Value | Server outcome |
|---|---|---|
| `Management` | 1 | `ManagementConnection` + `socketServer.acceptConnection` → IPC channels |
| `ExtensionHost` | 2 | Spawn/reconnect `ExtensionHostConnection` child process |
| `Tunnel` | 3 | Pipe bytes to a local TCP host:port |

Fresh Management connections reject duplicate reconnection tokens; reconnections reject unknown/expired tokens (`remoteExtensionHostAgentServer.ts:415–447`). Extension Host connections pause the protocol, ACK with optional `debugPort`, then start or reattach the child (`remoteExtensionHostAgentServer.ts:462–502`).

**Grace window:**

- Default long grace: `ProtocolConstants.ReconnectionGraceTime` = 3 hours (`ipc.net.ts:304`).
- Short grace (when another client connects while one is waiting): 5 minutes (`ipc.net.ts:308`).
- Server-side Management timer: `ManagementConnection` schedules `_disconnectRunner1` on socket close and may shorten via `_disconnectRunner2` (`remoteExtensionManagement.ts:65–100`).
- Configurable via `--reconnection-grace-time` on `ServerEnvironmentService.reconnectionGraceTime` (`serverEnvironmentService.ts:279`).

A successful new handshake shortens grace on **all** existing Management and ExtensionHost connections (`remoteExtensionHostAgentServer.ts:381–391`).

---

## 4. Management IPC channel catalog

Channels are registered on `socketServer` during `setupServerServices`. There is **no** `registerServerChannel` usage under `src/vs/server/` (only `registerChannel`). Client context for the renderer router is `{ remoteAuthority, clientId: 'renderer' }` (`serverServices.ts:149`, `remoteAgentEnvironment.ts:37–40`, `remoteAgentConnection.ts:774–777`).

| Channel name | Constant / literal | Implementation | Registration site |
|---|---|---|---|
| `logger` | literal | `LoggerChannel` | `serverServices.ts:131` |
| `extensionhostdebugservice` | `ExtensionHostDebugBroadcastChannel.ChannelName` | `ExtensionHostDebugBroadcastChannel` | `serverServices.ts:146`, `extensionHostDebugIpc.ts:13` |
| `userDataProfiles` | literal | `RemoteUserDataProfilesServiceChannel` | `serverServices.ts:167` |
| `agentHostProxy` | `AgentHostIpcChannels.RemoteProxy` | `AgentHostChannel` or `UnavailableAgentHostChannel` | `serverServices.ts:325–329`, `384–388`, `agentService.ts:97` |
| `remoteextensionsenvironment` | literal | `RemoteAgentEnvironmentChannel` | `serverServices.ts:403–404` |
| `telemetry` | literal | `ServerTelemetryChannel` | `serverServices.ts:406–407` |
| `sandboxHelper` | `SANDBOX_HELPER_CHANNEL_NAME` | `SandboxHelperChannel` | `serverServices.ts:409`, `sandboxHelperIpc.ts:11` |
| `remoteterminal` | `REMOTE_TERMINAL_CHANNEL_NAME` | `RemoteTerminalChannel` | `serverServices.ts:411`, `remoteTerminalChannel.ts:30` |
| `remoteExtensionsScanner` | `RemoteExtensionsScannerChannelName` | `RemoteExtensionsScannerChannel` | `serverServices.ts:414`, `remoteExtensionsScanner.ts:12` |
| `NativeMcpDiscoveryHelper` | `NativeMcpDiscoveryHelperChannelName` | `NativeMcpDiscoveryHelperChannel` | `serverServices.ts:416`, `nativeMcpDiscoveryHelper.ts:12` |
| `remoteFilesystem` | `REMOTE_FILE_SYSTEM_CHANNEL_NAME` | `RemoteAgentFileSystemProviderChannel` | `serverServices.ts:418–419`, `remoteFileSystemProviderClient.ts:16` |
| `request` | literal | `RequestChannel` | `serverServices.ts:421` |
| `extensions` | literal | `ExtensionManagementChannel` | `serverServices.ts:423–424` |
| `mcpManagement` | literal | `McpManagementChannel` | `serverServices.ts:426` |
| `extensionGalleryManifest` | literal | inline channel on `ExtensionGalleryManifestIPCService` | `extensionGalleryManifestServiceIpc.ts:37–46` (constructed at `serverServices.ts:219`) |
| `mcpGalleryManifest` | literal | inline channel on `McpGalleryManifestIPCService` | `mcpGalleryManifestServiceIpc.ts:31` (constructed at `serverServices.ts:220`) |

**Client→server reverse channels:** the server also *consumes* a `download` channel from the renderer via `StaticRouter(ctx => ctx.clientId === 'renderer')` (`serverServices.ts:149`, `223–224`). That channel is not registered by the server; the connected renderer must provide it.

---

## 5. Remote Extension Host

Per client window (per `reconnectionToken`), the server:

1. Instantiates `ExtensionHostConnection` (`remoteExtensionHostAgentServer.ts:491–492`).
2. Builds a process env with `VSCODE_ESM_ENTRYPOINT=vs/workbench/api/node/extensionHostProcess`, NLS config, remote-cli on `PATH`, and `VSCODE_RECONNECTION_GRACE_TIME` (`extensionHostConnection.ts:40–68`).
3. Forks `bootstrap-fork` with `--type=extensionHost --transformURIs` (`extensionHostConnection.ts:283–290`).
4. Transfers the upgraded socket (or pipes via named pipe on Windows+`--socket-path`) after `VSCODE_EXTHOST_IPC_READY` (`extensionHostConnection.ts:265–329`, `190–200`).
5. On reconnection, re-sends the new socket to the **same** child process (`extensionHostConnection.ts:213–228`).
6. On process exit/error, kills resources and fires `onClose`, which drops the token map entry (`extensionHostConnection.ts:303–313`, `remoteExtensionHostAgentServer.ts:495–499`).

Lifetime: each Extension Host holds an `IServerLifetimeService.active(...)` token while alive (`remoteExtensionHostAgentServer.ts:494`).

---

## 6. Remote Agent Host (AHP)

### 6.1 Process lifecycle — `ServerAgentHostManager`

`ServerAgentHostManager` starts the Agent Host via `IAgentHostStarter`, tracks crashes (max 5 restarts), GitHub environment bootstrap, and server lifetime tokens (`serverAgentHostManager.ts:127–172`, `217–224`, `408–414`).

Two spawn modes in `setupServerServices`:

| Mode | Trigger | Behavior |
|---|---|---|
| **Explicit spawn** | `--agent-host-port` and/or `--agent-host-path` | Eager `NodeAgentHostStarter` + `ServerAgentHostManager`; bridge dials that endpoint (`serverServices.ts:255–330`) |
| **Lazy / shared** | Neither flag | Discovers shared endpoint via `readLocalAgentHostEndpoint`, else finds a free TCP port and starts lazily on first `connect` (`serverServices.ts:331–385`) |

GitHub environment hosting (`VSCODE_CLI_GITHUB_ENVIRONMENT_OPTIONS`) **requires** an explicit spawn (`serverServices.ts:115–118`, `64–113`).

The manager tracks:

- Active AHP sessions (`AgentHostIpcChannels.AgentHost` / `root/activeSessionsChanged`) (`serverAgentHostManager.ts:379–387`).
- Direct WebSocket client count (`AgentHostIpcChannels.ConnectionTracker`) (`serverAgentHostManager.ts:389–406`).
- GitHub environment registration for lifetime (`serverAgentHostManager.ts:395–398`).

Renderer proxy connections through `AgentHostChannel` **do not** participate in that connection-tracker lifetime (`serverAgentHostManager.ts:34–35`).

### 6.2 IPC bridge — `AgentHostChannel`

`AgentHostChannel` is the server half of the detached AHP seam:

- Registered as `agentHostProxy` (`AgentHostIpcChannels.RemoteProxy`) (`agentService.ts:92–97`, `serverServices.ts:325`).
- Per Management-connection context, opens one upstream `ws` connection to the Agent Host and pipes raw JSON string frames (`agentHostChannel.ts:6–13`, `317–367`).
- IPC surface: `listen('frame'|'close')`, `call('connect'|'send'|'close')` (`agentHostChannel.ts:337–367`).
- Upstream URL is `ws://host:port?tkn=…` or a Unix-socket `createConnection` (`agentHostChannel.ts:294–314`).
- If no endpoint is dialable, `UnavailableAgentHostChannel` still registers so clients get an explicit error instead of `Unknown channel` (`agentHostChannel.ts:82–108`, `serverServices.ts:328–329`).

### 6.3 Renderer consumer — `EditorRemoteAgentHostServiceClient`

Desktop/web/mobile sessions clients that already have a remote Management connection obtain AHP via:

```131:158:src/vs/workbench/services/agentHost/browser/editorRemoteAgentHostServiceClient.ts
		const createTransport = () => new AgentHostIpcChannelTransport(
			connection.getChannel(AgentHostIpcChannels.RemoteProxy),
			undefined,
			AgentHostClientConnectionKind.RemoteExtensionHost,
			async () => { /* preferredAgentLocation / clientForwarding / env */ },
		);
```

`AgentHostIpcChannelTransport` adapts that IPC channel to `IClientTransport` so `AgentHostProtocolClient` is reused unchanged (`agentHostIpcChannelTransport.ts:6–13`, `39–76`).

Direct (non-proxied) AHP WebSocket clients use `WebSocketClientTransport` + `WebSocketConnectionFactory` against the Agent Host’s own listener (`webSocketConnectionFactory.ts:41–63`, `webSocketTransport.ts:190–207`).

---

## 7. Detached frontend seam analysis

Goal: identify the exact seams an external standalone UI (React/Vite web app, mobile client, etc.) can use **without** booting the Electron desktop shell.

### 7.1 Seam map

```
┌──────────────────────────── standalone UI ────────────────────────────┐
│                                                                         │
│  A. HTTP (optional workbench assets / resources)                        │
│  B. Remote Management WebSocket  ──► VS Code IPC channels               │
│  C. AHP via agentHostProxy IPC   ──► Agent Host (preferred for sessions)│
│  D. AHP via direct Agent Host WS ──► Agent Host (if endpoint advertised)│
│  E. Extension Host WebSocket     ──► language features / extensions     │
└─────────────────────────────────────────────────────────────────────────┘
```

### 7.2 Seam A — HTTP surface (no Electron)

| Capability | Endpoint | Notes |
|---|---|---|
| Health / commit | `GET /version` | No token (`remoteExtensionHostAgentServer.ts:145–148`) |
| Keepalive | `GET /delay-shutdown` | No token (`remoteExtensionHostAgentServer.ts:151–155`) |
| Static workbench | `GET /`, `/static/*`, `/callback` | Requires token; ships full VS Code web UI, not a minimal API (`webClientServer.ts:189–216`) |
| Remote resources | `GET /vscode-remote-resource?path=` | Token; for images/fonts/workspace files (`remoteExtensionHostAgentServer.ts:162–189`) |

A custom UI does **not** need Seam A except for token/bootstrap convenience. Prefer Seams B–D for an API-shaped client.

### 7.3 Seam B — Management WebSocket + IPC (primary remote control plane)

**Wire path:**

1. Open WebSocket to the server root path with `?reconnectionToken=<uuid>&reconnection=false` (client helper builds this in `remoteAgentConnection.ts:235`).
2. Exchange PersistentProtocol control messages: `auth` → `sign` → `connectionType` with `desiredConnectionType: Management` (`remoteAgentConnection.ts:255–295`, `remoteExtensionHostAgentServer.ts:296–395`).
3. Mandatory token must match `msg.auth` (`remoteExtensionHostAgentServer.ts:308–310`).
4. After `{type:'ok'}`, speak VS Code IPC over the PersistentProtocol (`remoteExtensionHostAgentServer.ts:439–442`, `serverServices.ts:460–462`).
5. Open channels listed in §4 via `Client.getChannel(name)`.

**Minimum auth inputs for a detached client:**

- Connection token (`tkn` / handshake `auth` string).
- Matching `commit` when both client and server are built (`remoteExtensionHostAgentServer.ts:351–357`).
- Optional `vsda` native validator in production builds (`remoteExtensionHostAgentServer.ts:360–378`).

**Useful channels for a non-workbench UI:**

- `remoteFilesystem` — workspace FS without the workbench.
- `remoteterminal` — PTY sessions.
- `remoteextensionsenvironment` — paths, OS, reconnection grace.
- `agentHostProxy` — AHP (Seam C).
- `extensions` / `remoteExtensionsScanner` — extension inventory if needed.

Reconnection: reuse the same `reconnectionToken` with `reconnection=true` within the grace window (`remoteExtensionHostAgentServer.ts:415–430`, `remoteExtensionManagement.ts:120–127`). Client loop lives in `PersistentConnection._runReconnectingLoop` (`remoteAgentConnection.ts:640–745`).

### 7.4 Seam C — AHP over Management IPC (`agentHostProxy`) — **best sessions seam**

This is the path desktop/web/mobile **sessions** clients already use when the agent host runs on the remote:

| Layer | Type | Citation |
|---|---|---|
| Channel name | `'agentHostProxy'` | `agentService.ts:97` |
| Server | `AgentHostChannel` | `agentHostChannel.ts:321–367` |
| Client transport | `AgentHostIpcChannelTransport` | `agentHostIpcChannelTransport.ts:39–76` |
| Protocol | `AgentHostProtocolClient` | `editorRemoteAgentHostServiceClient.ts:163–175` |

**Detached UI recipe:**

1. Complete Seam B (Management connection).
2. `getChannel('agentHostProxy')`.
3. `call('connect', options?)` then `listen('frame')` / `call('send', jsonString)`.
4. Speak AHP JSON-RPC (`PROTOCOL_VERSION` in agent host protocol registry) exactly as `AgentHostProtocolClient` does.

No Electron main process, no workbench contribution scan, and no Extension Host are required for pure agent/session UX.

### 7.5 Seam D — Direct Agent Host WebSocket

When the Agent Host advertises its own TCP/socket endpoint (explicit `--agent-host-port` / lazy free port / shared registry), a client can dial it with `WebSocketClientTransport` and the same `tkn` query validation (`webSocketTransport.ts:190–207`, `webSocketClientTransport.ts:82–84`, `webSocketConnectionFactory.ts:49–56`).

**Caveats for detached UIs:**

- Endpoint discovery is normally internal (`readLocalAgentHostEndpoint` on the server host filesystem) (`serverServices.ts:351–363`).
- Direct WS clients **do** affect `ServerAgentHostManager` lifetime via `ConnectionTracker`; IPC-proxied clients do not (`serverAgentHostManager.ts:34–35`, `389–406`).
- Network exposure: lazy mode binds `127.0.0.1` (`serverServices.ts:334`); explicit spawn uses `--host` (`serverServices.ts:260–264`). A remote standalone UI typically cannot reach `127.0.0.1` on the server — **prefer Seam C**.

### 7.6 Seam E — Extension Host WebSocket

Needed only if the detached UI requires language features, debug adapters, or extension APIs. Same handshake as Management but `desiredConnectionType: ExtensionHost` plus start params (`remoteExtensionHostAgentServer.ts:450–502`, `remoteAgentConnection.ts:361–364`). Spawns a Node child per reconnection token (`extensionHostConnection.ts:247–290`).

### 7.7 What a detached UI does *not* need

| Electron / workbench piece | Why skippable |
|---|---|
| `src/vs/code/electron-main` | Server is plain Node (`server-main.ts`) |
| Desktop `IAgentHostService` local starter | Remote server owns Agent Host lifecycle (`editorRemoteAgentHostServiceClient.ts:62–64`) |
| Built-in web workbench HTML | Optional; Seams B–C are sufficient |
| `server.cli` pipe | Terminal helper only (`server.cli.ts:87–97`) |

### 7.8 Practical minimal stack for a React/Vite or mobile sessions client

1. Resolve server URL + connection token (out of band, or scrape printed `Web UI available at …?tkn=` from server logs — `remoteExtensionHostAgentServer.ts:732–733`).
2. Implement PersistentProtocol Management handshake (or reuse `connectRemoteAgentManagement` from `remoteAgentConnection.ts:414–421` in a Node/mobile bridge).
3. Open `agentHostProxy` and run `AgentHostProtocolClient` (or a thin AHP client).
4. Optionally open `remoteFilesystem` / `remoteterminal` for workspace UX.
5. Skip Extension Host unless editor semantics are required.

---

## 8. Platform remote client stack

`src/vs/platform/remote/` is the **client-side** counterpart to the server:

| Module | Role | Citation |
|---|---|---|
| `common/remoteAgentConnection.ts` | Handshake, `PersistentConnection`, Management/EH/Tunnel connect helpers | full file; enum at `:26–30` |
| `common/remoteAgentEnvironment.ts` | `IRemoteAgentEnvironment`, `RemoteAgentConnectionContext` | `:11–40` |
| `common/remoteAuthorityResolver.ts` | Authority → host/port/token | (resolver services) |
| `common/remoteSocketFactoryService.ts` | Pluggable socket factories | |
| `browser/browserSocketFactory.ts` | Browser `WebSocket` → `ISocket` | `:50+` |
| `node/nodeSocketFactory.ts` | Node socket factory for non-browser clients | |
| `common/remoteExtensionsScanner.ts` | Channel name `remoteExtensionsScanner` | `:12` |
| `electron-browser/*` | Desktop-specific authority + resource loader | |

Workbench glue: `AbstractRemoteAgentService` / `RemoteAgentConnection` create the Management connection with `clientId: 'renderer'` and expose `getChannel` (`abstractRemoteAgentService.ts:223–248`, `182–184`).

---

## 9. Diagrams

### 9.1 Server HTTP/WebSocket multiplexer & channel topology

```mermaid
flowchart TB
  subgraph Clients
    WebUI["Browser workbench / custom UI"]
    Desktop["Electron renderer<br/>or sessions window"]
    Mobile["Mobile / Vite client"]
  end

  subgraph NodeServer["vespra-server process"]
    HTTP["http.Server<br/>src/server-main.ts"]
    API["RemoteExtensionHostAgentServer<br/>handleRequest / handleUpgrade"]
    Web["WebClientServer<br/>/ /static /callback"]
    HS["WS handshake<br/>auth → sign → connectionType"]

    subgraph Mux["Connection multiplex"]
      Mgmt["ManagementConnection<br/>+ SocketServer.acceptConnection"]
      EH["ExtensionHostConnection<br/>fork bootstrap-fork"]
      Tun["Tunnel<br/>pipe to host:port"]
    end

    subgraph IPC["SocketServer IPC channels"]
      C1["logger / telemetry / request"]
      C2["remoteFilesystem / remoteterminal"]
      C3["extensions / remoteExtensionsScanner"]
      C4["remoteextensionsenvironment"]
      C5["agentHostProxy ★"]
      C6["userDataProfiles / sandboxHelper / mcp*"]
    end

    subgraph AH["Agent Host process"]
      AHP["AHP WebSocket listener<br/>webSocketTransport.ts"]
      Orch["AgentService / sessions"]
    end
  end

  WebUI -->|GET /version /static /| HTTP
  Desktop -->|WS upgrade| HTTP
  Mobile -->|WS upgrade| HTTP
  HTTP --> API
  API -->|token OK| Web
  API --> HS
  HS -->|Management| Mgmt
  HS -->|ExtensionHost| EH
  HS -->|Tunnel| Tun
  Mgmt --> IPC
  C5 -->|"per-ctx upstream WS<br/>AgentHostChannel"| AHP
  AHP --> Orch
```

### 9.2 PersistentConnection handshake, auth token, and reconnection flow

```mermaid
sequenceDiagram
  participant C as Client<br/>(PersistentConnection)
  participant S as RemoteExtensionHostAgentServer
  participant M as ManagementConnection<br/>or ExtensionHostConnection
  participant IPC as SocketServer / EH child

  Note over C,S: Initial connect
  C->>S: WS upgrade ?reconnectionToken=T&reconnection=false
  C->>S: control {type:"auth", auth: token, data}
  alt Mandatory token mismatch
    S-->>C: control {type:"error", reason:"Unauthorized…"}
    S-->>C: close
  else Token OK / None
    S-->>C: control {type:"sign", data, signedData}
    C->>S: control {type:"connectionType", commit, signedData,<br/>desiredConnectionType, args?}
    alt commit mismatch (built)
      S-->>C: error "version mismatch"
    else OK
      S-->>C: control {type:"ok"} or EH debugPort msg
      S->>M: create Management/EH connection keyed by T
      M->>IPC: acceptConnection / fork+send socket
    end
  end

  Note over C,S: Socket drop
  C-->>S: TCP/WS close
  M->>M: start grace timer<br/>(default 3h; short 5m if peer connects)

  Note over C,S: Reconnect within grace
  C->>S: WS upgrade ?reconnectionToken=T&reconnection=true
  C->>S: auth → sign → connectionType (same T)
  alt T unknown / expired
    S-->>C: error "Unknown reconnection token"
  else T still mapped
    S-->>C: ok
    S->>M: acceptReconnection(socket, buffered bytes)
    M->>IPC: resume protocol / re-send socket to EH
  end
```

---

## 10. Source index

### Bootstrap

| File | Purpose |
|---|---|
| `scripts/code-server.sh` | Dev shell launcher |
| `scripts/code-server.js` | Spawns `out/server-main.js` |
| `src/server-main.ts` | HTTP process entry, listen/upgrade |
| `src/server-cli.ts` | CLI process entry |
| `src/vs/server/node/server.main.ts` | Data dirs, `createServer` / `spawnCli` |
| `src/vs/server/node/server.cli.ts` | Remote pipe/WSL CLI |
| `src/vs/server/node/serverEnvironmentService.ts` | Server argv schema |
| `product.json` | `serverDataFolderName: ".vespra-server"` |

### HTTP / WebSocket / auth

| File | Purpose |
|---|---|
| `src/vs/server/node/remoteExtensionHostAgentServer.ts` | `createServer`, HTTP routes, WS multiplex |
| `src/vs/server/node/webClientServer.ts` | Web workbench static serving |
| `src/vs/server/node/serverConnectionToken.ts` | Token modes & HTTP validation |
| `src/vs/server/node/remoteExtensionManagement.ts` | Management grace / reconnect |
| `src/vs/server/node/remoteResourceResponse.ts` | CORS headers for remote resources |
| `src/vs/base/common/network.ts` | `tkn` / `vscode-tkn`, product path segment |

### Services & channels

| File | Purpose |
|---|---|
| `src/vs/server/node/serverServices.ts` | DI container + all `registerChannel` calls |
| `src/vs/server/node/remoteTerminalChannel.ts` | Terminal channel impl |
| `src/vs/server/node/remoteFileSystemProviderServer.ts` | FS channel impl |
| `src/vs/server/node/remoteExtensionsScanner.ts` | Extensions scanner channel |
| `src/vs/server/node/remoteAgentEnvironmentImpl.ts` | Environment channel |
| `src/vs/server/node/extensionHostConnection.ts` | EH process spawn/reconnect |
| `src/vs/server/node/serverLifetimeService.ts` | Auto-shutdown / active tokens |

### Agent Host remote seam

| File | Purpose |
|---|---|
| `src/vs/server/node/serverAgentHostManager.ts` | Spawn, restart, lifetime |
| `src/vs/server/node/agentHostChannel.ts` | `agentHostProxy` IPC ↔ AHP WS |
| `src/vs/server/node/serverAgentHostEnvironment.ts` | Per-renderer env coalescing |
| `src/vs/platform/agentHost/common/agentService.ts` | `AgentHostIpcChannels` |
| `src/vs/platform/agentHost/browser/agentHostIpcChannelTransport.ts` | Renderer IPC transport |
| `src/vs/platform/agentHost/browser/webSocketClientTransport.ts` | Direct AHP WS transport |
| `src/vs/platform/agentHost/node/webSocketTransport.ts` | Agent Host WS server |
| `src/vs/workbench/services/agentHost/browser/editorRemoteAgentHostServiceClient.ts` | Sessions/desktop remote AHP client |

### Platform remote (client)

| File | Purpose |
|---|---|
| `src/vs/platform/remote/common/remoteAgentConnection.ts` | Handshake + `PersistentConnection` |
| `src/vs/platform/remote/common/remoteAgentEnvironment.ts` | Environment DTO + IPC context |
| `src/vs/platform/remote/browser/browserSocketFactory.ts` | Browser sockets |
| `src/vs/workbench/services/remote/common/abstractRemoteAgentService.ts` | Workbench Management connection |

---

*Generated from a very-thorough architectural exploration of Vespra Code 1.150.0. Line numbers refer to the tree as verified at authoring time.*
