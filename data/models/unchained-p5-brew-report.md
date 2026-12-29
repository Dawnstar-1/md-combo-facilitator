# Brew-Zero Report: unchained-p5
- **Generated:** 2026-12-28T16:40:25.341Z
- **Banlist:** Master Duel (Dec 2026) | **Final Legality:** LEGAL
- **Synergy Mode:** `strict` | **Final Deck Size:** 48 Main / 15 Extra
- **Cross-Run Knowledge Update:** updated 162 DNA-scoped prior entries | verifiedBridge=none | totalRuns=4 | banlistHash=ba2d8faa21
- **Immutable Core:** 2x Unchained Soul of Shyama, 1x Unchained Twins - Sarama, 1x Unchained Twins - Rakea, 1x Unchained Twins - Aruha, 2x Reincarnation of the Unchained, 1x Unchained Soul Lord of Yama (ED), 1x D/D/D Wave High King Caesar (ED)
- **Final Score:** `SYNERGY_EV=53.8` | `MATCH_EV=52.3` | Core Reach=94% | Core Used=91% | Core Lift=+1.67

## Discovered Yugipedia Related Cards & 2-Hop Cross-Engine Bridges
- **Tier-1 Related Main (11):** Unchained Ogre Shara, Wailing of the Unchained Souls, Unchained Ogre Shma, Unchained Soul of Sharvara, Abominable Unchained Soul, Abomination's Prison, Unchained Malevolent Magistrate Kamura, Unchained Soul of Disaster, Escape of the Unchained, Abominable Chamber of the Unchained, Unchained Syncretism
- **Tier-2 2-Hop Bridge Main (3):** Bystial Magnamhut, Bystial Druiswurm, Fydraulis Harmonia
- (No multi-hop GY/series chains triggered)

## Phase 1: Island-Diverse Multi-Shell MCTS Tournament
| Rank | Island | Shell | Size | SYNERGY_EV | Match EV | Reach | Used | Lift | G1 Score | G2 EV | FTK% |
| :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | ftk-lock | Core + ED Floodgate (+1x Knightmare Gryphon) (Lock/Bridge 40c) | 40M/15E | **45.29** | 45.29 | 81% | 92% | -13.75 | 4.4 | 53.91 | 0% |
| 2 | pure-counter | Core + Pure + Turn-0 Counter (+2x Dominus Impulse) (40c) | 40M/15E | **42.88** | 42.88 | 50% | 67% | -2.77 | 4.16 | 51.09 | 0% |
| 3 | high-ceiling-pile | Core + Magical Musket + Fiendsmith | 50M/15E | **42.55** | 42.55 | 75% | 64% | +6.73 | 3.82 | 53.26 | 0% |
| 4 | compact-engine | Core + Tour Guide / Cherubini (explore,compat=156) | 42M/15E | **36.98** | 40.85 | 69% | 73% | -5.58 | 3.64 | 51.37 | 0% |
| 5 | pure-counter | [Screened] Core + Pure (40c) | 40M/15E | **38.6** | 38.6 | 63% | 60% | +32.24 | 3.2 | 50.53 | 0% |
| 6 | high-ceiling-pile | [Screened] Core + 3-Engine Bridge (auto-sc-108+fiendsmith+yubel) | 58M/15E | **38.6** | 37.1 | 75% | 75% | -10.72 | 3.26 | 47.03 | 0% |
| 7 | compact-engine | [Screened] Core + Burning Abyss (AUTO,compat=175) | 42M/15E | **30.77** | 29.27 | 100% | 100% | +0 | 2.7 | 36.03 | 0% |
| 8 | compact-engine | [Screened] Core + Magical Musket (AUTO,compat=261,p=+3.51) | 42M/15E | **20.92** | 26.31 | 38% | 60% | -5.34 | 2.27 | 33.7 | 0% |

## Phase 2B: Fair MAP-Elites Island Playoff
| Island | Size | SYNERGY_EV | Match EV | G1 Score | G2 EV | Clear% | FTK% |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| ftk-lock | 40M/15E | **52.74** | 52.74 | 4.94 | 64.32 | 88% | 0% |
| pure-counter | 41M/15E | **53.78** | 53.78 | 5.43 | 62.32 | 88% | 0% |
| high-ceiling-pile | 48M/15E | **53.8** | 52.3 | 4.98 | 63.11 | 88% | 0% |

## Meta Benchmark Comparison
| Meta Benchmark | Size | Match EV | Winner Δ Match EV | G1 Score | G2 EV | Clear% | FTK% |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| DC Dec 2026 #61 Unchained Fiendsmith (`meta-dc-dec2026-unchained-fiendsmith`) | 40M/15E | 56.05 | **-3.75** | 5.8 | 63.76 | 84% | 0% |
| MDM Dec 2026 Pure Unchained Impulse (`meta-mdm-dec2026-unchained-pure-impulse`) | 40M/15E | 50.74 | **+1.56** | 5.01 | 59.73 | 75% | 0% |

## Phase 2: Evolution Log
- Fair R1 [ftk-lock]: ✅ PROMOTED **Tech Swap -1 Crossout Designator -> +1 Forbidden Droplet** (+2.55 → SYNERGY_EV=57.2, 40M/15E)
- Fair R1 [pure-counter]: ✅ PROMOTED **ED Swap -1 Unchained Abomination -> +1 Unchained Soul of Anguish** (+4.65 → SYNERGY_EV=56.79, 40M/15E)
- Fair R1 [high-ceiling-pile]: ✅ PROMOTED **ED Swap -1 Unchained Abomination -> +1 Unchained Soul of Anguish** (+1.77 → SYNERGY_EV=53.43, 50M/15E)
- Fair R2 [ftk-lock]: ✅ PROMOTED **ED Swap -1 Unchained Abomination -> +1 Unchained Enma Lord Yama** (+7.89 → SYNERGY_EV=60.87, 40M/15E)
- Fair R2 [pure-counter]: ✅ PROMOTED **Goal[floodgate] ED Floodgate (+1x Knightmare Gryphon)** (+2.7 → SYNERGY_EV=61.98, 40M/15E)
- Fair R2 [high-ceiling-pile]: ✅ PROMOTED **Compress to 42c (-8)** (+1.05 → SYNERGY_EV=58.26, 48M/15E)
- Fair R3 [ftk-lock]: ✅ PROMOTED **Tech Swap -1 Unchained Soul of Sharvara -> +1 Effect Veiler** (+13.1 → SYNERGY_EV=52.54, 40M/15E)
- Fair R3 [pure-counter]: ✅ PROMOTED **Bridge Add +1 Fydraulis Harmonia (hand-quick-bridge)** (+3.82 → SYNERGY_EV=53.55, 41M/15E)
- Fair R3 [high-ceiling-pile]: ✅ PROMOTED **Tangible Tech -1 Unchained Soul of Sharvara -> +1 Fydraulis Harmonia (staple-ht)** (+7.08 → SYNERGY_EV=50.84, 48M/15E)

## Card Impact Telemetry (MVPs & Low-Usage Slots)
- **MVPs:** Escape of the Unchained (play=600%, n=6), Abominable Chamber of the Unchained (play=400%, n=4), Lacrima the Crimson Tears (play=300%, n=6), Fiendsmith Engraver (play=240%, n=12), Abomination's Prison (play=117%, n=7), Infinite Impermanence (play=100%, n=6), Unchained Twins - Aruha (play=100%, n=5), Unchained Twins - Rakea (play=100%, n=3)
- **Low-Usage Main Candidates:** Magical Musketeer Caspar (play=20%, drawn=5), Crossout Designator (play=40%, drawn=5), Magical Musketeer Calamity (play=50%, drawn=4), Wailing of the Unchained Souls (play=50%, drawn=2), Droll & Lock Bird (play=50%, drawn=2), Ash Blossom & Joyous Spring (play=67%, drawn=6)
- **Unused Unlocked Extra:** Magical Musket Mastermind Caspar, Fiendsmith's Lacrima, Unchained Enma Lord Yama, A Bao A Qu, the Lightless Shadow

## Final Main Deck (48)
- 2x Unchained Soul of Shyama
- 1x Unchained Twins - Sarama
- 1x Unchained Twins - Rakea
- 1x Unchained Twins - Aruha
- 2x Reincarnation of the Unchained
- 3x Magical Musketeer Starfire
- 3x Magical Musketeer Caspar
- 1x Magical Musketeer Calamity
- 0x Magical Musket - Cross-Domination
- 0x Magical Musket - Last Stand
- 2x Fiendsmith Engraver
- 0x Fiendsmith's Sanct
- 1x Lacrima the Crimson Tears
- 3x Abomination's Prison
- 3x Unchained Ogre Shara
- 0x Escape of the Unchained
- 0x Abominable Chamber of the Unchained
- 3x Unchained Ogre Shma
- 2x Unchained Soul of Sharvara
- 0x Wailing of the Unchained Souls
- 3x Ash Blossom & Joyous Spring
- 1x Maxx "C"
- 3x Infinite Impermanence
- 1x Crossout Designator
- 3x Mulcharmy Fuwalos
- 1x Droll & Lock Bird
- 1x Effect Veiler
- 1x Fydraulis Harmonia

## Final Extra Deck (15)
- 1x Unchained Soul Lord of Yama
- 1x D/D/D Wave High King Caesar
- 1x Magical Musket Mastermind Caspar
- 1x Magical Musketeer Max
- 1x Fiendsmith's Requiem
- 1x Fiendsmith's Sequence
- 1x Fiendsmith's Lacrima
- 1x Aerial Eater
- 1x Moon of the Closed Heaven
- 1x Unchained Soul Rage Abominator
- 1x Unchained Soul of Rage
- 2x Unchained Soul of Anguish
- 1x Unchained Enma Lord Yama
- 1x A Bao A Qu, the Lightless Shadow
