# Platform Layer (`src/vs/platform/`) — Vespra Code 1.150.0

Citation-backed architectural reference for the shared platform layer. Every claim cites verified `path:line` locations in this tree. Deep Agent Host internals are intentionally out of scope (see `src/vs/platform/agentHost/AGENTS.md`); this page only records how `agentHost` sits inside `platform`.

**Product context.** Vespra Code is identified in `product.json` (`nameLong: "Vespra Code"`, `applicationName: "vespra"`, `dataFolderName: ".vespra"`, `sharedDataFolderName: ".vespra-shared"`) at `product.json:2`–`product.json:6`, and ships as package version `1.150.0` (`package.json:3`).

---

## 0. What `platform` is

`src/vs/platform/` is the process-agnostic service layer above `src/vs/base/`. It owns:

- Decorator-based dependency injection
- Contribution registries (commands, menus, keybindings, configuration)
- Persistence (storage, files, profiles, configuration, product/env/policy)
- Cross-process IPC service stubs
- Window / lifecycle / utility-process orchestration (Electron main)
- Extension gallery & management contracts
- Secrets / encryption
- Telemetry plumbing (disabled at product level in Vespra)
- The Agent Host *starter* surface that forks the utility process

Layering is fixed: `platform` depends on `base` only; workbench/editor/sessions/code depend on `platform` (`docs/vespra/ARCHITECTURE_BLUEPRINT.md` §3.3).

Top-level folders under `src/vs/platform/` include (non-exhaustive): `instantiation/`, `registry/`, `commands/`, `actions/`, `keybinding/`, `configuration/`, `storage/`, `files/`, `userDataProfile/`, `product/`, `environment/`, `policy/`, `secrets/`, `encryption/`, `telemetry/`, `extensionManagement/`, `windows/`, `lifecycle/`, `ipc/`, `utilityProcess/`, `agentHost/`, plus many domain services (log, request, remote, terminal, …).

---

## 1. Dependency Injection engine

Primary files:

| File | Role |
|---|---|
| `src/vs/platform/instantiation/common/instantiation.ts` | Decorators, service IDs, `IInstantiationService` API |
| `src/vs/platform/instantiation/common/serviceCollection.ts` | Mutable `ServiceIdentifier → instance\|SyncDescriptor` map |
| `src/vs/platform/instantiation/common/descriptors.ts` | `SyncDescriptor` |
| `src/vs/platform/instantiation/common/instantiationService.ts` | Resolver, cycle detection, delayed proxies |
| `src/vs/platform/instantiation/common/graph.ts` | Dependency graph used during instantiation |
| `src/vs/platform/instantiation/common/extensions.ts` | Global `registerSingleton` registry |

### 1.1 Service identifiers: `createDecorator`, `_util.serviceIds`, `storeServiceDependency`

`_util.serviceIds` is a global `Map<string, ServiceIdentifier>` that deduplicates decorator functions by string id (`instantiation.ts:14`).

`createDecorator<T>(serviceId)` (`instantiation.ts:109`–`instantiation.ts:126`):

1. Returns the existing identifier if `serviceIds` already has `serviceId` (`instantiation.ts:111`–`instantiation.ts:112`).
2. Otherwise builds a parameter decorator function that, when applied as `@IFooService`, calls `storeServiceDependency` (`instantiation.ts:115`–`instantiation.ts:119`).
3. Sets `id.toString()` to the string service id and stores it in `_util.serviceIds` (`instantiation.ts:122`–`instantiation.ts:124`).

`storeServiceDependency` (`instantiation.ts:97`–`instantiation.ts:104`) stamps metadata onto the constructor:

- `$di$target` (`DI_TARGET`) marks the constructor that owns the dependency list
- `$di$dependencies` (`DI_DEPENDENCIES`) is `{ id, index }[]` of injected parameters

`_util.getServiceDependencies(ctor)` reads that list (`instantiation.ts:19`–`instantiation.ts:21`). Service interfaces carry `_serviceBrand: undefined` so TypeScript can brand them (`instantiation.ts:31`, `instantiation.ts:54`).

`IInstantiationService` itself is registered via `createDecorator('instantiationService')` (`instantiation.ts:41`) and exposes `createInstance`, `invokeFunction`, `createChild`, and `dispose` (`instantiation.ts:52`–`instantiation.ts:85`).

### 1.2 `ServiceCollection` and `SyncDescriptor`

`ServiceCollection` (`serviceCollection.ts:9`–`serviceCollection.ts:41`) is a `Map` of `ServiceIdentifier → T | SyncDescriptor<T>` with `set` / `has` / `get` / `clone`. Instantiation services clone or own a collection so child containers can override parents without mutating them (`serviceCollection.ts:38`–`serviceCollection.ts:40`).

`SyncDescriptor<T>` (`descriptors.ts:6`–`descriptors.ts:17`) holds:

- `ctor` — the implementation class
- `staticArguments` — leading non-service constructor args
- `supportsDelayedInstantiation` — when true, DI returns a lazy Proxy (see §1.4)

### 1.3 Instantiation sequence (`_createInstance` / `_createAndCacheServiceInstance`)

```mermaid
sequenceDiagram
    participant Caller
    participant IS as InstantiationService
    participant SC as ServiceCollection
    participant Graph as Graph Triple
    participant Ctor as Target ctor

    Caller->>IS: get(id) / createInstance / invokeFunction
    IS->>SC: _getServiceInstanceOrDescriptor(id)
    alt already an instance
        SC-->>IS: T
        IS-->>Caller: T
    else SyncDescriptor
        IS->>IS: _safeCreateAndCacheServiceInstance
        Note over IS,Graph: Build dependency graph; roots-first create
        loop while graph has roots
            IS->>IS: _createServiceInstanceWithOwner
            alt supportsDelayedInstantiation
                IS->>Ctor: GlobalIdleValue + Proxy (lazy)
            else eager
                IS->>Ctor: _createInstance (Reflect.construct)
            end
            IS->>SC: _setCreatedServiceInstance(id, instance)
            IS->>Graph: removeNode
        end
        IS-->>Caller: cached T
    end
```

**Resolve path.** `_getOrCreateServiceInstance` (`instantiationService.ts:184`–`instantiationService.ts:195`) looks up the collection (walking to `_parent` if needed via `_getServiceInstanceOrDescriptor`, `instantiationService.ts:175`–`instantiationService.ts:182`). A live instance is returned; a `SyncDescriptor` goes through `_safeCreateAndCacheServiceInstance`.

**Recursion guard.** `_activeInstantiations` rejects re-entrant creation of the same id (`instantiationService.ts:197`–`instantiationService.ts:209`).

**Graph construction.** `_createAndCacheServiceInstance` (`instantiationService.ts:212`–`instantiationService.ts:280`):

1. Builds a `Graph<Triple>` keyed by `id.toString()` (`instantiationService.ts:215`).
2. DFS-expands each descriptor’s constructor dependencies via `_util.getServiceDependencies` (`instantiationService.ts:236`–`instantiationService.ts:250`).
3. Heuristic cycle tripwire: `cycleCount > 1000` throws `CyclicDependencyError` (`instantiationService.ts:231`–`instantiationService.ts:233`, error at `instantiationService.ts:21`–`instantiationService.ts:26` using `Graph.findCycleSlow` from `graph.ts:86`–`graph.ts:110`).
4. Instantiates in topological order: while `graph.roots()` is non-empty, create each root’s service and remove the node (`instantiationService.ts:254`–`instantiationService.ts:277`). Empty graph with remaining nodes ⇒ cycle (`instantiationService.ts:259`–`instantiationService.ts:262`).

**Constructor injection.** `_createInstance` (`instantiationService.ts:134`–`instantiationService.ts:163`) sorts DI deps by parameter index, resolves each via `_getOrCreateServiceInstance`, aligns static args with the first service parameter index, then `Reflect.construct(ctor, args.concat(serviceArgs))`.

### 1.4 Delayed instantiation: `GlobalIdleValue` + `Proxy`

When `supportsDelayedInstantiation` is true (`instantiationService.ts:292`–`instantiationService.ts:384`):

1. A child `InstantiationService` is created so the delayed service’s own dependencies resolve in a scoped graph (`instantiationService.ts:300`–`instantiationService.ts:301`).
2. A `GlobalIdleValue` factory actually constructs the instance on first use / idle (`instantiationService.ts:315`–`instantiationService.ts:332`).
3. A `Proxy` is returned immediately (`instantiationService.ts:333`–`instantiationService.ts:383`). Before init, `onDid*` / `onWill*` event properties buffer early listeners (`instantiationService.ts:336`–`instantiationService.ts:358`); method access forces `idle.value` and binds functions.

Eager path simply `_createInstance`s and tracks the result for dispose (`instantiationService.ts:293`–`instantiationService.ts:297`).

### 1.5 `invokeFunction` and `createChild`

`invokeFunction` (`instantiationService.ts:89`–`instantiationService.ts:114`) builds a short-lived `ServicesAccessor` whose `get` calls `_getOrCreateServiceInstance`, then invokes `fn(accessor, ...args)`. After return, further `accessor.get` throws (`instantiationService.ts:98`–`instantiationService.ts:100`).

`createChild` (`instantiationService.ts:73`–`instantiationService.ts:87`) constructs a child `InstantiationService` with a new `ServiceCollection`, the same `_strict` flag, and `this` as `_parent`. Children are tracked for dispose; disposing a child does not dispose the parent (`instantiation.ts:78`–`instantiation.ts:82`).

### 1.6 `registerSingleton` and `InstantiationType`

`InstantiationType` (`extensions.ts:11`–`extensions.ts:23`):

- `Eager = 0` — instantiate as soon as a consumer depends on it
- `Delayed = 1` — instantiate when first used (preferred)

`registerSingleton` (`extensions.ts:25`–`extensions.ts:33`) pushes `[ServiceIdentifier, SyncDescriptor]` into a module-private `_registry`. Passing a ctor wraps it in `new SyncDescriptor(ctor, [], Boolean(supportsDelayedInstantiation))` — so `InstantiationType.Delayed` (1) becomes `supportsDelayedInstantiation: true`.

`getSingletonServiceDescriptors()` returns that registry (`extensions.ts:35`–`extensions.ts:37`).

**Workbench wiring.** `Workbench` loads all contributed descriptors into its `ServiceCollection` then constructs `InstantiationService` (`src/vs/workbench/browser/workbench.ts:187`–`workbench.ts:192`). Main-process bootstrap builds a smaller explicit collection and `new InstantiationService(services, true)` (`src/vs/code/electron-main/main.ts:165`–`main.ts:296`).

---

## 2. Core registries

### 2.1 Platform `Registry`

`src/vs/platform/registry/common/platform.ts` exports a singleton `Registry: IRegistry` (`platform.ts:63`) backed by `Map<string, any>` (`platform.ts:34`). API: `add(id, data)`, `knows(id)`, `as<T>(id)` (`platform.ts:9`–`platform.ts:50`). Contribution registries (configuration, keybindings, …) call `Registry.add(...)` at module load.

### 2.2 `CommandsRegistry`

`src/vs/platform/commands/common/commands.ts`:

- `ICommandService` decorator id `'commandService'` (`commands.ts:15`)
- `CommandsRegistry` stores commands in `Map<string, LinkedList<ICommand>>` so later registrations override earlier ones while disposables can restore prior handlers (`commands.ts:67`–`commands.ts:147`)
- Handlers receive `ServicesAccessor` (`commands.ts:31`)
- Optional metadata args run `validateConstraints` before the real handler (`commands.ts:88`–`commands.ts:97`)
- Built-in `noop` command (`commands.ts:149`)

### 2.3 `MenuRegistry` and `registerAction2`

`MenuRegistry` (`actions.ts:533`–`actions.ts:600`) keeps:

- `_commands: Map<string, ICommandAction>`
- `_menuItems: Map<MenuId, LinkedList<…>>`
- `_menuGroups: Map<MenuId, LinkedList<IMenuGroup>>`
- `onDidChangeMenu` via `MicrotaskEmitter`

`registerAction2` (`actions.ts:824`–`actions.ts:877`) is the one-shot contribution helper:

1. Instantiates the `Action2` subclass
2. Registers the command on `CommandsRegistry` (handler → `action.run`)
3. Appends menu items to `MenuRegistry` (and Command Palette when `f1`)
4. Registers keybinding rules on `KeybindingsRegistry`, AND-ing `precondition` with each rule’s `when`

### 2.4 `KeybindingsRegistry`

`src/vs/platform/keybinding/common/keybindingsRegistry.ts`:

- Impl stores core rules + extension keybindings; merges/sorts on read (`keybindingsRegistry.ts:113`–`keybindingsRegistry.ts:242`)
- `registerKeybindingRule` binds platform-specific chords (`win`/`mac`/`linux`) via `bindToCurrentPlatform` (`keybindingsRegistry.ts:152`–`keybindingsRegistry.ts:177`)
- `registerCommandAndKeybindingRule` also registers the command (`keybindingsRegistry.ts:201`–`keybindingsRegistry.ts:205`)
- Exported singleton registered on platform `Registry` under `'platform.keybindingsRegistry'` (`keybindingsRegistry.ts:289`–`keybindingsRegistry.ts:295`)

### 2.5 `ConfigurationRegistry`

`src/vs/platform/configuration/common/configurationRegistry.ts`:

- Extension id `Extensions.Configuration = 'base.contributions.configuration'` (`configurationRegistry.ts:24`–`configurationRegistry.ts:26`)
- Scopes: `APPLICATION`, `MACHINE`, `APPLICATION_MACHINE`, `WINDOW`, `RESOURCE`, `LANGUAGE_OVERRIDABLE`, `MACHINE_OVERRIDABLE` (`configurationRegistry.ts:193`–`configurationRegistry.ts:220`)
- Vespra/agent-aware: `IAgentHostConfigurationSync` + `AgentHostConfigurationSyncScope` mirror selected settings into Agent Host root config (`configurationRegistry.ts:51`–`configurationRegistry.ts:84`, accessors at `configurationRegistry.ts:175`–`configurationRegistry.ts:180`)
- Singleton registered: `Registry.add(Extensions.Configuration, configurationRegistry)` (`configurationRegistry.ts:1179`–`configurationRegistry.ts:1180`)

---

## 3. Persistence, files, profiles & configuration

### 3.1 `IStorageService`

Contract: `src/vs/platform/storage/common/storage.ts`.

Decorator: `createDecorator('storageService')` (`storage.ts:19`).

**Scopes** (`storage.ts:232`–`storage.ts:254`):

| Scope | Value | Meaning |
|---|---|---|
| `APPLICATION_SHARED` | `-2` | All workspaces/profiles; shared across VS Code and Sessions app |
| `APPLICATION` | `-1` | All workspaces across all profiles |
| `PROFILE` | `0` | All workspaces of the current profile |
| `WORKSPACE` | `1` | Current workspace only |

**Targets** (`storage.ts:256`–`storage.ts:267`): `USER` (roams) vs `MACHINE` (machine-local).

**Main-process ownership.** SQLite DBs named `state.vscdb` under profile `globalStorage` (`storageMain.ts:294`–`storageMain.ts:298`, `ApplicationStorageMain` at `storageMain.ts:324`). Workspace DB under `workspaceStorageHome/<id>/state.vscdb` (`storageMain.ts:424`–`storageMain.ts:429`).

**Shared application storage.** `ApplicationSharedStorageMain` (`storageMain.ts:360`–`storageMain.ts:419`) lives under `appSharedDataHome/.../sharedStorage` (wired in `storageMainService.ts:203`–`storageMainService.ts:209`). `IEnvironmentService.appSharedDataHome` resolves to `~/` + `productService.sharedDataFolderName` (`.vespra-shared`) (`environmentService.ts:157`–`environmentService.ts:168`, `product.json:6`).

**Renderer clients.** `RemoteStorageService` opens IPC channel `'storage'` clients:

- `ApplicationStorageDatabaseClient` (`storageIpc.ts:140`–`storageIpc.ts:154`; used at `storageService.ts:52`–`storageService.ts:54`)
- `ApplicationSharedStorageDatabaseClient` (`storageIpc.ts:156`–`storageIpc.ts:174`; `storageService.ts:61`–`storageService.ts:67`)
- `ProfileStorageDatabaseClient` / `WorkspaceStorageDatabaseClient`

Main registers that channel in `app.ts:1505`–`app.ts:1507`.

### 3.2 `IFileService` and URI scheme routing

- Decorator: `createDecorator('fileService')` (`files/common/files.ts:26`)
- Impl: `FileService` (`files/common/fileService.ts:26`)
- Providers keyed by URI scheme in `Map<string, IFileSystemProvider>` (`fileService.ts:50`)
- `registerProvider(scheme, provider)` refuses duplicates and forwards change events (`fileService.ts:52`–`fileService.ts:88`)
- All I/O goes through `withProvider(resource)` → `activateProvider(scheme)` → `provider.get(scheme)` (`fileService.ts:137`–`fileService.ts:157`)

**Disk provider.** Node `DiskFileSystemProvider` (`files/node/diskFileSystemProvider.ts:29`) extends `AbstractDiskFileSystemProvider`. Main bootstrap registers it for `Schemas.file` and a `FileUserDataProvider` for `Schemas.vscodeUserData` (`main.ts:196`–`main.ts:216`).

### 3.3 `IUserDataProfilesService` and the Agents window profile

Decorator: `createDecorator('IUserDataProfilesService')` (`userDataProfile.ts:137`).

**Built-in Agents profile:**

- Constant `AGENTS_WINDOW_PROFILE_ID = 'agents'` (`userDataProfile.ts:24`)
- Default flags force settings/keybindings/prompts/mcp/languageModels/snippets/tasks/extensions from the default profile (`userDataProfile.ts:26`–`userDataProfile.ts:35`)
- Profiles live under `profilesHome/builtin/agents` when id is `agents` (`SYSTEM_PROFILES_HOME = 'builtin'`, `userDataProfile.ts:232`, path join at `userDataProfile.ts:402`)
- `toUserDataProfile` sets `isAgentsWindowProfile` / `isInternal` when id matches (`userDataProfile.ts:189`–`userDataProfile.ts:210`)
- Loaded stored profiles re-apply `AGENTS_WINDOW_PROFILE_FLAGS` for that id (`userDataProfile.ts:300`)
- Updates are rejected: `Cannot update agents window profile` (`userDataProfile.ts:432`–`userDataProfile.ts:433`)
- Main service `createAgentsWindowProfile()` creates or returns existing (`userDataProfile/electron-main/userDataProfile.ts:56`–`userDataProfile.ts:62`)

Windows open path: `IWindowsMainService.openAgentsWindow(...)` (`windows/electron-main/windows.ts:45`).

### 3.4 `IProductService`, `INativeEnvironmentService`, `IPolicyService`

**Product.** `IProductService = createDecorator('productService')` extends `Readonly<IProductConfiguration>` (`product/common/productService.ts:9`–`productService.ts:15`). Main injects `{ _serviceBrand, ...product }` (`main.ts:173`–`main.ts:174`).

**Environment.** `IEnvironmentService` / refined `INativeEnvironmentService` (`environment/common/environment.ts:10`–`environment.ts:11`). Common surface includes roaming paths, logs, telemetry flags, `argvResource`, `policyFile`, `agentSessionsWorkspace` (`environment.ts:35`–`environment.ts:96`). Native adds CLI `args`, `userDataPath`, extension paths, etc. (`environment.ts:114`–`environment.ts:148`).

**Policy.** `IPolicyService = createDecorator('policy')` (`policy/common/policy.ts:54`–`policy.ts:66`). Main selects `NativePolicyService` (Win/mac), `FilePolicyService` (Linux system path or `policyFile`), or multiplex/null (`main.ts:218`–`main.ts:272`).

---

## 4. Security, secrets & encryption (including Vespra Linux fork changes)

### 4.1 `ISecretStorageService`

`src/vs/platform/secrets/common/secrets.ts`:

- Keys stored under prefix `secret://` (`secrets.ts:19`, helper `secretStorageKey` at `secrets.ts:24`–`secrets.ts:26`)
- `CROSS_APP_SHARED_SECRET_KEYS` currently lists the GitHub auth secret shared with the agents app (`secrets.ts:82`–`secrets.ts:84`)
- `BaseSecretStorageService.useSharedStorage` enables shared scope **on Windows only** for those keys (`secrets.ts:122`–`secrets.ts:124`)
- Persisted secrets use `StorageScope.APPLICATION` (or `APPLICATION_SHARED`) + `StorageTarget.MACHINE` (`secrets.ts:203`–`secrets.ts:222`)
- If encryption is unavailable, falls back to in-memory storage (`secrets.ts:225`–`secrets.ts:238`)

### 4.2 `IEncryptionMainService` and Electron `safeStorage`

Common contract: `IEncryptionService` / `IEncryptionMainService` (`encryption/common/encryptionService.ts:8`–`encryptionService.ts:15`).

`PasswordStoreCLIOption` includes `basic = 'basic'` (`encryptionService.ts:31`–`encryptionService.ts:36`).

`EncryptionMainService` (`encryption/electron-main/encryptionMainService.ts`):

- On construct, if `--password-store=basic`, calls `safeStorage.setUsePlainTextEncryption(true)` (`encryptionMainService.ts:26`–`encryptionMainService.ts:31`)
- `encrypt` / `decrypt` wrap Electron `safeStorage.encryptString` / `decryptString` (`encryptionMainService.ts:34`–`encryptionMainService.ts:63`)
- `setUsePlainTextEncryption()` is Linux-only (throws on Win/mac) (`encryptionMainService.ts:92`–`encryptionMainService.ts:108`)
- Main exposes the service over IPC channel `'encryption'` (`app.ts:1446`–`app.ts:1447`)

### 4.3 Vespra Linux / headless fork behavior

Documented for agents in root `AGENTS.md:19`: on headless Linux pass `--password-store=basic`; fresh Linux installs also default that in `argv.json`.

Implementation in `src/mainImpl.ts`:

1. Linux-only Electron switch allow-list includes `'password-store'` (`mainImpl.ts:279`–`mainImpl.ts:285`)
2. Values from `argv.json` are appended to Electron; `gnome` / `gnome-keyring` migrate to `gnome-libsecret` (`mainImpl.ts:317`–`mainImpl.ts:324`)
3. **Fresh `argv.json` default on Linux** embeds `"password-store": "basic"` with a comment that this prefers basic secret storage when no OS keyring is available (headless / cloud Linux) (`mainImpl.ts:471`–`mainImpl.ts:476`)

Workbench can also write `password-store: basic` into `argv.json` after a keyring prompt (`workbench/services/secrets/electron-browser/secretStorageService.ts:80`).

---

## 5. Telemetry & extension management

### 5.1 `ITelemetryService` and Vespra egress kill-switch

- Decorator / API: `telemetry/common/telemetry.ts:9`–`telemetry.ts:60`
- Levels: `NONE|CRASH|ERROR|USAGE` (`telemetry.ts:114`–`telemetry.ts:119`)
- `NullTelemetryService` no-ops all logging (`telemetryUtils.ts:30`–`telemetryUtils.ts:47`)
- `supportsTelemetry` returns `false` when `productService.enableTelemetry === false` (`telemetryUtils.ts:97`–`telemetryUtils.ts:100`)
- `getTelemetryLevel` short-circuits to `NONE` when `product.enableTelemetry === false` (`telemetryUtils.ts:143`–`telemetryUtils.ts:146`)

**Vespra `product.json`:**

```json
"enableTelemetry": false,
"enabledTelemetryLevels": { "error": false, "usage": false },
"removeTelemetryMachineId": true
```

(`product.json:269`–`product.json:274`)

**1DS appender.** `telemetry/common/1dsAppender.ts` keeps the Microsoft OneCollector plumbing for compile/tests but sets empty endpoints and notes collectors are unused (`1dsAppender.ts:22`–`1dsAppender.ts:25`). Settings UI schemas are gated with `'included': product.enableTelemetry === true` (`telemetryService.ts:348`, `telemetryService.ts:401`).

### 5.2 Extension gallery & management

`IExtensionGalleryService` (`extensionManagement/common/extensionManagement.ts:430`–`extensionManagement.ts:454`) queries/downloads gallery metadata (Open VSX configured in Vespra `product.json` extensions gallery block around `product.json:260`–`product.json:265`).

`IExtensionManagementService` (`extensionManagement.ts:632`–`extensionManagement.ts:667`) installs/uninstalls VSIX or gallery extensions, updates metadata, and scans installed extensions per profile. Node implementation lives under `extensionManagement/node/`; IPC wrappers under `extensionManagementIpc.ts`. Shared process typically hosts management; renderers talk through `registerSharedProcessRemoteService` stubs (§6).

---

## 6. Window, process & IPC

### 6.1 Cross-process service proxying

```mermaid
flowchart LR
    subgraph Renderer["Renderer / Shared client"]
        DI["InstantiationService"]
        Stub["RemoteServiceStub / registerMainProcessRemoteService"]
        ProxySvc["ProxyChannel.toService(channel)"]
        DI --> Stub --> ProxySvc
    end

    subgraph Transport["vs/base/parts/ipc"]
        Ch["IChannel.call / listen"]
    end

    subgraph Main["Electron main"]
        Server["IPCServer.registerChannel"]
        From["ProxyChannel.fromService(impl)"]
        Impl["Concrete I*MainService"]
        Server --> From --> Impl
    end

    ProxySvc -->|"JSON IPC"| Ch --> Server
```

Mechanics:

- `IChannel` / `IServerChannel` (`base/parts/ipc/common/ipc.ts:25`–`ipc.ts:38`)
- `ProxyChannel.fromService` reflects methods/events into a server channel (`ipc.ts:1152`–`ipc.ts:1217`)
- `ProxyChannel.toService` returns a client `Proxy` that `call`s/`listen`s by property name (`ipc.ts:1235`–`ipc.ts:1279`)
- Platform helper `registerMainProcessRemoteService` / `registerSharedProcessRemoteService` (`ipc/electron-browser/services.ts:56`–`services.ts:92`) registers a delayed `SyncDescriptor` stub that resolves the channel from `IMainProcessService` / `ISharedProcessService`

Example main registrations: encryption, userDataProfiles, storage, nativeHost, … (`app.ts:1424`–`app.ts:1507`).

### 6.2 Windows

`IWindowsMainService` (`windows/electron-main/windows.ts:23`–`windows.ts:66`) opens workbench windows, extension-dev hosts, empty windows, and **Agents windows** (`openAgentsWindow` at `windows.ts:45`). Supporting types/impl: `windowImpl.ts`, `windowsMainService.ts`, `windowsStateHandler.ts`, `agentsWindow.ts`.

### 6.3 Lifecycle

`ILifecycleMainService` (`lifecycle/electron-main/lifecycleMainService.ts:24`, interface `lifecycleMainService.ts:87`) owns quit/relaunch/kill and phased startup:

`LifecycleMainPhase`: `Starting → Ready → AfterWindowOpen → Eventually` (`lifecycleMainService.ts:192`–`lifecycleMainService.ts:216`).

Main registers it as a non-delayed `SyncDescriptor` (`main.ts:279`).

### 6.4 Utility process

`UtilityProcess` (`utilityProcess/electron-main/utilityProcess.ts:153`) forks Electron `utilityProcess` via `bootstrap-fork.js` (`utilityProcess.ts:246`–`utilityProcess.ts:268`), with MessagePort bridging (`utilityProcess.ts:399`). `WindowUtilityProcess` ties lifetime to a BrowserWindow. Worker API: `IUtilityProcessWorkerService` / channel name `'utilityProcessWorker'` (`utilityProcessWorkerService.ts:86`–`utilityProcessWorkerService.ts:116`).

---

## 7. How `agentHost` fits in `platform`

`src/vs/platform/agentHost/` is a first-class platform module (not workbench-only). Fit points:

| Concern | Platform seam |
|---|---|
| Process start | `ElectronAgentHostStarter` forks `UtilityProcess` with `type: 'agentHost'`, entry `vs/platform/agentHost/node/agentHostMain` (`electronAgentHostStarter.ts:214`–`electronAgentHostStarter.ts:229`) |
| Lifecycle | Starter takes `ILifecycleMainService`; unexpected exits use `NullTelemetryService` to avoid duplicate crash telemetry (`electronAgentHostStarter.ts:214`) |
| Config mirror | `ConfigurationRegistry` `agentHost` sync descriptors (§2.5) |
| Profiles | Built-in `agents` profile (§3.3); windows `openAgentsWindow` |
| Shared secrets | `CROSS_APP_SHARED_SECRET_KEYS` + `APPLICATION_SHARED` storage (§3.1, §4.1) |
| Env paths | `IEnvironmentService.agentSessionsWorkspace` (`environment.ts:94`) |
| Deep internals | Orchestrator, AHP protocol, harnesses — documented in `agentHost/AGENTS.md`, `LOCAL_ENDPOINT.md`, `OTEL.md` (out of scope here) |

`platform` therefore owns the **host process contract and starter**, while `workbench` / `sessions` own UI clients that speak AHP over the connection the starter returns.

---

## 8. Bootstrap sketch (main → renderer)

1. `mainImpl.ts` reads/creates `argv.json` (Linux default `password-store: basic`) and starts Electron.
2. `code/electron-main/main.ts` `createServices()` seeds product, env, log, files (+ disk provider), state, profiles, policy, configuration, lifecycle (`main.ts:164`–`main.ts:296`).
3. `code/electron-main/app.ts` expands the service collection (storage main, windows, encryption, agent host starter, …) and registers `ProxyChannel` IPC channels for renderer/shared clients.
4. Each renderer `Workbench` imports contribution modules that called `registerSingleton`, then `getSingletonServiceDescriptors()` fills the child `ServiceCollection` (`workbench.ts:187`–`workbench.ts:192`).
5. Services resolve on demand through `InstantiationService`; remote services are Proxies over IPC channels (§6.1).

---

## 9. Quick reference — critical symbols

| Symbol | Location |
|---|---|
| `createDecorator` | `instantiation/common/instantiation.ts:109` |
| `_util.serviceIds` | `instantiation/common/instantiation.ts:14` |
| `storeServiceDependency` | `instantiation/common/instantiation.ts:97` |
| `InstantiationService._createAndCacheServiceInstance` | `instantiation/common/instantiationService.ts:212` |
| `registerSingleton` / `InstantiationType` | `instantiation/common/extensions.ts:11`, `extensions.ts:25` |
| `Registry` | `registry/common/platform.ts:63` |
| `CommandsRegistry` | `commands/common/commands.ts:67` |
| `MenuRegistry` / `registerAction2` | `actions/common/actions.ts:533`, `actions.ts:824` |
| `KeybindingsRegistry` | `keybinding/common/keybindingsRegistry.ts:289` |
| `ConfigurationRegistry` | `configuration/common/configurationRegistry.ts:1179` |
| `StorageScope` / `StorageTarget` | `storage/common/storage.ts:232`, `storage.ts:256` |
| `ApplicationStorageDatabaseClient` | `storage/common/storageIpc.ts:140` |
| `FileService.registerProvider` | `files/common/fileService.ts:52` |
| `AGENTS_WINDOW_PROFILE_ID` | `userDataProfile/common/userDataProfile.ts:24` |
| `CROSS_APP_SHARED_SECRET_KEYS` | `secrets/common/secrets.ts:82` |
| `EncryptionMainService` | `encryption/electron-main/encryptionMainService.ts:20` |
| Linux `argv.json` basic store | `src/mainImpl.ts:471` |
| Telemetry kill switch | `product.json:269` |
| `ProxyChannel` | `base/parts/ipc/common/ipc.ts:1132` |
| `ElectronAgentHostStarter.start` | `agentHost/electron-main/electronAgentHostStarter.ts:148` |

---

*Generated from the Vespra Code 1.150.0 tree. Prefer reading cited lines over paraphrases when changing behavior.*
