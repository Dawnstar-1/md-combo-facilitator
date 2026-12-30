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

---

## Run `52644015628` — Commit `19c9b08` (2026-12-30, Phase 3 Official 7-Mechanic Depth-Audit)
- **Workflow:** https://github.com/Dawnstar-1/md-combo-facilitator/actions/runs/52644015628 (`12/12 success`, 28 min wall-clock)
- **Protocol:** Fixed held-out `seed=20261229`, `24` CRN hands/regime, **Shallow `3s/0g`** vs **Deep `15s/3g × 8h @ 5s`** equal-budget warm-up (`ocg_live_solver_v4_5.exe` / `ocg_going_second_v3_3.exe`).
- **Reports:** [Maliss](data/models/cloud-depth-audit-maliss.md) | [Unchained](data/models/cloud-depth-audit-unchained.md) | [Blue-Eyes](data/models/cloud-depth-audit-blue-eyes.md) | [Pendulum](data/models/cloud-depth-audit-pendulum.md) | [Ryzeal](data/models/cloud-depth-audit-ryzeal.md) | [Synchron](data/models/cloud-depth-audit-synchron.md) | [Branded](data/models/cloud-depth-audit-branded.md)

| Mechanic / Candidate | Shallow `3s/0g` Δ (`t`) | Deep `15s/3g` Δ (`t`) | Depth Drift | Deep Meta / Cand | Deep G1P / G1H / G2 Δ | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Maliss `s8`** | `+1.61` (`+0.87`) | **`+4.69` (`+2.64`)** | **`+3.08`** | `54.17 / 58.87` | **`+1.28`** / **`+1.67`** / `-3.53` | **PASS — DEPTH-INVARIANT WIN** |
| **Unchained `s8` Fiendsmith island\*** | `-0.75` (`-0.37`) | **`-0.64` (`-0.31`)** | **`+0.11`** | `53.99 / 53.35` | `-0.39` / `+0.11` / `-0.97` | **BORDERLINE / TIE (Depth-Stable)** |
| **Unchained `s8` Pure** | `-4.68` (`-2.79`) | `-4.84` (`-3.56`) | `-0.16` | `53.99 / 49.16` | `-1.27` / `-1.03` / `-0.52` | **STRUCTURAL GAP** |
| **Unchained MDM Pure** *(SNAP: 3x Impulse)* | `-0.62` (`-0.53`) | `+1.04` (`+0.69`) | `+1.66` | `53.99 / 55.03` | `-0.56` / `-0.41` / **`+5.86`** | **FAIL — STRUCTURAL (banlist only)** |
| **Blue-Eyes `s8` Primite** | `-2.69` (`-1.11`) | **`-1.51` (`-0.58`)** | **`+1.18`** | `56.96 / 55.45` | `-0.66` / `-0.49` / **`+1.47`** | **Close & improving w/ depth** |
| **Pendulum `s8`** | `+6.96` (`+3.07`) | **`+5.24` (`+2.08`)** | `-1.72` | `36.60 / 41.84` | **`+1.07`** / **`+1.57`** / `-1.34` | **BORDERLINE / TIE (Depth-Stable)** |
| **Ryzeal `s8`** | `+2.05` (`+0.66`) | **`-0.41` (`-0.11`)** | `-2.46` | `57.58 / 57.17` | `+0.93` / `+0.12` / `-3.82` | **BIAS ALERT — PILOT-DEPTH BIAS** |
| **Synchron `s8`** | `-0.82` (`-0.31`) | **`-5.15` (`-1.73`)** | `-4.33` | `53.06 / 47.91` | `-0.06` / `-0.38` / **`-7.95`** | **STRUCTURAL GAP + DEPTH BIAS** |
| **Branded `s8` Winner (`Predap`)** | `-1.52` (`-0.58`) | **`-7.68` (`-3.00`)** | `-6.16` | `54.09 / 46.41` | `-0.42` / `+0.29` / **`-16.00`** | **FAIL / HEAVY DEPTH BIAS** |
| **Branded `s8` Bystial island\*** | `-3.04` (`-1.23`) | **`-6.90` (`-2.52`)** | `-3.86` | `54.09 / 47.19` | `-0.72` / `-0.33` / `-10.06` | **STRUCTURAL GAP + DEPTH BIAS** |

*\*Retained stale Phase 1 shell label in `s8` (`shell-deck-sc-108` = Fiendsmith, `shell-deck-sc-f3` = Bystial); fixed in Batch J.*
