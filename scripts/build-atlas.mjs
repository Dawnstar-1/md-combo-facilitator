// Build & benchmark the Exhaustive Canonical Combo-Graph Policy Atlas for Dracotail Branded!
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildComboAtlas, saveAtlas, loadAtlas } from "../src/graph-builder.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data/decks/dracotail-branded.json"), "utf8"));
const playSet = JSON.parse(fs.readFileSync(path.join(ROOT, "data/plays/dracotail-branded.json"), "utf8"));
const artIndex = JSON.parse(fs.readFileSync(path.join(ROOT, "data/art-cache/index.json"), "utf8"));

// Seed all key 1-card, 2-card, and 3-card benchmark/website combo hands so 100% of them are exact root nodes!
const EXTRA_SEEDS = [
  // Tier 1 (1–2 card)
  ["Dracotail Mululu", "Effect Veiler"],
  ["Dracotail Lukias", "Effect Veiler"],
  ["Ketu Dracotail", "Effect Veiler"],
  ["Rahu Dracotail", "Effect Veiler"],
  ["Fallen of the White Dragon"],
  ["Fallen of the White Dragon", "Effect Veiler"],
  ["Branded Fusion"],
  ["Branded Fusion", "Effect Veiler"],
  ["Incredible Ecclesia, the Virtuous", "Effect Veiler"],
  ["Blazing Cartesia, the Virtuous", "Dracotail Mululu"],
  ["Blazing Cartesia, the Virtuous", "Dracotail Urgula"],
  ["Blazing Cartesia, the Virtuous", "Dracotail Pan"],
  ["Blazing Cartesia, the Virtuous", "Dracotail Lukias"],
  ["Blazing Cartesia, the Virtuous", "Dracotail Faimena", "Effect Veiler"],
  ["Albion the Shrouded Dragon", "Blazing Cartesia, the Virtuous", "Dracotail Mululu"],
  ["Albion the Shrouded Dragon", "Blazing Cartesia, the Virtuous", "Dracotail Urgula"],
  // Tier 2 (MDM Website Combos)
  ["Dracotail Lukias", "Dracotail Faimena", "Effect Veiler", "Ash Blossom & Joyous Spring"],
  ["Dracotail Lukias", "Dracotail Urgula", "Effect Veiler", "Ash Blossom & Joyous Spring"],
  ["Dracotail Lukias", "Ketu Dracotail", "Effect Veiler", "Ash Blossom & Joyous Spring"],
  ["Dracotail Lukias", "Dracotail Mululu", "Effect Veiler"],
  ["Dracotail Lukias", "Dracotail Pan", "Effect Veiler"],
  ["Fallen of the White Dragon", "Dracotail Mululu", "Effect Veiler"],
  ["Fallen of the White Dragon", "Dracotail Lukias", "Effect Veiler"],
  ["Fallen of the White Dragon", "Ketu Dracotail", "Effect Veiler"],
  ["Fallen of the White Dragon", "Dracotail Urgula", "Effect Veiler"],
  ["Fallen of the White Dragon", "Dracotail Pan", "Effect Veiler"],
  ["Fallen of the White Dragon", "Dracotail Faimena", "Effect Veiler"],
  ["Fallen of the White Dragon", "Blazing Cartesia, the Virtuous"],
  ["Fallen of the White Dragon", "Blazing Cartesia, the Virtuous", "Effect Veiler"],
  ["Incredible Ecclesia, the Virtuous", "Dracotail Faimena", "Effect Veiler"],
  ["Incredible Ecclesia, the Virtuous", "Dracotail Urgula", "Effect Veiler"],
  ["Incredible Ecclesia, the Virtuous", "Dracotail Mululu", "Effect Veiler"],
  ["Incredible Ecclesia, the Virtuous", "Dracotail Lukias", "Effect Veiler"],
  ["Incredible Ecclesia, the Virtuous", "Blazing Cartesia, the Virtuous"],
  ["Branded Fusion", "Dracotail Mululu", "Effect Veiler"],
  ["Branded Fusion", "Dracotail Lukias", "Effect Veiler"],
  ["Branded Fusion", "Dracotail Faimena", "Dracotail Urgula"],
  ["Rahu Dracotail", "Dracotail Lukias", "Effect Veiler"],
  ["Rahu Dracotail", "Dracotail Faimena", "Effect Veiler"],
  ["Rahu Dracotail", "Dracotail Mululu", "Effect Veiler"],
  // Tier 3 (Multi-starter / Live Solo Hands)
  ["Dracotail Lukias", "Dracotail Urgula", "Ketu Dracotail", "Ash Blossom & Joyous Spring", "Ash Blossom & Joyous Spring"],
  ["Fallen of the White Dragon", "Dracotail Faimena", "Dracotail Urgula", "Effect Veiler", "Ash Blossom & Joyous Spring"],
  ["Fallen of the White Dragon", "Dracotail Lukias", "Dracotail Mululu", "Effect Veiler", "Ash Blossom & Joyous Spring"],
  ["Fallen of the White Dragon", "Dracotail Faimena", "Dracotail Mululu", "Effect Veiler"],
  ["Ketu Dracotail", "Dracotail Faimena", "Dracotail Urgula", "Effect Veiler"],
  ["Ketu Dracotail", "Dracotail Mululu", "Effect Veiler"],
  ["Dracotail Faimena", "Dracotail Urgula", "Effect Veiler"],
  ["Dracotail Faimena", "Dracotail Mululu", "Effect Veiler"],
  ["Dracotail Faimena", "Dracotail Pan", "Effect Veiler"],
];

console.log("Compiling Canonical Combo-Graph & Handtrap-Equivalence Policy Atlas...");
const atlas = buildComboAtlas({
  deck,
  playSet,
  artIndex,
  maxRoots: 1100,
  maxDepth: 9,
  maxCleanNodes: 110000,
  maxTotalNodes: 210000,
  extraSeedHands: EXTRA_SEEDS,
});

const graphsDir = path.join(ROOT, "data", "graphs");
const saved = saveAtlas(graphsDir, atlas);

console.log("\n=== ATLAS BUILD COMPLETE ===");
console.log(JSON.stringify(saved.meta, null, 2));

const loaded = loadAtlas(graphsDir, deck.id);
console.log(`\nVerified cold load from ${saved.gzPath} in ${loaded.loadMs} ms (${loaded.byKey.size} O(1) indexed states).`);
