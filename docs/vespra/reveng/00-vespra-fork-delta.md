# 00 — Vespra Code vs Upstream `1.150.0` Fork Delta & Deconstruction Surface

> Exact file-level, commit-level, and line-hunk comparison between upstream `microsoft/vscode` tag `1.150.0` (`c1c08d4bc39acf595a956a93846b9cd257d466af`) and Vespra Code `origin/main` (`28ba8fcf7c2e5daac2d3222b10639a663c35fa3e`).
> Raw machine-readable manifest: `.reveng-dumps/prescan/vespra-fork-delta.json`.

---

## 1. Headline Numbers

| Metric | Value |
|---|---|
| Upstream reference | `refs/tags/1.150.0` (`c1c08d4bc39acf595a956a93846b9cd257d466af`) |
| Vespra `main` tip | `28ba8fcf7c2e5daac2d3222b10639a663c35fa3e` |
| Git `merge-base` | `3540b9a552887aed943cbb722ae1c39bd1d86fb8` (upstream `1.146.0` branch point; PR #23 squash-merged `1.150.0`) |
| Total files differing from `1.150.0` | **272 files** (`206 Added`, `66 Modified`, `0 Deleted`, `0 Renamed`) |
| Net line delta vs `1.150.0` | **`+11,166` additions / `-329` deletions** |
| Upstream `src/vs/*` files modified | **28 production TypeScript/CSS files** (+ 7 unit test files) |
| Standalone Vespra files added (`0` conflict risk) | **206 files** (75.7% of all touched files) |

```mermaid
pie title Vespra Fork Delta by File Status (272 Files vs Upstream 1.150.0)
    "Added Standalone Files (Zero Merge Conflict)" : 206
    "Modified Upstream Files (Merge Surface)" : 66
```

---

## 2. Per-Feature Grouping of the Fork Delta

| Feature Group | Files (`A` / `M`) | Lines (`+` / `-`) | Purpose & Key PRs | Upstream Conflict Risk |
|---|---|---|---|---|
| **1. Vespra Relay Theme (`theme-vespra-relay`)** | 182 (`181 A`, `1 M` + theme service hooks) | `+6,196` / `-2` | Built-in `extensions/theme-vespra-relay` (Dark, Light, Contrast, file icons, product icons, `relay-refined` font) + permanent default theme wiring (#19) | **Low–Medium** (`workbenchThemeService.ts` has `+103/-97`) |
| **2. Vespra Projects (Relay Contexts)** | 12 (`11 A`, `1 M`) + `projectContext.ts` (`1 A`) | `+2,390` / `-0` | Profile-backed Projects (`sessions.projects.relayContexts`) + `.vespra/{project.json,INSTRUCTIONS.md,knowledge/*}` + sidebar widget + Project Home editor (#18, #20, #22) | **Minimal** (only 4 lines added in `sessionsView.ts` + 3 lines in `sessionsServices.registration.ts` + 1 import in `sessions.contribution.ts`!) |
| **3. Vespra Docs, Blueprint & Agent Governance** | 14 (`12 A`, `2 M`) | `+1,744` / `-0` | `AGENTS.md`, `docs/vespra/*` (`AGENT_ONBOARDING.md`, `ARCHITECTURE_BLUEPRINT.md`, discussions, features, handoffs), `.agents/skills/launch/scripts/launch.sh` (#1, #5, #6, #7, #13) | **Very Low** (`AGENTS.md` + `launch.sh` only) |
| **4. Product Identity, OpenVSX & Telemetry Kill-Switch** | 9 (`1 A`, `8 M`) + `product.ts` (`1 M`) | `+230` / `-68` | `product.json` branding (`Vespra`, `.vespra`, `vespra://`, `docs.vespra.cloud`), OpenVSX `extensionsGallery` (#12), hard telemetry disablement in `telemetryService.ts` & `1dsAppender.ts` (#2, #3, #4, #10) | **Medium** (`product.json` `+64/-39`) |
| **5. Agents Window Default, Auth-Gate Bypass & First-Paint Branding** | 15 (`0 A`, `15 M` across `sessions/`, `code/`, `workbench/`) | `+255` / `-57` | Launch `--agents` window by default without sign-in (`app.ts`, `sessionsAuthGate.ts`, #8), allow user extensions in Agents window (#11), Vespra welcome eyebrow & focal glow (`newChatWidget.ts`, `sessionsSetUpService.ts`, #17) | **Medium** (`app.ts` `+30/-1`, `sessionsSetUpService.ts` `+47/-10`, `newChatWidget.ts` `+48/-1`, `sessionsAuthGate.ts` `+35/-5`) |
| **6. Markdown Editor Default Mode (`edit`)** | 5 (`0 A`, `5 M`) | `+89` / `-6` | `extensions/markdown-language-features`: default `markdown.editor.defaultMode` to `"edit"` (#9) | **Low** (`markdownEditorProvider.ts` `+28/-3`) |
| **7. Headless Linux Secret Storage (`--password-store=basic`)** | 1 (`0 A`, `1 M`) | `+17` / `-1` | `src/mainImpl.ts`: default `password-store` to `"basic"` on Linux when unset in `argv.json` so startup never blocks on OS keyring prompts | **Low** (`src/mainImpl.ts` `+17/-1`) |
| **8. Telemetry/Experimentation Pruning & Distro Pin Adjustments** | 33 (`0 A`, `33 M`) | `+245` / `-195` | Disable spellcheck dictionary auto-download (`desktop.contribution.ts`), hide telemetry settings (`telemetryService.ts`, `editTelemetry.contribution.ts`), disable `assignmentService` TAS network calls, disable Copilot extension telemetry (`extensions/copilot/.../services.ts` `+6/-34`), plus minor `package.json` version/proposal syncs | **Low–Medium** |

---

## 3. Layer-by-Layer Distribution of Fork Changes

| Repository Layer | Changed Files | Additions | Deletions | Notes |
|---|---:|---:|---:|---|
| `extensions/` | 197 | +6,299 | -50 | 181 files in `extensions/theme-vespra-relay/`, 5 in `markdown-language-features/`, 1 in `copilot/`, 10 single-line `package.json` syncs |
| `docs/` | 14 | +1,917 | -0 | 100% isolated under `docs/vespra/` |
| `vs/workbench` | 30 | +2,186 | -172 | 8 added files for Vespra Projects (`contrib/sessions/`), `workbenchThemeService.ts`, `sessionsAuthGate.ts`, `newChatWidget.ts` |
| `vs/sessions` | 8 | +423 | -20 | `projects.contribution.ts` (`+362`), `sessionsSetUpService.ts` (`+47/-10`), `sessionsServices.registration.ts` (`+3`) |
| `vs/platform` | 11 | +132 | -29 | Telemetry neutralization (`telemetry/*`), `extensionGalleryManifestService.ts` (`+3/-1`) |
| `vs/platform/agentHost` | 3 | +24 | -5 | `agentHostMicrosoftTelemetry.ts` (`+3/-5`), `agentService.ts` (`+15`), `agentHostCustomizationConfig.ts` (`+6`) |
| `root-and-config` | 5 | +114 | -40 | `product.json` (`+64/-39`), `src/mainImpl.ts` (`+17/-1`), `AGENTS.md`, `.agents/skills/launch/scripts/launch.sh` |
| `vs/code` | 1 | +30 | -1 | `src/vs/code/electron-main/app.ts` (open Agents window by default) |
| `vs/base` | 1 | +10 | -0 | `src/vs/base/common/product.ts` (`ISharedProductConfiguration` fields; zero core `base` logic touched) |
| `vs/editor` | 1 | +2 | -0 | `src/vs/editor/common/config/editorConfigurationSchema.ts` |
| `vs/server` | **0** | **0** | **0** | **100% identical to upstream `1.150.0`** |

---

## 4. High-Touch Upstream Conflict Hotspots (Modified Files in `src/` and `product.json`)

When rebasing or merging upstream `1.151.0+`, 206 added files merge automatically without conflict. Review effort concentrates on these **14 primary modified upstream files**:

| File | Delta (`+`/`-`) | Hunks | Feature | Exact Upstream Coupling |
|---|---:|---:|---|---|
| `src/vs/workbench/services/themes/common/workbenchThemeService.ts` | `+103/-97` | 5 | Vespra Relay Theme | Hardwires `Vespra Relay Dark` / `Light` / `Contrast`, `vespra-relay-file-icons`, and `vespra-relay-product-icons` as permanent defaults |
| `product.json` | `+64/-39` | 4 | Identity & OpenVSX | Product names, bundle IDs, `docs.vespra.cloud` URLs, `onboardingThemes`, `extensionsGallery` (OpenVSX), `enableTelemetry: false` |
| `src/vs/workbench/contrib/sessions/browser/chat/newChatWidget.ts` | `+48/-1` | 3 | Agents First Paint & Projects | Renders Vespra welcome eyebrow/heading + injects active Vespra Project instructions, knowledge attachments (max 8), and MCP enablement on prompt send via `projectContext.ts` |
| `src/vs/sessions/browser/sessionsSetUpService.ts` | `+47/-10` | 3 | Agents First Paint | Skips mandatory Copilot sign-in blocking on first paint so Vespra welcome screen renders immediately |
| `src/vs/workbench/services/sessions/browser/sessionsAuthGate.ts` | `+35/-5` | 2 | Signed-Out Agents | Allows opening the Agents window without an active GitHub/Microsoft auth session |
| `src/vs/workbench/contrib/sessions/browser/chat/media/chatWidget.css` | `+30/-4` | 2 | Agents First Paint | Vespra focal glow and welcome typography styling |
| `src/vs/code/electron-main/app.ts` | `+30/-1` | 2 | Default Agents Window | Routes empty/default startup into `windowsMainService.openAgentsWindow(...)` unless an explicit editor folder/file flag overrides it |
| `extensions/copilot/src/extension/extension/vscode-node/services.ts` | `+6/-34` | 2 | Telemetry Kill-Switch | Replaces Copilot telemetry sender with no-op null telemetry service |
| `extensions/markdown-language-features/src/preview/markdownEditorProvider.ts` | `+28/-3` | 2 | Markdown Default | Opens custom markdown editor in `edit` mode by default |
| `src/mainImpl.ts` | `+17/-1` | 1 | Linux Keyring Fix | Injects `password-store: "basic"` on Linux when unconfigured in `argv.json` |
| `src/vs/platform/telemetry/common/telemetryUtils.ts` | `+15/-0` | 2 | Telemetry Kill-Switch | Forces `supportsTelemetry()` -> `false` when `productService.enableTelemetry === false` |
| `src/vs/platform/telemetry/common/1dsAppender.ts` | `+12/-2` | 2 | Telemetry Kill-Switch | Blocks 1DS network transmission at the appender boundary |
| `src/vs/workbench/contrib/sessions/browser/views/sessionsView.ts` | `+4/-0` | 2 | Vespra Projects | Mounts `ProjectsSidebarWidget` (`.agent-sessions-projects`) above the sessions list |
| `src/vs/sessions/services/sessions/browser/sessionsServices.registration.ts` | `+3/-0` | 1 | Vespra Projects | Registers `registerSingleton(IProjectsService, ProjectsService, InstantiationType.Delayed)` |

---

## 5.Telemetry, Endpoint & Package License Audit Summary

From `.reveng-dumps/prescan/ms-telemetry-audit.json` (`23,074` files and `140` `package.json` manifests scanned):

1. **Telemetry & Experimentation Runtime Status**:
   - `product.json`: `enableTelemetry: false`, `enabledTelemetryLevels: { error: false, usage: false }`, `removeTelemetryMachineId: true`, `aiConfig: CLEAN`, `tasConfig: CLEAN`, `msftInternalDomains: CLEAN`.
   - Compiled telemetry schema (`.reveng-dumps/prescan/telemetry-build.json`, extracted via `vscode-telemetry-extractor`): upstream `GDPR` annotations remain in source comments for CI compatibility, while runtime emission is inert.
2. **Hardcoded Non-Test Endpoint Inventory (`534` total hits)**:
   - `ms-docs-links` (`425` hits: `244` `aka.ms/`, `181` `code.visualstudio.com`): Help strings, setting descriptions, and walkthrough links across upstream contributions (including 4 doc links inside `src/vs/platform/agentHost/common/`).
   - `github-copilot` (`31` hits: `22` `githubcopilot.com`, `9` `api.github.com/copilot`): `product.json#defaultChatAgent` and `src/vs/platform/agentHost/node/copilot/` SDK router.
   - `ms-cdn-webview` (`24` hits: `vscode-cdn.net`): `product.json#webviewContentExternalBaseUrlTemplate` and webview preloads.
   - `ms-cdn-update` (`15` hits) & `ms-telemetry` (`8` hits): Fallback constants inside inert `update/` and `telemetry/` modules when product keys are unset.
   - `vespra` (`13` hits) & `openvsx` (`7` hits): Vespra docs/repo links and OpenVSX gallery configuration.
3. **Package License Audit (`140` `package.json` files)**:
   - `118` packages declare explicit permissive SPDX strings (`MIT`, `ISC`, `Apache-2.0`, `BSD-*`).
   - All `22` flagged manifests in `.reveng-dumps/prescan/ms-telemetry-audit.json` are internal private monorepo sub-packages (`"private": true` with `"UNSPECIFIED"` license field, e.g., `build/`, `remote/`, `test/*`, internal extensions) covered by the root MIT `LICENSE.txt` — **zero proprietary third-party packages are bundled in the tree** (note that `product.json#builtInExtensions` downloads `ms-vscode.js-debug*` MIT binaries from GitHub during postinstall).

---

## 6. Git Merge-Base Repair Recipe Before Upstream `1.151.0`

Because PR #23 (`b55c4378fcc`) squash-merged upstream `1.150.0` (`c1c08d4bc39acf595a956a93846b9cd257d466af`), git's `merge-base` is currently `3540b9a5528` (`1.146.0` era). Before merging `1.151.0`:

```bash
git fetch --no-tags https://github.com/microsoft/vscode.git refs/tags/1.150.0:refs/remotes/upstream-tag/1.150.0
git merge -s ours --no-edit refs/remotes/upstream-tag/1.150.0
```

`-s ours` keeps Vespra's exact working tree (`0` file changes) while recording `c1c08d4bc39` as the second parent so `git merge refs/tags/1.151.0` computes a clean three-way diff strictly over `1.150.0..1.151.0`.
