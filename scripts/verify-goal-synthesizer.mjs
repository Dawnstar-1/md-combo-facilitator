// Phase 2 Verification Suite: Functional Goal & Combo-Package Synthesizer
// Tests ZERO-hardcoded autonomous discovery across 5 distinct decks:
//   1. Synchron Core          -> Burn FTK (Catapult + DSF + Scarlight + Satellite) + E-Tele->Psi-Reflector->Assault Zone->Assault Sonic Warrior + Herald + Gamma/Driver
//   2. Crystron Earth Machine -> Burn FTK (Gustav Max multi-copy + Infernal Strike Fighter)
//   3. Unchained Fiendsmith   -> 0 FTK, Gryphon floodgate, counter-swap (-fiendsmith -> +Dominus Impulse), Gamma/Driver
//   4. Pure Unchained         -> 0 FTK, direct Dominus Impulse turn0-counter
//   5. Witchcrafter-Endymion  -> 0 FTK, NO Dominus Impulse (core attribute overlap)
//
// Usage: node scripts/verify-goal-synthesizer.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  mineBurnFtkPackages,
  mineMultiHopStarterBridges,
  mineFloodgateAndCounterPackages,
  synthesizeGoalPackages,
} from "../src/goal-package-synthesizer.mjs";
import { analyzeSeedCoreDna } from "../src/engine-catalog.mjs";
import { loadBanlist } from "../src/md-banlist.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data/ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data/ocg-scripts.json"), "utf8")) || {};
const banlist = loadBanlist({ ocgCards });

const nameToId = new Map();
for (const [idStr, c] of Object.entries(ocgCards)) {
  if (!c?.n) continue;
  const id = Number(idStr);
  const low = c.n.toLowerCase();
  const hasLua = Boolean(ocgScripts[`c${id}.lua`]);
  const prev = nameToId.get(low);
  if (!prev || (!prev.hasLua && hasLua)) nameToId.set(low, { id, name: c.n, hasLua });
}

function makeDeck(mainPairs, extraPairs = []) {
  const mk = (pairs) => pairs.map(([nm, count]) => {
    const info = nameToId.get(nm.toLowerCase());
    if (!info) throw new Error(`Card missing in ocg-cards.json: ${nm}`);
    return { id: info.id, name: info.name, count };
  });
  return { mainDeck: mk(mainPairs), extraDeck: mk(extraPairs) };
}

let passed = 0, failed = 0;
function assert(label, cond, detail = "") {
  if (cond) { passed++; console.log(`  PASS  ${label}${detail ? " — " + detail : ""}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? " — " + detail : ""}`); }
}

const t0 = Date.now();

console.log("=== 1. SYNCHRON CORE (FTK + 3-HOP ZERO-NS BRIDGE + FLOODGATE + GAMMA) ===");
const syncCore = makeDeck([
  ["Junk Synchron", 2], ["Junk Meister", 3], ["Synchro Fellowship", 3],
  ["Wheel Synchron", 1], ["Scrap Synchron", 1], ["Jet Synchron", 1],
  ["Stardust Synchron", 1], ["Full-Speed Warrior", 1], ["Reinforcement of the Army", 1],
  ["Assault Synchron", 1], ["Junk Armor", 1],
], [
  ["Junk Speeder", 1], ["Junk Warrior Extreme", 1], ["THE Star Ham", 1], ["Scrap Warrior", 1],
]);
const syncDna = analyzeSeedCoreDna({ main: syncCore.mainDeck, extra: syncCore.extraDeck }, ocgCards, ocgScripts);
const syncFtk = mineBurnFtkPackages(syncCore, syncDna, ocgCards, ocgScripts, banlist);
const syncFtkNames = new Set((syncFtk[0]?.extra || []).map((e) => e.name));
assert("Synchron FTK suite found (estBurn >= 5500)",
  syncFtk.length > 0 && syncFtk[0].estimatedBurn >= 5500,
  syncFtk[0] ? `estBurn=${syncFtk[0].estimatedBurn} extra=[${[...syncFtkNames].join(", ")}]` : "none");
for (const req of ["Catapult Warrior", "Dark Strike Fighter", "Scarlight Red Dragon Archfiend", "Satellite Warrior"]) {
  assert(`Synchron FTK includes ${req}`, syncFtkNames.has(req), `got=[${[...syncFtkNames].join(", ")}]`);
}
const syncBridges = mineMultiHopStarterBridges(syncCore, syncDna, ocgCards, ocgScripts, banlist);
const eteleBridge = syncBridges.find((b) =>
  b.main.some((m) => m.name === "Emergency Teleport")
  && b.main.some((m) => m.name === "Psi-Reflector")
  && b.main.some((m) => m.name === "Duel Evolution - Assault Zone")
  && b.main.some((m) => m.name === "Assault Sonic Warrior")
);
assert("Synchron 3-hop bridge discovers E-Tele -> Psi-Reflector -> Assault Zone -> Assault Sonic Warrior",
  Boolean(eteleBridge),
  syncBridges.slice(0, 3).map((b) => b.label).join(" | ") || "none");
const syncCounters = mineFloodgateAndCounterPackages(syncCore, syncDna, ocgCards, ocgScripts, banlist);
assert("Synchron counters include Herald of the Arc Light",
  syncCounters.some((p) => p.kind === "floodgate" && p.extra.some((e) => e.name === "Herald of the Arc Light")),
  `floodgates=[${syncCounters.filter((p) => p.kind === "floodgate").map((p) => p.extra[0]?.name).join(", ")}]`);
assert("Synchron counters include PSY-Framegear Gamma + Driver",
  syncCounters.some((p) => p.kind === "turn0-counter" && p.main.some((m) => m.name === "PSY-Framegear Gamma") && p.main.some((m) => m.name === "PSY-Frame Driver")));

console.log("\n=== 2. CRYSTRON / EARTH MACHINE CORE (GUSTAV MAX FTK) ===");
const crysCore = makeDeck([
  ["Scrap Recycler", 3], ["Crystron Smiger", 3], ["Crystron Sulfador", 2],
  ["Crystron Tristaros", 2], ["Crystron Inclusion", 3], ["Night Train Blue Traveler", 3],
  ["Heavy Freight Train Derricrane", 2], ["Machina Ruinforce", 1], ["Carnot the Eternal Machine", 1],
], []);
const crysDna = analyzeSeedCoreDna({ main: crysCore.mainDeck, extra: crysCore.extraDeck }, ocgCards, ocgScripts);
const crysFtk = mineBurnFtkPackages(crysCore, crysDna, ocgCards, ocgScripts, banlist);
const crysExtra = crysFtk[0]?.extra || [];
const gustav = crysExtra.find((e) => e.name === "Superdreadnought Rail Cannon Gustav Max");
assert("Crystron Earth Machine FTK suite found (estBurn >= 5500)",
  crysFtk.length > 0 && crysFtk[0].estimatedBurn >= 5500,
  crysFtk[0] ? `estBurn=${crysFtk[0].estimatedBurn} extra=[${crysExtra.map((e) => `${e.count}x ${e.name}`).join(", ")}]` : "none");
assert("Crystron FTK includes multi-copy Gustav Max (>= 2x)",
  Boolean(gustav && gustav.count >= 2), gustav ? `${gustav.count}x` : "missing");
assert("Crystron FTK includes Infernal Strike Fighter or Gustav Rocket",
  crysExtra.some((e) => e.name === "Infernal Strike Fighter" || e.name === "Superdreadnought Rail Cannon Gustav Rocket"),
  `extra=[${crysExtra.map((e) => e.name).join(", ")}]`);

console.log("\n=== 3. UNCHAINED FIENDSMITH (v5) ===");
const unchV5 = JSON.parse(fs.readFileSync(path.join(ROOT, "data/decks/unchained-brew-v3-optimized-v5.json"), "utf8"));
const unchDna = analyzeSeedCoreDna({ main: unchV5.mainDeck, extra: unchV5.extraDeck }, ocgCards, ocgScripts);
const unchFtk = mineBurnFtkPackages(unchV5, unchDna, ocgCards, ocgScripts, banlist);
assert("Unchained Fiendsmith emits 0 FTK packages (no false-positive spam)", unchFtk.length === 0, `got=${unchFtk.length}`);
const unchCounters = mineFloodgateAndCounterPackages(unchV5, unchDna, ocgCards, ocgScripts, banlist);
assert("Unchained finds Knightmare Gryphon floodgate",
  unchCounters.some((p) => p.kind === "floodgate" && p.extra.some((e) => e.name === "Knightmare Gryphon")),
  `floodgates=[${unchCounters.filter((p) => p.kind === "floodgate").map((p) => p.extra[0]?.name).join(", ")}]`);
assert("Unchained Fiendsmith finds counter-swap (-fiendsmith -> +Dominus Impulse)",
  unchCounters.some((p) => p.kind === "counter-swap" && p.removePkgId === "fiendsmith" && p.main.some((m) => m.name === "Dominus Impulse")),
  `swaps=[${unchCounters.filter((p) => p.kind === "counter-swap").map((p) => p.label).join(", ")}]`);
assert("Unchained finds PSY-Framegear Gamma + Driver (empty-board Spell starters)",
  unchCounters.some((p) => p.kind === "turn0-counter" && p.main.some((m) => m.name === "PSY-Framegear Gamma")));

console.log("\n=== 4. PURE UNCHAINED (NO FIENDSMITH) ===");
const pureUnch = {
  mainDeck: unchV5.mainDeck.filter((c) => c.pkg !== "fiendsmith"),
  extraDeck: unchV5.extraDeck.filter((c) => c.pkg !== "fiendsmith"),
};
const pureDna = analyzeSeedCoreDna({ main: pureUnch.mainDeck, extra: pureUnch.extraDeck }, ocgCards, ocgScripts);
const pureCounters = mineFloodgateAndCounterPackages(pureUnch, pureDna, ocgCards, ocgScripts, banlist);
assert("Pure Unchained recommends Dominus Impulse directly (turn0-counter)",
  pureCounters.some((p) => p.kind === "turn0-counter" && p.main.some((m) => m.name === "Dominus Impulse")),
  `counters=[${pureCounters.filter((p) => p.kind === "turn0-counter").map((p) => p.label).join(" | ")}]`);

console.log("\n=== 5. WITCHCRAFTER-ENDYMION ===");
const wc = JSON.parse(fs.readFileSync(path.join(ROOT, "data/decks/witchcrafter-endymion.json"), "utf8"));
const wcDna = analyzeSeedCoreDna({ main: wc.mainDeck, extra: wc.extraDeck }, ocgCards, ocgScripts);
const wcAll = synthesizeGoalPackages(wc, wcDna, ocgCards, ocgScripts, banlist);
assert("Witchcrafter emits 0 FTK packages", !wcAll.some((p) => p.kind === "ftk"));
assert("Witchcrafter does NOT recommend Dominus Impulse (core LIGHT/WATER/WIND conflict)",
  !wcAll.some((p) => (p.kind === "turn0-counter" || p.kind === "counter-swap") && p.main.some((m) => m.name === "Dominus Impulse")),
  `counters=[${wcAll.filter((p) => p.kind.includes("counter")).map((p) => p.label).join(" | ")}]`);

console.log("\n=== 6. RYZEAL (XYZ-LOCKED) NO SYNCHRO/LINK BURN OR RAGNARAIKA ===");
const rzTest = makeDeck([
  ["Ice Ryzeal", 1], ["Ext Ryzeal", 1], ["Sword Ryzeal", 1],
  ["Ash Blossom & Joyous Spring", 3], ["Effect Veiler", 3], ["Ghost Ogre & Snow Rabbit", 2],
], [
  ["Ryzeal Detonator", 1], ["Ryzeal Duo Drive", 1],
]);
const rzTestDna = analyzeSeedCoreDna({ main: rzTest.mainDeck, extra: rzTest.extraDeck }, ocgCards, ocgScripts);
const rzTestAll = synthesizeGoalPackages(rzTest, rzTestDna, ocgCards, ocgScripts, banlist);
assert("Ryzeal emits 0 FTK packages (no Synchro/Link burn under XYZ lock)",
  !rzTestAll.some((p) => p.kind === "ftk"),
  `ftk=[${rzTestAll.filter((p) => p.kind === "ftk").map((p) => p.label).join(" | ")}]`);
assert("Ryzeal emits 0 Ragnaraika Chain Coils floodgate",
  !rzTestAll.some((p) => (p.extra || []).some((e) => /ragnaraika chain coils/i.test(e.name))),
  `fg=[${rzTestAll.filter((p) => p.kind === "floodgate").map((p) => p.label).join(" | ")}]`);

console.log(`\n=== GOAL SYNTHESIZER SUITE: ${passed} passed, ${failed} failed (${Date.now() - t0}ms) ===`);
if (failed > 0) process.exit(1);
