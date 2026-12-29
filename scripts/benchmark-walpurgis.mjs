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

function load(id) {
  return {
    deck: JSON.parse(fs.readFileSync(path.join(ROOT, "data/decks", `${id}.json`), "utf8")),
    playSet: JSON.parse(fs.readFileSync(path.join(ROOT, "data/plays", `${id}.json`), "utf8")),
    atlas: JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, "data/graphs", `${id}-atlas.json.gz`)))),
  };
}

function solveMax(hand, deck, playSet, maxDepth = 11, maxStates = 180) {
  const dm = buildDeckMeta(deck);
  const start = createInitialState(hand, deck);
  const q = [{ s: start, p: [], d: 0 }];
  const seen = new Set();
  let best = { int: 0, score: 0, sum: "", p: [], ed: 0, ss: 0 };
  const kOf = (s) =>
    `${[...s.hand].sort().join(",")}|${[...s.field].sort().join(",")}|${[...s.st].sort().join(",")}|${s.normalSummonUsed ? 1 : 0}${s.spellActivated ? 1 : 0}${s.fusionLocked ? 1 : 0}${s.noMoreSS ? 1 : 0}|${[...s.usedHopt].sort().join(",")}`;
  let v = 0;
  while (q.length && v < maxStates) {
    const { s, p, d } = q.shift();
    v++;
    const sc = scoreBoard(s, playSet, dm);
    if (sc.intCount > best.int || (sc.intCount === best.int && sc.score > best.score)) {
      best = { int: sc.intCount, score: sc.score, sum: sc.summary, p, ed: s.edDeckSummons, ss: s.specialSummonCount };
    }
    if (d >= maxDepth) continue;
    for (const u of playSet.units) {
      if (!canRunUnit(s, u, dm)) continue;
      const n = applyUnit(s, u, dm);
      const k = kOf(n);
      if (seen.has(k)) continue;
      seen.add(k);
      q.push({ s: n, p: [...p, u.label], d: d + 1 });
    }
  }
  return best;
}

const wc = load("witchcrafter-endymion");
const pool = [];
for (const c of wc.deck.mainDeck) for (let i = 0; i < (c.count || 1); i++) pool.push(c.name);
const dm = buildDeckMeta(wc.deck);

let play = 0, s4 = 0, s6 = 0, s8 = 0, sumInt = 0, maxInt = 0, maxH = null;
const T = 600;
for (let t = 0; t < T; t++) {
  const cp = [...pool];
  const h = [];
  for (let i = 0; i < 5; i++) h.push(cp.splice(Math.floor(Math.random() * cp.length), 1)[0]);
  const st0 = createInitialState(h, wc.deck);
  if (!wc.playSet.units.some((u) => canRunUnit(st0, u, dm))) continue;
  const r = solveMax(h, wc.deck, wc.playSet, 10, 160);
  if (r.int > 0) {
    play++;
    sumInt += r.int;
    if (r.int >= 4) s4++;
    if (r.int >= 6) s6++;
    if (r.int >= 8) s8++;
    if (r.int > maxInt) { maxInt = r.int; maxH = { h, ...r }; }
  }
}

console.log("=== UPDATED WALPURGIS WITCHCRAFTER (600 UNBIASED HANDS) ===");
console.log(`Playable: ${((play / T) * 100).toFixed(1)}% (Brick: ${(((T - play) / T) * 100).toFixed(1)}%)`);
console.log(`>=4 INT: ${((s4 / T) * 100).toFixed(1)}% | >=6 INT: ${((s6 / T) * 100).toFixed(1)}% | >=8 INT: ${((s8 / T) * 100).toFixed(1)}%`);
console.log(`Avg INT (Playable): ${(sumInt / play).toFixed(2)} | Avg INT (All Hands): ${(sumInt / T).toFixed(2)}`);
console.log(`Max Random 5c Hand: ${maxInt} INT (ED=${maxH.ed}, SS=${maxH.ss}) => ${maxH.sum}`);
console.log(`  Hand: ${maxH.h.join(" + ")}`);
console.log(`  Path: ${maxH.p.join(" -> ")}`);

const probes = [
  ["Witchcrafter Marka", "Regulus, the Prince of Endymion", "Witchcrafter Creation", "Witchcrafter Celebration", "Dark Magician, the Pharaoh's Servant"],
  ["Witchcrafter Walpurgis", "Regulus, the Prince of Endymion", "Witchcrafter Celebration", "Verre Magic - Lacrima of Light", "Magicians' Souls"],
  ["Witchcrafter Marka", "Witchcrafter Creation", "Witchcrafter Celebration", "Verre Magic - Lacrima of Light", "Dark Magician, the Pharaoh's Servant"],
  ["Witchcrafter Marka", "Regulus, the Prince of Endymion", "Witchcrafter Walpurgis", "Witchcrafter Celebration", "Witchcrafter Holiday"],
  ["Witchcrafter Walpurgis", "Witchcrafter Creation", "Witchcrafter Celebration", "Forbidden Droplet", "Infinite Impermanence"],
];

console.log("\n=== DEEP GOD-HAND CEILING PROBES (DEPTH 13, 30K STATES) ===");
for (const h of probes) {
  const r = solveMax(h, wc.deck, wc.playSet, 13, 30000);
  console.log(`\nHand: ${h.join(" + ")}`);
  console.log(`  CEILING: ${r.int} INT (Score=${r.score.toFixed(2)}, ED=${r.ed}, SS=${r.ss})`);
  console.log(`  BOARD  : ${r.sum}`);
  console.log(`  STEPS  : ${r.p.join(" -> ")}`);
}
