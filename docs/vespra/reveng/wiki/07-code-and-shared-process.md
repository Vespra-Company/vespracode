# 07 — `src/vs/code`, Electron Main, Shared Process & Utility Processes

> **Scope:** Boot/entrypoint chain, Electron main (`CodeMain` / `CodeApplication`), CLI, Shared Process (`UtilityProcess`), `ptyHost`, and `fileWatcher` in Vespra Code **1.150.0** (`package.json` version).
>
> **Citation rule:** Every architectural claim below cites verified `path:line` locations in this tree. Line numbers refer to the sources as explored for this wiki page.

---

## Table of contents

1. [Process topology (overview)](#1-process-topology-overview)
2. [Bootstrap & entrypoints](#2-bootstrap--entrypoints)
3. [Electron main process](#3-electron-main-process)
4. [CLI process](#4-cli-process)
5. [Shared Process](#5-shared-process)
6. [Other utility processes](#6-other-utility-processes)
7. [IPC channel routing map](#7-ipc-channel-routing-map)
8. [Vespra-specific deltas in this layer](#8-vespra-specific-deltas-in-this-layer)
9. [File index](#9-file-index)

---

## 1. Process topology (overview)

At runtime a desktop session is an Electron **main** process plus renderer **BrowserWindow**s, one **Shared Process** utility process (spawned lazily), a **ptyHost** utility process (for integrated terminals), per-window **fileWatcher** utility workers, and optional Agent Host / Extension Host utility processes (covered in sibling wiki pages).

| Process | Entry / spawn | Transport |
|--------|----------------|-----------|
| Dev launcher | `scripts/code.sh` → `.build/electron/$applicationName` | OS process |
| Electron main | `src/main.ts` → `src/mainImpl.ts` → `vs/code/electron-main/main.ts` | N/A (root) |
| CLI (Electron-as-Node) | `src/cli.ts` → `vs/code/node/cli.ts` | spawn / Node IPC to main |
| Shared Process | `UtilityProcess` → `bootstrap-fork` → `sharedProcessMain` | MessagePort |
| Pty Host | `ElectronPtyHostStarter` → `ptyHostMain` | MessagePort |
| File Watcher | `UtilityProcessWorker` (desktop) or `ipc.cp` Client (node) → `watcherMain` | MessagePort / Node IPC |
| Workbench renderer | `CodeWindow` / `WindowsMainService` | Electron IPC (`vscode:*`) |
| Agents window | `openAgentsWindow` → same `CodeWindow` path with agents workspace | Electron IPC |

Product identity used throughout this layer (protocol, app name, data folder, mutex):

```1:5:product.json
	"nameShort": "Vespra",
	"nameLong": "Vespra Code",
	"applicationName": "vespra",
	"dataFolderName": ".vespra",
```

```44:44:product.json
	"urlProtocol": "vespra",
```

```7:7:product.json
	"win32MutexName": "vespra",
```

---

## 2. Bootstrap & entrypoints

### 2.1 Dev launch: `scripts/code.sh`

`scripts/code.sh` resolves the Electron binary from `product.json` (`applicationName` / macOS `nameLong`+`nameShort`), optionally runs `build/lib/preLaunch.ts`, exports `VSCODE_DEV=1` / `VSCODE_CLI=1`, and `exec`s Electron on the repo root.

```16:52:scripts/code.sh
function code() {
	cd "$ROOT"
	# ...
	NAME=`node -p "require('./product.json').applicationName"`
	CODE=".build/electron/$NAME"
	# ...
	export NODE_ENV=development
	export VSCODE_DEV=1
	export VSCODE_CLI=1
	# ...
	exec "$CODE" . $DISABLE_TEST_EXTENSION "$@"
}
```

Cloud/container Linux adds `--disable-dev-shm-usage` (Chromium shm workaround):

```84:91:scripts/code.sh
elif [ -f /.dockerenv ] || { [[ "$OSTYPE" == "linux"* ]] && [ -n "${GITHUB_ENVIRONMENT_ID:-}" ]; }; then
	code --disable-dev-shm-usage "$@"
else
	code "$@"
fi
```

### 2.2 Thin Electron main stub: `src/main.ts`

```6:10:src/main.ts
import { enableNodeCompileCache } from './vs/base/node/nodeCompileCache.js';

enableNodeCompileCache('main');

await import('./mainImpl.js');
```

### 2.3 Pre-`app.ready` bootstrap: `src/mainImpl.ts`

`mainImpl.ts` runs **before** importing the DI-heavy `CodeMain` graph. Ordered responsibilities:

1. Performance marks + portable mode via `configurePortable(product)` (`src/mainImpl.ts:33-34`, `src/bootstrap-node.ts:205-261`).
2. Sync CLI/`argv.json` switch configuration (`configureCommandlineSwitchesSync`) (`src/mainImpl.ts:36-40`, `260-406`).
3. Sandbox enablement / GPU sandbox pairing (`src/mainImpl.ts:41-56`).
4. `userData` path + UNC allowlisting on Windows (`src/mainImpl.ts:58-68`).
5. Linux desktop name for Snap / installed `.desktop` (`src/mainImpl.ts:70-78`).
6. Crash reporter optional start (`src/mainImpl.ts:86-99`, `501-592`).
7. Privileged custom schemes (`vscode-webview`, `vscode-file`, remote resource schemes) (`src/mainImpl.ts:118-138`).
8. Early macOS `open-file` / `open-url` capture (`src/mainImpl.ts:630-662`).
9. On `app.ready`: NLS + code-cache mkdir → `bootstrapESM()` → dynamic import of `vs/code/electron-main/main.js` (`src/mainImpl.ts:185-257`).

```244:257:src/mainImpl.ts
async function startup(codeCachePath: string | undefined, nlsConfig: INLSConfiguration): Promise<void> {
	process.env['VSCODE_NLS_CONFIG'] = JSON.stringify(nlsConfig);
	process.env['VSCODE_CODE_CACHE_PATH'] = codeCachePath || '';

	perf.mark('code/willBootstrapESM');
	await bootstrapESM();
	perf.mark('code/didBootstrapESM');

	perf.mark('code/willRunMainBundle');
	await import('./vs/code/electron-main/main.js');
	perf.mark('code/didRunMainBundle');
}
```

#### Early Electron flags & Chromium feature switches

Supported Electron switches from `argv.json` include `disable-hardware-acceleration`, `force-color-profile`, `disable-lcd-text`, `proxy-bypass-list`, `remote-debugging-port`, and on Linux `force-renderer-accessibility` + `password-store` (`src/mainImpl.ts:261-285`). Main-process-only argv keys (`enable-proposed-api`, `log-level`, `use-inmemory-secretstorage`, `enable-rdp-display-tracking`) are rewritten onto `process.argv` (`src/mainImpl.ts:287-364`).

Hard-coded Chromium feature toggles are appended every launch (`src/mainImpl.ts:367-403`): enable `EarlyEstablishGpuChannel`, `EstablishGpuChannelAsync`, Linux `GlobalShortcutsPortal`, etc.; disable `CalculateNativeWinOcclusion`; set `xdg-portal-required-version=4` and `max-active-webgl-contexts=32`.

#### `argv.json` parsing & Vespra/Linux `--password-store=basic`

`readArgvConfigSync` loads `~/.vespra/argv.json` (or `~/.vespra-dev/argv.json` when `VSCODE_DEV` is set, or `$VSCODE_PORTABLE/argv.json`) (`src/mainImpl.ts:426-499`). On first miss it creates a default file; **on Linux that default permanently sets `"password-store": "basic"`** to avoid headless/cloud keyring dialogs:

```449:481:src/mainImpl.ts
function createDefaultArgvConfigSync(argvConfigPath: string): void {
	// ...
		const defaultArgvConfigContent = [
			'// This configuration file allows you to pass permanent command line arguments to VS Code.',
			// ...
			...(process.platform === 'linux' ? [
				'',
				'	// Prefer basic secret storage when no OS keyring is available (common on',
				'	// headless / cloud Linux). Avoids the startup keyring dialog.',
				'	"password-store": "basic"',
			] : []),
			'}'
		];
		fs.writeFileSync(argvConfigPath, defaultArgvConfigContent.join('\n'));
```

When `password-store` is present, values `gnome` / `gnome-keyring` are migrated to `gnome-libsecret` before `app.commandLine.appendSwitch` (`src/mainImpl.ts:317-324`).

#### Portable mode

`configurePortable` in `bootstrap-node.ts` detects a sibling/portable `data` directory (or `VSCODE_PORTABLE`), sets `process.env.VSCODE_PORTABLE`, and optionally redirects temp dirs (`src/bootstrap-node.ts:205-261`). `mainImpl` then relocates Electron logs under userData when portable (`src/mainImpl.ts:110-116`).

#### Protocol schemes registered pre-ready

Privileged Chromium schemes are registered before `app.ready` (`src/mainImpl.ts:118-138`). The **product URL protocol** `vespra://` is *not* registered here; OS protocol-client registration happens later via `ElectronURLListener` (Windows `app.setAsDefaultProtocolClient`) (`src/vs/platform/url/electron-main/electronUrlListener.ts:51-58`). Early macOS URL capture is stored on `globalThis.getOpenUrls` (`src/mainImpl.ts:642-661`).

### 2.4 Product / package loading: `bootstrap-meta.ts`

```11:30:src/bootstrap-meta.ts
let productObj: Partial<IProductConfiguration> & { BUILD_INSERT_PRODUCT_CONFIGURATION?: string } = { BUILD_INSERT_PRODUCT_CONFIGURATION: 'BUILD_INSERT_PRODUCT_CONFIGURATION' };
if (productObj['BUILD_INSERT_PRODUCT_CONFIGURATION']) {
	productObj = require('../product.json'); // Running out of sources
}
// ...
if (process.env['VSCODE_DEV']) {
	try {
		productOverridesObj = require('../product.overrides.json');
		productObj = Object.assign(productObj, productOverridesObj);
	} catch (error) { /* ignore */ }
}
export const product = productObj;
export const pkg = pkgObj;
```

Built binaries patch the `BUILD_INSERT_*` placeholders; out-of-sources loads root `product.json` / `package.json`.

### 2.5 ESM loader: `bootstrap-esm.ts` / `bootstrap-node.ts`

`bootstrapESM()` installs NLS messages from `VSCODE_NLS_CONFIG` and relies on `enableASARSupport()` registered at module load (`src/bootstrap-esm.ts:41-213`, `286-290`). The ESM hook maps bare `fs` → `node:original-fs` and resolves bare package specifiers into `node_modules.asar` when the default walk escapes app resources (`src/bootstrap-esm.ts:121-194`).

`bootstrap-node.ts` sets `Error.stackTraceLimit`, SIGPIPE handling, cwd/`VSCODE_CWD`, Linux `Buffer.poolSize`, and CommonJS ASAR lookup-path splicing (`src/bootstrap-node.ts:15-127`).

### 2.6 CLI entry: `src/cli.ts`

```6:26:src/cli.ts
import './bootstrap-cli.js'; // this MUST come before other imports as it changes global state
import { configurePortable } from './bootstrap-node.js';
import { bootstrapESM } from './bootstrap-esm.js';
// ...
delete process.env['VSCODE_CWD']; // via bootstrap-cli
configurePortable(product);
process.env['VSCODE_CLI'] = '1';
await bootstrapESM();
await import('./vs/code/node/cli.js');
```

`bootstrap-cli.ts` deletes `VSCODE_CWD` early so `code .` cannot inherit a wrong cwd from the parent shell (`src/bootstrap-cli.ts:6-11`).

### 2.7 Boot sequence diagram

```mermaid
sequenceDiagram
	autonumber
	participant SH as scripts/code.sh
	participant EL as Electron (.build/electron/vespra)
	participant MT as src/main.ts
	participant MI as src/mainImpl.ts
	participant BM as bootstrap-meta / bootstrap-esm
	participant CM as CodeMain (electron-main/main.ts)
	participant CA as CodeApplication (app.ts)
	participant WIN as WindowsMainService / CodeWindow
	participant UP as UtilityProcesses<br/>(Shared / PtyHost / fileWatcher)

	SH->>EL: exec Electron + VSCODE_DEV=1
	EL->>MT: load main entry
	MT->>MT: enableNodeCompileCache('main')
	MT->>MI: import mainImpl.js
	MI->>MI: configurePortable, argv.json flags,<br/>sandbox, userData, schemes
	MI->>MI: app.once('ready')
	MI->>BM: bootstrapESM() + product globals
	MI->>CM: import vs/code/electron-main/main.js
	CM->>CM: Phase 1 DI + claimInstance (socket lock)
	CM->>CA: createInstance(CodeApplication).startup()
	CA->>CA: ElectronIPCServer, machine IDs,<br/>setupSharedProcess, Phase 2 DI, initChannels
	CA->>WIN: openFirstWindow / openAgentsWindow
	WIN->>UP: first window MessagePort → SharedProcess spawn
	CA->>UP: PtyHost via ElectronPtyHostStarter
	WIN->>UP: fileWatcher UtilityProcessWorker (per window)
```

---

## 3. Electron main process

### 3.1 `CodeMain` — Phase 1 services & single-instance claim

`CodeMain.main()` → `startup()` creates Phase-1 services, initializes paths/state/config, **claims the instance** via Node IPC server, then constructs `CodeApplication` (`src/vs/code/electron-main/main.ts:92-161`).

```109:158:src/vs/code/electron-main/main.ts
		const [instantiationService, instanceEnvironment, environmentMainService, configurationService, stateMainService, bufferLogger, productService, userDataProfilesMainService] = this.createServices();
		// ...
				const mainProcessNodeIpcServer = await this.claimInstance(/* ... */);
				FSPromises.writeFile(environmentMainService.mainLockfile, String(process.pid))
				// ...
				return instantiationService.createInstance(CodeApplication, mainProcessNodeIpcServer, instanceEnvironment).startup();
```

#### Phase 1 service collection (high-signal)

`createServices()` registers (among others): `IGPUProcessMainService`, `IProductService`, `IEnvironmentMainService`, `ILoggerMainService` / buffered `ILogService`, `IFileService` + disk provider, `IUriIdentityService`, `IStateService`, `IUserDataProfilesMainService`, policy / managed-settings, `IConfigurationService`, `ILifecycleMainService`, `IRequestService`, `IThemeMainService`, `ISignService`, `ITunnelService`, and early `IProtocolMainService` (`src/vs/code/electron-main/main.ts:164-296`).

`patchEnvironment` publishes `VSCODE_IPC_HOOK` (= `mainIPCHandle`) into `process.env` for child processes (`src/vs/code/electron-main/main.ts:299-314`).

#### Single-instance mutex / socket lock

- **Socket lock:** `nodeIPCServe(environmentMainService.mainIPCHandle)` — success ⇒ first instance; `EADDRINUSE` ⇒ connect to existing and forward args (`src/vs/code/electron-main/main.ts:352-492`).
- **Lockfile:** `mainLockfile` = `{userDataPath}/code.lock` written with PID (`src/vs/platform/environment/electron-main/environmentMainService.ts:52-55`, `main.ts:141-145`).
- **IPC handle path:** `createStaticIPCHandle(userDataPath, 'main', version)` — named pipe on Windows, Unix domain socket under `XDG_RUNTIME_DIR` or userData (`src/vs/base/parts/ipc/node/ipc.net.ts:774-801`).
- **Windows Inno mutex:** first instance waits on `{win32MutexName}-updating` during setup (`main.ts:560-594`); after window open, `CodeApplication.installMutex()` holds `win32MutexName` (`vespra`) for Inno installs (`app.ts:1845-1855`).

Second-instance path: connect → optional `--status` diagnostics dump → Windows foreground allow → `ILaunchMainService.start(args, env)` → exit with `ExpectedError` (`main.ts:445-478`).

### 3.2 `CodeApplication` — Phase 2 `startup()`

```701:807:src/vs/code/electron-main/app.ts
	async startup(): Promise<void> {
		// ...
		const mainProcessElectronServer = new ElectronIPCServer();
		const [machineId, sqmId, devDeviceId] = await Promise.all([/* ... */]);
		const { sharedProcessReady, sharedProcessClient } = this.setupSharedProcess(machineId, sqmId, devDeviceId);
		const appInstantiationService = await this.initServices(machineId, sqmId, devDeviceId, sharedProcessReady);
		// Agent Host starter + manager (lazy spawn)
		appInstantiationService.invokeFunction(accessor => this.initChannels(accessor, mainProcessElectronServer, sharedProcessClient));
		const initialProtocolUrls = await appInstantiationService.invokeFunction(accessor => this.setupProtocolUrlHandlers(/* ... */));
		this.lifecycleMainService.phase = LifecycleMainPhase.Ready;
		const windows = await appInstantiationService.invokeFunction(accessor => this.openFirstWindow(accessor, initialProtocolUrls));
		this.lifecycleMainService.phase = LifecycleMainPhase.AfterWindowOpen;
		this.afterWindowOpen(appInstantiationService);
```

Phase 2 DI highlights (`initServices`, `app.ts:1234-1387`):

- Platform update service (Win/Linux/Snap/Darwin).
- `IWindowsMainService` / `IAuxiliaryWindowsMainService` / folder locations.
- Launch + diagnostics (diagnostics service proxied from Shared Process channel).
- Encryption, browser views, keyboard layout, native host, global keybindings.
- **Terminal:** `ElectronPtyHostStarter` + `PtyHostService` as `ILocalPtyService` with reconnect grace constants (`app.ts:1310-1322`).
- Storage, workspaces, backups, URL service, telemetry (appender channel from Shared Process), extension scanners, `IUtilityProcessWorkerMainService`, MCP discovery helper.

### 3.3 Window opening & `--agents`

`openFirstWindow` prefers Agents window when `--agents` is set **or** Vespra’s default empty-launch policy says so:

```1554:1561:src/vs/code/electron-main/app.ts
		if (args['agents'] || this.shouldOpenAgentsWindowByDefault(args, initialProtocolUrls)) {
			return windowsMainService.openAgentsWindow({
				context,
				cli: args,
				initialStartup: true
			});
		}
```

```1690:1716:src/vs/code/electron-main/app.ts
	/**
	 * Vespra Code opens the Agents window when launched with nothing to open
	 * (no paths, URIs, protocol links, or window-shaping flags) unless the
	 * `window.openAgentsWindowOnStartup` setting turns it off.
	 */
	private shouldOpenAgentsWindowByDefault(/* ... */): boolean {
		if (this.configurationService.getValue<boolean>('window.openAgentsWindowOnStartup') === false) {
			return false;
		}
		// ... reject if protocol URLs / macOpenFiles / paths / window flags present
		return args._.length === 0 && !args['folder-uri'] && !args['file-uri'] /* ... */;
	}
```

`WindowsMainService.openAgentsWindow` ensures the agent-sessions workspace file exists, then `open()`s it as a normal `CodeWindow` and sends an open-intent IPC payload (`src/vs/platform/windows/electron-main/windowsMainService.ts:304-338`).

Protocol URLs using `product.urlProtocol` (`vespra`) for agent session / new-session links also route to `openAgentsWindow` (`app.ts:1095-1110`, `1565-1577`).

### 3.4 `WindowsMainService`, `CodeWindow`, `AuxiliaryWindowsMainService`

- **`WindowsMainService`** owns the map of `ICodeWindow`s, restore state, CLI path extraction, and empty/agents/workspace open APIs (`windowsMainService.ts:189-318`).
- **`CodeWindow`** extends `BaseWindow`, wraps Electron `BrowserWindow`, holds `INativeWindowConfiguration`, profiles, backup path, load/ready signaling (`windowImpl.ts:736-788`).
- **`AuxiliaryWindowsMainService`** tracks child/popup windows, handles `vscode:registerAuxiliaryWindow`, and supplies `createWindow` options with `preload-aux.js` (`auxiliaryWindowsMainService.ts:18-102`).

### 3.5 `ValidatedIpcMain` security checks

All direct Electron `ipcMain` listeners in this layer should go through `validatedIpcMain`:

```106:147:src/vs/base/parts/ipc/electron-main/ipcMain.ts
	private validateEvent(channel: string, event: electron.IpcMainEvent | electron.IpcMainInvokeEvent): boolean {
		if (!channel?.startsWith('vscode:')) {
			onUnexpectedError(`Refused to handle ipcMain event for channel '${channel}' because the channel is unknown.`);
			return false;
		}
		// ...
		if (host !== VSCODE_AUTHORITY) { // 'vscode-app'
			onUnexpectedError(`Refused ... bad origin of '${host}'.`);
			return false;
		}
		if (sender?.parent !== null) {
			onUnexpectedError(`Refused ... is not a main frame.`);
			return false;
		}
		return true;
	}
```

`VSCODE_AUTHORITY` is the constant `vscode-app` (`src/vs/base/common/network.ts:295`). Shared Process and PtyHost window-connection listeners use these validated channels (`sharedProcess.ts:53-56`, `electronPtyHostStarter.ts:44`).

### 3.6 OS protocol registration (`vespra://`)

```51:58:src/vs/platform/url/electron-main/electronUrlListener.ts
		if (isWindows && !environmentMainService.isPortable) {
			const windowsParameters = environmentMainService.isBuilt ? [] : [`"${environmentMainService.appRoot}"`];
			windowsParameters.push('--open-url', '--');
			app.setAsDefaultProtocolClient(productService.urlProtocol, process.execPath, windowsParameters);
		}
```

macOS continues listening on `app` `open-url`; Linux uses a desktop URL-handler shortcut with `--open-url` (documented in the same file header, `electronUrlListener.ts:19-27`).

---

## 4. CLI process

### 4.1 Routing in `vs/code/node/cli.ts`

`main(argv)` parses args, then branches:

| Condition | Behavior | Cite |
|-----------|----------|------|
| Native tunnel subcommands (`NATIVE_CLI_COMMANDS`) | Spawn `vespra-tunnel` (or cargo in DEV) | `cli.ts:54-89` |
| `--help` / chat help / `--version` | Print and exit | `cli.ts:92-107` |
| `--locate-shell-integration-path` | Print shell script path | `cli.ts:109-124` |
| Extension/MCP/telemetry management | Dynamic import `cliProcessMain` | `cli.ts:33-42`, `126-144` |
| `--file-write` | Atomic write helper | `cli.ts:147-220` |
| Else | Spawn Electron GUI (`process.execPath`) with env cleanup | `cli.ts:222-580` |

Headless management gate:

```33:42:src/vs/code/node/cli.ts
function shouldSpawnCliProcess(argv: NativeParsedArgs): boolean {
	return !!argv['install-source']
		|| !!argv['list-extensions']
		|| !!argv['install-extension']
		|| !!argv['uninstall-extension']
		|| !!argv['update-extensions']
		|| !!argv['locate-extension']
		|| !!argv['add-mcp']
		|| !!argv['telemetry'];
}
```

Forwarding to a running instance is **not** done inside CLI itself: CLI always spawns Electron; the **second Electron main** connects over the Node IPC handle and calls `ILaunchMainService.start` (see §3.1). `--status` / `--verbose` keep stdio attached so the second instance’s diagnostics print through (`cli.ts:237-244`, `main.ts:448-458`).

### 4.2 `cliProcessMain.ts` — headless services

`CliMain.run()` builds a Node-only service collection (files, profiles, gallery, extension management, MCP, telemetry) and executes the matching argv action (`cliProcessMain.ts:97-125`, `306-349`):

- `--list-extensions` / `--install-extension` / `--uninstall-extension` / `--update-extensions` / `--locate-extension` via `ExtensionManagementCLI`.
- `--add-mcp` via `McpManagementCli`.
- `--telemetry` prints `buildTelemetryMessage(...)`.

---

## 5. Shared Process

### 5.1 Migration to Electron `UtilityProcess`

Shared Process is **not** a classic Node child process in desktop builds. Main owns `SharedProcess` (`src/vs/platform/sharedProcess/electron-main/sharedProcess.ts`), which:

1. Listens for renderer MessagePort requests on validated IPC (`SharedProcessChannelConnection` / `RawConnection`) (`sharedProcess.ts:50-56`, `common/sharedProcess.ts:12-19`).
2. Delays spawn until the **first window connection** barrier opens (`sharedProcess.ts:125-144`).
3. Creates `UtilityProcess` with `entryPoint: 'vs/code/electron-utility/sharedProcess/sharedProcessMain'` (`sharedProcess.ts:147-178`).
4. Waits for lifecycle messages `ipcReady` then `initDone` (`sharedProcess.ts:101-121`, `common/sharedProcess.ts:6-10`).
5. Hands MessagePorts to main (`connect`) and to renderers (`e.sender.postMessage(..., [port])`) (`sharedProcess.ts:62-91`, `200-208`).

`UtilityProcess.start` forks `bootstrap-fork.js` with `VSCODE_ESM_ENTRYPOINT` set to the shared-process main module (`utilityProcess.ts:225-273`, `276-281`):

```246:268:src/vs/platform/utilityProcess/electron-main/utilityProcess.ts
		const modulePath = FileAccess.asFileUri('bootstrap-fork.js').fsPath;
		// ...
		env['VSCODE_ESM_ENTRYPOINT'] = configuration.entryPoint;
		this.process = utilityProcess.fork(modulePath, args, { serviceName, env, execArgv, /* ... */ });
```

`connect()` creates a `MessageChannelMain` and transfers one port into the utility process (`utilityProcess.ts:398-403`).

### 5.2 Shared Process main lifecycle

`sharedProcessMain.ts` bottom:

```630:656:src/vs/code/electron-utility/sharedProcess/sharedProcessMain.ts
export async function main(configuration: ISharedProcessConfiguration): Promise<void> {
	try {
		const sharedProcess = new SharedProcessMain(configuration);
		process.parentPort.postMessage(SharedProcessLifecycle.ipcReady);
		await sharedProcess.init();
		process.parentPort.postMessage(SharedProcessLifecycle.initDone);
		markNodeCompileCacheReady();
	} catch (error) {
		process.parentPort.postMessage({ error: error.toString() });
	}
}
process.parentPort.once('message', (e: Electron.MessageEvent) => {
	clearTimeout(handle);
	main(e.data as ISharedProcessConfiguration);
});
```

`SharedProcessMain` hosts a `UtilityProcessMessagePortServer`, builds DI, registers channels, and starts housekeeping contributions (code-cache cleaner, language-pack cleaner, storage/logs cleaners, localizations updater, extensions contributions, profiles cleaner, default extensions initializer) (`sharedProcessMain.ts:159-224`).

User-data file IO is proxied to **main’s** disk provider channel for atomicity (`sharedProcessMain.ts:280-292`).

### 5.3 Channels hosted inside Shared Process

Registered in `initChannels` / telemetry setup (`sharedProcessMain.ts:363-548`):

| Channel name | Service / purpose |
|--------------|-------------------|
| `telemetryAppender` | 1DS / log appenders |
| GitHub channel (via `registerGitHubChannel`) | `IGitHubService` |
| `agentHostMcpOAuthMetadata` | MCP OAuth metadata |
| `extensions` | `ExtensionManagementChannel` |
| `mcpManagement` | MCP management |
| `languagePacks` | Localizations / language packs |
| `diagnostics` | `IDiagnosticsService` (consumed by main) |
| `extensionTipsService` | Extension tips |
| `checksum` | Checksum service |
| `v8InspectProfiling` | V8 inspect profiling |
| `userDataSyncMachines` / `userDataSyncAccount` / `userDataSyncStoreManagement` / `userDataSync` / `userDataAutoSync` / `IUserDataSyncResourceProviderService` | Settings Sync stack |
| `customEndpointTelemetry` | Custom endpoint telemetry |
| `sharedProcessTunnel` (`ipcSharedProcessTunnelChannelName`) | Shared process tunnels |
| `remoteTunnel` | Remote tunnel service |
| `sharedWebContentExtractor` | Web content extraction |
| `playwright` | Playwright + network filter |
| `localGit` | Local git service |
| `SSH_REMOTE_AGENT_HOST_CHANNEL` | SSH remote agent host |
| `DEV_CONTAINER_AGENT_HOST_CHANNEL` | Dev Container agent host |
| `AGENT_HOST_CLIENT_FORWARDING_CHANNEL` | Agent/Git credential forwarding |
| `WSL_REMOTE_AGENT_HOST_CHANNEL` | WSL remote agent host |
| `TUNNEL_AGENT_HOST_CHANNEL` | Tunnel agent host |
| Extension gallery / MCP gallery manifests | Registered as IPC services during `initServices` (`sharedProcessMain.ts:380-387`) |

Also instantiated (proxied) but notable: `IChecksumService`, diagnostics, language packs, full userDataSync graph, signing, tunnels (`sharedProcessMain.ts:314-447`).

### 5.4 Channels main registers *onto* Shared Process (reverse direction)

`CodeApplication.initChannels` both exposes main services to renderers **and** mirrors some onto the Shared Process MessagePort client (`app.ts:1390-1544`):

- To Shared Process: `policy`, `LOCAL_FILE_SYSTEM_CHANNEL_NAME`, `userDataProfiles`, `METERED_CONNECTION_CHANNEL`, browser view channels, `nativeHost`, `storage`, `profileStorageListener`, `logger`.
- Node IPC (second instance only): `launch`, `diagnostics`.
- Electron IPC (renderers): update, process, encryption, workspaces, menubar, url, webview, `TerminalIpcChannels.LocalPty`, external terminal, sandbox helper, MCP discovery, extension host starter/debug, utility process worker, etc.

---

## 6. Other utility processes

### 6.1 `ptyHost`

**Starter (main):** `ElectronPtyHostStarter.start()` creates a `UtilityProcess` with `type: 'ptyHost'`, entry `vs/platform/terminal/node/ptyHostMain`, reconnect env vars, and returns a MessagePort client (`electronPtyHostStarter.ts:50-84`, `86-106`). Windows can request a direct MessagePort via `vscode:createPtyHostMessageChannel` (`electronPtyHostStarter.ts:44`, `109-125`).

**Main wiring:** `CodeApplication` builds starter with `LocalReconnectConstants` (60s grace / 6s short grace) and registers `TerminalIpcChannels.LocalPty` on the Electron IPC server (`app.ts:1310-1322`, `1513-1515`; constants at `terminal.ts:904-912`; channel names at `terminal.ts:237-249`).

**Host entry:** `ptyHostMain.ts` chooses `UtilityProcessServer` vs child-process server, registers heartbeat + `PtyService` channels (`ptyHostMain.ts:52-94`):

```86:94:src/vs/platform/terminal/node/ptyHostMain.ts
	const ptyService = new PtyService(logService, productService, reconnectConstants, simulatedLatency);
	const ptyServiceChannel = ProxyChannel.fromService(ptyService, disposables);
	server.registerChannel(TerminalIpcChannels.PtyHost, ptyServiceChannel);
	if (_isUtilityProcess) {
		server.registerChannel(TerminalIpcChannels.PtyHostWindow, ptyServiceChannel);
	}
```

**Persistence / reconnection:** `PtyService` keeps `PersistentTerminalProcess` instances, serializes state (`serializeTerminalState`), revives buffers (`reviveTerminalProcesses` / `_reviveTerminalProcess`), supports `attachToProcess`, orphan questioning, and dual grace timers (`ptyService.ts:98-104`, `230-263`, `368-377`, `719-830`). Shell IO goes through **`node-pty`** in `terminalProcess.ts` (`import { spawn } from 'node-pty'`, `terminalProcess.ts:23`).

### 6.2 `fileWatcher`

**Entry:** `watcherMain.ts` selects UtilityProcess vs child-process IPC server and exposes `UniversalWatcher` on channel `watcher` (`watcherMain.ts:13-21`).

**Desktop path:** workbench uses `UtilityProcessWorkerWorkbenchService.createWorker({ moduleId: 'vs/platform/files/node/watcher/watcherMain', type: 'fileWatcher' })` (`src/vs/workbench/services/files/electron-browser/watcherClient.ts:36-40`). Main’s `IUtilityProcessWorkerMainService` / `UtilityProcessWorkerMainService` spawns window-bound utility processes (`utilityProcessWorkerMainService.ts`).

**Node/fallback path:** `src/vs/platform/files/node/watcher/watcherClient.ts` forks `bootstrap-fork` with `--type=fileWatcher` and the same ESM entrypoint (`watcherClient.ts:29-40`).

**Implementation:** `UniversalWatcher` composes:

- **Recursive:** `ParcelWatcher` → `@parcel/watcher` (`watcher.ts:16`, `parcelWatcher.ts:6`).
- **Non-recursive:** `NodeJSWatcher` (fs-based), optionally subscribing into recursive watchers (`watcher.ts:16-17`, `38-58`).

---

## 7. IPC channel routing map

```mermaid
flowchart TB
	subgraph Renderers
		WB[Workbench CodeWindow]
		AG[Agents Window CodeWindow]
		AUX[AuxiliaryWindow]
	end

	subgraph MainProc[Electron Main — CodeApplication]
		EIPC[ElectronIPCServer<br/>vscode:* channels]
		NIPC[NodeIPCServer<br/>mainIPCHandle]
		SPM[SharedProcess manager]
		PTYS[ElectronPtyHostStarter]
		UPW[UtilityProcessWorkerMainService]
		WMS[WindowsMainService]
		VAL[validatedIpcMain]
	end

	subgraph SharedUP[Shared Process UtilityProcess]
		SPS[UtilityProcessMessagePortServer]
		EXT[extensions / mcp / languagePacks]
		SYNC[userDataSync*]
		DIAG[diagnostics / checksum / telemetryAppender]
		AH[SSH/WSL/DevContainer/Tunnel AgentHost channels]
	end

	subgraph PtyUP[ptyHost UtilityProcess]
		PTY[PtyService + node-pty]
		HB[Heartbeat]
	end

	subgraph WatchUP[fileWatcher UtilityProcess]
		UW[UniversalWatcher]
		PW["@parcel/watcher"]
		NJ[NodeJSWatcher]
	end

	WB -->|Electron IPC| EIPC
	AG -->|Electron IPC| EIPC
	AUX -->|vscode:registerAuxiliaryWindow| VAL
	WB -->|vscode:createSharedProcess*Connection| VAL
	VAL --> SPM
	SPM -->|MessagePort| SPS
	EIPC -->|LocalPty| PTYS
	PTYS -->|MessagePort| PTY
	WB -->|vscode:createPtyHostMessageChannel| VAL
	VAL --> PTYS
	UPW -->|MessagePort| UW
	UW --> PW
	UW --> NJ

	EIPC --- WMS
	NIPC -->|launch / diagnostics| SecondInstance[Second CLI/Electron instance]
	SPS --> EXT
	SPS --> SYNC
	SPS --> DIAG
	SPS --> AH
	PTY --- HB

	MainProc -->|policy, file, storage, nativeHost, logger| SPS
	SPS -->|diagnostics, telemetryAppender| MainProc
```

**Mental model:**

1. **Renderer ↔ Main:** Electron IPC server channels registered in `initChannels` (`app.ts:1390-1544`); raw `vscode:*` events must pass `validatedIpcMain`.
2. **Renderer ↔ Shared / PtyHost:** MessagePorts requested through main, transferred with `postMessage`.
3. **Main ↔ Shared:** MessagePort client created in `setupSharedProcess` (`app.ts:1210-1231`); bidirectional channel registration.
4. **Instance ↔ Instance:** Node IPC on `mainIPCHandle` (`launch`, `diagnostics` only).

---

## 8. Vespra-specific deltas in this layer

| Concern | Behavior | Cite |
|---------|----------|------|
| Protocol | `urlProtocol: "vespra"` → `vespra://` handlers & Windows protocol client | `product.json:44`, `electronUrlListener.ts:57`, `app.ts:1095+` |
| Linux secrets | Default `argv.json` sets `password-store: basic` | `mainImpl.ts:471-475` |
| Empty launch | Opens Agents window by default (setting-gated) | `app.ts:1690-1716` |
| `--agents` | Explicit Agents window open | `app.ts:1555-1560` |
| Branding IDs | `applicationName` `vespra`, data `.vespra`, mutex `vespra` | `product.json:4-7` |
| Crash upload | `uploadToServer: false` in crash reporter start | `mainImpl.ts:582-589` |

Upstream Code-OSS shares the same process/IPC architecture; the rows above are the durable Vespra forks touching this wiki’s surface.

---

## 9. File index

| Path | Role |
|------|------|
| `scripts/code.sh` | Dev Electron launcher |
| `src/main.ts` | Electron main stub + compile cache |
| `src/mainImpl.ts` | Pre-ready bootstrap, argv, schemes, ESM→CodeMain |
| `src/cli.ts` / `src/bootstrap-cli.ts` | CLI bootstrap |
| `src/bootstrap-meta.ts` | `product.json` / `package.json` load |
| `src/bootstrap-esm.ts` / `src/bootstrap-node.ts` / `src/bootstrap-fork.ts` | ESM/ASAR/fork loader |
| `src/vs/code/electron-main/main.ts` | `CodeMain` Phase 1 + instance claim |
| `src/vs/code/electron-main/app.ts` | `CodeApplication` Phase 2 |
| `src/vs/code/node/cli.ts` / `cliProcessMain.ts` | CLI routing & headless ops |
| `src/vs/code/electron-utility/sharedProcess/sharedProcessMain.ts` | Shared Process DI + channels |
| `src/vs/platform/sharedProcess/electron-main/sharedProcess.ts` | Shared Process spawn/handoff |
| `src/vs/platform/utilityProcess/electron-main/utilityProcess.ts` | `UtilityProcess` wrapper |
| `src/vs/platform/terminal/electron-main/electronPtyHostStarter.ts` | PtyHost spawn |
| `src/vs/platform/terminal/node/ptyHostMain.ts` / `ptyService.ts` | PtyHost RPC + persistence |
| `src/vs/platform/files/node/watcher/watcherMain.ts` | File watcher entry |
| `src/vs/workbench/services/files/electron-browser/watcherClient.ts` | Desktop watcher worker client |
| `src/vs/base/parts/ipc/electron-main/ipcMain.ts` | `validatedIpcMain` |
| `src/vs/platform/windows/electron-main/windowsMainService.ts` / `windowImpl.ts` | Windows / `CodeWindow` |
| `src/vs/platform/auxiliaryWindow/electron-main/auxiliaryWindowsMainService.ts` | Auxiliary windows |
| `src/vs/platform/url/electron-main/electronUrlListener.ts` | OS URL / protocol client |
| `product.json` | Vespra product identity |

---

*Generated as a citation-backed reverse-engineering wiki page for Vespra Code 1.150.0. Re-verify line numbers after large merges.*
