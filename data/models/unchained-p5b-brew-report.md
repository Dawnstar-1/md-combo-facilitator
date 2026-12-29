# Brew-Zero Report: unchained-p5b
- **Generated:** 2026-12-29T09:07:05.700Z
- **Banlist:** Master Duel (Dec 2026) | **Final Legality:** LEGAL
- **Synergy Mode:** `strict` | **Final Deck Size:** 40 Main / 15 Extra
- **Cross-Run Knowledge Update:** updated 192 DNA-scoped prior entries | verifiedBridge=none | totalRuns=5 | banlistHash=ba2d8faa21
- **Immutable Core:** 2x Unchained Soul of Shyama, 1x Unchained Twins - Sarama, 1x Unchained Twins - Rakea, 1x Unchained Twins - Aruha, 2x Reincarnation of the Unchained, 1x Unchained Soul Lord of Yama (ED), 1x D/D/D Wave High King Caesar (ED)
- **Final Score:** `SYNERGY_EV=54.92` | `MATCH_EV=51.14` | Core Reach=81% | Core Used=100% | Core Lift=+15.17

## Discovered Yugipedia Related Cards & 2-Hop Cross-Engine Bridges
- **Tier-1 Related Main (11):** Unchained Ogre Shara, Wailing of the Unchained Souls, Unchained Ogre Shma, Unchained Soul of Sharvara, Abominable Unchained Soul, Abomination's Prison, Unchained Malevolent Magistrate Kamura, Unchained Soul of Disaster, Escape of the Unchained, Abominable Chamber of the Unchained, Unchained Syncretism
- **Tier-2 2-Hop Bridge Main (3):** Bystial Magnamhut, Bystial Druiswurm, Fydraulis Harmonia
- (No multi-hop GY/series chains triggered)

## Phase 1: Island-Diverse Multi-Shell MCTS Tournament
| Rank | Island | Shell | Size | SYNERGY_EV | Match EV | Reach | Used | Lift | G1 Score | G2 EV | FTK% |
| :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | high-ceiling-pile | Core + Magical Musket + Fiendsmith | 50M/15E | **47.89** | 44.75 | 75% | 82% | +10.93 | 4.01 | 56.07 | 0% |
| 2 | ftk-lock | Core + ED Floodgate (+1x Knightmare Gryphon) (Lock/Bridge 40c) | 40M/15E | **39.81** | 39.81 | 75% | 77% | -0.81 | 3.91 | 47.05 | 0% |
| 3 | compact-engine | Core + Tour Guide / Cherubini (explore,compat=156) | 42M/15E | **31.53** | 38.35 | 63% | 82% | -7.55 | 3.45 | 47.95 | 0% |
| 4 | pure-counter | Core + Pure (40c) | 40M/15E | **31.01** | 43.01 | 69% | 85% | -17.89 | 4.42 | 49.19 | 0% |
| 5 | compact-engine | [Screened] Core + Fiendsmith (compat=236,p=-2.52) | 42M/15E | **33.21** | 31.71 | 88% | 100% | +17.46 | 2.99 | 38.51 | 0% |
| 6 | compact-engine | [Screened] Core + Burning Abyss (AUTO,compat=175) | 42M/15E | **27.51** | 27.78 | 50% | 60% | -3.18 | 2.61 | 33.81 | 0% |
| 7 | pure-counter | [Screened] Core + Pure + Turn-0 Counter (+2x Dominus Impulse) (40c) | 40M/15E | **21.59** | 33.02 | 50% | 80% | -10.62 | 2.54 | 44.86 | 0% |
| 8 | compact-engine | [Screened] Core + Magical Musket (AUTO,compat=261,p=+3.51) | 42M/15E | **15.03** | 27.03 | 50% | 60% | -11.14 | 2.45 | 33.64 | 0% |

## Phase 2B: Fair MAP-Elites Island Playoff
| Island | Size | SYNERGY_EV | Match EV | G1 Score | G2 EV | Clear% | FTK% |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| high-ceiling-pile | 52M/15E | **50.47** | 48.97 | 4.73 | 58.51 | 88% | 0% |
| ftk-lock | 42M/15E | **52.24** | 50.32 | 4.99 | 59.06 | 88% | 0% |
| compact-engine | 41M/15E | **53.7** | 50.62 | 4.91 | 60.32 | 78% | 0% |
| pure-counter | 40M/15E | **54.92** | 51.14 | 5.12 | 59.6 | 88% | 0% |

## Meta Benchmark Comparison
| Meta Benchmark | Size | Match EV | Winner Δ Match EV | G1 Score | G2 EV | Clear% | FTK% |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| DC Dec 2026 #61 Unchained Fiendsmith (`meta-dc-dec2026-unchained-fiendsmith`) | 40M/15E | 48.12 | **+3.02** | 5.01 | 54.49 | 78% | 0% |
| MDM Dec 2026 Pure Unchained Impulse (`meta-mdm-dec2026-unchained-pure-impulse`) | 40M/15E | 47.02 | **+4.12** | 4.63 | 55.45 | 75% | 0% |

## Phase 2: Evolution Log
- Fair R1 [high-ceiling-pile]: ✅ PROMOTED **Mechanic Bridge +Full Moon Mirror -> Sangan -> Salamangreat Almiraj (searches-atk<=1500)** (+2.36 → SYNERGY_EV=48.01, 52M/15E)
- Fair R1 [ftk-lock]: ✅ PROMOTED **Tech Swap -1 Unchained Malevolent Magistrate Kamura -> +1 Forbidden Droplet** (+1.18 → SYNERGY_EV=52.18, 40M/15E)
- Fair R1 [compact-engine]: ✅ PROMOTED **Brick Trim -1 Unchained Soul of Sharvara (42->41c)** (+1.82 → SYNERGY_EV=50.1, 41M/15E)
- Fair R1 [pure-counter]: ✅ PROMOTED **Goal[floodgate] ED Floodgate (+1x Knightmare Gryphon)** (+3.57 → SYNERGY_EV=51.68, 40M/15E)
- Fair R2 [high-ceiling-pile]: ✅ PROMOTED **Tangible Tech -1 Sangan -> +1 Ghost Ogre & Snow Rabbit (staple-ht)** (+2.41 → SYNERGY_EV=51.55, 52M/15E)
- Fair R2 [ftk-lock]: ✅ PROMOTED **Goal[turn0-counter] Turn-0 Counter (+2x Dominus Impulse)** (+3.75 → SYNERGY_EV=52.31, 42M/15E)
- Fair R2 [compact-engine]: ✅ PROMOTED **Engine->Non-Engine: -Fiendsmith -> +4 Staples** (+4.15 → SYNERGY_EV=53.38, 41M/15E)
- Fair R2 [pure-counter]: ✅ PROMOTED **Related Swap -1 Unchained Soul of Disaster -> +1 Abominable Chamber of the Unchained** (+4.93 → SYNERGY_EV=58.03, 40M/15E)
- Fair R3 [high-ceiling-pile]: ✅ PROMOTED **ED Swap -1 Unchained Soul of Anguish -> +1 Unchained Soul Rage Abominator** (+1.79 → SYNERGY_EV=44.77, 52M/15E)
- Fair R3 [ftk-lock]: ✅ PROMOTED **Goal[floodgate] ED Floodgate (+1x Dark Highlander)** (+3.03 → SYNERGY_EV=49.27, 42M/15E)
- Fair R3 [compact-engine]: ✅ PROMOTED **Tech Swap -1 Crossout Designator -> +1 Ghost Ogre & Snow Rabbit** (+2.44 → SYNERGY_EV=50.03, 41M/15E)
- Fair R3 [pure-counter]: No mutation cleared +0.50 Synergy EV threshold.

## Card Impact Telemetry (MVPs & Low-Usage Slots)
- **MVPs:** Unchained Syncretism (play=400%, n=4), Escape of the Unchained (play=200%, n=2), Abominable Chamber of the Unchained (play=150%, n=6), Abominable Unchained Soul (play=125%, n=5), Abomination's Prison (play=117%, n=7), Unchained Twins - Aruha (play=100%, n=6), Unchained Ogre Shma (play=100%, n=5), Crossout Designator (play=100%, n=5)
- **Low-Usage Main Candidates:** Unchained Soul of Sharvara (play=0%, drawn=4), Unchained Ogre Shara (play=43%, drawn=7), Droll & Lock Bird (play=50%, drawn=4), Mulcharmy Fuwalos (play=60%, drawn=10), Infinite Impermanence (play=83%, drawn=6), Ash Blossom & Joyous Spring (play=86%, drawn=7)
- **Unused Unlocked Extra:** Unchained Enma Lord Yama, A Bao A Qu, the Lightless Shadow, Underworld Goddess of the Closed World, Goblin's Crazy Beast, Super Starslayer TY-PHON - Sky Crisis, Chaos Angel

## Final Main Deck (40)
- 2x Unchained Soul of Shyama
- 1x Unchained Twins - Sarama
- 1x Unchained Twins - Rakea
- 1x Unchained Twins - Aruha
- 2x Reincarnation of the Unchained
- 3x Abomination's Prison
- 3x Unchained Ogre Shara
- 1x Escape of the Unchained
- 2x Abominable Chamber of the Unchained
- 3x Unchained Ogre Shma
- 3x Unchained Soul of Sharvara
- 1x Wailing of the Unchained Souls
- 1x Abominable Unchained Soul
- 1x Unchained Malevolent Magistrate Kamura
- 1x Unchained Syncretism
- 3x Ash Blossom & Joyous Spring
- 1x Maxx "C"
- 3x Infinite Impermanence
- 1x Crossout Designator
- 3x Mulcharmy Fuwalos
- 2x Droll & Lock Bird
- 1x Effect Veiler

## Final Extra Deck (15)
- 1x Unchained Soul Lord of Yama
- 1x D/D/D Wave High King Caesar
- 2x Unchained Soul Rage Abominator
- 2x Unchained Soul of Rage
- 1x Unchained Soul of Anguish
- 1x Unchained Enma Lord Yama
- 1x Unchained Abomination
- 1x A Bao A Qu, the Lightless Shadow
- 1x Underworld Goddess of the Closed World
- 1x Goblin's Crazy Beast
- 1x Super Starslayer TY-PHON - Sky Crisis
- 1x Chaos Angel
- 1x Knightmare Gryphon
