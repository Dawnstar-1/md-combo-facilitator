// Automated EDOPro ocgcore.dll v11.0 Benchmark & Certification Suite
// Tests ALL 6 1-card Synchron starters + 15 realistic 5-card Synchron opening hands
// directly through Deep Beam Search -> REAL EDOPro ocgcore.dll verification!

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildDeckMeta,
  createInitialState,
  planNextOptionsDeepBeam,
} from "../src/state-planner.mjs";
import { loadArtCacheIndex } from "../src/deck-importer.mjs";
import { loadModel } from "../src/adversarial-solver.mjs";
import {
  verifyComboLineInOcg,
  getVerificationLogSummary,
  shutdownOcgWorker,
} from "../src/ocg-verifier.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const deck = JSON.parse(
  fs.readFileSync(path.join(ROOT, "data", "decks", "synchron-emergency.json"), "utf8")
);
const playSet = JSON.parse(
  fs.readFileSync(path.join(ROOT, "data", "plays", "synchron-emergency.json"), "utf8")
);
const artIndex = loadArtCacheIndex(path.join(ROOT, "data", "art-cache"));
const deckMeta = buildDeckMeta(deck);
const learnedModel = loadModel(path.join(ROOT, "data", "models"), "synchron-emergency");

// 1. All 6 1-Card Starters (with 4 inert filler handtraps in hand, matching website 1cc tests!)
const FILLERS = [
  "Ash Blossom & Joyous Spring",
  "Droll & Lock Bird",
  "Ghost Ogre & Snow Rabbit",
  "Mulcharmy Fuwalos",
];

const STARTER_BENCHMARKS = [
  { name: "1cc Assault Sonic Warrior (vs MDM Website 6 INT)", hand: ["Assault Sonic Warrior", ...FILLERS] },
  { name: "1cc Stardust Synchron", hand: ["Stardust Synchron", ...FILLERS] },
  { name: "1cc Junk Meister", hand: ["Junk Meister", ...FILLERS] },
  { name: "1cc Emergency Teleport", hand: ["Emergency Teleport", ...FILLERS] },
  { name: "1cc Full-Speed Warrior", hand: ["Full-Speed Warrior", ...FILLERS] },
  { name: "1cc Junk Armor", hand: ["Junk Armor", ...FILLERS] },
  { name: "1cc Duel Evolution - Assault Zone", hand: ["Duel Evolution - Assault Zone", ...FILLERS] },
  { name: "1cc Reinforcement of the Army", hand: ["Reinforcement of the Army", ...FILLERS] },
];

// 2. Diverse 5-card realistic Synchron opening hands (including user's actual MD screenshots!)
const REAL_HANDS = [
  {
    name: "User MD Hand #1 (Stardust + 2x Emergency)",
    hand: ["Ash Blossom & Joyous Spring", "Stardust Synchron", "Fydraulis Harmonia", "Synchro Emergency", "Synchro Emergency"],
  },
  {
    name: "User MD Hand #2 (Meister + E-Tele + Assault Sync)",
    hand: ["Assault Synchron", "Ghost Ogre & Snow Rabbit", "Mulcharmy Purulia", "Junk Meister", "Emergency Teleport"],
  },
  {
    name: "User MD Hand #3 (Full-Speed + Starjunk + Duel Evo)",
    hand: ["Full-Speed Warrior", "Ghost Ogre & Snow Rabbit", "Starjunk Synchron", "Mulcharmy Fuwalos", "Duel Evolution - Assault Zone"],
  },
  {
    name: "User MD Hand #4 (Assault Sonic + Starjunk + 3 HT)",
    hand: ["Droll & Lock Bird", "Assault Sonic Warrior", "Ash Blossom & Joyous Spring", "Starjunk Synchron", "Fydraulis Harmonia"],
  },
  {
    name: "User MD Hand #5 (Junk Synchron + Emergency + 3 HT)",
    hand: ["Junk Synchron", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos", "Fydraulis Harmonia", "Synchro Emergency"],
  },
  {
    name: "2-Card Starter: ROTA + Junk Meister",
    hand: ["Reinforcement of the Army", "Junk Meister", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos", "Crossout Designator"],
  },
  {
    name: "2-Card Starter: Psi-Reflector + Starjunk Synchron",
    hand: ["Psi-Reflector", "Starjunk Synchron", "Ghost Ogre & Snow Rabbit", "Droll & Lock Bird", "Synchro Emergency"],
  },
  {
    name: "2-Card Starter: Junk Armor + Synchro Fellowship",
    hand: ["Junk Armor", "Synchro Fellowship", "Ash Blossom & Joyous Spring", "Mulcharmy Purulia", "Fydraulis Harmonia"],
  },
  {
    name: "2-Card Starter: Assault Sonic + Drew 1-of Scrap Synchron!",
    hand: ["Assault Sonic Warrior", "Scrap Synchron", "Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Ghost Ogre & Snow Rabbit"],
  },
  {
    name: "2-Card Starter: E-Tele + Junk Signal",
    hand: ["Emergency Teleport", "Junk Signal", "Ash Blossom & Joyous Spring", "Mulcharmy Fuwalos", "Ghost Ogre & Snow Rabbit"],
  },
];

const ALL_TESTS = [...STARTER_BENCHMARKS, ...REAL_HANDS];

console.log(`================================================================================`);
console.log(`REAL EDOPRO OCGCORE.DLL v11.0 CERTIFICATION BENCHMARK (${ALL_TESTS.length} HANDS)`);
console.log(`================================================================================\n`);

let passedTop1 = 0;
let passedAny = 0;
const failureReasons = new Map();

for (const tc of ALL_TESTS) {
  const st = createInitialState(tc.hand, deck);
  const deep = planNextOptionsDeepBeam(st, playSet, deckMeta, artIndex, {
    beamWidth: 120,
    maxDepth: 24,
    maxMs: 3600,
  });

  const opts = deep.options || [];
  if (opts.length === 0) {
    console.log(`[EMPTY] ${tc.name}: No plays suggested.`);
    continue;
  }

  let anyPass = false;
  let top1Pass = false;
  let bestVerified = null;

  for (let oi = 0; oi < Math.min(3, opts.length); oi++) {
    const opt = opts[oi];
    const unitIds = opt.projectedPathUnitIds && opt.projectedPathUnitIds.length > 0
      ? opt.projectedPathUnitIds
      : [opt.unitId];

    const ver = await verifyComboLineInOcg({
      deck,
      handNames: tc.hand,
      unitIds,
      playSet,
      deckMeta,
      artIndex,
      claimedInt: opt.certainInt,
      source: `benchmark:${tc.name}`,
      logResult: true,
    });

    if (ver.ok) {
      anyPass = true;
      if (oi === 0) top1Pass = true;
      if (!bestVerified || ver.realOcgInt > bestVerified.realOcgInt) bestVerified = { oi, opt, ver };
    } else {
      const key = `${ver.failUnitId}: ${String(ver.failReason || "").slice(0, 110)}`;
      failureReasons.set(key, (failureReasons.get(key) || 0) + 1);
    }

    if (oi === 0) {
      const tag = ver.ok ? "✓ PASS" : "✗ FAIL";
      console.log(`${tag} | ${tc.name}`);
      console.log(`       Top#1 Claimed=${opt.certainInt} INT | RealOCG=${ver.realOcgInt} INT (${ver.stepsPassed}/${ver.totalSteps} steps, ${ver.elapsedMs}ms)`);
      if (ver.ok) {
        console.log(`       Zones: [${ver.zoneLayout.join(" | ")}]${ver.stLayout.length ? ` + ST:[${ver.stLayout.join(", ")}]` : ""}`);
      } else {
        console.log(`       FAIL Step ${ver.failStep} (${ver.failUnitId}): ${ver.failReason}`);
      }
    }
  }

  if (top1Pass) passedTop1++;
  if (anyPass) {
    passedAny++;
    if (!top1Pass && bestVerified) {
      console.log(`       ↳ Alt #${bestVerified.oi + 1} PASSED: RealOCG=${bestVerified.ver.realOcgInt} INT [${bestVerified.ver.zoneLayout.join(" | ")}]`);
    }
  }
}

console.log(`\n================================================================================`);
console.log(`SUMMARY: Top-1 PASS = ${passedTop1}/${ALL_TESTS.length} (${((passedTop1 / ALL_TESTS.length) * 100).toFixed(1)}%) | Any Top-3 PASS = ${passedAny}/${ALL_TESTS.length} (${((passedAny / ALL_TESTS.length) * 100).toFixed(1)}%)`);
if (failureReasons.size > 0) {
  console.log(`\nTOP FAILURE CAUSES IN REAL OCGCORE.DLL:`);
  const sorted = [...failureReasons.entries()].sort((a, b) => b[1] - a[1]);
  for (const [reason, cnt] of sorted) {
    console.log(`  (${cnt}x) ${reason}`);
  }
}
const summary = getVerificationLogSummary(5);
console.log(`\nAudit Log (data/ocg-verification-log.jsonl): total=${summary.total} passed=${summary.passed} failed=${summary.failed} (${summary.passRatePct}%)`);
console.log(`================================================================================`);

shutdownOcgWorker();
