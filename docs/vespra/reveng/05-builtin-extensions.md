# 05 — Built-In Extensions (`extensions/*`) & OpenVSX Pipeline

> Complete capability audit of Vespra Code's 97 built-in extensions (`extensions/*`), 3 downloaded companion debug extensions (`product.json#builtInExtensions`), 192 proposed API contracts (`src/vscode-dts/vscode.proposed.*.d.ts`), Vespra's permanent `theme-vespra-relay` design pack, and the OpenVSX gallery/`.vsix` installation pipeline.

---

## 1. Built-In Extension Inventory (`97` In-Tree + `3` Downloaded)

From `.reveng-dumps/prescan/all-packages-manifest.json` (`140` total `package.json` files; `97` top-level `extensions/<name>/package.json` manifests):

| Category | Count | Representative Extensions | Runtime Mode |
|---|---:|---|---|
| **1. Language Grammars & Snippets (Declarative)** | 44 | `bat`, `clojure`, `cpp`, `csharp`, `css`, `dart`, `docker`, `fsharp`, `go`, `groovy`, `handlebars`, `hlsl`, `html`, `ini`, `java`, `javascript`, `json`, `julia`, `latex`, `less`, `log`, `lua`, `make`, `markdown-basics`, `objective-c`, `perl`, `php`, `powershell`, `pug`, `python`, `r`, `razor`, `restructuredtext`, `ruby`, `rust`, `scss`, `shaderlab`, `shellscript`, `sql`, `swift`, `typescript-basics`, `vb`, `xml`, `yaml` | Zero-JS declarative (`syntaxes/`, `language-configuration.json`, `snippets/`); zero Extension Host memory until grammar tokenization |
| **2. Rich Language Servers & Features (LSP / Worker)** | 8 | `typescript-language-features` (`tsserver`), `json-language-features` (LSP), `html-language-features` (LSP), `css-language-features` (LSP), `markdown-language-features`, `markdown-math`, `mermaid-markdown-features`, `php-language-features` | Dual `main` (Node) + `browser` (Web Worker) entrypoints; child LSP server processes on desktop |
| **3. Core Developer Workflows & Tooling** | 16 | `git`, `git-base`, `github`, `emmet`, `merge-conflict`, `ipynb`, `notebook-renderers`, `npm`, `grunt`, `gulp`, `jake`, `search-result`, `references-view`, `simple-browser`, `pdf-preview`, `terminal-suggest` | Node Extension Host (+ Webview/Notebook renderers) |
| **4. Authentication, Remote & Debugging** | 6 | `github-authentication`, `microsoft-authentication`, `tunnel-forwarding`, `debug-auto-launch`, `debug-server-ready`, `configuration-editing`, `extension-editing` | Node/Web Extension Host |
| **5. AI & Agent Runtime (`extensions/copilot`)** | 1 | `copilot` (`name: "copilot-chat"`, `28.4 MB` esbuild bundle) | Separate build lane (`pnpm run compile-copilot`); provides `customendpoint` BYOK provider + Copilot Chat participant surface |
| **6. Color, File Icon & Product Icon Themes** | 14 | **`theme-vespra-relay`** (Vespra permanent default), `theme-defaults`, `vscode-theme-seti`, `vscode-modern-icons`, `theme-abyss`, `theme-kimbie-dark`, `theme-monokai`, `theme-monokai-dimmed`, `theme-quietlight`, `theme-red`, `theme-solarized-dark`, `theme-solarized-light`, `theme-tomorrow-night-blue` | Pure declarative JSON + WOFF/TTF icon fonts |
| **7. Media, Selfhost & Test Suites** | 8 | `media-preview`, `vscode-api-tests`, `vscode-colorize-tests`, `vscode-colorize-perf-tests`, `vscode-test-resolver`, `vscode-selfhost-test-provider`, `vscode-selfhost-import-aid`, `vscode-pr-pinger` | Dev/CI harnesses (`--disable-extension=vscode.vscode-api-tests` in production/dev launches) |
| **8. Downloaded Binary Built-Ins (`.build/builtInExtensions`)** | 3 | `ms-vscode.js-debug@1.140.1`, `ms-vscode.js-debug-companion@1.1.3`, `ms-vscode.vscode-js-profile-table@1.0.11` | Downloaded from GitHub releases by `build/lib/builtInExtensions.ts` using SHA-256 verification (`product.json:47-96`) |

---

## 2. Proposed API Gate (`enabledApiProposals` — `21` Extensions, `192` `.d.ts` Contracts)

VS Code isolates unstable APIs into `192` `src/vscode-dts/vscode.proposed.<name>.d.ts` files compiled into `src/vs/platform/extensions/common/extensionsApiProposals.ts`. At runtime, `createApiFactoryAndRegisterActors` (`src/vs/workbench/api/common/extHost.api.impl.ts`) invokes `checkProposedApiEnabled(extension, proposalName)` before exposing proposed namespaces or methods.

Third-party OpenVSX extensions **cannot** opt into `enabledApiProposals` unless explicitly allowlisted in `product.json#extensionEnabledApiProposals` or launched with `--enable-proposed-api=<id>`. Only `21` built-in extensions carry `enabledApiProposals`:

| Built-In Extension (`package.json`) | Proposal Count | Key Enabled API Proposals | Architectural Role |
|---|---:|---|---|
| `extensions/copilot` (`copilot-chat`) | **67** | `agentsWindowConfiguration`, `chatParticipantPrivate`, `chatSessionsProvider`, `chatHooks`, `chatDebug`, `languageModelSystem`, `lmTools`, `structuralDiff`, `speech` | Full access to private chat, LM provider, and Agents Window surfaces |
| `extensions/vscode-api-tests` | **55** | `activeComment`, `authSession`, `browser`, `chatParticipantPrivate`, `environmentPower` | API conformance test suite |
| `extensions/git` | **34** | `agentsWindowConfiguration`, `canonicalUriProvider`, `contribEditSessions`, `contribMergeEditorMenus`, `quickDiffProvider`, `scmActionButton`, `scmHistoryProvider` | Deep SCM, worktree, quick-diff, and Agents Window git integration |
| `extensions/markdown-language-features` | **10** | `agentEditorComments`, `customEditorDiffs`, `customTextEditorNavigation`, `documentDiff`, `documentSyntaxHighlighting` | Rich custom Markdown editor (defaulted to `edit` mode in Vespra `#9`) |
| `extensions/github` | **7** | `canonicalUriProvider`, `chatSessionsProvider`, `contribEditSessions`, `contribShareMenu`, `contribSourceControlHistoryItemMenu` | PR/remote repository integration |
| `extensions/typescript-language-features` | **6** | `codeActionAI`, `codeActionRanges`, `editorHoverVerbosityLevel`, `multiDocumentHighlightProvider`, `workspaceTrust` | `tsserver` semantic features & AI quick-fixes |
| `extensions/github-authentication` | **5** | `authIssuers`, `authProviderSpecific`, `authSessionAccountIcon`, `authSessionExpiration`, `notificationTelemetry` | OAuth/device-code GitHub sign-in |
| `extensions/microsoft-authentication` | **4** | `authIssuers`, `authSessionExpiration`, `authenticationChallenges`, `nativeWindowHandle` | MSAL / Entra authentication |
| `extensions/mermaid-markdown-features` | **2** | `chatOutputRenderer`, `chatParticipantPrivate` | Mermaid diagram rendering in Markdown & Chat |
| `extensions/terminal-suggest` | **2** | `terminalCompletionProvider`, `terminalShellEnv` | Inline shell completions |
| `extensions/tunnel-forwarding` | **2** | `resolvers`, `tunnelFactory` | Remote port forwarding |
| `extensions/vscode-test-resolver` | **2** | `resolvers`, `tunnels` | Dev remote resolver |
| `configuration-editing`, `debug-server-ready`, `html-language-features`, `ipynb`, `json-language-features`, `npm`, `pdf-preview`, `search-result`, `simple-browser` | **1 each** | `profileContentHandlers`, `terminalDataWriteEvent`, `extensionsAny`, `diffContentOptions`, `terminalQuickFixProvider`, `contribAccessibilityHelpContent`, `documentFiltersExclusive`, `externalUriOpener` | Targeted single-capability hooks |

---

## 3. Vespra-Specific Built-In Extension Customizations

### 3.1 `extensions/theme-vespra-relay/` (PR #19 — `181` Added Files)

Vespra ships a complete first-party visual system inside `extensions/theme-vespra-relay/`:

- **Color Themes (`themes/relay-{dark,light,contrast}-color-theme.json`)**:
  - `Vespra Relay Dark` (`uiTheme: "vs-dark"`), `Vespra Relay Light` (`uiTheme: "vs"`), `Vespra Relay Contrast` (`uiTheme: "hc-black"`).
- **File Icon Theme (`themes/relay-file-icon-theme.json` + `160+` SVGs under `icons/files/`)**:
  - Dedicated dark/light vector icons for languages plus AI-native folders (`folder-agents`, `folder-mcp`, `folder-models`, `folder-prompts`, `folder-skills`, `instructions.svg`, `agent.svg`, `mcp.svg`).
- **Product Icon Theme (`themes/relay-product-icon-theme.json` + `fonts/relay-refined.woff`)**:
  - Custom `vespra-relay-product-icons` glyph font overriding workbench chrome icons while preserving Codicon compatibility (`fonts/codicon.woff`).
- **Permanent Default Wiring (`src/vs/workbench/services/themes/common/workbenchThemeService.ts` & `themeConfiguration.ts`)**:
  - `DEFAULT_COLOR_THEME_ID` resolves to `Vespra Relay Dark` (`workbench.colorTheme`), `workbench.iconTheme` defaults to `vespra-relay-file-icons`, and `workbench.productIconTheme` defaults to `vespra-relay-product-icons`, with `product.json#onboardingThemes` surfacing Vespra Relay first.

### 3.2 `extensions/markdown-language-features/` (PR #9)

- Adds `markdown.editor.defaultMode: "edit"` (`extensions/markdown-language-features/package.json` & `src/preview/markdownEditorProvider.ts`), opening `.md` files (such as `.vespra/INSTRUCTIONS.md` and `AGENTS.md`) directly in editable mode rather than read-only preview.

### 3.3 `extensions/copilot/` Telemetry Neutralization (PR #2)

- `extensions/copilot/src/extension/extension/vscode-node/services.ts` (`+6/-34`) strips live telemetry reporter initialization so the bundled `copilot-chat` extension cannot phone home even if loaded.

---

## 4. OpenVSX Marketplace & `.vsix` Lifecycle Trace

```mermaid
sequenceDiagram
    participant UI as Extensions Viewlet<br/>(Renderer)
    participant SP as SharedProcess<br/>(UtilityProcess)
    participant GM as ExtensionGalleryManifestService<br/>(product.json#extensionsGallery)
    participant GS as ExtensionGalleryService<br/>(HTTPS Client)
    participant OVSX as open-vsx.org<br/>(/vscode/gallery)
    participant EM as ExtensionManagementService<br/>(Node VSIX Installer)
    participant FS as <extensionsDir>/<br/>extensions.json

    UI->>SP: IPC channel "extensionGallery" -> query(options)
    SP->>GM: getExtensionGalleryManifest()
    GM-->>SP: serviceUrl = https://open-vsx.org/vscode/gallery
    SP->>GS: POST /vscode/gallery/extensionquery (filter criteria)
    GS->>OVSX: HTTPS POST JSON query
    OVSX-->>GS: Gallery extensions + AssetUri (Microsoft.VisualStudio.Services.VSIXPackage)
    UI->>SP: IPC channel "extensionManagement" -> installFromGallery(ext)
    SP->>EM: InstallExtensionTask.run()
    EM->>OVSX: Download .vsix archive to CachedExtensionVSIXs/
    Note over EM: product.json verifySignature === false<br/>-> skips @vscode/vsce-sign verification
    EM->>FS: Extract .vsix -> <publisher>.<name>-<ver>/ & atomic update extensions.json
    EM-->>UI: onDidInstallExtensions event -> ExtensionHost activates new extension
```

### Key Code Touchpoints Along the Pipeline

1. **Manifest Resolution (`src/vs/platform/extensionManagement/common/extensionGalleryManifestService.ts`)**:
   - Reads `productService.extensionsGallery` (`product.json:256-265`):
     - `serviceUrl`: `https://open-vsx.org/vscode/gallery`
     - `itemUrl`: `https://open-vsx.org/vscode/item`
     - `resourceUrlTemplate`: `https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}`
     - `extensionUrlTemplate`: `https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest`
     - `verifySignature`: `false`
   - Constructs capabilities (`ExtensionQuery`, `LatestVersion`, `UnpkgResource`) compatible with Eclipse Open VSX's VS Code gallery adapter.
2. **Search & Metadata Fetch (`src/vs/platform/extensionManagement/common/extensionGalleryService.ts`)**:
   - Builds `Query` filter flags (`IncludeAssetUri`, `IncludeStatistics`, `IncludeVersionProperties`, `ExcludeNonValidated`) and sends `POST https://open-vsx.org/vscode/gallery/extensionquery` via `IRequestService`.
3. **Download, Verification & Extraction (`src/vs/platform/extensionManagement/node/extensionManagementService.ts` & `extensionDownloader.ts`)**:
   - Runs inside the **Shared Process** (`UtilityProcess`) on desktop or inside `vscode-reh` on remote servers.
   - Downloads `.vsix` into `<userDataDir>/CachedExtensionVSIXs/`.
   - Because Open VSX does not issue Microsoft Marketplace PKCS#7 signatures, `product.json` sets `"verifySignature": false`, bypassing `ExtensionsDownloader.verify()` (`extensionManagementService.ts`).
   - Extracts the ZIP payload into `~/.vespra/extensions/<publisher>.<name>-<version>/` (or `--extensions-dir`) and updates `<extensionsDir>/extensions.json` via `ExtensionsScannerService` (`src/vs/platform/extensionManagement/common/extensionsScannerService.ts`).
4. **Agents Window Extension Allowlist (`product.json:255`)**:
   - Commit `1febd1ceec8` (#11) configured `sessionsWindowAllowedExtensions` handling so user-installed extensions can load in the `--agents` window rather than restricting `--agents` strictly to Microsoft first-party extensions.
5. **Governance Action Item (`build/hygiene.ts:96-99`)**:
   - As uncovered in Phase 0, `build/hygiene.ts` still inherits upstream Code - OSS's check rejecting any `extensionsGallery` key in `product.json`. Vespra should update `build/hygiene.ts:96` to reject *Microsoft's* `marketplace.visualstudio.com` URL while explicitly allowing `https://open-vsx.org` (or `*.vespra.cloud`).
