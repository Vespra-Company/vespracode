# `src/vs/base` — Foundation Layer Reference

> Vespra Code 1.150.0 (Code - OSS fork). Citation-backed architectural wiki for reverse-engineering and onboarding.
>
> Scope: everything under `src/vs/base/`. Higher layers (`platform`, `editor`, `workbench`, `sessions`) may import base; base must never import them.
>
> Citation convention: `path:line` means that line in `/agent/repos/vespracode`. Paths are repo-relative.

---

## 1. Role in the stack

`src/vs/base` is the bottom horizontal slice of the product: environment-agnostic utilities, DOM widget primitives, Node helpers, and reusable “parts” (IPC, sandbox preload, SQLite storage, HTTP request plumbing, native context menus). Upstream documents this as the foundation layer (`.github/copilot-instructions.md`). Vespra’s architecture blueprint restates the same contract: base knows nothing about the editor or workbench, and dependencies flow downward only (`docs/vespra/ARCHITECTURE_BLUEPRINT.md`).

| Fact | Evidence |
|---|---|
| Package / product version | `package.json` → `1.150.0`; product branding in `product.json:1-5` (`nameShort: "Vespra"`, `applicationName: "vespra"`) |
| Approx. surface | ~323 non-test `.ts` files + ~184 test `.ts` files under `src/vs/base` |
| Must not import `platform` / `editor` / `workbench` | Enforced by `local/code-import-patterns` target `src/vs/base/~` → restrictions only `vs/base/~` (`eslint.config.js:1648-1652`); verified zero matches for `from 'vs/(platform\|editor\|workbench\|…)'` under `src/vs/base` |

---

## 2. Horizontal target-environment partitions

### 2.1 Physical layout

```
src/vs/base/
├── common/          # Pure JS; runs everywhere (browser, node, worker, electron-*)
│   └── worker/      # Web-worker host/client protocol (lives under common/)
├── browser/         # DOM / window APIs
│   └── ui/          # Widget toolkit (~37 widget folders)
├── node/            # Node.js / native filesystem & process APIs
├── parts/           # Larger reusable subsystems (own layer folders inside)
│   ├── ipc/
│   ├── sandbox/
│   ├── storage/
│   ├── request/
│   └── contextmenu/
└── test/            # Mirrors partitions (common | browser | node)
```

There is **no** top-level `src/vs/base/worker/` directory in this tree. Worker-oriented code for base lives at `src/vs/base/common/worker/` (`webWorker.ts`, `webWorkerBootstrap.ts`). The eslint import-pattern expander still names `worker` as a first-class **layer folder** that *may* appear under any `src/vs/*/~` target (`eslint.config.js:1627-1639`).

Electron-specific base code appears under `parts/*/{electron-browser,electron-main}/`, not under a top-level `src/vs/base/electron-*`.

### 2.2 Layer dependency guarantees (zero upward)

Two complementary rulesets enforce the partitions:

**A. `local/code-layering` — folder → allowed lower layers**

```27:35:eslint.config.js
// The layers of `local/code-layering`: each folder name maps to the layers it may import, besides its own.
const codeLayers = {
	'common': [],
	'node': ['common'],
	'browser': ['common'],
	'electron-browser': ['common', 'browser'],
	'electron-utility': ['common', 'node'],
	'electron-main': ['common', 'node', 'electron-utility'],
};
```

Implication for base:

| Folder | May import | Must not import |
|---|---|---|
| `**/common/**` | only `common` | `browser`, `node`, `electron-*` |
| `**/browser/**` | `common`, `browser` | `node`, `electron-main` |
| `**/node/**` | `common`, `node` | `browser`, `electron-browser` |
| `**/electron-browser/**` | `common`, `browser`, `electron-browser` | `node`, `electron-main` |
| `**/electron-main/**` | `common`, `node`, `electron-utility`, `electron-main` | `browser` |

`common` has an empty allow-list of *other* layers (`eslint.config.js:29`) — that is the “zero upward / zero sideways into native” guarantee for shared code.

**B. `local/code-import-patterns` — module path allow-list**

For base itself, the only permitted internal import roots are other base modules in compatible layers:

```1648:1659:eslint.config.js
{
	'target': 'src/vs/base/~',
	'restrictions': [
		'vs/base/~'
	]
},
{
	'target': 'src/vs/base/parts/*/~',
	'restrictions': [
		'vs/base/~',
		'vs/base/parts/*/~'
	]
},
```

The `/~` template expands each rule across every layer (including `worker`, `electron-browser`, `electron-main`, and their `test/` counterparts) (`eslint.config.js:1623-1643`). When `/~` appears in restrictions, it is rewritten to the *compatible* layer set for the target (comment at `eslint.config.js:1641-1643`). The expander’s worker rule is `worker → {common,worker}` (`.eslint-plugin-local/code-import-patterns.ts:141-148`).

Higher layers may import base; base may not climb:

```1692:1703:eslint.config.js
{
	'target': 'src/vs/platform/*/~',
	'restrictions': [
		'vs/base/~',
		'vs/base/parts/*/~',
		'vs/platform/*/~',
		// ...
	]
},
```

**C. `layersChecker` — native types banned from common/browser/worker**

`build/checker/layersChecker.ts` additionally forbids native-only type names (`INativeHostService`, `IMainProcessService`, …) inside `**/vs/**/common/**`, `**/worker/**`, and `**/browser/**` (`build/checker/layersChecker.ts:74-90`). Electron-main is forbidden from using raw `ipcMain` and must use `validatedIpcMain` instead (`build/checker/layersChecker.ts:92-98`, `68-72`).

### 2.3 Partition architecture diagram

```mermaid
flowchart TB
  subgraph Higher["Higher layers (import base; never imported by base)"]
    PLAT["vs/platform"]
    ED["vs/editor"]
    WB["vs/workbench"]
    SES["vs/sessions"]
  end

  subgraph Base["src/vs/base"]
    direction TB
    COMMON["common/<br/>lifecycle · event · observable<br/>cancellation · URI · async · …"]
    WORKER["common/worker/<br/>IWebWorker protocol"]
    BROWSER["browser/<br/>dom · domSanitize · ui/*"]
    NODE["node/<br/>pfs · processes · zip · ports · crypto"]
    subgraph Parts["parts/*"]
      IPC["ipc/{common,browser,node,electron-*}"]
      SAND["sandbox/{common,electron-browser,node}"]
      STOR["storage/{common,node}"]
      REQ["request/common"]
      CM["contextmenu/{common,electron-*}"]
    end
  end

  PLAT --> COMMON
  ED --> COMMON
  WB --> BROWSER
  SES --> BROWSER

  BROWSER --> COMMON
  NODE --> COMMON
  WORKER --> COMMON
  IPC --> COMMON
  SAND --> COMMON
  STOR --> COMMON
  STOR --> NODE
  REQ --> COMMON
  CM --> COMMON

  BROWSER -.->|"❌ forbidden"| NODE
  COMMON -.->|"❌ forbidden"| BROWSER
  COMMON -.->|"❌ forbidden"| NODE
  COMMON -.->|"❌ forbidden"| PLAT
```

---

## 3. Core reactive & lifecycle primitives

### 3.1 `IDisposable` / `Disposable` / `DisposableStore` / `MutableDisposable`

File: `src/vs/base/common/lifecycle.ts`.

| Primitive | Lines | Contract |
|---|---|---|
| `IDisposable` | `lifecycle.ts:312-314` | Single method `dispose(): void` |
| `toDisposable(fn)` | `lifecycle.ts:405-407` | Wraps a cleanup function |
| `combinedDisposable(...ds)` | `lifecycle.ts:371-375` | One parent that disposes many children |
| `DisposableStore` | `lifecycle.ts:416+` | Preferred multi-disposable bag; disposing the store disposes all members; adds after dispose dispose immediately |
| `Disposable` (abstract) | `lifecycle.ts:526-557` | Owns a private `DisposableStore`; subclasses call `this._register(o)` |
| `MutableDisposable<T>` | `lifecycle.ts:565+` | Holds one replaceable disposable; setting a new value disposes the previous |
| `DisposableMap` / `DisposableSet` / `DisposableResourceMap` | `lifecycle.ts:757+`, `855+`, `970+` | Keyed disposable collections |

Leak tracking is opt-in via `TRACK_DISPOSABLES` / `IDisposableTracker` (`lifecycle.ts:16-47`, `86-118`).

**Usage pattern:** every event subscription, IPC listen handle, DOM listener, and timer must end up in a store (typically `this._register(...)` on a `Disposable` subclass). Emitting without ownership is the main leak source the tracker exists to catch.

### 3.2 `Event` / `Emitter` / `Relay`

File: `src/vs/base/common/event.ts`.

`Event<T>` is a **function type**, not a class — subscribe by calling it:

```46:48:src/vs/base/common/event.ts
export interface Event<T> {
	(listener: (e: T) => unknown, thisArgs?: any, disposables?: IDisposable[] | DisposableStore): IDisposable;
}
```

The `Event` namespace (`event.ts:50+`) provides combinators: `None`, `once`, `map`, `filter`, `debounce`, `buffer`, `any`, `latch`, `fromPromise`, `fromDOMEventEmitter`, `toPromise`, … Many combinators require a `DisposableStore` when the returned event is public, to avoid leaking a listener on the upstream event (documented e.g. at `event.ts:77-79`, `134-136`).

`Emitter<T>` (`event.ts:1170+`) owns the listener list and exposes:

- `get event(): Event<T>` (`event.ts:1263`)
- `fire(event: T): void` (`event.ts:1411`)

Variants: `AsyncEmitter` (`1486`), `PauseableEmitter` (`1544`), `DebounceEmitter` (`1595`), `MicrotaskEmitter` (`1621`), plus `EventMultiplexer` (`1672`) and `EventBufferer` (`1802`).

`Relay<T>` (`event.ts:1878-1910`) is a repluggable forwarder: set `relay.input = someEvent` and consumers listen to `relay.event`. Used heavily by IPC connection hubs when the upstream protocol changes.

### 3.3 Fine-grained observables

Public facade: `src/vs/base/common/observable.ts` re-exports only from `observableInternal` and instructs callers to import from the facade:

```6:8:src/vs/base/common/observable.ts
// This is a facade for the observable implementation. Only import from here!

export * from './observableInternal/index.js';
```

Implementation index: `src/vs/base/common/observableInternal/index.ts` (exports `autorun*`, `derived*`, `observableValue`, `transaction`, `observableFromEvent`, …).

| API | Definition | Role |
|---|---|---|
| `IObservable<T>` | `observableInternal/base.ts:15` | Readable reactive value; extends `IObservableWithChange<T, unknown>` (`base.ts:26+`) with `get`, `read`, `addObserver`, `map`, … |
| `ISettableObservable<T>` | `base.ts:193` | Observable + setter |
| `observableValue(name\|owner, initial)` | `observables/observableValue.ts:21-23` | Creates a settable box (`ObservableValue` class at `:33`) |
| `derived(computeFn)` | `observables/derived.ts:20-22` | Lazy computed observable; tracks dependencies via `IReader` |
| `autorun(fn)` | `reactions/autorun.ts:19` | Runs `fn` whenever read observables change; returns `IDisposable` |
| `transaction(fn)` | `transaction.ts:16` | Batches sets so observers recompute once |

Related ESLint rules keep reactive code honest: `local/code-no-reader-after-await`, `local/code-no-accessor-after-await`, `local/code-no-observable-get-in-reactive-context` (`eslint.config.js:117-119`).

Bridge to classic events: `observableFromEvent` (`observables/observableFromEvent.ts:15+`) and `Event`-side consumption of observables (imported at `event.ts:13`).

### 3.4 `CancellationToken` / `CancellationTokenSource`

File: `src/vs/base/common/cancellation.ts`.

```10:26:src/vs/base/common/cancellation.ts
export interface CancellationToken {
	readonly isCancellationRequested: boolean;
	readonly onCancellationRequested: (listener: (e: void) => unknown, thisArgs?: unknown, disposables?: IDisposable[]) => IDisposable;
}
```

Namespace helpers (`cancellation.ts:33-121`):

- `CancellationToken.None` / `.Cancelled` — frozen singletons (`:50-58`)
- `isCancellationToken`, `throwIfCanceled`
- `any(tokens, lifetime)` — cancel when any input cancels (`:70-93`)
- `fromAbortSignal` / `toAbortSignal` — DOM `AbortSignal` interop (`:98-120`)

`CancellationTokenSource` (`:160+`) lazily creates a `MutableToken`, optionally links to a parent token (`:165-167`), and exposes `token`, `cancel()`, `dispose(cancel?)`.

### 3.5 `URI`

File: `src/vs/base/common/uri.ts`. RFC 3986 components with VS Code-specific `fsPath` and marshalling support.

```102:119:src/vs/base/common/uri.ts
export class URI implements UriComponents {
	static isUri(thing: unknown): thing is URI { /* … */ }
	// …
}
```

Key API surface:

| Member | Lines |
|---|---|
| `fsPath` getter | `uri.ts:209` |
| `URI.parse` | `uri.ts:271` |
| `URI.file` | `uri.ts:307` |
| `URI.from` | `uri.ts:341` |
| `URI.joinPath` | `uri.ts:360` |
| `toString` | `uri.ts:386` |
| `URI.revive` (IPC revive) | `uri.ts:404-408` |
| `UriComponents` | `uri.ts:426` |

`ProxyChannel` auto-revives `URI` across IPC unless `disableMarshalling` is set (`parts/ipc/common/ipc.ts:1125-1126`, `1201-1206`).

---

## 4. Reusable `parts/` subsystems

### 4.1 `parts/ipc` — channel IPC over pluggable transports

#### 4.1.1 Core abstractions (`parts/ipc/common/ipc.ts`)

| Type | Lines | Role |
|---|---|---|
| `IChannel` | `ipc.ts:25-28` | Client: `call(command, arg?, token?)` → `Promise`; `listen(event, arg?)` → `Event` |
| `IServerChannel<TContext>` | `ipc.ts:35-38` | Server: same methods plus a `ctx` first argument |
| `IMessagePassingProtocol` | `ipc.ts:99-106` | Byte transport: `send(VSBuffer)` + `onMessage` |
| `ChannelServer` | `ipc.ts:332+` | Registers named server channels; answers promise/event requests |
| `ChannelClient` | `ipc.ts:542+` | Creates client `IChannel` proxies; multiplexes request IDs |
| `IPCServer` | `ipc.ts:828+` | Hub: many connections, each gets a `ChannelServer`+`ChannelClient` |
| `IPCClient` | `ipc.ts:1015+` | Dual role (client + server) on one protocol; sends context on connect |
| `ProxyChannel.fromService` | `ipc.ts:1152` | Reflect a service object into an `IServerChannel` |
| `ProxyChannel.toService` | `ipc.ts:1235` | Reflect an `IChannel` into a typed Proxy (methods + `onX` events) |

Wire protocol request types: Promise / PromiseCancel / EventListen / EventDispose (`ipc.ts:40-45`); responses: Initialize / PromiseSuccess / PromiseError / EventFire (`ipc.ts:66-72`).

`ProxyChannel` restrictions (documented at `ipc.ts:1124-1130`): marshalls `URI`/`RegExp` by default; events must be named `onUpperCase`; `CancellationToken` is not auto-proxied.

#### 4.1.2 Transports

| Transport | Path | Notes |
|---|---|---|
| MessagePort (common) | `parts/ipc/common/ipc.mp.ts` | `Protocol` wraps `postMessage`/`message` (`:42-66`); `Client extends IPCClient` (`:71-80`) |
| MessagePort (browser) | `parts/ipc/browser/ipc.mp.ts` | Thin `Client` over DOM `MessagePort` (`:12-21`) |
| MessagePort (electron-browser) | `parts/ipc/electron-browser/ipc.mp.ts` | `acquirePort` via preload `ipcMessagePort` (`:37-46`) |
| Socket / WebSocket (common) | `parts/ipc/common/ipc.net.ts` | `Protocol` (`:547`), `Client` (`:591`), `PersistentProtocol` (`:816`), diagnostics enums (`:11-50`) |
| Node sockets / WS upgrade | `parts/ipc/node/ipc.net.ts` | `upgradeToISocket` HTTP→WS handshake (`:23-87`); `NodeSocket` (`:98`); `WebSocketNodeSocket` (`:293`); `Server extends IPCServer` (`:812`) |
| Electron IPC | `parts/ipc/electron-main/ipc.electron.ts`, `electron-browser/ipc.electron.ts` | Electron `ipcMain`/`ipcRenderer` framed as `IMessagePassingProtocol` |
| Child process | `parts/ipc/node/ipc.cp.ts` | Fork-based IPC client/server |

WebSocket framing helpers live in `parts/ipc/common/webSocketFraming.ts` (imported by the Node net transport at `ipc.net.ts:21`).

#### 4.1.3 `validatedIpcMain`

```13:36:src/vs/base/parts/ipc/electron-main/ipcMain.ts
class ValidatedIpcMain implements Event.NodeEventEmitter {
	// …
	on(channel: string, listener: ipcMainListener): this {
		const wrappedListener = (event, ...args) => {
			if (this.validateEvent(channel, event)) {
				listener(event, ...args);
			}
		};
		electron.ipcMain.on(channel, wrappedListener);
		return this;
	}
}
```

Validation (`ipcMain.ts:106-148`): channel must start with `vscode:`; sender URL host must be `VSCODE_AUTHORITY` (or localhost in `VSCODE_DEV`); sender must be a main frame. Exported as:

```151:158:src/vs/base/parts/ipc/electron-main/ipcMain.ts
/**
 * A drop-in replacement of `ipcMain` that validates the sender of a message
 * …
 * @deprecated direct use of Electron IPC is not encouraged. We have utilities in place
 * to create services on top of IPC, see `ProxyChannel` for more information.
 */
export const validatedIpcMain = new ValidatedIpcMain();
```

### 4.2 `parts/sandbox` — Electron preload + safe renderer globals

| File | Role |
|---|---|
| `parts/sandbox/common/sandboxTypes.ts` | `ISandboxConfiguration` (`:21-78`): `windowId`, `appRoot`, `userEnv`, `product`, `zoomLevel`, `codeCachePath`, `nls`, optional `cssModules` |
| `parts/sandbox/electron-browser/preload.ts` | Main-window preload IIFE |
| `parts/sandbox/electron-browser/preload-aux.ts` | Aux-window preload (smaller surface) |
| `parts/sandbox/electron-browser/globals.ts` | Typed accessors for `globalThis.vscode.*` |

**Safe `ipcRenderer` wrappers** — every send/invoke/on path calls `validateIPC`, which requires `channel.startsWith('vscode:')` (`preload.ts:16-22`, wrappers at `:110-146`).

**Configuration bootstrap** (`preload.ts:40-67`): read `--vscode-window-config=<channel>` from `process.argv`, `ipcRenderer.invoke` that channel, apply `userEnv` and zoom.

**Expose to renderer:**

```250:255:src/vs/base/parts/sandbox/electron-browser/preload.ts
try {
	// Use `contextBridge` APIs to expose globals to VSCode
	contextBridge.exposeInMainWorld('vscode', globals);
} catch (error) {
	console.error(error);
}
```

Exposed `globals` include `ipcRenderer`, `ipcMessagePort`, `webFrame`, `webUtils`, sandboxed `process`, and `context` (`preload.ts:103-248`). `globals.ts:129-135` then binds:

```129:135:src/vs/base/parts/sandbox/electron-browser/globals.ts
const vscodeGlobal = (globalThis as unknown as ISandboxGlobal).vscode;
export const ipcRenderer: IpcRenderer = vscodeGlobal.ipcRenderer;
export const ipcMessagePort: IpcMessagePort = vscodeGlobal.ipcMessagePort;
export const webFrame: WebFrame = vscodeGlobal.webFrame;
export const process: ISandboxNodeProcess = vscodeGlobal.process;
export const context: ISandboxContext = vscodeGlobal.context;
export const webUtils: WebUtils = vscodeGlobal.webUtils;
```

`preload-aux.ts` exposes a reduced `vscode` with only `ipcRenderer.send/invoke` and `webFrame.setZoomLevel` (`preload-aux.ts:18-57`, expose at `:52-56`).

### 4.3 `parts/storage` — SQLite key/value

Common contracts (`parts/storage/common/storage.ts`):

- `IStorageDatabase` — `getItems` / `updateItems` / `optimize` / `close` (`:45-55`)
- `IUpdateRequest` — `insert?: Map<string,string>`, `delete?: Set<string>` (`:29-32`)
- Higher-level `IStorage` with typed get/set and `onDidChangeStorage` (`:77+`)

Node implementation: `SQLiteStorageDatabase` in `parts/storage/node/storage.ts`.

```40:66:src/vs/base/parts/storage/node/storage.ts
export class SQLiteStorageDatabase implements IStorageDatabase {
	static readonly IN_MEMORY_PATH = ':memory:';
	// …
	constructor(private readonly path: string, options: ISQLiteStorageDatabaseOptions = Object.create(null)) {
		// …
		this.whenConnected = this.connect(this.path);
	}
}
```

- Imports `@vscode/sqlite3` types (`storage.ts:13`) and dynamically loads it on connect (`:330`).
- Schema: `CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);` (`:343`).
- Reads: `SELECT * FROM ItemTable` (`:73`).
- Upserts: `INSERT INTO ItemTable VALUES … ON CONFLICT (key) DO UPDATE SET value = excluded.value …` (`:119`).
- Optional WAL / busy timeout pragmas (`:344-350`).

This is the backing store behind `state.vscdb` files used by platform storage (see blueprint § persistence).

### 4.4 `parts/request`

Common HTTP request shapes in `parts/request/common/request.ts`: `IRequestOptions` (`:38-62`), `IRequestContext` with `stream: VSBufferReadableStream` (`:73-80`), `OfflineError` (`:20-25`). Implementations: `requestImpl.ts`, `fetch.ts`. Tests under `parts/request/test/{common,electron-main}/`.

### 4.5 `parts/contextmenu`

Serializable menu DTO + IPC channel names:

```41:42:src/vs/base/parts/contextmenu/common/contextmenu.ts
export const CONTEXT_MENU_CHANNEL = 'vscode:contextmenu';
export const CONTEXT_MENU_CLOSE_CHANNEL = 'vscode:onCloseContextMenu';
```

Electron-browser and electron-main folders host the popup bridge that shows native menus from the renderer via those channels.

### 4.6 IPC / reactive dataflow diagram

```mermaid
sequenceDiagram
  participant Svc as Service object<br/>(platform / workbench)
  participant From as ProxyChannel.fromService
  participant Srv as ChannelServer / IPCServer
  participant Proto as IMessagePassingProtocol<br/>(MessagePort · Socket · Electron)
  participant Cli as ChannelClient / IPCClient
  participant To as ProxyChannel.toService
  participant UI as Renderer consumer

  Svc->>From: methods + onDidX events
  From->>Srv: IServerChannel
  Note over Srv,Cli: Promise = RequestType 100<br/>EventListen = 102
  UI->>To: proxy.method(args)
  To->>Cli: channel.call(command, args)
  Cli->>Proto: VSBuffer frame
  Proto->>Srv: onMessage
  Srv->>From: call(ctx, command, args)
  From->>Svc: method(...revivedArgs)
  Svc-->>From: Promise / Event
  From-->>Srv: result
  Srv-->>Proto: PromiseSuccess / EventFire
  Proto-->>Cli: onMessage
  Cli-->>To: resolve / Event
  To-->>UI: awaited value / listener

  Note over UI,Svc: CancellationTokenSource cancels in-flight<br/>call via PromiseCancel (101) when supported<br/>by the manual channel, not ProxyChannel
```

Sandbox path into the same graph: renderer → `contextBridge` `vscode.ipcRenderer` / `ipcMessagePort` (`preload.ts:250-252`) → main `validatedIpcMain` or MessagePort handoff (`electron-browser/ipc.mp.ts:37-46`) → `IMessagePassingProtocol`.

---

## 5. Base UI widget toolkit (`browser/ui`)

### 5.1 DOM foundation

| Module | Role | Citations |
|---|---|---|
| `browser/dom.ts` | Multi-window registry, listeners, scheduling, builders; imports observables for reactive DOM helpers | Window registry `dom.ts:33-80`; imports from `../common/observable.js` at `:21` |
| `browser/domSanitize.ts` | HTML sanitization via vendored DOMPurify; `sanitizeHtml` | Allowlist `basicMarkupHtmlTags` (`:15+`); `sanitizeHtml` (`:257`); eslint forces this over raw `dompurify*` (`eslint.config.js:1509-1512`) |
| `browser/fastDomNode.ts` | Low-allocation DOM wrapper used by the editor view | — |
| `browser/markdownRenderer.ts` | Safe markdown → DOM | — |
| `browser/ui/codicons/` | Codicon CSS + styles (`codiconStyles.ts` imports `codicon.css`) | Icon registry data in `common/codicons.ts`, `codiconsLibrary.ts`, `codiconsMetadata.ts` |

### 5.2 Lists & virtualization

| Widget | File | Notes |
|---|---|---|
| `ListView<T>` | `browser/ui/list/listView.ts:299` | “virtual scrolling engine”; only viewport rows rendered (`:290-298`) |
| `List<T>` | `browser/ui/list/listWidget.ts:1428` | Selection, focus, DND, keyboard nav over `ListView` |
| `WorkbenchList<T>` | **Not in base** — `src/vs/platform/list/browser/listService.ts:254` | DI-aware subclass of `List` with workbench context keys; base stops at `List` |

### 5.3 Trees

| Widget | File |
|---|---|
| `AbstractTree` | `browser/ui/tree/abstractTree.ts:2830` |
| `ObjectTree` | `browser/ui/tree/objectTree.ts:38` |
| `AsyncDataTree` | `browser/ui/tree/asyncDataTree.ts:531` |
| `ObjectTreeModel` | `browser/ui/tree/objectTreeModel.ts:27` |

Trees compose list virtualization with hierarchical models (compress/expand, async children, find/filter).

### 5.4 Layout: SplitView, Grid, Sash

| Widget | File | Notes |
|---|---|---|
| `Sash` | `browser/ui/sash/sash.ts:251` | Draggable separator; orthogonal/corner linking |
| `SplitView` | `browser/ui/splitview/splitview.ts:439` | Flex-like multi-view layout with snap/hide/swap (`:430-437`) |
| `Grid` / `GridView` | `browser/ui/grid/grid.ts:222`, `gridview.ts:1056` | 2D sash layout built on split views |

### 5.5 Actions, inputs, chrome

| Widget | File |
|---|---|
| `ActionBar` | `browser/ui/actionbar/actionbar.ts:67` |
| `SelectBox` (+ Native / Custom) | `browser/ui/selectBox/selectBox.ts:103`, `selectBoxNative.ts:15`, `selectBoxCustom.ts:105` |
| `HoverWidget` | `browser/ui/hover/hoverWidget.ts:23` (`.monaco-hover` DOM at `:33-39`) |
| Button / Toggle / Toolbar / Menu / Dialog / … | sibling folders under `browser/ui/` (37 entries including `widget.ts`) |

Codicons: `common/codicons.ts` builds the `Codicon` map from `codiconsLibrary`; browser styles load the icon font CSS (`browser/ui/codicons/codiconStyles.ts:6-7`).

---

## 6. Node utilities (`src/vs/base/node`)

| Module | Purpose | Citations |
|---|---|---|
| `pfs.ts` | Promise FS helpers: `rimraf` (UNLINK/MOVE), `readdir`, `SymlinkSupport`, atomic `rename`, recursive `copy`, queued writes (`Promises` API) | `RimRafMode` `pfs.ts:21-34`; `rimraf` `:45-60` |
| `processes.ts` | Child-process helpers, queued IPC sender, terminate helpers | `createQueuedSender` `processes.ts:37+`; re-exports common process types `:17` |
| `zip.ts` | Zip extract/create via `yauzl` / `yazl` | type import `:16`; dynamic `yauzl` `:167`; `yazl` `:264` |
| `crypto.ts` | SHA-256 file checksum verification | `checksum` `crypto.ts:10-38` |
| `ports.ts` | `findFreePort(start, retries, timeout, stride?)` | `ports.ts:12-30` |
| `powershell.ts`, `shell.ts`, `ps.ts`, `unc.ts`, `id.ts`, `nls.ts`, `profiling.ts`, `nodeStreams.ts`, `osReleaseInfo.ts`, … | Platform/process introspection | — |
| `common/zip.ts` | **Browser-safe** in-memory uncompressed ZIP builder (no Node) | `createZip` `common/zip.ts:26-27` |

**Tar:** `tar` is on the Node allow-list in eslint (`eslint.config.js:1574`) for the wider codebase, but **no** `src/vs/base` module imports `tar` today. Archive work in base Node is zip-only (`yauzl`/`yazl`).

---

## 7. Worker support inside base

`src/vs/base/common/worker/webWorker.ts` defines the worker messaging protocol (`IWebWorker` at `:16-21`, request/reply/event message types at `:36+`) used by Monaco/editor workers and other off-thread work. Because it sits under `common/`, it may not import `browser` or `node` APIs — only portable primitives (`event`, `lifecycle`, `platform.isWeb`, etc., imports at `:6-11`).

Bootstrap helper: `common/worker/webWorkerBootstrap.ts`.

---

## 8. Cross-cutting design rules (how base is meant to be used)

1. **Own your disposables.** Prefer `Disposable` subclasses + `_register`, or an explicit `DisposableStore`. Public `Event` combinators need a store (`event.ts` notes).
2. **Prefer `ProxyChannel` over raw Electron IPC.** `validatedIpcMain` itself is marked deprecated in favor of channel services (`ipcMain.ts:155-156`).
3. **Sanitize untrusted HTML** through `domSanitize.sanitizeHtml`, never raw DOMPurify (`eslint.config.js:1509-1512`).
4. **Import observables from `vs/base/common/observable.js`**, not deep `observableInternal/*` (`observable.ts:6-8`; deep-import rule at `eslint.config.js:125`).
5. **Keep `common` pure.** No `fs`, no `document`, no `electron` — enforced by layering + import patterns.
6. **Channel names for Electron bridges start with `vscode:`** (preload `validateIPC`, `validatedIpcMain.validateEvent`, contextmenu constants).

---

## 9. Vespra fork touchpoints in `src/vs/base`

**Verdict: `src/vs/base` is upstream-clean for Vespra purposes.**

Evidence gathered on this tree (Vespra Code 1.150.0):

| Check | Result |
|---|---|
| Case-insensitive search for `vespra` / `Vespra` / `VESPRA` under `src/vs/base` | **No matches** |
| Search for `anysphere` / fork brand markers | **No matches** (only incidental English “cursor” / IndexedDB cursor) |
| Imports of `vs/platform`, `vs/editor`, `vs/workbench`, `vs/code`, `vs/server` from base | **No matches** |
| `product.json` branding (`vespra`, `.vespra`) | Lives **outside** `src/vs/base`; base only types `applicationName` on `IProductConfiguration` (`common/product.ts`) |
| Git history touching `src/vs/base` | Dominated by upstream merges (`Merge upstream Code OSS 1.150.0 into Vespra Code`, etc.); no Vespra-branded feature commits targeting base |

Fork deltas for Vespra land in product config, workbench/sessions/agent-host, marketplace wiring, etc. — not in the foundation layer. Treat `src/vs/base` as merge-friendly upstream Code OSS surface when porting or diffing.

---

## 10. Quick file index

| Concern | Primary path |
|---|---|
| Lifecycle | `src/vs/base/common/lifecycle.ts` |
| Events | `src/vs/base/common/event.ts` |
| Observables | `src/vs/base/common/observable.ts` → `observableInternal/` |
| Cancellation | `src/vs/base/common/cancellation.ts` |
| URI | `src/vs/base/common/uri.ts` |
| DOM / sanitize | `src/vs/base/browser/dom.ts`, `domSanitize.ts` |
| Widgets | `src/vs/base/browser/ui/*` |
| IPC core | `src/vs/base/parts/ipc/common/ipc.ts` |
| IPC MessagePort | `parts/ipc/common/ipc.mp.ts`, `browser/ipc.mp.ts`, `electron-browser/ipc.mp.ts` |
| IPC sockets | `parts/ipc/common/ipc.net.ts`, `parts/ipc/node/ipc.net.ts` |
| validated ipcMain | `parts/ipc/electron-main/ipcMain.ts` |
| Sandbox preload | `parts/sandbox/electron-browser/preload.ts`, `preload-aux.ts` |
| Sandbox types/globals | `parts/sandbox/common/sandboxTypes.ts`, `electron-browser/globals.ts` |
| SQLite storage | `parts/storage/node/storage.ts` |
| Request | `parts/request/common/request.ts` |
| Context menu | `parts/contextmenu/common/contextmenu.ts` |
| Node FS / zip / ports / crypto | `src/vs/base/node/pfs.ts`, `zip.ts`, `ports.ts`, `crypto.ts` |
| Layer eslint | `eslint.config.js` (`codeLayers`, `code-import-patterns`) |
| Native-type checker | `build/checker/layersChecker.ts` |

---

## 11. Related wiki / docs

- `docs/vespra/ARCHITECTURE_BLUEPRINT.md` — whole-product architecture (§4.1 summarizes base)
- `docs/vespra/AGENT_ONBOARDING.md` — fork workflow; layer table includes `src/vs/base`
- `.github/copilot-instructions.md` — upstream agent guidance for the monorepo
