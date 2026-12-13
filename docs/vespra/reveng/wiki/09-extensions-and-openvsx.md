# 09 — Extensions, Extension Host & OpenVSX

> Citation-backed reverse-engineering reference for Vespra Code `1.150.0` (`package.json#version`). Every architectural claim cites a verified `file:line`. When code and this page disagree, the code wins.

**Scope:** `src/vs/workbench/services/extensions/`, `src/vs/workbench/api/`, `extensions/`, `src/vs/platform/extensionManagement/`, plus product wiring in `product.json` and `build/hygiene.ts`.

---

## Table of contents

1. [Extension host runtime & isolation](#1-extension-host-runtime--isolation)
2. [RPCProtocol & `vscode` API factory](#2-rpcprotocol--vscode-api-factory)
3. [Built-in extensions & Vespra customizations](#3-built-in-extensions--vespra-customizations)
4. [OpenVSX marketplace & `.vsix` lifecycle](#4-openvsx-marketplace--vsix-lifecycle)
5. [Hygiene vs `product.json` discrepancy](#5-hygiene-vs-productjson-discrepancy)
6. [Diagrams](#6-diagrams)

---

## 1. Extension host runtime & isolation

### 1.1 `ExtensionHostKind`

Three host kinds exist:

```9:13:src/vs/workbench/services/extensions/common/extensionHostKind.ts
export const enum ExtensionHostKind {
	LocalProcess = 1,
	LocalWebWorker = 2,
	Remote = 3
}
```

Desktop workbench factory wiring (`NativeExtensionService` → `NativeExtensionHostFactory.createExtensionHost`) picks the concrete host class by kind:

| Kind | Class | Isolation mechanism | Evidence |
|---|---|---|---|
| `LocalProcess` | `NativeLocalProcessExtensionHost` | Electron **UtilityProcess** via `ExtensionHostStarter` / `WindowUtilityProcess` | `localProcessExtensionHost.ts:95`, `extensionHostStarter.ts:14,77,114-118`, `nativeExtensionService.ts:570-576` |
| `LocalWebWorker` | `WebWorkerExtensionHost` | Hidden iframe + dedicated worker (`extensionHostWorkerMain`) | `webWorkerExtensionHost.ts:46,133-135,361-364` |
| `Remote` | `RemoteExtensionHost` | `connectRemoteAgentExtensionHost` over remote socket | `remoteExtensionHost.ts:48,91-130` |

**Local process entrypoint.** Main-process starter creates a `WindowUtilityProcess`, then starts it with `type: 'extensionHost'` and `entryPoint: 'vs/workbench/api/node/extensionHostProcess'`:

```72:119:src/vs/platform/extensions/electron-main/extensionHostStarter.ts
	async createExtensionHost(): Promise<{ id: string }> {
		// ...
		const extHost = new WindowUtilityProcess(this._logService, this._windowsMainService, this._telemetryService, this._lifecycleMainService);
		// ...
	}

	async start(id: string, opts: IExtensionHostProcessOptions): Promise<{ pid: number | undefined }> {
		// ...
		extHost.start({
			...opts,
			type: 'extensionHost',
			name: 'extension-host',
			entryPoint: 'vs/workbench/api/node/extensionHostProcess',
			args,
			execArgv: opts.execArgv,
```

Renderer-side `NativeLocalProcessExtensionHost.start()` acquires a MessagePort, then calls `_extensionHostStarter.start(...)` so the utility process can talk binary frames back to the window (`localProcessExtensionHost.ts:208-219,447-453`).

**Kind picking.** `NativeExtensionHostKindPicker.pickExtensionHostKind` maps manifest `extensionKind` (`ui` / `workspace` / `web`) + install locality to a host (`nativeExtensionService.ts:689-745`):

- `ui` + local → `LocalProcess`
- `workspace` + remote → `Remote` (or local if no remote)
- `web` + local + web-worker enabled → `LocalWebWorker`

### 1.2 `ExtensionHostManager`

`ExtensionHostManager` owns one `IExtensionHost`, starts it, wraps its `IMessagePassingProtocol` in `RPCProtocol`, instantiates MainThread customers, and caches activation events:

```58:74:src/vs/workbench/services/extensions/common/extensionHostManager.ts
export class ExtensionHostManager extends Disposable implements IExtensionHostManager {
	// ...
	private readonly _cachedActivationEvents: Map<string, Promise<void>>;
	private readonly _resolvedActivationEvents: Set<string>;
	private _rpcProtocol: RPCProtocol | null;
	private readonly _customers: IDisposable[];
	private readonly _extensionHost: IExtensionHost;
```

After `extensionHost.start()` returns a protocol, the manager builds RPC and registers customers (`extensionHostManager.ts:117-118,258-315`):

```258:290:src/vs/workbench/services/extensions/common/extensionHostManager.ts
		this._rpcProtocol = new RPCProtocol(protocol, logger);
		// ...
		const namedCustomers = ExtHostCustomersRegistry.getNamedCustomers();
		for (let i = 0, len = namedCustomers.length; i < len; i++) {
			const [id, ctor] = namedCustomers[i];
			try {
				const instance = this._instantiationService.createInstance(ctor, extHostContext);
				this._customers.push(instance);
				this._rpcProtocol.set(id, instance);
```

### 1.3 `ExtensionHostCrashTracker` (<3 crashes in 5 minutes)

```1549:1571:src/vs/workbench/services/extensions/common/abstractExtensionService.ts
export class ExtensionHostCrashTracker {

	private static _TIME_LIMIT = 5 * 60 * 1000; // 5 minutes
	private static _CRASH_LIMIT = 3;

	private readonly _recentCrashes: IExtensionHostCrashInfo[] = [];
	// ...
	public shouldAutomaticallyRestart(): boolean {
		this._removeOldCrashes();
		return (this._recentCrashes.length < ExtensionHostCrashTracker._CRASH_LIMIT);
	}
}
```

- **Local process** crashes use `_localCrashTracker` in `NativeExtensionService` (`nativeExtensionService.ts:66,185-190`): register crash → if `shouldAutomaticallyRestart()` then `startExtensionHosts()`, else prompt the user.
- **Remote** crashes use `_remoteCrashTracker` in `AbstractExtensionService` (`abstractExtensionService.ts:93,922-929`): same `< 3 in 5 min` auto-restart policy; otherwise an error notification that the remote host terminated 3 times within 5 minutes.

### 1.4 `ExtensionsRegistry.registerExtensionPoint` & activation events

Workbench features declare contribution points through `ExtensionsRegistry.registerExtensionPoint`, which also wires optional implicit activation-event generators:

```680:705:src/vs/workbench/services/extensions/common/extensionsRegistry.ts
	public registerExtensionPoint<T>(desc: IExtensionPointDescriptor<T>): IExtensionPoint<T> {
		if (this._extensionPoints.has(desc.extensionPoint)) {
			throw new Error('Duplicate extension point: ' + desc.extensionPoint);
		}
		const result = new ExtensionPoint<T>(desc.extensionPoint, desc.defaultExtensionKind, desc.canHandleResolver);
		this._extensionPoints.set(desc.extensionPoint, result);
		if (desc.activationEventsGenerator) {
			ImplicitActivationEvents.register(desc.extensionPoint, desc.activationEventsGenerator);
		}
		// ...
		return result;
	}
// ...
export const ExtensionsRegistry: ExtensionsRegistryImpl = Registry.as(PRExtensions.ExtensionsRegistry);
```

Manifest `activationEvents` are schema-documented in the same file. Key events include:

| Event | Body / example | Schema lines |
|---|---|---|
| Language open | `onLanguage:${languageId}` | `extensionsRegistry.ts:273-275` |
| Command invoke | `onCommand:${commandId}` | `extensionsRegistry.ts:278-280` |
| Startup finished | `onStartupFinished` (after all `*` activations complete) | `extensionsRegistry.ts:313-315` |
| Eager startup | `*` | `extensionsRegistry.ts:433-435` |
| Also | `onDebug`, `workspaceContains`, `onView`, `onUri`, `onCustomEditor`, `onNotebook`, `onChatParticipant`, `onMcpCollection`, … | `extensionsRegistry.ts:261-436` |

`ImplicitActivationAwareReader` (renderer-only) expands contribution-driven implicit events (`abstractExtensionService.ts:1578+`).

---

## 2. RPCProtocol & `vscode` API factory

### 2.1 Actor architecture (MainThread ↔ RPC ↔ ExtHost)

```mermaid
flowchart TB
  subgraph Renderer["Workbench renderer (MainThread)"]
    EHM["ExtensionHostManager"]
    RPC_M["RPCProtocol"]
    Cust["@extHostNamedCustomer MainThread* actors<br/>MainContext.*"]
    EHM --> RPC_M
    Cust --> RPC_M
  end

  subgraph Transport["IMessagePassingProtocol"]
    MP["MessagePort / PersistentProtocol / Worker port"]
  end

  subgraph ExtHost["Extension Host (ExtHost process / worker / remote)"]
    RPC_E["RPCProtocol"]
    Actors["ExtHost* actors<br/>ExtHostContext.*"]
    API["createApiFactoryAndRegisterActors<br/>→ vscode.* per extension"]
    ExtCode["Extension activate() code"]
    RPC_E --> Actors
    API --> Actors
    ExtCode --> API
  end

  RPC_M <-->|"binary-framed JSON + VSBuffer refs"| MP
  MP <--> RPC_E
```

**Lazy proxies.** `getProxy` creates a JS `Proxy` that only materializes `$method` callers on first access:

```241:264:src/vs/workbench/services/extensions/common/rpcProtocol.ts
	public getProxy<T>(identifier: ProxyIdentifier<T>): Proxied<T> {
		const { nid: rpcId, sid } = identifier;
		if (!this._proxies[rpcId]) {
			this._proxies[rpcId] = this._createProxy(rpcId, sid);
		}
		return this._proxies[rpcId];
	}

	private _createProxy<T>(rpcId: number, debugName: string): T {
		const handler = {
			get: (target: any, name: PropertyKey) => {
				if (typeof name === 'string' && !target[name] && name.charCodeAt(0) === CharCode.DollarSign) {
					target[name] = (...myArgs: any[]) => {
						return this._remoteCall(rpcId, name, myArgs);
					};
				}
				// ...
			}
		};
		return new Proxy(Object.create(null), handler);
	}
```

**Binary / JSON framing.** Messages are `VSBuffer` frames: `type:u8` + `req:u32` + payload (`MessageBuffer.alloc` at `rpcProtocol.ts:518-521`). Request/reply kinds:

```940:952:src/vs/workbench/services/extensions/common/rpcProtocol.ts
const enum MessageType {
	RequestJSONArgs = 1,
	RequestJSONArgsWithCancellation = 2,
	RequestMixedArgs = 3,
	RequestMixedArgsWithCancellation = 4,
	Acknowledged = 5,
	Cancel = 6,
	ReplyOKEmpty = 7,
	ReplyOKVSBuffer = 8,
	ReplyOKJSON = 9,
	ReplyOKJSONWithBuffers = 10,
	ReplyErrError = 11,
	ReplyErrEmpty = 12,
```

- **JSON args** path stringifies argument arrays; **mixed args** can embed raw `VSBuffer` / `SerializableObjectWithBuffers` (`rpcProtocol.ts:290-307,837-847`).
- **Buffer marshalling** replaces `VSBuffer` instances with `{ $$ref$$: index }` and ships buffers alongside JSON (`stringifyJsonWithBufferRefs` / `parseJsonAndRestoreBufferRefs`, `rpcProtocol.ts:42-77`).
- **URI marshalling** uses `$mid === MarshalledId.Uri` plus optional `IURITransformer` (`rpcProtocol.ts:72-73,85-94`). `MarshalledId` lives in `src/vs/base/common/marshallingIds.ts:6-33` (`Uri = 1`, plus SCM/comment/notebook/LM tool parts, etc.).
- Unresponsive detection: 3s without ack (`RPCProtocol.UNRESPONSIVE_TIME`, `rpcProtocol.ts:119`).

### 2.2 `MainContext` / `ExtHostContext` & `@extHostNamedCustomer`

Protocol shapes and proxy IDs are declared in `extHost.protocol.ts`:

- `MainContext` — renderer-side actors addressable from ExtHost (`extHost.protocol.ts:4304+`), e.g. `MainThreadCommands`, `MainThreadLanguageFeatures`, `MainThreadTerminalService`, …
- `ExtHostContext` — host-side actors addressable from MainThread (`extHost.protocol.ts:4397+`), e.g. `ExtHostCommands`, `ExtHostDocuments`, …

MainThread classes register with the decorator:

```30:33:src/vs/workbench/services/extensions/common/extHostCustomers.ts
export function extHostNamedCustomer<T extends IDisposable>(id: ProxyIdentifier<T>) {
	return function <Services extends BrandedService[]>(ctor: { new(context: IExtHostContext, ...services: Services): T }): void {
		ExtHostCustomersRegistryImpl.INSTANCE.registerNamedCustomer(id, ctor as IExtHostCustomerCtor<T>);
	};
}
```

Example usage: `@extHostNamedCustomer(MainContext.MainThreadTerminalService)` (`mainThreadTerminalService.ts:35`). The manager then `rpcProtocol.set(id, instance)` so ExtHost `$` calls resolve to that actor (`extensionHostManager.ts:283-290`).

### 2.3 `createApiFactoryAndRegisterActors`

ExtHost bootstrap calls `createApiFactoryAndRegisterActors` (`extHost.api.impl.ts:152`). It:

1. Resolves ExtHost services from DI.
2. `rpcProtocol.set(ExtHostContext.*, actor)` for every ExtHost actor (`extHost.api.impl.ts:185-267` and following).
3. Returns an `IExtensionApiFactory` that builds a per-extension `vscode` namespace, gating unstable surfaces with `checkProposedApiEnabled`.

**Stable vs proposed typings.**

| Surface | Location |
|---|---|
| Stable `vscode` API | `src/vscode-dts/vscode.d.ts` |
| Proposed APIs | `src/vscode-dts/vscode.proposed.*.d.ts` (~190 proposal files) |
| Proposal registry (generated) | `src/vs/platform/extensions/common/extensionsApiProposals.ts` (`_allApiProposals`, do-not-edit header at lines 6–7) |

Gating helpers:

```326:337:src/vs/workbench/services/extensions/common/extensions.ts
export function isProposedApiEnabled(extension: IExtensionDescription, proposal: ApiProposalName): boolean {
	if (!extension.enabledApiProposals) {
		return false;
	}
	return extension.enabledApiProposals.includes(proposal);
}

export function checkProposedApiEnabled(extension: IExtensionDescription, proposal: ApiProposalName): void {
	if (!isProposedApiEnabled(extension, proposal)) {
		throw new Error(`Extension '${extension.identifier.value}' CANNOT use API proposal: ${proposal}.\nIts package.json#enabledApiProposals-property declares: ${extension.enabledApiProposals?.join(', ') ?? '[]'} but NOT ${proposal}.\n The missing proposal MUST be added and you must start in extension development mode or use the following command line switch: --enable-proposed-api ${extension.identifier.value}`);
	}
}
```

Product can also grant proposals via `product.json#extensionEnabledApiProposals` (schema registered at `extensionsRegistry.ts:710-724`).

---

## 3. Built-in extensions & Vespra customizations

Built-ins live under `extensions/*` and ship with the product (system extensions), distinct from OpenVSX-installed user extensions.

### 3.1 Categories (in-tree)

**Language servers / clients (LSP-style):**

| Folder | Role |
|---|---|
| `extensions/typescript-language-features/` | TS/JS language features |
| `extensions/json-language-features/` | JSON language server client |
| `extensions/html-language-features/` | HTML language server client |
| `extensions/css-language-features/` | CSS/LESS/SCSS language server client |
| `extensions/markdown-language-features/` | Markdown language features + rich editor / preview |
| also | `php-language-features/`, … |

**Workflows / platform integrations:**

| Folder | Role |
|---|---|
| `extensions/git/`, `extensions/git-base/` | SCM git |
| `extensions/github/`, `extensions/github-authentication/` | GitHub features + auth |
| `extensions/microsoft-authentication/` | Microsoft auth provider |
| `extensions/emmet/` | Emmet |
| `extensions/ipynb/` | Jupyter notebook serializers |
| `extensions/merge-conflict/` | Merge conflict decorations |
| `extensions/terminal-suggest/` | Terminal shell suggestions |

**AI / chat:**

| Folder | Notes |
|---|---|
| `extensions/copilot/` | In-tree Copilot Chat extension; **build-separated** via its own esbuild (`extensions/copilot/package.json` scripts: `build` / `compile` → `node .esbuild.mts`). BYOK **`customendpoint`** vendor declared at `extensions/copilot/package.json:1880-1881` (`displayName: "Custom Endpoint"`), implemented under `extensions/copilot/src/extension/byok/vscode-node/customEndpointProvider.ts` and URL helpers in `extensions/copilot/src/util/vs/platform/agentHost/common/customEndpointUrl.ts`. |

**Downloaded “built-in” extensions (`product.json#builtInExtensions`):** not in `extensions/`, fetched at build time — `ms-vscode.js-debug-companion`, `ms-vscode.js-debug`, `ms-vscode.vscode-js-profile-table` (`product.json:47-96`). Auto-update allowlist currently includes `GitHub.copilot-chat` (`product.json:252-254`).

### 3.2 Vespra Relay themes (`extensions/theme-vespra-relay/`)

Permanent product chrome. Extension layout (~181 files):

| Path | Purpose |
|---|---|
| `extensions/theme-vespra-relay/package.json` | Contributes 3 color themes + file icon theme + product icon theme |
| `themes/relay-dark-color-theme.json` | Vespra Relay Dark |
| `themes/relay-light-color-theme.json` | Vespra Relay Light |
| `themes/relay-contrast-color-theme.json` | Vespra Relay Contrast (`uiTheme: hc-black`) |
| `themes/relay-file-icon-theme.json` | `vespra-relay-files` |
| `themes/relay-product-icon-theme.json` | `vespra-relay-product` |
| `icons/files/*.svg` | File/folder icons |
| `fonts/codicon.woff`, `fonts/relay-refined.{ttf,woff}` | Product / refined icon fonts |
| `README.md`, `CHANGELOG.md`, `LICENSE`, `THIRD-PARTY-NOTICES.md` | Docs / legal |

Manifest contribution IDs (`extensions/theme-vespra-relay/package.json:23-56`):

- Color: `"Vespra Relay Dark"`, `"Vespra Relay Light"`, `"Vespra Relay Contrast"`
- Icons: `"vespra-relay-files"`, `"vespra-relay-product"`

**Wired as permanent defaults** in workbench theme settings:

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

Also surfaced in:

- `product.json#onboardingThemes` entries for dark / contrast / light Relay (`product.json:214-238`)
- Welcome theme picker copy (`theme_picker.ts` / `theme_picker_small.ts`)
- Product-icon default label “Vespra Relay” (`themeConfiguration.ts:119-120`)
- Legacy ID migration from `Vespra Relay Refined *` → current IDs (`workbenchThemeService.ts:63-68`)

### 3.3 Markdown editor default (Vespra)

Vespra changed the rich Markdown editor to open **ready for editing** by default (`git` history: `7cc1d8a4e58 Open the Markdown editor ready for editing by default (#9)`).

Current default:

```1640:1642:extensions/markdown-language-features/package.json
          "markdown.editor.defaultMode": {
            "type": "string",
            "default": "edit",
```

Provider logic reads that setting (fallback `'edit'`) when deciding read-only vs edit (`markdownEditorProvider.ts:497-514`). Custom editors contributed: `vscode.markdown.preview.editor` and `vscode.markdown.editor` (`package.json:2153-2175`).

---

## 4. OpenVSX marketplace & `.vsix` lifecycle

### 4.1 Product gallery config

```256:265:product.json
	"extensionsGallery": {
		"serviceUrl": "https://open-vsx.org/vscode/gallery",
		"itemUrl": "https://open-vsx.org/vscode/item",
		"publisherUrl": "https://open-vsx.org/namespace",
		"resourceUrlTemplate": "https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}",
		"extensionUrlTemplate": "https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest",
		"controlUrl": "",
		"nlsBaseUrl": "",
		"verifySignature": false
	},
```

`linkProtectionTrustedDomains` also trusts `https://open-vsx.org` (`product.json:266-268`).

### 4.2 Manifest service → concrete URLs

`ExtensionGalleryManifestService.getExtensionGalleryManifest()` builds resource URIs from that config (`extensionGalleryManifestService.ts:42-86`):

| Resource type | URL pattern (with Vespra’s OpenVSX config) |
|---|---|
| Extension query | `https://open-vsx.org/vscode/gallery/extensionquery` |
| Latest version | `https://open-vsx.org/vscode/gallery/vscode/{publisher}/{name}/latest` |
| Statistics | `…/publishers/{publisher}/extensions/{name}/{version}/stats?statType={statTypeName}` |
| Details view | `https://open-vsx.org/vscode/item?itemName={publisher}.{name}` |
| Unpkg resources | `resourceUrlTemplate` as configured |

**Signature policy from `verifySignature`:**

```226:229:src/vs/platform/extensionManagement/common/extensionGalleryManifestService.ts
				signing: {
					// Signatures that cannot be verified must not be required either.
					allPublicRepositorySigned: extensionsGallery.verifySignature !== false,
				}
```

With Vespra’s `verifySignature: false`, `allPublicRepositorySigned` becomes **false**, so unsigned gallery packages are acceptable (`shouldRequireRepositorySignatureFor` at `extensionManagement.ts:836-841`).

### 4.3 Query → download → verify → extract → profile install

```mermaid
sequenceDiagram
  participant UI as Extensions UI / CLI
  participant EGS as ExtensionGalleryService
  participant Man as ExtensionGalleryManifestService
  participant OVSX as open-vsx.org
  participant EMS as ExtensionManagementService
  participant DL as ExtensionsDownloader
  participant Scan as ExtensionsScanner
  participant Prof as ExtensionsProfileScannerService
  participant FS as extensionsDir + extensions.json

  UI->>EGS: query() / getExtensions()
  EGS->>Man: getExtensionGalleryManifest()
  Man-->>EGS: resources + signing caps
  EGS->>OVSX: POST /vscode/gallery/extensionquery<br/>Accept: application/json;api-version=3.0-preview.1
  OVSX-->>EGS: IRawGalleryQueryResult
  UI->>EMS: installFromGallery / download
  EMS->>DL: download(extension, verifySignature)
  Note over EMS,DL: verifySignature resolved from<br/>config OR product.extensionsGallery.verifySignature
  DL->>EGS: download VSIX asset
  EGS->>OVSX: GET fallbackAssetUri/.../Microsoft.VisualStudio.Services.VSIXPackage?redirect=true
  OVSX-->>DL: .vsix bytes
  alt verifySignature === false (Vespra default)
    DL-->>EMS: location, verificationStatus undefined
  else verifySignature === true
    DL->>OVSX: download signature archive
    DL->>DL: extensionSignatureVerificationService.verify(...)
  end
  EMS->>Scan: extractUserExtension (zip sourcePath "extension")
  Scan->>FS: write under extensionsPath/{publisher}.{name}-{version}
  EMS->>Prof: addExtensionsToProfile([[local, metadata]], profileLocation)
  Prof->>FS: update profile extensions.json
```

**Exact gallery query HTTP** (`extensionGalleryService.ts:1481-1546`):

- Method: `POST`
- URL: manifest `ExtensionQueryService` → `{serviceUrl}/extensionquery`
- Body: JSON `{ filters: [{ criteria, pageNumber, pageSize, sortBy, sortOrder }], assetTypes, flags }`
- Always adds `Flag.ExcludeNonValidated` and filter `Target = Microsoft.VisualStudio.Code` (`extensionGalleryService.ts:1488-1491`)
- Headers include `Content-Type: application/json`, `Accept: application/json;api-version=3.0-preview.1`, `Accept-Encoding: gzip`

**VSIX download URL construction** (`extensionGalleryService.ts:343-348,1781-1797`):

- Prefer `fallbackAssetUri` + `/Microsoft.VisualStudio.Services.VSIXPackage?redirect=true` (+ optional `targetPlatform`) so the marketplace can count downloads.
- Stream written via `fileService.writeFile(location, context.stream)`.

**Signature bypass when verification is off** (`extensionDownloader.ts:64-71`):

```64:71:src/vs/platform/extensionManagement/node/extensionDownloader.ts
	async download(extension: IGalleryExtension, operation: InstallOperation, verifySignature: boolean, clientTargetPlatform?: TargetPlatform): Promise<{ readonly location: URI; readonly verificationStatus: ExtensionSignatureVerificationCode | undefined }> {
		await this.cleanUpPromise;

		const location = await this.downloadVSIX(extension, operation);

		if (!verifySignature) {
			return { location, verificationStatus: undefined };
		}
```

Effective `verifySignature` flag in install path (`extensionManagementService.ts:340-345`):

```340:345:src/vs/platform/extensionManagement/node/extensionManagementService.ts
	private async downloadExtension(extension: IGalleryExtension, operation: InstallOperation, verifySignature: boolean, clientTargetPlatform?: TargetPlatform): Promise<{ readonly location: URI; readonly verificationStatus: ExtensionSignatureVerificationCode | undefined }> {
		if (verifySignature) {
			const value = this.configurationService.getValue(VerifyExtensionSignatureConfigKey);
			verifySignature = isBoolean(value) ? value : this.productService.extensionsGallery?.verifySignature !== false;
		}
		const { location, verificationStatus } = await this.extensionsDownloader.download(extension, operation, verifySignature, clientTargetPlatform);
```

So for Vespra: product `verifySignature: false` ⇒ unless an install task forces verification and the user setting `extensions.verifySignature` overrides to `true`, **signature archives are not downloaded and not checked**.

**Extraction** (`extensionManagementService.ts:620-650`):

1. Unpack to a temp dir under `userExtensionsLocation`.
2. `extract(zipPath, tempLocation, { sourcePath: 'extension', overwrite: true }, token)` — only the `extension/` folder inside the VSIX.
3. Update `package.json` `__metadata`, rename into `{publisher}.{name}-{version}`.

**Profile / `extensions.json`** (`InstallExtensionInProfileTask`, `extensionManagementService.ts:1165-1168`):

```1165:1168:src/vs/platform/extensionManagement/node/extensionManagementService.ts
		try {
			await this.extensionsProfileScannerService.addExtensionsToProfile([[local, metadata]], this.options.profileLocation, !local.isValid);
		} catch (error) {
			throw toExtensionManagementError(error, ExtensionManagementErrorCode.AddToProfile);
```

Default profile extensions resource on native builds is **`<extensionsPath>/extensions.json`**:

```42:44:src/vs/platform/userDataProfile/node/userDataProfile.ts
	protected override getDefaultProfileExtensionsLocation(): URI {
		return this.uriIdentityService.extUri.joinPath(URI.file(this.nativeEnvironmentService.extensionsPath).with({ scheme: this.profilesHome.scheme }), 'extensions.json');
	}
```

`ExtensionsProfileScannerService` reads/writes that JSON array of `IStoredProfileExtension` records (`extensionsProfileScannerService.ts:23-27,117-121,226-230,286-292`). Non-default profiles use `joinPath(profile.location, 'extensions.json')` (`userDataProfile.ts:202`).

Scanning of on-disk system/user trees is owned by `ExtensionsScannerService` / `ExtensionsScanner` (`extensionsScannerService.ts:208-254,607-650`).

---

## 5. Hygiene vs `product.json` discrepancy

Upstream OSS hygiene **forbids** shipping `extensionsGallery` in `product.json`:

```93:99:build/hygiene.ts
	const productJson = through(function (file: VinylFile) {
		const product = JSON.parse(file.contents!.toString('utf8'));

		if (product.extensionsGallery) {
			console.error(`product.json: Contains 'extensionsGallery'`);
			errorCount++;
		}
```

Vespra **intentionally** sets `product.json#extensionsGallery` to OpenVSX (`product.json:256-265`). That means:

- A full `npm run hygiene` / hygiene stream that includes `product.json` will **fail** on this check unless the rule is skipped or product is excluded in the Vespra build path.
- Runtime and unit tests already assume gallery config can point at OpenVSX (see `extensionGalleryManifestService.test.ts:26-31` using `https://open-vsx.org/vscode/gallery`).

Treat this as a known fork tension: Microsoft’s marketplace is injected later in their branded builds; Vespra bakes OpenVSX into the repo product file and disables signature enforcement for that gallery.

---

## 6. Diagrams

### 6.1 MainThread ↔ RPCProtocol ↔ ExtHost (actor model)

See [§2.1](#21-actor-architecture-mainthread--rpc--exthost).

### 6.2 OpenVSX query / VSIX download / verify / install

See [§4.3](#43-query--download--verify--extract--profile-install).

---

## Quick reference — critical files

| Concern | Path |
|---|---|
| Host kinds | `src/vs/workbench/services/extensions/common/extensionHostKind.ts` |
| Host manager + RPC wiring | `src/vs/workbench/services/extensions/common/extensionHostManager.ts` |
| Crash tracker | `src/vs/workbench/services/extensions/common/abstractExtensionService.ts` |
| Local process host | `src/vs/workbench/services/extensions/electron-browser/localProcessExtensionHost.ts` |
| UtilityProcess starter | `src/vs/platform/extensions/electron-main/extensionHostStarter.ts` |
| Web worker host | `src/vs/workbench/services/extensions/browser/webWorkerExtensionHost.ts` |
| Remote host | `src/vs/workbench/services/extensions/common/remoteExtensionHost.ts` |
| Extension points / activation schema | `src/vs/workbench/services/extensions/common/extensionsRegistry.ts` |
| RPC framing | `src/vs/workbench/services/extensions/common/rpcProtocol.ts` |
| Proxy IDs / shapes | `src/vs/workbench/api/common/extHost.protocol.ts` |
| Customer decorator | `src/vs/workbench/services/extensions/common/extHostCustomers.ts` |
| `vscode` API factory | `src/vs/workbench/api/common/extHost.api.impl.ts` |
| Proposed API gate | `src/vs/workbench/services/extensions/common/extensions.ts` |
| Proposal catalog | `src/vs/platform/extensions/common/extensionsApiProposals.ts` |
| Gallery HTTP | `src/vs/platform/extensionManagement/common/extensionGalleryService.ts` |
| Gallery manifest / signing caps | `src/vs/platform/extensionManagement/common/extensionGalleryManifestService.ts` |
| Install / extract | `src/vs/platform/extensionManagement/node/extensionManagementService.ts` |
| VSIX download / verify skip | `src/vs/platform/extensionManagement/node/extensionDownloader.ts` |
| Profile `extensions.json` | `src/vs/platform/extensionManagement/common/extensionsProfileScannerService.ts` |
| Scanner | `src/vs/platform/extensionManagement/common/extensionsScannerService.ts` |
| Product gallery + builtins | `product.json` |
| Hygiene gallery ban | `build/hygiene.ts` |
| Vespra Relay theme | `extensions/theme-vespra-relay/` |
| Theme defaults | `src/vs/workbench/services/themes/common/workbenchThemeService.ts` |
