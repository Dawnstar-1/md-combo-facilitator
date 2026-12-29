// Witchcrafter-Zero Stage C: Universal Mid-Duel Scan-and-Solve Pipeline
// Reconstructs ANY opponent's Turn-1 board directly from a Master Duel Duel Log scan
// (zero hard-coded opponent decks!), decomposes every opponent card from its real EDOPro Lua script,
// and solves the optimal Going-Second sequencing / baiting / OTK / MP2-rebuild line in ocgcore.dll!
//
// Usage:
//   Live mid-duel scan:
//     node scripts/scan-mid-duel.mjs --scan --hand "Magicians' Souls, Witchcrafter Creation, ..."
//   From an existing replay folder:
//     node scripts/scan-mid-duel.mjs --replay data/replays/g2_game2_20261215_071056 --ms 8000

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildMergedSolverProfile } from "../src/universal-deck-profiler.mjs";
import { buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SOLVER_EXE = fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_3.exe"))
  ? path.join(ROOT, "native", "ocg_going_second_v3_3.exe")
  : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_2.exe"))
    ? path.join(ROOT, "native", "ocg_going_second_v3_2.exe")
    : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_1.exe"))
      ? path.join(ROOT, "native", "ocg_going_second_v3_1.exe")
      : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3.exe"))
        ? path.join(ROOT, "native", "ocg_going_second_v3.exe")
        : path.join(ROOT, "native", "ocg_going_second_v2.exe");

const args = process.argv.slice(2);
function getFlag(name, defVal = "") {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const DECK_ID = getFlag("deck", "witchcrafter-endymion");
const MODEL_TAG = getFlag("model-tag", "v3-g2b");
const MAX_MS = Math.max(2000, Number(getFlag("ms", "8000")));
const THREADS = Math.max(1, Number(getFlag("threads", String(Math.min(6, os.cpus().length)))));
const WORLDS = Math.max(1, Math.min(4, Number(getFlag("worlds", "4"))));
const HAND_ARG = getFlag("hand", "").trim();
let REPLAY_DIR = getFlag("replay", "").trim();

const TYPE_MONSTER    = 0x1;
const TYPE_SPELL      = 0x2;
const TYPE_TRAP       = 0x4;
const TYPE_QUICKPLAY  = 0x10000;
const TYPE_CONTINUOUS = 0x20000;
const TYPE_FIELD      = 0x80000;
const TYPE_XYZ        = 0x800000;

const KNOWN_T1_OUR_HTS = new Set([
  "ash blossom & joyous spring", "droll & lock bird", "ghost ogre & snow rabbit",
  "ghost belle & haunted mansion", "maxx \"c\"", "mulcharmy fuwalos",
  "mulcharmy purulia", "mulcharmy meowls", "nibiru, the primal being",
  "effect veiler", "infinite impermanence", "fydraulis harmonia"
]);

const UNKNOWN_BACKROW_POOL = [10045474, 24224830, 40605147, 14087893, 83326048, 70368879];
const UNKNOWN_HT_POOL = [14558127, 97268402, 94145021, 59438930, 27204311, 23434538, 70088809, 70368879];
const GENERIC_OVERLAYS = [14558127, 97268402];

const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "decks", `${DECK_ID}.json`), "utf8"));

const globalNameToId = new Map();
for (const [idStr, c] of Object.entries(ocgCards)) {
  if (!c?.n) continue;
  const low = c.n.toLowerCase();
  if (!globalNameToId.has(low) || !c.al) globalNameToId.set(low, Number(idStr));
}

function lookupCardId(name) {
  if (!name) return 0;
  const low = name.trim().toLowerCase();
  if (globalNameToId.has(low)) return globalNameToId.get(low);
  for (const [k, id] of globalNameToId.entries()) {
    if (k.includes(low) || low.includes(k)) return id;
  }
  return 0;
}

/**
 * Reconstruct opponent's Turn-1 ending board (mirror-safe!) from duel_clean.json.
 */
export function reconstructOppBoardFromDuelLog(duelClean) {
  const events = duelClean.events || [];
  const t1 = events.filter((e) => e.turn === 1 && e.type === "ACTION");

  const oppMZone = []; // array of { id, name, def }
  const oppFaceUpSZone = []; // array of { id, name }
  const oppGy = [];
  const searchedUnused = []; // public knowledge cards opponent Added on Turn 1 and hasn't spent yet!
  let totalSetBackrow = 0;
  let cardsAddedToHand = 0;
  let cardsPlayedFromHand = 0;

  const removeOne = (arr, id) => {
    const idx = arr.findIndex((x) => x.id === id);
    if (idx >= 0) arr.splice(idx, 1);
  };
  const consumeSearched = (id) => {
    const idx = searchedUnused.indexOf(id);
    if (idx >= 0) searchedUnused.splice(idx, 1);
  };

  for (const ev of t1) {
    const cardName = ev.card || "";
    const low = cardName.toLowerCase();
    // Skip Player 0's Turn-1 handtraps (opponent doesn't control our Ash/Fuwalos!)
    if (ev.inDeck && KNOWN_T1_OUR_HTS.has(low)) continue;

    const cid = lookupCardId(cardName);
    if (!cid) continue;
    const c = ocgCards[String(cid)];
    const t = Number(c?.t || 0);
    const isMon = (t & TYPE_MONSTER) !== 0;
    const isFieldOrCont = (t & (TYPE_CONTINUOUS | TYPE_FIELD)) !== 0;

    if (["Normal Summon", "Special Summon", "Fusion Summon", "Synchro Summon", "Xyz Summon", "Link Summon"].includes(ev.action)) {
      if (isMon) {
        oppMZone.push({ id: cid, name: c.n, def: false });
        consumeSearched(cid);
        if (ev.action === "Normal Summon") cardsPlayedFromHand++;
      }
    } else if (ev.action === "Set") {
      if (isMon) { oppMZone.push({ id: cid, name: c.n, def: true }); consumeSearched(cid); }
      else totalSetBackrow++;
      cardsPlayedFromHand++;
    } else if (ev.action === "Activate") {
      consumeSearched(cid);
      if (isFieldOrCont && !oppFaceUpSZone.some((s) => s.id === cid)) {
        oppFaceUpSZone.push({ id: cid, name: c.n });
      } else if ((t & (TYPE_SPELL | TYPE_TRAP)) !== 0 && !isFieldOrCont) {
        oppGy.push(cid);
      }
      if (!oppMZone.some((m) => m.id === cid)) cardsPlayedFromHand++;
    } else if (["Send", "Tribute", "Destroy", "Discard"].includes(ev.action)) {
      removeOne(oppMZone, cid);
      removeOne(oppFaceUpSZone, cid);
      consumeSearched(cid);
      oppGy.push(cid);
    } else if (ev.action === "Banish") {
      removeOne(oppMZone, cid);
      removeOne(oppFaceUpSZone, cid);
      consumeSearched(cid);
      const gi = oppGy.indexOf(cid);
      if (gi >= 0) oppGy.splice(gi, 1);
    } else if (ev.action === "Add") {
      cardsAddedToHand++;
      searchedUnused.push(cid);
    }
  }

  // Decompose all unused searched cards so any searched Trap / Quick-Play disruption is pinned into known Set Backrow!
  const searchedProfiles = buildOppProfilesMap(searchedUnused, ocgCards, ocgScripts);
  const knownSearchedSets = [];
  const knownSearchedHand = [];
  for (const cid of searchedUnused) {
    const c = ocgCards[String(cid)];
    const t = Number(c?.t || 0);
    const pr = searchedProfiles[String(cid)] || {};
    const isSettableDisrupt = ((t & TYPE_TRAP) !== 0 || (t & TYPE_QUICKPLAY) !== 0) &&
      (pr.omniNegate || pr.monsterNegate || pr.spellTrapNegate || pr.targetedRemoval || pr.nonTargetedRemoval ||
       pr.gyLock || pr.ssLock || pr.spellLock || pr.monsterEffLock || (t & TYPE_TRAP) !== 0 || (t & TYPE_QUICKPLAY) !== 0);
    if (isSettableDisrupt && knownSearchedSets.length < Math.max(totalSetBackrow, 5 - oppFaceUpSZone.length)) {
      knownSearchedSets.push(cid);
    } else {
      knownSearchedHand.push(cid);
    }
  }

  // Total set backrow is AT LEAST the count of searched settable disruptions (capped by open S/T zones)!
  const maxSZone = Math.max(0, 5 - oppFaceUpSZone.length);
  const pinnedSets = knownSearchedSets.slice(0, maxSZone);
  const finalTotalSets = Math.min(maxSZone, Math.max(totalSetBackrow, pinnedSets.length));
  const unknownSetCount = Math.max(0, finalTotalSets - pinnedSets.length);

  const estTotalHand = Math.max(knownSearchedHand.length, Math.min(5, 5 - Math.min(5, Math.floor(cardsPlayedFromHand * 0.6)) + Math.min(3, Math.floor(cardsAddedToHand * 0.5)) - pinnedSets.length));
  const unknownHandCount = Math.max(0, estTotalHand - knownSearchedHand.length);

  const mzone = oppMZone.slice(0, 5).map((m) => {
    const c = ocgCards[String(m.id)];
    const isXyz = ((Number(c?.t || 0)) & TYPE_XYZ) !== 0;
    return { code: m.id, def: m.def, overlays: isXyz ? [...GENERIC_OVERLAYS] : [] };
  });
  const szoneFaceUp = oppFaceUpSZone.slice(0, 5).map((s) => ({ code: s.id, faceDown: false }));

  // Infer Player 0's Turn-2 hand from replay if --hand wasn't provided
  const t2My = events.filter((e) => e.turn === 2 && e.type === "ACTION" && e.inDeck);
  const inferredHand = [];
  const seenAddedT2 = new Set();
  for (const e of t2My) {
    if (e.action === "Add") seenAddedT2.add(e.card);
    else if (!seenAddedT2.has(e.card) && ["Activate", "Normal Summon", "Set", "Discard"].includes(e.action)) {
      const id = lookupCardId(e.card);
      if (id && !inferredHand.includes(id) && inferredHand.length < 6) inferredHand.push(id);
    }
  }

  return { mzone, szoneFaceUp, pinnedSets, gy: [...new Set(oppGy)], unknownSetCount, knownSearchedHand, unknownHandCount, inferredHand };
}

async function main() {
  if (hasFlag("scan")) {
    console.log("Running live Master Duel Duel Log capture...");
    execFileSync("powershell", ["-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "scripts", "capture-duel-log.ps1"), "-Name", "live_scan"], { stdio: "inherit" });
    const dirs = fs.readdirSync(path.join(ROOT, "data", "replays"))
      .filter((f) => f.startsWith("live_scan_"))
      .sort()
      .reverse();
    if (dirs.length === 0) throw new Error("No live_scan_* replay folder created.");
    REPLAY_DIR = path.join(ROOT, "data", "replays", dirs[0]);
  }

  if (!REPLAY_DIR) {
    console.error("Usage: node scripts/scan-mid-duel.mjs --replay <dir> [--hand \"Card1, Card2, ...\"] [--ms 8000]");
    console.error("   or: node scripts/scan-mid-duel.mjs --scan [--hand \"Card1, Card2, ...\"]");
    process.exit(1);
  }

  const fullReplayDir = path.isAbsolute(REPLAY_DIR) ? REPLAY_DIR : path.resolve(ROOT, REPLAY_DIR);
  const cleanJsonPath = path.join(fullReplayDir, "duel_clean.json");
  if (!fs.existsSync(cleanJsonPath)) throw new Error(`Missing duel_clean.json in ${fullReplayDir}`);

  const duelClean = JSON.parse(fs.readFileSync(cleanJsonPath, "utf8"));
  const recon = reconstructOppBoardFromDuelLog(duelClean);

  const mainDeckIds = [], extraDeckIds = [];
  for (const c of deck.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) mainDeckIds.push(c.id);
  for (const c of deck.extraDeck || []) for (let i = 0; i < (c.count || 1); i++) extraDeckIds.push(c.id);
  const { deckProfile } = buildMergedSolverProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);

  let handIds = [];
  if (HAND_ARG) {
    handIds = HAND_ARG.split(",").map((s) => lookupCardId(s.trim())).filter(Boolean);
  } else {
    handIds = [...recon.inferredHand];
    // Pad to 6 from main deck if replay didn't reveal all 6 opening cards
    for (const cid of mainDeckIds) {
      if (handIds.length >= 6) break;
      if (!handIds.includes(cid)) handIds.push(cid);
    }
  }

  // Build 4 blind worlds: pin KNOWN searched Set backrow & KNOWN searched hand cards identically in every world;
  // ONLY randomize the remaining truly unknown set slots & unknown hand slots!
  const allOppIds = new Set([...recon.gy, ...recon.pinnedSets, ...recon.knownSearchedHand, 29301450, 93125329, 97204936]);
  for (const m of recon.mzone) { allOppIds.add(m.code); for (const ov of m.overlays) allOppIds.add(ov); }
  for (const s of recon.szoneFaceUp) allOppIds.add(s.code);

  const worldOppBoards = [];
  const patience = [0, 1, 1, 2];
  for (let w = 0; w < WORLDS; w++) {
    const wSZone = [
      ...recon.szoneFaceUp.map((s) => ({ ...s })),
      ...recon.pinnedSets.map((cid) => ({ code: cid, faceDown: true })),
    ];
    for (let u = 0; u < recon.unknownSetCount; u++) {
      const tid = UNKNOWN_BACKROW_POOL[(w * 3 + u) % UNKNOWN_BACKROW_POOL.length];
      wSZone.push({ code: tid, faceDown: true });
      allOppIds.add(tid);
    }
    const wHand = [...recon.knownSearchedHand];
    for (let h = 0; h < recon.unknownHandCount; h++) {
      const hid = UNKNOWN_HT_POOL[(w * 2 + h) % UNKNOWN_HT_POOL.length];
      wHand.push(hid);
      allOppIds.add(hid);
    }
    worldOppBoards.push({
      mzone: recon.mzone,
      szone: wSZone,
      gy: recon.gy,
      extra: [29301450, 93125329, 97204936, 97204936],
      hand: wHand,
      defenderPatience: patience[w % patience.length],
    });
  }

  const oppProfiles = buildOppProfilesMap([...allOppIds], ocgCards, ocgScripts);

  console.log(`\n=== UNIVERSAL MID-DUEL SCAN & DECOMPOSITION (${path.basename(fullReplayDir)}) ===`);
  console.log(`Your 6-card Hand: ${handIds.map((id) => ocgCards[String(id)]?.n || id).join(", ")}`);
  console.log(`Reconstructed Opponent Board (${recon.mzone.length} Mon, ${recon.szoneFaceUp.length} Face-Up S/T, ${recon.pinnedSets.length} Known Set + ${recon.unknownSetCount} Unknown Set, ${recon.knownSearchedHand.length} Known Hand + ${recon.unknownHandCount} Unknown Hand, ${recon.gy.length} GY):`);
  for (const m of recon.mzone) {
    const pr = oppProfiles[String(m.code)] || {};
    const tags = ["omniNegate","monsterNegate","spellTrapNegate","targetedRemoval","nonTargetedRemoval","floatingTrigger","gyLock","ssLock","spellLock","monsterEffLock","targetImmune","destroyImmune","unaffected","needsDiscard","needsOverlay"].filter((k) => pr[k]);
    console.log(`  [MON]       ${pr.name || m.code} (threat=${pr.threatWeight ?? 0}) => ${tags.join(", ") || "body/engine"}`);
  }
  for (const s of recon.szoneFaceUp) {
    const pr = oppProfiles[String(s.code)] || {};
    const tags = ["omniNegate","monsterNegate","spellTrapNegate","targetedRemoval","nonTargetedRemoval","gyLock","ssLock","spellLock","monsterEffLock"].filter((k) => pr[k]);
    console.log(`  [S/T]       ${pr.name || s.code} (threat=${pr.threatWeight ?? 0}) => ${tags.join(", ") || "face-up S/T"}`);
  }
  for (const sid of recon.pinnedSets) {
    const pr = oppProfiles[String(sid)] || {};
    const tags = ["omniNegate","monsterNegate","spellTrapNegate","targetedRemoval","nonTargetedRemoval","gyLock","ssLock","spellLock","monsterEffLock"].filter((k) => pr[k]);
    console.log(`  [KNOWN SET] ${pr.name || sid} (threat=${pr.threatWeight ?? 0}) => ${tags.join(", ") || "searched backrow"}`);
  }
  for (const hid of recon.knownSearchedHand) {
    const pr = oppProfiles[String(hid)] || {};
    console.log(`  [KNOWN HND] ${pr.name || hid}`);
  }
  for (const gid of recon.gy) {
    const pr = oppProfiles[String(gid)] || {};
    if (pr.gyDisruption) console.log(`  [GY!] ${pr.name || gid} (threat=${pr.threatWeight}) => gyDisruption`);
  }

  const bestG2Model = path.join(ROOT, "data", "models", `${DECK_ID}-az-${MODEL_TAG}.best.json`);
  const fallbackG2Model = path.join(ROOT, "data", "models", `${DECK_ID}-az-v3-g2.best.json`);
  const useModel = fs.existsSync(bestG2Model) ? bestG2Model : (fs.existsSync(fallbackG2Model) ? fallbackG2Model : "");
  console.log(`\nSolving Going-Second line in real ocgcore.dll (${MAX_MS}ms x ${WORLDS} unknown worlds, model=${useModel ? path.basename(useModel) : "heuristic-MCTS"})...`);

  const tmpReq = path.join(os.tmpdir(), `mid_duel_req_${Date.now()}.json`);
  const req = {
    runId: 1,
    mainDeck: mainDeckIds,
    extraDeck: extraDeckIds,
    hand: handIds,
    worldOppBoards,
    oppProfiles,
    deckProfile,
    deckSeeds: [101, 202, 303, 404],
    maxMs: MAX_MS,
    threads: THREADS,
    azCPuct: 1.65,
    exportAzSamples: false,
    azModelPath: useModel,
  };
  fs.writeFileSync(tmpReq, JSON.stringify(req), "utf8");
  let res;
  try {
    const raw = execFileSync(SOLVER_EXE, [ROOT, tmpReq], { maxBuffer: 50 * 1024 * 1024 }).toString("utf8").trim();
    res = JSON.parse(raw);
  } finally {
    try { fs.unlinkSync(tmpReq); } catch {}
  }

  console.log(`\n>>> VERDICT: ${res.verdict} | EV Score=${res.evScore} | OTK=${Math.round((res.otkRate || 0) * 100)}% | Clear=${Math.round((res.clearRate || 0) * 100)}% | Avg MP2 INT=${res.avgMp2Int} (${res.rollouts} rollouts)`);
  for (const [idx, op] of (res.openers || []).slice(0, 3).entries()) {
    console.log(`\n  #${idx + 1} Opener: ${op.firstLabel} | EV=${op.evScore} (Peak=${op.bestScore}, OppLP=${op.oppLP}, MP2=${op.mp2Int} INT)`);
    if (op.baitedOppCards?.length) console.log(`     Baited: ${op.baitedOppCards.join(", ")}`);
    console.log(`     MP2 Board: ${op.endboardSummary}`);
    console.log(`     Line: ${(op.steps || []).slice(0, 16).join(" -> ")}${(op.steps || []).length > 16 ? " -> ..." : ""}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
