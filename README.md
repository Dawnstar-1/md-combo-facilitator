# MD Combo Facilitator

Offline Master Duel **Hand Scanner**, **Always-on-Top Translucent Overlay**, **Shared-Prefix Branch Comparator**, and **Multi-Format Deck Importer/Exporter**.

## Quick Start
Double-click `start.bat`! It will:
1. Start the local Node.js backend (`http://127.0.0.1:3847`)
2. Launch the native always-on-top WPF Overlay (`native/overlay_app.exe`)
3. Open the full Web Dashboard in your browser

## Global Overlay Hotkeys (work while Master Duel is focused)
| Hotkey | Action |
|---|---|
| **`F8`** | Capture Master Duel screen, identify opening hand (~230ms offline), and show all combo options + interruptions + branch comparisons |
| **`F9`** | Show / Hide the overlay |
| **`F10`** | Toggle Click-Through mode (mouse clicks pass straight through the overlay to Master Duel) |

## Features
- **100% Offline Card-Art Hand Recognition (`native/hand_scanner.exe`)**: Downloads cropped artworks from YGOProDeck once for your active deck (`data/art-cache/`), then identifies 1–7 cards in your Master Duel hand in ~230ms with 1-click correction dropdowns.
- **Shared Initial Plays + Branching Comparison Tree (`src/combo-engine.mjs`)**: Automatically collapses shared opening steps across matching combo lines and builds a side-by-side **Handtrap Resilience & Interruptions Comparison Matrix** at the branch point.
- **Deck-Compatibility Check**: Flags combos that require cards not in your current 40+15 list (e.g., `Dracotail Phryxul` or `Albion the Sanctifire Dragon`).
- **Master Duel Deck Transfer (`src/deck-importer.mjs`)**:
  - Import from **Konami Neuron / TCG Card Database public URL** (Master Duel's *Linked Decklist* feature)
  - Import from **Master Duel Meta URL**, **`.ydk`**, **`ydke://`**, **Plain Text**, or **Deck Editor Screenshot**
  - Export to **JSON**, **CSV (every card name, passcode, type, level, attribute, race, archetype, tags)**, **`.ydk`**, or **`ydke://`**
