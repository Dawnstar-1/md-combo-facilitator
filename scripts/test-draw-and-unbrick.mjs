import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildDeckMeta,
  createInitialState,
  canRunUnit,
  applyUnit,
  scoreBoard,
  planNextOptions,
} from "../src/state-planner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data/decks/witchcrafter-endymion.json"), "utf8"));
const playSet = JSON.parse(fs.readFileSync(path.join(ROOT, "data/plays/witchcrafter-endymion.json"), "utf8"));
const dm = buildDeckMeta(deck);

function solveBestPro(hand, maxDepth = 13, maxStates = 20000) {
  const start = createInitialState(hand, deck);
  const q = [{ s: start, p: [], d: 0 }];
  const seen = new Set();
  let best = { score: -999, eval: null, p: [], ed: 0, ss: 0, draws: 0, mull: 0 };
  const kOf = (s) =>
    `${[...s.hand].sort().join(",")}|${[...s.field].sort().join(",")}|${[...s.st].sort().join(",")}|${s.normalSummonUsed ? 1 : 0}${s.spellActivated ? 1 : 0}${s.fusionLocked ? 1 : 0}${s.noMoreSS ? 1 : 0}|${s.drawCount || 0}:${s.mulliganCount || 0}|${[...s.usedHopt].sort().join(",")}`;
  let v = 0;
  while (q.length && v < maxStates) {
    const { s, p, d } = q.shift();
    v++;
    const ev = scoreBoard(s, playSet, dm);
    if (ev.score > best.score || (ev.score === best.score && ev.ceilingInt > (best.eval?.ceilingInt || 0))) {
      best = { score: ev.score, eval: ev, p, ed: s.edDeckSummons, ss: s.specialSummonCount, draws: s.drawCount || 0, mull: s.mulliganCount || 0 };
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

console.log("=== 1. AMBITIOUS DRAW-POWER & BOUNCE-MULLIGAN CEILING LINES ===");
const drawHands = [
  {
    name: "Regulus + Walpurgis + Magicians' Souls + Celebration + TTT (Souls sends used Empire + Spell!)",
    hand: ["Regulus, the Prince of Endymion", "Witchcrafter Walpurgis", "Magicians' Souls", "Witchcrafter Celebration", "Triple Tactics Talent"],
  },
  {
    name: "Regulus + Marka + Witchcrafter Seed + Creation + Celebration (Seed bounces used Empire -> Mulligan 2!)",
    hand: ["Regulus, the Prince of Endymion", "Witchcrafter Marka", "Witchcrafter Seed", "Witchcrafter Creation", "Witchcrafter Celebration"],
  },
  {
    name: "Marka + Creation + Celebration + Forbidden Crown + Pharaoh's Servant (Crown + Dragoon + Distortion + Vice + Verre + Pittore Draw!)",
    hand: ["Witchcrafter Marka", "Witchcrafter Creation", "Witchcrafter Celebration", "Forbidden Crown", "Dark Magician, the Pharaoh's Servant"],
  },
  {
    name: "Walpurgis + Creation + Celebration + Forbidden Crown + Infinite Impermanence (Already holding Crown + Imperm -> HOPT dedup!)",
    hand: ["Witchcrafter Walpurgis", "Witchcrafter Creation", "Witchcrafter Celebration", "Forbidden Crown", "Infinite Impermanence"],
  },
];

for (const tc of drawHands) {
  const best = solveBestPro(tc.hand, 13, 22000);
  const st0 = createInitialState(tc.hand, deck);
  const livePlan = planNextOptions(st0, playSet, dm, {}, null, null);
  const top = livePlan.options?.[0];
  console.log(`\n[HAND] ${tc.name}`);
  console.log(`  ProScore=${best.score} | Certain=${best.eval.certainInt} INT | Median=${best.eval.medianInt} INT | Expected=${best.eval.expectedInt} INT | Ceiling(P90)=${best.eval.ceilingInt} INT | Draws=${best.draws}+Mull=${best.mull} | ED=${best.ed}, SS=${best.ss}`);
  console.log(`  Board : ${best.eval.summary}`);
  if (best.eval.topDrawTargets?.length) {
    console.log(`  Top Draw Hits (HOPT-deduped, 0 Mulcharmys): ${best.eval.topDrawTargets.map((t) => `${t.label} (${t.probPct}%)`).join(", ")}`);
  }
  if (top?.scaryHandtraps?.length) {
    console.log(`  Scary HT Warnings on Rec #1 (${top.label}): ${top.scaryHandtraps.map((h) => `${h.label} -${h.dropInt} INT (${h.usagePct}% usage)`).join(" | ")}`);
  }
  console.log(`  Path  : ${best.p.join(" -> ")}`);
}

console.log("\n=== 2. BRICK-RESCUE / UNBRICK DRAW LINES ===");
const brickHands = [
  {
    name: "Brick #1: Magicians' Souls + 2x TTT + Fuwalos + Purulia (0 engine starters -> Souls Draw 2!)",
    hand: ["Magicians' Souls", "Triple Tactics Talent", "Triple Tactics Talent", "Mulcharmy Fuwalos", "Mulcharmy Purulia"],
  },
  {
    name: "Brick #2: Witchcrafter Pittore + Fuwalos + Purulia + Ash + Nibiru (0 spells -> Pittore -> Artemis -> GY Draw 1!)",
    hand: ["Witchcrafter Pittore", "Mulcharmy Fuwalos", "Mulcharmy Purulia", "Ash Blossom & Joyous Spring", "Nibiru, the Primal Being"],
  },
  {
    name: "Brick #3: Magicians' Souls + Forbidden Crown + TTT + Ash + Fuwalos (Already holding Ash & Crown -> Unbrick + non-HOPT Imperm/Maxx C!)",
    hand: ["Magicians' Souls", "Forbidden Crown", "Triple Tactics Talent", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos"],
  },
];

for (const tc of brickHands) {
  const best = solveBestPro(tc.hand, 8, 4000);
  console.log(`\n[BRICK] ${tc.name}`);
  console.log(`  ProScore=${best.score} | Certain=${best.eval.certainInt} INT | Median=${best.eval.medianInt} INT | Ceiling(P90)=${best.eval.ceilingInt} INT | UNBRICK PROB=${(best.eval.unbrickProb * 100).toFixed(1)}% (Draws=${best.draws}+Mull=${best.mull})`);
  console.log(`  Top Draw Hits: ${(best.eval.topDrawTargets || []).map((t) => `${t.label} (${t.probPct}%)`).join(", ")}`);
  console.log(`  Rescue Path  : ${best.p.join(" -> ") || "No play"}`);
}
