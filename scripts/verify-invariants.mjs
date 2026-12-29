// Unit & Property Verification Suite for Verified Runtime Invariants (src/deck-invariants.mjs)
// Mirrors every theorem in proofs/OptimizerTheorems.lean!
// Usage: node scripts/verify-invariants.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractDeckQueries,
  isActiveEngineStarter,
  checkTargetClosure,
  isDeckAccessibleChange,
  evaluateSoftParetoAcceptance,
  getRelevantStratumCardIds,
} from "../src/deck-invariants.mjs";
import { buildMergedSolverProfile } from "../src/universal-deck-profiler.mjs";
import {
  analyzeSeedCoreDna,
  discoverRelatedAndBridgeCards,
  getProtectedExtraNames,
  getModularEnginePackages,
  getSynergisticExtraDeckPool,
} from "../src/engine-catalog.mjs";
import { loadBanlist } from "../src/md-banlist.mjs";
import { loadEngineIndex, DEFAULT_INDEX_PATH, RACE_CODE_TO_TAG } from "../src/autonomous-engine-miner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data/ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data/ocg-scripts.json"), "utf8")) || {};

function cloneDeck(d) {
  return {
    ...d,
    mainDeck: (d.mainDeck || []).map((c) => ({ ...c })),
    extraDeck: (d.extraDeck || []).map((c) => ({ ...c })),
  };
}
function cutCard(deck, name, n = 1) {
  const d = cloneDeck(deck);
  const low = name.toLowerCase();
  const entry = d.mainDeck.find((c) => c.name.toLowerCase() === low);
  if (!entry) throw new Error(`Card not found in deck: ${name}`);
  entry.count -= n;
  if (entry.count <= 0) d.mainDeck = d.mainDeck.filter((c) => c !== entry);
  return d;
}
function addCard(deck, name, n = 1) {
  const d = cloneDeck(deck);
  const low = name.toLowerCase();
  const entry = d.mainDeck.find((c) => c.name.toLowerCase() === low);
  if (entry) entry.count += n;
  else {
    const hit = Object.entries(ocgCards).find(([, c]) => (c?.n || "").toLowerCase() === low && !c.al);
    if (!hit) throw new Error(`Card not found in DB: ${name}`);
    d.mainDeck.push({ id: Number(hit[0]), name: hit[1].n, count: n });
  }
  return d;
}

let passed = 0;
let failed = 0;
function assert(name, cond, detail = "") {
  if (cond) {
    console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`);
    passed++;
  } else {
    console.error(`  FAIL  ${name}${detail ? " — " + detail : ""}`);
    failed++;
  }
}

const unch = JSON.parse(fs.readFileSync(path.join(ROOT, "data/decks/unchained-brew-v3-brew.json"), "utf8"));
const wc = JSON.parse(fs.readFileSync(path.join(ROOT, "data/decks/witchcrafter-endymion.json"), "utf8"));

console.log("=== 1. DECK QUERY EXTRACTION (LUA) ===");
const engQ = extractDeckQueries(60764609, ocgCards, ocgScripts);
assert("Fiendsmith Engraver has strict SET_FIENDSMITH S/T query",
  engQ.some((q) => q.strictTargetRequired && q.typeReq === "SPELLTRAP" && q.setcodes.length > 0),
  engQ.map((q) => q.queryDesc).join("; "));
const dmQ = extractDeckQueries(88570003, ocgCards, ocgScripts);
assert("Dark Magician, the Pharaoh's Servant has strict ListsCode query",
  dmQ.some((q) => q.strictTargetRequired && q.listsCodes.length > 0),
  dmQ.map((q) => q.queryDesc).join("; "));

console.log("\n=== 2. TARGET-CLOSURE INVARIANT (LEAN THEOREM 4) ===");
const tcSanct = checkTargetClosure(unch, cutCard(unch, "Fiendsmith's Sanct", 1), ocgCards, ocgScripts);
assert("Blocks -1 Fiendsmith's Sanct (cites Fiendsmith Engraver)",
  !tcSanct.valid && tcSanct.violations.some((v) => /engraver/i.test(v.sourceName)),
  tcSanct.violations.map((v) => `${v.sourceName}: ${v.queryDesc}`).join(" | "));

let cutFs = cloneDeck(unch);
for (const nm of ["Fiendsmith Engraver", "Fiendsmith's Sanct", "Lacrima the Crimson Tears"]) {
  cutFs.mainDeck = cutFs.mainDeck.filter((c) => c.name !== nm);
}
for (const nm of ["Fiendsmith's Requiem", "Fiendsmith's Sequence", "Fiendsmith's Lacrima", "Moon of the Closed Heaven"]) {
  cutFs.extraDeck = cutFs.extraDeck.filter((c) => c.name !== nm);
}
const tcFsAtomic = checkTargetClosure(unch, cutFs, ocgCards, ocgScripts);
assert("Allows atomic Cut Engine -Fiendsmith", tcFsAtomic.valid,
  tcFsAtomic.violations.map((v) => `${v.sourceName}:${v.queryDesc}`).join(" | "));

const tcGaze = checkTargetClosure(wc, cutCard(wc, "The Gaze of Timaeus", 1), ocgCards, ocgScripts);
assert("Blocks -1 The Gaze of Timaeus (cites Dark Magician, the Pharaoh's Servant)",
  !tcGaze.valid && tcGaze.violations.some((v) => /pharaoh's servant/i.test(v.sourceName)),
  tcGaze.violations.map((v) => `${v.sourceName}: ${v.queryDesc}`).join(" | "));

const tcVerre = checkTargetClosure(wc, cutCard(wc, "Witchcrafter Madame Verre", 1), ocgCards, ocgScripts);
assert("Allows -1 Witchcrafter Madame Verre", tcVerre.valid,
  tcVerre.violations.map((v) => `${v.sourceName}:${v.queryDesc}`).join(" | "));

const tcOgre = checkTargetClosure(unch, cutCard(unch, "Ghost Ogre & Snow Rabbit", 1), ocgCards, ocgScripts);
assert("Allows -1 Ghost Ogre (2->1)", tcOgre.valid,
  tcOgre.violations.map((v) => `${v.sourceName}:${v.queryDesc}`).join(" | "));

const tcSharvara = checkTargetClosure(unch, cutCard(unch, "Unchained Soul of Sharvara", 1), ocgCards, ocgScripts);
assert("Allows -1 Unchained Soul of Sharvara (3->2)", tcSharvara.valid,
  tcSharvara.violations.map((v) => `${v.sourceName}:${v.queryDesc}`).join(" | "));

console.log("\n=== 3. EXACT STRATIFIED PRECONDITION (LEAN THEOREM 1) ===");
const daSanct = isDeckAccessibleChange(unch, cutCard(unch, "Fiendsmith's Sanct", 1), ocgCards, ocgScripts);
assert("requiresFullPairedCrn=true for -1 Sanct", daSanct.requiresFullPairedCrn, daSanct.reasons.slice(0, 2).join("; "));

const daWailing = isDeckAccessibleChange(unch, addCard(unch, "Wailing of the Unchained Souls", 1), ocgCards, ocgScripts);
assert("requiresFullPairedCrn=true for +1 Wailing of the Unchained Souls (SET_UNCHAINED)",
  daWailing.requiresFullPairedCrn && daWailing.reasons.some((r) => /sharvara|prison/i.test(r)),
  daWailing.reasons.slice(0, 2).join("; "));

const daPrison = isDeckAccessibleChange(unch, addCard(unch, "Abomination's Prison", 1), ocgCards, ocgScripts);
assert("Prison (no SET_UNCHAINED setcode) correctly NOT falsely flagged as Sharvara target",
  !daPrison.reasons.some((r) => /via Unchained Soul of Sharvara/i.test(r)),
  daPrison.reasons.join("; ") || "(no false positive)");

const daSharv = isDeckAccessibleChange(unch, cutCard(unch, "Unchained Soul of Sharvara", 1), ocgCards, ocgScripts);
assert("requiresFullPairedCrn=true for -1 Sharvara (3->2)", daSharv.requiresFullPairedCrn, daSharv.reasons.slice(0, 2).join("; "));

const daImperm = isDeckAccessibleChange(unch, cutCard(unch, "Infinite Impermanence", 1), ocgCards, ocgScripts);
assert("requiresFullPairedCrn=false for -1 Imperm (3->2, Crossout unaffected)",
  !daImperm.requiresFullPairedCrn, daImperm.reasons.join("; "));

console.log("\n=== 4. SOFT-PARETO MULTI-REGIME GATE (LEAN THEOREM 5) ===");
const pTrade = evaluateSoftParetoAcceptance({ deltaMatchEv: 1.20, pairedT: 1.80, deltaG1Pure: 0.0, deltaG1Ht: -0.10, deltaG1Bricks: 0, deltaG2Ev: 3.00 });
assert("Accepts realistic trade-off (G1Ht=-0.10, G2=+3.00, Match=+1.20, t=1.80)", pTrade.accepted);

const pCrash = evaluateSoftParetoAcceptance({ deltaMatchEv: 0.90, pairedT: 1.70, deltaG1Pure: 0.0, deltaG1Ht: -0.80, deltaG1Bricks: 0, deltaG2Ev: 4.00 });
assert("Rejects single-regime crash (G1Ht=-0.80, G2=+4.00, Match=+0.90, t=1.70)",
  !pCrash.accepted && pCrash.reasons.some((r) => /G1 HT crash/i.test(r)), pCrash.reasons.join("; "));

const pBrick = evaluateSoftParetoAcceptance({ deltaMatchEv: 1.10, pairedT: 1.90, deltaG1Pure: 0.2, deltaG1Ht: 0.1, deltaG1Bricks: 2, deltaG2Ev: 2.00 });
assert("Rejects brick spike (+2 > +1)", !pBrick.accepted && pBrick.reasons.some((r) => /Brick/i.test(r)));

console.log("\n=== 5. TWO-STRATUM RELEVANT IDS, PROTECTED ED & VICTIM RANKING (THEOREM 7 + AUDIT FIXES) ===");
const banlist = loadBanlist({ ocgCards });
const engineIndex = loadEngineIndex(DEFAULT_INDEX_PATH, ocgCards, ocgScripts, banlist);
const packages = getModularEnginePackages(ocgCards, ocgScripts, banlist, { engineIndex });

// Protected ED check on unchained-brew-v3-brew
const protUnch = getProtectedExtraNames(unch, packages);
for (const nm of ["Fiendsmith's Lacrima", "Aerial Eater", "Fiendsmith's Requiem", "Fiendsmith's Sequence", "Moon of the Closed Heaven"]) {
  assert(`Protected ED keeps ${nm}`, protUnch.has(nm.toLowerCase()));
}
for (const nm of ["I:P Masquerena", "Muckraker From the Underworld"]) {
  assert(`Unlocked ED allows swapping ${nm}`, !protUnch.has(nm.toLowerCase()));
}
const swappableUnchCount = unch.extraDeck.filter((c) => !protUnch.has(c.name.toLowerCase())).length;
assert("Unchained has swappable ED slots (>0)", swappableUnchCount > 0, `swappable=${swappableUnchCount}/15`);

// Protected ED check on witchcrafter-endymion
const protWc = getProtectedExtraNames(wc, packages);
const swappableWcCount = wc.extraDeck.filter((c) => !protWc.has(c.name.toLowerCase())).length;
assert("Witchcrafter has swappable ED slots (>0)", swappableWcCount > 0, `swappable=${swappableWcCount}/15`);

// Two-stratum relevant IDs on -1 Wailing
const { relevantIds } = getRelevantStratumCardIds(unch, cutCard(unch, "Wailing of the Unchained Souls", 1), ocgCards, ocgScripts);
const relNames = new Set([...relevantIds].map((id) => (ocgCards[String(id)]?.n || "").toLowerCase()));
const expectedRel = ["wailing of the unchained souls", "unchained soul of sharvara", "abomination's prison", "unchained twins - sarama", "unchained twins - rakea", "unchained twins - aruha", "unchained ogre shma"];
const missingRel = expectedRel.filter((nm) => !relNames.has(nm));
assert("Two-stratum relevantIds on -1 Wailing includes Wailing + all 6 Unchained Deck searchers",
  missingRel.length === 0, `missing=[${missingRel.join(", ")}] count=${relevantIds.size}`);

// D2 AutoSwap victim selection skips Fiendsmith's Sanct and picks safe victim
const deadOrderTest = ["Fiendsmith's Sanct", "Unchained Ogre Shara", "Wailing of the Unchained Souls"]
  .map((nm) => unch.mainDeck.find((c) => c.name === nm)).filter(Boolean);
const trial = cloneDeck(unch);
let chosenVictim = "";
for (const candV of deadOrderTest) {
  const backup = cloneDeck(trial);
  const te = trial.mainDeck.find((c) => c.id === candV.id);
  te.count -= 1;
  if (te.count <= 0) trial.mainDeck = trial.mainDeck.filter((c) => c !== te);
  if (!checkTargetClosure(unch, trial, ocgCards, ocgScripts).valid) {
    trial.mainDeck = backup.mainDeck;
    continue;
  }
  chosenVictim = candV.name;
  break;
}
assert("D2 AutoSwap skips Fiendsmith's Sanct and picks safe victim", chosenVictim === "Unchained Ogre Shara", `chosen=${chosenVictim}`);

// ED victim ranking puts off-lock Cyberse I:P and unused generic Muckraker ahead of Abomination/Anguish
const unchDna = analyzeSeedCoreDna({ main: unch.mainDeck, extra: unch.extraDeck }, ocgCards, ocgScripts);
const deadEdSet = new Set(["fiendsmith's lacrima", "aerial eater", "unchained soul of anguish", "unchained enma lord yama", "unchained abomination", "muckraker from the underworld"]);
const raceLocks = new Set((unchDna.locks?.raceLocks || []).map((r) => String(r).toUpperCase().replace(/[^A-Z0-9]/g, "")));
const primarySet = new Set(unchDna.primarySetcodes || []);
const rankedEd = unch.extraDeck.filter((c) => !protUnch.has(c.name.toLowerCase())).map((c, idx) => {
  const key = BigInt(ocgCards[String(c.id)]?.ra || "0").toString();
  const rc = (RACE_CODE_TO_TAG[key] || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const violates = raceLocks.size > 0 && rc && !raceLocks.has(rc);
  const inArch = (ocgCards[String(c.id)]?.sc || []).some((sc) => primarySet.has(Number(sc) & 0xfff));
  const isDead = deadEdSet.has(c.name.toLowerCase());
  const tier = (violates && isDead) ? 0 : (!inArch && isDead) ? 1 : violates ? 2 : isDead ? 3 : !inArch ? 4 : 5;
  return { name: c.name, tier, idx };
}).sort((a, b) => (a.tier - b.tier) || (b.idx - a.idx));
assert("ED victim ranking puts Muckraker & I:P in top 2 (never Fiendsmith's Lacrima)",
  rankedEd[0]?.name === "Muckraker From the Underworld" && rankedEd[1]?.name === "I:P Masquerena" && !rankedEd.some((x) => /fiendsmith's lacrima/i.test(x.name)),
  `top3=[${rankedEd.slice(0, 3).map((x) => x.name).join(", ")}]`);

console.log("\n=== 6. MDM/YGM CATALOG & MAIN-DECK VICTIM RANKING ===");
const unchEdPool = getSynergisticExtraDeckPool(unchDna, ocgCards, ocgScripts, banlist, { main: unch.mainDeck, extra: unch.extraDeck });
assert("ED pool includes A Bao A Qu, the Lightless Shadow",
  unchEdPool.some((e) => e.name === "A Bao A Qu, the Lightless Shadow"),
  `top5=[${unchEdPool.slice(0, 5).map((e) => e.name).join(", ")}]`);
assert("ED pool includes Unchained Soul Lord of Yama",
  unchEdPool.some((e) => e.name === "Unchained Soul Lord of Yama"));
const buioPkg = packages.find((p) => p.id === "buio-mutiny");
assert("Modular packages include buio-mutiny (Buio/Mutiny/Luce)",
  Boolean(buioPkg
    && buioPkg.main.some((m) => m.name === "Buio the Dawn's Light")
    && buioPkg.main.some((m) => m.name === "Mutiny in the Sky")
    && buioPkg.extra.some((e) => e.name === "Luce the Dusk's Dark")));

const coreNamesSet = new Set(["unchained soul of shyama", "unchained twins - sarama", "unchained twins - rakea", "unchained twins - aruha", "reincarnation of the unchained", "unchained soul lord of yama", "d/d/d wave high king caesar"]);
const coreOnlyMain = unch.mainDeck.filter((c) => coreNamesSet.has(c.name.toLowerCase()));
const coreOnlyMainSc = new Set();
for (const cm of coreOnlyMain) for (const sc of (ocgCards[String(cm.id)]?.sc || [])) coreOnlyMainSc.add(Number(sc) & 0xfff);
const coreOnlyExtra = unch.extraDeck.filter((c) => coreNamesSet.has(c.name.toLowerCase()) && (ocgCards[String(c.id)]?.sc || []).some((sc) => coreOnlyMainSc.has(Number(sc) & 0xfff)));
const coreOnlySeed = { main: coreOnlyMain, extra: coreOnlyExtra };
const coreOnlyDna = analyzeSeedCoreDna(coreOnlySeed, ocgCards, ocgScripts);
const archCore = discoverRelatedAndBridgeCards(coreOnlyDna, coreOnlySeed, ocgCards, ocgScripts, banlist);
const curCountOfUnch = (nm) => unch.mainDeck.find((c) => c.name.toLowerCase() === nm.toLowerCase())?.count || 0;
const missingZeroFirst = (archCore.mainCandidates || []).filter((a) => curCountOfUnch(a.name) < 3).sort((a, b) => (curCountOfUnch(a.name) === 0 ? 0 : 1) - (curCountOfUnch(b.name) === 0 ? 0 : 1));
assert("Missing-0-copy archetype window (slice 14) includes Unchained Syncretism",
  missingZeroFirst.slice(0, 14).some((x) => x.name === "Unchained Syncretism"),
  `zeroFirst=[${missingZeroFirst.slice(0, 8).map((x) => x.name).join(", ")}]`);
const ddLeaks = (archCore.mainCandidates || []).filter((x) => /^D\/D/i.test(x.name)).map((x) => x.name);
assert("Main-deck core scoping blocks D/D main-deck leak from splashed Caesar",
  ddLeaks.length === 0
    && ["Unchained Syncretism", "Escape of the Unchained", "Abominable Chamber of the Unchained", "Unchained Malevolent Magistrate Kamura"].every((nm) => (archCore.mainCandidates || []).some((x) => x.name === nm)),
  `ddLeaks=[${ddLeaks.join(", ")}]`);

console.log("\n=== 7. UNIVERSAL LUA STARTER CLASSIFIER & CROSS-ARCHETYPE VICTIM RANKING ===");
const byNameId = new Map();
for (const [id, c] of Object.entries(ocgCards)) {
  if (c?.n && ocgScripts[`c${id}.lua`]) byNameId.set(c.n.toLowerCase(), Number(id));
}
const mustStart = [
  "Abomination's Prison", "Unchained Soul of Sharvara",
  "Witchcrafter Creation", "Witchcrafter Walpurgis", "Witchcrafter Genni", "Magicians' Souls",
  "Branded Fusion", "Branded Opening",
  "Sky Striker Mobilize - Engage!", "Ext Ryzeal",
];
const mustNotStart = [
  "Wailing of the Unchained Souls", "Crossout Designator", "Triple Tactics Talent", "Forbidden Droplet",
  "Witchcrafter Bystreet", "Forbidden Crown", "Magicalized Fusion",
];
const starterBad = [
  ...mustStart.filter((nm) => !isActiveEngineStarter(byNameId.get(nm.toLowerCase()), ocgCards, ocgScripts)).map((nm) => `!${nm}`),
  ...mustNotStart.filter((nm) => isActiveEngineStarter(byNameId.get(nm.toLowerCase()), ocgCards, ocgScripts)).map((nm) => `+${nm}`),
];
assert("isActiveEngineStarter 17/17 across Unchained, Witchcrafter, Branded, Sky Striker, Ryzeal",
  starterBad.length === 0, starterBad.length ? `bad=[${starterBad.join(", ")}]` : "17/17");

// Helper mirroring optimize-decklist.mjs starter-protected rankSwappableMainVictims
const rankMainUniversal = (deckObj, lockedSet, statArr = []) => {
  const mIds = [], eIds = [];
  for (const c of deckObj.mainDeck) for (let i = 0; i < (c.count || 1); i++) mIds.push(c.id);
  for (const c of deckObj.extraDeck) for (let i = 0; i < (c.count || 1); i++) eIds.push(c.id);
  const { uniProf } = buildMergedSolverProfile(mIds, eIds, ocgCards, ocgScripts);
  const htIds = new Set(uniProf.spendableT1Hts.map((h) => h.id));
  const statMap = new Map(statArr.map((d) => [d.name.toLowerCase(), d]));
  const deckTargetIds = new Set();
  const allSrcIds = new Set([
    ...(deckObj.mainDeck || []).map((c) => Number(c.id)),
    ...(deckObj.extraDeck || []).map((c) => Number(c.id)),
  ]);
  for (const srcId of allSrcIds) {
    for (const q of extractDeckQueries(srcId, ocgCards, ocgScripts)) {
      if (!q.hasSpecificAnchor) continue;
      for (const mc of (deckObj.mainDeck || [])) {
        const tid = Number(mc.id);
        if (tid !== srcId && q.matchesCard(tid)) deckTargetIds.add(tid);
      }
    }
  }
  return deckObj.mainDeck.filter((c) => !lockedSet.has(c.name.toLowerCase())).map((c) => {
    const isStarter = isActiveEngineStarter(c.id, ocgCards, ocgScripts);
    const isT1Ht = htIds.has(c.id);
    const isPkg = Boolean(c.pkg);
    const isUniqueToolboxTarget = (c.count || 1) === 1 && deckTargetIds.has(Number(c.id));
    const st = statMap.get(c.name.toLowerCase());
    let tier = 4;
    if (!isStarter && !isT1Ht && !isPkg && !isUniqueToolboxTarget) tier = 0;
    else if (!isStarter && isT1Ht && (c.count || 1) >= 2) tier = 1;
    else if (!isStarter) tier = 2;
    else if (isStarter && (c.count || 1) >= 3) tier = 3;
    const scoreVal = (st && st.scoreN >= 2 && st.avgScoreWhenDrawn != null) ? st.avgScoreWhenDrawn : 50;
    const playRate = st ? st.playRate : 1;
    return { name: c.name, tier, scoreVal, count: c.count || 1, playRate };
  }).sort((a, b) => (a.tier - b.tier) || (a.scoreVal - b.scoreVal) || (b.count - a.count) || (a.playRate - b.playRate));
};

// Unchained: Wailing & Crossout in Tier 0 ahead of Imperm/Droll (Tier 1) and Prison/Sharvara (Tier 3/4)
const v3Locked = new Set(["unchained soul of shyama", "unchained twins - sarama", "unchained twins - rakea", "unchained twins - aruha", "reincarnation of the unchained"]);
const rankedUnch = rankMainUniversal(unch, v3Locked, [
  { name: "Crossout Designator", playRate: 0, avgScoreWhenDrawn: 40, scoreN: 2 },
  { name: "Wailing of the Unchained Souls", playRate: 0.86, avgScoreWhenDrawn: 45, scoreN: 7 },
  { name: "Infinite Impermanence", playRate: 0.67, avgScoreWhenDrawn: 42, scoreN: 3 },
  { name: "Droll & Lock Bird", playRate: 0.75, avgScoreWhenDrawn: 48, scoreN: 4 },
]);
const tierOf = (arr, nm) => arr.find((x) => x.name === nm)?.tier;
const idxOf = (arr, nm) => arr.findIndex((x) => x.name === nm);
assert("Unchained victim ranking: Wailing & Crossout (T0) < Imperm/Droll (T1) < Prison/Sharvara (T3/4)",
  tierOf(rankedUnch, "Wailing of the Unchained Souls") === 0
    && tierOf(rankedUnch, "Crossout Designator") === 0
    && tierOf(rankedUnch, "Infinite Impermanence") === 1
    && tierOf(rankedUnch, "Droll & Lock Bird") === 1
    && tierOf(rankedUnch, "Abomination's Prison") >= 3
    && tierOf(rankedUnch, "Unchained Soul of Sharvara") >= 3
    && idxOf(rankedUnch, "Wailing of the Unchained Souls") < idxOf(rankedUnch, "Infinite Impermanence")
    && idxOf(rankedUnch, "Infinite Impermanence") < idxOf(rankedUnch, "Unchained Soul of Sharvara"),
  `top5=[${rankedUnch.slice(0, 5).map((x) => `${x.name}:T${x.tier}`).join(", ")}]`);

// Still skips Fiendsmith's Sanct under Target-Closure!
let safeMainVictim1 = "", safeMainVictim2 = "";
const trialMain = cloneDeck(unch);
for (const rv of rankedUnch) {
  const backup = cloneDeck(trialMain);
  const te = trialMain.mainDeck.find((c) => c.name === rv.name);
  if (!te || te.count <= 0) continue;
  te.count -= 1;
  if (te.count <= 0) trialMain.mainDeck = trialMain.mainDeck.filter((c) => c !== te);
  if (!checkTargetClosure(unch, trialMain, ocgCards, ocgScripts).valid) { trialMain.mainDeck = backup.mainDeck; continue; }
  if (!safeMainVictim1) safeMainVictim1 = rv.name;
  else if (!safeMainVictim2) { safeMainVictim2 = rv.name; break; }
}
assert("Main victim ranking skips Fiendsmith's Sanct and picks Crossout/Wailing",
  safeMainVictim1 === "Crossout Designator" && safeMainVictim2 === "Wailing of the Unchained Souls",
  `first2=[${safeMainVictim1}, ${safeMainVictim2}]`);

// Witchcrafter-Endymion: Forbidden Crown / Bystreet / Magicalized Fusion in T0 ahead of Creation / Genni / Magicians' Souls
const rankedWc = rankMainUniversal(wc, new Set());
assert("Witchcrafter victim ranking: Crown/Talent (T0) < 1-of toolbox Bystreet/Magicalized (T2) < Creation/Genni/Souls (T3/4)",
  tierOf(rankedWc, "Forbidden Crown") === 0
    && tierOf(rankedWc, "Triple Tactics Talent") === 0
    && tierOf(rankedWc, "Witchcrafter Bystreet") === 2
    && tierOf(rankedWc, "Magicalized Fusion") === 2
    && tierOf(rankedWc, "Witchcrafter Creation") >= 3
    && tierOf(rankedWc, "Witchcrafter Genni") >= 3
    && tierOf(rankedWc, "Magicians' Souls") >= 3,
  `top5=[${rankedWc.slice(0, 5).map((x) => `${x.name}:T${x.tier}`).join(", ")}] | Bystreet:T${tierOf(rankedWc, "Witchcrafter Bystreet")} Magicalized:T${tierOf(rankedWc, "Magicalized Fusion")} Creation:T${tierOf(rankedWc, "Witchcrafter Creation")} Genni:T${tierOf(rankedWc, "Witchcrafter Genni")} Souls:T${tierOf(rankedWc, "Magicians' Souls")}`);

// Unchained v5: 1-of Deck-searchable toolbox targets (Escape, Abominable Unchained Soul) stay out of Tier 0!
const unchV5Path = path.join(ROOT, "data/decks/unchained-brew-v3-optimized-v5.json");
if (fs.existsSync(unchV5Path)) {
  const unchV5 = JSON.parse(fs.readFileSync(unchV5Path, "utf8"));
  const rankedV5 = rankMainUniversal(unchV5, v3Locked);
  assert("v5 1-of searchable toolbox targets (Escape, Abominable Soul) protected in T2 behind Wailing/Talent/Droplet/Crossout (T0)",
    tierOf(rankedV5, "Escape of the Unchained") === 2
      && tierOf(rankedV5, "Abominable Unchained Soul") === 2
      && tierOf(rankedV5, "Wailing of the Unchained Souls") === 0
      && tierOf(rankedV5, "Triple Tactics Talent") === 0
      && tierOf(rankedV5, "Forbidden Droplet") === 0
      && tierOf(rankedV5, "Crossout Designator") === 0,
    `Escape:T${tierOf(rankedV5, "Escape of the Unchained")} AbomSoul:T${tierOf(rankedV5, "Abominable Unchained Soul")} Wailing:T${tierOf(rankedV5, "Wailing of the Unchained Souls")} Talent:T${tierOf(rankedV5, "Triple Tactics Talent")} Droplet:T${tierOf(rankedV5, "Forbidden Droplet")} Crossout:T${tierOf(rankedV5, "Crossout Designator")}`);
}

console.log(`\n=== INVARIANT SUITE: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
