# Brew-Zero Report: synchron-p5b
- **Generated:** 2026-12-29T09:30:46.674Z
- **Banlist:** Master Duel (Dec 2026) | **Final Legality:** LEGAL
- **Synergy Mode:** `strict` | **Final Deck Size:** 42 Main / 15 Extra
- **Cross-Run Knowledge Update:** updated 240 DNA-scoped prior entries | verifiedBridge=none | totalRuns=5 | banlistHash=ba2d8faa21
- **Immutable Core:** 1x Junk Synchron, 1x Junk Meister, 1x Synchro Fellowship, 1x Assault Synchron, 1x Junk Speeder (ED)
- **Final Score:** `SYNERGY_EV=50.27` | `MATCH_EV=46.27` | Core Reach=81% | Core Used=100% | Core Lift=+17.43

## Discovered Yugipedia Related Cards & 2-Hop Cross-Engine Bridges
- **Tier-1 Related Main (39):** Jet Synchron, Junk Converter, Stardust Synchron, Starlight Junktion, Speedroid Wing Synchron, Junk Signal, Necro Synchron, Kewl Tune Synchro, Junk Armor, Synchro Overtake, Odd-Eyes Synchrogate, Synchro Fusionist, Maternal Junk, Synchron Carrier
- **Tier-2 2-Hop Bridge Main (6):** DoomZ Change, Photon Change, Galaxy-Eyes Photon Change Dragon, Bystial Magnamhut, Bystial Druiswurm, Fydraulis Harmonia
- (No multi-hop GY/series chains triggered)

## Phase 1: Island-Diverse Multi-Shell MCTS Tournament
| Rank | Island | Shell | Size | SYNERGY_EV | Match EV | Reach | Used | Lift | G1 Score | G2 EV | FTK% |
| :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | ftk-lock | Core + Burn FTK Suite (1x Catapult Warrior + 1x Dark Strike Fighter + 1x Scarlight Red Dragon Archfiend + 1x Vagnawa the Moon-Eating Dragon) + Zero-NS 3-Hop (Emergency Teleport → Psi-Reflector → Duel Evolution - Assault Zone → Assault Sonic Warrior) (FTK 40c) | 40M/15E | **41.48** | 39.98 | 94% | 100% | +11.42 | 4.55 | 42.04 | 0% |
| 2 | compact-engine | Core + Bystial (compat=76,p=-6.71) | 42M/15E | **40.26** | 40.26 | 75% | 82% | -0.32 | 4.37 | 44.1 | 0% |
| 3 | pure-counter | Core + Pure (40c) | 40M/15E | **39.38** | 37.48 | 69% | 82% | +2.64 | 3.95 | 42.04 | 0% |
| 4 | high-ceiling-pile | Core + Artmegia + Lightsworn | 50M/15E | **37.82** | 38.55 | 44% | 58% | +12.08 | 4.39 | 40.53 | 0% |
| 5 | ftk-lock | [Screened] Core + ED Floodgate (+1x Ragnaraika Chain Coils) (Lock 40c) | 40M/15E | **22.25** | 27.25 | 25% | 67% | +7.18 | 2.9 | 30.32 | 0% |
| 6 | pure-counter | [Screened] Core + Pure + Spell-Starter Shield (PSY-Framegear Gamma + PSY-Frame Driver) (40c) | 40M/15E | **21.29** | 23.16 | 38% | 67% | +13.11 | 2.68 | 23.98 | 0% |
| 7 | compact-engine | [Screened] Core + Artmegia (AUTO,compat=191) | 42M/15E | **20.42** | 25.42 | 25% | 67% | +6.78 | 3.76 | 19.52 | 0% |
| 8 | compact-engine | [Screened] Core + Lightsworn (explore,compat=170) | 42M/15E | **3.36** | 26.49 | 13% | 0% | -2.14 | 3.63 | 22.73 | 0% |

## Phase 2B: Fair MAP-Elites Island Playoff
| Island | Size | SYNERGY_EV | Match EV | G1 Score | G2 EV | Clear% | FTK% |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| ftk-lock | 42M/15E | **50.27** | 46.27 | 4.14 | 58.05 | 84% | 0% |
| compact-engine | 42M/15E | **39.38** | 41.26 | 4.51 | 44.94 | 63% | 0% |
| pure-counter | 47M/15E | **38.55** | 46.52 | 4.13 | 58.61 | 88% | 0% |
| high-ceiling-pile | 50M/15E | **38.3** | 40.18 | 4.83 | 40.11 | 50% | 0% |

## Meta Benchmark Comparison
| Meta Benchmark | Size | Match EV | Winner Δ Match EV | G1 Score | G2 EV | Clear% | FTK% |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| DC Dec 2026 #48 Synchron FTK (`meta-dc-dec2026-synchron-ftk`) | 40M/15E | 48.97 | **-2.7** | 5.02 | 56.12 | 75% | 0% |

## Phase 2: Evolution Log
- Fair R1 [ftk-lock]: ✅ PROMOTED **Goal[bridge] Zero-NS 3-Hop (Emergency Teleport → Psi-Reflector → Assault Sentinel → Assault Sonic Warrior)** (+4.12 → SYNERGY_EV=42.72, 42M/15E)
- Fair R1 [compact-engine]: ✅ PROMOTED **ED Swap -1 Crystal Clear Wing Synchro Dragon -> +1 Supreme King Z-ARC - Synchro Universe** (+6.09 → SYNERGY_EV=43.32, 42M/15E)
- Fair R1 [pure-counter]: ✅ PROMOTED **Goal[bridge] Zero-NS 3-Hop (Emergency Teleport → Psi-Reflector → Duel Evolution - Assault Zone → Assault Sonic Warrior)** (+9.11 → SYNERGY_EV=42.21, 46M/15E)
- Fair R1 [high-ceiling-pile]: ✅ PROMOTED **Goal[bridge] Zero-NS 3-Hop (Morphtronic Converter → Stardust Synchron → Stardust Illumination → Synchro Fellowship)** (+8.03 → SYNERGY_EV=27.36, 55M/15E)
- Fair R2 [ftk-lock]: ✅ PROMOTED **ED Swap -1 Crystal Clear Wing Synchro Dragon -> +1 Clear Wing Synchro Dragon** (+0.81 → SYNERGY_EV=49.66, 42M/15E)
- Fair R2 [compact-engine]: ✅ PROMOTED **Tech Swap -1 Meklord Emperor Wisel - Synchro Absorption -> +1 Forbidden Droplet** (+3.29 → SYNERGY_EV=47.39, 42M/15E)
- Fair R2 [pure-counter]: ✅ PROMOTED **ED Swap -1 Supreme King Z-ARC - Synchro Universe -> +1 Accel Synchron** (+3.4 → SYNERGY_EV=52.95, 46M/15E)
- Fair R2 [high-ceiling-pile]: ✅ PROMOTED **Swap Engine -Lightsworn -> +Borrel** (+10.25 → SYNERGY_EV=38.23, 50M/15E)
- Fair R3 [ftk-lock]: ✅ PROMOTED **ED Swap -1 Dark Strike Fighter -> +1 Clear Wing Synchro Dragon** (+1.04 → SYNERGY_EV=41.07, 42M/15E)
- Fair R3 [compact-engine]: ✅ PROMOTED **ED Swap -1 Underworld Goddess of the Closed World -> +1 Clear Wing Synchro Dragon** (+1.48 → SYNERGY_EV=38.47, 42M/15E)
- Fair R3 [pure-counter]: ✅ PROMOTED **Core Ratio +1 Junk Meister (1->2x)** (+3.68 → SYNERGY_EV=41.16, 47M/15E)
- Fair R3 [high-ceiling-pile]: ✅ PROMOTED **Tangible Tech -1 Kewl Tune Synchro -> +1 Beginning of Heaven and Earth (mills-core-race)** (+1.76 → SYNERGY_EV=40.06, 50M/15E)

## Card Impact Telemetry (MVPs & Low-Usage Slots)
- **MVPs:** Assault Synchron (play=800%, n=8), Stardust Synchron (play=167%, n=5), Junk Synchron (play=150%, n=6), Duel Evolution - Assault Zone (play=125%, n=5), Junk Signal (play=120%, n=6), Infinite Impermanence (play=100%, n=6), One-Way Synchro (play=100%, n=5), Jet Synchron (play=100%, n=5)
- **Low-Usage Main Candidates:** Meklord Emperor Wisel - Synchro Absorption (play=0%, drawn=1), Kewl Tune Synchro (play=0%, drawn=3), Assault Sentinel (play=33%, drawn=6), Maxx "C" (play=33%, drawn=3), Emergency Teleport (play=50%, drawn=4), Ash Blossom & Joyous Spring (play=50%, drawn=4)
- **Unused Unlocked Extra:** Catapult Warrior, Vagnawa the Moon-Eating Dragon, Satellite Warrior, Supreme King Z-ARC - Synchro Universe, Scrap Warrior, I:P Masquerena

## Final Main Deck (42)
- 1x Junk Synchron
- 1x Junk Meister
- 1x Synchro Fellowship
- 1x Assault Synchron
- 2x Emergency Teleport
- 1x Psi-Reflector
- 2x Duel Evolution - Assault Zone
- 1x Assault Sonic Warrior
- 3x Starlight Junktion
- 3x Junk Signal
- 1x Synchro Emergency
- 1x One-Way Synchro
- 1x Kewl Tune Synchro
- 3x Jet Synchron
- 3x Junk Converter
- 3x Stardust Synchron
- 1x Meklord Emperor Wisel - Synchro Absorption
- 3x Ash Blossom & Joyous Spring
- 1x Maxx "C"
- 3x Infinite Impermanence
- 1x Crossout Designator
- 3x Mulcharmy Fuwalos
- 2x Assault Sentinel

## Final Extra Deck (15)
- 1x Junk Speeder
- 1x Catapult Warrior
- 1x Scarlight Red Dragon Archfiend
- 1x Vagnawa the Moon-Eating Dragon
- 1x Satellite Warrior
- 1x Supreme King Z-ARC - Synchro Universe
- 1x Scrap Warrior
- 1x Accel Synchron
- 1x S:P Little Knight
- 1x I:P Masquerena
- 1x Herald of the Arc Light
- 1x Underworld Goddess of the Closed World
- 1x Super Starslayer TY-PHON - Sky Crisis
- 2x Clear Wing Synchro Dragon
