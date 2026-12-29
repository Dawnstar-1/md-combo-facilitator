# Brew-Zero Report: synchron-p5
- **Generated:** 2026-12-28T16:59:32.722Z
- **Banlist:** Master Duel (Dec 2026) | **Final Legality:** LEGAL
- **Synergy Mode:** `strict` | **Final Deck Size:** 51 Main / 15 Extra
- **Cross-Run Knowledge Update:** updated 192 DNA-scoped prior entries | verifiedBridge=BANKED | totalRuns=4 | banlistHash=ba2d8faa21
- **Immutable Core:** 3x Junk Synchron, 3x Junk Converter, 1x Synchron Carrier, 3x Assault Synchron, 1x Junk Speeder (ED)
- **Final Score:** `SYNERGY_EV=50.34` | `MATCH_EV=50.34` | Core Reach=56% | Core Used=60% | Core Lift=+11.99

## Discovered Yugipedia Related Cards & 2-Hop Cross-Engine Bridges
- **Tier-1 Related Main (37):** Jet Synchron, Stardust Synchron, Junk Meister, Starlight Junktion, Speedroid Wing Synchron, Junk Signal, Necro Synchron, Kewl Tune Synchro, Junk Armor, Synchro Overtake, Odd-Eyes Synchrogate, Synchro Fusionist, Maternal Junk, Synchro Fellowship
- **Tier-2 2-Hop Bridge Main (11):** Delta The Magnet Warrior, Symphonic Warrior Synthess, Alpha The Electromagnet Warrior, Stardust Illumination, Stardust Xiaolong, DoomZ Change, Photon Change, Galaxy-Eyes Photon Change Dragon, Bystial Magnamhut, Bystial Druiswurm, Fydraulis Harmonia
- (No multi-hop GY/series chains triggered)

## Phase 1: Island-Diverse Multi-Shell MCTS Tournament
| Rank | Island | Shell | Size | SYNERGY_EV | Match EV | Reach | Used | Lift | G1 Score | G2 EV | FTK% |
| :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | pure-counter | Core + Pure + Spell-Starter Shield (PSY-Framegear Gamma + PSY-Frame Driver) (40c) | 40M/15E | **39.36** | 37.11 | 56% | 75% | +4.97 | 3.63 | 43.96 | 0% |
| 2 | high-ceiling-pile | Core + Stardust + Phantom Beast | 50M/15E | **38.67** | 36.25 | 81% | 100% | +6.15 | 2.96 | 47.82 | 0% |
| 3 | compact-engine | Core + Phantom Beast (AUTO,compat=124) | 42M/15E | **37.62** | 34.53 | 69% | 79% | +10.59 | 2.99 | 44.13 | 0% |
| 4 | ftk-lock | Core + Burn FTK Suite (1x Catapult Warrior + 1x Dark Strike Fighter + 1x Scarlight Red Dragon Archfiend + 1x Salamangreat Pyro Phoenix) + Zero-NS 3-Hop (Emergency Teleport → Psi-Reflector → Duel Evolution - Assault Zone → Assault Sonic Warrior) (FTK 40c) | 40M/15E | **34.56** | 33.06 | 88% | 93% | -12.71 | 2.5 | 45.3 | 0% |
| 5 | ftk-lock | [Screened] Core + ED Floodgate (+1x Ragnaraika Chain Coils) (Lock 40c) | 40M/15E | **21.96** | 17.96 | 63% | 71% | +17.46 | 2.34 | 16.42 | 0% |
| 6 | compact-engine | [Screened] Core + Stardust (AUTO,compat=135) | 42M/15E | **13.47** | 19.63 | 38% | 43% | +13.99 | 2.7 | 16.77 | 0% |
| 7 | high-ceiling-pile | [Screened] Core + 3-Engine Bridge (auto-sc-a3+auto-sc-1b+auto-sc-1cb) | 58M/15E | **10.7** | 19.59 | 50% | 100% | -8.93 | 1.6 | 25.84 | 0% |
| 8 | pure-counter | [Screened] Core + Pure (40c) | 40M/15E | **5.27** | 18.13 | 25% | 29% | +9.92 | 2.32 | 16.92 | 0% |

## Phase 2B: Fair MAP-Elites Island Playoff
| Island | Size | SYNERGY_EV | Match EV | G1 Score | G2 EV | Clear% | FTK% |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| pure-counter | 41M/15E | **43.07** | 41.57 | 4.36 | 46.81 | 72% | 0% |
| high-ceiling-pile | 52M/15E | **46.34** | 46.34 | 4.44 | 55.69 | 75% | 0% |
| compact-engine | 51M/15E | **50.34** | 50.34 | 4.49 | 63.27 | 88% | 0% |

## Meta Benchmark Comparison
| Meta Benchmark | Size | Match EV | Winner Δ Match EV | G1 Score | G2 EV | Clear% | FTK% |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| DC Dec 2026 #48 Synchron FTK (`meta-dc-dec2026-synchron-ftk`) | 40M/15E | 55.32 | **-4.98** | 5.19 | 67.39 | 75% | 0% |

## Phase 2: Evolution Log
- Fair R1 [pure-counter]: ✅ PROMOTED **Related Add +1 Junkuriboh** (+9.8 → SYNERGY_EV=42.77, 41M/15E)
- Fair R1 [high-ceiling-pile]: ✅ PROMOTED **Tech Swap -1 Horn of the Phantom Beast -> +1 Effect Veiler** (+2.77 → SYNERGY_EV=43.97, 50M/15E)
- Fair R1 [compact-engine]: ✅ PROMOTED **ED Swap -1 Crystal Clear Wing Over Synchro Dragon -> +1 Clear Wing Synchro Dragon of the Four Heavenly Dragons** (+0.71 → SYNERGY_EV=38.99, 42M/15E)
- Fair R2 [pure-counter]: ✅ PROMOTED **Tech Swap -1 Kewl Tune Synchro -> +1 Triple Tactics Talent** (+0.74 → SYNERGY_EV=51.52, 41M/15E)
- Fair R2 [high-ceiling-pile]: ✅ PROMOTED **Mechanic Bridge +Nightmare Throne -> Sangan -> Salamangreat Almiraj (searches-atk<=1500)** (+2.18 → SYNERGY_EV=53.85, 52M/15E)
- Fair R2 [compact-engine]: ✅ PROMOTED **Cut Engine -Phantom Beast (-9M/+7 Fill -> 40c)** (+6.44 → SYNERGY_EV=56.88, 40M/15E)
- Fair R3 [pure-counter]: ✅ PROMOTED **Tech Swap -1 Meklord Emperor Wisel - Synchro Absorption -> +1 Forbidden Droplet** (+2.11 → SYNERGY_EV=38.22, 41M/15E)
- Fair R3 [high-ceiling-pile]: ✅ PROMOTED **Tech Swap -1 Sangan -> +1 Effect Veiler** (+5.7 → SYNERGY_EV=46.3, 52M/15E)
- Fair R3 [compact-engine]: ✅ PROMOTED **Add Engine +Stardust (+11M/+3E)** (+5.42 → SYNERGY_EV=44.78, 51M/15E)

## Card Impact Telemetry (MVPs & Low-Usage Slots)
- **MVPs:** Stardust Synchron (play=267%, n=8), Stardust Illumination (play=125%, n=5), Junk Signal (play=120%, n=6), Junk Synchron (play=117%, n=7), Synchro Fellowship (play=113%, n=9), Starlight Junktion (play=100%, n=6), Infinite Impermanence (play=100%, n=6), Junk Converter (play=100%, n=3)
- **Low-Usage Main Candidates:** Kewl Tune Synchro (play=0%, drawn=2), Effect Veiler (play=50%, drawn=4), Ash Blossom & Joyous Spring (play=50%, drawn=4), Stardust Trail (play=50%, drawn=4), Mulcharmy Fuwalos (play=57%, drawn=7), Ghost Ogre & Snow Rabbit (play=67%, drawn=6)
- **Unused Unlocked Extra:** I:P Masquerena, Baronne de Fleur, Underworld Goddess of the Closed World, Super Starslayer TY-PHON - Sky Crisis, Cross-Sheep, Stardust Sifr Divine Dragon

## Final Main Deck (51)
- 3x Junk Synchron
- 3x Junk Converter
- 1x Synchron Carrier
- 3x Assault Synchron
- 3x Starlight Junktion
- 3x Junk Signal
- 1x Kewl Tune Synchro
- 3x Synchro Fellowship
- 2x Jet Synchron
- 3x Ash Blossom & Joyous Spring
- 1x Maxx "C"
- 3x Infinite Impermanence
- 1x Crossout Designator
- 3x Mulcharmy Fuwalos
- 2x Droll & Lock Bird
- 2x Effect Veiler
- 2x Ghost Ogre & Snow Rabbit
- 1x Triple Tactics Talent
- 3x Stardust Synchron
- 3x Stardust Illumination
- 2x Stardust Trail
- 2x Stardust Xiaolong
- 1x Stardust Mirage

## Final Extra Deck (15)
- 1x Junk Speeder
- 2x Clear Wing Synchro Dragon of the Four Heavenly Dragons
- 1x Clear Wing Synchro Dragon
- 1x Accel Synchron
- 1x Junk Warrior Extreme
- 1x S:P Little Knight
- 1x I:P Masquerena
- 1x Baronne de Fleur
- 1x Underworld Goddess of the Closed World
- 1x Super Starslayer TY-PHON - Sky Crisis
- 1x Cross-Sheep
- 1x Stardust Sifr Divine Dragon
- 1x Stardust Dragon
- 1x Stardust Warrior
