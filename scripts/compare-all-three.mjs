import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import {
  buildDeckMeta,
  createInitialState,
  canRunUnit,
  applyUnit,
  scoreBoard,
} from "../src/state-planner.mjs";
import { evaluateUnitAdversarially } from "../src/adversarial-solver.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadDeckAndPlays(id) {
  const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "decks", `${id}.json`), "utf8"));
  const playSet = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "plays", `${id}.json`), "utf8"));
  const atlasPath = path.join(ROOT, "data", "graphs", `${id}-atlas.json.gz`);
  const atlas = fs.existsSync(atlasPath) ? JSON.parse(zlib.gunzipSync(fs.readFileSync(atlasPath))) : null;
  return { deck, playSet, atlas };
}

function expandDeck(deck) {
  const arr = [];
  for (const c of deck.mainDeck || []) {
    for (let i = 0; i < (c.count || 1); i++) arr.push(c.name);
  }
  return arr;
}

function drawHand(pool) {
  const copy = [...pool];
  const hand = [];
  for (let i = 0; i < 5; i++) {
    const idx = Math.floor(Math.random() * copy.length);
    hand.push(copy.splice(idx, 1)[0]);
  }
  return hand;
}

function solveMaxCeiling(hand, deck, playSet, maxDepth = 10, maxStates = 180) {
  const deckMeta = buildDeckMeta(deck);
  const start = createInitialState(hand, deck);
  const queue = [{ state: start, path: [], depth: 0 }];
  const seen = new Set();
  let best = { int: 0, score: 0, summary: "", path: [], ed: 0, ss: 0, field: [], st: [] };

  const keyOf = (s) =>
    `${[...s.hand].sort().join(",")}|${[...s.field].sort().join(",")}|${[...s.st].sort().join(",")}|${s.normalSummonUsed ? 1 : 0}${s.spellActivated ? 1 : 0}${s.noMoreSS ? 1 : 0}|${[...s.usedHopt].sort().join(",")}`;

  let visited = 0;
  while (queue.length > 0 && visited < maxStates) {
    const { state, path: seq, depth } = queue.shift();
    visited++;
    const sc = scoreBoard(state, playSet, deckMeta);
    if (sc.intCount > best.int || (sc.intCount === best.int && sc.score > best.score)) {
      best = {
        int: sc.intCount,
        score: sc.score,
        summary: sc.summary,
        path: seq,
        ed: state.edDeckSummons,
        ss: state.specialSummonCount,
        field: [...state.field],
        st: [...state.st],
      };
    }
    if (depth >= maxDepth) continue;
    for (const u of playSet.units) {
      if (!canRunUnit(state, u, deckMeta)) continue;
      const nxt = applyUnit(state, u, deckMeta);
      const k = keyOf(nxt);
      if (seen.has(k)) continue;
      seen.add(k);
      queue.push({ state: nxt, path: [...seq, u.label], depth: depth + 1 });
    }
  }
  return best;
}

function fastMonteCarlo(id, trials = 1200) {
  const { deck, playSet, atlas } = loadDeckAndPlays(id);
  const pool = expandDeck(deck);
  const deckMeta = buildDeckMeta(deck);
  let playable = 0, strong4 = 0, high6 = 0, sumInt = 0, maxInt = 0;
  let maxSample = null;
  let htCount = 0;
  for (let t = 0; t < trials; t++) {
    const hand = drawHand(pool);
    htCount += hand.filter((c) => {
      const m = deckMeta.byNorm.get(c.toLowerCase());
      return (m?.tags || []).includes("HANDTRAP") || /infinite impermanence|forbidden droplet|synchro emergency/i.test(c);
    }).length;
    const start = createInitialState(hand, deck);
    if (!playSet.units.some((u) => canRunUnit(start, u, deckMeta))) continue;
    const res = solveMaxCeiling(hand, deck, playSet, 9, 140);
    if (res.int > 0) {
      playable++;
      sumInt += res.int;
      if (res.int >= 4) strong4++;
      if (res.int >= 6) high6++;
      if (res.int > maxInt) { maxInt = res.int; maxSample = { hand, ...res }; }
    }
  }
  return {
    id,
    name: deck.name,
    deckSize: pool.length,
    truePlayablePct: Number(((playable / trials) * 100).toFixed(1)),
    trueBrickPct: Number((((trials - playable) / trials) * 100).toFixed(1)),
    strong4PlusPct: Number(((strong4 / trials) * 100).toFixed(1)),
    high6PlusPct: Number(((high6 / trials) * 100).toFixed(1)),
    avgIntPlayable: playable ? Number((sumInt / playable).toFixed(2)) : 0,
    avgIntAllHands: Number((sumInt / trials).toFixed(2)),
    avgTurn0DisruptionsInHand: Number((htCount / trials).toFixed(2)),
    maxRandomInt: maxInt,
    maxSampleSummary: maxSample ? `${maxSample.int} INT (${maxSample.summary})` : "none",
    atlasStats: atlas?.stats || null,
  };
}

console.log("=== 1. UNBIASED 500-HAND MONTE CARLO: ALL 3 DECKS ===");
const dt = fastMonteCarlo("dracotail-branded", 500);
const wc = fastMonteCarlo("witchcrafter-endymion", 500);
const sy = fastMonteCarlo("synchron-emergency", 500);
for (const r of [dt, wc, sy]) {
  console.log(`\n[${r.name} (${r.deckSize} Main)]`);
  console.log(`  True Playable Rate : ${r.truePlayablePct}% (Brick: ${r.trueBrickPct}%)`);
  console.log(`  >=4 INT Hands      : ${r.strong4PlusPct}% | >=6 INT Hands: ${r.high6PlusPct}%`);
  console.log(`  Avg INT (Playable) : ${r.avgIntPlayable} INT | Avg INT (All Hands): ${r.avgIntAllHands} INT`);
  console.log(`  Avg Turn-0 HT/Set  : ${r.avgTurn0DisruptionsInHand} per 5-card hand`);
  console.log(`  Max Random 5c Hand : ${r.maxSampleSummary}`);
  if (r.atlasStats) {
    console.log(`  Atlas Meta EV      : ${r.atlasStats.weightedAvgMetaEV} | 0-HT=${r.atlasStats.weightedAvg0HtInt} | 1-HT=${r.atlasStats.weightedAvg1HtInt} | 2-HT=${r.atlasStats.weightedAvg2HtInt} | HT-Merge=-${r.atlasStats.cardLevelHtSavingsPct}%`);
  }
}

console.log("\n=== 2. WITCHCRAFTER GOD-HAND CEILING PROBES (DEEP SOLVER) ===");
const wcData = loadDeckAndPlays("witchcrafter-endymion");
const wcProbes = [
  ["Regulus, the Prince of Endymion", "Witchcrafter Creation", "Dark Magician, the Pharaoh's Servant", "Witchcrafter Celebration", "Magicians' Souls"],
  ["Regulus, the Prince of Endymion", "Witchcrafter Creation", "Dark Magician, the Pharaoh's Servant", "Witchcrafter Celebration", "Witchcrafter Golem Aruru"],
  ["Regulus, the Prince of Endymion", "Witchcrafter Creation", "Verre Magic - Lacrima of Light", "Witchcrafter Celebration", "Witchcrafter Holiday"],
  ["Regulus, the Prince of Endymion", "Witchcrafter Creation", "Witchcrafter Schmietta", "Witchcrafter Celebration", "Dark Magician, the Pharaoh's Servant"],
];
for (const h of wcProbes) {
  const best = solveMaxCeiling(h, wcData.deck, wcData.playSet, 12, 18000);
  console.log(`\nHand: ${h.join(" + ")}`);
  console.log(`  CEILING: ${best.int} INT (Score=${best.score.toFixed(2)}, ED=${best.ed}, SS=${best.ss})`);
  console.log(`  BOARD  : ${best.summary}`);
  console.log(`  STEPS  : ${best.path.join(" -> ")}`);
}

console.log("\n=== 3. SYNCHRON EMERGENCY: MATH SOLVER VS MDM WEBSITE COMBOS ===");
const syData = loadDeckAndPlays("synchron-emergency");
const syDeckMeta = buildDeckMeta(syData.deck);
const mdmCombos = [
  { name: "MDM #1: Emergency Teleport (1cc)", hand: ["Emergency Teleport", "Ash Blossom & Joyous Spring", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos", "Droll & Lock Bird"], mdmInt: 6, mdmEd: 13, mdmDesc: "Shooting Majestic(2) + Herald(2) + Juraishin(1) + Dis Pater(1) + Zalen + Signal (13 ED draws!)" },
  { name: "MDM #2: Junk Meister (1cc)", hand: ["Junk Meister", "Ash Blossom & Joyous Spring", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos", "Droll & Lock Bird"], mdmInt: 5, mdmEd: 11, mdmDesc: "Baronne(1) + Dis Pater(1) + Herald(2) + Signal(1) + Trishula handrip" },
  { name: "MDM #4: Psi-Reflector (1cc)", hand: ["Psi-Reflector", "Ash Blossom & Joyous Spring", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos", "Droll & Lock Bird"], mdmInt: 6, mdmEd: 13, mdmDesc: "Shooting Majestic(2) + Juraishin(1) + Dis Pater(1) + Herald(2) + Omega" },
  { name: "MDM #6: Junk Armor (1cc)", hand: ["Junk Armor", "Ash Blossom & Joyous Spring", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos", "Droll & Lock Bird"], mdmInt: 5, mdmEd: 12, mdmDesc: "Shooting Majestic(2) + Juraishin(1) + Dis Pater(1) + Signal(1) + Omega" },
  { name: "MDM #9: Duel Evolution + E-Tele (2cc)", hand: ["Duel Evolution - Assault Zone", "Emergency Teleport", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos", "Droll & Lock Bird"], mdmInt: 6, mdmEd: 13, mdmDesc: "Juraishin(1) + Shooting Majestic(2) + Herald(2) + Dis Pater(1) + Signal" },
  { name: "MDM #10: Assault Sonic Warrior (1cc)", hand: ["Assault Sonic Warrior", "Ash Blossom & Joyous Spring", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos", "Droll & Lock Bird"], mdmInt: 5, mdmEd: 12, mdmDesc: "Shooting Majestic(2) + Juraishin(1) + Dis Pater(1) + Signal(1) + Omega" },
  { name: "NEW: Junk Meister + Synchro Emergency (2cc)", hand: ["Junk Meister", "Synchro Emergency", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos", "Droll & Lock Bird"], mdmInt: 0, mdmEd: 0, mdmDesc: "NOT on MDM combos! Turn-0 + Anti-Fuwalos 0-draw pivot + 6-8 INT ceiling" },
  { name: "NEW: Junk Meister + Junk Signal + Synchro Emergency", hand: ["Junk Meister", "Junk Signal", "Synchro Emergency", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos"], mdmInt: 0, mdmEd: 0, mdmDesc: "NOT on MDM combos! Shielded Speeder + Victim Sanctuary + Kewl Tune B2B + Blazar" },
];

for (const c of mdmCombos) {
  const best = solveMaxCeiling(c.hand, syData.deck, syData.playSet, 12, 12000);
  const st0 = createInitialState(c.hand, syData.deck);
  const firstUnits = syData.playSet.units.filter((u) => canRunUnit(st0, u, syDeckMeta)).slice(0, 6);
  let bestAdv = null;
  for (const u of firstUnits) {
    const ev = evaluateUnitAdversarially(st0, u, syData.playSet, syDeckMeta, {}, { maxDepth: 7 });
    if (!bestAdv || ev.metaEV > bestAdv.metaEV) bestAdv = { unit: u.label, ...ev };
  }
  console.log(`\n${c.name}`);
  console.log(`  MDM Website : ${c.mdmInt ? `${c.mdmInt} INT (${c.mdmEd} ED) — ${c.mdmDesc}` : c.mdmDesc}`);
  console.log(`  Math Ceiling: ${best.int} INT (${best.ed} ED summons, ${best.ss} SS) => ${best.summary}`);
  if (bestAdv) {
    console.log(`  Math Meta EV: ${bestAdv.metaEV?.toFixed(2)} | 0-HT=${bestAdv.uninterruptedInt} INT | 1-HT avg=${bestAdv.avgIntVs1Ht?.toFixed(2)} | First: ${bestAdv.unit}`);
  }
  console.log(`  Math Path   : ${best.path.join(" -> ")}`);
}
