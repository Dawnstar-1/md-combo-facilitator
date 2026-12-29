# Brew-Zero Report: unchained-brew-v2
- **Generated:** 2026-12-20T13:16:52.498Z
- **Banlist:** Master Duel (Dec 2026) | **Final Legality:** LEGAL
- **Synergy Mode:** `strict` | **Final Deck Size:** 42 Main / 15 Extra
- **Cross-Run Knowledge Update:** updated 162 DNA-scoped prior entries | verifiedBridge=BANKED | totalRuns=1 | banlistHash=ac777071ec
- **Immutable Core:** 2x Unchained Soul of Shyama, 1x Unchained Twins - Sarama, 1x Unchained Twins - Rakea, 1x Unchained Twins - Aruha, 2x Reincarnation of the Unchained, 1x Unchained Soul Lord of Yama (ED), 1x D/D/D Wave High King Caesar (ED)
- **Final Score:** `SYNERGY_EV=49.42` | `MATCH_EV=45.42` | Core Reach=63% | Core Used=73% | Core Lift=+22.5

## Discovered Yugipedia Related Cards & 2-Hop Cross-Engine Bridges
- **Tier-1 Related Main (40):** Unchained Soul of Sharvara, Abominable Chamber of the Unchained, Wailing of the Unchained Souls, Unchained Ogre Shma, Escape of the Unchained, Unchained Syncretism, Unchained Soul of Disaster, Unchained Ogre Shara, Abominable Unchained Soul, Unchained Malevolent Magistrate Kamura, Abomination's Prison, D/D Gryphon, D/D Count Surveyor, D/D Savant Thomas
- **Tier-2 2-Hop Bridge Main (3):** Bystial Magnamhut, Bystial Druiswurm, Fydraulis Harmonia
- (No multi-hop GY/series chains triggered)

## Phase 1: Multi-Shell MCTS Tournament
| Rank | Shell | Size | SYNERGY_EV | Match EV | Reach | Used | Lift | G1 Score | G2 EV |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | Core + Fiendsmith (compat=70) | 42M/15E | **35.13** | 39.5 | 38% | 50% | +0.63 | 2.77 | 55.92 |
| 2 | Core + Millennium (explore,compat=18) | 42M/15E | **34.75** | 35.06 | 44% | 64% | +0.14 | 3.13 | 44.05 |
| 3 | Core + 3-Engine Bridge (unchained+bystial+fiendsmith) | 58M/15E | **6.05** | 38.5 | 81% | 91% | -24.63 | 2.78 | 53.82 |
| 4 | [Screened] Core + Unchained + Bystial | 50M/15E | **28.77** | 28.77 | 63% | 67% | +18.93 | 2.67 | 35.28 |
| 5 | [Screened] Core + Light & Darkness Chaos Ritual (compat=60) | 42M/15E | **28.34** | 26.3 | 75% | 100% | +3.6 | 2.31 | 33.36 |
| 6 | [Screened] Core + Horus (explore,compat=20) | 42M/15E | **26.29** | 26.29 | 50% | 60% | +14.32 | 2.48 | 31.91 |
| 7 | [Screened] Core + Related (40c) | 40M/15E | **22.07** | 28.95 | 38% | 40% | +22.88 | 2.32 | 38.57 |
| 8 | [Screened] Core + Bystial (compat=80) | 42M/15E | **21.66** | 23.53 | 38% | 60% | +3.69 | 2.13 | 29.31 |
| 9 | [Screened] Core + Toy Box (compat=32) | 42M/15E | **19.02** | 24.02 | 50% | 40% | +13.02 | 2.41 | 27.97 |
| 10 | [Screened] Core + Unchained (compat=154) | 42M/15E | **15.61** | 25.36 | 63% | 83% | -9.5 | 2.93 | 26.3 |

## Phase 2: Co-Evolution Log
- Cycle 1: Rejected Add Engine +Toy Box (+6M/+0E) (-3.99)
- Cycle 1: Rejected Swap Engine -Unchained -> +Toy Box (-13.2)
- Cycle 1: Rejected Engine->Non-Engine: -Unchained -> +3 Staples (-8.28)
- Cycle 1: Rejected ED Swap -1 Fiendsmith's Lacrima -> +1 Cross-Sheep (-5.16)
- Cycle 1: Rejected Tech Swap -1 Ash Blossom & Joyous Spring -> +1 Triple Tactics Talent (-5.8)
- Cycle 2: Rejected Add Engine +Bystial (+4M/+1E) (-2.63)
- Cycle 2: Rejected Swap Engine -Fiendsmith -> +Toy Box (-19.85)
- Cycle 2: Rejected Engine->Non-Engine: -Fiendsmith -> +4 Staples (-11.25)
- Cycle 2: Rejected ED Swap -1 Fiendsmith's Lacrima -> +1 I:P Masquerena (-0.29)
- Cycle 2: Rejected Tech Swap -1 Ash Blossom & Joyous Spring -> +1 Droll & Lock Bird (+0.38)
- Cycle 3: Rejected Add Engine +Bystial (+4M/+1E) (-6.59)
- Cycle 3: Rejected Swap Engine -Unchained -> +Light & Darkness Chaos Ritual (-7.06)
- Cycle 3: Rejected Engine->Non-Engine: -Unchained -> +3 Staples (-6.22)
- Cycle 3: Rejected ED Swap -1 Moon of the Closed Heaven -> +1 Chaos Angel (-4.2)
- Cycle 3: Rejected Tech Swap -1 Unchained Soul of Sharvara -> +1 Triple Tactics Talent (-2.89)
- Cycle 4: ✅ PROMOTED BEST-OF-5 **ED Swap -1 Moon of the Closed Heaven -> +1 Underworld Goddess of the Closed World** (+3.6 → SYNERGY_EV=46.98, CoreUsed=73%)
- Cycle 5: ✅ PROMOTED BEST-OF-5 **ED Swap -1 Unchained Soul Rage Abominator -> +1 Accesscode Talker** (+4.16 → SYNERGY_EV=49.42, CoreUsed=73%)

## Card Impact Telemetry (MVPs & Low-Usage Slots)
- **MVPs:** Fiendsmith's Sanct (play=150%, n=3), Unchained Syncretism (play=143%, n=10), Lacrima the Crimson Tears (play=117%, n=7), Fiendsmith Engraver (play=114%, n=8), Abominable Chamber of the Unchained (play=100%, n=6), Infinite Impermanence (play=100%, n=6), Escape of the Unchained (play=100%, n=3), Wailing of the Unchained Souls (play=83%, n=5)
- **Low-Usage Main Candidates:** Unchained Soul of Sharvara (play=20%, drawn=5), Ash Blossom & Joyous Spring (play=25%, drawn=4), Mulcharmy Fuwalos (play=40%, drawn=5), Unchained Ogre Shma (play=50%, drawn=6), Unchained Soul of Disaster (play=50%, drawn=2), Crossout Designator (play=67%, drawn=3)
- **Unused Unlocked Extra:** Fiendsmith's Lacrima, Unchained Enma Lord Yama, Unchained Abomination, D/D/D Abyss King Gilgamesh, S:P Little Knight

## Final Main Deck (42)
- 2x Unchained Soul of Shyama
- 1x Unchained Twins - Sarama
- 1x Unchained Twins - Rakea
- 1x Unchained Twins - Aruha
- 2x Reincarnation of the Unchained
- 2x Fiendsmith Engraver
- 1x Fiendsmith's Sanct
- 1x Lacrima the Crimson Tears
- 3x Unchained Soul of Sharvara
- 3x Abominable Chamber of the Unchained
- 3x Wailing of the Unchained Souls
- 3x Unchained Ogre Shma
- 3x Escape of the Unchained
- 3x Unchained Syncretism
- 2x Unchained Soul of Disaster
- 3x Ash Blossom & Joyous Spring
- 1x Maxx "C"
- 3x Infinite Impermanence
- 1x Crossout Designator
- 3x Mulcharmy Fuwalos

## Final Extra Deck (15)
- 1x Unchained Soul Lord of Yama
- 2x D/D/D Wave High King Caesar
- 1x Fiendsmith's Requiem
- 1x Fiendsmith's Sequence
- 1x Fiendsmith's Lacrima
- 1x Unchained Soul of Rage
- 1x Unchained Soul of Anguish
- 1x Unchained Enma Lord Yama
- 1x Unchained Abomination
- 1x D/D/D Abyss King Gilgamesh
- 1x S:P Little Knight
- 1x Muckraker From the Underworld
- 1x Underworld Goddess of the Closed World
- 1x Accesscode Talker
