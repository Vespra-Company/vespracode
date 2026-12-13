# 01 — Enforced Architectural Layer & Import Rules (Vespra Code 1.150.0)

> Machine-enforced vertical layer hierarchy, horizontal runtime-environment partitions, contribution isolation boundaries, and verified AST edge matrix in Vespra Code `1.150.0`.

---

## 1. How Layer Enforcement Changed in `1.150.0`

Older Code - OSS playbooks reference `build/lib/layers.ts` and an `electron-sandbox` folder. Both are **gone** in `1.150.0`:

1. **`electron-sandbox/` was unified into `electron-browser/`**: All Electron renderer windows now run sandboxed by default; `electron-browser/` represents DOM + preload-bridged (`window.vscode`) code.
2. **Three complementary enforcement engines** replace `build/lib/layers.ts`:
   - **Import-graph & partition lint (`eslint.config.js` + `.eslint-plugin-local/`)**:
     - `local/code-layering` (`eslint.config.js:28-35, 127`) enforces horizontal environment imports (`codeLayers`).
     - `local/code-import-patterns` (`eslint.config.js:1516-2384`) enforces vertical layer boundaries, Node/Electron package allowlists, and `contrib/*` isolation using `/~` layer expansion templates.
     - `local/code-no-restricted-path-imports` (`eslint.config.js:40-54, 2520-2586`) enforces AI customization harness and `chat` <-> `sessions` boundaries.
   - **TypeScript 7 Native Symbol Layer Checker (`build/checker/layersChecker.ts`)**:
     - Uses `@typescript/native/async` (`build/checker/layersChecker.ts:6, 376-392`) in 20,000-symbol batches to detect any direct, aliased, or inferred member reference to `NATIVE_TYPES` (`NativeParsedArgs`, `INativeEnvironmentService`, `AbstractNativeEnvironmentService`, `INativeWindowConfiguration`, `ICommonNativeHostService`, `INativeHostService`, `IMainProcessService`) inside `common/`, `worker/`, `browser/`, or preload scripts, and bans raw `ipcMain` inside `electron-main/` and `electron-utility/` in favor of `validatedIpcMain` (`build/checker/layersChecker.ts:26-99`).
   - **Per-Environment Multi-Project Type Check (`build/checker/layersTypeCheck.ts`)**:
     - Spawns `@typescript/native` (`tsc`) across 6 isolated `tsconfig.<env>.json` configs (`browser`, `worker`, `node`, `electron-browser`, `electron-main`, `electron-utility`) with memory-aware concurrency (`MEMORY_PER_CHECK = 4 GiB`, `build/checker/layersTypeCheck.ts:19-69`). A `common/` file that accidentally touches `window`, `document`, or `process.versions` fails compilation because those `lib`/`types` definitions are absent from its target tsconfig.

---

## 2. Vertical Layers (`src/vs/*` — 7 Layers + `agentHost`)

Dependencies flow strictly top-to-bottom (arrows point from importer to imported dependency):

```mermaid
flowchart TB
    subgraph TopShells["Top-Level Runtime Entry Shells (Peer Rank — Never Import Each Other)"]
        code["src/vs/code<br/>(Electron Main, CLI, SharedProcess)"]
        server["src/vs/server<br/>(Remote Extension Host & Web Server)"]
        sessions["src/vs/sessions<br/>(Vespra Agents Window Shell)"]
    end

    workbench["src/vs/workbench<br/>(IDE Shell, Layout Parts, services/*, 107 contrib/*, api/*)<br/>includes shared contrib/sessions/* & Projects model"]
    editor["src/vs/editor<br/>(Monaco Editor Core, PieceTree, Diff, Language Features)"]
    platform["src/vs/platform<br/>(DI Engine, Storage, Config, Files, Secrets, Telemetry)<br/>+ src/vs/platform/agentHost (AHP v1.2.0 UtilityProcess)"]
    base["src/vs/base<br/>(Zero-Product Primitives: Disposable, Event, Observable, URI, parts/ipc, parts/storage, UI Widgets)"]

    code --> workbench
    server --> workbench
    sessions --> workbench
    workbench --> editor
    editor --> platform
    platform --> base
```

### Verified Vertical Import Edge Matrix (`8,551` Non-Test Modules in `src/`)

Extracted by `scripts/reveng/extract-codegraph.mts` (`.reveng-dumps/static/vespra-codegraph-summary.json`):

| From \ To | `base` | `platform` | `editor` | `workbench` | `sessions` | `code` | `server` | `nls.ts` / `amdX.ts` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **`base`** | 1,385 | 0 | 0 | 0 | 0 | 0 | 0 | 32 |
| **`platform`** | 5,037 | 11,459 | **3\*** | 0 | 0 | 0 | 0 | 323 |
| **`editor`** | 2,018 | 966 | 4,390 | 0 | 0 | 0 | 0 | 130 |
| **`workbench`** | 19,594 | 18,223 | 3,070 | 22,791 | 0\*\* | 0 | 0 | 2,037 |
| **`sessions`** | 1,643 | 1,958 | 130 | 3,252 | 796 | 0 | 0 | 224 |
| **`code`** | 130 | 405 | 0 | 4 | 0 | 11 | 0 | 4 |
| **`server`** | 143 | 206 | 0 | 12 | 0 | 0 | 41 | 4 |

- **`*` Deliberate Exception 1 (`platform` -> `editor`, 3 edges)**: `src/vs/platform/agentHost/node/diffWorkerMain.ts` is explicitly allowlisted at `eslint.config.js:1661-1669` to import pure `vs/editor/common/diff/**` line-diff algorithms (`diffAlgorithm.ts`, `defaultLinesDiffComputer.ts`, `rangeMapping.ts`) inside the Agent Host diff worker.
- **`**` Deliberate Exception 2 (`workbench` -> `sessions`)**: `eslint.config.js:2038` permits `src/vs/workbench/workbench.common.main.ts` to bundle `vs/sessions/sessions.core.main.js` for shared session runtime wiring, and `eslint.config.js:1775-1795` permits test-only `componentFixtures` to render `vs/sessions` screenshots. No production `workbench/*` module imports `vs/sessions/*`.

---

## 3. Horizontal Target-Environment Partitions

Every vertical layer is subdivided into runtime-environment folders. Both `eslint.config.js:28-35` (`codeLayers`) and `build/checker/tsconfig.*.json` enforce which globals and sibling folders each partition may touch:

```mermaid
flowchart BT
    common["common/<br/>Pure ES2024 + ESNext.Disposable<br/>(No DOM, No Node, No Electron)"]
    worker["worker/<br/>+ WebWorker globals<br/>(tsconfig.worker.json)"]
    browser["browser/<br/>+ DOM, WebGPU, TrustedTypes<br/>(tsconfig.browser.json)"]
    node["node/<br/>+ @types/node (24.x), fs, net, sqlite3, node-pty<br/>(tsconfig.node.json)"]
    eb["electron-browser/<br/>+ Sandboxed Renderer (window.vscode preload bridge)<br/>(tsconfig.electron-browser.json)"]
    eu["electron-utility/<br/>+ Electron UtilityProcess + Node<br/>(tsconfig.electron-utility.json)"]
    em["electron-main/<br/>+ Electron Main + Node + UtilityProcess<br/>(tsconfig.electron-main.json)"]

    worker --> common
    browser --> common
    node --> common
    eb --> browser
    eb --> common
    eu --> node
    eu --> common
    em --> eu
    em --> node
    em --> common
```

| Partition | May Import Sibling Partitions | Allowed External/Node Packages (`eslint.config.js:1519-1609`) | Disallowed Symbols (`layersChecker.ts:26-99`) |
|---|---|---|---|
| `common/` | `common/` only | Pure JS only (except explicit type/SDK allowlists like `@microsoft/1ds-core-js`, `tas-client`, `@xterm/headless`) | DOM globals, Node builtins (`path` banned repo-wide in `src/vs`: use `vs/base/common/path.ts`), `NATIVE_TYPES` |
| `worker/` | `common/`, `worker/` | WebWorker APIs | DOM, Node builtins, `NATIVE_TYPES` |
| `browser/` | `common/`, `browser/` | `@xterm/xterm`, `@xterm/addon-*`, `vscode-textmate` (in workbench/contrib) | Node builtins, `electron`, `NATIVE_TYPES` |
| `electron-browser/` | `common/`, `browser/`, `electron-browser/` | Preload-bridged globals (`window.vscode`); note `preload.ts`, `preload-aux.ts`, `preload-browserView.ts` are excluded from `tsconfig.electron-browser.json` because they execute in Electron's preload context | Direct `node:*` imports; `NATIVE_TYPES` banned inside preload scripts |
| `node/` | `common/`, `node/` | Node builtins (`fs`, `net`, `child_process`, `crypto`, `ws`, `undici`), `@vscode/sqlite3`, `node-pty`, `@parcel/watcher`, `@microsoft/copilot-sdk`, `zod` | DOM globals, `electron` |
| `electron-utility/` | `common/`, `node/`, `electron-utility/` | All `hasNode` packages + `electron` (`utilityProcess`, `parentPort`) | Raw `ipcMain` (must use `validatedIpcMain`) |
| `electron-main/` | `common/`, `node/`, `electron-utility/`, `electron-main/` | All `hasNode` packages + `electron` (`app`, `BrowserWindow`, `safeStorage`, `utilityProcess`) | Raw `ipcMain` (must use `validatedIpcMain`) |

**Verified Horizontal Edge Result**: Across all `8,551` non-test modules in `src/`, `extract-codegraph.mts` found **zero** illegal cross-environment edges (`browser` <-> `node`, `common` -> `browser`/`node`, etc.).

---

## 4. Intra-Workbench & Sessions Sub-Boundaries

Beyond the 7 vertical layers and 7 horizontal partitions, `eslint.config.js` enforces four critical architectural sub-boundaries:

1. **Two-Tier Sessions Split (`src/vs/workbench/contrib/sessions/` vs `src/vs/sessions/`)** (`eslint.config.js:1854-1887, 2302-2355`):
   - Shared session models, services (`IProjectsService`, `ISessionsManagementService`), and reusable widgets live in `src/vs/workbench/contrib/sessions/` so both editor windows (`CHAT_PART` / `SESSIONS_PART`) and the standalone Agents Window (`src/vs/sessions/`) can consume them.
   - `src/vs/sessions/` builds on `src/vs/workbench/contrib/sessions/`, **never the reverse**.
2. **`contrib/chat` Must Not Import `contrib/sessions`** (`eslint.config.js:51-54, 2521-2540`):
   - Sessions depends on Chat, never the reverse. Two legacy upstream files remain on an explicit shrink-only ignore list (`agentHostCustomizationService.ts`, `chatTipCatalog.ts`; tracked in `vespra-codegraph.json` anomalies).
3. **Provider Isolation in Sessions** (`eslint.config.js:1857-1870, 2487-2519`):
   - `IAgentSessionsService` (`agentSessionsService.ts`) is internal to `copilotChatSessions` and banned across the rest of `src/vs/sessions/` and `src/vs/workbench/contrib/sessions/` so the Agents Window stays provider-agnostic across `agentHost`, `remoteAgentHost`, `copilotChatSessions`, and future Vespra harnesses.
4. **Local Customization Service Ownership** (`eslint.config.js:40-49, 2541-2586`):
   - Only the local customization harness may import VS Code's local prompt/plugin/MCP implementation modules; Agent Host and remote harnesses must communicate through neutral contracts in `chat/common/customizationHarness/` (which itself is forbidden from importing `src/vs/platform/agentHost/**`).
5. **Non-Blocking Production I/O (`local/code-no-sync-fs`)** (`eslint.config.js:150-185`):
   - Synchronous `fs.*Sync` calls are an ESLint error across all production `src/**` and `extensions/**/src/**` files (excluding early bootstrap entrypoints and CLI/askpass utilities).
