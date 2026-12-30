# Benchmark Ledger (Held-Out Cloud Scoreboard)

> **Progress & Scientific Validity:** See [PROGRESS_ROADMAP.md](PROGRESS_ROADMAP.md) for the 7-mechanic trajectory (`s4 → s7`) and the **3-Check Anti-Solver-Bias Protocol** (`3s vs 15s` depth-invariance test).

Every row uses the **fixed, never-tuned-on held-out seed `20261229`** (`24` CRN hands/regime @ `5000ms`, `4` workers, equal-budget `2g × 8h @ 4000ms` pilot warm-up per deck) on GitHub Actions `windows-latest` (`ocg_live_solver_v4_5.exe` / `ocg_going_second_v3_3.exe`).

## Run `52481110318` — Commit `7e11503` (2026-12-29, Post-Batch-A Baseline)
- **Workflow:** https://github.com/Dawnstar-1/md-combo-facilitator/actions/runs/52481110318 (`5/5 success`)
- **Reports:** [cloud-scoreboard-unchained.md](data/models/cloud-scoreboard-unchained.md) | [cloud-scoreboard-synchron.md](data/models/cloud-scoreboard-synchron.md)

### Unchained (Held-Out Seed `20261229`, `24h @ 5000ms`)
| Deck | Size / HT | Legality | G1 Pure (Sc / INT) | G1 Blind HT (Sc / INT) | G2 Meta (EV / Clr% / OTK% / MP2) | Match EV | Δ vs Brew (t) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`unchained-s2-brew`** *(pre-Batch-A brew)* | `40M/15E` (13) | LEGAL | `5.66 / 3.34` | `4.71 / 2.98` | `47.18 / 64% / 0% / 2.10` | **44.39** | — |
| **DC Dec 2026 #61 Unchained Fiendsmith** | `40M/15E` (12) | LEGAL | `6.24 / 3.81` | **`4.91 / 3.13`** | `52.51 / 67% / 1% / 2.07` | **48.38** | **`+3.98`** (`t=+1.88`) |
| **MDM Dec 2026 Pure Unchained Impulse** | `40M/15E` (12) | SNAP | **`6.44 / 3.84`** | `4.82 / 3.02` | **`54.17 / 74% / 0% / 2.01`** | **49.20** | **`+4.80`** (`t=+1.93`) |

### Synchron (Held-Out Seed `20261229`, `24h @ 5000ms`)
| Deck | Size / HT | Legality | G1 Pure (Sc / INT / FTK% / MaxBurn) | G1 Blind HT (Sc / INT / FTK% / MaxBurn) | G2 Meta (EV / Clr% / OTK% / MP2) | Match EV | Δ vs Brew (t) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`synchron-s2-brew`** *(pre-Batch-A brew)* | `40M/15E` (10) | LEGAL | `5.69 / 2.78 / 0% / 2300` | **`4.39`** `/ 2.23 / 0% / 1400` | **`44.78 / 52%`** `/ 0% / 1.71` | **42.30** | — |
| **DC Dec 2026 #48 Synchron FTK** | `40M/15E` (12) | SNAP | **`5.93 / 2.96`** `/ 0% / 3200` | `4.28 /` **`2.33`** `/ 0% / 2800` | `42.12 / 51% / 3% / 1.34` | **40.95** | **`-1.34`** (`t=-0.71`) |
