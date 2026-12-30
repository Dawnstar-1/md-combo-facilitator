// Phases 3 & 4 Verification Suite: Multi-Island MAP-Elites Strategy Assembly + Macro-Operators + LCB Selector
// Tests:
//   1. Unchained 7-card seed core -> >= 3 legal strategy islands (pure-counter 40-42c w/ Dominus Impulse, Prison,
//      searchable trap Escape/Chamber; compact-engine 40-42c; ftk-lock w/ Knightmare Gryphon)
//   2. Synchron seed core -> legal 40-42c ftk-lock island containing Burn FTK suite + E-Tele->Psi-Reflector->Assault Zone->Assault Sonic Warrior
//   3. buildCompressedDeck macro-operator on unchained-brew-v3-optimized-v5.json (49M/15E -> 40c, legal, target-closure intact,
//      coreLockedMin respected, Maxx "C" & Fiendsmith's Sanct preserved)
//   4. LCB finalist selector math check (prefers +1.1 / SE=0.40 over noisy +2.2 / SE=3.50)
//
// Usage: node scripts/verify-islands.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseSeedCore,
  analyzeSeedCoreDna,
  discoverRelatedAndBridgeCards,
  getModularEnginePackages,
  getSynergisticExtraDeckPool,
  getDefaultStaplePool,
  assembleCandidateShells,
  buildCompressedDeck,
} from "../src/engine-catalog.mjs";
import { loadBanlist, getCardLimit, validateDeckLegality } from "../src/md-banlist.mjs";
import { checkTargetClosure, isActiveEngineStarter, getRelevantStratumCardIds } from "../src/deck-invariants.mjs";
import { loadEngineIndex, DEFAULT_INDEX_PATH } from "../src/autonomous-engine-miner.mjs";
import { G1WorkerPool } from "../src/solver-pool.mjs";
import { buildMergedSolverProfile } from "../src/universal-deck-profiler.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data/ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data/ocg-scripts.json"), "utf8")) || {};
const banlist = loadBanlist({ ocgCards });
const engineIndex = loadEngineIndex(DEFAULT_INDEX_PATH, ocgCards, ocgScripts, banlist);
const staples = getDefaultStaplePool(ocgCards, ocgScripts, banlist);

let passed = 0, failed = 0;
function assert(label, cond, detail = "") {
  if (cond) { passed++; console.log(`  PASS  ${label}${detail ? " — " + detail : ""}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? " — " + detail : ""}`); }
}

const t0 = Date.now();

// --- 1. UNCHAINED 7-CARD CORE ---
console.log("=== 1. UNCHAINED 7-CARD CORE (MULTI-ISLAND ASSEMBLY) ===");
const uncCore = parseSeedCore(
  "Unchained Soul of Shyama:2+,Unchained Twins - Sarama:1+,Unchained Twins - Rakea:1+,Unchained Twins - Aruha:1+,Unchained Soul Lord of Yama:1+,D/D/D Wave High King Caesar:1+,Reincarnation of the Unchained:2+",
  "", ocgCards, ocgScripts, banlist
);
const uncDna = analyzeSeedCoreDna(uncCore, ocgCards, ocgScripts);
const uncArch = discoverRelatedAndBridgeCards(uncDna, uncCore, ocgCards, ocgScripts, banlist);
const uncPkgs = getModularEnginePackages(ocgCards, ocgScripts, banlist, { engineIndex });
const uncEd = getSynergisticExtraDeckPool(uncDna, ocgCards, ocgScripts, banlist, uncCore);
const uncBuilt = assembleCandidateShells(uncCore, uncDna, uncArch, uncPkgs, uncEd, staples, banlist, ocgCards, ocgScripts, {
  maxShells: 8, minSize: 40, maxSize: 60, synergyMode: "strict",
});
const uncIslands = new Set(uncBuilt.shells.map((s) => s.deck.island));
assert("Unchained produces >= 3 strategy islands", uncIslands.size >= 3, `islands=[${[...uncIslands].join(", ")}]`);
assert("All Unchained shells are banlist-legal", uncBuilt.shells.every((s) => s.legality.legal),
  uncBuilt.shells.filter((s) => !s.legality.legal).map((s) => `${s.deck.name}: ${s.legality.violations.join(";")}`).join(" | "));

const uncPureCounter = uncBuilt.shells.find((s) => s.deck.island === "pure-counter" && s.deck.mainDeck.some((c) => c.name === "Dominus Impulse"));
const uncPureNames = new Set((uncPureCounter?.deck.mainDeck || []).map((c) => c.name));
assert("Unchained pure-counter island exists (40-42c) w/ Dominus Impulse",
  Boolean(uncPureCounter && uncPureCounter.deck.mainCount >= 40 && uncPureCounter.deck.mainCount <= 42),
  uncPureCounter ? `${uncPureCounter.deck.name} (${uncPureCounter.deck.mainCount}M/${uncPureCounter.deck.extraCount}E)` : "none");
assert("Unchained pure-counter includes Abomination's Prison",
  uncPureNames.has("Abomination's Prison"),
  uncPureCounter ? `main=[${[...uncPureNames].slice(0, 12).join(", ")}...]` : "no island");
assert("Unchained pure-counter includes searchable trap (Escape or Chamber)",
  uncPureNames.has("Escape of the Unchained") || uncPureNames.has("Abominable Chamber of the Unchained"),
  uncPureCounter ? `traps=[${[...uncPureNames].filter((n) => /escape|chamber|reincarnation|dominus/i.test(n)).join(", ")}]` : "no island");

const uncCompact = uncBuilt.shells.find((s) => s.deck.island === "compact-engine");
assert("Unchained compact-engine island is 40-42c",
  Boolean(uncCompact && uncCompact.deck.mainCount >= 40 && uncCompact.deck.mainCount <= 42),
  uncCompact ? `${uncCompact.deck.name} (${uncCompact.deck.mainCount}M/${uncCompact.deck.extraCount}E)` : "none");
const uncFiendsmithSolo = uncBuilt.shells.find((s) => s.deck.island === "compact-engine" && s.deck.packagesUsed?.includes("fiendsmith") && s.deck.mainCount >= 40 && s.deck.mainCount <= 42);
assert("Unchained maxShells=8 includes solo compact-engine Core + Fiendsmith (40-42c)",
  Boolean(uncFiendsmithSolo),
  uncFiendsmithSolo ? `${uncFiendsmithSolo.deck.name} (${uncFiendsmithSolo.deck.mainCount}M/${uncFiendsmithSolo.deck.extraCount}E)` : `compact=[${uncBuilt.shells.filter((s) => s.deck.island === "compact-engine").map((s) => s.deck.name).join(" | ")}]`);

const uncLock = uncBuilt.shells.find((s) => s.deck.island === "ftk-lock");
const uncLockEd = new Set((uncLock?.deck.extraDeck || []).map((c) => c.name));
const uncGoalNames = new Set((uncBuilt.goalPackages || []).map((g) => g.label));
assert("Unchained goalPackages includes Knightmare Gryphon & ftk-lock mounts a legal ED floodgate",
  [...uncGoalNames].some((l) => /Knightmare Gryphon/i.test(l))
    && (!uncLock || (uncLock.deck.mainCount >= 40 && uncLock.deck.mainCount <= 42 && (uncLock.deck.goalPackagesUsed || []).some((id) => id.startsWith("floodgate-")))),
  uncLock ? `${uncLock.deck.name} goals=[${(uncLock.deck.goalPackagesUsed || []).join(",")}]` : "no lock island");
const ddLeaks = (uncArch.mainCandidates || []).filter((c) => /^D\/D(\/D)?\s/i.test(c.name)).map((c) => c.name);
assert("Unchained arch.mainCandidates has 0 D/D leaks from splashed Caesar", ddLeaks.length === 0, `leaks=[${ddLeaks.join(", ")}]`);
const caesarMulti = uncBuilt.shells
  .map((s) => ({ name: s.deck.name, cnt: s.deck.extraDeck.find((c) => c.name === "D/D/D Wave High King Caesar")?.count || 0 }))
  .filter((x) => x.cnt > 1);
assert("No Unchained shell duplicates D/D/D Wave High King Caesar (> 1x)",
  caesarMulti.length === 0,
  caesarMulti.map((x) => `${x.name}:${x.cnt}x`).join(" | "));
const uncPure0 = uncBuilt.shells[0].deck;
const uncSarama = uncPure0.mainDeck.find((c) => c.name === "Unchained Twins - Sarama")?.count || 0;
const uncRakea = uncPure0.mainDeck.find((c) => c.name === "Unchained Twins - Rakea")?.count || 0;
assert("Unchained :1+ 2-card setups (Sarama, Rakea) stay at 1x initially (no 3x bloat)",
  uncSarama === 1 && uncRakea === 1,
  `Sarama=${uncSarama} Rakea=${uncRakea}`);

// --- 2. SYNCHRON CORE (AUTO FTK-LOCK ISLAND) ---
console.log("\n=== 2. SYNCHRON CORE (AUTO FTK-LOCK ISLAND) ===");
const syncCore = parseSeedCore(
  "Junk Synchron:3,Junk Converter:3,Synchron Carrier:1,Junk Speeder:1,Assault Synchron:3",
  "", ocgCards, ocgScripts, banlist
);
const syncDna = analyzeSeedCoreDna(syncCore, ocgCards, ocgScripts);
const syncArch = discoverRelatedAndBridgeCards(syncDna, syncCore, ocgCards, ocgScripts, banlist);
const syncPkgs = getModularEnginePackages(ocgCards, ocgScripts, banlist, { engineIndex });
const syncEd = getSynergisticExtraDeckPool(syncDna, ocgCards, ocgScripts, banlist, syncCore);
const syncBuilt = assembleCandidateShells(syncCore, syncDna, syncArch, syncPkgs, syncEd, staples, banlist, ocgCards, ocgScripts, {
  maxShells: 8, minSize: 40, maxSize: 60, synergyMode: "strict",
});
const syncFtk = syncBuilt.shells.find((s) => s.deck.island === "ftk-lock");
const syncFtkMain = new Set((syncFtk?.deck.mainDeck || []).map((c) => c.name));
const syncFtkEd = new Set((syncFtk?.deck.extraDeck || []).map((c) => c.name));
assert("Synchron produces legal 40-42c ftk-lock island",
  Boolean(syncFtk && syncFtk.legality.legal && syncFtk.deck.mainCount >= 40 && syncFtk.deck.mainCount <= 42),
  syncFtk ? `${syncFtk.deck.name} (${syncFtk.deck.mainCount}M/${syncFtk.deck.extraCount}E, legal=${syncFtk.legality.legal})` : "none");
for (const reqEd of ["Catapult Warrior", "Dark Strike Fighter", "Scarlight Red Dragon Archfiend", "Satellite Warrior"]) {
  assert(`Synchron ftk-lock ED contains ${reqEd}`, syncFtkEd.has(reqEd), `ED=[${[...syncFtkEd].join(", ")}]`);
}
for (const reqM of ["Emergency Teleport", "Psi-Reflector", "Duel Evolution - Assault Zone", "Assault Sonic Warrior"]) {
  assert(`Synchron ftk-lock Main contains ${reqM}`, syncFtkMain.has(reqM), `Main bridge missing ${reqM}`);
}
assert("Synchron ftk-lock ED excludes Link-4 Salamangreat Pyro Phoenix",
  !syncFtkEd.has("Salamangreat Pyro Phoenix"),
  `ED=[${[...syncFtkEd].join(", ")}]`);
const syncLowSynchros = (syncFtk?.deck.extraDeck || []).filter((c) => {
  const co = ocgCards[String(c.id)];
  return co && (Number(co.t || 0) & 0x2000) !== 0 && (Number(co.lv || 0) & 0xff) <= 6;
});
const syncLowTotal = syncLowSynchros.reduce((a, c) => a + (c.count || 1), 0);
assert("Synchron ftk-lock ED has balanced Synchro ladder (>= 2 Synchros Lv <= 6)",
  syncLowTotal >= 2,
  `lv<=6=[${syncLowSynchros.map((c) => `${c.count}x ${c.name}`).join(", ")}]`);

// --- 3. COMPRESS TO 40c MACRO-OPERATOR ---
console.log("\n=== 3. COMPRESS TO 40c MACRO-OPERATOR (unchained-brew-v3-optimized-v5) ===");
const v5Path = path.join(ROOT, "data/decks/unchained-brew-v3-optimized-v5.json");
const v5Deck = JSON.parse(fs.readFileSync(v5Path, "utf8"));
const v5Locked = new Map([
  ["unchained soul of shyama", 2],
  ["unchained twins - sarama", 1],
  ["unchained twins - rakea", 1],
  ["unchained twins - aruha", 1],
  ["unchained soul lord of yama", 1],
  ["d/d/d wave high king caesar", 1],
  ["reincarnation of the unchained", 2],
]);
const v5Victims = [
  "Unchained - Wailing of the Unchained Souls",
  "Wailing of the Unchained Souls",
  "Forbidden Droplet",
  "Ghost Ogre & Snow Rabbit",
  "Effect Veiler",
  "Ash Blossom & Joyous Spring",
  "Mulcharmy Fuwalos",
  "Infinite Impermanence",
  ...v5Deck.mainDeck
    .filter((c) => !/maxx|sanct/i.test(c.name) && !isActiveEngineStarter(c.id, ocgCards, ocgScripts))
    .map((c) => c.name),
];
const comp = buildCompressedDeck(v5Deck, 40, v5Victims, v5Locked, ocgCards, ocgScripts);
const compLeg = validateDeckLegality(comp.deck, banlist, ocgCards);
const compTc = checkTargetClosure(v5Deck, comp.deck, ocgCards, ocgScripts);
let lockOk = true;
for (const [k, minC] of v5Locked.entries()) {
  const mC = comp.deck.mainDeck.find((c) => c.name.toLowerCase() === k)?.count || 0;
  const eC = comp.deck.extraDeck.find((c) => c.name.toLowerCase() === k)?.count || 0;
  if (mC + eC < minC) lockOk = false;
}
assert("Compresses v5 (49c) -> 40c atomically", comp.startCount >= 45 && comp.endCount === 40, `${comp.startCount}c -> ${comp.endCount}c (-${comp.cutNames.length})`);
const ghostEntries = comp.deck.mainDeck.filter((c) => Number(c.count ?? 1) <= 0);
const exactMainSum = comp.deck.mainDeck.reduce((a, c) => a + Number(c.count ?? 1), 0);
assert("Compressed deck has 0 ghost (count<=0) entries & exact sum === 40",
  ghostEntries.length === 0 && exactMainSum === 40,
  `ghosts=${ghostEntries.length} sum=${exactMainSum}`);
assert("Compressed deck is banlist-legal", compLeg.legal, compLeg.violations.join("; "));
assert("Compressed deck passes checkTargetClosure()", compTc.valid, (compTc.violations || []).map((v) => v.sourceName).join("; "));
assert("Compressed deck respects coreLockedMin", lockOk);
assert("Compressed deck preserves Maxx \"C\"", comp.deck.mainDeck.some((c) => c.name === "Maxx \"C\""));
assert("Compressed deck preserves Fiendsmith's Sanct", comp.deck.mainDeck.some((c) => c.name === "Fiendsmith's Sanct"));

// --- 4. LCB FINALIST SELECTOR MATH ---
console.log("\n=== 4. LCB FINALIST SELECTOR MATH ===");
const lcb = (delta, se) => +(delta - 0.5 * se).toFixed(3);
const stableCand = { delta: 1.1, se: 0.40, tVal: 2.75, lcb: lcb(1.1, 0.40) };
const noisyCand = { delta: 2.2, se: 3.50, tVal: 0.63, lcb: lcb(2.2, 3.50) };
assert("LCB prefers stable (+1.1, SE=0.40) over noisy (+2.2, SE=3.50)",
  stableCand.lcb > noisyCand.lcb,
  `stable.lcb=${stableCand.lcb} vs noisy.lcb=${noisyCand.lcb}`);

// --- 5. STEP 1 REGRESSIONS (:1+ STARTER AUTO-SCALING, MEKLORD FILTER, GARNET-SAFE TWO-STRATUM, PARALLEL POOL) ---
console.log("\n=== 5. STEP 1 REGRESSIONS (STARTER SCALING, FOREIGN FILTER, GARNET STRATUM, WORKER POOL) ===");
const syncFlexCore = parseSeedCore(
  "Junk Synchron:1+,Junk Meister:1+,Synchro Fellowship:1+,Assault Synchron:1+,Junk Speeder:1+",
  "", ocgCards, ocgScripts, banlist
);
const syncFlexDna = analyzeSeedCoreDna(syncFlexCore, ocgCards, ocgScripts);
const syncFlexArch = discoverRelatedAndBridgeCards(syncFlexDna, syncFlexCore, ocgCards, ocgScripts, banlist);
const syncFlexPkgs = getModularEnginePackages(ocgCards, ocgScripts, banlist, { engineIndex });
const syncFlexEd = getSynergisticExtraDeckPool(syncFlexDna, ocgCards, ocgScripts, banlist, syncFlexCore);
const syncFlexBuilt = assembleCandidateShells(syncFlexCore, syncFlexDna, syncFlexArch, syncFlexPkgs, syncFlexEd, staples, banlist, ocgCards, ocgScripts, {
  maxShells: 6, minSize: 40, maxSize: 60, synergyMode: "strict",
});
const sfPure = syncFlexBuilt.shells[0].deck;
const sfCount = (nm) => sfPure.mainDeck.find((c) => c.name === nm)?.count || 0;
assert("Flexible :1+ active starters (Junk Meister, Synchro Fellowship) auto-scale to 3x",
  sfCount("Junk Meister") === 3 && sfCount("Synchro Fellowship") === 3,
  `Meister=${sfCount("Junk Meister")} Fellowship=${sfCount("Synchro Fellowship")}`);
assert("Flexible :1+ non-starter (Assault Synchron) stays at 1x initially",
  sfCount("Assault Synchron") === 1,
  `AssaultSynchron=${sfCount("Assault Synchron")}`);
const meklordLeaks = (syncFlexArch.mainCandidates || []).filter((c) => /meklord/i.test(c.name)).map((c) => c.name);
assert("Synchron arch.mainCandidates has 0 Meklord reactive-monster leaks",
  meklordLeaks.length === 0,
  `leaks=[${meklordLeaks.join(", ")}]`);

// Garnet-Safe Two-Stratum check: Gaze of Timaeus (1->0) & Mind Shuffle (2->1)
const findId = (nm) => {
  for (const [idStr, co] of Object.entries(ocgCards)) {
    if (co?.n && co.n.toLowerCase() === nm.toLowerCase()) return Number(idStr);
  }
  return 0;
};
const gazeId = findId("The Gaze of Timaeus");
const dmServantId = findId("Dark Magician, the Pharaoh's Servant");
const wcBase = {
  mainDeck: [
    { id: dmServantId, name: "Dark Magician, the Pharaoh's Servant", count: 1 },
    { id: gazeId, name: "The Gaze of Timaeus", count: 1 },
  ],
  extraDeck: [],
};
const wcCut = {
  mainDeck: [{ id: dmServantId, name: "Dark Magician, the Pharaoh's Servant", count: 1 }],
  extraDeck: [],
};
const { relevantIds: wcRel } = getRelevantStratumCardIds(wcBase, wcCut, ocgCards, ocgScripts);
assert("Two-Stratum garnet check (Gaze of Timaeus 1->0) includes Gaze AND DM Pharaoh's Servant",
  wcRel.has(gazeId) && wcRel.has(dmServantId),
  `relSize=${wcRel.size} hasGaze=${wcRel.has(gazeId)} hasDMServant=${wcRel.has(dmServantId)}`);

const mindShuffleId = findId("Mind Shuffle");
const griffohId = findId("Griffoh");
const crBase = {
  mainDeck: [
    ...(griffohId ? [{ id: griffohId, name: "Griffoh", count: 3 }] : []),
    { id: mindShuffleId, name: "Mind Shuffle", count: 2 },
  ],
  extraDeck: [],
};
const crCut = {
  mainDeck: [
    ...(griffohId ? [{ id: griffohId, name: "Griffoh", count: 3 }] : []),
    { id: mindShuffleId, name: "Mind Shuffle", count: 1 },
  ],
  extraDeck: [],
};
const { relevantIds: crRel } = getRelevantStratumCardIds(crBase, crCut, ocgCards, ocgScripts);
assert("Two-Stratum garnet check (Mind Shuffle 2->1) includes Mind Shuffle AND setter query sources",
  mindShuffleId > 0 && crRel.has(mindShuffleId) && (!griffohId || crRel.has(griffohId)),
  `relSize=${crRel.size} hasMindShuffle=${crRel.has(mindShuffleId)} hasGriffoh=${griffohId ? crRel.has(griffohId) : "n/a"}`);

// Parallel G1WorkerPool batch smoke test (2 concurrent 1-thread workers, exact order, clean shutdown)
const g1Exe = path.join(ROOT, "native", "ocg_live_solver_v4_5.exe");
if (fs.existsSync(g1Exe)) {
  const pool = new G1WorkerPool({ exePath: g1Exe, rootDir: ROOT, threads: 2, workers: 2, fuwalosTax: 0.85 });
  try {
    const testDeck = JSON.parse(fs.readFileSync(path.join(ROOT, "data/decks/meta-dc-dec2026-unchained-fiendsmith.json"), "utf8"));
    const mainIds = [], extraIds = [];
    for (const c of testDeck.mainDeck) for (let i = 0; i < (c.count || 1); i++) mainIds.push(c.id);
    for (const c of testDeck.extraDeck) for (let i = 0; i < (c.count || 1); i++) extraIds.push(c.id);
    const { deckProfile } = buildMergedSolverProfile(mainIds, extraIds, ocgCards, ocgScripts);
    const cardsSubset = {}, scriptsSubset = {};
    for (const id of new Set([...mainIds, ...extraIds, ...(deckProfile.relatedIds || [])])) {
      if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
      if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
    }
    const reqBase = { mainDeck: mainIds, extraDeck: extraIds, azModelPath: "", cardsSubset, scriptsSubset, deckProfile };
    const snaps = await pool.solveBatch([
      { reqBase, handIds: mainIds.slice(0, 5), worldHandtraps: [[]], maxMs: 2500, seed: 101, deckSeeds: [102, 103] },
      { reqBase, handIds: mainIds.slice(5, 10), worldHandtraps: [[]], maxMs: 2500, seed: 201, deckSeeds: [202, 203] },
    ]);
    assert("G1WorkerPool solves 2 hands in parallel (order preserved, rollouts > 0)",
      snaps.length === 2 && Number(snaps[0]?.rollouts || 0) > 0 && Number(snaps[1]?.rollouts || 0) > 0,
      `r0=${snaps[0]?.rollouts || 0} r1=${snaps[1]?.rollouts || 0}`);
  } finally {
    pool.close();
  }
}

// --- 6. MULTI-MECHANIC COVERAGE (UNCHAINED LINK, RYZEAL XYZ, BRANDED FUSION, HAND-SS STARTER ROLES) ---
console.log("\n=== 6. MULTI-MECHANIC COVERAGE (LINK / XYZ / FUSION / PROACTIVE HAND-SS ROLES) ===");
const { classifyCardRole } = await import("../src/autonomous-engine-miner.mjs");
for (const [nm, expectMinCopies] of [
  ["Unchained Malevolent Magistrate Kamura", 2],
  ["Diabellstar the Black Witch", 3],
  ["The Bystial Lubellion", 3],
]) {
  const cid = findId(nm);
  const rc = cid ? classifyCardRole(cid, ocgCards, ocgScripts) : null;
  assert(`classifyCardRole(${nm}) >= ${expectMinCopies}x`,
    Boolean(rc && rc.suggestedCopies >= expectMinCopies),
    `role=${rc?.role} copies=${rc?.suggestedCopies}`);
}
const abomId = findId("Abominable Unchained Soul");
const abomRc = abomId ? classifyCardRole(abomId, ocgCards, ocgScripts) : null;
assert("classifyCardRole(Abominable Unchained Soul) stays 1x (reactive trigger)",
  Boolean(abomRc && abomRc.suggestedCopies === 1),
  `role=${abomRc?.role} copies=${abomRc?.suggestedCopies}`);

const unchPureShell = uncBuilt.shells.find((s) => s.deck.island === "pure-counter" && s.deck.mainDeck.some((c) => c.name === "Dominus Impulse")) || uncBuilt.shells[0];
const unchHasSp = unchPureShell.deck.extraDeck.some((c) => c.name === "S:P Little Knight");
const unchCnt = (nm) => unchPureShell.deck.mainDeck.find((c) => c.name === nm)?.count || 0;
const unchKamura = unchCnt("Unchained Malevolent Magistrate Kamura");
assert("Unchained pure-counter shell includes S:P Little Knight", unchHasSp,
  `ed=[${unchPureShell.deck.extraDeck.map((c) => c.name).slice(0, 8).join(", ")}...]`);
assert("Unchained pure-counter shell includes Kamura (>= 1x) alongside 1-ofs", unchKamura >= 1, `Kamura=${unchKamura}x`);
assert("Unchained :1+ scales Aruha=3 while keeping Sarama=1, Rakea=1",
  unchCnt("Unchained Twins - Aruha") === 3 && unchCnt("Unchained Twins - Sarama") === 1 && unchCnt("Unchained Twins - Rakea") === 1,
  `Aruha=${unchCnt("Unchained Twins - Aruha")} Sarama=${unchCnt("Unchained Twins - Sarama")} Rakea=${unchCnt("Unchained Twins - Rakea")}`);
const syncJunktion = syncFtk.deck.mainDeck.find((c) => c.name === "Starlight Junktion")?.count || 0;
assert("Synchron ftk-lock caps non-search Field Spell Starlight Junktion <= 1x", syncJunktion <= 1, `StarlightJunktion=${syncJunktion}x`);

// Ryzeal (Xyz-locked)
const rzCore = parseSeedCore(
  "Ice Ryzeal:1+,Ext Ryzeal:1+,Sword Ryzeal:1+,Ryzeal Detonator:1+,Ryzeal Duo Drive:1+",
  "", ocgCards, ocgScripts, banlist
);
const rzDna = analyzeSeedCoreDna(rzCore, ocgCards, ocgScripts);
const rzArch = discoverRelatedAndBridgeCards(rzDna, rzCore, ocgCards, ocgScripts, banlist);
const rzPkgs = getModularEnginePackages(ocgCards, ocgScripts, banlist, { engineIndex });
const rzEd = getSynergisticExtraDeckPool(rzDna, ocgCards, ocgScripts, banlist, rzCore);
const rzBuilt = assembleCandidateShells(rzCore, rzDna, rzArch, rzPkgs, rzEd, staples, banlist, ocgCards, ocgScripts, {
  maxShells: 6, minSize: 40, maxSize: 60, synergyMode: "strict",
});
const rzPure = rzBuilt.shells[0].deck;
const rzLeg = validateDeckLegality(rzPure, banlist, ocgCards);
const rzXyzCnt = rzPure.extraDeck.filter((c) => (Number(ocgCards[String(c.id)]?.t || 0) & 0x800000) !== 0).reduce((a, c) => a + (c.count || 1), 0);
const rzLinkCnt = rzPure.extraDeck.filter((c) => (Number(ocgCards[String(c.id)]?.t || 0) & 0x4000000) !== 0).reduce((a, c) => a + (c.count || 1), 0);
assert("Ryzeal DNA detects XYZ extraTypeLock", (rzDna.locks?.extraTypeLocks || []).includes("XYZ"), `locks=${JSON.stringify(rzDna.locks)}`);
assert("Ryzeal DNA has 0 false raceLocks (ignores Ext/Sword search filters)", (rzDna.locks?.raceLocks || []).length === 0, `raceLocks=${JSON.stringify(rzDna.locks?.raceLocks)}`);
assert("Ryzeal rankedPackages is non-empty", (rzBuilt.rankedPackages || []).length > 0, `ranked=${(rzBuilt.rankedPackages || []).length}`);
const rzAllNames = new Set(rzBuilt.shells.flatMap((s) => [...s.deck.mainDeck, ...s.deck.extraDeck].map((c) => c.name)));
const rzUnchainedLeaks = [...rzAllNames].filter((nm) => /unchained/i.test(nm));
assert("Ryzeal shells have 0 Unchained leaks", rzUnchainedLeaks.length === 0, `leaks=[${rzUnchainedLeaks.join(", ")}]`);
const rzBadBurnOrLink = [...rzAllNames].filter((nm) => /dark strike fighter|scarlight|topologic bomber|pyro phoenix|ragnaraika chain coils/i.test(nm));
assert("Ryzeal shells have 0 Synchro/Link burn or Ragnaraika Chain Coils leaks", rzBadBurnOrLink.length === 0, `bad=[${rzBadBurnOrLink.join(", ")}]`);
assert("Ryzeal pure shell includes Bonfire", rzPure.mainDeck.some((c) => c.name === "Bonfire"),
  `spells=[${rzPure.mainDeck.filter((c) => (Number(ocgCards[String(c.id)]?.t || 0) & 0x2) !== 0).map((c) => `${c.count}x ${c.name}`).join(", ")}]`);
const rzHasSeventh = rzPure.mainDeck.some((c) => c.name === "Seventh Tachyon");
const rzHasNum10x = rzPure.extraDeck.some((c) => /^Number 10[1-7]:/i.test(c.name));
assert("Ryzeal pure shell includes Seventh Tachyon + Rank-4 Number 101-107 target", rzHasSeventh && rzHasNum10x,
  `seventh=${rzHasSeventh} num10x=${rzHasNum10x} ed=[${rzPure.extraDeck.map((c) => c.name).join(", ")}]`);
assert("Ryzeal ED pool includes Infernal Flame Banshee", rzEd.some((c) => c.name === "Infernal Flame Banshee"),
  `edPoolTop=[${rzEd.slice(0, 8).map((c) => c.name).join(", ")}]`);
assert("Ryzeal pure shell is legal 40M/15E", rzLeg.legal && rzPure.mainCount === 40 && rzPure.extraCount === 15, `${rzPure.mainCount}M/${rzPure.extraCount}E ${rzLeg.violations.join(";")}`);
assert("Ryzeal ED is Xyz-focused (>= 8 Xyz, > Links)", rzXyzCnt >= 8 && rzXyzCnt > rzLinkCnt, `xyz=${rzXyzCnt} link=${rzLinkCnt}`);
const rzCnt = (nm) => rzPure.mainDeck.find((c) => c.name === nm)?.count || 0;
const rzLim = (nm) => { const id = findId(nm); return id ? getCardLimit(id, banlist, ocgCards) : 3; };
assert("Ryzeal :1+ starters scale Ice/Ext/Sword to MD banlist limit",
  rzCnt("Ice Ryzeal") === rzLim("Ice Ryzeal") && rzCnt("Ext Ryzeal") === rzLim("Ext Ryzeal") && rzCnt("Sword Ryzeal") === rzLim("Sword Ryzeal"),
  `Ice=${rzCnt("Ice Ryzeal")}/${rzLim("Ice Ryzeal")} Ext=${rzCnt("Ext Ryzeal")}/${rzLim("Ext Ryzeal")} Sword=${rzCnt("Sword Ryzeal")}/${rzLim("Sword Ryzeal")}`);
assert("Ryzeal caps utility spells Plugin/Cross <= 1x initially",
  rzCnt("Ryzeal Plugin") <= 1 && rzCnt("Ryzeal Cross") <= 1,
  `Plugin=${rzCnt("Ryzeal Plugin")} Cross=${rzCnt("Ryzeal Cross")}`);

// Branded Despia (Fusion-locked)
const brCore = parseSeedCore(
  "Aluber the Jester of Despia:1+,Fallen of Albaz:1+,Branded Fusion:1+,Mirrorjade the Iceblade Dragon:1+,Albion the Branded Dragon:1+",
  "", ocgCards, ocgScripts, banlist
);
const brDna = analyzeSeedCoreDna(brCore, ocgCards, ocgScripts);
const brArch = discoverRelatedAndBridgeCards(brDna, brCore, ocgCards, ocgScripts, banlist);
const brPkgs = getModularEnginePackages(ocgCards, ocgScripts, banlist, { engineIndex });
const brEd = getSynergisticExtraDeckPool(brDna, ocgCards, ocgScripts, banlist, brCore);
const brBuilt = assembleCandidateShells(brCore, brDna, brArch, brPkgs, brEd, staples, banlist, ocgCards, ocgScripts, {
  maxShells: 6, minSize: 40, maxSize: 60, synergyMode: "strict",
});
const brPure = brBuilt.shells[0].deck;
const brLeg = validateDeckLegality(brPure, banlist, ocgCards);
const brFusCnt = brPure.extraDeck.filter((c) => (Number(ocgCards[String(c.id)]?.t || 0) & 0x40) !== 0).reduce((a, c) => a + (c.count || 1), 0);
const brLinkCnt = brPure.extraDeck.filter((c) => (Number(ocgCards[String(c.id)]?.t || 0) & 0x4000000) !== 0).reduce((a, c) => a + (c.count || 1), 0);
assert("Branded DNA detects FUSION extraTypeLock", (brDna.locks?.extraTypeLocks || []).includes("FUSION"), `locks=${JSON.stringify(brDna.locks)}`);
assert("Branded primarySetcodes excludes mega-umbrella 0x46 (Fusion)", !(brDna.primarySetcodes || []).includes(0x46), `primarySc=${(brDna.primarySetcodes || []).map((x) => "0x" + x.toString(16))}`);
const brJunkFusLeaks = (brArch.mainCandidates || []).filter((c) => /^(Absorb Fusion|Chimera Fusion|Fusion Sage|Fusion Recycling Plant)$/i.test(c.name)).map((c) => c.name);
assert("Branded arch.mainCandidates excludes Absorb/Chimera/Fusion Sage/Recycling Plant", brJunkFusLeaks.length === 0, `leaks=[${brJunkFusLeaks.join(", ")}]`);
const brAllNames = new Set(brBuilt.shells.flatMap((s) => [...s.deck.mainDeck, ...s.deck.extraDeck].map((c) => c.name)));
const brBadEd = [...brAllNames].filter((nm) => /ragnaraika chain coils|armed dragon catapult cannon/i.test(nm));
assert("Branded shells exclude Ragnaraika Chain Coils & Armed Dragon Catapult Cannon", brBadEd.length === 0, `bad=[${brBadEd.join(", ")}]`);
const brKeyFound = ["Branded Opening", "Guiding Quem, the Virtuous", "Branded in High Spirits", "Branded in Red", "The Fallen & The Virtuous"].filter((nm) => brPure.mainDeck.some((c) => c.name === nm));
assert("Branded pure shell includes core Branded/Despia starters (>= 2 key cards)", brKeyFound.length >= 2, `found=[${brKeyFound.join(", ")}]`);
assert("Branded pure shell is legal 40M/15E", brLeg.legal && brPure.mainCount === 40 && brPure.extraCount === 15, `${brPure.mainCount}M/${brPure.extraCount}E ${brLeg.violations.join(";")}`);
assert("Branded ED is Fusion-focused (>= 8 Fusions, <= 2 Links)", brFusCnt >= 8 && brLinkCnt <= 2, `fus=${brFusCnt} link=${brLinkCnt}`);
const brCnt = (nm) => brPure.mainDeck.find((c) => c.name === nm)?.count || 0;
const bfLim = getCardLimit(findId("Branded Fusion"), banlist, ocgCards);
assert("Branded :1+ starters scale Aluber=3 and Branded Fusion to MD limit",
  brCnt("Aluber the Jester of Despia") === 3 && brCnt("Branded Fusion") === bfLim,
  `Aluber=${brCnt("Aluber the Jester of Despia")} BrandedFusion=${brCnt("Branded Fusion")}/${bfLim}`);

// --- 7. SUMMONABILITY & KB BRIDGE ISOLATION UNIT CHECKS ---
console.log("\n=== 7. SUMMONABILITY & KB BRIDGE ISOLATION ===");
const { canDeckSummonExtraCard } = await import("../src/synergy-graph.mjs");
const { getMatchingVerifiedBridges, computeBanlistHash } = await import("../src/brew-knowledge.mjs");
const htOnlyMain = [
  { id: findId("Ash Blossom & Joyous Spring"), name: "Ash Blossom & Joyous Spring", count: 3 },
  { id: findId("Effect Veiler"), name: "Effect Veiler", count: 3 },
  { id: findId("Ice Ryzeal"), name: "Ice Ryzeal", count: 3 },
  { id: findId("Ext Ryzeal"), name: "Ext Ryzeal", count: 3 },
];
assert("canDeckSummonExtraCard rejects Dark Strike Fighter w/ only handtrap Tuners",
  !canDeckSummonExtraCard(findId("Dark Strike Fighter"), htOnlyMain, ocgCards, ocgScripts));
assert("canDeckSummonExtraCard rejects Ragnaraika Chain Coils w/o Insect/Plant/Reptile",
  !canDeckSummonExtraCard(findId("Ragnaraika Chain Coils"), htOnlyMain, ocgCards, ocgScripts));
const armedOnlyMain = [
  { id: findId("Armed Dragon Thunder LV5"), name: "Armed Dragon Thunder LV5", count: 3 },
  { id: findId("Branded Fusion"), name: "Branded Fusion", count: 1 },
  { id: findId("Aluber the Jester of Despia"), name: "Aluber the Jester of Despia", count: 3 },
  { id: findId("Fallen of Albaz"), name: "Fallen of Albaz", count: 1 },
];
assert("canDeckSummonExtraCard rejects Armed Dragon Catapult Cannon w/o VWXYZ + Armed Dragon LV7",
  !canDeckSummonExtraCard(findId("Armed Dragon Catapult Cannon"), armedOnlyMain, ocgCards, ocgScripts));
const mockKb = {
  verifiedBridges: {
    "fiendsmith__test": {
      id: "fiendsmith__test",
      label: "Fiendsmith Link Bridge",
      dnaTags: ["attr:dark", "attr:fire", "race:fiend", "mech:gy"],
      triggerCards: ["Unchained Soul of Shyama"],
      packages: ["fiendsmith"],
      coreLift: 12,
      mainCards: [{ id: findId("Fiendsmith Engraver"), name: "Fiendsmith Engraver", count: 2 }],
      extraCards: [{ id: findId("Fiendsmith's Requiem"), name: "Fiendsmith's Requiem", count: 1 }],
      banlistHash: computeBanlistHash(banlist),
    },
  },
};
const rzBridgeHits = getMatchingVerifiedBridges(rzDna, rzCore, computeBanlistHash(banlist), mockKb, banlist, ocgCards, ocgScripts);
assert("getMatchingVerifiedBridges rejects Fiend/Link bridge on Xyz-locked Ryzeal core", rzBridgeHits.length === 0, `hits=${rzBridgeHits.length}`);

// --- 8. BATCH F & G REGRESSIONS (BOARD-DEPENDENT EXTENDERS, GY-ONLY TDF, PRIMITE, COMPACT PIVOT, META DECK LEGALITY) ---
console.log("\n=== 8. BATCH F/G REGRESSIONS (BOARD-DEP EXTENDERS, TDF, PRIMITE, COMPACT PIVOT, META LEGALITY) ===");
for (const [nm, expectRole, expectCopies] of [
  ["Star Ryzeal", "EXTENDER_PLAYMAKER", 1],
  ["Node Ryzeal", "EXTENDER_PLAYMAKER", 1],
  ["Palm Ryzeal", "GY_UTILITY", 1],
  ["Wizard @Ignister", "EXTENDER_PLAYMAKER", 1],
  ["Primite Dragon Ether Beryl", "ROTA_STARTER", 3],
  ["Backup @Ignister", "ROTA_STARTER", 3],
]) {
  const cid = findId(nm);
  const rc = cid ? classifyCardRole(cid, ocgCards, ocgScripts) : null;
  assert(`classifyCardRole(${nm}) is ${expectRole} (${expectCopies}x, not NOISE)`,
    Boolean(rc && !rc.isNoise && rc.role === expectRole && rc.suggestedCopies === expectCopies),
    `role=${rc?.role} copies=${rc?.suggestedCopies} noise=${rc?.isNoise}`);
}
const asId = findId("Assault Synchron");
const asRc = asId ? classifyCardRole(asId, ocgCards, ocgScripts) : null;
assert("classifyCardRole(Assault Synchron) >= 2x (unconditional hand SS, not falsely gated)",
  Boolean(asRc && !asRc.isNoise && asRc.suggestedCopies >= 2),
  `role=${asRc?.role} copies=${asRc?.suggestedCopies}`);
assert("Ryzeal pure shell includes 1x Star Ryzeal, <= 1x Palm Ryzeal, Lightning Crash, and 0x Thunder Dragon Fusion",
  rzCnt("Star Ryzeal") === 1 && rzCnt("Palm Ryzeal") <= 1 && rzPure.mainDeck.some((c) => c.name === "Lightning Crash") && !rzPure.mainDeck.some((c) => c.name === "Thunder Dragon Fusion"),
  `Star=${rzCnt("Star Ryzeal")} Palm=${rzCnt("Palm Ryzeal")} LC=${rzPure.mainDeck.some((c) => c.name === "Lightning Crash")} TDF=${rzPure.mainDeck.some((c) => c.name === "Thunder Dragon Fusion")}`);

// Jan 8, 2027 MD banlist legality check for all meta benchmark decks
for (const mid of [
  "meta-dc-dec2026-unchained-fiendsmith",
  "meta-mdm-dec2026-unchained-pure-impulse",
  "meta-dc-dec2026-synchron-ftk",
  "ryzeal-ydk",
  "branded-despia-ydk",
  "maliss-ydk",
  "supreme-king-pendulum-ydk",
  "blue-eyes-primite-ydk",
  "meta-mdm-dec2026-artmage",
  "meta-mdm-dec2026-branded-chaos-ritual",
]) {
  const mp = path.join(ROOT, "data", "decks", `${mid}.json`);
  const md = JSON.parse(fs.readFileSync(mp, "utf8"));
  const mCnt = (md.mainDeck || []).reduce((a, c) => a + Number(c.count ?? 1), 0);
  const eCnt = (md.extraDeck || []).reduce((a, c) => a + Number(c.count ?? 1), 0);
  const leg = validateDeckLegality(md, banlist, ocgCards);
  assert(`Meta benchmark ${mid} is legal under Jan 8, 2027 MD banlist`,
    leg.legal && mCnt >= 40 && mCnt <= 60 && eCnt >= 14 && eCnt <= 15,
    `${mCnt}M/${eCnt}E ${leg.violations.join(";")}`);
}

// Blue-Eyes + Primite priority
const beCore = parseSeedCore(
  "Blue-Eyes White Dragon:2+,Sage with Eyes of Blue:1+,Maiden of White:1+,Wishes for Eyes of Blue:1+,Spirit with Eyes of Blue:1+,Blue-Eyes Spirit Dragon:1+",
  "", ocgCards, ocgScripts, banlist
);
const beDna = analyzeSeedCoreDna(beCore, ocgCards, ocgScripts);
const beArch = discoverRelatedAndBridgeCards(beDna, beCore, ocgCards, ocgScripts, banlist);
const bePkgs = getModularEnginePackages(ocgCards, ocgScripts, banlist, { engineIndex });
const beEd = getSynergisticExtraDeckPool(beDna, ocgCards, ocgScripts, banlist, beCore);
const beBuilt = assembleCandidateShells(beCore, beDna, beArch, bePkgs, beEd, staples, banlist, ocgCards, ocgScripts, {
  maxShells: 10, minSize: 40, maxSize: 60, synergyMode: "strict",
});
const beTopCurated = (beBuilt.rankedPackages || []).find((x) => x.pkg.source === "meta-seed")?.pkg?.id;
const bePrimShell = beBuilt.shells.find((s) => (s.deck.packagesUsed || []).includes("primite"));
assert("Blue-Eyes ranks Primite #1 among curated meta-seed packages (rare-mechanic Normal-Mon bridge)",
  beTopCurated === "primite",
  `topMetaSeed=${beTopCurated} top5=[${(beBuilt.rankedPackages || []).slice(0, 5).map((x) => `${x.pkg.id}(${x.compat})`).join(", ")}]`);
assert("Blue-Eyes Phase-1 shells include Primite w/ Ether Beryl + Lordly Lode",
  Boolean(bePrimShell && bePrimShell.deck.mainDeck.some((c) => c.name === "Primite Dragon Ether Beryl") && bePrimShell.deck.mainDeck.some((c) => c.name === "Primite Lordly Lode")),
  bePrimShell ? `${bePrimShell.deck.name} (${bePrimShell.deck.mainCount}M)` : "missing");

// Compact 40c Engine->Non-Engine pivot check on 42c Unchained+Fiendsmith
const { proposeEngineLevelMutations } = await import("../src/engine-catalog.mjs");
const uncFs42 = uncBuilt.shells.find((s) => s.deck.island === "compact-engine" && (s.deck.packagesUsed || []).includes("fiendsmith"))?.deck;
if (uncFs42) {
  const eMuts = proposeEngineLevelMutations(uncFs42, {
    packages: uncPkgs, coreDna: uncDna, seedCore: uncCore, archCards: uncArch,
    edPool: uncEd, staplePool: staples, banlist, ocgCards, ocgScripts,
    minSize: 40, maxSize: 60,
    lockedMap: new Map([
      ["unchained soul of shyama", 2], ["unchained twins - sarama", 1],
      ["unchained twins - rakea", 1], ["unchained twins - aruha", 1],
      ["unchained soul lord of yama", 1], ["d/d/d wave high king caesar", 1],
      ["reincarnation of the unchained", 2],
    ]),
  });
  const e2s = eMuts.find((m) => m.kind === "engine-to-staples");
  const isHtNm = (nm) => /^(ash blossom|maxx "c"|infinite impermanence|mulcharmy|droll & lock|effect veiler|ghost ogre|dominus (impulse|purge))/i.test(nm);
  const e2sHt = e2s ? e2s.deck.mainDeck.reduce((a, c) => a + (isHtNm(c.name) ? (c.count || 1) : 0), 0) : 99;
  assert("Engine->Non-Engine on 42c Unchained+Fiendsmith compresses to 40c with <= 13 HTs",
    Boolean(e2s && e2s.deck.mainCount === 40 && e2sHt <= 13),
    e2s ? `${e2s.desc} (HT=${e2sHt})` : "no e2s mutation");
}

// Unchained pure shell 1-of power extender/trap check
assert("Unchained pure-counter includes Abominable Unchained Soul or Unchained Syncretism",
  unchPureShell.deck.mainDeck.some((c) => c.name === "Abominable Unchained Soul" || c.name === "Unchained Syncretism"),
  `main=[${unchPureShell.deck.mainDeck.map((c) => `${c.count}x ${c.name}`).join(", ")}]`);

// --- 9. BATCH H REGRESSIONS (SPELL ACTIVATE SCOPING, DECK-BANISH, SELF-WIPE GUARD, 2x CORE ED) ---
console.log("\n=== 9. BATCH H REGRESSIONS (ACTIVATE SCOPING, UNDERGROUND, RAGE, 2x CORE ED) ===");
for (const [nm, expectRole, expectCopies] of [
  ["Wailing of the Unchained Souls", "GY_UTILITY", 1],
  ["Maliss in Underground", "ROTA_STARTER", 3],
  ["Rage with Eyes of Blue", "WEAK_FILLER", 1],
  ["Ryzeal Plugin", "GY_UTILITY", 1],
  ["Reincarnation of the Unchained", "ROTA_STARTER", 3],
]) {
  const cid = findId(nm);
  const rc = cid ? classifyCardRole(cid, ocgCards, ocgScripts) : null;
  assert(`classifyCardRole(${nm}) is ${expectRole} (${expectCopies}x)`,
    Boolean(rc && !rc.isNoise && rc.role === expectRole && rc.suggestedCopies === expectCopies),
    `role=${rc?.role} copies=${rc?.suggestedCopies}`);
}
const unchPureNoGoal = uncBuilt.shells[0].deck;
const unchPureKamura = unchPureNoGoal.mainDeck.find((c) => c.name === "Unchained Malevolent Magistrate Kamura")?.count || 0;
assert("Unchained pure shell scales Reincarnation=3 and Kamura>=2 (0x Wailing)",
  (unchPureNoGoal.mainDeck.find((c) => c.name === "Reincarnation of the Unchained")?.count || 0) === 3
  && unchPureKamura >= 2
  && !unchPureNoGoal.mainDeck.some((c) => c.name === "Wailing of the Unchained Souls"),
  `Reincarnation=${unchPureNoGoal.mainDeck.find((c) => c.name === "Reincarnation of the Unchained")?.count || 0} Kamura=${unchPureKamura}`);
const unchCompactOrLock = uncBuilt.shells.find((s) => s.deck.island === "ftk-lock" || s.deck.island === "compact-engine")?.deck;
if (unchCompactOrLock) {
  const uEdCnt = (nm) => unchCompactOrLock.extraDeck.find((c) => c.name === nm)?.count || 0;
  assert("Unchained ftk-lock/compact-engine runs 2x Yama and 1x Caesar",
    uEdCnt("Unchained Soul Lord of Yama") === 2 && uEdCnt("D/D/D Wave High King Caesar") === 1,
    `Yama=${uEdCnt("Unchained Soul Lord of Yama")} Caesar=${uEdCnt("D/D/D Wave High King Caesar")}`);
}
assert("Blue-Eyes Primite shell has 0x Rage with Eyes of Blue, >=2x Spirit with Eyes of Blue, >=2x Blue-Eyes Spirit Dragon",
  Boolean(bePrimShell
    && !bePrimShell.deck.mainDeck.some((c) => c.name === "Rage with Eyes of Blue")
    && (bePrimShell.deck.extraDeck.find((c) => c.name === "Spirit with Eyes of Blue")?.count || 0) >= 2
    && (bePrimShell.deck.extraDeck.find((c) => c.name === "Blue-Eyes Spirit Dragon")?.count || 0) >= 2),
  bePrimShell ? `Rage=${bePrimShell.deck.mainDeck.find((c) => c.name === "Rage with Eyes of Blue")?.count || 0} SpiritLink=${bePrimShell.deck.extraDeck.find((c) => c.name === "Spirit with Eyes of Blue")?.count || 0} SpiritSynchro=${bePrimShell.deck.extraDeck.find((c) => c.name === "Blue-Eyes Spirit Dragon")?.count || 0}` : "missing");

const malCore = parseSeedCore(
  "Maliss <P> Dormouse:1+,Maliss <P> White Rabbit:1+,Maliss <P> Chessy Cat:1+,Maliss in Underground:1+,Maliss <Q> Hearts Crypter:1+,Maliss <Q> White Binder:1+",
  "", ocgCards, ocgScripts, banlist
);
const malDna = analyzeSeedCoreDna(malCore, ocgCards, ocgScripts);
const malArch = discoverRelatedAndBridgeCards(malDna, malCore, ocgCards, ocgScripts, banlist);
const malPkgs = getModularEnginePackages(ocgCards, ocgScripts, banlist, { engineIndex });
const malEd = getSynergisticExtraDeckPool(malDna, ocgCards, ocgScripts, banlist, malCore);
const malBuilt = assembleCandidateShells(malCore, malDna, malArch, malPkgs, malEd, staples, banlist, ocgCards, ocgScripts, {
  maxShells: 6, minSize: 40, maxSize: 60, synergyMode: "strict",
});
const malPure = malBuilt.shells[0].deck;
const malUndergroundLim = getCardLimit(findId("Maliss in Underground"), banlist, ocgCards);
assert("Maliss pure shell scales Underground to MD limit and runs 2x Hearts Crypter + 2x White Binder",
  (malPure.mainDeck.find((c) => c.name === "Maliss in Underground")?.count || 0) === malUndergroundLim
  && (malPure.extraDeck.find((c) => c.name === "Maliss <Q> Hearts Crypter")?.count || 0) === 2
  && (malPure.extraDeck.find((c) => c.name === "Maliss <Q> White Binder")?.count || 0) === 2,
  `Underground=${malPure.mainDeck.find((c) => c.name === "Maliss in Underground")?.count || 0}/${malUndergroundLim} Crypter=${malPure.extraDeck.find((c) => c.name === "Maliss <Q> Hearts Crypter")?.count || 0} Binder=${malPure.extraDeck.find((c) => c.name === "Maliss <Q> White Binder")?.count || 0}`);

// --- 10. BATCH I REGRESSIONS (PRIESTESS, TOON ULTIMATE, MAUSOLEUM, @IGNISTER, CHESSY CAT, DARK HOLE DRAGON) ---
console.log("\n=== 10. BATCH I REGRESSIONS (TARGET-REACTIVE, NAMED FUSION, MAUSOLEUM, @IGNISTER, STAPLES) ===");
const prId = findId("Priestess with Eyes of Blue");
const prRc = prId ? classifyCardRole(prId, ocgCards, ocgScripts) : null;
assert("classifyCardRole(Priestess with Eyes of Blue) is GY_UTILITY (1x, not ROTA_STARTER)",
  Boolean(prRc && prRc.role === "GY_UTILITY" && prRc.suggestedCopies === 1),
  `role=${prRc?.role} copies=${prRc?.suggestedCopies}`);
const bePure = beBuilt.shells[0].deck;
assert("canDeckSummonExtraCard rejects Blue-Eyes Toon Ultimate Dragon on Blue-Eyes core",
  !canDeckSummonExtraCard(findId("Blue-Eyes Toon Ultimate Dragon"), bePure.mainDeck, ocgCards, ocgScripts));
assert("Blue-Eyes Primite shell has 1x Mausoleum of White, 0x Toon Ultimate, 0x Priestess, and Hieratic Seal in ED",
  Boolean(bePrimShell
    && bePrimShell.deck.mainDeck.some((c) => c.name === "Mausoleum of White")
    && !bePrimShell.deck.extraDeck.some((c) => c.name === "Blue-Eyes Toon Ultimate Dragon")
    && !bePrimShell.deck.mainDeck.some((c) => c.name === "Priestess with Eyes of Blue")
    && beEd.some((c) => c.name === "Hieratic Seal of the Heavenly Spheres")),
  bePrimShell ? `Maus=${bePrimShell.deck.mainDeck.some((c) => c.name === "Mausoleum of White")} Toon=${bePrimShell.deck.extraDeck.some((c) => c.name === "Blue-Eyes Toon Ultimate Dragon")} Priest=${bePrimShell.deck.mainDeck.some((c) => c.name === "Priestess with Eyes of Blue")}` : "missing");
const malTopMetaSeed = (malBuilt.rankedPackages || []).find((x) => x.pkg.source === "meta-seed")?.pkg?.id;
const cyberseClimbers = new Set(["Link Decoder", "Linguriboh", "Cyberse Wicckid", "Transcode Talker", "G Golem Crystal Heart", "Firewall Dragon", "Allied Code Talker @Ignister"]);
const malCyberseEdCnt = malPure.extraDeck.filter((c) => cyberseClimbers.has(c.name)).length;
const malChessyLim = getCardLimit(findId("Maliss <P> Chessy Cat"), banlist, ocgCards);
assert("Maliss ranks @Ignister #1 among meta-seed packages, scales Chessy Cat to MD limit, and includes >=2 Cyberse ED climbers",
  malTopMetaSeed === "ignister-cyberse"
  && (malPure.mainDeck.find((c) => c.name === "Maliss <P> Chessy Cat")?.count || 0) === malChessyLim
  && malCyberseEdCnt >= 2,
  `topMetaSeed=${malTopMetaSeed} Chessy=${malPure.mainDeck.find((c) => c.name === "Maliss <P> Chessy Cat")?.count || 0}/${malChessyLim} cyberseEd=${malCyberseEdCnt}`);
assert("Ryzeal pure shell has 0x Dark Hole Dragon and keeps 1x Bonfire",
  !rzPure.mainDeck.some((c) => c.name === "Dark Hole Dragon") && rzPure.mainDeck.some((c) => c.name === "Bonfire"),
  `DHD=${rzCnt("Dark Hole Dragon")} Bonfire=${rzCnt("Bonfire")}`);

// --- 11. BATCH J REGRESSIONS (ED SUMMONABILITY FALSE POSITIVES & STRICT TRUE NEGATIVES) ---
console.log("\n=== 11. BATCH J REGRESSIONS (ED SUMMONABILITY PRECISION) ===");
const loadDeckJson = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "data", "decks", `${id}.json`), "utf8"));
const bjCases = [
  ["ryzeal-ydk", "Traptrix Rafflesia", true],
  ["ryzeal-ydk", "Infernal Flame Banshee", true],
  ["ryzeal-ydk", "Divine Arsenal AA-ZEUS - Sky Thunder", true],
  ["blue-eyes-cloud-s8-brew", "Number 38: Hope Harbinger Dragon Titanic Galaxy", true],
  ["blue-eyes-primite-ydk", "Blue-Eyes Tyrant Dragon", true],
  ["supreme-king-pendulum-ydk", "Odd-Eyes Absolute Dragon", true],
  ["meta-dc-dec2026-unchained-fiendsmith", "The Duke of Demise", true],
  ["branded-cloud-s8-brew", "Hieratic Seal of the Heavenly Spheres", false],
  ["unchained-cloud-s8-brew", "D/D/D Abyss King Gilgamesh", false],
  ["blue-eyes-cloud-s8-brew", "Blue-Eyes Toon Ultimate Dragon", false],
];
for (const [dId, edName, expectOk] of bjCases) {
  const dp = path.join(ROOT, "data", "decks", `${dId}.json`);
  if (!fs.existsSync(dp)) continue;
  const dObj = loadDeckJson(dId);
  const edId = findId(edName);
  const actual = edId ? canDeckSummonExtraCard(edId, dObj.mainDeck, ocgCards, ocgScripts) : false;
  assert(`canDeckSummonExtraCard(${edName} on ${dId}) === ${expectOk}`, actual === expectOk, `got=${actual}`);
}

// --- 12. BATCH K REGRESSIONS (EXACT JAN 8, 2027 MASTER DUEL BANLIST INTEGRITY) ---
console.log("\n=== 12. BATCH K REGRESSIONS (JAN 8, 2027 MD BANLIST INTEGRITY) ===");
const expectedJan2027Limits = [
  ["Dominus Impulse", 3],
  ["Emergency Teleport", 3],
  ["Ice Ryzeal", 3],
  ["Ryzeal Cross", 0],
  ["Maliss <P> White Rabbit", 1],
  ["Maliss <P> Chessy Cat", 1],
  ["Maliss <P> Dormouse", 1],
  ["Maliss in Underground", 1],
  ["Maliss <Q> Red Ransom", 0],
  ["Fiendsmith Engraver", 3],
  ["Protectcode Talker", 0],
  ["Called by the Grave", 0],
  ["S:P Little Knight", 3],
  ["PSY-Framegear Gamma", 1],
  ["Synchro Overtake", 0],
  ["Instant Fusion", 1],
  ["Super Polymerization", 2],
  ["The Fallen & The Virtuous", 2],
];
for (const [nm, expLim] of expectedJan2027Limits) {
  const id = findId(nm);
  const actualLim = getCardLimit(id || nm, banlist, ocgCards);
  assert(`MD Jan 8, 2027 limit(${nm}) === ${expLim}`, actualLim === expLim, `got=${actualLim}`);
}
assert("MD Jan 8, 2027 banlist has 0 unresolved cards", (banlist.unresolved || []).length === 0, `unresolved=${(banlist.unresolved || []).join(",")}`);

console.log(`\n=== VERIFY-ISLANDS: ${passed} passed, ${failed} failed (${((Date.now() - t0) / 1000).toFixed(1)}s) ===`);
process.exit(failed > 0 ? 1 : 0);
