# Vespra Code 1.150.0 — Reverse Engineering & Codegraph Suite

Start at [MASTER_ARCHITECTURE.md](MASTER_ARCHITECTURE.md) for the end-to-end 7-layer, 7+ process synthesis, Top 56 DI services table, Embedded/Detached UI seams, and Vespra fork deconstruction blueprint.

## Phase Reports

| Report | Summary |
|---|---|
| [MASTER_ARCHITECTURE.md](MASTER_ARCHITECTURE.md) | Master 7-layer + multi-process synthesis, Top 56 DI services, UI/headless seams, deconstruction plan |
| [00-tooling-and-playbook-audit.md](00-tooling-and-playbook-audit.md) | Verification of playbook skills/CLIs (`madge`, `webcrack`, `hexvero`, `microsoft/skills`) and 1.150.0 adaptations |
| [00-vespra-fork-delta.md](00-vespra-fork-delta.md) | Exact `272`-file (`+11,166/-329`) diff against upstream `1.150.0` (`c1c08d4bc39`), telemetry/endpoint/license audit |
| [01-layer-rules.md](01-layer-rules.md) | Machine-enforced vertical & horizontal layer rules (`eslint.config.js`, `layersChecker.ts`, `layersTypeCheck.ts`) |
| [02-runtime-registries.md](02-runtime-registries.md) | Live runtime DI singletons, commands, menus & keybindings across Editor Workbench and `--agents` Window |
| [03-ipc-and-rpc-topology.md](03-ipc-and-rpc-topology.md) | Cross-process VQL IPC, Extension Host `RPCProtocol`, and Agent Host `AHP v1.2.0` (`13,189` live frames) |
| [04-storage-schema.md](04-storage-schema.md) | SQLite `state.vscdb` (`ItemTable`), `agent-host.db` (`14` tables), `session.db` (`14` tables), and `sessions.projects.relayContexts` |
| [05-builtin-extensions.md](05-builtin-extensions.md) | `97` built-in extensions, `192` proposed APIs, `theme-vespra-relay`, and OpenVSX `.vsix` pipeline |
| [wiki/README.md](wiki/README.md) | 9 citation-backed (`file:line`) subsystem chapters (`base`, `platform`, `editor`, `workbench`, `sessions`, `agentHost`, `code`, `server`, `extensions`) |

## Repeatable CLI Tools (`scripts/reveng/`)

```bash
# Regenerate prescan, telemetry/license audit, and upstream 1.150.0 fork delta (.reveng-dumps/prescan/)
node --experimental-strip-types scripts/reveng/prescan-and-delta.mts

# Regenerate full TypeScript AST codegraph, DI graph, IPC triage, and static storage keys (.reveng-dumps/static/ & db/)
node --experimental-strip-types scripts/reveng/extract-codegraph.mts

# Query services, Reverse-DI dependents, module callers/callees, IPC channels, and feature slices
node --experimental-strip-types scripts/reveng/query-codegraph.mts summary
node --experimental-strip-types scripts/reveng/query-codegraph.mts service IProjectsService
node --experimental-strip-types scripts/reveng/query-codegraph.mts slice vespra-projects-relay-contexts
```
