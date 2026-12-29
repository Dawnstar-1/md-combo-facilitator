# Brew-Zero Report: unchained-brew
- **Generated:** 2026-12-20T08:37:36.023Z
- **Banlist:** Master Duel (Dec 2026) | **Final Legality:** LEGAL
- **Synergy Mode:** `strict` | **Final Deck Size:** 42 Main / 15 Extra
- **Immutable Core:** 2x Unchained Soul of Shyama, 1x Unchained Twins - Sarama, 1x Unchained Twins - Rakea, 1x Unchained Twins - Aruha, 2x Reincarnation of the Unchained, 1x Unchained Soul Lord of Yama (ED), 1x D/D/D Wave High King Caesar (ED)
- **Final Score:** `SYNERGY_EV=47.97` | `MATCH_EV=43.97` | Core Reach=75% | Core Used=82% | Core Lift=+19.33

## Discovered Yugipedia Related Cards & 2-Hop Cross-Engine Bridges
- **Tier-1 Related Main (40):** Unchained Soul of Sharvara, Abominable Chamber of the Unchained, Wailing of the Unchained Souls, Unchained Ogre Shma, Escape of the Unchained, Unchained Syncretism, Unchained Soul of Disaster, Unchained Ogre Shara, Abominable Unchained Soul, Unchained Malevolent Magistrate Kamura, Abomination's Prison, D/D Gryphon, D/D Count Surveyor, D/D Savant Thomas
- **Tier-2 2-Hop Bridge Main (3):** Bystial Magnamhut, Bystial Druiswurm, Fydraulis Harmonia
- (No multi-hop GY/series chains triggered)

## Phase 1: Multi-Shell MCTS Tournament
| Rank | Shell | Size | SYNERGY_EV | Match EV | Reach | Used | Lift | G1 Score | G2 EV |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | Core + Fiendsmith (compat=70) | 42M/15E | **38.8** | 39.22 | 50% | 58% | +6.4 | 2.62 | 56.62 |
| 2 | Core + Millennium (compat=18) | 42M/15E | **37.69** | 34.77 | 56% | 73% | +9.47 | 3.19 | 42.97 |
| 3 | Core + Unchained (compat=154) | 42M/15E | **29.5** | 39.37 | 56% | 67% | -9.58 | 3.17 | 52.32 |
| 4 | [Screened] Core + Unchained + Bystial | 50M/15E | **29.88** | 29.88 | 63% | 83% | -2.61 | 3.15 | 33.5 |
| 5 | [Screened] Core + Horus (compat=20) | 42M/15E | **29.12** | 29.12 | 50% | 60% | +14.25 | 3.23 | 31.32 |
| 6 | [Screened] Core + Related (40c) | 40M/15E | **27.2** | 31.27 | 50% | 80% | -5.71 | 2.79 | 39.29 |
| 7 | [Screened] Core + Toy Box (compat=32) | 42M/15E | **26.1** | 26.1 | 63% | 60% | +9.53 | 3.04 | 26.87 |
| 8 | [Screened] Core + 3-Engine Bridge (unchained+bystial+fiendsmith) | 58M/15E | **25.89** | 33.89 | 88% | 83% | -8.33 | 4.12 | 33.45 |
| 9 | [Screened] Core + Light & Darkness Chaos Ritual (compat=60) | 42M/15E | **24.64** | 25.99 | 75% | 100% | -3.9 | 2.56 | 30.65 |
| 10 | [Screened] Core + Bystial (compat=80) | 42M/15E | **12.51** | 25.59 | 38% | 60% | -10.47 | 2.69 | 28.76 |

## Phase 2: Co-Evolution Log
- Cycle 1: ✅ PROMOTED BEST-OF-5 **Engine->Non-Engine: -Unchained -> +3 Staples** (+3.81 → SYNERGY_EV=46.25, CoreUsed=82%)
- Cycle 2: ✅ PROMOTED BEST-OF-5 **Tech Swap -1 Ash Blossom & Joyous Spring -> +1 Effect Veiler** (+1.58 → SYNERGY_EV=48.24, CoreUsed=91%)
- Cycle 3: Rejected Add Engine +Bystial (+4M/+1E) (-5.13)
- Cycle 3: Rejected Swap Engine -Unchained -> +Light & Darkness Chaos Ritual (-1.71)
- Cycle 3: Rejected Engine->Non-Engine: -Unchained -> +2 Staples (-3.05)
- Cycle 3: Rejected Cut Engine -Unchained (-2M/-0E) (-1.11)
- Cycle 3: Rejected ED Swap -1 Fiendsmith's Sequence -> +1 Chaos Angel (-0.7)
- Cycle 4: Rejected Add Engine +Light & Darkness Chaos Ritual (+8M/+0E) (-3.52)
- Cycle 4: Rejected Swap Engine -Fiendsmith -> +Light & Darkness Chaos Ritual (-13.77)
- Cycle 4: Rejected Engine->Non-Engine: -Fiendsmith -> +4 Staples (-8.56)
- Cycle 4: Rejected ED Swap -1 Fiendsmith's Lacrima -> +1 Underworld Goddess of the Closed World (-2.04)
- Cycle 4: Rejected Brick Trim -1 Ash Blossom & Joyous Spring (42->41c) (-3.65)
- Cycle 5: Rejected Add Engine +Light & Darkness Chaos Ritual (+8M/+0E) (-0.13)
- Cycle 5: Rejected Swap Engine -Unchained -> +Toy Box (-6.38)
- Cycle 5: Rejected Engine->Non-Engine: -Unchained -> +2 Staples (-4.23)
- Cycle 5: Rejected Cut Engine -Unchained (-2M/-0E) (-0.08)
- Cycle 5: Rejected ED Swap -1 Fiendsmith's Sequence -> +1 Chaos Angel (-0.86)

## Card Impact Telemetry (MVPs & Low-Usage Slots)
- **MVPs:** Fiendsmith Engraver (play=129%, n=9), Lacrima the Crimson Tears (play=120%, n=6), Wailing of the Unchained Souls (play=117%, n=7), Unchained Syncretism (play=100%, n=7), Abominable Chamber of the Unchained (play=100%, n=6), Infinite Impermanence (play=100%, n=6), Crossout Designator (play=100%, n=3), Unchained Soul of Sharvara (play=100%, n=2)
- **Low-Usage Main Candidates:** Ash Blossom & Joyous Spring (play=0%, drawn=3), Droll & Lock Bird (play=0%, drawn=3), Mulcharmy Fuwalos (play=33%, drawn=6), Fiendsmith's Sanct (play=50%, drawn=2), Unchained Soul of Disaster (play=50%, drawn=2), Unchained Ogre Shma (play=67%, drawn=6)
- **Unused Unlocked Extra:** Fiendsmith's Sequence, Fiendsmith's Lacrima, Unchained Soul Rage Abominator, Unchained Soul of Anguish, Unchained Enma Lord Yama, Unchained Abomination

## Final Main Deck (42)
- 2x Unchained Soul of Shyama
- 1x Unchained Twins - Sarama
- 1x Unchained Twins - Rakea
- 1x Unchained Twins - Aruha
- 2x Reincarnation of the Unchained
- 2x Fiendsmith Engraver
- 1x Fiendsmith's Sanct
- 1x Lacrima the Crimson Tears
- 1x Unchained Soul of Sharvara
- 3x Abominable Chamber of the Unchained
- 3x Wailing of the Unchained Souls
- 3x Unchained Ogre Shma
- 2x Escape of the Unchained
- 3x Unchained Syncretism
- 2x Unchained Soul of Disaster
- 2x Ash Blossom & Joyous Spring
- 1x Maxx "C"
- 3x Infinite Impermanence
- 1x Called by the Grave
- 1x Crossout Designator
- 3x Mulcharmy Fuwalos
- 2x Droll & Lock Bird
- 1x Effect Veiler

## Final Extra Deck (15)
- 1x Unchained Soul Lord of Yama
- 2x D/D/D Wave High King Caesar
- 1x Fiendsmith's Requiem
- 1x Fiendsmith's Sequence
- 1x Fiendsmith's Lacrima
- 1x Moon of the Closed Heaven
- 1x Unchained Soul Rage Abominator
- 1x Unchained Soul of Anguish
- 1x Unchained Enma Lord Yama
- 1x Unchained Abomination
- 1x D/D/D Abyss King Gilgamesh
- 1x S:P Little Knight
- 1x Muckraker From the Underworld
- 1x I:P Masquerena
