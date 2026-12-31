// Tier 2: Golden Live-Duel Solver Probes for Witchcrafter-Zero / Brew-Zero
// Runs 6 fast deterministic probes against real EDOPro ocgcore.dll (x86) in parallel (~15-30s).
// Whenever a subtle solver, scoring, or telemetry bug is discovered, add 1 permanent probe here
// so it can never silently regress again.
//
// Usage:
//   node scripts/verify-solver-probes.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeDeckForOcg, discoverRelatedCardIds } from "../src/ocg-card-analyzer.mjs";
import { buildMergedSolverProfile, buildUniversalDeckProfile } from "../src/universal-deck-profiler.mjs";
import { getMetaBoardPresets } from "../src/going-second-engine.mjs";
import { buildUniversalOpponentPool, buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";
import { G1WorkerPool, G2WorkerPool } from "../src/solver-pool.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const G1_EXE = path.join(ROOT, "native", "ocg_live_solver_v4_5.exe");
const G2_EXE = path.join(ROOT, "native", "ocg_going_second_v3_3.exe");
const POOL_PATH = path.join(ROOT, "data", "universal-opponent-pool.json");

const ocgCardsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8"));
const ocgCards = ocgCardsRaw.cards || ocgCardsRaw;
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8"));

const SYSTEM_IDS = [
  14558127, 23434538, 10045474, 42141493, 94145021, 97268402,
  59438930, 84192580, 27204311, 73642296, 65681983, 24299458,
  25311006, 84121302, 54693926, 29301450, 40366667, 38814750, 49036338,
];

let passed = 0;
let failed = 0;

function check(label, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` (${detail})` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` (${detail})` : ""}`);
  }
}

function findCardId(name) {
  const low = name.toLowerCase();
  const hit = Object.entries(ocgCards).find(([, c]) => (c?.n || "").toLowerCase() === low && !c.al)
    || Object.entries(ocgCards).find(([, c]) => (c?.n || "").toLowerCase() === low);
  return hit ? Number(hit[0]) : null;
}

function expandDeck(slug) {
  const p = path.join(ROOT, "data", "decks", `${slug}.json`);
  const deck = JSON.parse(fs.readFileSync(p, "utf8"));
  const mainIds = [];
  for (const c of deck.mainDeck || []) {
    const cnt = Number(c.count ?? 1);
    for (let i = 0; i < cnt; i++) mainIds.push(Number(c.id));
  }
  const extraIds = [];
  for (const c of deck.extraDeck || []) {
    const cnt = Number(c.count ?? 1);
    for (let i = 0; i < cnt; i++) extraIds.push(Number(c.id));
  }
  return { deck, mainIds, extraIds };
}

function buildReqBase(slug) {
  const { deck, mainIds, extraIds } = expandDeck(slug);
  const prof = buildMergedSolverProfile(mainIds, extraIds, ocgCards, ocgScripts);
  const allIds = [...new Set([...mainIds, ...extraIds, ...SYSTEM_IDS, ...(prof.deckProfile.relatedIds || [])])];
  const cardsSubset = {};
  for (const id of allIds) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
  }
  return {
    deck,
    mainIds,
    extraIds,
    reqBase: {
      mainDeck: mainIds,
      extraDeck: extraIds,
      azModelPath: "",
      cardsSubset,
      scriptsSubset: ocgScripts,
      deckProfile: prof.deckProfile,
    },
  };
}

function pickHand(mainIds, wantIds) {
  const rest = [...mainIds];
  const hand = [];
  for (const id of wantIds) {
    if (!id) continue;
    const idx = rest.indexOf(id);
    if (idx >= 0) {
      hand.push(id);
      rest.splice(idx, 1);
    }
  }
  while (hand.length < 5 && rest.length > 0) hand.push(rest.shift());
  return hand;
}

function extractStepText(opt) {
  if (!opt) return "";
  return (opt.steps || [])
    .map((st) => (typeof st === "string"
      ? st
      : `${st.actionKey || ""} ${st.actionType || ""} ${st.cardName || ""} ${st.label || ""} ${(st.details || []).join(" ")}`))
    .join(" | ");
}

function bestOption(snap) {
  const opts = snap?.options || [];
  if (opts.length === 0) return null;
  return [...opts].sort((a, b) => (Number(b.bestScore ?? b.evScore ?? b.score ?? 0) - Number(a.bestScore ?? a.evScore ?? a.score ?? 0)))[0];
}

async function main() {
  const t0 = Date.now();
  console.log("=== TIER 2: GOLDEN LIVE-DUEL SOLVER PROBES ===");
  check("Native G1 v4_5 exists", fs.existsSync(G1_EXE), path.basename(G1_EXE));
  check("Native G2 v3_3 exists", fs.existsSync(G2_EXE), path.basename(G2_EXE));

  // --- Static check inside Probe 1: E-Tele must NOT be scored as settable disruption ---
  console.log("\n[Probe 1 Static] Quick-Play / Trap Settable Disruption Accuracy");
  const staticTargets = [
    ["Emergency Teleport", false],
    ["Forbidden Droplet", true],
    ["Book of Moon", true],
    ["The Fallen & The Virtuous", true],
    ["Infinite Impermanence", true],
    ["Escape of the Unchained", true],
    ["Dominus Impulse", true],
    ["Crossout Designator", true],
    ["Witchcrafter Celebration", true],
  ];
  const staticIds = staticTargets.map(([nm]) => findCardId(nm)).filter(Boolean);
  const staticProf = analyzeDeckForOcg(staticIds, [], ocgCards, ocgScripts);
  const settableSet = new Set(Object.keys(staticProf.settableDisruptions || {}));
  for (const [nm, expectSet] of staticTargets) {
    check(`${nm} settable=${expectSet}`, settableSet.has(nm) === expectSet, `got=${settableSet.has(nm)}`);
  }

  console.log("\n[Probe 1B Static] Step 5A Token Discovery & Card Classification Accuracy");
  const step5aNames = [
    "Branded in High Spirits",
    "True Light",
    "Beyond the Pendulum",
    "Stargazer Magician",
    "Exceed the Pendulum",
    "Number 104: Masquerade",
    "Odd-Eyes Vortex Dragon",
    "Firewall Dragon",
    "Horoscope Sorcerer, the Stargazer Magician",
    "Granguignol the Dusk Dragon",
    "Albion the Branded Dragon",
  ];
  const step5aIds = step5aNames.map((nm) => findCardId(nm)).filter(Boolean);
  const step5aProf = analyzeDeckForOcg(step5aIds, [], ocgCards, ocgScripts);
  const s5Settable = new Set(Object.keys(step5aProf.settableDisruptions || {}));
  const s5OppOnly = new Set(step5aProf.oppTurnOnlyActs || []);
  const s5DefNeg = new Set(step5aProf.defensiveChainNegates || []);
  const s5EpActive = new Set(step5aProf.endPhaseActiveNames || []);
  const s5Bosses = step5aProf.bossProfiles || {};
  check("Branded in High Spirits settable=false", !s5Settable.has("Branded in High Spirits"), `got=${s5Settable.has("Branded in High Spirits")}`);
  check("True Light settable=true", s5Settable.has("True Light"), `got=${s5Settable.has("True Light")}`);
  check("True Light NOT in oppTurnOnlyActs", !s5OppOnly.has("True Light"), `got=${s5OppOnly.has("True Light")}`);
  check("Beyond the Pendulum NOT in oppTurnOnlyActs", !s5OppOnly.has("Beyond the Pendulum"), `got=${s5OppOnly.has("Beyond the Pendulum")}`);
  check("Beyond the Pendulum NOT in bossProfiles", !s5Bosses["Beyond the Pendulum"], `got=${Boolean(s5Bosses["Beyond the Pendulum"])}`);
  check("Stargazer Magician NOT in oppTurnOnlyActs", !s5OppOnly.has("Stargazer Magician"), `got=${s5OppOnly.has("Stargazer Magician")}`);
  check("Stargazer Magician NOT in bossProfiles", !s5Bosses["Stargazer Magician"], `got=${Boolean(s5Bosses["Stargazer Magician"])}`);
  check("Exceed the Pendulum NOT in bossProfiles", !s5Bosses["Exceed the Pendulum"], `got=${Boolean(s5Bosses["Exceed the Pendulum"])}`);
  check("Number 104: Masquerade NOT in bossProfiles", !s5Bosses["Number 104: Masquerade"], `got=${Boolean(s5Bosses["Number 104: Masquerade"])}`);
  check("Odd-Eyes Vortex Dragon IN oppTurnOnlyActs", s5OppOnly.has("Odd-Eyes Vortex Dragon"), `got=${s5OppOnly.has("Odd-Eyes Vortex Dragon")}`);
  check("Odd-Eyes Vortex Dragon IN defensiveChainNegates", s5DefNeg.has("Odd-Eyes Vortex Dragon"), `got=${s5DefNeg.has("Odd-Eyes Vortex Dragon")}`);
  check("Firewall Dragon scaleByCoLink=true", s5Bosses["Firewall Dragon"]?.scaleByCoLink === true, `got=${s5Bosses["Firewall Dragon"]?.scaleByCoLink}`);
  check("Horoscope Sorcerer boss zone=SZONE", s5Bosses["Horoscope Sorcerer, the Stargazer Magician"]?.zone === "SZONE", `got=${s5Bosses["Horoscope Sorcerer, the Stargazer Magician"]?.zone}`);
  check("Horoscope Sorcerer NOT in oppTurnOnlyActs", !s5OppOnly.has("Horoscope Sorcerer, the Stargazer Magician"), `got=${s5OppOnly.has("Horoscope Sorcerer, the Stargazer Magician")}`);
  check("Granguignol the Dusk Dragon kind=opp-turn-tag", s5Bosses["Granguignol the Dusk Dragon"]?.kind === "opp-turn-tag", `got=${s5Bosses["Granguignol the Dusk Dragon"]?.kind}`);
  check("Granguignol the Dusk Dragon NOT in oppTurnOnlyActs", !s5OppOnly.has("Granguignol the Dusk Dragon"), `got=${s5OppOnly.has("Granguignol the Dusk Dragon")}`);
  check("Albion the Branded Dragon IN endPhaseActiveNames", s5EpActive.has("Albion the Branded Dragon"), `got=${s5EpActive.has("Albion the Branded Dragon")}`);
  const sanctRelated = discoverRelatedCardIds([35552985], ocgCards, ocgScripts);
  check("Fiendsmith's Sanct discovers Token 35552986", sanctRelated.includes(35552986), `related=${sanctRelated.join(",")}`);
  const zProf = buildUniversalDeckProfile([21522601, 76794549, 94415058], [7594154, 45819647], ocgCards, ocgScripts);
  check(
    "Zenna+Selene GY-mediated score for Madame Verre >= 0.45",
    (zProf.gyTargetScores?.["Witchcrafter Madame Verre"] || 0) >= 0.45,
    `got=${zProf.gyTargetScores?.["Witchcrafter Madame Verre"] || 0}`
  );
  check(
    "Bridge graph ranks Astrograph > Stargazer",
    (zProf.cardBridgeScores?.["Astrograph Sorcerer"] || 0) > (zProf.cardBridgeScores?.["Stargazer Magician"] || 0),
    `astro=${zProf.cardBridgeScores?.["Astrograph Sorcerer"] || 0}, star=${zProf.cardBridgeScores?.["Stargazer Magician"] || 0}`
  );
  const malissReq = buildReqBase("maliss-ydk");
  const malissGyScores = malissReq.reqBase.deckProfile.gyTargetScores || {};
  check(
    "Maliss GY-mediated score for Dormouse >= 0.55",
    (malissGyScores["Maliss <P> Dormouse"] || 0) >= 0.55,
    `got=${malissGyScores["Maliss <P> Dormouse"] || 0}`
  );
  const malissLocks = new Set(malissReq.reqBase.deckProfile.turnLockingEffects || []);
  check(
    "turnLockingEffects detects Allied Code Talker @Ignister",
    malissLocks.has("Allied Code Talker @Ignister"),
    `got=${[...malissLocks].join(",")}`
  );
  check(
    "turnLockingEffects excludes Maliss <P> Dormouse",
    !malissLocks.has("Maliss <P> Dormouse"),
    `got=${[...malissLocks].join(",")}`
  );
  const malissBosses = malissReq.reqBase.deckProfile.bossProfiles || {};
  const malissDefNeg = new Set(malissReq.reqBase.deckProfile.defensiveChainNegates || []);
  const malissRevivers = malissReq.reqBase.deckProfile.settableReviverTargets || {};
  check(
    "Linguriboh NOT in bossProfiles",
    !malissBosses["Linguriboh"],
    `got=${Boolean(malissBosses["Linguriboh"])}`
  );
  check(
    "Linguriboh IN defensiveChainNegates",
    malissDefNeg.has("Linguriboh"),
    `got=${malissDefNeg.has("Linguriboh")}`
  );
  const gwcRev = malissRevivers["Maliss <C> GWC-06"];
  check(
    "settableReviverTargets[GWC-06] includes Hearts Crypter (GY+Rem)",
    Boolean(gwcRev && gwcRev.fromGy === true && gwcRev.fromRem === true && (gwcRev.targets || []).includes("Maliss <Q> Hearts Crypter")),
    `got=${JSON.stringify(gwcRev)}`
  );
  const unchS2 = buildReqBase("unchained-s2-brew");
  const unchRev = unchS2.reqBase.deckProfile.settableReviverTargets?.["Abominable Chamber of the Unchained"];
  check(
    "settableReviverTargets[Abominable Chamber] includes Unchained Soul of Rage",
    Boolean(unchRev && unchRev.fromGy === true && (unchRev.targets || []).includes("Unchained Soul of Rage")),
    `got=${JSON.stringify(unchRev)}`
  );
  const malissHts = new Set(malissReq.reqBase.deckProfile.handtraps || []);
  const malissBridge = malissReq.reqBase.deckProfile.cardBridgeScores || {};
  check(
    "Maliss <P> March Hare NOT in handtraps and bridge >= 0.55",
    !malissHts.has("Maliss <P> March Hare") && (malissBridge["Maliss <P> March Hare"] || 0) >= 0.55,
    `inHt=${malissHts.has("Maliss <P> March Hare")}, bridge=${malissBridge["Maliss <P> March Hare"] || 0}`
  );
  check(
    "Bystial Druiswurm NOT in handtraps",
    !malissHts.has("Bystial Druiswurm"),
    `inHt=${malissHts.has("Bystial Druiswurm")}`
  );

  // --- Live Parallel Probes ---
  const syncS2 = buildReqBase("synchron-s2-brew");
  const syncDc48 = buildReqBase("meta-dc-dec2026-synchron-ftk");
  const wcDeck = buildReqBase("witchcrafter-endymion");
  const branded = buildReqBase("branded-despia-ydk");
  const unchFs = buildReqBase("meta-dc-dec2026-unchained-fiendsmith");

  const p1Hand = pickHand(syncS2.mainIds, [67723438, 14558127, 10045474, 42141493, 23434538]);
  const p2Hand = pickHand(syncDc48.mainIds, [73218792, 77202120, 43834302, 67723438, 14558127]);
  const p3Hand = pickHand(unchS2.mainIds, [26236560, 27412542, 14558127, 10045474, 42141493]);
  const p4Hand = pickHand(wcDeck.mainIds, [14558127, 21744288, 57916305, 97631303, 10045474]);
  const fallenId = findCardId("The Fallen & The Virtuous") || 30271097;
  const openingId = findCardId("Branded Opening") || 36637374;
  const p5Hand = pickHand(branded.mainIds, [62962630, fallenId, openingId, 14558127, 10045474]);
  const engraverId = findCardId("Fiendsmith Engraver") || 60764609;
  const p7Hand = pickHand(unchFs.mainIds, [engraverId, 14558127, 94145021, 59438930, 42141493]);

  const g1Pool = new G1WorkerPool({ exePath: G1_EXE, workers: process.env.CI ? 2 : 4, threads: process.env.CI ? 2 : 4, rootDir: ROOT });
  const g2Pool = new G2WorkerPool({ exePath: G2_EXE, workers: 1, threads: process.env.CI ? 2 : 4, rootDir: ROOT });

  const CI_MULT = process.env.CI ? 1.5 : 1.0;
  const ms = (base) => Math.round(base * CI_MULT);

  try {
    console.log(`\n[Probes 1-5, 7 Live] Running 6 G1 probes in parallel across 4 workers (CI_MULT=${CI_MULT})...`);
    const g1Tasks = [
      { reqBase: syncS2.reqBase, handIds: p1Hand, worldHandtraps: [[]], maxMs: ms(4000), seed: 12345, deckSeeds: [12346], exportSamples: false },
      { reqBase: syncDc48.reqBase, handIds: p2Hand, worldHandtraps: [[]], maxMs: ms(5000), seed: 22345, deckSeeds: [22346], exportSamples: false },
      { reqBase: unchS2.reqBase, handIds: p3Hand, worldHandtraps: [[]], maxMs: ms(4000), seed: 32345, deckSeeds: [32346], exportSamples: false },
      { reqBase: wcDeck.reqBase, handIds: p4Hand, worldHandtraps: [[{ ht: "fuwalos", step: 0 }]], maxMs: ms(4500), seed: 42345, deckSeeds: [42346], exportSamples: false },
      { reqBase: branded.reqBase, handIds: p5Hand, worldHandtraps: [[{ ht: "imperm", step: 0 }]], maxMs: ms(4000), seed: 52345, deckSeeds: [52346], exportSamples: false },
      { reqBase: { ...unchFs.reqBase, allowTopdeckDraws: false }, handIds: p7Hand, worldHandtraps: [[]], maxMs: ms(5000), seed: 62345, deckSeeds: [62346], exportSamples: false },
    ];
    const [r1, r2, r3, r4, r5, r7] = await g1Pool.solveBatch(g1Tasks);

    // Probe 1 Live: E-Tele Only
    const b1 = bestOption(r1);
    const b1Text = extractStepText(b1);
    const b1Key = b1?.actionKey || b1?.label || "";
    const sc1 = Number(b1?.bestScore ?? b1?.evScore ?? b1?.score ?? 0);
    const int1 = Number(b1?.evInt ?? b1?.bestInt ?? b1?.intCount ?? 0);
    console.log(`  [P1] rollouts=${r1.rollouts} top=${b1Key} int=${int1} sc=${sc1.toFixed(2)} burn=${b1?.maxBurn ?? 0}`);
    check("P1 E-Tele Live: rollouts >= 20", r1.rollouts >= 20, `got=${r1.rollouts}`);
    check("P1 E-Tele Live: top NOT SET:Emergency Teleport", !/^SET:Emergency Teleport$/i.test(b1Key), `top=${b1Key}`);
    check("P1 E-Tele Live: telemetry sees Emergency Teleport", /emergency teleport/i.test(b1Text), b1Text.slice(0, 90));
    check("P1 E-Tele Live: summons Psi-Reflector", /psi-reflector/i.test(b1Text));
    check("P1 E-Tele Live: int >= 3", int1 >= 3, `int=${int1}`);

    // Probe 2 Live: DC #48 Synchron God Hand Burn/Combo
    const b2 = bestOption(r2);
    const b2Key = b2?.actionKey || b2?.label || "";
    const maxBurn2 = Math.max(...(r2.options || []).map((o) => Number(o.maxBurn || 0)), 0);
    const ftk2 = (r2.options || []).some((o) => Boolean(o.isFtk));
    const bestInt2 = Math.max(...(r2.options || []).map((o) => Number(o.evInt ?? o.bestInt ?? o.intCount ?? 0)), 0);
    console.log(`  [P2] rollouts=${r2.rollouts} top=${b2Key} bestInt=${bestInt2} maxBurn=${maxBurn2} isFtk=${ftk2}`);
    check("P2 DC #48: rollouts >= 20", r2.rollouts >= 20, `got=${r2.rollouts}`);
    check("P2 DC #48: top NOT SET:Emergency Teleport", !/^SET:Emergency Teleport$/i.test(b2Key), `top=${b2Key}`);
    check("P2 DC #48: bestInt >= 3", bestInt2 >= 3, `bestInt=${bestInt2}`);
    check("P2 DC #48: maxBurn >= 1500 or FTK", ftk2 || maxBurn2 >= 1500, `maxBurn=${maxBurn2}, isFtk=${ftk2}`);

    // Probe 3 Live: Unchained Core Combo
    const b3 = bestOption(r3);
    const sc3 = Number(b3?.bestScore ?? b3?.evScore ?? b3?.score ?? 0);
    const int3 = Number(b3?.evInt ?? b3?.bestInt ?? b3?.intCount ?? 0);
    console.log(`  [P3] rollouts=${r3.rollouts} top=${b3?.actionKey || b3?.label} int=${int3} sc=${sc3.toFixed(2)}`);
    check("P3 Unchained: rollouts >= 20", r3.rollouts >= 20, `got=${r3.rollouts}`);
    check("P3 Unchained: int >= 3", int3 >= 3, `int=${int3}`);
    check("P3 Unchained: score >= 4.0", sc3 >= 4.0, `sc=${sc3.toFixed(2)}`);

    // Probe 4 Live: Witchcrafter Standby Fuwalos + Ash Defend
    const b4 = bestOption(r4);
    const sc4 = Number(b4?.bestScore ?? b4?.evScore ?? b4?.score ?? 0);
    const draws4 = Number(b4?.oppDraws ?? b4?.evOppDraws ?? -1);
    const b4Text = extractStepText(b4);
    console.log(`  [P4] rollouts=${r4.rollouts} top=${b4?.actionKey || b4?.label} sc=${sc4.toFixed(2)} oppDraws=${draws4}`);
    check("P4 WC Fuwalos+Ash: rollouts >= 20", r4.rollouts >= 20, `got=${r4.rollouts}`);
    check("P4 WC Fuwalos+Ash: negates Fuwalos (oppDraws=0 or Ash chained)", draws4 === 0 || /ash blossom/i.test(b4Text), `oppDraws=${draws4}`);
    check("P4 WC Fuwalos+Ash: score >= 3.8", sc4 >= 3.8, `sc=${sc4.toFixed(2)}`);

    // Probe 5 Live: Branded Open-CL2 vs Imperm
    const b5 = bestOption(r5);
    const sc5 = Number(b5?.bestScore ?? b5?.evScore ?? b5?.score ?? 0);
    const int5 = Number(b5?.evInt ?? b5?.bestInt ?? b5?.intCount ?? 0);
    console.log(`  [P5] rollouts=${r5.rollouts} top=${b5?.actionKey || b5?.label} sc=${sc5.toFixed(2)} int=${int5}`);
    check("P5 Branded vs Imperm: rollouts >= 20", r5.rollouts >= 20, `got=${r5.rollouts}`);
    check("P5 Branded vs Imperm: score >= 3.0", sc5 >= 3.0, `sc=${sc5.toFixed(2)}`);

    // Probe 7 Live: Fiendsmith Engraver 1cc with slim cardsSubset (Sanct Token 35552986)
    const b7 = bestOption(r7);
    const b7Key = b7?.actionKey || b7?.label || "";
    const sc7 = Number(b7?.bestScore ?? b7?.evScore ?? b7?.score ?? 0);
    const int7 = Number(b7?.evInt ?? b7?.bestInt ?? b7?.intCount ?? 0);
    const b7Summary = String(b7?.summary || "");
    const b7HandHt = (b7Summary.match(/\[\+(\d+)\s+Hand HT\]/i) ? Number(b7Summary.match(/\[\+(\d+)\s+Hand HT\]/i)[1]) : 0) + (/\[\+Maxx "C"\]/i.test(b7Summary) ? 1 : 0);
    const b7BoardInt = Math.max(0, int7 - b7HandHt);
    console.log(`  [P7] rollouts=${r7.rollouts} top=${b7Key} boardInt=${b7BoardInt} totalInt=${int7} sc=${sc7.toFixed(2)} | ${b7Summary}`);
    check("P7 Fiendsmith 1cc: slim cardsSubset has Token 35552986", Boolean(unchFs.reqBase.cardsSubset["35552986"]));
    check("P7 Fiendsmith 1cc: rollouts >= 20", r7.rollouts >= 20, `got=${r7.rollouts}`);
    check("P7 Fiendsmith 1cc: top NOT NS:Mulcharmy Fuwalos", !/^NS:Mulcharmy Fuwalos$/i.test(b7Key), `top=${b7Key}`);
    check("P7 Fiendsmith 1cc: boardInt >= 2 or boss board sc >= 6.5", b7BoardInt >= 2 || (sc7 >= 6.5 && (b7?.topBosses || []).length > 0), `boardInt=${b7BoardInt}, sc=${sc7.toFixed(2)}`);
    check("P7 Fiendsmith 1cc: no topdeck Maxx \"C\" leak", !/\[\+Maxx "C"\]/i.test(b7Summary), `summary=${b7Summary}`);

    // Probe 6 Live: G2 Board Break
    console.log("\n[Probe 6 Live] Running G2 Board Break probe...");
    const baronneId = findCardId("Baronne de Fleur") || 84815190;
    const spId = findCardId("S:P Little Knight") || 29301450;
    const oppIds = [baronneId, spId];
    const oppProfiles = buildOppProfilesMap(oppIds, ocgCards, ocgScripts);
    const p6Hand = pickHand(unchS2.mainIds, [26236560, 27412542, 88554436, 14558127, 10045474]);
    const g2Base = {
      mainDeck: unchS2.mainIds,
      extraDeck: unchS2.extraIds,
      deckProfile: unchS2.reqBase.deckProfile,
      azModelPath: "",
    };
    const scenario = {
      label: "probe6-baronne",
      worldOppBoards: [0, 1, 2, 3].map((pat) => ({
        mzone: [{ code: baronneId, def: false, overlays: [], equips: [], atkOverride: 0 }],
        szone: [],
        gy: [],
        extra: [spId],
        hand: [],
        defenderPatience: pat,
      })),
      oppProfiles,
    };
    const r6 = await g2Pool.solve(g2Base, p6Hand, scenario, ms(4000), [62346, 62347, 62348, 62349], false, 62345);
    const ev6 = Number(r6?.evScore ?? 0);
    console.log(`  [P6] rollouts=${r6?.rollouts ?? 0} ev=${ev6.toFixed(2)} clear=${Math.round(Number(r6?.clearRate ?? 0) * 100)}%`);
    check("P6 G2 Break: rollouts >= 15", Number(r6?.rollouts ?? 0) >= 15, `got=${r6?.rollouts ?? 0}`);
    check("P6 G2 Break: ev > 0", ev6 > 0, `ev=${ev6.toFixed(2)}`);
  } finally {
    g1Pool.close();
    g2Pool.close();
  }

  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n=== SOLVER PROBES: ${passed} passed, ${failed} failed (${dt}s) ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
