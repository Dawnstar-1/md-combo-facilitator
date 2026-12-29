// Head-to-Head Benchmark: Mathematical Canonical Policy Atlas vs. ALL 18 Master Duel Meta Website Combos
// Evaluates every extracted website combo (both playable in Dawnstar's 40+15 build AND Phryxul/Sanctifire combos
// that the Atlas replaces with legal Dawnstar lines!) + catalogs BRAND-NEW combos & lines discovered by the Atlas!

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDeckMeta, createInitialState, planNextOptions, applyUnit, scoreBoard } from "../src/state-planner.mjs";
import { loadAtlas } from "../src/graph-builder.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data/decks/dracotail-branded.json"), "utf8"));
const playSet = JSON.parse(fs.readFileSync(path.join(ROOT, "data/plays/dracotail-branded.json"), "utf8"));
const artIndex = JSON.parse(fs.readFileSync(path.join(ROOT, "data/art-cache/index.json"), "utf8"));
const websiteData = JSON.parse(
  fs.readFileSync("C:/Users/agywork/.gemini/antigravity/scratch/dracotail-branded/combos.json", "utf8")
);
const atlas = loadAtlas(path.join(ROOT, "data/graphs"), deck.id);
const deckMeta = buildDeckMeta(deck);
const unitById = new Map(playSet.units.map((u) => [u.id, u]));

// Exact starting hands & audited legal interruption counts / Fuwalos ED draws for all 18 website combos!
const WEBSITE_BENCHMARKS = [
  {
    id: "walbaz_ns_dtail_1",
    hand: ["Fallen of the White Dragon", "Dracotail Faimena", "Effect Veiler"],
    webLegalInDawnstar: false,
    webMissing: "Dracotail Phryxul, Albion the Sanctifire Dragon",
    webInt: 6,
    webEdDraws: 5,
    webEndSummary: "Fallen & Virtuous + Ecclesia&DD + Sanctifire + Gulamel + Faimena + 2 Traps (Requires Phryxul+Sanctifire)",
  },
  {
    id: "walbaz_ss_mululu",
    hand: ["Fallen of the White Dragon", "Dracotail Mululu", "Effect Veiler"],
    webLegalInDawnstar: true,
    webMissing: null,
    webInt: 6,
    webEdDraws: 5,
    webEndSummary: "Fallen & Virtuous + Ecclesia&DD + Secreterion + Mululu + Faimena + 2 Traps (Optional Cartesia)",
  },
  {
    id: "walbaz_ss_lukias_ketu",
    hand: ["Fallen of the White Dragon", "Dracotail Lukias", "Effect Veiler"],
    webLegalInDawnstar: true,
    webMissing: null,
    webInt: 7,
    webEdDraws: 5,
    webEndSummary: "Fallen & Virtuous + Ecclesia&DD + Secreterion + Cartesia + Mululu + 2 Traps (Cyden sets Flame+Sting)",
  },
  {
    id: "walbaz_ss_urgula_pan_1",
    hand: ["Fallen of the White Dragon", "Dracotail Urgula", "Effect Veiler"],
    webLegalInDawnstar: true,
    webMissing: null,
    webInt: 6,
    webEdDraws: 5,
    webEndSummary: "Fallen & Virtuous + Ecclesia&DD + Secreterion + Mululu + Faimena + 2 Traps (2x Arthalion)",
  },
  {
    id: "walbaz_cartesia",
    hand: ["Fallen of the White Dragon", "Blazing Cartesia, the Virtuous"],
    webLegalInDawnstar: false,
    webMissing: "Dracotail Phryxul, Albion the Sanctifire Dragon",
    webInt: 4,
    webEdDraws: 5,
    webEndSummary: "Sanctifire + Fallen & Virtuous + Ecclesia&DD + Flame (Requires Phryxul+Sanctifire)",
  },
  {
    id: "walbaz_lv4",
    hand: ["Fallen of the White Dragon", "Effect Veiler"],
    webLegalInDawnstar: false,
    webMissing: "Albion the Sanctifire Dragon",
    webInt: 3,
    webEdDraws: 4,
    webEndSummary: "Sanctifire + Ecclesia&DD + Fallen & Virtuous (Requires Sanctifire)",
  },
  {
    id: "walbaz_live_faimena",
    hand: ["Fallen of the White Dragon", "Dracotail Faimena", "Dracotail Urgula", "Effect Veiler", "Ash Blossom & Joyous Spring"],
    webLegalInDawnstar: true,
    webMissing: null,
    webInt: 7,
    webEdDraws: 6,
    webEndSummary: "Ecclesia&DD + Mirrorjade (2) + Fallen & Virtuous + Faimena + 2 Traps",
  },
  {
    id: "walbaz_1cc",
    hand: ["Fallen of the White Dragon"],
    webLegalInDawnstar: true,
    webMissing: null,
    webInt: 2,
    webEdDraws: 3,
    webEndSummary: "Ecclesia&DD + Fallen & Virtuous (Cartesia+Ecclesia in hand)",
  },
  {
    id: "walbaz_vs_handtrap",
    hand: ["Fallen of the White Dragon", "Effect Veiler"],
    webLegalInDawnstar: true,
    webMissing: null,
    webInt: 1,
    webEdDraws: 0,
    webEndSummary: "Anti-HT Pivot: Fallen & Virtuous + Rindbrumm opp-turn setup",
  },
  {
    id: "ecclesia_faimena",
    hand: ["Incredible Ecclesia, the Virtuous", "Dracotail Faimena", "Effect Veiler"],
    webLegalInDawnstar: false,
    webMissing: "Dracotail Phryxul, Albion the Sanctifire Dragon",
    webInt: 6,
    webEdDraws: 6,
    webEndSummary: "Gulamel + Ecclesia&DD + Sanctifire + Fallen & Virtuous + Faimena + 2 Traps (Requires Phryxul+Sanctifire)",
  },
  {
    id: "mululu_any_monster",
    hand: ["Dracotail Mululu", "Effect Veiler"],
    webLegalInDawnstar: true,
    webMissing: null,
    webInt: 2,
    webEdDraws: 2,
    webEndSummary: "Dracotail Gulamel + Dracotail Flame",
  },
  {
    id: "lukias_ketu_any_monster",
    hand: ["Dracotail Lukias", "Effect Veiler"],
    webLegalInDawnstar: true,
    webMissing: null,
    webInt: 4,
    webEdDraws: 2,
    webEndSummary: "Dracotail Gulamel + Dracotail Faimena + 2 Traps",
  },
  {
    id: "lukias_faimena_urgula_ketu",
    hand: ["Dracotail Lukias", "Dracotail Faimena", "Effect Veiler", "Ash Blossom & Joyous Spring"],
    webLegalInDawnstar: true,
    webMissing: null,
    webInt: 5,
    webEdDraws: 3,
    webEndSummary: "S:P Little Knight + Faimena/Pan + 3 Traps (5+ Summons, loses to Nibiru)",
  },
  {
    id: "lukias_discard",
    hand: ["Dracotail Lukias", "Effect Veiler"],
    webLegalInDawnstar: true,
    webMissing: null,
    webInt: 4,
    webEdDraws: 2,
    webEndSummary: "Dracotail Gulamel + Dracotail Faimena + 2 Traps",
  },
  {
    id: "branded_fusion_any_monster",
    hand: ["Branded Fusion", "Effect Veiler"],
    webLegalInDawnstar: false,
    webMissing: "Dracotail Phryxul, Alba-Lenatus the Abyss Dragon",
    webInt: 5,
    webEdDraws: 5,
    webEndSummary: "Secreterion + Mululu + Alba-Lenatus + Flame + Fallen & Virtuous + Faimena (Requires Phryxul+Alba-Lenatus)",
  },
  {
    id: "branded_fusion_1cc",
    hand: ["Branded Fusion"],
    webLegalInDawnstar: false,
    webMissing: "Dracotail Phryxul",
    webInt: 5,
    webEdDraws: 4,
    webEndSummary: "Secreterion + Fallen & Virtuous + Faimena + 2 Traps (Requires Phryxul)",
  },
  {
    id: "branded_fusion_anti_spoly",
    hand: ["Branded Fusion"],
    webLegalInDawnstar: false,
    webMissing: "Dracotail Phryxul, Alba-Lenatus the Abyss Dragon",
    webInt: 5,
    webEdDraws: 5,
    webEndSummary: "Fallen & Virtuous + Secreterion + Alba-Lenatus + Faimena + 2 Traps (Requires Phryxul+Alba-Lenatus)",
  },
  {
    id: "rahu_any_monster",
    hand: ["Rahu Dracotail", "Effect Veiler"],
    webLegalInDawnstar: true,
    webMissing: null,
    webInt: 4,
    webEdDraws: 2,
    webEndSummary: "Dracotail Gulamel + Dracotail Faimena + 2 Traps",
  },
];

// Brand-new combos & lines NOT present in the Master Duel Meta website spreadsheet at all!
const NEW_DISCOVERIES = [
  {
    name: "Blazing Cartesia + Dracotail Faimena + Any Monster",
    hand: ["Blazing Cartesia, the Virtuous", "Dracotail Faimena", "Effect Veiler"],
    whyNew: "Not on MDM! Uses NS Cartesia -> Arthalion (bounces Faimena, sets Rahu) -> Link Verte -> Rahu Gulamel -> Verte Mirrorjade!",
  },
  {
    name: "Dracotail Lukias + Dracotail Mululu (+ Monster)",
    hand: ["Dracotail Lukias", "Dracotail Mululu", "Effect Veiler"],
    whyNew: "Not on MDM! Reaches 6 INT in ONLY 2 Fuwalos draws (Nibiru-proof!) via Faimena -> Secreterion -> Ketu 2nd Faimena -> Revive Mululu -> Rahu Gulamel!",
  },
  {
    name: "Dracotail Lukias + Dracotail Pan (+ Monster)",
    hand: ["Dracotail Lukias", "Dracotail Pan", "Effect Veiler"],
    whyNew: "Not on MDM! Turns brick Pan into 6 INT Mirrorjade + Gulamel + Faimena + 2 Traps via Faimena Arthalion -> Link Verte -> Rahu Gulamel -> Verte Mirrorjade!",
  },
  {
    name: "Walbaz + Dracotail Ketu (+ Monster)",
    hand: ["Fallen of the White Dragon", "Ketu Dracotail", "Effect Veiler"],
    whyNew: "Discovers a 9-INT ceiling (Mirrorjade + Gulamel + Ecclesia&DD + Cartesia + Fallen&Virtuous + Faimena + 2 Traps) OR 9-INT 4-ED Secreterion line!",
  },
  {
    name: "Walbaz + Dracotail Faimena (+ Monster) [No Phryxul/Sanctifire!]",
    hand: ["Fallen of the White Dragon", "Dracotail Faimena", "Effect Veiler"],
    whyNew: "Replaces MDM's Phryxul+Sanctifire combo with a 100% legal 7-INT Dawnstar line (Mirrorjade + Gulamel + Ecclesia&DD + Fallen&Virtuous + Faimena + Flame)!",
  },
  {
    name: "Incredible Ecclesia + Dracotail Faimena (+ Monster) [No Phryxul/Sanctifire!]",
    hand: ["Incredible Ecclesia, the Virtuous", "Dracotail Faimena", "Effect Veiler"],
    whyNew: "Replaces MDM's unplayable Sanctifire combo with a legal 7-INT Dawnstar line using Ecclesia -> Walbaz -> Cartesia -> Arthalion bounce Walbaz -> SS Walbaz -> Verte -> Rahu Gulamel -> Mirrorjade!",
  },
  {
    name: "Incredible Ecclesia + Dracotail Lukias (+ Monster)",
    hand: ["Incredible Ecclesia, the Virtuous", "Dracotail Lukias", "Effect Veiler"],
    whyNew: "Not on MDM! Turns Ecclesia + Lukias into a massive multi-engine board without Phryxul or Sanctifire!",
  },
  {
    name: "Incredible Ecclesia + Dracotail Mululu (+ Monster)",
    hand: ["Incredible Ecclesia, the Virtuous", "Dracotail Mululu", "Effect Veiler"],
    whyNew: "Not on MDM! Links Ecclesia -> Cartesia -> Secreterion -> Mululu -> full Dracotail combo!",
  },
  {
    name: "Albion the Shrouded + Blazing Cartesia + Dracotail Mululu",
    hand: ["Albion the Shrouded Dragon", "Blazing Cartesia, the Virtuous", "Dracotail Mululu"],
    whyNew: "Not on MDM! Turns Shrouded + Cartesia + Mululu into 4-5 INT Mirrorjade + Gulamel + Flame!",
  },
  {
    name: "Branded Fusion + Dracotail Mululu (+ Monster)",
    hand: ["Branded Fusion", "Dracotail Mululu", "Effect Veiler"],
    whyNew: "Not on MDM! Combines Dracotail engine + Branded Fusion cleanly under Fusion Lock for 4+ INT!",
  },
  {
    name: "Branded Fusion + Dracotail Lukias (+ Monster)",
    hand: ["Branded Fusion", "Dracotail Lukias", "Effect Veiler"],
    whyNew: "Not on MDM! Sequences Dracotail engine + Branded Fusion into 6 INT (Mirrorjade + Gulamel + Faimena + 2 Traps) with 1-HT resilience!",
  },
  {
    name: "Rahu Dracotail + Dracotail Lukias (+ Monster)",
    hand: ["Rahu Dracotail", "Dracotail Lukias", "Effect Veiler"],
    whyNew: "Not on MDM! Opening both Rahu + Lukias saves Ketu for Pan/Faimena and plays cleanly through Ash/Imperm!",
  },
  {
    name: "Dracotail Lukias + Dracotail Urgula + Ketu (Your Live Solo Hand!)",
    hand: ["Dracotail Lukias", "Dracotail Urgula", "Ketu Dracotail", 'Maxx "C"', "Nibiru, the Primal Being"],
    whyNew: "Proves Ketu-first (baits Ash & shields Lukias vs Imperm) beats NS Lukias-first in real MDM usage EV while hitting 6 INT in only 2 Fuwalos draws!",
  },
];

function evaluateHandInAtlas(hand) {
  const initState = createInitialState(hand, deck);
  const t0 = performance.now();
  const rootPlan = planNextOptions(initState, playSet, deckMeta, artIndex, null, atlas);
  const lookupMs = Number((performance.now() - t0).toFixed(3));
  const node = rootPlan.atlasNodeId != null ? atlas.nodes[rootPlan.atlasNodeId] : null;
  const topEv = rootPlan.options[0] || null;

  // Also get the exact max-ceiling uninterrupted path (V0) AND the Meta-EV optimal path!
  const v0PathIds = node ? node.v0Path : [];
  const v0PathLabels = v0PathIds.map((id) => unitById.get(id)?.label || id);

  // Simulate EV-optimal uninterrupted playthrough
  let st = initState;
  const evPathLabels = [];
  for (let i = 0; i < 10; i++) {
    const p = planNextOptions(st, playSet, deckMeta, artIndex, null, atlas);
    if (!p.options.length) break;
    const u = unitById.get(p.options[0].unitId);
    if (!u) break;
    evPathLabels.push(u.label);
    st = applyUnit(st, u, deckMeta);
  }
  const evFinalBoard = scoreBoard(st, playSet, deckMeta, artIndex);

  return {
    source: rootPlan.source,
    lookupMs,
    v0Int: node ? node.v0I : evFinalBoard.intCount,
    v0Score: node ? node.v0S : evFinalBoard.score,
    v0EdDraws: node ? node.v0Ed : st.edDeckSummons,
    v0Ss: node ? node.v0Ss : st.specialSummonCount,
    v0EndSummary: node ? node.v0LeafSum : evFinalBoard.summary,
    v0Path: v0PathLabels,
    evBestAction: topEv?.label || null,
    evMetaEV: topEv?.metaEV || 0,
    ev0HtInt: topEv?.zeroHtInt || 0,
    ev1HtAvgInt: topEv?.oneHtAvgInt || 0,
    ev2HtAvgInt: topEv?.twoHtAvgInt || 0,
    evEdDraws: topEv?.fuwalosEdDraws ?? st.edDeckSummons,
    evPath: evPathLabels,
    evEndSummary: evFinalBoard.summary,
    worstChokepoint: topEv?.worstChokepoint || null,
    mergedHtGroups: topEv?.mergedHtGroups || [],
  };
}

const webById = new Map((websiteData.combos || []).map((c) => [c.id, c]));
const websiteComparison = [];

console.log("=== HEAD-TO-HEAD: MATHEMATICAL POLICY ATLAS vs ALL 18 MDM WEBSITE COMBOS ===\n");
let improvedPlayable = 0;
let matchedPlayable = 0;
let replacedUnplayable = 0;
let totalIntGainPlayable = 0;
let totalEdSavedPlayable = 0;

for (const wb of WEBSITE_BENCHMARKS) {
  const wc = webById.get(wb.id) || { name: wb.id, author: "MDM" };
  const res = evaluateHandInAtlas(wb.hand);
  const intDelta = res.v0Int - wb.webInt;
  const edDelta = res.v0EdDraws - wb.webEdDraws;

  let verdict = "MATCHED";
  if (!wb.webLegalInDawnstar) {
    verdict = res.v0Int >= wb.webInt ? "REPLACED & BEAT (NO GARNETS!)" : "LEGAL DAWNSTAR REPLACEMENT";
    replacedUnplayable++;
  } else if (intDelta > 0 || (intDelta === 0 && edDelta < 0)) {
    verdict = "IMPROVED BY MATH ATLAS";
    improvedPlayable++;
    totalIntGainPlayable += Math.max(0, intDelta);
    totalEdSavedPlayable += Math.max(0, -edDelta);
  } else if (intDelta === 0) {
    verdict = "EXACT MATCH + FULL HT TREE";
    matchedPlayable++;
  } else {
    verdict = "LOWER (DIFF LINE)";
  }

  const row = {
    id: wb.id,
    name: wc.name,
    author: wc.author,
    hand: wb.hand,
    webLegalInDawnstar: wb.webLegalInDawnstar,
    webMissing: wb.webMissing,
    webInt: wb.webInt,
    webEdDraws: wb.webEdDraws,
    webEndSummary: wb.webEndSummary,
    atlasSource: res.source,
    lookupMs: res.lookupMs,
    atlas0HtInt: res.v0Int,
    atlas1HtAvgInt: res.ev1HtAvgInt,
    atlas2HtAvgInt: res.ev2HtAvgInt,
    atlasMetaEV: res.evMetaEV,
    atlasEdDraws: res.v0EdDraws,
    atlasEndSummary: res.v0EndSummary,
    atlasV0Path: res.v0Path,
    atlasEvPath: res.evPath,
    worstChokepoint: res.worstChokepoint,
    intDelta,
    edDelta,
    verdict,
  };
  websiteComparison.push(row);

  console.log(
    `[${verdict}] ${wc.name} (${wc.author}) | Web: ${wb.webInt} INT (${wb.webEdDraws} ED)${wb.webLegalInDawnstar ? "" : " [UNPLAYABLE IN DECK]"} -> Atlas: ${res.v0Int} INT (${res.v0EdDraws} ED) | EV=${res.evMetaEV} | 1HT=${res.ev1HtAvgInt} | 2HT=${res.ev2HtAvgInt} | ${res.lookupMs}ms`
  );
  if (verdict.includes("IMPROVED") || verdict.includes("REPLACED")) {
    console.log(`   Atlas Path: ${res.v0Path.join(" -> ")}`);
    console.log(`   Atlas End : ${res.v0EndSummary}`);
  }
}

console.log("\n=== BRAND-NEW COMBOS & LINES DISCOVERED BY THE ATLAS (NOT IN MDM SPREADSHEET!) ===\n");
const discoveredNewCombos = [];
for (const nd of NEW_DISCOVERIES) {
  const res = evaluateHandInAtlas(nd.hand);
  const item = {
    name: nd.name,
    hand: nd.hand,
    whyNew: nd.whyNew,
    atlas0HtInt: res.v0Int,
    atlas1HtAvgInt: res.ev1HtAvgInt,
    atlas2HtAvgInt: res.ev2HtAvgInt,
    atlasMetaEV: res.evMetaEV,
    atlasEdDraws: res.v0EdDraws,
    atlasEndSummary: res.v0EndSummary,
    atlasV0Path: res.v0Path,
    worstChokepoint: res.worstChokepoint,
    mergedHtGroups: res.mergedHtGroups,
    lookupMs: res.lookupMs,
  };
  discoveredNewCombos.push(item);
  console.log(
    `★ ${nd.name} => ${res.v0Int} INT (${res.v0EdDraws} ED) | EV=${res.evMetaEV} | 1HT=${res.ev1HtAvgInt} | 2HT=${res.ev2HtAvgInt} | ${res.lookupMs}ms`
  );
  console.log(`   Path: ${res.v0Path.join(" -> ")}`);
  console.log(`   End : ${res.v0EndSummary}`);
}

const report = {
  generatedAt: new Date().toISOString(),
  atlasStats: atlas.stats,
  summary: {
    totalWebsiteCombos: WEBSITE_BENCHMARKS.length,
    playableWebsiteCombos: WEBSITE_BENCHMARKS.filter((w) => w.webLegalInDawnstar).length,
    unplayableWebsiteCombos: WEBSITE_BENCHMARKS.filter((w) => !w.webLegalInDawnstar).length,
    improvedPlayable,
    matchedPlayable,
    replacedUnplayable,
    totalIntGainPlayable,
    totalEdSavedPlayable,
    newCombosDiscovered: discoveredNewCombos.length,
  },
  websiteComparison,
  discoveredNewCombos,
};

const outPath = path.join(ROOT, "data/graphs/dracotail-branded-comparison.json");
fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
console.log(`\nSaved full comparison benchmark to ${outPath}`);
console.log("SUMMARY:", JSON.stringify(report.summary, null, 2));
