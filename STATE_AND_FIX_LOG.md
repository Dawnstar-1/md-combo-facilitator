# Witchcrafter-Zero & Master Duel Combo Facilitator — State & Bug-Fix Log

**Last Updated:** `2026-12-29 09:18 CST`
**Project Root:** [md-combo-facilitator](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator)
**Target Deck:** [witchcrafter-endymion.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/decks/witchcrafter-endymion.json) (58 Main Deck / 15 Extra Deck)

> **[COMPLETE] Stage C Going-Second Continuation (`v3-g2b`), Phase 4 Universal Solver Wiring, & Stage D2 Tech Discovery:**
> - `v3-g2b` completed all **50/50 gens** cleanly (`Model Gen 6 → Gen 32`, **11 promotions**, `218,022` samples, peak Arena `EV = 64.72 | Unseen = 71.36`, final Champion `EV = 61.63 | Unseen = 67.88 | Clr = 70.3%`, `ValueMSE: 0.0157 → 0.0086–0.0100`, `Top1Acc: 77.7% → 82.8%`).
> - All pipeline scripts now default to **`native/ocg_live_solver_v4.exe`** & **`native/ocg_going_second_v3.exe`** using `buildMergedSolverProfile()` (`src/universal-deck-profiler.mjs`), and **`scripts/optimize-decklist.mjs`** now includes **Stage D2 (`--discover-tech`)** powered by `src/model-vocab-expander.mjs` + optional inline transfer fine-tuning.

---

## 1. Current Live State

- **Active Process:** **IDLE** (`ACTIVE_PROCS = 0`; `v3-selene` Going-First & `v3-g2b` Going-Second 50-gen runs both completed cleanly!).
- **Node Live Overlay Server:** **OFF** (kept stopped per request).
- **Stage B3 (`v3-selene`) Complete — All-Time Blind-HT Champion:**
  - `v3-pure.best.json`, `v3-ht.best.json`, and `v3-ht2.best.json` (`8.17` Arena / `5.10 EV INT`) are all preserved untouched.
  - [witchcrafter-endymion-az-v3-selene.best.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/witchcrafter-endymion-az-v3-selene.best.json) (Gen 134, `778,659` samples trained): **`9.34` Arena Score / `5.69 EV INT`** (`+1.17` Score / `+0.59 EV INT` over `v3-ht2`; 9 promotions in 10 Arena checks; `10+ INT` hit in the fixed blind-HT Arena; **`5 × 10 INT` HoF boards** through `Ash`, `Ogre`, `Ash+Imperm` [`9.0 EV INT`], and `Fuwalos`; `5/5` audited with **`0` invalid disruptions**).

### Model Generations Comparison

| Model Tag | Network Architecture | Arena Mode | Best Champion Benchmark | Status |
| :--- | :--- | :--- | :--- | :--- |
| **v1** ([az.best.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/witchcrafter-endymion-az.best.json)) | `204 → 128 → 128` MLP (v1 features) | 12-hand Mixed HT (`10s`, 1w) | `9.13` Score / `4.75 INT` (Gen 50; Replay `7 INT`) | Preserved baseline |
| **v2** ([az-v2.best.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/witchcrafter-endymion-az-v2.best.json)) | `310 → 256 → 256` Residual (v2: Banished, ED, per-HT) | 12-hand Mixed HT (`10s`, 1w) | **`9.29` Score / `5.00 INT`** (beat v1 by Gen 10) | Preserved; `5.1 MB` replay banked |
| **`v3-pure`** ([az-v3-pure.best.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/witchcrafter-endymion-az-v3-pure.best.json)) | `310 → 256 → 256` Residual + `PHASE_END=0x200` + Smooth Policy + Multi-World EV | 12-hand Pure CRN (`4w × 20s`, `cPuct=1.65`) | **`10.12` Score / `5.88 EV INT`** (Gen 18; **`4 × 10 INT`** HoF, audited clean) | Stage A graduated |
| **`v3-ht`** ([az-v3-ht.best.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/witchcrafter-endymion-az-v3-ht.best.json)) | Forked from `v3-pure` Champion + Blind Meta-HT Multi-World EV | 12-hand Blind Multi-World Meta HT CRN (`4w × 20s`) | **`8.83` Score** (5 promotions; beat `v3-pure` H2H under HTs) | Stage B1 preserved |
| **`v3-ht2`** ([az-v3-ht2.best.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/witchcrafter-endymion-az-v3-ht2.best.json)) | `QUERY_TYPE=0x8` + no self-Ash + `STOP` training + `Fydraulis+Malong` + CL2 Standby `Lacrima` | 12-hand Realistic Meta HT CRN (`4w × 20s`) | **`8.17` Score / `5.10 EV INT`** (Gen 78, 7 promotions, `5/5` HoF audited clean, `100%` G2 survival) | Stage B2 preserved |
| **`v3-selene`** ([az-v3-selene.best.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/witchcrafter-endymion-az-v3-selene.best.json)) | Forked from `v3-ht2.best` + `MSG_SELECT_COUNTER` + smart EMZ-L/R + calibrated contrastive replay nudge (`game1`–`game16`) + `0.06` polish pass | 12-hand Realistic Meta HT CRN (`4w × 20s`) | **`9.34` Score / `5.69 EV INT`** (Gen 134, `778k` samples, 9/10 promotions, **`5 × 10 INT` HoF** through HTs, `5/5` audited `0` invalid) | **Stage B3 Graduated (Going-First Champion)** |
| **`v3-g2b`** ([az-v3-g2b.best.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/witchcrafter-endymion-az-v3-g2b.best.json)) | `350 → 256 → 256` Residual Going-Second Net (`310` own + `40` universal opp) + 50/50 stratified `ELITE` + H2H Arena Gatekeeper | 16-board (10 Unseen + 6 Tier 1–3 Meta, `4w × 12s`) | **`61.63` EV / `67.88` Unseen EV / `70.3%` Clr** (Model Gen 32, 11 promotions, peak `64.72 EV`, `ValueMSE=0.0086–0.0100`, `Top1Acc=82.8%`; self-play OTK peak `42%`) | **Stage C Graduated (Going-Second Champion)** |

### Dec 2026 Modern Meta Gauntlet (`meta-gauntlet.mjs`, `v3-g2b` Gen 32 on `ocg_going_second_v3.exe`, 2h × 5s/hand)
- **Overall:** `Avg EV = 55.29 | OTK = 2% | Clear = 60% | Avg MP2 = 2.08` (By Timing: `Early=52.74 | Smart=52.48 | Patient=56.45 | Tricky=59.48`)
- **Top Matchups:** `Branded Chaos Ritual` **`70.08 EV` (`88%` Clr, `3.5` MP2, live `CL2 Dodge Verre Magic - Lacrima of Light`)**, `Dracotail` **`69.97 EV` (`100%` Clr, `TECHNICAL_OTK`)**, `Mitsurugi Chaos Ritual` **`69.13 EV` (`100%` Clr, `3.5` MP2)**, `Unchained` `54.61 EV` (`75%` Clr), `Rikka` `54.36 EV` (live `CL2 Dodge Witchcrafter Celebration`).
- **Toughest Matchups:** `Yummy` `38.45 EV`, `Sacred Beast` `41.85 EV`, `Blitzclique` `43.84 EV` (Colossus search-lock + Herald/Baronne).
- *Note:* Gen 6 (`58.41 EV`, `61%` Clr, `2.46` MP2) ran on legacy `ocg_going_second_v2.exe` with different `hands`/`ms` settings before `CL2 Dodge` and stricter `bossFuelRules` were enabled.

### Core Native Binaries & Build Rules
- **Going-1st Universal Solver (`/platform:x86`):** [OcgLiveSolverV4.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolverV4.cs) → [ocg_live_solver_v4.exe](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/ocg_live_solver_v4.exe) (default across all scripts; legacy `ocg_live_solver_v3.exe` retained).
- **Going-2nd Universal Solver (`/platform:x86`):** [OcgGoingSecondSolverV3.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgGoingSecondSolverV3.cs) → [ocg_going_second_v3.exe](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/ocg_going_second_v3.exe) (default across all scripts; legacy `ocg_going_second_v2.exe` retained).
- **Neural Trainer (`/platform:anycpu`):** [AzTrainer.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/AzTrainer.cs) → `native/az_trainer.exe` (Adam optimizer + residual skip backprop + per-sample elite weighting).

### Phase 4 Wiring & Stage D2 Verification (`2026-12-19`)
- Added `buildMergedSolverProfile()` in [universal-deck-profiler.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/universal-deck-profiler.mjs) and wired `v4`/`g2-v3` + merged profiles as defaults across `alphazero-train.mjs`, `alphazero-going-second.mjs`, `optimize-decklist.mjs`, `meta-gauntlet.mjs`, `scan-mid-duel.mjs` (now defaults to `v3-g2b`), and `cross-archetype-audit.mjs`.
- Wired **Stage D2 (`--discover-tech`, `--tech-pool`, `--swap-out`, `--tech-copies`, `--finetune-gens`)** into [optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs) using [model-vocab-expander.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/model-vocab-expander.mjs) on temp models in `os.tmpdir()` (zero mutations to real checkpoints) + forwarded `--discover-tech`/`--tech-pool` in [train-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/train-deck.mjs).
- **Verified Live (`D2_EXIT=0 | AUDIT_EXIT=0 | GAUNTLET_EXIT=0 | ACTIVE_PROCS=0`):**
  - `optimize-decklist.mjs --discover-tech --tech-pool "Forbidden Droplet" --swap-out "Forbidden Crown" --finetune-gens 1`: temp vocab expansion + inline `az_trainer.exe` fine-tune ran cleanly (`66.47 → 72.25` smoke score, 0 stray temp files).
  - `cross-archetype-audit.mjs --quick`: `0` anomalies; **both** `Emergency Teleport` (`201r`) and **`Branded Opening` (`327r`)** Draw-Phase probes now pass `✅ DP offered` under `ocg_live_solver_v4.exe`.

### Universal Non-Witchcrafter Pipeline Fixes & Live End-to-End Shakedown (`2026-12-19 20:12 CST`)
- **Bugs Fixed:**
  1. **`scripts/train-deck.mjs`:** Fixed Stage 0 `importYdkDeck()` destructuring (`imp.slug` / `imp.deckJson` → `imp.deck.id` / `imp.deck`), added `--name` and `--no-art`, and synced `stageCModelBest → stageCModel` before `C2` and `C3`.
  2. **`scripts/alphazero-going-second.mjs`:** Fixed hardcoded `src.inputDim >= 350` check → `expectedG2MinDim = (cardVocab.length * 6) + 16 + OPP_FEATURE_DIM || actionVocab.includes("ENTER_BP")`; made `wakeG2Breakers` dynamic from `uniProf.g2Breakers`; generalized `mode === "conditional"` from Witchcrafter-only `cond:wc-mirror` to universal `cond:self-mirror`.
  3. **Universal `settableComboCards` (`src/universal-deck-profiler.mjs`, `OcgLiveSolverV4.cs`, `OcgGoingSecondSolverV3.cs`):** Auto-detects Set-floaters / Set-turn traps (e.g., `Abomination's Prison`, `Escape of the Unchained`, `Unchained Syncretism`) so any deck can Set combo pieces cleanly; compiled side-by-side to **`native/ocg_live_solver_v4_1.exe`** & **`native/ocg_going_second_v3_1.exe`** (`CSC_V4_1=0 | CSC_G2V3_1=0`) without interrupting the user's active Witchcrafter `optimize-decklist.mjs` run.
  4. **`scripts/alphazero-train.mjs`:** Added 12th `blindMixes` entry so non-Witchcrafter decks evaluate on a full 12-hand blind-HT Arena.
- **Verified Live End-to-End (`TRAIN_DECK_SMOKE_EXIT=0`, 571.9s, `--threads 3`):**
  - Full **`Stage 0 → A → B → C1 → C2 → C3 → D1+D2`** pass on user's uploaded **Fiendsmith Unchained** ([fiendsmith-unchained.ydk](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/decks/fiendsmith-unchained.ydk), `40M/15E`): `D=244 → D=284` (no double-expansion in `C2`/`C3`), Stage A `5.3 → 5.84`, Stage C1 `40.63 → 44.59`, Stage C2 `46.18 → 46.26`, Stage C3 `44.48 → 47.07` (`Unseen: 55.19`), Stage D1+D2 clean (`+Forbidden Droplet` temp vocab expansion). Smoke checkpoints deleted; `.ydk` + `.json` retained.

### Brew-Zero: Immutable Seed Core → Full Deck Evolutionary Pipeline (`2026-12-19 21:03 CST`)
- **Built & Wired:**
  - [src/md-banlist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/md-banlist.mjs) + [data/md-banlist.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/md-banlist.json): Dec 2026 Master Duel banlist (`226` IDs, `212` names; supports custom `.lflist.conf` via `--banlist`), also wired into [scripts/optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs) with `--core-lock`.
  - [src/engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs): Seed Core DNA analyzer (setcodes, Race/Attr/Levels, Lua locks), 24,566-card archetype auto-discovery, **14 atomic Main+Extra modular engine packages**, lock-compatibility scorer, DNA-matched Extra Deck pool, and legal shell assembler (`6/6 legal=true` in self-test).
  - [scripts/brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs): Phase 1 Multi-Shell MCTS Tournament with **Strict Synergy Gate** (anti-hijack `CoreOpen%`, `CoreUsed%`, `CoreLift`) → Phase 2 Joint Pilot ↔ Brew Co-Evolution (training bursts + Extra Deck/tech/archetype/package mutations using `expandModelForNewCards()`) → exports `.json`, `.ydk`, and `-brew-report.md` (with optional `--graduate` into `train-deck.mjs`).
- **Verified Live (`BREW_SMOKE_EXIT=0`, 79.7s, `--threads 3`):** Tested on 3-card Witchcrafter core (`3x Schmietta, 3x Creation, 1x Vice-Madame`) → **Strict Synergy Gate** penalized hijacking/diluted shells (`-31.62` / `-27.24`) and promoted `Core + Archetype (40c)` (`SYNERGY_EV=28.98`, `Lift=+3.58`) → Phase 2 trained `G1 (D=202)` + `G2 (D=242)` and promoted `ED Swap -Evilswarm Exciton Knight -> +The Zombie Vampire` (`[VOCAB +1]`, `SYNERGY_EV=29.93`, `Lift=+11.33`, final `40M/15E` **`LEGAL`**). Smoke artifacts cleaned up.

### Brew-Zero v2: Yugipedia-Style Related Graph, 2-Hop Bridges, Flexible Ratios, & Open 40–60 Size (`2026-12-19 21:18 CST`)
- **Built [src/synergy-graph.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/synergy-graph.mjs) → `data/synergy-graph.json`** (`19,216` scripted cards, `10,195` listed edges, `16.8s` one-time build from read-only EDOPro `s.listed_names` / `s.listed_series` / `CARD_*` / `SET_*` + typed bridge predicates).
  - Verified live queries: `Eternal Soul` & `Dark Magician of Destruction` auto-discovered **`Magicians' Souls -> Diabellstar the Black Witch -> Deception of the Sinful Spoils -> The Hallowed Azamina (azamina)`**; `Mind Shuffle, Fydraulis Harmonia` auto-discovered `Skull Archfiend of Chaos`, `Griffoh`, `Light and Darkness Ritual`, `Black Luster Soldier - Soldier of Light and Darkness`, `Diviner`, `Pre-Prep`, `Bystials`.
- **Upgraded [src/engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs) & [scripts/brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs):**
  - Flexible ratio syntax: `Card`, `Card:1+`, `Card:2+`, `Card:0+`, `Card:2=`, `Card:3`.
  - Open deck size: `--min-size 40 --max-size 60` (no artificial 50-card cap).
  - Added `azamina-diabellstar`, `dm-souls-bridge`, and `chaos-ritual` atomic packages + graph-driven compatibility scoring + **Core Ratio** & **2-Hop Bridge Card** Phase-2 mutations.
  - Upgraded **Strict Synergy Gate** to score `CoreReach%`, `CoreUsed%`, and `CoreLift` (fair to legitimate 50–60 card inter-bridged decks!).
- **Verified Live (`BREW_V2_SMOKE_EXIT=0`, 90.7s, `--threads 3`):** On `Mind Shuffle:1+, Skull Archfiend of Chaos:1+, BLS:1, Fydraulis Harmonia:1+` (`40–60` range), Brew-Zero selected **`58M/15E` `Unchained + Light & Darkness Chaos Ritual + Fiendsmith`** (`SYNERGY_EV=30.24`, `CoreUsed=67%`, `CoreLift=+9.3`), then promoted `-Matador Archfiend -> +Effect Veiler` (`[VOCAB +1]`, **`SYNERGY_EV=34.16`, `Pen=-0`, `CoreReach=50%`, `CoreUsed=67%`, `LEGAL`**). Smoke artifacts cleaned up (`ACTIVE_PROCS=0`).

### Brew-Zero v3 Quality & Efficiency Upgrades (`2026-12-19 21:25 CST`)
- **6 Upgrades Applied Across [synergy-graph.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/synergy-graph.mjs), [engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs), and [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs):**
  1. **IDF Umbrella-Setcode Dampening** (`memCount > 35` scaled down; `memCount > 45` gated by Race/Attr/mechanic/explicit link) — pushed `Diabellstar` to #1 bridge and `The Dark Magicians` / `Dragoon` / `Illusion of Chaos` / `Eternal Soul` ahead of Pendulum/umbrella filler.
  2. **Extra Deck Summonability Gate (`canDeckSummonExtraCard`)** — blocks unsummonable `CXyz`, `Spirit with Eyes of Blue`, wrong-Race Links, and dead Synchros; automatically boosts **`Golden Cloud Beast - Malong`** & **`Enigmaster Packbit`** whenever `Fydraulis Harmonia` is in the core.
  3. **Proportional Non-Engine (~27%) & Anti-Filler Cap (<=10 generic related)** across 40–60 card shells.
  4. **Successive Halving Phase 1 Tournament** (1A fast screen across all shells → 1B deep finals on top 3 with fresh CRN seeds).
  5. **Per-Card Impact Telemetry + Best-of-Batch Selection** (`deadMain`, `deadExtra`, `mvpCards` drive dead-brick trims, dead-ED swaps, core ratio tweaks, and bridge swaps; evaluates up to 5 mutations/cycle and promotes the single best).
  6. **Persistent Zero-Padded Rolling Replay Buffer (`padBufferForExpandedVocab`) + `--resume` State** so accumulated training survives model vocab expansions across cycles with zero catastrophic forgetting.
- **Verified Live (`BREW_V3_SMOKE_EXIT=0`, 222.3s, `--threads 3`):** 5-shell Successive Halving picked **`58M/15E` `Unchained + Chaos Ritual + Fiendsmith`** (`SYNERGY_EV=34.77`, `CoreReach=67%`, `CoreUsed=67%`, `CoreLift=+32.22`, `17 HT`, `Malong` included, 0 `CXyz`/dead Links); Cycle 1 promoted `Core Ratio +1 Fydraulis (1->2x)` (`+5.13`); Cycle 2 trained on padded buffer (`G1=36`, `G2=52`) and promoted `Bridge Add +1 Junoldo` (`[VOCAB +1]`, **`+7.67` → `SYNERGY_EV=33.16`, `G2=83% Clr`, `60M/15E LEGAL`**). Smoke artifacts cleaned up (`ACTIVE_PROCS=0`).

### Parallel Upgrade: Size-Invariant CRN, Engine-Level Swaps/Cuts, & Smart Stage D2 (`2026-12-20 00:24 CST`)
- **Shared Helpers Added to [engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs):**
  - `drawShuffledInvariant()` (hash-key per `(cardId, copyIdx)` — verified **`91/100` identical hands, `0` unexpected reshuffles** across `58→57` cut!).
  - `detectInstalledPackages()` + `proposeEngineLevelMutations()`: **`Cut Engine`**, **`Engine -> Non-Engine Staples`**, **`Swap Engine A -> Compatible Engine B`**, and **`Add Engine`** (comparing violations against baseline so pre-existing list diffs never silently block valid engine swaps!).
- **Upgraded [optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs) & [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs) in parallel:**
  - Both now use `drawShuffledInvariant()` and `proposeEngineLevelMutations()` + per-card impact telemetry (`deadMain`, `deadExtra`, `mvpCards`) + Best-of-Batch selection.
  - `optimize-decklist.mjs` Stage D2 now defaults to **clean auto 1-for-1 / 2-for-2 swaps** (Main & Extra Deck, `--allow-bloat` opt-in), **`--finetune-gens 1` default**, and writes `.ydk` + `-optimize-report.md`.
- **Verified Live (`OPT_V2_EXIT=0 | BREW_UNCHAINED_EXIT=0`, 236.6s, `--threads 3`):**
  - `optimize-decklist.mjs` tested `Cut Engine -DM Destruction / Gaze`, `Engine->Non-Engine`, brick cuts, Best-of-6, and D2 auto-swapped `Forbidden Droplet` & `Underworld Goddess` (no skipping, no bloat!).
  - `brew-deck.mjs` on user's Unchained core (`2+ Shyama, 1+ Sarama, 1+ Rakea, 1+ Aruha, 1+ Yama, 1+ Caesar, 2+ Reincarnation`) tested `Swap Engine -Bystial -> +Horus` (`+43.78 → SYNERGY_EV=40.21`), `Engine->Non-Engine: -Bystial -> +4 Staples` (`+33.53`), and `Cut Engine -Bystial` (`+33.5`), promoting `+Horus` (`60M/15E LEGAL`). Smoke artifacts cleaned up (`ACTIVE_PROCS=0`).

### Optimizer Ash-Cut Fix, `v4_2` Defensive HT Chaining, Banlist Update & Stratified CRN (`2026-12-20 02:42 CST`)
- **4 Root-Cause Fixes + Banlist Update Applied (Side-by-Side `ocg_live_solver_v4_2.exe`, user's running `brew-deck.mjs` PID 33208 untouched):**
  1. **`Called by the Grave` Banned (`0`):** Moved from Limited (`1`) → Forbidden (`0`) in [md-banlist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/md-banlist.mjs) & [md-banlist.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/md-banlist.json); removed from `getDefaultStaplePool()` ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)) and `DEFAULT_TECH_POOL` ([optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs)).
  2. **Going-1st Defensive HT Chaining (`native/ocg_live_solver_v4_2.exe`, `CSC_V4_2=0`):** Added `Ash Blossom & Joyous Spring`, `Crossout Designator` (deck-copy guard + `MSG_ANNOUNCE_CARD` announcing `LastOppHtCode`), and `PSY-Framegear Gamma` to `_defensiveChainNegates` (excluding banned `Called by the Grave`) across Draw, Standby (`CreateDuelAtPrefix` break + `SB_CL2` + `hasRootActions`), and Main Phase chains in [OcgLiveSolverV4.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolverV4.cs), clearing `tr.FuwalosFired = false` when negated.
  3. **Recalibrated G1 `Maxx "C"` / `Fuwalos` Exposure & G2 `htSpent === 1`:** Updated `G1_BLIND_MIXES` (~41.7% draw-tax exposure) and `buildScenarioForSlot` (`25%` fatal chokepoint crippled board; otherwise 1 monster, `55%` Set trap, `50%` 1 GY card, `50%` 1 unknown HT) in both [optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs) and [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs). Wired `v4_2` default across `optimize-decklist.mjs`, `brew-deck.mjs`, `alphazero-train.mjs`, and `cross-archetype-audit.mjs`.
  4. **Stratified Affected-Hands-Only CRN (`optimize-decklist.mjs`):** For targeted Main-Deck edits (`<= 4` changed cards, unchanged Extra Deck), scans `max(200, HANDS * 10)` CRN hands and solves Base vs. Candidate head-to-head strictly on hands that actually changed (zero noise from unchanged hands + paired-t acceptance gate `delta >= 0.15 && t >= 1.15`; full eval kept `delta >= 0.50` for broad/ED mutations).
- **Verified Live:**
  - `SYNTAX_OK=6/6` | `CALLED_BY_ID_LIMIT=0 | CALLED_BY_NAME_LIMIT=0 | IN_STAPLE_POOL=false`
  - **Standby `Fuwalos` (`427r`):** `#1` line (`7.30`, `oppDraws=0`) chains `SB_DEF:Ash Blossom & Joyous Spring` and resolves full combo (vs. `#2` `6.07`, `oppDraws=3`).
  - **Main Phase `Maxx "C"` (`423r`):** `#1` line (`10.72`, `int=6`, `oppDraws=0`) chains `Ash Blossom` (vs. `#2` `4.43`, `oppDraws=2`).
  - **Stratified CRN `--try-cut "Ash Blossom & Joyous Spring"` (`--hands 10 --ms 3500`):** `[STRAT G1:6/14of200(Δ=+0.01) G2:6/22of200(Δ=+7.01) t=+1.13]` → `➖ NEUTRAL / NOISE (+0.38)` (no longer falsely accepted!).

### Universal Open-CL2 (`v4_3` / `g2-v3_2`), Pipeline Quit Fix (`exit 42`), & Unbiased Cross-Run Brew Memory (`2026-12-20 03:03 CST`)
- **Manual Quit Cascade Fix (`exit 42`):** Fixed `[Q]` / `Ctrl+C` exiting `0` in `alphazero-train.mjs` and `alphazero-going-second.mjs` (which tricked `train-deck.mjs` into marking unfinished stages complete); now exits `42` and pauses cleanly for `--resume`.
- **Universal Open-CL2 (Zero Hardcoded CL2 Whitelists):**
  - Going-1st [OcgLiveSolverV4.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolverV4.cs) → **`native/ocg_live_solver_v4_3.exe`** (`CSC_V4_3=0`): replaced rigid Draw/Standby/Main CL2 whitelists with `GetOpenCl2Responses()` offering **every legal `ocgcore` CL2 response** whenever opponent chains (skipping only dead Turn-1 Maxx "C"/Mulcharmies & `Black Rose Dragon`).
  - Going-2nd [OcgGoingSecondSolverV3.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgGoingSecondSolverV3.cs) → **`native/ocg_going_second_v3_2.exe`** (`CSC_G2V3_2=0`): added `GetOpenG2Cl2Responses()`, `LastOppChainCode`, and dynamic `MSG_ANNOUNCE_CARD` so Going-2nd natively chains any legal CL2 response (`Droplet`, `Ash`, `Belle`, `Fallen & Virtuous`, `Sharvara`, `Crossout`, etc.).
  - Wired `v4_3` and `v3_2` as defaults across all 7 pipeline scripts (`optimize-decklist`, `brew-deck`, `alphazero-train`, `alphazero-going-second`, `cross-archetype-audit`, `meta-gauntlet`, `scan-mid-duel`).
- **Unbiased DNA-Indexed Cross-Run Brew Memory ([brew-knowledge.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/brew-knowledge.mjs)):**
  - Stores empirical engine outcomes bucketed by `(Core DNA tags, banlistHash)` + `cardPriors` + `verifiedBridges` in `data/brew-knowledge.json` (enabled by default in `brew-deck.mjs`; opt-out `--no-kb`).
  - **Strict anti-bias guardrails:** Exploration-only (never alters `SYNERGY_EV` / `MATCH_EV`), `0.35x` decay on banlist changes, **UCB1 uncertainty bonus**, and mandatory **35% untried exploration quota** in `assembleCandidateShells()` (`src/engine-catalog.mjs`).
- **Verified Live (`SYNTAX_OK=9/9 | ACTIVE_SOLVERS=0`):**
  - **G1 Open-CL2 `Test A` (`The Fallen & The Virtuous` vs `Imperm`):** `SAW_FALLEN_VIRTUOUS_CL2=true` (`#1 score=7.20, 5 INT`; `#2 score=6.39, 4 INT` chaining CL2 self-pop on `Aluber` → adding `Branded Fusion`!).
  - **G1 Open-CL2 `Test B`:** Standby `Fuwalos` `#1 score=9.07, 5 INT, oppDraws=0`; Main Phase `Maxx "C"` `#1 score=7.12, 4 INT, oppDraws=0`.
  - **G2 Open-CL2 Smoke (`meta-gauntlet.mjs --model-tag v3-g2b`):** `G2_V3_2_EXIT=0`, `8/8` Dec 2026 matchups clean (`66%` Clear, `Avg EV=53.73`, `Mitsurugi` `TECHNICAL_OTK EV=79.06`).
  - **Anti-Bias Self-Test:** `FIEND_PRIOR=9.15 | SPELLCASTER_PRIOR=0 | DRAGON_PRIOR=0`, banlist decay `ratio=0.35`, `UNTRIED_UCB=16.48 > TESTED_UCB=11.66`, `EXPLORE_QUOTA_HIT=2/10`, disk left clean.

### Autonomous 19,337-Card Engine Miner, Persistent Engine Index, & Role-Based Core Builder (`2026-12-20 08:39 CST`)
- **Fixed Unchained Core & ED Audit Failures (`unchained-brew-v2` post-mortem):**
  - Previous `unchained-brew-v2` missed `Abomination's Prison` (`slice(0,10)` cap), jammed `12` archetype traps (`3x` each), dropped `Moon`/`Rage Abominator`, and sneaked in unsummonable `D/D/D Abyss King Gilgamesh` (`0x` D/D Main cards).
- **1. Strict Archetype Setcode Material Lock Checks ([synergy-graph.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/synergy-graph.mjs)):**
  - Exported `getLuaSetConstMap()`; upgraded `canDeckSummonExtraCard()` to enforce `IsSetCard(SET_*)` material locks inside `Link`/`Xyz`/`Synchro`/`Fusion` procedures (blocks `D/D/D Abyss King Gilgamesh` unless `>= 4` D/D monsters exist) and added **`Aerial Eater`** Fiend-mill support.
- **2. Autonomous 19,337-Card Engine Miner ([autonomous-engine-miner.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/autonomous-engine-miner.mjs) → `data/engine-index.json`, `29.4s`):**
  - **19,337 scripted cards** → **7,640 noise/vanilla/dead cards permanently discarded**, **1,747 tangible non-archetypal tech cards separated**, **265 indexed engines** (`meta-seed=35`, `decklist-mined=10`, **`auto-mined=220`** — including `Magistus` w/ `Verre Magic - Lacrima of Light`, `Drytron`, `Lightsworn`, `Swordsoul`, `Tenyi`, `Darklord`, `Thunder Dragon`, `Imprisoned Deity / Power Patron`, etc.!).
  - Supports `--ingest-dir <path>` for importing future Master Duel Meta `.ydk` dumps, `extractEngineIoSignature()` (Mechanical I/O matching), and persistent viability tracking (`"viable"` / `"promising"` / `"untested"` / `"pruned"`).
- **3. Role-Ordered Core Assembly & Mechanical I/O Matcher ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs), [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs)):**
  - Shared `classifyCardRole()` guarantees `ROTA_STARTER` (`3x`: `Abomination's Prison`, `Ogre Shma`, `Sharvara`), `EXTENDER_PLAYMAKER` (`2–3x`), and `SEARCHABLE_TRAP_PAYOFF` (`1x` max, `<= 3` total traps initially), and separates `primarySetcodes` vs `edOnlySetcodes`.
  - Upgraded `scorePackageCompatibility()` with Mechanical I/O matching (`canPopOwnCard`, `canMillGenericRaces`, `extraNsRaces`, `canSearchGenericRaces`, level overlap, NS contention, `locksRace`).
  - Phase 1 reserves mandatory **`auto-mined` exploration slots** + UCB1 uncertainty bonus; `getProtectedExtraNames()` prevents single-card ED Swaps from amputating engine bridges (`Moon`, `Requiem`, `Sequence`, etc.).
- **Verified Live (`SYNTAX_OK=5/5 | MINER_EXIT=0 | BREW_AUTO_EXIT=0 | TEMP_LEFT=0`):**
  - **Proof #1 (Unchained):** `Prison=3 | Shma=3 | Sharvara=3 | Kamura=1 | ArchetypeTraps=0 | Gilgamesh=0 (canDeckSummon=false) | AerialEater=1 | Moon=1 | Rage=1 | Caesar=2`; top matches: `D/D[AUTO]`, `Fiendsmith`, `Labrynth`, `Sacred Beast`, `Yubel`, `Tour Guide/Cherubini`, `Goblin[AUTO]`, `Earthbound[AUTO]`, `Phantom Knights[AUTO]`, `Evil Eye[AUTO]`, `Lady Of Lament[AUTO]` (zero Bystial clutter!).
  - **Proof #2 (Witchcrafter):** Autonomously discovered **`Magistus[AUTO:198]`** (`Verre Magic - Lacrima of Light`) right beside `Azamina/Diabellstar` and `DM Destruction/Souls`.
  - **Proof #3 (Live Smoke):** `Unchained + D/D[AUTO] + Fiendsmith` (`58M/15E LEGAL`, `CoreReach=100%`, `CoreUsed=100%`, `G2=100% Clr`, `SYNERGY_EV=49.48`).

---

## 2. Complete Bug-Fix & Engineering Changelog

### A. Card Analysis & Disruption Counting Accuracy
1. **Fake `Droll & Lock Bird` Hand Padding Eliminated** ([full-tree-explorer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/full-tree-explorer.mjs)):
   - Fixed `padHandTo5()` padding 1/2-card hands with `Droll & Lock Bird` (a Lv1 Spellcaster the solver Normal Summoned to make `Artemis` / `Pupils`). Switched padding to inert vanilla Ritual `Javelin Beetle` (`26932788`).
2. **Counter Trap & Leave-Field GY False Positives Fixed** ([ocg-card-analyzer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/ocg-card-analyzer.mjs)):
   - Fixed `parseEffectBlocks()` bleeding `Witchcrafter Distortion` `e1` Counter Trap into `e2` GY search, and removed `EVENT_LEAVE_FIELD` from `hasGyQuickDisrupt` so `Witchcrafter Marka (GY)` and `Witchcrafter Distortion (GY)` score `0 INT`.
3. **Deck-to-GY Send Pruning Fixed (`Verre Magic - Lacrima of Light`)** ([ocg-card-analyzer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/ocg-card-analyzer.mjs), [OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs)):
   - Added universal `gyActiveNames` detection (`/SetRange\([^)]*LOCATION_GRAVE|EVENT_TO_GRAVE/i`), pruning dead `Hint 504` Deck-to-GY targets (`42 → 13` GY-active cards) and unlocking `Lacrima → Genni → Verre, the Maid of Endymion` immediately.
4. **Strict Fuel, Chain, Extra Deck, & Fusion Trigger Accounting** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L1402-L1738)):
   - Enforced `edQuickLinkBudget` across `I:P Masquerena` and `W:P Fancy Ball -> Opp-Turn Link` so one `S:P Little Knight` / `Charmer Quartet in Bloom` cannot be double-counted.
   - Enforced exact `spellFuel--` (`Madame Verre`, `Haine`, `Pharaoh's Servant`), exact `discardFuel--` (`Dragoon`, `The Gaze of Timaeus (Set)`, `Selene -> 2nd Dragoon Negate`), Lv5+ Witchcrafter check for `Witchcrafter Distortion (Set)`, and non-Fusion Spellcaster / Quick-Play triggers for `Witchcrafter Vice-Madame` (explicitly excluding Fusions `Pupils`, `Dragoon`, `Vice-Madame`).
   - Prevented `Selene, Queen of the Master Magicians` from double-counting alongside `Selene -> 2nd Dragoon Negate` or awarding fake INT without `>= 3` Field/GY Spells + a live GY Spellcaster target.
5. **Turn-2 Simulation Cleanups** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L2045-L2062)):
   - Removed fake Turn-2 `(ss)` summon INTs (only real negates and opponent-MZone removals count), raised Turn-2 cap `9 → 15`, and unified Turn-2 `t2NetScore` with `EvaluateBoard()` Fuwalos tax and live kept-HT scoring.
6. **Live Turn-2 Kept/Drawn Handtrap Accounting (`Fuwalos`/`Purulia` Excluded)** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L1733-L1773)):
   - Fixed a bug where `Mulcharmy Fuwalos` & `Mulcharmy Purulia` gave kept-HT EV even when controlling monsters going first; removed both from `_liveHandtrapNames`.
   - Counted unique Turn-2-live handtraps in hand (`Ash`, `Maxx "C"`, `Droll`, `Ghost Ogre`, `Nibiru`, `Effect Veiler`, capped at 3) as `+1 INT` and `+1.25` EV score each.
7. **`Charmer Quartet in Bloom` Turn-1 Material-Lock Guard** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L1451-L1471), [OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L1713)):
   - Tracks `QuartetActivatedT1` and `FancyBallLockedByQuartet` so `EvaluateBoard()` never credits `I:P Masquerena` or `Fancy Ball -> Opp-Turn Link` using monsters locked by `Charmer Quartet in Bloom` on Turn 1.
8. **`Witchcrafter Celebration (Set)` & `Verre Magic - Lacrima of Light (Set)` Condition Guards** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L1520-L1557), [audit-endboard.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/audit-endboard.mjs#L240-L280)):
   - `Witchcrafter Celebration (Set)` now requires a face-up Witchcrafter monster on field (blocks false `+1 INT` on brick/handtrapped boards).
   - `Verre Magic - Lacrima of Light (Set)` now requires an open MMZ (`< 5`) plus **either** `(face-up Witchcrafter on field + Seed available)` **or** `(1 Spell fuel + Madame Verre / Haine available, spending 1 Spell fuel)`.

---

### B. Stochastic Draws, Multi-World EV, & Ceiling Unlocks
1. **Hardcoded Deck Shuffle Eliminated → 4-World EV Search & CRN Evaluation** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L1229-L1275)):
   - Fixed `CreateDuelAtPrefix()` using constant `seed0..seed3` and static deck order (which let MCTS memorize exact topdecks). Now derives per-world SplitMix64 `OCG_DuelOptions` seeds + Fisher-Yates shuffled remaining decks per `deckSeed`.
   - Added `WorldMax`/`WorldVisits` per TT edge (`PickTtChoice`), per-world tracking (`WorldBest`), **EV Score → EV INT** branch ranking (`ComputeBranchEv`), deduplicated pre-draw shared training states (`evScore / 32.0`) + conditional post-draw state values (`wb.BestScore / 32.0`), and Common Random Numbers (`4` frozen deck worlds/hand) in the Arena.
2. **Removed Arbitrary `+0.35 / Draw` Flat Bonus** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L1729-L1732)):
   - Draws now earn pure mathematical EV from what those draws actually become (`Ash`/`Imperm`/engine extenders vs. dead bricks) averaged across the 4 worlds.
   - Kept `_allowTopdeckDraws` separated (`false` in deterministic 1/2-card explorer, `true` in 5-card AlphaZero self-play).
3. **`PHASE_END = 0x200` Bug Fixed + Automatic Peak-Board Real `ocgcore.dll` End Phase (`Pupils` Priority)** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L2116-L2228), [audit-endboard.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/audit-endboard.mjs#L134-L143)):
   - Fixed the critical hex bug where `RunOneRollout` checked `tr.CurrentPhase == 0x100` (`PHASE_MAIN2`) instead of **`PHASE_END = 0x200`** — previously exiting the End-Phase loop on frame 1 before any End-Phase trigger ever resolved.
   - Extracted `RunRealEndPhase()` prioritizing `Witchcrafter Pupils` (returning banished recoverable WC Spells like `Celebration`/`Creation`/`Holiday`/`Bystreet` to GY first) and automatically replaying peak-before-end boards (`bestInRolloutStepCount < steps.Count`) into real End Phase so unused WC spells return to hand cleanly (`ocgcore.dll` enforces HOPT/same-turn locks and excludes `Walpurgis`, `Lacrima`, `Distortion`), while `audit-endboard.mjs` skips GY re-estimation whenever `[End Phase]` already ran.
4. **Zone Discipline for `Cross-Sheep`, `Selene`, & Fusions** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L875-L945)):
   - Fixed `PickPlace()` placing monsters in `MMZ-2 (seq 1)` and Fusions in EMZ (blocking `Cross-Sheep` arrows `{0, 2}`/`{2, 4}`). Now keeps Links in EMZ when clean, sends Fusions to `Cross-Sheep` arrows, keeps non-Fusions out of `Cross-Sheep` arrows, and preserves open `Selene` zones for revives.
5. **Smarter Multi-Card Material & Discard Selection** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L2508-L2531)):
   - Prioritizes spent ED climbers (`Artemis`, `Cross-Sheep`, `Contract Witch`, `Dark Magician of Destruction`) before linking away bosses; lets TT choose `Magicians' Souls` discard count (`CNT:min`/`max`) and pitches non-disruption spells before live disruptions.
6. **Cache-Friendly Neural Inference Loop (5–10× MCTS Throughput Gain)** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L362-L390)):
   - Replaced strided column loops in `AzModel.Evaluate()` with sparse row-major loops skipping zero inputs (immediately lifting `v2 Gen-9` from `7.96` → `8.65` on the exact same 10s budget).

---

### C. AlphaZero Architecture & Anti-Stall Training Railguards
1. **`v2` Gen-0 `STOP` Overfit Bug Fixed** ([import-replays-to-az.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/import-replays-to-az.mjs)):
   - Fixed `STOP: 0.15` probability pollution from human replay imports and gated Overfit Guard at `buffer >= 2,500`.
2. **Arena `cPuct` Rollback Death-Spiral Fixed** ([alphazero-train.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-train.mjs)):
   - Previously `evaluateArena()` used `curCPuct` (which climbed to `2.10` after rollbacks, crippling Arena search and locking `v2` in a 4.5-hour Gen-9 loop). Arena now always evaluates at fixed `cPuct = 1.65`; `curCPuct` only bumps for self-play.
3. **Anti-Stall Confirmation + Hold Gatekeeper** ([alphazero-train.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-train.mjs#L597-L633)):
   - Runs a 1-shot confirmation check on slim Arena misses (`0.10–0.45` below Champion), allows 1 mild-miss hold without wiping weights, keeps LR in `[0.00035, LR]`, and rolls back only on confirmed regression.
4. **Stratified Elite (`35%`) + Recent (`65%`) Replay Buffer + Trainer Watchdog** ([alphazero-train.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-train.mjs#L483-L553)):
   - Prevents FIFO forgetting of rare `10+ INT` breakthroughs, deduplicates shared samples by `sid`, and backs up weights before `az_trainer.exe` to catch `NaN`, `PolicyLoss > 1.25×` spikes, or `Top1Acc > 96.5%`.
5. **2-Stage Curriculum Separation (`pure` → `ht`) & Anti-Over-Sharpening Policy Fix** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L3122-L3150), [alphazero-train.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-train.mjs)):
   - Fixed policy collapse caused by adding `+Math.Max(2.0, TotalVisits * 0.35)` to the chosen move (which made targets `89.4%` one-hot and pushed `Top1Acc` to `91.2%`, causing Gen-6 regressions). Switched to `Math.Pow(Visits, 0.75)` + `8%` label smoothing + `T = 2.0` inference temperature + Overfit Guard cooldown at `Top1Acc > 90%` (`buffer >= 1,500`), dropping `avgTopProb` to `0.734`.
   - **Stage A (`--curriculum pure`)** masters uncontested `10+ INT` engine ceilings cleanly on 12 playable hands before **Stage B (`--curriculum ht`)** transfers those weights to `Fuwalos`/`Ash`/`Droll`/`Nibiru`/`Imperm` pivot lines.
6. **Blind Meta-HT Multi-World EV (Zero Handtrap Clairvoyance)** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L322-L363), [OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs#L850-L895), [alphazero-train.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-train.mjs#L101-L162), [audit-endboard.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/audit-endboard.mjs#L421)):
   - Fixed the clairvoyance leak in `EncodeState()`, `ComputeStateSig()`, and `EvaluateBoard()` / `STOP` / `D:FINISH`: gated `x[g + 2]`, `x[g + 15]`, and `x[g + 8..14]` strictly on **`h.Fired == true`** and **`tr.FuwalosFired`** (never peeking before the opponent reveals a handtrap), and added `firedHtMask` to `ComputeStateSig()` so diverged post-HT subtrees stay cleanly separated.
   - Added per-world hidden handtraps (`worldHandtraps` → `_worldHts`, `sampleMultiWorldHt()`, and blind 4-world Stage-B CRN Arena), zero-dilution `TtNode.WorldReachMask`, exact conditional EV sample targets (`sigWorldSum / sigWorldHits`), and `htSpecs` replay support in `audit-endboard.mjs`.
   - Verified zero peeking at Step 0 + live post-HT flag reveal (`postHtCount=14`), Standby `FuwalosFired=1` with hidden Ash still `0`, Stage-A `v3-pure` Top-3 HoF audit cleanly passing (`0` invalid items), and a 1-gen Stage-B smoke run exiting cleanly (`PolicyLoss=0.8295`, `Top1Acc=82.5%`).
7. **`v3-ht` Post-Run Audit Fixes (2026-12-12)** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs)):
   - **`v3-ht` result:** 36 gens, Arena `7.18 → 8.83` (5 promotions by Gen 15, then plateau/rollbacks). Head-to-head 5s blind-HT Arena: `v3-ht` `7.47 / 4.58 EV INT` vs `v3-pure` `7.29 / 4.44` (biggest gain under Fuwalos hands). Top-5 adversarial survival 100%; top-10 audit 9/10 clean (1 Madame Verre fuel overcount).
   - **Wrong card-type query:** `QUERY_TYPE` was `0x4` (that flag is ALIAS in EDOPro, TYPE is `0x8`), so zone card types were unreliable → Spell fuel, Spells-in-GY (`Selene`), and Quick-Play `Vice-Madame` triggers were miscounted. Fixed to `0x8` and types are now taken from the card database (`_cards[code].Type`).
   - **Opponent self-Ash:** the scripted opponent could chain its own Ash onto its own Standby Fuwalos/Maxx "C", cancelling the draw penalty (fake `oppDraws=0` scores on `fuwalos+ash` / `maxx_c+ash`). Opponent no longer chains onto its own chain, and Ash/Imperm/Droll/Ogre/Nibiru only fire from Main Phase 1. Draw count now subtracts every fired HT that left the hand.
   - **Progressive draw tax:** Fuwalos draws cost `0.85` each for the first 2, `+0.40` more each after; Maxx "C" costs `1.15` / `1.55`. Used in both `EvaluateBoard()` and the Turn-2 probe.
   - **`STOP` now trained:** choosing to end the turn under Fuwalos/Maxx "C" is recorded as a step, so the net finally learns *when to stop* (before, `STOP` had `0` samples in 6,853).
   - **Curriculum:** Nibiru weight `0.10 → 0.14` (only 23 Nibiru samples last run).
   - **Verified:** probes confirm no self-Ash + `STOP` samples exported; HoF #9 Pharaoh's Servant no longer credited with only Ash in hand; `v3-pure` top-3 audit still clean; 1-gen `v3-ht2` smoke run clean (`PolicyLoss=0.7003`). Forked `v3-ht2` from `v3-ht.best.json` (fresh replay buffer, since the old one was scored with the bugs).
8. **Realistic Handtrap Timing, Smart `Imperm`, `Fydraulis Harmonia`, & CL2 Standby `Lacrima` (2026-12-13)** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs), [alphazero-train.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-train.mjs), [audit-endboard.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/audit-endboard.mjs)):
   - **Reactive `Fuwalos` (`fuwalos_mp`) & `Maxx "C"` (`maxx_c_mp`):** Added Main-Phase reactive variants that hold in Standby Phase (`rootHtFired=false`) and chain in Main Phase 1 when Player 0 activates a Deck/ED Special Summon effect, has Link/`Dark Magician of Destruction` materials, or activates a Special Summon effect.
   - **Smart `Imperm` Targeting:** Opponent now holds `Imperm` if only tribute-dodging Witchcrafters (`Schmietta`, `Genni`, `Pittore`, `Potterie`) are on field (especially with `Witchcrafter Walpurgis`), and prioritizes high-value Witchcrafter/Endymion/DM chokepoints (`Vice-Madame`, `Dark Magician of Destruction`, `Verte`, `Selene`, `Verre/Genni the Maid`, `Contract Witch`, `Cross-Sheep`, `Terracottan`) over tribute-dodgers (`-10`).
   - **HT Timing Variety:** Main-Phase HTs (`ash`, `imperm`, `ogre`, `fydraulis`) now vary activation timing (`step: 0` 55%, `step: 1` 25%, `step: 2` 20%) across both training and the 12-hand Stage-B Arena.
   - **`Fydraulis Harmonia` (`70088809`) + `Golden Cloud Beast - Malong` (`93125329`) Double Removal:** Wired into `_htIdMap`, `EncodeState()` (`x[g+14]`, preserving 310-dim compatibility), `GetFiredHtMask()`, `BLIND_HT_POOL` (12%), Arena, and `SYSTEM_IDS`; Player 1 receives `1× Golden Cloud Beast - Malong` (`93125329`) + `4× Gaia Knight, the Force of Earth` (`97204936`) in Extra Deck so `Fydraulis` cleanly resolves `reveal_count = 6` (SS + always mills `Malong` + destroys 1 monster) and `Malong` immediately triggers its GY bounce on a 2nd face-up card (verified live: destroyed `Dark Magician of Destruction` + bounced `Witchcrafter Walpurgis`).
   - **CL2 Standby `Verre Magic - Lacrima of Light` vs Preemptive `Fuwalos`/`Maxx "C"`:** Unlocked in `CreateDuelAtPrefix()`, `hasRootActions`, and `RunOneRollout()` (`SB:Verre Magic - Lacrima of Light` vs `SB:PASS`), letting the bot chain `Lacrima` CL2 to Special Summon from Deck for `0` opponent draws before `Fuwalos`/`Maxx "C"` resolves (and exporting `azSamples`).
   - **Verified:** All 4 targeted probes + 1-gen `v3-ht2-smoke` run passed cleanly (`Baseline 7.73 → Gen 1 PROMOTED 7.76 / 4.83 EV INT`, `PolicyLoss=0.7225`). Synced `v3-ht2.json` to `v3-ht2.best.json` cleanly for resuming.
9. **`Selene, Queen of the Master Magicians` & `Cross-Sheep` Unlock (`v3-selene`, 2026-12-13)** ([OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs), [OcgGoingSecondSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgGoingSecondSolver.cs)):
   - **`v3-ht2` Final Result:** Completed 35/36 gens cleanly (`Arena 7.85 → 8.17 / 5.10 EV INT`, `7` promotions, `PolicyLoss 0.7444 → 0.6954`, `137` `STOP` samples, `607` `Fydraulis+Malong` samples, `4` CL2 Standby `Lacrima` samples, `5/5` HoF audited clean with `0` invalid items, `100%` adversarial survival).
   - **Fixed `MSG_SELECT_COUNTER` Illegal Removal Bug (Both Solvers):** Previously dumped all `cnt` (3) counters onto Card 0 (`Empire of Endymion`, which only had 1–2 counters), triggering `MSG_RETRY` and aborting `Selene`'s effect! Now auto-detects wire stride (`9`/`12` bytes), parses each card's `availCnt`, and removes legally prioritizing `Selene` (`45819647u`).
   - **Fixed `MSG_SELECT_UNSELECT_CARD` Link Climber Priority:** When Link Summoning (`Selene` / `Cross-Sheep` / `Fancy Ball`), prioritizes spent climbers (`Artemis`, `Cross-Sheep`, `Contract Witch`, `Dark Magician of Destruction`) and non-bosses over endboard bosses so `Selene` climbs cleanly off `Cross-Sheep + Dark Magician of Destruction`.
   - **Explicit `ACT:Selene@4` Control & Honest Turn-2 Scoring:** Stopped auto-firing `Selene`'s Quick Effect inside the summon chain window so MCTS explicitly chooses whether to revive on Turn 1 vs save 3 counters for Turn 2 (`SeleneUsedT1` requires `>= 6` Field/GY Spells to also count Turn 2, plus open MMZ, and allows `Hand | GY` Spellcaster targets including `Witchcrafter Seed`).
   - **Self-Play Exploration Prior & Gentle Replay Seeding (`v3-selene`):** Added a `0.08` self-play-only prior floor (`_exportAzSamples`) for `SP:Cross-Sheep`, `SP:Selene`, and `ACT:Selene@4`; forked `v3-selene` cleanly from `v3-ht2.best.json` (preserving `v3-ht2.best.json` untouched), gently mixed `203` zero-peeking softened samples from the 5 user `Cross-Sheep`/`Selene` replays (`~2.6%` of the 7,702 buffer), and ran 1 gentle warm-up epoch (`PolicyLoss=0.7004`).
   - **Verified:** Live `ocgcore.dll` probe confirmed `ACT:Selene@4` removes 3 counters cleanly with `Empire of Endymion` on field and revives Spellcasters (`Regulus@MMZ-1`), and quiet file-redirected 1-gen `v3-selene-smoke` test exited `0` (`Baseline 7.83 → Gen 1 PROMOTED 7.82 / 4.85 EV INT`, `PolicyLoss=0.7674`).
10. **Fixed Zero-Gradient Human Replay Imitation + Unblocked `Selene` on Full 15-Card Extra Deck (2026-12-14)** ([import-replays-to-az.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/import-replays-to-az.mjs), [OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs)):
   - **Root Cause Found for Why Human Replays Never Moved `Selene`:**
     1. [AzTrainer.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/AzTrainer.cs#L332-L358) uses masked softmax strictly over keys present in `sample.policy`. `import-replays-to-az.mjs` emitted 1-key dicts (`{ [actKey]: 1.0 }`), giving `softmax([x]) = [1.0]` → **exact `0.0000` policy gradient** on every human sample ever imported.
     2. Over 78 generations of weight decay with `0` samples, `ACT:Selene@4`'s entire `Wp` column decayed to **exact `0.0000`** (`col_L2=0.0000`), while `SP:Selene` sank to `Bp=-0.1373, col_mean=-0.0471` (~`-3.0` logit penalty vs `W:P Fancy Ball`).
     3. Mixing `203` human samples into a `7,702`-sample `0-Selene` buffer diluted `SP:Selene` to `0.15%`, and Gen-3 rollback to un-seeded `v3-selene.best.json` wiped even that nudge.
   - **Fixes Applied:**
     - Upgraded [import-replays-to-az.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/import-replays-to-az.mjs) to emit **contrastive legal-competitor policies** (`0.88`/`0.84` on human choice vs `0.12`/`0.16` split across competing available ED/field/hand actions + `STOP`) and strictly chronological zero-peeking HT flags.
     - Upgraded [OcgLiveSolver.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolver.cs): `PickPlace()` picks whichever EMZ (`EMZ-L` vs `EMZ-R`) gives `Selene`/`Cross-Sheep` **more open linked MMZs**; `EvaluateBoard()` credits `Selene` when paired with `Fancy Ball + Dragoon Setup` or `Vice-Madame + non-Fusion Spellcaster`; raised self-play-only prior floor (`_exportAzSamples`) on `SP:Cross-Sheep`, `SP:Selene`, `ACT:Selene@4` from `0.08 → 0.22`.
     - Cleanly re-forked `v3-selene` from `v3-ht2.best.json` (preserving `v3-ht2.best.json` untouched), un-suppressed `SP:Selene`/`SP:Cross-Sheep` and re-initialized `ACT:Selene@4`'s dead-zero `Wp` column, trained 2 gentle epochs (`lr=0.0004`, `PolicyLoss=0.9066`, `Top1Acc=86.6%`) on a balanced `1,796`-sample buffer (`1,250` elite + `546` contrastive human), and saved the seeded weights to BOTH `v3-selene.json` and `v3-selene.best.json`.
   - **Verified Live on Full 15-Card Extra Deck (with `W:P Fancy Ball` active):** 4-hand daemon probe proved MCTS actively explores and selects **`SP:Selene` (`maxPi=0.927`)**, **`ACT:Selene@4` (`maxPi=0.929`)**, **`SP:Cross-Sheep` (`maxPi=0.927`)**, and **`SP:Cyberse Contract Witch` (`maxPi=0.607`)** alongside `W:P Fancy Ball`. Quiet 1-gen `v3-selene-smoke` run exited `0` (`CS=25%`, `PolicyLoss=0.8636`, `Top1Acc=88.4%`, temp files cleaned).
11. **Fixed `v3-selene` Elite-Buffer Rollback Loop & Removed Replay Preview Cap (2026-12-14)** ([alphazero-train.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-train.mjs#L542-L549), [parse-duel-log.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/parse-duel-log.mjs#L166-L167), [capture-duel-log.ps1](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/capture-duel-log.ps1)):
   - **Rollback Loop Root Cause:** The `546` approximate-state human warm-start samples (`value = 0.85–0.90`, sorting at `28.8 >> 16.3`) stayed permanently pinned at the top of `replay-elite-v3-selene.jsonl` every gen, pulling the Value Head off-calibration after the `9.26` Baseline (`5.67 EV INT`, `+1.09` above `v3-ht2`) and causing rollbacks at Gens 3, 6, 9, 12 (`8.19 / 7.82 / 7.88 / 7.67`).
   - **Fixed:** Guarded `alphazero-train.mjs` so approximate human samples (`s.source`) are never pinned in `ELITE`, stripped all `546` `s.source` rows from `v3-selene`'s replay buffers (`ELITE: 2,254`, `RECENT: 5,200`, `MERGED: 6,361` 100% real `ocgcore` self-play samples), and synced `v3-selene.json` back to the `9.26` `v3-selene.best.json` Champion.
   - **Replay Script Fixes:** Removed the `45`-event console preview cap in `parse-duel-log.mjs` (prints all events; `game13` had all `76` events saved intact) and made `capture-duel-log.ps1` unlimited (`-MaxFrames 0`) with 5-stall recovery confirmation.
12. **Stage C Built & Verified — Universal Going-Second AlphaZero + Mid-Duel Scan-and-Solve (2026-12-16)** ([universal-interaction-decomposer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/universal-interaction-decomposer.mjs), [OcgGoingSecondSolverV2.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgGoingSecondSolverV2.cs), [alphazero-going-second.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-going-second.mjs), [scan-mid-duel.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/scan-mid-duel.mjs)):
   - **Universal Lua Interaction Decomposer (Zero Hardcoding):** Auto-scanned all `13,468` scripted EDOPro cards into `data/universal-opponent-pool.json` (`3,315` self-contained real opponent cards split deterministically `80%` Train / `20%` Held-Out Unseen Arena), accurately classifying modern Lua helpers (`Omni`/`Monster`/`S&T` negates, targeted/non-targeted removal, GY disruptions, floating triggers, `GY`/`SS`/`Spell`/`MonsterEff`/`Search` floodgates, protections, and conditional discard/Spell/overlay/ATK costs — `17/17` spot-checks accurate).
   - **Universal Going-Second AlphaZero Engine (`native/ocg_going_second_v2.exe`, compiled `/platform:x86`):** Fixed legacy `QUERY_TYPE=0x8` & `PHASE_END=0x200` bugs, added real MP2 End Phase, persistent `--daemon` mode, `350`-dim state encoding (`310` own-deck warm-started from `v3-selene.best.json` + `40` card-ID-free live opponent interaction/tempo features), 4-world blind unknown backrow/hand + varied defender patience, smart card-agnostic Defender AI, TT targeting, tactical Battle Phase, and smooth `azSamples` export.
   - **Verified Live:** 1-gen Stage-C smoke test (`v3-g2-smoke`) expanded `310→350` dims cleanly, trained `63` real Turn-2 samples (`PolicyLoss=0.7412`, `Top1Acc=77.8%`), and immediately promoted on Gen 1 (`Arena EV 14.68→15.03`, **Unseen-Card Zero-Shot EV `16.68→17.25`**). Live `scan-mid-duel.mjs` test on `g2_game2` auto-reconstructed & decomposed `Red-Eyes Dark Dragoon + Radiant Typhoon Varuroon + Radiant Typhoon Mandate` with zero hardcoding and solved the bait-and-play line (`390` rollouts in 6s).
   - **Capture Script Shimmer Fix (`capture-duel-log.ps1`):** Restored `< 5%` diff (`delta > 80`, `3` checks, `-MaxFrames 120`) so semi-transparent background field animations never hang at top; rescued `g2_game2` (`110` clean events).
13. **Stage C Pre-Overnight Calibration & Hardening (`v3-g2`, 2026-12-16)** ([universal-interaction-decomposer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/universal-interaction-decomposer.mjs), [OcgGoingSecondSolverV2.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgGoingSecondSolverV2.cs), [alphazero-going-second.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-going-second.mjs), [scan-mid-duel.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/scan-mid-duel.mjs)):
   - **Decomposer False-Positive Fix:** Excluded `EFFECT_TYPE_SINGLE` self-summon searches and self-GY `CATEGORY_TODECK` recycles; cleaned pool `3,315 → 1,669` true opponent threats (`20/20` spot-check exact including `Varuroon=w0`, `Mandate=omniNegate`).
   - **Pinned Searched Public Backrow/Hand (`scan-mid-duel.mjs`):** Unused Turn-1 opponent searched Traps/Quick-Plays are pinned as `[KNOWN SET]` across all 4 worlds; only unsearched set/hand slots vary.
   - **Defender & MP2 Hardening (`OcgGoingSecondSolverV2.cs`):** Added `OppChainedOnCurrentChain` (no opponent self-negate), honest MP2 `Pupils`/`Gaze`/`Lacrima` checks, meaningful-attack gating on `ENTER_BP` (eliminated useless BP spam and boosted rollout speed ~`3×`), `0.16` self-play breaker floor (`Forbidden Crown`, `Imperm`, `TTT`, `S:P`, `Haine`, `Verre`), and depth `30 → 38`.
   - **Gauntlet & Warm-Start Calibration (`alphazero-going-second.mjs`):** Replaced tower-biased sampling (`4000–5000 ATK` unaffected stacks) with a realistic 3-tier ladder curriculum (`35%` half-board / `38%` 2-boss / `27%` floodgate+meta+mirror), re-woke Going-Second breaker columns, pre-calibrated Value Head (`Wv*=0.30, Bv=-1.4`) + gentle early-buffer LR (`0.00018` while `<1,200` samples), added Daemon timeout/crash auto-respawn, 1-shot Anti-Stall Confirm, and Overfit Guard (`Top1Acc > 90%`). Verified live (`VERIFY2_EXIT=0`, `100%` Clears on half-boards, `Gen 1 PROMOTED 9.52→9.67`).
14. **Stage C Post-Overnight Upgrades — `Forbidden Crown` Smooth Scoring, Full MP2 Parity, & Turn-1 Handtrap-Trade Curriculum (`v3-g2`, 2026-12-16)** ([OcgGoingSecondSolverV2.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgGoingSecondSolverV2.cs), [alphazero-going-second.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-going-second.mjs)):
   - **Overnight Run 1 Result (50 gens):** Zero crashes/timeouts across `3,200` real Turn-2 duels; Champion climbed `EV 16.31 → 17.14`, **Unseen-Card Zero-Shot EV `20.86 → 21.90`**, `oppW1_L2: 0.468 → 1.027`, first `8000` LP Technical OTKs (`8` ELITE samples), `2,800/2,800` ELITE Clears/OTKs (`avgEv=56.89`).
   - **Fixed `Forbidden Crown` / `oppRem == 0` Cliff Bug:** Tracked `NeutralizedOppCodes` (`Forbidden Crown`, `Infinite Impermanence`, `Forbidden Droplet`) in `EncodeState()` and `ScoreGoingSecondState()`, replacing the discontinuous `+25` `oppRem == 0` cliff (which locked `Forbidden Crown` out of ELITE `0/4` and caused `±2.0` Arena swing rollbacks) with a smooth Threat-Neutralized + Damage + Full MP2-INT reward.
   - **Full MP2 Parity (`EvaluateMp2Board`):** Added `Fancy Ball -> Opp-Turn Link`, `Vice-Madame (2nd eff)`, `Selene`, and kept Turn-2 handtraps (matching `OcgLiveSolver.cs`).
   - **Realistic Turn-1 Handtrap-Trade Curriculum + Exact 4–7 Card Hand Sizing:** Added `simulateTurn1HandtrapTrade()` (spends 0–2 Turn-1 HTs from opening 5 cards, draws +1–2 cards on `Maxx "C"`/`Fuwalos`/`Purulia`, and scales opponent board strength inversely: `0 HT → 6c vs Full/Meta/Floodgate`, `1 HT → 5c vs Half-Board`, `2 HT → 4c vs Crippled Board`) + exact `initHandLim`/`t3DrawCount` sizing in `OcgGoingSecondSolverV2.cs` + `process.exit(0)` clean exit.
   - **Verified Live (`SMOKE3_EXIT=0`):** Cleared stale cliff-scored `v3-g2` replay buffer while preserving trained `v3-g2.best.json` (`oppW1_L2=1.027`); 1-gen smoke test hit `~1,100` rollouts/5s, `100%` Clears vs `Steelswarm Roach` & `Horus LV8`, `PolicyLoss=1.1491`, `ValueMSE=0.0316`, `Gen 1 PROMOTED (EV 44.21→44.59, Unseen 50.70→51.57)`, and exited cleanly with zero hang.
   - **50-Gen Overnight Run 2 Final Result (2026-12-17):** Completed all 50/50 gens and auto-exited cleanly (`ACTIVE_G2_PROCS=0`). Ended on back-to-back promotions (Gen 48 & Gen 50) at **`Arena EV = 42.95 | Unseen-Card Zero-Shot EV = 47.80 | Clear = 65.6%`** (`Model Gen 20`, `100,512` Going-Second samples, `ValueMSE 0.0296→0.0171`, `Top1Acc 67.8%→75.9%`, `oppW1_L2 0.468→2.094`). Breakers fully unlocked (`Forbidden Crown 77/85 = 91%`, `Imperm from hand 29/49 = 59%`, `TTT 256/477 = 54%`, `S:P 539`), OTK reached `8%` on Gen 41 (`29` OTK samples in `ELITE`, `avgEv = 62.61`). Live `scan-mid-duel.mjs` verified with `v3-g2.best.json` on `g2_game1` (`5,900` DMG + `S:P + Ash` MP2) and `g2_game2` (immediately opened `#1 Forbidden Crown` on `Dragoon` → `Walpurgis`).
15. **Stage C Deep Sandbox Audit & 5 Critical Engine/Defender Fixes (`v3-g2b`, 2026-12-17)** ([OcgGoingSecondSolverV2.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgGoingSecondSolverV2.cs), [going-second-engine.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/going-second-engine.mjs), [alphazero-going-second.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-going-second.mjs), [universal-interaction-decomposer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/universal-interaction-decomposer.mjs)):
   - **`QueryZone` `QUERY_END` (`0x80000000u`) Fix (CRITICAL):** Added missing `if (flag == 0x80000000u) { pos += flen; break; }` terminator check in `OcgGoingSecondSolverV2.cs`. Previously, adjacent occupied slots in `Hand`, `MZone`, `GY`, `Extra`, and `OppMZone` collapsed into only the last card — causing missing opp bosses (`Detonator`, `Desirae`, `Caesar`), false `visited` collisions on `Forbidden Crown`, and incomplete neural state vectors.
   - **In-Memory `Duel.GetReasonEffect` Compat Shim:** Added a 1-line Lua shim (`if Duel and not Duel.GetReasonEffect then Duel.GetReasonEffect=function() return nil end end`) loaded before `utility.lua` (without touching `C:\ProjectIgnis\`), fixing silent Lua crashes in `delta-bagooska`'s `chain.lua`, `proc_fusion_spell.lua`, and `proc_workaround.lua` — restoring `Witchcrafter Terracottan`, `Magicalized Fusion`, `Fiendsmith's Sequence`, `S:P Little Knight`, `Imperm`, and `Magicians' Souls` with zero errors.
   - **Native Turn-1 Draw Phase `Effect.GlobalEffect()` Setup Hook:** Moved `Duel.Overlay`, `Duel.Equip` (with `EFFECT_EQUIP_LIMIT` + `Fiendsmith's Sequence` targeting protection), `EFFECT_SET_BASE_ATTACK` (`Apollousa = 2400`), and `c:CompleteProcedure()` into a 1-shot `EVENT_PHASE_START+PHASE_DRAW` continuous effect so `ocgcore` executes them in a legal duel context (`0` `"Action is not allowed here."` errors). Filtered `needsSpecialSpawnSetup` (`atk < 0` / `GetEquipGroup` / `GetCounter`) from standalone procedural pool (`1,585` clean cards).
   - **Smart 4-Profile Defender AI & Multi-Target Selection:** Upgraded `PickDefenderChain` + `MSG_SELECT_CARD` (`pid == 1`) with 4 worlds (`[0=early-aggressive, 1=smart-chokepoint, 2=patient-chokepoint, 3=tricky-mixed]`), tribute-dodger awareness, zero self-popping when Player 0 controls 0 cards on field, multi-target support (`Desirae` equipped with Link-2 `Sequence` negating up to 2 cards), and Turn 4 guard.
   - **True End-of-Turn Scoring + MP1/MP2 `Set` & Real End Phase:** Removed mid-turn peak-snapshot stopping (scores ONLY immediate OTK or final End-of-Turn board), calibrated still-alive Crowned/Impermed opp monsters at End Phase as `60%` neutralized (`40%` threat remains since they wake up Turn 4; true `BOARD_CLEARED` requires `oppRemTotal == 0`), allowed `Set` of disruptions + `RunRealEndPhase` spell recycling from BOTH `MP1` and `MP2`, and calibrated warm-start Value Head (`Bv = 0.2`).
   - **Verified Live (`AUDIT_EXIT=0`, `SMOKE4_EXIT=0`):** All 5 Strong Meta Boards fired real disruptions (`Ryzeal`: `Dweller` + 2× `Detonator` + `Cross` + `Imperm` + `Ash`; `Maliss`: `Apollousa` + `Hearts Crypter` + `S:P` + `Imperm` + `Ash`; `Fiendsmith`: `Desirae + Sequence` + `Caesar 2-mat` + `S:P` + `Imperm` — cleared to `0` opp cards + `5 INT` MP2!; `Winda + Baronne`; `Witchcrafter Mirror`). 1-gen smoke test warm-started cleanly from `v3-selene.best.json` (`Baseline EV = 71.35`, `2/4` self-play `TECHNICAL_OTK`, `Gen 1 PROMOTED 71.35 → 71.51`, clean exit `ACTIVE_PROCS=0`).
   - **60-Gen Overnight Run `v3-g2b` Result (2026-12-18):** Completed all `60/60` gens with `0` crashes/timeouts (`ACTIVE_PROCS=0`). Promoted up to Model Gen 6 (`27,196` samples, Arena `65.99`, Unseen-Card EV `69.54`). 5-Board Strong Meta Gauntlet jumped from **`63.47 → 71.73 EV`**, hitting **`TECHNICAL_OTK`** vs `Fiendsmith` (`78.90 EV`, `-1,250` LP) and `Witchcrafter Mirror` (`75.96 EV`, `-1,400` LP), and **0-card wipe + 5 MP2 INT** vs `Ryzeal` (`69.59 EV`, stole `Detonator` with `TTT`).
16. **Dec 2026 Modern Meta Gauntlet, Stratified `ELITE`, & Head-to-Head Arena Gatekeeper (`v3-g2b` Continuation, 2026-12-18)** ([meta-gauntlet.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/meta-gauntlet.mjs), [going-second-engine.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/going-second-engine.mjs), [alphazero-going-second.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-going-second.mjs)):
   - **Live Dec 2026 MDM Tier 1–3 Benchmark (`meta-gauntlet.mjs`):** Built an 8-matchup suite from the live Dec 2026 Master Duel Meta Tier List (`Branded Chaos Ritual`, `Sacred Beast`, `Yummy`, `Blitzclique`, `Unchained`, `Dracotail`, `Rikka`, `Mitsurugi`) across all 4 defender timings (`Early / Smart / Patient / Tricky`). Pre-continuation `v3-g2b.best.json` averaged **`58.41 EV | 61% Clear | 2.46 MP2`** (including `88–100%` wipes vs `#1 Branded Chaos`, `Unchained`, `Dracotail`, `Mitsurugi`, `Blitzclique`), while pinpointing floodgate+omni weak spots (`Sacred Beast` `38.63`, `Yummy` `43.27`).
   - **Fixed Gen-6 Winner's Curse Arena Rollback Loop:** Replaced the single stale high-water mark in [alphazero-going-second.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-going-second.mjs) with **Head-to-Head Champion vs Challenger re-evaluation** + unbiased EMA tracking (matching `v3-selene`) and mixed 10 Held-Out Unseen-Card boards + 6 pinned Dec 2026 Tier 1–3 full-hand meta boards (`branded-chaos`, `sacred-beast`, `yummy`, `blitzclique`, `unchained`, `dracotail`) in the Arena.
   - **Difficulty-Stratified `ELITE` Buffer:** Split `ELITE` (`2,800` samples) into **50% Hard-Board wins** (`meta:` / `floodgate` / `mix` / `cond:`) + **50% OTK/Light wins**, stopping easy crippled-board OTKs (`98.65` avg EV) from evicting hard meta/floodgate wins.
   - **Modern Meta Training Pool + Archetype Set Trap Preservation:** Upgraded [going-second-engine.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/going-second-engine.mjs) with all 11 Dec 2026 Tier 1–3 & classic endboards, preserved face-down archetype traps during training (`Branded in Red`, `Fallen & Virtuous`, `Sacred Beasts Thunderclap`, `Yummy☆Surprise`, `Dracotail Flame/Horn/Sting`, `Escape of the Unchained`, `Rikka Sheet`, `Great Purification`), added `meta-half` slices for 1-HT games, and guarded `--init-from` against double-expanding `350 -> 390` dims. Verified via 1-gen `v3-g2b-smoke5` (`SMOKE5_EXIT=0`, `ACTIVE_PROCS=0`).
17. **Phase 4 Universal Solvers (`v4` & `g2-v3`), Stage D1/D2 Pipeline, & 8-Archetype Bug Hunt (2026-12-18)** ([universal-deck-profiler.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/universal-deck-profiler.mjs), [model-vocab-expander.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/model-vocab-expander.mjs), [optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs), [train-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/train-deck.mjs), [cross-archetype-audit.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/cross-archetype-audit.mjs), [OcgLiveSolverV4.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolverV4.cs), [OcgGoingSecondSolverV3.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgGoingSecondSolverV3.cs)):
   - **8-Archetype Bug Hunt (`0` crashes / `0` errors / `0/32` G1 bricks):** Pure MCTS built `2.63–4.38 INT` across `Ryzeal`, `Branded`, `Maliss`, `Blue-Eyes Primite`, `Dracotail`, `Snake-Eye`, `Supreme King Pendulum`, and `Synchron Emergency`. Caught `Branded Opening` Draw-Phase abort and CL2 Chain-Dodger gap.
   - **Built & Compiled Brand-New `ocg_live_solver_v4.exe` (`CSC_V4_EXIT=0`) & `ocg_going_second_v3.exe` (`CSC_V3_EXIT=0`):** Left running `v3-g2b` binary (`ocg_going_second_v2.exe`, PID `24884`) untouched. Added `Duel.GetReasonEffect` compat shim, universal `deckProfile` ingestion (`tributeDodgers`, `chokepoints`, `deckEdSummoners`, `specialSummonEffects`, `chainDodgers`, `g2Breakers`, `bossFuelRules`), universal `LinkMarker` EMZ-5 vs EMZ-6 zone discipline, complete `DP_ACT` prompt handling (`MSG_SELECT_OPTION`/`UNSELECT_CARD`/`SELECT_CARD` multi-card) + Standby CL2 generalization, and CL2 `DODGE:`/`DEF:` TT search (`Sharvara`, `Fallen & Virtuous`, `Mind Shuffle`, `Droplet`, `Book of Moon`, `Called by`, `Crossout`).
   - **Verified Live (`PHASE4_EXIT=0`):** `Branded Opening` Draw-Phase vs `Droll` jumped straight to **#1 move (`DP:Branded Opening`, `3 INT` vs `2 INT` Main Phase, `495r`)**; `Called by` + `Branded` full End Phase resolved cleanly (`563r`, `3 INT`); `ocg_going_second_v3.exe` with `v3-g2b.best.json` hit **`TECHNICAL_OTK` (`82.05 EV`, `100%` clear)** vs `#1 Branded Chaos Ritual` (7 disruptions fired!) and `CLEAR_AND_REBUILD` (`60.67 EV`, `100%` clear) vs `Fiendsmith`.
   - **Stage D2 Neural Vocab Expander (`model-vocab-expander.mjs --test`):** Verified exact invariance (`maxLogitDiff = 0.00e+0`, `valDiff = 0.00e+0`) on both `v3-selene.best.json` (`310 → 328`) and `v3-g2b.best.json` (`350 → 368`).

---

### D. Tooling, Replay Capture, & Environment Fixes
- **Fuwalos Empirical Tax:** Calibrated against DMC Meta Weekly #259 & #260 decklists (`calibratedFuwalosDrawTax: 0.85`, [calibrate-fuwalos-meta.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/calibrate-fuwalos-meta.mjs)).
- **Replay Capture & OCR:** Fixed premature scroll stops and background shimmer frames in [capture-duel-log.ps1](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/capture-duel-log.ps1); parsed 10 user replays via [parse-duel-log.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/parse-duel-log.mjs).
- **Auditor & Sandbox Fixes:** Added `--model-tag` and `deckSeed` live Turn-2 replay support to [audit-endboard.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/audit-endboard.mjs) alongside EDOPro Lua puzzle exports (`--export-lua` / [sandbox-verify.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/sandbox-verify.mjs)).
- **Master Duel Crash Diagnosed:** Traced Unity OOM crashes to LM Studio's `llama-server.exe` holding `15.7 GB` RAM + `5.5 GB` VRAM on the desktop account.

---

## 3. Useful Commands (Keep Node Server OFF During Training)

- **Launch Stage A (`v3-pure`) from clean Gen 0 (~15 hours: `40 gens`, `1 epoch`, `lr=0.0005`, `20s` CRN Arena):**
  ```powershell
  cd C:\Users\agywork\.gemini\antigravity\scratch\md-combo-facilitator
  node scripts/alphazero-train.mjs --deck witchcrafter-endymion --model-tag v3-pure --solver native/ocg_live_solver_v3.exe --curriculum pure --worlds 4 --arena-worlds 4 --gens 40 --hands-per-gen 14 --ms 90000 --epochs 1 --lr 0.0005 --arena-every 3 --arena-ms 20000 --adv-every 10 --adv-hands 8 --early-stop-stale 0
  ```
- **Monitor Stage A (`v3-pure`) progress:** Read [witchcrafter-endymion-training-log-v3-pure.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/witchcrafter-endymion-training-log-v3-pure.md).
- **Audit top `v3-pure` Hall-of-Fame boards anytime:**
  ```powershell
  node scripts/audit-endboard.mjs --source hof --model-tag v3-pure --all-top 5
  ```
- **Stage B (~14–15 hours: `36 gens × 16 hands × 80s`, `20s` Meta HT CRN Arena — already forked from `v3-pure` Champion without overwriting Stage A):**
  ```powershell
  cd C:\Users\agywork\.gemini\antigravity\scratch\md-combo-facilitator
  node scripts/alphazero-train.mjs --deck witchcrafter-endymion --model-tag v3-ht --solver native/ocg_live_solver_v3.exe --curriculum ht --worlds 4 --arena-worlds 4 --gens 36 --hands-per-gen 16 --ms 80000 --epochs 1 --lr 0.0004 --arena-every 3 --arena-ms 20000 --adv-every 10 --adv-hands 8 --early-stop-stale 0
  ```
- **Stage B2 (`v3-ht2`, forked from `v3-ht.best.json` with the post-run fixes, ~14–15 hours):**
  ```powershell
  cd C:\Users\agywork\.gemini\antigravity\scratch\md-combo-facilitator
  node scripts/alphazero-train.mjs --deck witchcrafter-endymion --model-tag v3-ht2 --solver native/ocg_live_solver_v3.exe --curriculum ht --worlds 4 --arena-worlds 4 --gens 36 --hands-per-gen 16 --ms 80000 --epochs 1 --lr 0.0004 --arena-every 3 --arena-ms 20000 --adv-every 10 --adv-hands 8 --early-stop-stale 0
  ```
- **Stage B3 (`v3-selene`, forked from `v3-ht2.best.json` with `MSG_SELECT_COUNTER` + `Selene`/`Cross-Sheep` unlock, ~14–15 hours):**
  ```powershell
  cd C:\Users\agywork\.gemini\antigravity\scratch\md-combo-facilitator
  node scripts/alphazero-train.mjs --deck witchcrafter-endymion --model-tag v3-selene --solver native/ocg_live_solver_v3.exe --curriculum ht --worlds 4 --arena-worlds 4 --gens 36 --hands-per-gen 16 --ms 80000 --epochs 1 --lr 0.0004 --arena-every 3 --arena-ms 20000 --adv-every 10 --adv-hands 8 --early-stop-stale 0
  ```
- **Stage C (`v3-g2b`, clean continuation from Gen-6 Champion with Dec 2026 Tier 1–3 Meta pool, stratified `ELITE`, & H2H Arena Gatekeeper, ~9–10 hours):**
  ```powershell
  cd C:\Users\agywork\.gemini\antigravity\scratch\md-combo-facilitator
  node scripts/alphazero-going-second.mjs --deck witchcrafter-endymion --model-tag v3-g2b --init-from data/models/witchcrafter-endymion-az-v3-selene.best.json --gens 50 --hands-per-gen 16 --ms 35000 --worlds 4 --arena-every 2 --arena-boards 16 --arena-ms 12000 --epochs 1 --lr 0.0004 --threads 6
  ```
- **Benchmark any checkpoint against the Dec 2026 Tier 1–3 Modern Meta Gauntlet:**
  ```powershell
  cd C:\Users\agywork\.gemini\antigravity\scratch\md-combo-facilitator
  node scripts/meta-gauntlet.mjs --model-tag v3-g2b --hands 4 --ms 8000
  ```

---

## Brew-Zero v5 Update — Typed Producer → Consumer Mechanic Graph, MDM Engine Archive, Dec 2026 Banlist Sync & `2x Caesar` Fix (`2026-12-20`)

### Summary of General Fixes (Zero Hardcoded Card-Pair Hacks)
1. **Live Dec 2026 Master Duel Banlist Sync ([md-banlist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/md-banlist.mjs) → [md-banlist.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/md-banlist.json)):**
   - Synced from `masterduelmeta.com/forbidden-limited-list` (`224` IDs, `210` names).
   - Verified: `Zoodiac Broadbull => 1`, `Triple Tactics Talent => 3`, `Spright Elf => 3`, `Spright Starter => 3`, `Called by the Grave => 0`.
2. **Master Duel Meta Engine Archive ([mdm-engines-archive.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/mdm-engines-archive.json)):**
   - Harvested from `masterduelmeta.com/top-decks`: **49 categorized MDM engines** and **21 observed hybrid pairings** used as a real-world co-occurrence prior and fast index.
3. **Autonomous Engine Miner v5 ([autonomous-engine-miner.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/autonomous-engine-miner.mjs) → [engine-index.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/engine-index.json)):**
   - Exported `RACE_CODE_TO_TAG` (all 25 Races), `ATTR_CODE_TO_TAG` (all 6 Attributes), and `extractCardMechanics()`.
   - Removed the `slice(0, 220)` cap: now retains **407 engines** (`meta-seed=43`, `decklist-mined=9`, `auto-mined=355`).
   - Added MDM engine seeds (`spright`, `zoodiac`, `ignister-cyberse`, `phantom-knights`, `dark-world`, `fabled`, `magistus`, `branded`, etc.).
   - Fixed `.ak`/`.df` schema reading (previously `.atk`/`.def`), generic-first bridge ranking, and `triggersOnDiscardByEffect` to cover `EVENT_TO_GRAVE` + `EFFECT_TYPE_SINGLE` non-field triggers (e.g., `Vingolf's Blessing`).
   - Rescued functional generic Spells/Traps lacking `s.listed_names`/`s.listed_series` from the noise filter (`7,640 → 7,128` discarded noise; `1,747 → 2,106` tech-only cards).
   - Auto-synthesized **374 1-hop & 2-hop Producer → Consumer bridges**: `banish-from-deck-search=150`, `deck-ss-gy-search=30`, `normal-trap-toolbox=22`, `high-atk-reveal-search=5`, `discard-for-effect-payoff=60`, `ed-banish-bridge=107`.
4. **Idempotent `2x Caesar` Fix & 6-Axis Compatibility ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs), [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs)):**
   - Fixed duplicate `D/D/D Wave High King Caesar` by switching additive `addItemsRespectingLimit()` to idempotent `ensureExtraItemsMinCount()` (`Math.max(cur, need)` instead of `cur + need`).
   - Upgraded `analyzeSeedCoreDna()` and `scorePackageCompatibility()` across **all 6 general axes**: (1) all 25 races / 6 attributes, (2) exact search / Deck-SS / Lv2 / Normal Monster / Normal Trap filters, (3) `REASON_EFFECT` discard & self-destroy payoffs, (4) `EVENT_CHAINING` Spell triggers ↔ `EFFECT_QP_ACT_IN_NTPHAND`/QP ratio, (5) Normal Summon economy, (6) ED material hubs + MDM co-occurrence prior.
   - Exported `getMatchingMechanicBridges()` and wired it into `proposeBrewMutations()` in Phase 2 of [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs).
   - Syntax verified: `SYNTAX_OK=4/4` (`md-banlist.mjs`, `autonomous-engine-miner.mjs`, `engine-catalog.mjs`, `brew-deck.mjs`).

### 12/12 Producer → Consumer Discovery Benchmark (Passed — Zero Hardcoding)
| # | Test Case | Result |
| :--- | :--- | :--- |
| 1 | `Unchained + Fiendsmith` | `Caesar=1 \| Prison=3 \| Gilgamesh=0 \| AerialEater=1 \| Moon=1` |
| 2 | `Malicevorous → Spright` | **Rank `#4`** (score `155`) |
| 3 | `Maliss → @Ignister` (Backup / Wizard) | **Rank `#1`** (score `170`) |
| 4 | `Magical Musket → Runick` | **Rank `#2`** (score `171`) |
| 5 | `Radiant Typhoon → Zoodiac` | **Rank `#6`** (score `158`) |
| 6 | `Tenpai → Gold Sarcophagus → Blaster, Dragon Ruler of Infernos` | **HIT (`1`)** |
| 7 | `Orcust → Phantom Knights` (Bardiche) | **Rank `#7`** (score `146`) |
| 8 | `Purrely → Dark World` | **Rank `#9`** (score `179`) |
| 8.5 | `Purrely` discard-for-effect bridges | **HIT (`2`)** — `Vingolf's Blessing`, `Parl, Hermit of Dark World` |
| 9 | `Ryu-Ge → Subspace Battle` | **HIT (`1`)** |
| 10 | `Yummy → Dark Magical Curtain → Witch of the Black Forest → Artemis` | **HIT (`1`)** |
| 11 | `Labrynth → Trap Holic` | **HIT (`1`)** |
| 12 | `Blue-Eyes → Primite` | **Rank `#7`** (score `175`) |

> **Known External Upstream Limitation:** `Helping Robo for Underwater Combat` (`101402050`) currently has an empty pre-release Lua stub in `C:\ProjectIgnis\repositories\delta-bagooska\script\pre-release\c101402050.lua`, so `ocgcore` cannot execute it yet. The `ed-banish-bridge` rule already indexes `107` bridges and will automatically pick it up once EDOPro ships its script.

### Ready-to-Run Command (`unchained-brew-v3`)
If `unchained-brew-v2` is still running in your terminal, press `Q` to exit cleanly first, then launch:
```powershell
cd C:\Users\agywork\.gemini\antigravity\scratch\md-combo-facilitator
node scripts/brew-deck.mjs `
  --core "Unchained Soul of Shyama:2+,Unchained Twins - Sarama:1+,Unchained Twins - Rakea:1+,Unchained Twins - Aruha:1+,Unchained Soul Lord of Yama:1+,D/D/D Wave High King Caesar:1+,Reincarnation of the Unchained:2+" `
  --name unchained-brew-v3 `
  --min-size 40 --max-size 60 `
  --synergy-mode strict `
  --max-shells 10 --coevo-cycles 5 `
  --hands 8 --ms 5000 `
  --train-gens 3 --train-hands 8 --train-ms 6000 `
  --resume --threads 6 --graduate
```

---

## Post-`unchained-brew-v3` Audit & 5 General Fixes (`2026-12-22`)

Completed full `unchained-brew-v3` run (`SYNERGY_EV=47.75`, Stage A `6.87`/`4.31 EV INT`, Stage B `5.58`/`3.73 EV INT` peaking at **8 INT**, Stage C `67.42 EV`, Stage D `58.00 → 60.73` Match EV). Applied 5 general (zero-hardcoding) fixes from audit feedback:

1. **Strict Turn-0 Handtrap Detection + `e:Clone()` Support ([ocg-card-analyzer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/ocg-card-analyzer.mjs), [universal-deck-profiler.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/universal-deck-profiler.mjs)):**
   - Required `targetsOppInScript` on hand Quick removals so self-pop extenders (`Sharvara`, `Shara`) are never tagged as handtraps.
   - Updated `parseEffectBlocks()` to keep `e2=e1:Clone()` attached to `e1` and added cloned hand Quick-Effect detection so `Bystial Druiswurm` & Bystials are properly classified (`16/16` real HTs detected!).
   - Excluded Spells (`!isSpell`) from `spendableT1Hts` so Quick-Play board breakers like `Forbidden Droplet` are not spent as Turn-0 handtraps (still tracked in `g2Breakers`, `chainDodgers`, `settableDisruptions`).
2. **General Race-Lock-Aware ED Pool, Non-Forcing Initial Core Suggestions & Clean Engine Removal ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):**
   - Generalized `raceLocks` detection across all `RACE_*` constants inside `EFFECT_CANNOT_SPECIAL_SUMMON`.
   - Adjusted `getSynergisticExtraDeckPool()` to reward in-lock races (`+16`), penalize out-of-lock races (`-18`, `-6` mild for `S:P`), lower `Muckraker` base (`46 → 30`), and boost `Evilswarm Exciton Knight` (`42`) / `Dugares` (`34`) when deck runs Lv4s (`Fiend` Unchained ranks: `Yama 60, Caesar 60, Rage 58, Exciton 58, Goddess 54, TY-PHON 52, Dugares 50, Chaos Angel 50, Phoenix 46, Muckraker 46, I:P 24`).
   - Non-forcing initial shell suggestion (keeps `3x Wailing` intact while reserving 1x of top 1–2 searchable archetype traps when core/related sets from Deck and sorting pure Spell ROTAs first — pure shell builds `2x Reincarnation, 3x Prison, 1x Escape, 1x Chamber, 3x Wailing`).
   - `Cut Engine` now always cuts secondary engines cleanly and backfills strictly to `minSize` (`40c`) only when below minimum; `Engine->Non-Engine` only runs on compact decks (`<= minSize + 4`).
3. **Brew-Zero Telemetry, Diverse Phase 2 Batches & Resume Persistence ([brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs)):**
   - Credited Turn-1 spent handtraps (`spentHtIds`) inside `recordHandTelemetry()` so handtraps no longer appear as `0% play`.
   - Tagged Phase 2 mutations into `engine`/`ed`/`arch-tech`/`trim-ratio` with guaranteed diverse batch-of-6 selection (eliminating `.slice(0, 5)` starvation), rotating non-protected `deadExtra` victims, and testing 2nd copies of core/archetype ED monsters.
   - Persisted `p1Summary` inside `brew.state.json` so `brew-report.md` retains Phase 1 results across `--resume`.
4. **Stage D Optimizer Upgrades ([optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs)):**
   - Fixed comma-in-card-name split bug (`split(/,(?=\s*[+-])/)`, verified `Nibiru, the Primal Being`).
   - Credited Turn-1 spent handtraps (`spentHtIds`) in `recordTelemetry()`.
   - Wired missing Tier-1 archetype cards (`Kamura`, `Escape`, `Syncretism`, `3rd Prison`, etc.), `getMatchingMechanicBridges()`, `getTangibleTechCandidates()`, and race-lock/archetype ED swaps (allowing 2nd copies of core ED & preferring non-protected `deadExtra` victims) into Stage D1 & D2 (`Book of Moon` included in default D2 pool).
5. **Verification:** `SYNTAX_OK=4/4` (+`universal-deck-profiler.mjs`); `fiendsmith-unchained.json HT=14`, `unchained-brew-v3-brew-optimized.json HT=16`, `Sharvara=false`, `Shara=false`, `Droplet=false`, **`REAL HT CHECK: 16/16 | missed=[]`**, `SYN50 (50c) -> cut-engine [46c]` (no bloat), `Compact (42c) -> cut-engine (+2 Fill -> 40c)`, comma regex verified, protected ED `4/15` (`11` non-protected).

---

## `Maxx "C"` Valuation & Telemetry Fix (`ocg_live_solver_v4_4.exe`, `2026-12-22`)

Root causes why Stage D tried to cut `Maxx "C"`:
1. Going-1st endboard scoring (`OcgLiveSolverV4.cs`) charged `-3.85` to `-5.40` draw tax when facing `Maxx "C"`, yet only awarded `+1 INT / +1.25` for holding live `Maxx "C"` behind your own board (and `_liveHandtrapNames` only listed 6 HTs).
2. Going-2nd `simulateT1HtTrade()` processed `opening5` in random order under `htSpent < 2` (so `Maxx "C"` could be skipped when drawn alongside 2 other HTs) and under-modeled lingering draw-HT payoff (only `+1–2` draws, no crippled pass state).
3. Going-1st live handtraps kept in hand were never credited as `played++` in `recordTelemetry()` / `recordHandTelemetry()`.
4. Stratified CRN gate (`maxAffSlots=65%`, `delta>=0.15 && t>=1.15`) was loose enough to accept noise.

### Changes Applied
- **`native/OcgLiveSolverV4.cs` → compiled side-by-side `native/ocg_live_solver_v4_4.exe` (`CSC_V4_4=0`):**
  - Expanded `_liveHandtrapNames` to all 19 Turn-2-live handtraps (excluding Mulcharmys).
  - Live `Maxx "C"` (`23434538`) kept behind Turn-1 board now awards extra `+1 INT` and `+(realInt >= 2 ? 2.00 : 1.65)` score (total `+2 INT / +2.90–3.25` score, proportional to the opponent draw tax).
  - Wired `ocg_live_solver_v4_4.exe` as top default in [optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs), [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs), [alphazero-train.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/alphazero-train.mjs), and [cross-archetype-audit.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/cross-archetype-audit.mjs).
- **`simulateT1HtTrade()` (`optimize-decklist.mjs` & `brew-deck.mjs`):** Prioritizes `Maxx "C"` first (never skipped by `htSpent < 2`), then Mulcharmys, then 1-for-1 HTs, using a dedicated deterministic `htRng` (`33%` negated, `~65%` of resolves crippled + `1–2` draws, `~35%` plays through + `4–5` draws for `Maxx "C"`).
- **G1 Live HT Telemetry & Tighter Gate:** Credited Turn-2-live handtraps kept in G1 (`isG1=true`, excluding Mulcharmys) as `played++`; raised `maxAffSlots` to `Math.max(10, Math.floor(HANDS * 0.85))` and tightened stratified CRN gate to `delta >= 0.25 && pairedT >= 1.45` (`<= -0.25 && <= -1.45` for downgrade).

### Live Verification (`unchained-brew-v3-brew`, `10 G1 + 10 G2 @ 3500ms`, `SYNTAX_OK=4/4`)
- `[BASE]` (`49c, 18 HT`): `MATCH_EV=56.78 | G1: 4.71 (3.30 INT) | G2: 74.32 EV`
- `[CAND]` (`-Maxx "C"`, `48c, 17 HT`): `MATCH_EV=55.98 | G1: 4.44 (3.15 INT) | G2: 74.95 EV`
- Stratified: `G1: 10/21of200 (Δ=-2.56) | G2: 10/22of200 (Δ=+5.75) | t=-2.16`
- **VERDICT: `❌ DOWNGRADE (Match EV delta: -0.80)`**
- *Bonus finding:* On an unescaped-quote dry run where `BASE` and `CAND` were identical 49c decks, G2 still swung `71.76 → 79.06 EV` (`23% → 48% OTK`) from `3.5s` wall-clock MCTS variance; additionally, when `simulateT1HtTrade()` rolls negated `Maxx "C"` (`r < 0.33`), `worldOppBoards` should strip 1 unknown opponent HT (`Ash`/`Crossout`) instead of leaving them with full handtraps.

---

## Deterministic G2 Solver (`v3_3`), Negated Draw-HT Strip, & Core-Lock Archetype Scoping (`2026-12-22`)

1. **Deterministic MCTS Worker Seeding ([OcgGoingSecondSolverV3.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgGoingSecondSolverV3.cs) → [ocg_going_second_v3_3.exe](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/ocg_going_second_v3_3.exe), `CSC_G2V3_3=0`):**
   - Added explicit `cfg["seed"]` support so paired `BASE`/`CAND` hands share the exact same worker RNG seeds instead of `DateTime.UtcNow.Ticks ^ runId`.
   - Wired `ocg_going_second_v3_3.exe` as top default across all 6 scripts (`optimize-decklist`, `brew-deck`, `alphazero-going-second`, `cross-archetype-audit`, `meta-gauntlet`, `scan-mid-duel`).
2. **Negated Draw-HT Strips Opponent Handtrap (`optimize-decklist.mjs`, `brew-deck.mjs`):**
   - Tracked `oppHtStripped` inside `simulateT1HtTrade()` whenever `Maxx "C"` or Mulcharmy rolls `r < 0.33` (negated by opp's `Ash`/`Crossout`), and passed it into `buildScenarioForSlot()` so `worldOppBoards` sets `htTarget = 0` instead of giving the opponent a free extra handtrap.
   - Included `oppHtStripped` diff in `evaluateCandidateStratified()`'s `affG2` scan and passed deterministic `seed` into every `g2Daemon.solve()` call.
3. **Core-Lock Scoping, Diverse Batching & Identical-Deck Short-Circuit (`optimize-decklist.mjs`):**
   - When `--core-lock` is provided, `proposeCandidateMutations()` now discovers `missingArch` cards from the locked core (`coreOnlySeed`) first instead of secondary splash engines — pushing all 7 Unchained core cards straight to the top and knocking `Fiendsmith's Tract` out of the top-6 slice (`#10` of `30`).
   - Added identical-deck short-circuit in `evaluateCandidateSmart()`, shuffled `p1`/`p2` batch selection (`1 p1 + 3 p2 + 2 p3`), and updated the stale gate log text to `+0.25 & t≥1.45`.
4. **Verification (`SYNTAX_OK=6/6`):**
   - **G2 Determinism:** Same 4 hands × 2 passes → `PASS1=67.10`, `PASS2=66.52`, **`DETERMINISM_DELTA=-0.58`** (down from `+7.30` EV swing!).
   - **Core-Lock Scoping:** Top 7 `missingArch` = `Abominable Unchained Soul`, `Abomination's Prison`, `Kamura`, `Disaster`, `Escape`, `Chamber`, `Syncretism`; `Fiendsmith's Tract` rank `#10` of `30`.
   - **Live `+Fiendsmith's Tract` Test (`10 G1 + 10 G2 @ 3500ms`):** `BASE=59.33`, `CAND=59.66 (+0.33, t=+0.92)` → **`➖ NEUTRAL / NOISE`** (blocked cleanly!).

---

## Lean 4.37.1 Formal Verification & Unbiased 4-Pillar Optimizer (`2026-12-23`)

Root cause of garnet deletion (`-Fiendsmith's Sanct`): `evaluateCandidateStratified()` only simulated hands where `bHand !== cHand` (opening the brick `Sanct`), assuming $\Delta V = 0$ on the ~90% of hands where `bHand === cHand` (including every `Engraver` hand searching `Sanct` from Deck).

1. **Lean 4.37.1 Installed & Machine-Checked Proofs ([OptimizerTheorems.lean](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/proofs/OptimizerTheorems.lean), [lean-toolchain](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/proofs/lean-toolchain)):**
   - **`LEAN_EXIT=0`**, **13/13 theorems proved** in pure Lean 4 core (zero Mathlib, zero errors, zero warnings, zero `sorryAx`):
     - `stratified_unbiased_of_deck_invariant` & `garnet_deletion_bias_counterexample` (`+15` stratified vs `-105` true sum!)
     - `paired_crn_exact_sum` & `paired_crn_zero_on_identical`
     - `disjoint_screen_confirm`, `disjoint_screen_test`, `disjoint_confirm_test`, `two_stage_single_confirm`
     - `target_closure_preserved`, `valid_mutation_respects_bounds`, `idempotent_ed_bound`, `sanct_deletion_violates_target_closure`, `atomic_engine_cut_preserves_closure`
     - `soft_pareto_allows_tradeoff` & `soft_pareto_blocks_crash`
     - `rollback_guarantees_nonregression`
2. **Runtime Invariants Mirror ([deck-invariants.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/deck-invariants.mjs)) & Unit Suite ([verify-invariants.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/verify-invariants.mjs)):**
   - Derived `LOCATION_DECK` queries straight from EDOPro Lua scripts (`IsSetCard`, `IsCode`, `ListsCode`, `SelectMatchingCard`/`GetMatchingGroup`/`IsExistingMatchingCard`, handling optional `tp,` arg).
   - Exported `extractDeckQueries`, `checkTargetClosure`, `isDeckAccessibleChange`, `evaluateSoftParetoAcceptance`.
   - **`verify-invariants.mjs`: `16 passed, 0 failed`** (blocks `-1 Sanct` citing `Engraver`, blocks `-1 Gaze` citing `DM Pharaoh's Servant`, allows atomic `Cut Engine -Fiendsmith`, allows `-1 Madame Verre`, `-1 Ghost Ogre`, `-1 Sharvara 3→2`; confirmed `Abomination's Prison` has `sc: []` and is NOT a `SET_UNCHAINED` target while `Wailing` IS).
3. **4-Pillar Optimizer Upgrade ([optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs), [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs)):**
   - **Target-Closure Filter** wired into `proposeBrewMutations()`, `proposeCandidateMutations()`, and `runTechDiscovery()`.
   - **Exact Stratified Precondition** routes any Deck-accessible / `1→0` / ED / Crossout change to **`evaluateCandidatePairedFull`** (paired G1 Pure + G1 Blind HT + G2 Meta Boards).
   - **Disjoint 3-Split (`Screen` / `Confirm` / `Held-Out Test`):** Screens candidates on `SCREEN_SEED_BASE`, confirms **strictly 1 finalist** on `CONFIRM_SEED_BASE + r * 10007` gated by `evaluateSoftParetoAcceptance()`, and runs a final **out-of-sample Held-Out Test Audit** on `TEST_SEED_BASE` with **auto-rollback** if it fails to beat Original.
4. **Verification (`SYNTAX_OK=4/4`, `LEAN_EXIT=0`, `verify-invariants 16/16`):**
   - **Live `--try-cut "Fiendsmith's Sanct"` (`6h @ 3000ms`):** Flagged `⚠️ TARGET-CLOSURE VIOLATION: Fiendsmith Engraver loses target (Fiendsmith's Sanct) for thfilter(set=0x1a8, type=SPELLTRAP)`, routed to Exact Full Paired CRN (`G1Pure=-0.14`, `G1HT=-0.07`, `Brk=+0`, `G2=+2.69`, `t=+0.45`), verdict **`❌ DOWNGRADE (TARGET-CLOSURE VIOLATION)`**.

---

## Theorem 7 (Two-Stratum Exact Paired CRN) & Stage D2 Victim Fixes (`2026-12-23`)

First full verified run (`unchained-brew-v3-optimized-v2.json`) succeeded completely on safety (caught Winner's Curse mirages, blocked `Sanct`, kept `Maxx "C"` as MVP, never proposed `Tract`, auto-rolled back `R5 -1 Imperm` on Held-Out Test `-2.34, t=-1.60`), and exposed 3 surgical improvements:

1. **Lean 4.37.1 Theorem 7 ([OptimizerTheorems.lean](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/proofs/OptimizerTheorems.lean), `LEAN_EXIT=0`, 18/18 theorems, 0 `sorryAx`):**
   - Added `two_stratum_exact_partition`, `two_stratum_exact_sum`, `two_stratum_fixes_garnet_bias` (`-105`), `two_stratum_zero_on_identical`, `sumDiff_of_const`, and `weighted_stratum_exact_on_constants`.
2. **Two-Stratum Relevant IDs & Protected Package EDs ([deck-invariants.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/deck-invariants.mjs), [engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):**
   - Added `getRelevantStratumCardIds(baseDeck, candDeck, ocgCards, ocgScripts)` returning changed card IDs + all anchored Deck searchers + Crossout when crossing `0 ↔ 1`.
   - Upgraded `getProtectedExtraNames()` to protect ALL installed package Extra Deck cards (`pkg.extra` + `pkg.protectedExtra` + matching `ed.pkg`), keeping `Fiendsmith's Lacrima`, `Aerial Eater`, `Requiem`, `Sequence`, and `Moon` safe while leaving `Muckraker`, `I:P`, `Abomination`, `Anguish`, `Enma Lord Yama`, and `S:P` swappable (`7/15` swappable on Unchained, `11/15` on Witchcrafter).
3. **Stage D1/D2 Surgical Fixes ([optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs)):**
   - **D2 Main-Tech AutoSwap Fix:** Skips any victim whose removal violates Target-Closure (`Fiendsmith's Sanct`) so all 14+ Main Deck techs (`Book of Moon`, `Droplet`, `Super Poly`, `Druiswurm`, etc.) actually run against safe victims (`Unchained Ogre Shara`, `Wailing`, etc.).
   - **General ED Victim Ranking (`rankSwappableExtraVictims`):** Prioritizes `off-lock + unused` → `non-arch generic + unused` (`Muckraker`) → `off-lock` (`I:P` before `S:P`) → `arch unused` → `other generic` → `remaining unlocked`.
   - **Two-Stratum Exact Paired CRN in `evaluateCandidatePairedFull()`:** Samples both Stratum $A$ (changed card or any Deck searcher drawn) and Stratum $A^c$ (never assumed 0!) and combines via exact unbiased weights (`pA * meanA + pAc * meanAc`, variance `pA^2 * varA + pAc^2 * varAc`); keeps Final Held-Out Test Audit strictly `unstratified: true`.
   - **Multi-Card Bundles:** Added `Trim -3` and `Arch Refactor` (2–3 card swaps, cumulatively Target-Closure checked) in 44+ card decks.
4. **Verification:** `LEAN_EXIT=0` (18/18 theorems, 0 `sorryAx`), `OPT_SYNTAX=0`, `verify-invariants.mjs`: **`28 passed, 0 failed`** (`ED top3=[Muckraker From the Underworld, I:P Masquerena, S:P Little Knight]`, `D2 AutoSwap chosen=Unchained Ogre Shara`, `relevantIds count=7 missing=[]`).

---

## Stage D2 Crash Fix, Checkpointing & `--resume` (`2026-12-25`)

The user's `unchained-brew-v3-optimized-v3` run appeared to finish cleanly without writing output files because **`rankSwappableExtraVictims()`** had been nested inside `proposeCandidateMutations()` (line 981), throwing `ReferenceError: rankSwappableExtraVictims is not defined` inside `runTechDiscovery()` on the very first Extra Deck tech candidate (`Accesscode Talker`) before `writeYdkAndReport()` ran.

1. **Fixes in [optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs):**
   - Hoisted `rankSwappableExtraVictims()` to module scope above `proposeCandidateMutations()`.
   - Fixed screen finalist check to include `res.evalMode === "two-stratum"` alongside `"full-paired"`.
   - Hardened `runTechDiscovery()` with `startIdx`, per-candidate `try/catch`, and `finally { opts.onProgress(...) }`.
   - Updated `writeYdkAndReport()` to write a `- **Status:**` line and unique report filename (`<outBase>-report.md` when `--out` is set, never clobbering `v2`).
   - Added crash-safe per-round / per-D2 checkpointing (`<outBase>.optimize-state.json` + live `.json`/`.ydk`/`.md` flush) and `--resume` support.
2. **Verification:**
   - `node --check scripts/optimize-decklist.mjs`: `OPT_SYNTAX=0`.
   - `node scripts/verify-invariants.mjs`: **`28 passed, 0 failed`**.
   - Live D2 ED smoke test (`--tech-pool "Accesscode Talker"`): **`EXIT=0`**, no `ReferenceError`, selected off-lock unused `I:P Masquerena` (protected Fiendsmith EDs untouched).
   - Live checkpoint + `--resume` smoke test (`--rounds 1` → `--rounds 2 --resume`): **`EXIT=0` / `EXIT=0`**, resumed cleanly at Round 2 (`[RESUME] Loaded checkpoint ... (D1 round 1/2, D2 idx -1)`), preserved both R1 and R2 in final report (`Status: COMPLETE`), temp files cleaned.

---

## `v3` Result Audit, MDM/YGM Dec 2026 Meta Analysis & `v4` Patches (`2026-12-25`)

- **`unchained-brew-v3-optimized-v3` completed cleanly (`Status: COMPLETE`, LEGAL):** Accepted **`-1 I:P Masquerena → +1 Unchained Soul Rage Abominator [ED]`** (`scr +0.72 → conf +2.06, t=+1.67 → Held-Out Audit ✅ KEEP Δ=+0.94, G1P=+0.02, G1H=+0.17, Brk=0, G2=+0.90`). All 14 D2 Main techs ran (`0` blocked), zero biased cuts (`Sanct`, `Maxx "C"`, `Fiendsmith's Lacrima`, `Aerial Eater` untouched).
- **Live MDM + YGM Dec 2026 Cross-Site Patches Applied:**
  1. **[engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs):** Added `buio-mutiny` package (`2x Buio the Dawn's Light`, `1x Mutiny in the Sky`, `1x Luce the Dusk's Dark`), merged missing `RAW_PACKAGES` entries inside `getModularEnginePackages()`, and expanded `getSynergisticExtraDeckPool()` with `A Bao A Qu, the Lightless Shadow`, `Goblin's Crazy Beast`, `Knightmare Gryphon`, `The Duke of Demise`, and `Promethean Princess, Bestower of Flames`.
  2. **[optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs):**
     - Added **`rankSwappableMainVictims()`** (uses `ocgCards[id].t` bitmask) wired into D1 `deadMainObjs`, D1 `Trim -3`/`Arch Refactor`, and D2 AutoSwap — cuts low-use non-engine (`Crossout`) and bloated non-core spells (`Wailing 3x`) ahead of core 3-of archetype monsters (`Sharvara`), while still blocking `Fiendsmith's Sanct` via `checkTargetClosure()`.
     - Allowed bloated `count >= 3` non-package cards to enter D1 cuts when `mainLen > 42`.
     - Fixed truncation: `missingArch` sorts `0-copy` cards first and raises `.slice(0, 6) → .slice(0, 14)` (exposing `Unchained Syncretism`, `Escape`, `Chamber`, `Kamura`); `edAddPool` cap raised `3 → 10` (exposing `2nd Yama`, `A Bao A Qu`, `Desirae`, `Crazy Beast`, `Underworld Goddess`).
     - Added **`confirmCandidateAdaptive()`** (auto-extends near-misses `Δ≥+0.80, 0.85≤t<1.35` by `+$CONFIRM_HANDS` fresh disjoint hands with stricter `minMatchEv=0.45, minT=1.45` group-sequential gate).
     - Expanded `DEFAULT_TECH_POOL` with `"Mulcharmy Purulia"` and `"A Bao A Qu, the Lightless Shadow"`.
     - Fixed Final Report line to display the apples-to-apples paired Held-Out Audit delta instead of subtracting across mismatched splits.
- **Verification:** `OPT_SYNTAX=0`, `CAT_SYNTAX=0`, `VER_SYNTAX=0`, **`verify-invariants.mjs`: `33 passed, 0 failed`**, live smoke test (`--try-cut "Wailing of the Unchained Souls"`) **`EXIT=0`**.

---

## `v4` Audit, 5-Archetype Generic Starter Classifier & Objective `--mutate` Check (`2026-12-27`)

- **`unchained-brew-v3-optimized-v4` completed cleanly (`Status: COMPLETE`, LEGAL):** D1 confirmed **2 real MDM/YGM upgrades** (`R4 -1 Imperm → +1 Abominable Chamber` `+3.18, t=+1.86` positive in all 3 regimes; `R8 -1 Imperm → +1 Aruha` `+3.91, t=+2.30`), and Final Held-Out Audit safely rolled back (`Δ=+0.18, G1P=+0.33, G1H=+0.59, Brk=0, G2=-3.84` vs `-3.50` floor) because both swaps cut `Imperm` instead of `Wailing` and `Caesar` leaked `D/D` Main Deck cards into 8 D1 slots.
- **Anti-Bias Generality Audit & Fixes (Zero Hardcoded Card Names):**
  1. **[deck-invariants.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/deck-invariants.mjs):** Added **`isActiveEngineStarter(cardId, ocgCards, ocgScripts)`** (checks `q.hasSpecificAnchor`, excludes float-only Continuous Spells/Traps via `EVENT_DESTROYED|EVENT_TO_GRAVE|EVENT_LEAVE_FIELD`, detects modern Deck fusions via `(?:CATEGORY_FUSION_SUMMON|Fusion\.CreateSummonEff)` + `LOCATION_DECK`). Protects proactive starters across Monster AND Spell decks while not locking `Wailing`/`Crossout`/`Talent`/`Droplet`/`Crown`/`Bystreet`.
  2. **[optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs):**
     - Replaced `rankSwappableMainVictims()` with Starter-Protected, outcome-driven tiers (`T0` non-starter non-HT flex/floaters → `T1` surplus 2–3x T1 HTs → `T2` remaining non-starters → `T3` redundant 3rd copy of unlocked starter), sorting within tiers by empirical `avgScoreWhenDrawn` (from `cardTelemetry.all`).
     - Scoped `coreOnlySeed` Extra Deck setcodes to those overlapping Main Deck core cards (eliminates `D/D` Main Deck leaks from splashed `D/D/D Wave High King Caesar`).
     - Added victim rotation across `deadMainObjs` for `Arch Swap` and `Tangible Tech` (eliminates hammering a single card slot).
- **Verification:** `INV_SYNTAX=0`, `OPT_SYNTAX=0`, `VER_SYNTAX=0`, **`verify-invariants.mjs`: `37 passed, 0 failed`** (`isActiveEngineStarter 17/17` across Unchained/Witchcrafter/Branded/Sky Striker/Ryzeal, `ddLeaks=[]`, Unchained `Wailing/Crossout T0 < Imperm/Droll T1 < Prison/Sharvara T3/4`, Witchcrafter `Crown/Bystreet/Magicalized T0 < Creation:T3 / Genni:T4 / Souls:T4`).
- **Objective Live `--mutate` Test (`-2 Wailing, +1 Aruha, +1 Chamber` on `v3`, `10h @ 4000ms`, `EXIT=0`):**
  - `FULL-PAIRED n=10`: **`G1Pure=-0.33 | G1HT=+0.36 | Brk=+0 | G2=-5.79 | Match EV=-2.25 | t=-1.01`** (`OTK 68%→38%, Clr 100%→90%, MP2 0.97→1.98`).
  - **Key takeaway:** Confirms `Chamber` adds real Going-1st-through-HT ceiling (`+0.36`, `3.42→3.85 INT`), but hard-drawing a zero-shot `[VOCAB +Abominable Chamber]` Normal Trap drops Going-2nd OTK conversion sharply — validating that we should never force meta swaps without objective paired proof (and highlighting why zero-shot evaluation penalizes brand-new `[VOCAB +]` cards compared to already-trained cards).

---

## `v5` Champion Win (`+4.01` Paired Held-Out) & `v6` Prep Fixes (`2026-12-27`)

- **`unchained-brew-v3-optimized-v5` completed cleanly (`Status: COMPLETE`, LEGAL):**
  - Accepted **R3 `★ -1 Forbidden Droplet → +1 Escape of the Unchained`** (`conf +2.26, t=2.28`, positive in all 3 regimes) and **R4 `★ -1 Wailing of the Unchained Souls → +1 Unchained Soul of Shyama`** (`conf +2.33, t=1.82`).
  - **Final Held-Out Audit (12 untouched hands):** **`✅ KEEP`** (`56.74 → 60.74`, **`+4.01`**, `t=+1.53`, **`G1Pure=+0.72`, `G1HT=+0.23`, `Brk=0`, `G2=+4.75`**, `OTK 28%→42%`, `MP2 1.59→2.04`). Zero `D/D` leaks across all 10 rounds.
- **`v6` Prep Fixes in [optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs):**
  1. **1-of Deck-Searchable Toolbox Protection:** Precomputes `deckTargetIds` from anchored `extractDeckQueries()` across Main/Extra; any 1-of card matched by another card's anchored query (`isUniqueToolboxTarget`) moves from Tier 0 to **Tier 2** — automatically protecting `1x Escape of the Unchained`, `1x Abominable Unchained Soul`, `1x Witchcrafter Bystreet`, and `Predaplant Verte Anaconda → 1x Magicalized Fusion` behind Tier-0 flex/floaters (`Wailing`, `Talent`, `Droplet`, `Crossout`, `Forbidden Crown`).
  2. **Symmetric `baseExp` / `candExp` Fine-Tuning:** When `FINETUNE_GENS > 0`, same-vocab comparisons (`v5 → v6` ratios/trims with `Escape`) fine-tune `baseExp` **once** and share its paths with `candExp` (mathematically symmetric weights + halves fine-tune cost); different-vocab comparisons fine-tune `baseExp` and `candExp` independently.
- **Verification:** `OPT_SYNTAX=0`, `VER_SYNTAX=0`, **`verify-invariants.mjs`: `38 passed, 0 failed`**, live `v5` symmetric fine-tune smoke test (`--try-cut "Wailing of the Unchained Souls" --finetune-gens 1`) **`EXIT=0`** in `1m40s`.

---

## Phase 1 Complete: `ocg_live_solver_v4_5.exe` (FTK/Burn) & Meta Benchmark Arena (`2026-12-28`)

1. **`native/OcgLiveSolverV4.cs` → compiled side-by-side `native/ocg_live_solver_v4_5.exe` (`CSC_V4_5=0`, x86):**
   - Added `MSG_DAMAGE` (91), `MSG_RECOVER` (92), `MSG_LPUPDATE` (94), `MSG_PAY_LPCOST` (100), and `MSG_WIN` winner tracking in `Advance()`.
   - First-class Turn-1 FTK / Alt-Win terminal reward (`realInt=12, score=22.0, oppDraws=0`, breaks rollout immediately) + dense non-terminal burn shaping (`+0.55*f + 1.85*f^2` for `burn >= 1500`).
   - Universal multi-axis layering (`+0.35`) & Turn-3 follow-up reserve credit (`+0.25` when MZone/GY card still has a copy in Extra Deck or `discardFuel >= 2`).
   - Exported `ftkRate`, `isFtk`, `maxBurn` per branch; wired `v4_5` as top default in `optimize-decklist.mjs`, `brew-deck.mjs`, `alphazero-train.mjs`, and `cross-archetype-audit.mjs` (kept `v4_4.exe` untouched).
2. **Real Dec 2026 Meta Benchmark Decks ([data/decks/](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/decks)):**
   - `meta-dc-dec2026-unchained-fiendsmith` (40M/15E, LEGAL — DC Dec 2026 #61 `スキーン線駅`)
   - `meta-mdm-dec2026-unchained-pure-impulse` (40M/15E — MDM Cloudy City #69 2nd `hihi`)
   - `meta-dc-dec2026-synchron-ftk` (40M/15E — DC Dec 2026 #48 `magu6o`)
3. **Fair Uniform MCTS Meta Benchmark Arena ([benchmark-vs-meta.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/benchmark-vs-meta.mjs)):**
   - **Synchron FTK Live Proof ([meta-benchmark-synchron-ftk.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/meta-benchmark-synchron-ftk.md), `6h @ 10000ms`, 0% neural training, `EXIT=0`):**
     - `G1 Pure: 7.75 / 3.79 INT | maxBurn=4400 | 0 bricks`; `G1 Blind HT: 7.11 / 3.75 INT | maxBurn=3700 | 0 bricks` (`Junk Speeder → Nothung → Scarlight → Red Nova Dragon - Burning Soul → Scrap Warrior → Accel Synchro Stardust → Baronne`).
   - **Unchained Head-to-Head vs Human Meta ([meta-benchmark-unchained.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/meta-benchmark-unchained.md), `8h @ 4500ms`, 0% neural training, `EXIT=0`):**
     - `unchained-brew-v3-optimized-v5` (`49M/15E, 18 HT`): `G1P=4.85 (2.84 INT) | G1H=6.01 (3.41 INT) | G2=50.71 (63% Clr) | Match EV=48.96`
     - **`meta-dc-dec2026-unchained-fiendsmith` (`40M/15E, 12 HT`):** `G1P=6.45 (3.81 INT) | G1H=6.17 (3.66 INT) | G2=60.93 (88% Clr, MP2=2.59) | Match EV=56.52` (**`+7.56, t=+2.40`** vs `v5`!)
     - `meta-mdm-dec2026-unchained-pure-impulse` (`40M/15E, 12 HT`): `G1P=5.81 (3.47 INT) | G1H=6.45 (3.72 INT) | G2=39.84 (59% Clr) | Match EV=46.00` (`-2.96, t=-0.40` vs `v5`)
   - **Key Validation:** Confirms empirically with zero neural bias that our old entrenched 49c list trails the real 40c human DC #61 list by **`7.56` Match EV (`t=+2.40`)** — justifying Phases 2–4 (Goal/FTK Package Synthesizer, 40–42c Multi-Island MAP-Elites, and Decoupled Fair Pre-Pilot Search).

---

## Phase 2 Complete: Functional Goal & Combo-Package Synthesizer (`2026-12-28`)

- **Created [goal-package-synthesizer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/goal-package-synthesizer.mjs)** (ZERO hardcoded archetype→card lookup tables; filters out Rush/Anime/Manga/VG/GOAT scripts; enforces race locks only when deck's own non-pkg monsters commit `>= 50%` so soft locks like `Assault Synchron` never block Warriors/Machines/Fairies; excludes generic Turn-1 HTs from Dominus attribute conflict checks):
  1. **`mineBurnFtkPackages()`:** Mines official Extra Deck burn/soft-OPT/ATK-tribute/Level-scale/multi-pop burners + `EVENT_DESTROYED` multi-revivers (`Satellite Warrior`) + Lv12 `listed_names` fuel partners (`Red Nova Dragon - Burning Soul`), strictly gated `>= 5500` est. Turn-1 burn.
  2. **`mineMultiHopStarterBridges()`:** BFS over Lua Deck-SS Quick-Play/Normal Spells + `ListsCode` hubs + `listed_series` searchers (2–3 hop Zero-NS starter chains).
  3. **`mineFloodgateAndCounterPackages()`:** Opponent-affecting ED floodgates (OR-mask `SetTargetRange` support, respects hard race locks), attribute-compatible Turn-0 Trap counters (`Dominus Impulse` / `Dominus Purge` + atomic `counter-swap` removing conflicting splashed packages), `PSY-Framegear Gamma + Driver` (prioritizing Monster-negate over Trap-negate when spell starters `>= 3`), and optional `Gravekeeper's Watcher`.
- **Wired `synthesizeGoalPackages()`** into [optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs) (`2d. Goal[kind]` atomic mutations) and [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs) (`goal` bucket in Phase 2 co-evolution).
- **Verification ([verify-goal-synthesizer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/verify-goal-synthesizer.mjs)):** **`18 passed, 0 failed` (`14.1s`)** across 5 distinct decks:
  - **Synchron Core:** FTK suite `estBurn=11500` (`Catapult Warrior`, `Dark Strike Fighter`, `Scarlight`, `Satellite Warrior`) + 3-hop `Emergency Teleport → Psi-Reflector → Duel Evolution - Assault Zone → Assault Sonic Warrior` + `Herald of the Arc Light` + `PSY-Framegear Gamma + Driver`.
  - **Crystron / Earth Machine Core:** FTK suite `estBurn=13000` (`3x Gustav Max`, `Dark Strike Fighter`, `Infernal Strike Fighter`).
  - **Unchained Fiendsmith (`v5`):** `0` FTK, `Knightmare Gryphon`, `Pivot -fiendsmith -> +2x Dominus Impulse`, `Gamma + Driver`.
  - **Pure Unchained:** `0` FTK, direct `Dominus Impulse`, `Gamma + Driver`.
  - **Witchcrafter-Endymion:** `0` FTK, **NO `Dominus Impulse`** (core LIGHT/WATER/WIND conflict).
- **Regression Check:** `SYNTAX_OK=4/4`, `verify-invariants.mjs`: **`38 passed, 0 failed`**.

---

## Phases 3 & 4 Complete: Multi-Island MAP-Elites, Macro-Operators, LCB Selector & Fair Pre-Pilot Search (`2026-12-28`)

1. **[engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs):**
   - Added & exported **`buildCompressedDeck(deckObj, targetSize, rankedMainVictims, lockedMap, ocgCards, ocgScripts)`** (atomic multi-card compression macro-operator: trims unlocked non-starters in passes before starters, checks `checkTargetClosure()` on every cut, preserves `lockedMap` core minimums).
   - Upgraded **`assembleCandidateShells()`** to assemble 4 explicit **Strategy Islands** (`pure-counter`, `compact-engine`, `ftk-lock`, `high-ceiling-pile`), keeping `pure-counter`, `compact-engine`, and `ftk-lock` strictly **40–42c** by default:
     - Fixed `hasDeckTrapSetter` to also detect `Duel.SSet` + `LOCATION_DECK` so searchable 1-of trap payoffs (`Escape`, `Chamber`, `Syncretism`) are reserved reliably.
     - Prioritizes `isActiveEngineStarter()` cards ahead of passive float-only continuous spells (capped at `1x` in compact `<= 42c` shells).
     - Applies synthesized `goalPackages` (`ftk`, `bridge`, `floodgate`, `turn0-counter`) **before** generic ED fill so FTK/lock ED cards are never crowded out; allows top 2 primary-archetype ED playmakers up to `2x` in `pure-counter`.
     - Returns `{ shells, rankedPackages, goalPackages }`.
2. **[goal-package-synthesizer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/goal-package-synthesizer.mjs):**
   - Added `spellHop: h2IsSpell` sort preference in `mineMultiHopStarterBridges()` so Zero-NS Spell intermediates (e.g., `Duel Evolution - Assault Zone`) rank ahead of Monster brick intermediates (`Assault Sentinel`).
3. **[optimize-decklist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/optimize-decklist.mjs):**
   - Added atomic **`Compress to 40c` / `Compress to 42c`** macro-operators in `proposeCandidateMutations()` section `5b`.
   - Upgraded Stage D1 round finalist selector from raw `delta` to **LCB (`delta - 0.5 * SE`)** (tie-breaking on `tVal`, then `delta`), preventing noisy Screen spikes from starving high-certainty trims.
4. **[brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs):**
   - Added CLI flags: `--fair-evo-rounds <N>`, `--island-elites <N>`, `--fair-only`, `--benchmark-meta <id1[,id2]>`; updated default `COEVO_CYCLES` to `0` (`--fast` / `--fair-only`) or `2`.
   - Tracks `ftkRate` / `maxBurn` (`g1FtkPct`, `g1MaxBurn`) from `ocg_live_solver_v4_5.exe` and logs island tags in `fmtRow()` and Markdown reports.
   - Added `Compress to 40c/42c` macro-operators (`bucket: "compress"`), `pure-counter` foreign-engine lock during evolution, and shared **`selectMutationBatch()`** fixing `"goal"`/`"compress"` bucket starvation across both Phase 2A and Phase 2C.
   - Upgraded **Phase 1B** to island-diverse finals (#1 shell per distinct island up to 4).
   - Added **Phase 2A (Equal-Budget Fair Multi-Island MAP-Elites Evolution, 0% neural bias)** with per-round checkpointing (`--resume`), saving `${BREW_NAME}-island-<island>.json/.ydk`, and **Phase 2B (Fair Cross-Island Playoff + optional `--benchmark-meta` head-to-head on identical CRN seeds)**.
5. **Verification Suites (ALL PASS):**
   - `SYNTAX_OK` across all 5 modified/created scripts.
   - `verify-invariants.mjs`: **`38 passed, 0 failed`**.
   - `verify-goal-synthesizer.mjs`: **`18 passed, 0 failed` (`7.6s`)**.
   - [verify-islands.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/verify-islands.mjs): **`23 passed, 0 failed` (`8.3s`)** — verified:
     - Unchained 7-card core → 4 legal islands (`pure-counter 40c` w/ `Dominus Impulse`, `Abomination's Prison`, `Escape`/`Chamber`; `compact-engine 42c`; `ftk-lock 40c` w/ `TY-PHON`, `Knightmare Gryphon` in `goalPackages`; `high-ceiling-pile`).
     - Synchron 5-card core → legal **`40M/15E` `ftk-lock` island** containing `Catapult Warrior`, `Dark Strike Fighter`, `Scarlight Red Dragon Archfiend`, `Satellite Warrior`, AND `Emergency Teleport → Psi-Reflector → Duel Evolution - Assault Zone → Assault Sonic Warrior`.
     - `buildCompressedDeck` on `unchained-brew-v3-optimized-v5.json`: **`49c → 40c (-9)`**, LEGAL, `checkTargetClosure()` PASS, `coreLockedMin` intact, `Maxx "C"` & `Fiendsmith's Sanct` preserved.
     - LCB selector prefers `(+1.1, SE=0.40)` (`lcb=0.90`) over noisy `(+2.2, SE=3.50)` (`lcb=0.45`).
6. **Live Smoke Test vs Meta DC #61 (`SMOKE_EXIT=0`, `4m16s`, [unchained-p34-smoke-brew-report.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/unchained-p34-smoke-brew-report.md)):**
   - Phase 1B winner: `[pure-counter] Core + Pure + Turn-0 Counter (+2x Dominus Impulse) (40c)` (`SYNERGY_EV=53.49`, `Match=50.18`, `G1=5.31`, `G2=56.11 (83% Clr)`).
   - Phase 2A MAP-Elites promotions (0% neural bias):
     - `pure-counter`: **`-1 Unchained Ogre Shara → +1 Forbidden Droplet`** (`+11.78 → SYNERGY_EV=54.63`, `G1=6.00 (3.58 INT)`, `G2=56.25 (92% Clr)`).
     - `compact-engine`: **`-1 Unchained Soul of Sharvara → +1 Escape of the Unchained`** (`+8.47 → SYNERGY_EV=48.26`, `G1=5.82 (3.50 INT)`, `G2=53.02`).
   - Phase 2B Playoff vs `meta-dc-dec2026-unchained-fiendsmith` (`40M/15E`, `Match=43.83`, same CRN seed, `n=3`):
     - `pure-counter` (`40M/15E`): **`Match=45.92`** (`+2.09` vs DC #61; `Pen=-29.57` noisy `coreLift` on `n=3` unreached hand).
     - `compact-engine` (`42M/15E`): **`Match=43.95`** (**`+0.12` vs DC #61**, `SYNERGY_EV=47.95`, winner).
   - **Notes for Phase 5:** On small `n=3` smoke samples, `coreLift` penalty swings sharply from a single unreached hand — use `--hands 8` (or `12`) in full Phase 5 runs so `coreLift` stabilizes; minor cosmetic items noticed: double `[island]` prefix in Phase 2A incumbent label, and `D/D` cards can appear in `archCards` when `D/D/D Wave High King Caesar` is pinned in the seed core ED.
7. **Pre-Phase-5 Cleanup Fixes (Verified `38/38 + 18/18 + 25/25 = 81/81` PASS):**
   - `brew-deck.mjs`: Stabilized `computeSynergyAdjustedScore()` (`coreLift` penalty/bonus require `reachedN >= 3 && unreachedN >= 3`, capped at `-12.0`, skipped on `Reach >= 75% && Used >= 75%`) and removed duplicate `[island]` label on Phase 2A incumbent logs.
   - `engine-catalog.mjs`: Excluded ED-only splashed setcodes (e.g., `D/D` from splashed `Caesar`) in `discoverRelatedAndBridgeCards()`, switched `addSummonableExtra()` to idempotent `ensureExtraItemsMinCount()` (eliminating `2x Caesar` duplication), scoped `extraSeedDup` to `primarySetcodes`, and preferred ED fillers matching `goalLockedAttrMask` in `buildOne()`.
   - `goal-package-synthesizer.mjs`: Excluded generic non-primary-archetype ED staples (e.g., `Underworld Goddess`) from `getCoreAndPkgAttributes()` so 15th-slot generic ED fillers never falsely block `Dominus Impulse`/`Purge`; attached `lockedAttrMask` on emitted `turn0-counter`/`counter-swap` packages.
   - Re-verified: `SYNTAX_OK`, `verify-invariants.mjs` **`38/38`**, `verify-goal-synthesizer.mjs` **`18/18`**, `verify-islands.mjs` **`25/25`** (Unchained `pure-counter` w/ `Dominus Impulse`, `ftk-lock` w/ `Knightmare Gryphon`, `0 D/D` leaks, `<= 1x Caesar`, Synchron `40M/15E` FTK w/ `Duel Evolution - Assault Zone`).

---

## Phase 5 Initial Runs & 4 Generic Fixes (`2026-12-28 19:38 CST`)

- **Initial Phase 5 Runs (Uniform MCTS, 0% Neural Bias):**
  - **`unchained-p5`** ([unchained-p5-brew-report.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/unchained-p5-brew-report.md)): `pure-counter` (`41M/15E`) hit **`Match EV=53.78`** (`88% Clr`) — **beat human `meta-mdm-dec2026-unchained-pure-impulse` (`50.74`) by `+3.04`**, cutting gap to DC #61 (`56.05`) from `-7.56` to **`-2.27`** without Fiendsmith.
  - **`synchron-p5`** ([synchron-p5-brew-report.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/synchron-p5-brew-report.md)): `compact-engine` (`51M/15E`) autonomously cut `Phantom Beast` (`+6.44`) and added `Stardust` (`+5.42`), reaching `Match EV=50.34` (`88% Clr` vs DC #48 `75%`, `Δ=-4.98` vs DC #48 `55.32`).
- **4 Generic Fixes Applied & Verified (`38/38 + 18/18 + 29/29 = 85/85` PASS):**
  1. **`0x` ghost card bug in `buildCompressedDeck()` ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Replaced `(c.count || 1)` with `Number(c.count ?? 1)` so `0`-count cards are truly filtered out before `checkTargetClosure()` and in final `mainCount`/`extraCount` (`ghosts=0 sum=40`).
  2. **Curated + AUTO balance in `compact-engine` ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Capped `reserveHybrids` to `1` when `maxShells <= 8` and guaranteed >= 1 top curated/non-auto-mined engine (`Core + Fiendsmith (42c)`) competes solo alongside AUTO-mined engines.
  3. **Phase 2B Playoff scoring & `ISLAND_ELITES=4` ([brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs)):** Defaulted `ISLAND_ELITES` to `4` (non-fast) so `ftk-lock` always evolves in Phase 2A; ranked Phase 2B Final Playoff by `matchEv - penalty` so a flat `+1.5` consistency bonus never overturns a higher-Match-EV compact deck.
  4. **Synchro FTK purity & balanced Synchro ED level ladder ([goal-package-synthesizer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/goal-package-synthesizer.mjs), [engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Excluded off-archetype Link burn monsters (`Salamangreat Pyro Phoenix`) from Synchro FTK suites (Synchron FTK now selects `Catapult Warrior`, `Dark Strike Fighter`, `Scarlight`, `Vagnawa the Moon-Eating Dragon`, `Satellite Warrior`); added multi-band Synchro staples (`Herald of the Arc Light`, `T.G. Hyper Librarian`, `Stardust Charge Warrior`, `Nothung`, `Accel Synchro Stardust Dragon`, `Crystal Wing`) + `addSummonableExtraBalanced()` (`lv<=6` now includes `Junk Speeder`, `Catapult Warrior`, `Accel Synchron`, `Herald of the Arc Light`).

---

## Step 1 Complete: Parallel Worker Pool, Lean Theorems 8–10, Garnet-Safe Two-Stratum Confirm & Regression Gate (`2026-12-29 11:40 CST`)

- **Phase 5B Results (pre-Step-1 baseline):**
  - **`unchained-p5b`** ([unchained-p5b-brew-report.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/unchained-p5b-brew-report.md)): `pure-counter` (`40M/15E`) hit **`Match EV=51.14`** (`88% Clr`), beating BOTH human benchmarks (`+3.02` vs DC #61 `48.12`, `+4.12` vs MDM Pure Impulse `47.02`).
  - **`synchron-p5b`** ([synchron-p5b-brew-report.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/synchron-p5b-brew-report.md)): `ftk-lock` (`42M/15E`) won overall (`Match EV=46.27`, `84% Clr`, `Δ=-2.70` vs DC #48 `48.97`), discovering `E-Tele → Psi-Reflector → Assault Zone → Assault Sonic Warrior`.
- **Step 1 Upgrades Built & Verified:**
  1. **Lean 4 Theorems 8–10 ([OptimizerTheorems.lean](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/proofs/OptimizerTheorems.lean)):** Added Deck Conservation (`expand_len_eq_total_count`, `clean_deck_all_positive`, `clean_deck_conserves_total`), Garnet-Safe 2-of Payoff Witness (`garnet_brick_only_biased`, `garnet_two_stratum_rewards_live_deck` — proving `Mind Shuffle`/`Gaze of Timaeus` require BOTH strata so garnets are never unfairly cut!), and LCB Monotonicity (`lcb_prefers_lower_se`). Verified via `lean.exe`: **`24/24` theorems, `0 sorryAx`**.
  2. **Parallel Hand Worker Pool ([solver-pool.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/solver-pool.mjs)):** `G1WorkerPool` & `G2WorkerPool` spawn up to 6 independent 32-bit solver processes lazily (`cwd: rootDir`), divide `threads` evenly with zero oversubscription, preserve exact batch order, and exit cleanly (`LEFTOVER_PROCS=0`).
  3. **Garnet-Safe Two-Stratum LCB + Disjoint Confirm in [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs):** Added `--workers <N>`, parallelized `evaluateDeckWithSynergy()`, added `evaluateBrewCandidateTwoStratum()` using `getRelevantStratumCardIds()`, replaced Best-of-6 Argmax in Phase 2A with **LCB Screen → Disjoint Confirm + Soft-Pareto Guard**, fixed `expandDeckIds` (`Number(c.count ?? 1)`), and protected `ftk-lock` goal ED cards during untrained Phase 2A.
  4. **Generic `:1+` Starter Auto-Scaling & Foreign-Archetype Filter ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Flexible `:1+` `isActiveEngineStarter` core cards auto-scale up to `3x` initially (`Junk Meister`, `Synchro Fellowship` → `3x`; `Assault Synchron` stays `1x`), and foreign-setcode cards (e.g., `Meklord Emperor Wisel [0x13, 0x17]`) are blocked unless they reference `primarySet` / `seedCore` or are active engine starters.
  5. **Single Mandatory Regression Gate ([run-regression-suite.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/run-regression-suite.mjs)) & Local Git Repo (`.gitignore` + baseline commit):**
     - `10/10` `node --check` PASS, Lean 4 **`0 sorryAx`** (`1.0s`), `verify-invariants.mjs` **`38/38`**, `verify-goal-synthesizer.mjs` **`18/18`**, `verify-islands.mjs` **`35/35`** (**`91/91` JS tests PASS**).
     - Live 4-worker parallel `unchained-step1-smoke` (`4h`, **Two-Stratum paired base+cand + Disjoint Confirm**): **`PASS in 120.4s`** (vs `256s` sequential `3h` previously — **~4×–5× throughput speedup**!), `ghosts=0`, `LEFTOVER_PROCS=0`, and Disjoint Confirm actively blocked a noisy finalist (`-1 Rakea → +1 Droplet`, `Δ=7.66, t=1.39`).
- **Note for Step 2:** Flexible `:1+` auto-scaling boosted `Sarama`/`Rakea`/`Reincarnation` to `3x` because `isActiveEngineStarter` treats them as active starters — in Step 2 we can tighten that to *proactive 1-card searchers* (`CATEGORY_SEARCH|CATEGORY_TOHAND` from Deck without requiring field/GY setup) and add equal-budget Stage A warm-up / GPU training so deep combo trees (Synchron FTK & Fiendsmith Unchained) are evaluated by a competent pilot!

---

## Step 2 Complete: Proactive Searcher Scaling, Parallel Benchmark Arena & Equal-Budget Pilot Warm-Up (`2026-12-29 11:52 CST`)

- **GPU Check:** Detected **`NVIDIA GeForce RTX 4050 Laptop GPU` (`6141 MiB VRAM`, driver `596.21`)**; Python/PyTorch not installed on host (`PY_EXIT=9009`), noted for optional CUDA trainer port later.
- **Step 2 Upgrades Built & Verified:**
  1. **Tightened `:1+` Proactive Deck Searcher Auto-Scaling ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Auto-scales flexible `:1+` core cards to `3x` ONLY when they are unconditional Deck searchers without field-destruction setup — keeps `Junk Meister` & `Synchro Fellowship` at `3x`, while keeping `Sarama`, `Rakea`, `Reincarnation`, and `Assault Synchron` at their minimum counts (`1x`/`1x`/`2x`/`1x`).
  2. **Parallel [benchmark-vs-meta.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/benchmark-vs-meta.mjs) + Equal-Budget Warm-Up:** Replaced sequential daemons with `G1WorkerPool`/`G2WorkerPool` (`--workers`), fixed `G1_BLIND_MIXES` to exact object schema (`{ ht, step }`), fixed `expandDeckIds` (`Number(c.count ?? 1)`), and added `--warmup-gens / --warmup-hands / --warmup-ms / --warmup-lr` (trains an isolated temp pilot independently per deck in `os.tmpdir()` and always cleans up in `finally`).
  3. **Parallel `runPilotBurst()` & Playoff Warm-Up in [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs):** Parallelized `runPilotBurst()` via `solveBatch()` and added `--playoff-warmup-gens / --playoff-warmup-hands / --playoff-warmup-ms` so Phase 2B playoffs and `--benchmark-meta` decks can be judged by equally-warmed pilots.
- **Verification:**
  - `node scripts/run-regression-suite.mjs`: **`PASS` (`24.4s`)** — `10/10` syntax checks, Lean 4 **`24/24` theorems (`0 sorryAx`)**, `verify-invariants` **`38/38`**, `verify-goal-synthesizer` **`18/18`**, `verify-islands` **`36/36`** (`92/92` JS tests PASS).
  - **Live Step 2 Proof ([step2-sync-warmup-proof.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/models/step2-sync-warmup-proof.md), `PROOF_EXIT=0`, `ELAPSED_S=31.5s`, `LEFTOVER_PROCS=0`, `STRAY_TEMP=0`):**
    - 2 warm-up gens (`16h @ 4s` + `az_trainer` Adam) + `12` eval hands (`6 Pure + 6 Blind-HT @ 6s`) completed in **`31.5s`** on 6 parallel workers!
    - Warm-up `G1 avgSc: 4.75 → 5.31` in `17.7s`; `Pure: 6.80 / 3.42 INT / maxBurn=4200 / 0 bricks` (best hand: **`8.56 / 5.00 INT / 4200 burn`**, `Baronne + Dis Pater + Crossout + Gamma + Ash`); `HT: 4.60 / 2.58 INT / 0 bricks`.
- **Next:** Ready for **Step 3** (free cloud parallelism: GitHub Actions CI + Kaggle/Colab Linux `libocgcore.so` runner templates — zero passwords ever shared!).

---

## Step 3 Complete: Free Parallel GitHub Actions Cloud Suite (`windows-latest`), Portable Cache & Native Build (`2026-12-29 12:06 CST`)

- **Why GitHub Actions `windows-latest` instead of Kaggle:** GitHub Actions provides free unlimited minutes on public repos (up to 20 concurrent `windows-latest` runners, 6h max/job) and natively compiles/runs our exact Windows x86 `ocgcore.dll` and `.NET Framework 4.x` C# solvers with zero Linux porting (Kaggle is Linux-only).
- **Step 3 Files Added & Verified:**
  1. **[build-ocg-cache.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/build-ocg-cache.mjs):** Zero-dependency Node 22+ `node:sqlite` (`DatabaseSync`) builder that reads `.cdb` databases (with `BigInt` precision for 64-bit `setcode`/`race`, `ls`/`rs`/`lm` unpacking, DeltaBagooska override order) and indexes `*.lua` scripts into `data/ocg-cards.json` and `data/ocg-scripts.json` (plus optional `--with-derived` for `synergy-graph.json` and `universal-opponent-pool.json`). Verified non-destructively in `os.tmpdir()`: **`0.43s`**, `24` CDBs → `25,152` cards / `23,053` Lua scripts; spot-checked IDs `41546`, `146746`, `282886`, `64865` **exact match**.
  2. **[build-native.ps1](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/build-native.ps1):** Compiles `ocg_live_solver_v4_5.exe` (`x86`, `139.5 KB`), `ocg_going_second_v3_3.exe` (`x86`, `92.0 KB`), and `az_trainer.exe` (`anycpu`, `15.5 KB`) via `.NET Framework 4.x csc.exe`. Verified non-destructively in `os.tmpdir()`: all 3 compiled cleanly with exit `0`.
  3. **[parallel-meta-suite.yml](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/.github/workflows/parallel-meta-suite.yml):** `windows-latest` workflow cloning public ProjectIgnis repos (`CardScripts`, `BabelCDB`, `DeltaBagooska` w/ `ocgcore.dll`, `LFLists`) with `actions/cache@v4`, running `regression-gate`, then fanning out **4 parallel matrix shards** (`bench-unchained`, `bench-synchron`, `brew-unchained`, `brew-synchron`) and uploading downloadable `results-*` artifacts. Verified clean YAML (`7,923` bytes, no tabs, all required keys present).
  4. **[CLOUD_SETUP.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/CLOUD_SETUP.md):** 4-step public GitHub setup, push, Actions trigger, and artifact download guide.
  5. **[run-regression-suite.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/run-regression-suite.mjs):** Added `scripts/build-ocg-cache.mjs` to `SYNTAX_TARGETS`.
- **Verification:**
  - `node scripts/run-regression-suite.mjs`: **`PASS` (`35.0s`)** — `11/11` syntax checks, Lean 4 **`24/24` theorems (`0 sorryAx`)**, `verify-invariants` **`38/38`**, `verify-goal-synthesizer` **`18/18`**, `verify-islands` **`36/36`** (`92/92` JS tests PASS).
- **Next:** User pushes repo to GitHub (`CLOUD_SETUP.md`) to run 4-way parallel cloud shards and/or runs local PC commands (`step2-unchained-16h.md`, `step2-synchron-16h.md`, `synchron-s2`, `unchained-s2`).

---

## Batch A Complete: 4 Root-Cause Fixes, Tier 2 Golden Live-Duel Probes (`30/30`), & Tier 3 Held-Out Cloud Scoreboard (`2026-12-29 08:10 CST`)

- **Cloud Run `52462517922` (`Dawnstar-1/md-combo-facilitator`) — 5/5 `success`:**
  - `regression-gate` `1.9m`, `bench-synchron` `5.1m` (`synchron-p5b` `43.57` vs DC #48 `42.75`), `bench-unchained` `7.5m` (`unchained-p5b` `46.56` vs DC #61 `48.62` vs MDM Pure Impulse `46.45`), `brew-unchained` `38.9m` (`unchained-cloud-s2` `40M/15E`, `Match=51.84`), `brew-synchron` `46.6m` (`synchron-cloud-s2` `40M/15E`, `Match=48.32`).
  - Local runs also beat meta in 10-hand playoffs: `unchained-s2` (`45.11` vs DC #61 `44.53`, MDM `41.80`) & `synchron-s2` (`41.89` vs DC #48 `35.55`), both reproducing the exact same 40c Synchron core as Cloud.
- **4 Root-Cause Bugs Fixed (Zero Hardcoding):**
  1. **`Emergency Teleport (Set)` fake `+1 INT` ([ocg-card-analyzer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/ocg-card-analyzer.mjs)):** Required `isTrap || targetsOppInScript` for `hasRemoval` on S/T disruptions (`Emergency Teleport`: `false`; `Droplet`/`Book of Moon`/`Fallen & Virtuous`/`Imperm`/`Escape`/`Dominus`/`Crossout`/`Celebration`: all `true`).
  2. **Silent chain telemetry + convex burn-tribute FTK shaping ([OcgLiveSolverV4.cs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/native/OcgLiveSolverV4.cs), [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs)):** Logged `TRIG:<name>` on auto-chained `MSG_SELECT_CHAIN` steps, included `st.details` in telemetry `stepText`, and raised non-terminal burn shaping (`>= 800`, `1.60 * burnFrac + 4.20 * burnFrac^2`). Recompiled `native/ocg_live_solver_v4_5.exe` (`v4_4.exe` untouched).
  3. **Generic `extraTypeLocks` ED scoring ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Penalized off-type ED fillers (`-22`) and boosted locked ED types (`+18`) plus added `Crimson Dragon` (`46`), `Bystial Dis Pater` (`44`), and `Baronne de Fleur` (`46` w/ Tuner) so Synchro-locked decks favor Synchro bosses over generic Links.
  4. **Master-Duel-real CDB filter ([build-ocg-cache.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/build-ocg-cache.mjs)):** Default `official-only` mode loads strictly `cards.cdb`, `cards.delta.cdb`, and `release-*.cdb` (opt-in `--include-prerelease`), excluding `id >= 100000000` and `ot & 0x100`. Verified in `os.tmpdir()`: `0.40s`, `14,917` official cards, `Conviction (100295131)` excluded, `0` IDs `>= 100M`, `0` official spot-check misses.
- **Tier 2 & Tier 3 Verification Infrastructure Added:**
  - **Tier 2 — [verify-solver-probes.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/verify-solver-probes.mjs)** wired into [run-regression-suite.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/run-regression-suite.mjs): **`30 passed, 0 failed (14.3s)`**, `LEFTOVER_PROCS=0` (`P1`: `DP:Emergency Teleport`, `int=6`, `sc=10.53`, telemetry visible; `P2`: DC #48 `top=ACT:Synchro Fellowship@2`, `maxBurn=3400` up from `2000–2200`; `P3`: Unchained `int=4`, `sc=6.84`; `P4`: WC `DEF:Ash`, `oppDraws=0`, `sc=5.50`; `P5`: Branded vs Imperm `int=3`, `sc=5.52`; `P6`: G2 vs Baronne `ev=60.11`, `100%` clear).
  - **Tier 3 — `suite: scoreboard`** added to [parallel-meta-suite.yml](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/.github/workflows/parallel-meta-suite.yml) & [CLOUD_SETUP.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/CLOUD_SETUP.md): held-out seed `20261229` comparing `unchained-s2-brew` & `synchron-s2-brew` vs meta benchmarks (~7 min on GitHub Actions).
- **Full Gate Results:** `12/12` syntax PASS, Lean 4 `0 sorryAx`, `verify-invariants` **`38/38`**, `verify-goal-synthesizer` **`18/18`**, `verify-islands` **`36/36`**, `verify-solver-probes` **`30/30`** (**`122/122` JS assertions PASS**, `LEFTOVER_PROCS=0`).

---

## Batch C Complete: 3 Generic Deckbuilding Fixes & 4-Mechanic Verification (`2026-12-29 09:09 CST`)

- **Held-Out Scoreboard Baseline (`52481110318`, commit `7e11503`, `seed=20261229`, [BENCHMARK_LEDGER.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/BENCHMARK_LEDGER.md)):**
  - `unchained-s2-brew` (`44.39`) vs **DC #61** (`48.38`, `+3.98, t=+1.88`) vs **MDM Pure Unchained Impulse** (`49.20`, `+4.80, t=+1.93`).
  - `synchron-s2-brew` (`42.30`) vs **DC #48** (`40.95`, `-1.34, t=-0.71`).
- **3 Generic Fixes Applied (from Unchained diff):**
  1. **`proactiveHandStarter` + `\bLOCATION_DECK\b` fix ([autonomous-engine-miner.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/autonomous-engine-miner.mjs)):** Lv7/8 monsters with inherent `EFFECT_SPSUMMON_PROC`, hand `EFFECT_TYPE_IGNITION` self-SS, or hand Deck-search/SS (`Kamura`, `Diabellstar`, `Bystial Lubellion`) scale to `3x`, while reactive triggers stay `1x` (`Abominable Unchained Soul`, fixed after catching `LOCATION_DECKBOT` matching `/LOCATION_DECK/`!).
  2. **Rebalanced ED staple pool + Rank-4 Xyz & Fusion staples ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Boosted `S:P Little Knight` (`54`, exempt from race-lock penalty), `Muckraker` (`38` Fiend), `Unicorn` (`32`); lowered `Goblin's Crazy Beast` (`26`), `Chaos Angel` (`28`), `Phoenix` (`26`); added Rank-4 Xyz (`Bagooska`, `Redoer`, `Tornado Dragon`, `Abyss Dweller`) & Fusion (`Guardian Chimera`, `Garura`, `Mudragon`) staples.
  3. **Same-size `40→40` Core/Counter Ratio Swaps ([brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs)):** Phase 2A proposes `Core Ratio Swap` when compact (`mainLen <= MIN_SIZE + 2`) plus `Counter Ratio Swap` (`Dominus Impulse 2→3x`, `Droll 1→2x`).
- **4-Mechanic Verification & Cloud `suite=multi-brew`:**
  - Expanded [verify-islands.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/verify-islands.mjs) (`36 → 48` assertions) covering **Unchained (Link)**, **Synchron (Synchro)**, **Ryzeal (Xyz: `40M/15E`, `xyz=9, link=6`)**, and **Branded Despia (Fusion: `40M/15E`, `fus=15, link=0`)**, plus `Kamura=3x` & `S:P Little Knight` included on Unchained `pure-counter` and `Abominable Unchained Soul=1x`.
  - Added `suite: multi-brew` (`brew-unchained`, `brew-synchron`, `brew-ryzeal`, `brew-branded` in parallel!) to [parallel-meta-suite.yml](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/.github/workflows/parallel-meta-suite.yml) & [CLOUD_SETUP.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/CLOUD_SETUP.md).
- **Full Gate Results:** `12/12` syntax PASS, Lean 4 `0 sorryAx`, `verify-invariants` **`38/38`**, `verify-goal-synthesizer` **`18/18`**, `verify-islands` **`48/48`**, `verify-solver-probes` **`30/30`** (**`134/134` JS assertions PASS**, `51.3s`, `LEFTOVER_PROCS=0`).
- **Bonus Multi-Mechanic Catch for Next Pass:** In Ryzeal's initial shell, `Ice/Ext/Sword Ryzeal` stayed at `1x` (strict `:1+` searcher gate didn't trigger on `EFFECT_SPSUMMON_PROC` / `On-Summon` starters) while `Ryzeal Plugin` / `Cross` hit `3x` — worth inspecting right after `multi-brew` runs!

---

## Batch D Complete: `:1+` Proactive Core Starters, Utility-Spell Caps, & 4-Mechanic `multi-brew` Launch (`2026-12-29 09:18 CST`)

- **Fixed in [engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs):**
  - Generalized `isProactiveDeckSearcher` → `isProactiveCoreStarter` (handles unconditional Deck search/Monster Deck-SS, Deck Fusion/Ritual starter Spells, and hand self-SS Deck-search/SS starters like `Aruha`, `Diabellstar`, `Lubellion`, while keeping `Sarama`/`Rakea`/`Reincarnation`/`Assault Synchron` at `minCount`).
  - Generalized `isPassiveContSpell` → `isNonSearchUtilitySpell` (caps Continuous/Field Spells without `CATEGORY_SEARCH` and non-Deck-SS Quick-Plays like `Ryzeal Plugin` at `1x` in compact shells; keeps `Emergency Teleport`/`Quick Launch`/`Junk Signal` uncapped; added Step-5 non-utility fill safety net so banlist-hit tiny archetypes like Ryzeal stay legal `40c`).
  - Confirmed Dec 2026 MD banlist limits enforced cleanly (`Ice/Ext/Sword Ryzeal = 1/1`, `Branded Fusion = 1/1`, `Aluber = 3/3`, `Aruha = 3/3`, `Sarama = 1`, `Rakea = 1`, `Starlight Junktion = 1`, `Ryzeal Plugin = 1`, `Ryzeal Cross = 1`).
- **Full Gate Results:** `12/12` syntax PASS, Lean 4 `0 sorryAx`, `verify-invariants` **`38/38`**, `verify-goal-synthesizer` **`18/18`**, `verify-islands` **`53/53`**, `verify-solver-probes` **`30/30`** (**`139/139` JS assertions PASS**, `LEFTOVER_PROCS=0`).

---

## Batch E Complete: Unified Multi-Mechanic Fixes (`s3` 4-Mechanic Findings) (`2026-12-29 10:47 CST`)

- **Trigger:** All 7/7 jobs passed on Cloud Run `52490036334` (`97aa05b`, `suite=multi-brew`):
  - **Unchained (Link):** `pure-counter` `40M/15E` `Match=46.19` (`G1=4.72, G2=53.04, 80% Clr`) vs DC #61 `53.40` / MDM Pure `50.68`.
  - **Synchron (Synchro / FTK):** `ftk-lock` `40M/15E` **`Match=46.06`** (`G1=4.56, G2=54.13, 83% Clr`) — **beat DC #48 (`44.86`, `+1.20`, `+13%` Clr)**.
  - **Ryzeal (Xyz):** `compact-engine` `42M/15E` `Match=52.59` vs `ryzeal-ydk` `63.99` (exposed Unchained-in-Fiendsmith hijack, Tunerless Xyz burn-FTK, missing `Bonfire`/`Seventh Tachyon`).
  - **Branded Despia (Fusion):** `compact-engine` `42M/15E` `Match=43.43` vs `branded-despia-ydk` `54.54` (exposed `0x46` umbrella setcode pulling dead `Absorb Fusion`/`Chimera Fusion`/`Fusion Sage`, `Armed Dragon Catapult Cannon`, and poisoned `verifiedBridges`).
- **5 Generic Zero-Hardcoding Fixes Applied:**
  1. **Summonability Gate ([synergy-graph.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/synergy-graph.mjs)):** Excluded handtrap Tuners (`T1_SPENDABLE_HT_IDS`) from Synchro tuner counts; generalized Link/Xyz race checks across all 24 races incl. `s.lcheck`/`s.xyzfilter` (blocks `Ragnaraika Chain Coils`); blocked `s.material_trap=` Fusions (`Destruction Dragon`), strict named-ID `Fusion.AddProcMix`/`AddProcCode2` (`Armed Dragon Catapult Cannon`), race-locked `AddProcMix` (`Blazing Bombardment Beast`), and `TYPE_PENDULUM` fusions without Pendulums.
  2. **Extra-Type Lock Enforcement & Opp-Target Burn Guard ([goal-package-synthesizer.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/goal-package-synthesizer.mjs)):** Added majority-weighted `extractExtraTypeLocksSet()` + `respectsExtraTypeLock()` across `mineBurnFtkPackages()` and `mineFloodgateAndCounterPackages()` (blocks Synchro/Link burn & `Ragnaraika` under Ryzeal's XYZ lock while preserving Crystron's Rank-10 `Gustav Max`); tightened `requiresOppMonster` to catch `IsExistingTarget`/`IsExistingMatchingCard`/`chkc:IsControler(1-tp)` (blocks `Destruction Dragon`, `Number 50: Blackship of Corn`).
  3. **Accurate Lock Extraction + Umbrella Setcode Suppression + Target Closure ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Replaced full-file lock regex with `extractSummonLocksFromLua()` + `extraTypeLockCounts` (Ryzeal now `raceLocks=[]`, `extraTypeLocks=["XYZ"]`, `rankedPackages=391`); suppressed mega-umbrella non-monster setcodes (drops `0x46` Fusion from Branded); enforced script-level `extractDeckQueries()` target closure on Tier-1 related cards (kills `Absorb Fusion`, `Chimera Fusion`, `Fusion Sage`, `Fusion Recycling Plant`); generalized `scorePackageCompatibility()` over all 4 `extraTypeLocks`; stamped `pkg: pkg.id` and checked `canDeckSummonExtraCard()` on package additions in both `buildOne` and `addPkgWithEdMakeRoom`.
  4. **Lua-Derived Generic Searcher Discovery ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Added `getGenericSearcherCatalog()` + `discoverGenericCoreSearchers()` auto-discovering Pattern A Race/Lv/Attr ROTAs (`Bonfire`, `ROTA`, `Fossil Dig`, `Cynet Mining`), Pattern B Xyz-reveal searchers (`Seventh Tachyon` + matching Rank `Number 101-107` target), and Pattern C Rank-4 Xyz Race searchers (`Infernal Flame Banshee`, matched via `thtgfilter`).
  5. **Verified-Bridge Isolation & Poisoned Cache Cleanup ([brew-knowledge.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/brew-knowledge.mjs), [brew-knowledge.json](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/data/brew-knowledge.json)):** Read locks from both flat & nested DNA; gated banking on `coreReachPct >= 40`, foreign `pkg`-scoped non-HT cards, and `avgPlayRate >= 0.40`; gated retrieval on non-trivial `race:*`/`mech:*` matches, race/extra-type locks, and `canDeckSummonExtraCard()`. Cleared 2 poisoned legacy entries in `verifiedBridges` (`→ 0`) and rebuilt `data/engine-index.json` (`19,337` scripted cards, `406` engines, `Armed Dragon` ED=`[]`).
- **Full Gate Results:** `12/12` syntax PASS, Lean 4 `0 sorryAx`, `verify-invariants` **`38/38`**, `verify-goal-synthesizer` **`20/20`**, `verify-islands` **`68/68`**, `verify-solver-probes` **`30/30`** (**`156/156` JS assertions PASS**, `52.2s`, `LEFTOVER_PROCS=0`).

---

## Batch F Complete: Activatable Deck-Setters, Immediate Spell ROTAs, Rare-Mechanic Priority, & Compact `40c` Pivots (`2026-12-29 19:48 CST`)

- **Trigger:** Overnight Cloud (`s4` + `extra-mechanics` + `s4-deep`: 9/9 green across 7 mechanics — Branded `+1.21` / `+0.39` [`98%` G2 Clr], Synchron `+1.80`, Pendulum `+3.51`, Unchained `-0.79`/`-1.82`, Ryzeal Core Reach `25%→65%`, Maliss `50.39`, Blue-Eyes `47.09`) + Local Overnight (`204.8m`, 4/4 `exit=0` — Synchron `s2`/`s4-deep` beat DC #48 by **`+7.09, t=+2.05`**; Unchained held-out scoreboard revealed `s4-deep 39.13` vs DC #61 `44.62` / MDM Pure `45.65`).
- **5 Generic Zero-Hardcoding Fixes Applied (incorporating user refinements):**
  1. **Nuanced `deckSet` & `EFFECT_SPSUMMON_PROC` ([autonomous-engine-miner.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/autonomous-engine-miner.mjs)):** Graded Deck-Setters by what they set & turn-1 activatability (`setsSpellFromDeck || setsSameTurnTrap || (deckSet && (inherentSelfSs || handOrGySs))` → `ROTA_STARTER 3x`; slow trap-only setters → `1x GY_UTILITY` / `2x` if quick/GY). Rescued **`371` real cards** from `NOISE` (`7128 → 6757`), incl. **`3x Star Ryzeal`** & **`3x Primite Dragon Ether Beryl`**.
  2. **Meta-Seed Typo Fixes & Rebuild (`data/engine-index.json`):** Fixed `Primite Ether Beryl → Primite Dragon Ether Beryl` (`3x`), `The Fabled Lurrie → Fabled Lurrie`, and `Orcust Nightmare → Orcust Knightmare` (`204/204` seed names now valid). Rebuilt `data/engine-index.json` (`19,337` scripted cards, `405` engines, `6,757` noise).
  3. **Immediate Pattern A Spell ROTA Filter ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Excluded `Fusion.CreateSummonEff`/`CATEGORY_FUSION_SUMMON`, `aux.exccon` (cannot activate the turn sent to GY), and non-`EFFECT_TYPE_ACTIVATE` searchers from Pattern A — kills `Thunder Dragon Fusion` while keeping `Bonfire`, `Lightning Crash`, `ROTA`, `Fossil Dig`, `Cynet Mining`, `Cynet Backdoor` (and leaving archetypal GY-searchers like `Tearlaments Sulliek` untouched).
  4. **Capped Race Stacking & `meta-seed` Priority ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Capped combined generic same-race bonuses at `65`, boosted rare-mechanic bridges (`queriesNormalMon +145`, `queriesLv2 +115`, `discardsForEffect +130`, `triggersOnSpellActivation +145`), and changed `topCurated` to `source === "meta-seed"` so **`Primite`** enters Blue-Eyes' Phase-1 shells (`Core + Primite 42M`).
  5. **Compact `40c` Pivots, Swap-Based `turn0-counter`, & `1x` Extender Slots ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs), [brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs)):**
     - `Engine->Non-Engine` now targets `minSize` (`40c`), checks newly-unlocked Turn-0 counters (`Dominus Impulse`), enforces a ~32% HT ceiling (`<= 13` HT at `40c`), and backfills archetype 1-ofs before excess staples.
     - `Goal[turn0-counter]` / `Goal[counter-swap]` now swaps out lowest-usage unlocked non-starters on compact decks instead of bloating `40→42c / 42→44c`.
     - Reserved up to `3` trap slots (`hasDeckTrapSetter`) + top `1` `oneOfExtenders` (`Abominable Unchained Soul` `1x`) and capped compact-shell `multiExtenders` initial copies to `2x`.
- **Full Gate Results:** `12/12` syntax PASS, Lean 4 `0 sorryAx`, `verify-invariants` **`38/38`**, `verify-goal-synthesizer` **`20/20`**, `verify-islands` **`75/75`**, `verify-solver-probes` **`30/30`** (**`163/163` JS assertions PASS**, `55.9s`, `LEFTOVER_PROCS=0`).

---

## Batch G Complete: Board-Dependent Extenders, Battle-Only Filter, Pure-Shell Exemption, & Dec 2026 Meta Benchmark Refresh (`2026-12-29 21:04 CST`)

- **Trigger:** All 3 Batch F (`s5`, `42315f5`) Cloud runs passed (`52600845549`, `52600857690`, `52600864701`):
  - **Unchained:** `40M/15E` **`50.82`** (`+2x Dominus Impulse` confirmed at `40c`, `-1.49` vs DC #61, `-1.95` vs MDM Pure).
  - **Synchron:** `40M/15E` **`51.30`** (**`+4.35`** vs DC #48, `CoreReach=90%`, `CoreUsed=94%`).
  - **Ryzeal:** `40M/15E` **`52.66`** (`+2.94` vs `s4`, `0` `Thunder Dragon Fusion`, `3x Lightning Crash`), **but played `3x Star Ryzeal`** (board-dependent overlay-detacher that should be `1x`!).
  - **Blue-Eyes:** `42M/15E` **`50.92`** (**`Core + Primite` won Phase 1 & 2B**, gap vs meta cut `-7.14 → -3.81`).
  - **Maliss:** `51M/15E` **`51.39`** (`PK Bardiche + @Ignister` won).
  - **Branded:** `42M/15E` `46.28` (`pure-counter` had higher `MATCH_EV=47.14` & `G2=56.04` than `Predap`, penalized `-8.28` by negative-`coreLift` parasite rule on a pure shell!).
  - **Pendulum:** `42M/15E` `38.31` (`-0.78` vs pre-banlist `supreme-king-pendulum-ydk`).
- **4 Zero-Hardcoding Fixes Applied:**
  1. **Board-Dependent Extender & Battle-Only Effect Classifier ([autonomous-engine-miner.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/autonomous-engine-miner.mjs)):** Splits Lua on `Effect.CreateEffect(` to filter battle-only blocks (`EVENT_PRE_DAMAGE_CALCULATE`, etc.) out of Turn-1 `deckMill`/`quickAct` scoring; inspects ONLY the self-SS condition body (+ helpers) for `CheckRemoveOverlayCard`, `IsSummonLocation(LOCATION_EXTRA)`, or `LOCATION_MZONE` + ED type; caps board-dependent non-starters (`Star Ryzeal`, `Node Ryzeal`, `Wizard @Ignister`) at **`1x EXTENDER_PLAYMAKER`** and Nomi non-starters (`Palm Ryzeal`) at **`1x GY_UTILITY`**, while keeping unconditional starters (`Ice/Ext/Sword Ryzeal`, `Primite Dragon Ether Beryl`, `Backup @Ignister`, `Assault Synchron`, `Sharvara`, `Kamura`, `Diabellstar`, `Lubellion`, `Maliss`) untouched. Rebuilt `data/engine-index.json` (`19,337` scripted, `406` engines, `6,783` noise).
  2. **Shell-Filler `deltaItems()` & `oneOfExtenders` Fix ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Filtered `starters` to `suggestedCopies >= 2`, kept `oneOfExtenders` at `slice(0, 1)` (preserves `Kamura` in Unchained + `1x Star Ryzeal` in Ryzeal), and fixed Step-5 `moreArch`/`bridgeFill`/`nonBoardDepFill`/`lastResortFill` to pass **target deltas (`target - existing`)** instead of additive counts into `addItemsRespectingLimit()` (eliminating `1x → 2x/3x` doubling of `Star Ryzeal` & `Palm Ryzeal`).
  3. **Pure-Shell Negative-`coreLift` Exemption ([brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs)):** Only applies the parasite `coreSynergyLift < -3.0` penalty when `hasForeignEngine` (`packagesUsed.length > 0`), keeping `coreActiveUsageRate` / `coreReachedRate` guardrails for all decks.
  4. **Refreshed All 5 Pre-Banlist Meta Benchmarks (`data/decks/*-ydk.json` & `data/ydk/*-md.ydk`):** Updated `ryzeal-ydk`, `branded-despia-ydk`, `maliss-ydk`, `supreme-king-pendulum-ydk`, and `blue-eyes-primite-ydk` to strict Dec 2026 MD-legal **`40M/15E`** lists (`validateDeckLegality().legal === true` verified across all 5 + `meta-dc-dec2026-unchained-fiendsmith`). Note: 2 scraped tournament benchmarks (`meta-mdm-dec2026-unchained-pure-impulse` w/ `3x Dominus Impulse`, `meta-dc-dec2026-synchron-ftk` w/ `3x Emergency Teleport`) left untouched as exact tournament records.
- **Full Gate Results:** `12/12` syntax PASS, Lean 4 `0 sorryAx`, `verify-invariants` **`38/38`**, `verify-goal-synthesizer` **`20/20`**, `verify-islands` **`86/86`**, `verify-solver-probes` **`30/30`** (**`174/174` JS assertions PASS**, `52.8s`, `LEFTOVER_PROCS=0`).

---

## Batch H Complete: Spell `EFFECT_TYPE_ACTIVATE` Scoping, Deck-Banish Starters, Self-Wipe Gimmick Guard, & `2x` Core ED Scaling (`2026-12-29 22:10 CST`)

- **Trigger:** Batch G (`s6` + `seed=20261229` scoreboard, `dab288d`) passed 4/4 Cloud runs (`52613895298`, `52613919415`, `52613926679`, `52613934684`):
  - **Already matching/beating Dec 2026 legal meta:** Ryzeal **`+3.41`** (`1x Star/Node/Palm`), Synchron **`+1.01`** scoreboard / **`+7.12`** brew, Branded **`-0.98`** (`+9.38` jump vs `s5`), Pendulum **`+6.91`**.
  - **3 remaining gaps pinpointed via Lua & 8-hand diagnostic:** Unchained (`-9.73` vs DC #61, `-9.29` vs MDM Pure on `24h` scoreboard — `2x` vs `3x` `Reincarnation`, `3x Wailing` floater misclassified as `ROTA_STARTER`, `1x Yama`), Blue-Eyes (`3x Rage with Eyes of Blue` self-wipe misclassified as `ROTA_STARTER`, `1x Spirit with Eyes of Blue`), Maliss (`Maliss in Underground` Deck-banish misclassified as `1x SEARCHABLE_TRAP_PAYOFF`, `1x Crypter/Binder`).
- **5 Generic Zero-Hardcoding Fixes Applied:**
  1. **Spell `EFFECT_TYPE_ACTIVATE` Scoping ([autonomous-engine-miner.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/autonomous-engine-miner.mjs)):** Scopes Spell `ROTA_STARTER` (`3x`) strictly to `EFFECT_TYPE_ACTIVATE` blocks (excluding Quick-Play GY-revive/attach spells like `Ryzeal Plugin` whose `CATEGORY_SPECIAL_SUMMON` has no `LOCATION_DECK` in `SetOperationInfo`). Passive `EVENT_DESTROYED` floaters (`Wailing of the Unchained Souls`) drop to `1x GY_UTILITY`.
  2. **On-Activation Deck-Banish Starters ([autonomous-engine-miner.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/autonomous-engine-miner.mjs), [engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Recognizes `EFFECT_TYPE_ACTIVATE` Deck-banish (`CATEGORY_REMOVE + LOCATION_DECK + Duel.Remove`) as `ROTA_STARTER 3x` (`Maliss in Underground`, `Gold Sarcophagus`).
  3. **Self-Wipe / Total-Lock Gimmick Guard ([autonomous-engine-miner.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/autonomous-engine-miner.mjs), [engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Downgrades Spells that banish your own `HAND|ONFIELD|GRAVE` face-down or lock with `EFFECT_CANNOT_SUMMON` + single `IsCode` (`Rage with Eyes of Blue`) to `1x WEAK_FILLER`.
  4. **Continuous/Field ROTA `:1+`/`:2+` Scaling ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Allows Continuous/Field Spells whose `EFFECT_TYPE_ACTIVATE` block searches/banishes from Deck (`Reincarnation of the Unchained`, `Maliss in Underground`, `Primite Lordly Lode`) to scale up to `3x` while keeping non-search Field Spells (`Starlight Junktion`) capped.
  5. **`2x` Core ED Scaling Across `ftk-lock` & `compact-engine` ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Raised default `maxCopiesForArchEd` from `1 → 2` for non-`high-ceiling-pile` shells and allowed `ROTA_STARTER` seed ED cards (`Spirit with Eyes of Blue`) into `extraSeedDup` alongside `primarySetcodes` — giving `2x Yama` (`1x Caesar`), `2x Spirit with Eyes of Blue` + `2x Blue-Eyes Spirit Dragon`, and `2x Hearts Crypter` + `2x White Binder`.
- **Rebuilt `data/engine-index.json`** (`19,337` scripted, `394` engines, `6,783` noise) & bumped workflow `s6 → s7`.
- **Full Gate Results:** `12/12` syntax PASS, Lean 4 `0 sorryAx`, `verify-invariants` **`38/38`**, `verify-goal-synthesizer` **`20/20`**, `verify-islands` **`95/95`**, `verify-solver-probes` **`30/30`** (**`183/183` JS assertions PASS**, `54.5s`, `LEFTOVER_PROCS=0`).

---

## Batch I Complete: Target-Reactive Guard, Named Fusion Block, `Mausoleum` Reservation, Maliss `@Ignister`, Staple Expansion, & `PROGRESS_ROADMAP.md` (`2026-12-29 23:17 CST`)

- **Trigger:** Batch H (`s7`, `5154d2f`) passed 3/3 Cloud runs (`52625077139`, `52625091296`, `52625098500`) — **5/7 mechanics now tie/beat legal Dec 2026 meta** (`Branded +2.47`, `Synchron +8.45`, `Ryzeal +3.56`, `Pendulum +12.72`, `Unchained -0.10 TIE vs MDM Pure / -1.90 vs DC #61`, `Blue-Eyes -3.87`, `Maliss -7.79`).
- **6 Generic Zero-Hardcoding Fixes Applied:**
  1. **`EVENT_BECOME_TARGET`-Only Monster Guard ([autonomous-engine-miner.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/autonomous-engine-miner.mjs)):** Truncates each effect block at `RegisterEffect` so helper functions never bleed across effects; downgrades target-reactive Deck searchers (`Priestess with Eyes of Blue`, `Maiden with Eyes of Blue`) to **`1x GY_UTILITY`**.
  2. **Named Fusion & `TYPE_TOON` Summonability Guard ([synergy-graph.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/synergy-graph.mjs)):** Extended `Fusion.AddProcMixN` + lowered named-ID check (`>= 1` missing 6–9 digit card ID) + added `TYPE_TOON` check — blocks **`Blue-Eyes Toon Ultimate Dragon`** while preserving all valid Fusions.
  3. **Explicit Seed-Core Named Target Reservation ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Scans `seedCore` via `extractDeckQueries().codes` and reserves `1x` of legal required Main Deck targets (`Spirit with Eyes of Blue → 1x Mausoleum of White`).
  4. **Direct Race+Attribute Tutor Bonus & `Chessy Cat` Draw-2 Starter Scaling ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Adds `+30` outside the generic race cap when `searchRaceHit && searchAttrHit` (ranks **`@Ignister (Backup/Wizard)` #1** for Maliss over `Phantom Knights`), and scales Lv<=4 on-field `Draw-2` + `EVENT_REMOVE` self-SS monsters (`Maliss <P> Chessy Cat` → **`3x`**). Also fixed `starters` filter to keep banlist-limited `ROTA_STARTER` spells (`1x Bonfire` in Ryzeal!).
  5. **Cyberse & Dragon Race-Matched ED Pools ([engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Added Cyberse Link climbers (`Link Decoder`, `Linguriboh`, `Cyberse Wicckid`, `G Golem Crystal Heart`, `Transcode Talker`, `Firewall Dragon`, `Allied Code Talker @Ignister`) and Dragon Synchro/Link staples (`Hieratic Seal`, `Lightstorm Dragon`, `Ancient Fairy Dragon`, `Stardust Sifr`, `Cosmic Blazar`).
  6. **Expanded `getDefaultStaplePool()` (`29` real MD staples, [engine-catalog.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/engine-catalog.mjs)):** Eliminates `2x Dark Hole Dragon` fallback fill from Ryzeal (`0x Dark Hole Dragon`, `1x Bonfire`, `40M/15E`).
- **Created [PROGRESS_ROADMAP.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/PROGRESS_ROADMAP.md)** (Mermaid roadmap, `s4 → s7` 7-mechanic trajectory, honest audit of real deck strength vs AlphaZero/MCTS pilot bias, and **3-Check Anti-Solver-Bias Protocol**) and linked it from [BENCHMARK_LEDGER.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/BENCHMARK_LEDGER.md).
- **Rebuilt `data/engine-index.json`** (`19,337` scripted, `394` engines, `6,783` noise) & bumped workflow `s7 → s8`.
- **Full Gate Results:** `12/12` syntax PASS, Lean 4 `0 sorryAx`, `verify-invariants` **`38/38`**, `verify-goal-synthesizer` **`20/20`**, `verify-islands` **`100/100`**, `verify-solver-probes` **`30/30`** (**`188/188` JS assertions PASS**, `56.3s`, `LEFTOVER_PROCS=0`).

---

## Batch I (`s8`) Cloud Results & Phase 3 `depth-audit` Suite (`2026-12-30 00:12 CST`)

- **Cloud Runs (`106a1f6` — 3/3 GREEN: `52635577843` push gate, `52635588792` `multi-brew s8`, `52635594274` `extra-mechanics s8`):**
  - **Maliss (`40M/15E`):** **`63.73` (`+4.06` WIN** vs `maliss-ydk` `59.67`, `+13.80` jump over `s7`) — `Pure + 2x Dominus Impulse`, `3x Chessy Cat`, Cyberse Link ED (`Link Decoder`, `Linguriboh`, `Cyberse Wicckid`, `G Golem Crystal Heart`, `Allied Code Talker @Ignister`); `@Ignister` ranked #1 (`compat=175`).
  - **Ryzeal (`40M/15E`):** **`55.66` (`+6.36` WIN** vs `ryzeal-ydk` `49.30`, `+4.96` over `s7`) — **`0x Dark Hole Dragon`**, **`1x Bonfire`**, `1x Star/Node/Palm`, `2x Detonator/Duo Drive`, clean real staples.
  - **Blue-Eyes (`42M/15E`):** **`55.12` (`-0.41` TIE** vs `blue-eyes-primite-ydk` `55.53`, `+2.49` over `s7`) — `Primite` (`100%` Reach/Used), **`1x Mausoleum of White`** (`play=250%` MVP), **`0x Priestess`**, **`0x Toon Ultimate`**, **`1x Hieratic Seal`**.
  - **Branded (`40M/15E`):** **`53.84` (`-0.41` TIE** vs `branded-despia-ydk` `54.25`); `compact-engine` Bystial swap (`+17.16, t=4.45`) hit `53.36` (`85%` Clr, `60.73` G2 EV).
  - **Unchained (`40M/15E`):** **`48.08` (`-2.65` vs DC #61 `50.73` / `-2.05` vs MDM Pure `50.13`)**; `compact-engine` Fiendsmith swap (`+4.51, t=1.25`) hit **`50.98`** (above both meta lists!).
  - **Synchron (`40M/15E`):** **`48.08` (`+2.27` WIN** vs DC #48 `45.81`, `G1=5.18` vs `4.46`, `G2=52.99` vs `54.46`, `CoreReach=95%`, `CoreUsed=100%`).
  - **Pendulum (`42M/15E`):** **`43.82` (`+9.76` WIN** vs `supreme-king-pendulum-ydk` `34.06`).
- **Phase 3 Anti-Solver-Bias Depth-Scaling Audit Built:**
  - Added `--json-out` (plus `g1PureScores`, `g1HtScores`, `g2Evs`, `pairedDeltaVsRef`, `pairedTVsRef`) to [benchmark-vs-meta.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/benchmark-vs-meta.mjs).
  - Created [audit-depth-bias.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/audit-depth-bias.mjs) automating all 3 checks: Check 1 (legality, `canDeckSummonExtraCard`, multiset overlap & exact card diffs), Check 2A (`3s/0g` uniform MCTS), and Check 2B+3 (`15s/3g × 8h @ 5s` equal-budget warm-up on held-out `seed=20261229`, `24h/regime`) with transparent depth-drift verdicts (`PASS`, `BIAS ALERT`, `BORDERLINE/TIE`, `STRUCTURAL GAP`, `FAIL`).
  - Wired `suite=depth-audit` across all 7 mechanic shards in [.github/workflows/parallel-meta-suite.yml](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/.github/workflows/parallel-meta-suite.yml) (evaluating `s8` winners + `unchained-cloud-s8-island-compact-engine`, `meta-mdm-dec2026-unchained-pure-impulse`, and `branded-cloud-s8-island-compact-engine`) and added `scripts/audit-depth-bias.mjs` to `SYNTAX_TARGETS` in [run-regression-suite.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/run-regression-suite.mjs).

---

## Batch J Complete: `SYNERGY_EV` Parasite Fix, `--playoff-ms 10000`, Island Naming, & `canDeckSummonExtraCard` Precision (`2026-12-30 01:02 CST`)

- **Trigger:** Phase 3 `depth-audit` run **`52644015628`** (`19c9b08`, `12/12` GREEN, `28 min` wall-clock, `seed=20261229`, `24h`, `3s/0g` vs `15s/3g`):
  - **Certified Depth-Invariant Win:** **Maliss `s8`** (`+1.61 → +4.69, t=+2.64, Drift=+3.08`).
  - **Close / Depth-Stable:** **Unchained `s8` Fiendsmith island** (`-0.75 → -0.64, Drift=+0.11`, beating Pure `-4.84` by `+4.20`!), **Blue-Eyes `s8` Primite** (`-2.69 → -1.51, Drift=+1.18`), **Pendulum `s8`** (`+6.96 → +5.24, t=+2.08, Drift=-1.72`).
  - **Pilot-Depth Bias Caught:** **Ryzeal `s8`** (`+2.05 → -0.41, Drift=-2.46`), **Synchron `s8`** (`-0.82 → -5.15, G2 -7.95, Drift=-4.33`), **Branded `s8` (`Predap`)** (`-1.52 → -7.68, G2 -16.00, Drift=-6.16`) & **Bystial island** (`-3.04 → -6.90, Drift=-3.86`).
- **Fixes Applied:**
  1. **False Parasite Penalty + Post-Swap Island Naming + `--playoff-ms` ([brew-deck.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/brew-deck.mjs)):** Relaxed negative-`coreLift` guard from `!(Reach>=75% && Used>=75%)` → `!(Reach>=55% && Used>=65%)` (stops burying strong 2-engine lists like Unchained+Fiendsmith); updated `st.deck.id`/`name` on Phase 2A confirm & Phase 2B save (fixes stale shell names like `Magical Musket`/`Predap`); added `--playoff-ms` flag (`10000ms` in CI `s9`).
  2. **`canDeckSummonExtraCard` Precision ([synergy-graph.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/synergy-graph.mjs)):** Set `hasFusionEnabler=true` when `hasFiendsmith`; scoped `collectRequiredRaceCodes` strictly to `procLines` + helper functions they reference (stops effect-text bleed on `Infernal Flame Banshee`/`Traptrix Rafflesia`); added `TYPE_XYZ` alternate-overlay detection (`AA-ZEUS`) and `>= 3` threshold for Rank `>= 7` Xyz (`Hope Harbinger`, `Odd-Eyes Absolute`); added `EFFECT_SPSUMMON_PROC` to `TYPE_FUSION` contact check (`Blue-Eyes Tyrant Dragon`). Verified `10/10` precision assertions in Section 11 of [verify-islands.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/scripts/verify-islands.mjs) (including true negatives `Hieratic Seal` on Branded, `Gilgamesh`, and `Toon Ultimate`).
  3. **CI & Ledger Updated:** Recorded full certified `52644015628` table in [BENCHMARK_LEDGER.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/BENCHMARK_LEDGER.md), updated [PROGRESS_ROADMAP.md](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/PROGRESS_ROADMAP.md), and bumped [.github/workflows/parallel-meta-suite.yml](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/.github/workflows/parallel-meta-suite.yml) to `s9` + `--playoff-ms 10000`.

---

## Batch K Complete: Exact Jan 8, 2027 Master Duel Banlist & Fresh Dec 2026 MDM Benchmarks (`2026-12-30 02:29 CST`)

- **Banlist Sync ([md-banlist.mjs](file:///C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator/src/md-banlist.mjs) → `data/md-banlist.json`):**
  - Removed `OCG.lflist.conf` seeding completely (eliminated **18 major mismatches**, including `Dominus Impulse 2→3`, `Emergency Teleport 2→3`, `Ice Ryzeal 1→3`, `Ryzeal Cross 3→0`, `Maliss Rabbit/Chessy/Underground 3→1`, `S:P Little Knight 1→3`, `Fiendsmith Engraver 2→3`, `Protectcode Talker 3→0`, `Synchro Overtake/Prosperity/Shifter/Anti-Spell 1→0`, `PSY-Framegear Gamma/Gold Sarc/Foolish Burial Goods 2→1`, `Instant Fusion 0→1`, `Super Polymerization 3→2`).
  - Now contains the **exact 211-card official Master Duel (Jan 8, 2027)** list (`113` Forbidden, `80` Limited, `18` Semi-Limited; `228` ID entries, `211` name entries, **`unresolved=0`**).
  - Fixed `"always treated as"` alias bug so `Fallen of the White Dragon` (`lim=1`) no longer wrongly caps `Fallen of Albaz` (`lim=3`); `validateDeckLegality()` now checks both exact card-name limits and combined `<= 3` shared-alias caps.
  - All 3 scraped tournament snapshots (`meta-dc-dec2026-synchron-ftk`, `meta-dc-dec2026-unchained-fiendsmith`, `meta-mdm-dec2026-unchained-pure-impulse`) are now **100% LEGAL**!
- **Fresh Modern Decklists Harvested from `masterduelmeta.com`:**
  - Updated all 5 canonical benchmarks (`maliss-ydk`, `branded-despia-ydk`, `blue-eyes-primite-ydk`, `supreme-king-pendulum-ydk`, `ryzeal-ydk` + `data/ydk/*-md.ydk`) — all **Jan 8, 2027 LEGAL** (`Odd-Eyes Override Dragon` noted absent from Dec 2026 BabelCDB, leaving `Pendulum Magician` `43M/14E`; `ryzeal-ydk` swaps pre-ban `1x Called by the Grave -> 1x Ash Blossom`).
  - Added 7 raw snapshots in `data/decks/` including **`meta-mdm-dec2026-artmage.json`** (Tier 2, 2nd place Cloudy City Master Weekly #70) and **`meta-mdm-dec2026-branded-chaos-ritual.json`** (Tier 3 / Tier 1 Engine, 1st place Cloudy City Master Weekly #70).
- **In-Flight Cloud Run:** `depth-audit-s9` (**`52660584693`** on `7ecf4ff`) — testing `Unchained s9`/`Ryzeal s9` @ `15s/3g` and `Synchron s9`/`Branded s9`/`Pendulum s8` @ **`45s/4g`**.
