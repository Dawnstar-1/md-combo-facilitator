# Brew-Zero & Witchcrafter-Zero — Progress Roadmap & Scientific Validity Guide

**Last Updated:** `2026-12-30` | **Current Milestone:** Batch K (Exact Jan 8, 2027 MD Banlist + Modern Dec 2026 MDM Benchmarks) | **Active Goal:** Zero-hardcoding, Lean-verified Yu-Gi-Oh! Master Duel deckbuilding that **genuinely matches and beats human competitive lists** across all 7 summoning mechanics — *not* merely lists that our current AlphaZero/MCTS pilot finds easier to play.

> **Related Docs:** [BENCHMARK_LEDGER.md](BENCHMARK_LEDGER.md) (fixed-seed `20261229` official scores) · [STATE_AND_FIX_LOG.md](STATE_AND_FIX_LOG.md) (engineering changelog) · [CLOUD_SETUP.md](CLOUD_SETUP.md) (GitHub Actions runner guide)

---

## 1. Visual Roadmap

```mermaid
flowchart LR
  P0["Phase 0: Native Solvers & Lean 4\n(ocg_live_solver_v4_5, g2_v3_3,\nOptimizerTheorems.lean)"]
  P1["Phase 1: Hygiene & CI Gate\n(Batches A-E: 3-Tier Suite,\nSummonability, Lock Extraction)"]
  P2["Phase 2: Human-Parity Deckbuilding\n(Batches F-I: 7 Mechanics,\nLegal Dec 2026 Meta, Role Classifier)"]
  P3["Phase 3: Anti-Solver-Bias Audit\n(Depth-Scaling 3s vs 15s,\nHeld-Out 20261229 24h Scoreboards)"]
  P4["Phase 4: Beyond-Human Discovery\n(Full AlphaZero Graduation,\nNovel Engines & FTK Lines)"]

  P0 --> P1 --> P2 --> P3 --> P4
```

| Phase | Status | Core Deliverable | Proof / Exit Criteria |
| :--- | :---: | :--- | :--- |
| **Phase 0** | **Done** | Native C# `ocgcore.dll` G1/G2 solvers, Residual AlphaZero trainer, Lean 4 acceptance/CRN theorems | `0 sorryAx`, Open-CL2 chains, live `v3-selene` (`9.34`) & `v3-g2b` (`61.63 EV`) |
| **Phase 1 (Batches A–E)** | **Done** | 3-Tier CI gate, autonomous 19,337-card engine miner, lock & summonability checks, umbrella suppression, bridge isolation | `156/156` assertions PASS, 9/9 `s4` Cloud brews clean |
| **Phase 2 (Batches F–I)** | **Done** | Activatable deck-setters, immediate Spell ROTAs, board-dependent `1x` extenders, `EFFECT_TYPE_ACTIVATE` scoping, Deck-banish starters, self-wipe guard, `2x` core ED, named seed targets, Race+Attr tutor bonus, Dec 2026 legal meta benchmarks | **All 7/7 `s8` mechanics** complete: **4 outright wins** (`Maliss +4.06`, `Ryzeal +6.36`, `Synchron +2.27`, `Pendulum +9.76`), **2 virtual ties** (`Blue-Eyes -0.41`, `Branded -0.41`), `Unchained` `compact-engine` Fiendsmith `50.98` (vs Pure `48.08`); `188/188` assertions PASS |
| **Phase 3 (Audit #1 Done)** | **Done / Iterating** | **Anti-Solver-Bias Depth-Scaling Audit** (`52644015628`, `12/12` GREEN, `3s/0g` vs `15s/3g`, `24h`, `seed=20261229`) | Caught pilot-depth bias on `Synchron` (`-5.15`), `Branded` (`-7.68`), `Ryzeal` (`-0.41`); certified **`Maliss +4.69` (`t=+2.64`)**, `Unchained Fiendsmith -0.64`, `Blue-Eyes -1.51` (improving), `Pendulum +5.24` |
| **Phase 4** | **Planned** | Full AlphaZero graduation (`train-deck.mjs`) on certified `s8+` winners, deep FTK/combo discovery, & real human-vs-brew Duel testing | Certified list beats human Dec 2026 tournament builds on held-out seeds AND in manual/ladder play |

---

## 2. 7-Mechanic Progress Trajectory (`s4 → s8`, Cloud Phase 2B Playoffs)

> *Note:* `s4`/`s5` compared `ryzeal-ydk`, `branded-despia-ydk`, `maliss-ydk`, and `supreme-king-pendulum-ydk` against **pre-banlist** lists. Starting in **Batch G (`s6`)**, **all** meta comparisons are strictly **Dec 2026 MD-legal `40M/15E`** (except the 2 exact scraped tournament snapshots noted in `STATE_AND_FIX_LOG.md`). Single-run Phase 2B numbers are directional; official certification uses the fixed-seed `20261229` **Phase 3 `depth-audit`** below.

| Mechanic | Deck | `s4` Match EV (Δ Meta) | `s5` Match EV (Δ Meta) | `s6` Match EV (Δ Legal Meta) | `s7` Match EV (Δ Legal Meta) | `s8` Match EV (Δ Legal Meta) | Structural Status (`s8`) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Cyberse/Link** | Maliss | `50.39` (`-9.83`*) | `51.39` (`-6.09`*) | `51.86` (`-5.08`) | `49.93` (`-7.79`) | **`63.73` (`+4.06` WIN)** | `40M`, `Pure + 2x Impulse`, `3x Chessy Cat`, Cyberse Link ED; all 3 islands beat meta |
| **Xyz** | Ryzeal | `49.72` (`-13.58`*) | `52.66` (`-11.33`*) | `52.03` (`+3.41`) | `50.70` (`+3.56` WIN) | **`55.66` (`+6.36` WIN)** | `40M`, `0x Dark Hole Dragon`, `1x Bonfire`, `1x Star/Node/Palm`, `2x Detonator/Duo Drive` |
| **Synchro** | Synchron | `43.91` (`+1.80`) | `51.30` (`+4.35`) | `49.70` (`+7.12`) | `52.44` (`+8.45` WIN) | **`48.08` (`+2.27` WIN)** | `40M`, `G1=5.18` vs `4.46`, `G2=52.99` vs `54.46` *(depth-audit queued!)* |
| **Pendulum** | Supreme King | `41.95` (`+3.51`*) | `38.31` (`-0.78`*) | `39.68` (`+6.91`) | `45.99` (`+12.72` WIN) | **`43.82` (`+9.76` WIN)** | `42M`, `3x Double Iris`, `2x Lightwurm`, `2x Z-ARC` *(depth-audit queued!)* |
| **Normal/Synchro** | Blue-Eyes | `47.09` (`-7.14`) | `50.92` (`-3.81`) | `49.72` (`-7.53`) | `52.63` (`-3.87`) | **`55.12` (`-0.41` TIE)** | `42M`, `Primite`, `1x Mausoleum` (MVP), `0x Priestess`, `0x Toon Ultimate`, `Hieratic Seal` |
| **Fusion** | Branded | `53.90` (`+1.21`*) | `46.28` (`-7.53`*) | `55.66` (`-0.98`) | `57.82` (`+2.47` WIN) | **`53.84` (`-0.41` TIE)** | `40M`, `Predap` tail in winner (`53.84`); `compact-engine` Bystial hit `53.36` (`85%` Clr) |
| **Link** | Unchained | `49.52` (`-1.82` / `-0.79`) | `50.82` (`-1.49` / `-1.95`) | `48.77` (`-4.61` / `-2.49`) | `49.89` (`-1.90` / `-0.10` TIE) | **`48.08` (`-2.65` / `-2.05`)** | `40M`, clean core (`3x Aruha/Reincarnation`, `0x Wailing`); Fiendsmith island hit **`50.98`** |

*\* Pre-banlist meta benchmark.*

---

## 3. Critical Question: *"Are We Building Better Decks, or Just Solver-Friendly Decks?"*

**This is the single most important scientific risk in the entire project — and the honest answer today is: *both* are happening depending on the deck.**

When our search budget is `5s/hand` with `0–2` warm-up generations, the solver systematically **over-rates** simple, linear, low-branching decks (where random/shallow MCTS finds near-optimal lines immediately) and **under-rates** deep, combinatorial, high-ceiling decks (where missing one non-obvious intermediate step tanks the rollout score).

### Honest Per-Deck Audit (`s7` Winners)

| Deck | Verdict Today | Why? (Concrete Evidence) |
| :--- | :---: | :--- |
| **Unchained** (`-0.10` vs MDM Pure, `-1.90` vs DC #61) | **High structural confidence** | Near-identical human skeleton (`3x Aruha, 3x Prison, 3x Reincarnation, 3x Sharvara, 3x Shma, 2x Yama, 1x Caesar, 2x Dominus Impulse, 0x Wailing`). *Residual gap on `seed=20261229` (`s5` vs DC #61) needs re-measuring with **`s7`**, not `s5`.* |
| **Branded** (`+2.47` vs legal `branded-despia-ydk`) | **Mixed — verify at depth** | Pure `40c` Branded + `3x High Spirits` + `2x Albion` is structurally great, *but* `branded-despia-ydk` runs deeper `Cartesia/Granguignol/Lubellion` lines that shallow `5s` MCTS can under-pilot. Needs a `3s vs 15s` depth check. |
| **Ryzeal** (`+3.56` vs legal `ryzeal-ydk`) | **Mostly real, 1 artifact found** | Core ratios (`1x Ice/Ext/Sword/Star/Node/Palm`, `2x Detonator/Duo Drive`, `3x Lightning Crash`) match Dec 2026 MD meta. **However**, `s7` included **`2x Dark Hole Dragon` (`play=0%`)** because `staplePool` was slightly too small — fixed in Batch I. |
| **Blue-Eyes** (`-3.87` vs `blue-eyes-primite-ydk`) | **Real structural gap closing** | `Core + Primite` (`3x Ether Beryl`, `3x Lordly Lode`, `0x Rage`, `2x Spirit`) is genuinely converging toward human Blue-Eyes Primite. Batch I fixes the remaining 3 structural bugs (`Mausoleum of White`, `Priestess`, `Blue-Eyes Toon Ultimate Dragon`). |
| **Maliss** (`-7.79` vs legal `maliss-ydk`) | **Real gap (solver sees it!)** | Notice the solver *correctly* scored human `maliss-ydk` **`+7.79` higher** because `maliss-ydk` runs `@Ignister` (`Backup/Wizard`), `3x Chessy Cat`, and Cyberse Link climbers (`Link Decoder`/`Transcode`/`Allied Code Talker`). Fixed in Batch I. |
| **Synchron** (`+8.45` brew / `+1.01` scoreboard vs DC #48) | **High pilot-bias risk** | On `cloud-scoreboard-synchron.md` (`5s`), DC #48 **never hit its 8,000-damage FTK** (topped out at `5500` burn!). Our brewed Synchro-spam/handtrap deck plays much more forgivingly inside a `5s` MCTS budget than a fragile FTK route. |
| **Supreme King Pendulum** (`+12.72` vs `supreme-king-pendulum-ydk`) | **High pilot-bias risk** | Pendulum decks have massive branching factor (`Electrumite → Astrograph → Scale swaps`). The `+12.72` margin likely reflects **simpler handtrap-dense `40c` plays better at `5s`**, not that cutting `Dragon Shrine`/`Harmonizing`/`Skullcrobat Joker` is objectively stronger in human hands. |

### The 3-Check Anti-Solver-Bias Protocol (Phase 3 Certification Gate)

Before **any** brewed deck is officially declared *"better than human competitive meta"* in [BENCHMARK_LEDGER.md](BENCHMARK_LEDGER.md), it must pass **all three** checks:

1. **Check 1 — Structural Sanity & Zero Dead-Card Audit:**
   - Every core/engine ED target has `>= 1` legal Main Deck material/target (enforced via `extractDeckQueries` & `canDeckSummonExtraCard`).
   - Zero `play=0%` filler bricks (e.g., `Dark Hole Dragon`, `Blue-Eyes Toon Ultimate Dragon`, `Rage with Eyes of Blue`) and zero unsummonable ED slots.
   - Compare card overlap & engine choices directly against top Dec 2026 tournament lists — any *intentional* divergence must be explainable by live Duel telemetry, not missing search/role metadata.
2. **Check 2 — Compute-Scaling / Depth-Invariance Test (`3s/0-gen` vs `15s/3-gen`):**
   - Benchmark `(Brew Winner, Human Meta)` on the **same fixed hands** at **two** compute budgets:
     - **Shallow:** `3000ms`, uniform MCTS (`0` warm-up gens)
     - **Deep:** `15000ms`, equal-budget AlphaZero warm-up (`3` gens, `8–10` hands)
   - **Interpretation:**
     - `Δ(Brew - Meta)` **stays positive or grows** at `15s` → **Likely genuine deck advantage.**
     - `Δ(Brew - Meta)` **shrinks or flips negative** at `15s` → **Pilot-depth bias detected!** (The human deck is actually stronger; our solver just needs deeper search or a stronger AlphaZero pilot before trusting deck edits on that archetype.)
3. **Check 3 — Held-Out Fixed-Seed Multi-Regime Gate (`seed=20261229`, `24` hands/regime):**
   - Must hold across **G1 Pure**, **G1 Blind HT**, and **G2 Meta** on untouched seeds with paired **`t >= 1.5`** — preventing single-seed playoff luck and one-dimensional "glass cannon" overfitting.

---

## 4. Exact Next Steps (From Here to True Beyond-Human Decks)

- [x] **Batch F (`42315f5`):** Activatable deck-setters, immediate Spell ROTAs, `Primite` priority, compact `40c` Turn-0 pivots.
- [x] **Batch G (`dab288d`):** Lua board-dependent `1x` extenders (`Star/Node/Palm Ryzeal`, `Wizard @Ignister`), pure-shell exemption, Dec 2026 legal meta refresh.
- [x] **Batch H (`5154d2f`):** `EFFECT_TYPE_ACTIVATE` scoping, Deck-banish starters, self-wipe guard, Cont/Field ROTA scaling, `2x` core ED (`Yama`, `Spirit`, `Crypter/Binder`).
- [x] **Batch I (`106a1f6`, `s8` — 7/7 Complete):** `EVENT_BECOME_TARGET` guard (`0x Priestess`), `AddProcMixN`/`TYPE_TOON` block (`0x Toon Ultimate`), explicit seed-core target reservation (`1x Mausoleum`), Race+Attr tutor bonus (`@Ignister` #1 for Maliss), `3x Chessy Cat`, Cyberse/Dragon ED pools, expanded `staplePool` (`0x Dark Hole Dragon`, `1x Bonfire`). Results: **Maliss `+4.06` WIN**, **Ryzeal `+6.36` WIN**, **Synchron `+2.27` WIN**, **Pendulum `+9.76` WIN**, **Blue-Eyes `-0.41` TIE**, **Branded `-0.41` TIE**, **Unchained `-2.05` / `-2.65` (Fiendsmith island `50.98`)**.
- [x] **Phase 3 Audit #1 (`52644015628`, `19c9b08` — 12/12 GREEN):** Official 7-mechanic `3s/0g` vs `15s/3g` audit locked in [BENCHMARK_LEDGER.md](BENCHMARK_LEDGER.md). Proved **Maliss `+4.69` (`t=+2.64`)** is depth-invariant, **Unchained Fiendsmith (`-0.64`)** beat Pure (`-4.84`), and exposed pilot-depth bias in **Synchron (`-5.15`)**, **Branded (`-7.68`)**, and **Ryzeal (`-0.41`)**.
- [x] **Batch J (`5d8fa58`, `s9` — 4/4 GREEN):** Relaxed `SYNERGY_EV` false parasite penalty, fixed post-swap island naming, added `--playoff-ms 10000`, and fixed `canDeckSummonExtraCard` precision. **Unchained jumped `+6.31` (`48.08 → 54.39`, virtual tie `-0.33` w/ DC #61!)**, Fiendsmith hit `53.50`, Ryzeal picked up `Infernal Flame Banshee`, Branded exposed `-3.02` gap at `10s`.
- [x] **Batch K (Exact Jan 8, 2027 MD Banlist + Fresh Dec 2026 MDM Benchmarks):** Replaced OCG-derived `md-banlist.json` with the **exact 211-card official Jan 8, 2027 Master Duel list** (`unresolved=0`, fixed `Fallen of the White Dragon` alias bug). Replaced all 5 canonical `*-ydk.json` benchmarks with real Master I / WCS lists from `masterduelmeta.com` + added **`Artmage`** (Tier 2) & **`Branded Chaos Ritual`** (Tier 3 / Tier 1 Engine).
- [ ] **Phase 3b (`depth-audit-s9`, `52660584693` — Running):** Testing `Unchained s9` & `Ryzeal s9` @ `15s/3g`, plus **`Synchron s9`, `Branded s9`, `Pendulum s8` @ `45s/4g`**. Next step after reading `45s`: build the **Shared Universal AlphaZero Backbone** (card-property embeddings pretrained across clean Jan 8, 2027 decks)!
- [ ] **Phase 3b (If Depth-Bias Appears on Synchron/Pendulum/Branded):** Train a deeper shared/per-archetype AlphaZero pilot (`train-deck.mjs` Stages A–C) **first**, then re-run Brew-Zero mutation selection using the stronger pilot so high-ceiling lines (FTKs, Electrumite loops, Cartesia lines) are fairly valued!
- [ ] **Phase 4:** Graduate certified `s8+` winners into full AlphaZero training + Stage D2 beyond-human tech discovery.
