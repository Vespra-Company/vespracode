# Vespra docs

Everything specific to the Vespra Code fork lives here. Upstream Code OSS documentation and coding guidelines stay in `.github/` and are still authoritative for code style.

| Start here | Purpose |
|---|---|
| [AGENT_ONBOARDING.md](AGENT_ONBOARDING.md) | Read first. What the fork is, how to build and run it, fork rules, workflow, past mistakes, current state |
| [ARCHITECTURE_BLUEPRINT.md](ARCHITECTURE_BLUEPRINT.md) | Full architecture reference across all processes and subsystems. Section 18 lists every intentional difference from upstream |
| [reveng/MASTER_ARCHITECTURE.md](reveng/MASTER_ARCHITECTURE.md) | Reverse-engineering & codegraph suite (`1.150.0`): 7-layer/7-process topology, Top 56 DI services, live IPC/RPC/AHP & SQLite audits, [9-chapter `file:line` wiki](reveng/wiki/README.md), and `scripts/reveng/query-codegraph.mts` CLI |
| [discussions/](discussions/README.md) | Dated working notes, Q&A, research. Indexed in its README |
| [features/](features/README.md) | Roadmap tracker: `ideas.md` -> `planned.md` -> `implemented.md` |
| [handoffs/](handoffs/2026-11-13-projects-cursor-project.md) | Active Cursor Cloud Project handoffs (Vespra Projects / Relay Contexts) |
| [PHASE_1_SPEC.md](PHASE_1_SPEC.md) | Platform Phase 1 spec. Research notes live in [docs/research](../research/vespra-missing-picks.md); the later picks note supersedes earlier defaults where they disagree |

Conventions in one paragraph: one dated file per discussion topic with a `Status:` line; move feature entries forward between the three lists instead of duplicating them; when something in the fork delta changes, update the blueprint table and `features/implemented.md` in the same PR; never commit generated folders, secrets, or installed tools.
