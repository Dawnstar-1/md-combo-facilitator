# Meta Benchmark Report (Fair Uniform MCTS)
- **Generated:** 2026-12-28T14:25:22.697Z
- **Solvers:** G1=`ocg_live_solver_v4_5.exe` | G2=`ocg_going_second_v3_3.exe`
- **Protocol:** 8 identical CRN hands/regime @ 4500ms/hand, 6 threads, Seed=9102026 (0% neural bias)

| Deck | Size / HT | Legality | G1 Pure (Sc / INT / FTK% / MaxBurn) | G1 Blind HT (Sc / INT / FTK% / MaxBurn) | G2 Meta (EV / Clr% / OTK% / MP2) | Match EV | Paired Δ vs #1 (t) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **unchained-brew-v3 (Brew-Zero)** (`unchained-brew-v3-brew`) | 49M/15E (18 HT) | LEGAL | 4.85 / 2.84 / 0% / 1200 (brk 0) | 6.01 / 3.41 / 0% / 1200 (brk 0) | 50.71 / 63% / 0% / 2.25 | **48.96** | — |
| **DC Dec 2026 #61 Unchained Fiendsmith** (`meta-dc-dec2026-unchained-fiendsmith`) | 40M/15E (12 HT) | LEGAL | 6.45 / 3.81 / 0% / 1200 (brk 0) | 6.17 / 3.66 / 0% / 1200 (brk 0) | 60.93 / 88% / 3% / 2.59 | **56.52** | **+7.56** (t=+2.40) |
| **MDM Dec 2026 Pure Unchained Impulse** (`meta-mdm-dec2026-unchained-pure-impulse`) | 40M/15E (12 HT) | SNAP | 5.81 / 3.47 / 0% / 0 (brk 0) | 6.45 / 3.72 / 0% / 0 (brk 0) | 39.84 / 59% / 3% / 1.84 | **46** | **-2.96** (t=-0.40) |
