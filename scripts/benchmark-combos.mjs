// Scientific Combo Calibration Benchmark Suite (Tier 1 Basic -> Tier 2 Intermediate -> Tier 3 Complex)
// Evaluates whether the mathematical Adversarial Expectiminimax Solver reproduces human-proven
// Master Duel Meta combos from first principles, and highlights gaps or genuine improvements!

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDeckMeta, createInitialState, applyUnit, planNextOptions, scoreBoard } from "../src/state-planner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data/decks/dracotail-branded.json"), "utf8"));
const playSet = JSON.parse(fs.readFileSync(path.join(ROOT, "data/plays/dracotail-branded.json"), "utf8"));
const artIndex = JSON.parse(fs.readFileSync(path.join(ROOT, "data/art-cache/index.json"), "utf8"));
const deckMeta = buildDeckMeta(deck);

const BENCHMARKS = [
  // ── TIER 1: BASIC PROVEN 1–2 CARD COMBOS ──
  {
    tier: 1,
    id: "T1_mululu_monster",
    name: "Mululu + Any Monster",
    hand: ["Dracotail Mululu", "Effect Veiler"],
    provenSummary: "NS Mululu -> Arthalion (return Mululu, set Rahu) -> Rahu (Mululu + Urgula Deck) -> Gulamel + Flame (2 INT, 2 SS, 0 searches)",
    expectedEndCards: ["Dracotail Gulamel", "Dracotail Flame"],
    expectedMinInt: 2,
  },
  {
    tier: 1,
    id: "T1_lukias_monster",
    name: "Lukias + Any Monster",
    hand: ["Dracotail Lukias", "Effect Veiler"],
    provenSummary: "NS Lukias -> Faimena -> Arthalion (return Faimena, set Rahu) -> Rahu (Faimena + Urgula) -> Gulamel + 2 Traps + Faimena (4 INT, 2 SS)",
    expectedEndCards: ["Dracotail Gulamel", "Dracotail Flame", "Dracotail Horn", "Dracotail Faimena"],
    expectedMinInt: 4,
  },
  {
    tier: 1,
    id: "T1_rahu_monster",
    name: "Rahu + Any Monster",
    hand: ["Rahu Dracotail", "Effect Veiler"],
    provenSummary: "Rahu (Monster + Faimena Deck) -> Arthalion (return Faimena, set Ketu) -> Ketu -> Lukias -> Urgula -> Faimena -> Gulamel + 2 Traps + Faimena (4 INT, 2 SS)",
    expectedEndCards: ["Dracotail Gulamel", "Dracotail Flame", "Dracotail Horn", "Dracotail Faimena"],
    expectedMinInt: 4,
  },
  {
    tier: 1,
    id: "T1_walbaz_1cc",
    name: "Fallen of the White Dragon (1cc)",
    hand: ["Fallen of the White Dragon"],
    provenSummary: "SS Walbaz (send Dogma/Albion) -> Ecclesia -> Ecclesia & Dark Dragon -> Cartesia -> EP Fallen & Virtuous (2-3 INT)",
    expectedEndCards: ["The Fallen & The Virtuous"],
    expectedMinInt: 2,
  },
  {
    tier: 1,
    id: "T1_bf_1cc",
    name: "Branded Fusion (1cc, Dawnstar Extra Deck)",
    hand: ["Branded Fusion", "Effect Veiler"],
    provenSummary: "Branded Fusion -> Lubellion/Albion -> Mirrorjade (2 INT + EP follow-up, 2 SS)",
    expectedEndCards: ["Mirrorjade the Iceblade Dragon"],
    expectedMinInt: 2,
  },

  // ── TIER 2: INTERMEDIATE PROVEN 2-CARD COMBOS ──
  {
    tier: 2,
    id: "T2_lukias_faimena",
    name: "Lukias + Faimena (+ handtrap fodder)",
    hand: ["Dracotail Lukias", "Dracotail Faimena", "Droll & Lock Bird", "Mulcharmy Fuwalos", "Bystial Magnamhut"],
    provenSummary: "Lukias -> Urgula -> Faimena -> Secreterion (set Ketu+Rahu) -> Ketu Pan -> Secreterion SS Urgula -> Link S:P/Verte -> Urgula add Faimena -> Rahu Arthalion + 3 Traps (5-6 INT)",
    expectedEndCards: ["Dracotail Flame", "Dracotail Horn", "Dracotail Sting", "Dracotail Faimena"],
    expectedMinInt: 5,
  },
  {
    tier: 2,
    id: "T2_walbaz_mululu",
    name: "Walbaz (SS) + Mululu",
    hand: ["Fallen of the White Dragon", "Dracotail Mululu", "Effect Veiler"],
    provenSummary: "SS Walbaz (Albion) -> Ecclesia -> Cartesia -> Secreterion (set Ketu) -> Secreterion SS Mululu -> Ketu Lukias -> Faimena -> Mululu fuse Arthalion (6 INT)",
    expectedEndCards: ["Secreterion Dragon", "The Fallen & The Virtuous", "Dracotail Flame"],
    expectedMinInt: 5,
  },
  {
    tier: 2,
    id: "T2_walbaz_lukias",
    name: "Walbaz (SS) + Lukias",
    hand: ["Fallen of the White Dragon", "Dracotail Lukias", "Effect Veiler"],
    provenSummary: "SS Walbaz (Albion) -> Ecclesia -> Cartesia -> NS Lukias -> Urgula -> Cartesia fuse Secreterion (Rahu+Flame) -> Urgula add Lukias -> Rahu Arthalion (Sting) -> Secreterion SS Mululu (7 INT)",
    expectedEndCards: ["Secreterion Dragon", "The Fallen & The Virtuous", "Ecclesia and the Dark Dragon"],
    expectedMinInt: 6,
  },

  // ── TIER 3: COMPLEX MULTI-STARTER HANDS ──
  {
    tier: 3,
    id: "T3_lukias_urgula_ketu",
    name: "Lukias + Urgula + Ketu (Live Solo Hand)",
    hand: ["Maxx \"C\"", "Dracotail Lukias", "Dracotail Urgula", "Nibiru, the Primal Being", "Ketu Dracotail"],
    provenSummary: "Compare Ketu-first (baits Ash, shields Lukias vs Imperm) vs NS Lukias-first under REAL MDM usage rates",
    expectedEndCards: ["Dracotail Faimena", "Dracotail Flame"],
    expectedMinInt: 5,
  },
  {
    tier: 3,
    id: "T3_walbaz_faimena_urgula",
    name: "Walbaz + Faimena + Urgula + Monster (4-card God Hand)",
    hand: ["Fallen of the White Dragon", "Dracotail Faimena", "Dracotail Urgula", "Ash Blossom & Joyous Spring", "Effect Veiler"],
    provenSummary: "Cyden God Hand: Faimena Arthalion -> Ketu Lukias -> Verte -> Walbaz -> Cartesia Secreterion -> Mirrorjade (7 INT)",
    expectedEndCards: ["The Fallen & The Virtuous", "Dracotail Flame"],
    expectedMinInt: 6,
  },
];

function simulateOptimalPlaythrough(hand) {
  let state = createInitialState(hand, deck);
  const steps = [];
  let firstPlan = null;

  for (let i = 0; i < 10; i++) {
    const plan = planNextOptions(state, playSet, deckMeta, artIndex);
    if (i === 0) firstPlan = plan;
    if (!plan.options || plan.options.length === 0) break;
    const top = plan.options[0];
    const unit = playSet.units.find((u) => u.id === top.unitId);
    if (!unit) break;
    steps.push({ label: top.label, ev: top.metaEV, zeroHt: top.zeroHtInt, oneHt: top.oneHtAvgInt, choke: top.worstChokepoint });
    state = applyUnit(state, unit, deckMeta);
  }

  const finalBoard = scoreBoard(state, playSet, deckMeta, artIndex);
  return { firstPlan, steps, finalBoard, finalState: state };
}

let passed = 0;
for (const b of BENCHMARKS) {
  const t0 = Date.now();
  const res = simulateOptimalPlaythrough(b.hand);
  const ms = Date.now() - t0;

  const endNames = new Set([
    ...res.finalBoard.items.map((x) => x.name),
    ...res.finalState.field,
    ...res.finalState.st.map((s) => s.replace(/\s*\(Set\)$/i, "")),
    ...res.finalState.hand,
  ]);
  const missingExpected = b.expectedEndCards.filter((c) => !endNames.has(c));
  const ok = res.finalBoard.intCount >= b.expectedMinInt && missingExpected.length === 0;
  if (ok) passed++;

  const top1 = res.firstPlan?.options?.[0];
  const top2 = res.firstPlan?.options?.[1];
  console.log(`\n[TIER ${b.tier}] ${ok ? "PASS" : "GAP "} :: ${b.name} (${ms}ms)`);
  console.log(`  Proven: ${b.provenSummary}`);
  console.log(`  Model : ${res.steps.map((s) => s.label).join(" -> ") || "(no moves)"}`);
  console.log(
    `  Result: ${res.finalBoard.intCount} INT (score=${res.finalBoard.score}, SS=${res.finalState.specialSummonCount}, ED=${res.finalState.edDeckSummons}) | End: ${res.finalBoard.summary}`
  );
  if (top1) {
    console.log(
      `  Top #1: ${top1.label} | MetaEV=${top1.metaEV} | 0HT=${top1.zeroHtInt} | 1HT=${top1.oneHtAvgInt} | 2HT=${top1.twoHtAvgInt}${top1.worstChokepoint ? ` | Choke: ${top1.worstChokepoint.ht} on ${top1.worstChokepoint.unitLabel}` : ""}`
    );
  }
  if (top2) {
    console.log(`  Top #2: ${top2.label} | MetaEV=${top2.metaEV} | 0HT=${top2.zeroHtInt} | 1HT=${top2.oneHtAvgInt} | 2HT=${top2.twoHtAvgInt}`);
  }
  if (!ok) {
    console.log(`  DIAGNOSIS: got ${res.finalBoard.intCount}/${b.expectedMinInt} INT; missing expected cards: [${missingExpected.join(", ")}]`);
  }
}

console.log(`\n========================================`);
console.log(`BENCHMARK PASS #1 SUMMARY: ${passed} / ${BENCHMARKS.length} PASSED`);
console.log(`========================================`);
