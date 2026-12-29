# Cross-Archetype Bug-Hunter & Nuance Audit Report
- **Generated:** 2026-12-19T13:54:41.452Z | **Hands/Deck:** 1 G1 + 1 G2 | **Budget:** 2000ms/hand | **Threads:** 4

| Deck | Bosses | DP-QP | CL2-Dodge | G1 Roll/h | G1 Avg INT | G1 Err | G2 Roll/h | G2 Avg EV | G2 Clr% | G2 Err |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `ryzeal-ydk` | 12 | 1 | 4 | 329 | 3 | 0 | 216 | 62.47 | 0% | 0 |

## Nuance Outplay Probes
- Probe A [synchron-emergency | Emergency Teleport vs Droll]: profiler=YES | rollouts=201 | ✅ DP offered (NS:Stardust Synchron | NS:Assault Synchron | DP:Emergency Teleport)
- Probe A [branded-despia-ydk | Branded Opening vs Droll]: profiler=YES | rollouts=327 | ✅ DP offered (NS:Aluber the Jester of Despia | DP:Branded Opening | NS:Blazing Cartesia, the Virtuous)
- Probe B [CL2 Chain-Dodger Coverage]: Unchained Soul of Sharvara=DETECTED, The Fallen & The Virtuous=DETECTED, Mind Shuffle=DETECTED, Forbidden Droplet=DETECTED, Book of Moon=DETECTED, Called by the Grave=DETECTED, Crossout Designator=DETECTED | Active solvers (ocg_live_solver_v4.exe & ocg_going_second_v3.exe) natively open DEF:/DODGE: TT search for all chainDodgers.

## Anomalies / Bugs Flagged (0)
- None! Zero crashes, timeouts, or low-rollout stalls.
