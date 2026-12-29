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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadDeckAndPlays(id) {
  const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "decks", `${id}.json`), "utf8"));
  const playSet = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "plays", `${id}.json`), "utf8"));
  const atlas = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, "data", "graphs", `${id}-atlas.json.gz`))));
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

function solveMaxCeiling(hand, deck, playSet, maxDepth = 11, maxStates = 14000) {
  const deckMeta = buildDeckMeta(deck);
  const start = createInitialState(hand, deck);
  const queue = [{ state: start, path: [], depth: 0 }];
  const seen = new Set();
  let best = { int: 0, score: 0, summary: "", path: [], ed: 0, ss: 0, field: [], st: [] };

  const keyOf = (s) =>
    `${[...s.hand].sort().join(",")}|${[...s.field].sort().join(",")}|${[...s.st].sort().join(",")}|${[...s.gy].sort().slice(0, 8).join(",")}|${s.normalSummonUsed ? 1 : 0}${s.spellActivated ? 1 : 0}${s.noMoreSS ? 1 : 0}|${[...s.usedHopt].sort().join(",")}`;

  let visited = 0;
  while (queue.length > 0 && visited < maxStates) {
    const { state, path: seq, depth } = queue.shift();
    visited++;
    const sc = scoreBoard(state, playSet, deckMeta);
    if (sc.interruptions > best.int || (sc.interruptions === best.int && sc.score > best.score)) {
      best = {
        int: sc.interruptions,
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

function monteCarloStats(id, trials = 2500) {
  const { deck, playSet, atlas } = loadDeckAndPlays(id);
  const pool = expandDeck(deck);
  const deckMeta = buildDeckMeta(deck);
  let playable = 0;
  let strongCombo = 0; // >= 4 INT
  let godBoard = 0; // >= 7 INT
  let sumInt = 0;
  let maxInt = 0;
  let maxSample = null;
  let brickCount = 0;

  for (let t = 0; t < trials; t++) {
    const hand = drawHand(pool);
    const start = createInitialState(hand, deck);
    const hasMove = playSet.units.some((u) => canRunUnit(start, u, deckMeta));
    if (!hasMove) {
      brickCount++;
      continue;
    }
    // Quick BFS for true 0-HT ceiling of this random hand
    const res = solveMaxCeiling(hand, deck, playSet, 9, 800);
    if (res.int > 0) {
      playable++;
      sumInt += res.int;
      if (res.int >= 4) strongCombo++;
      if (res.int >= 7) godBoard++;
      if (res.int > maxInt) {
        maxInt = res.int;
        maxSample = { hand, ...res };
      }
    } else {
      brickCount++;
    }
  }

  return {
    id,
    name: deck.name,
    deckSize: pool.length,
    atlasStats: atlas.stats,
    mcTrials: trials,
    truePlayablePct: Number(((playable / trials) * 100).toFixed(1)),
    trueBrickPct: Number(((brickCount / trials) * 100).toFixed(1)),
    strong4PlusPct: Number(((strongCombo / trials) * 100).toFixed(1)),
    god7PlusPct: Number(((godBoard / trials) * 100).toFixed(1)),
    avgIntWhenPlayable: playable ? Number((sumInt / playable).toFixed(2)) : 0,
    avgIntAllHands: Number((sumInt / trials).toFixed(2)),
    maxRandomInt: maxInt,
    maxRandomSample: maxSample,
  };
}

console.log("=== MONTE CARLO HEAD-TO-HEAD (2,000 UNBIASED HANDS EACH) ===");
const dt = monteCarloStats("dracotail-branded", 2000);
const wc = monteCarloStats("witchcrafter-endymion", 2000);

console.log("\n[Dracotail Branded (40)]");
console.log(JSON.stringify({ ...dt, maxRandomSample: dt.maxRandomSample ? { int: dt.maxRandomSample.int, hand: dt.maxRandomSample.hand, summary: dt.maxRandomSample.summary } : null }, null, 2));

console.log("\n[Witchcrafter Endymion DM (57)]");
console.log(JSON.stringify({ ...wc, maxRandomSample: wc.maxRandomSample ? { int: wc.maxRandomSample.int, hand: wc.maxRandomSample.hand, summary: wc.maxRandomSample.summary } : null }, null, 2));

console.log("\n=== WITCHCRAFTER GOD-HAND CEILING PROBES (EXACT SOLVER, DEPTH 12) ===");
const wcData = loadDeckAndPlays("witchcrafter-endymion");
const probes = [
  ["Regulus, the Prince of Endymion", "Witchcrafter Creation", "Dark Magician, the Pharaoh's Servant", "Witchcrafter Celebration", "Magicians' Souls"],
  ["Regulus, the Prince of Endymion", "Witchcrafter Creation", "Dark Magician, the Pharaoh's Servant", "Witchcrafter Celebration", "Witchcrafter Golem Aruru"],
  ["Regulus, the Prince of Endymion", "Witchcrafter Creation", "Genni, the Maid of Endymion", "Magicians' Souls", "Witchcrafter Holiday"],
  ["Regulus, the Prince of Endymion", "Witchcrafter Creation", "Verre Magic - Lacrima of Light", "Witchcrafter Celebration", "Dark Magician, the Pharaoh's Servant"],
];

for (const hand of probes) {
  const best = solveMaxCeiling(hand, wcData.deck, wcData.playSet, 13, 35000);
  console.log(`\nHand: ${hand.join(" + ")}`);
  console.log(`  MAX CEILING: ${best.int} INT (Score=${best.score.toFixed(2)}, ED=${best.ed}, SS=${best.ss})`);
  console.log(`  End Board  : ${best.summary}`);
  console.log(`  Path (${best.path.length} steps): ${best.path.join(" -> ")}`);
}
