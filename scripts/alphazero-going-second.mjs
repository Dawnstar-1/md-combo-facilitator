// Witchcrafter-Zero Stage C: Universal Going-Second AlphaZero Trainer
// Zero-Replay Procedural "Interaction Gauntlet" + Card-ID-Free Opponent Decomposition
// Trains a 350-dim Residual Policy+Value network (310 own-deck + 40 universal opponent features)
// directly on real EDOPro ocgcore.dll Turn-2 MP1 -> Battle Phase -> MP2 -> End Phase!
//
// Usage:
//   node scripts/alphazero-going-second.mjs --deck witchcrafter-endymion --model-tag v3-g2 \
//     --init-from data/models/witchcrafter-endymion-az-v3-selene.best.json \
//     --gens 30 --hands-per-gen 16 --ms 45000 --worlds 4 --arena-every 3 --arena-ms 15000 --lr 0.0004

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildMergedSolverProfile } from "../src/universal-deck-profiler.mjs";
import { getMetaBoardPresets } from "../src/going-second-engine.mjs";
import { buildUniversalOpponentPool, buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const MODELS_DIR = path.join(ROOT, "data", "models");
const DEFAULT_SOLVER = fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_3.exe"))
  ? path.join("native", "ocg_going_second_v3_3.exe")
  : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_2.exe"))
    ? path.join("native", "ocg_going_second_v3_2.exe")
    : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_1.exe"))
      ? path.join("native", "ocg_going_second_v3_1.exe")
      : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3.exe"))
        ? path.join("native", "ocg_going_second_v3.exe")
        : path.join("native", "ocg_going_second_v2.exe");
const TRAINER_EXE = path.join(ROOT, "native", "az_trainer.exe");
const POOL_PATH = path.join(ROOT, "data", "universal-opponent-pool.json");
const OPP_FEATURE_DIM = 40;
fs.mkdirSync(MODELS_DIR, { recursive: true });

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : defVal;
}
const hasFlag = (name) => args.includes(`--${name}`);

const DECK_ID = getFlag("deck", "witchcrafter-endymion");
const SOLVER_EXE = path.resolve(ROOT, getFlag("solver", DEFAULT_SOLVER));
const MODEL_TAG = getFlag("model-tag", "v3-g2").trim();
const CURRICULUM = getFlag("curriculum", "all").toLowerCase(); // all | c1 (easy) | c2 (mid) | c3 (full meta)
const INIT_FROM = getFlag("init-from", "").trim();
const GENS = Math.max(1, Number(getFlag("gens", "30")));
const HANDS_PER_GEN = Math.max(2, Number(getFlag("hands-per-gen", "16")));
const MS_PER_HAND = Math.max(2000, Number(getFlag("ms", "45000")));
const WORLDS = Math.max(1, Math.min(8, Number(getFlag("worlds", "4"))));
const ARENA_WORLDS = Math.max(1, Math.min(8, Number(getFlag("arena-worlds", String(WORLDS)))));
const ARENA_EVERY = Math.max(1, Number(getFlag("arena-every", "3")));
const ARENA_MS = Math.max(2000, Number(getFlag("arena-ms", "12000")));
const ARENA_BOARDS = Math.max(4, Number(getFlag("arena-boards", "16")));
const EPOCHS = Math.max(1, Number(getFlag("epochs", "1")));
const LR = Number(getFlag("lr", "0.0004"));
const MAX_REPLAY_SAMPLES = Math.max(500, Number(getFlag("replay-max", "8000")));
const ELITE_FRAC = 0.35;
const THREADS = Math.max(1, Number(getFlag("threads", String(Math.min(8, Math.max(4, os.cpus().length))))));
const EARLY_STOP_STALE = Math.max(0, Number(getFlag("early-stop-stale", "0")));
const EVAL_ONLY = hasFlag("eval-only");

const tagSuffix = MODEL_TAG ? `-${MODEL_TAG}` : "";
const deckPath = path.join(ROOT, "data", "decks", `${DECK_ID}.json`);
const modelPath = path.join(MODELS_DIR, `${DECK_ID}-az${tagSuffix}.json`);
const bestModelPath = path.join(MODELS_DIR, `${DECK_ID}-az${tagSuffix}.best.json`);
const replayPath = path.join(MODELS_DIR, `${DECK_ID}-replay${tagSuffix}.jsonl`);
const eliteReplayPath = path.join(MODELS_DIR, `${DECK_ID}-replay-elite${tagSuffix}.jsonl`);
const recentReplayPath = path.join(MODELS_DIR, `${DECK_ID}-replay-recent${tagSuffix}.jsonl`);
const logMdPath = path.join(MODELS_DIR, `${DECK_ID}-training-log${tagSuffix}.md`);

const deck = JSON.parse(fs.readFileSync(deckPath, "utf8"));
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};

let oppPool;
if (fs.existsSync(POOL_PATH)) {
  oppPool = JSON.parse(fs.readFileSync(POOL_PATH, "utf8"));
} else {
  console.log("Building universal 22k-script opponent pool (one-time scan)...");
  oppPool = buildUniversalOpponentPool(ocgCards, ocgScripts, POOL_PATH);
}

const mainDeckIds = [], extraDeckIds = [];
const nameToId = new Map();
for (const c of deck.mainDeck || []) {
  nameToId.set(c.name.toLowerCase(), c.id);
  for (let i = 0; i < (c.count || 1); i++) mainDeckIds.push(c.id);
}
for (const c of deck.extraDeck || []) {
  nameToId.set(c.name.toLowerCase(), c.id);
  for (let i = 0; i < (c.count || 1); i++) extraDeckIds.push(c.id);
}
const { deckProfile, uniProf } = buildMergedSolverProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
const metaPresets = Object.values(getMetaBoardPresets());

// Generic fuel / overlay / unknown backrow / unknown handtrap staples (all real scripted EDOPro IDs)
const GENERIC_XYZ_OVERLAYS = [14558127, 97268402, 59438930]; // generic Lv3/1/3 monsters as overlay fuel
const GENERIC_SPELL_FUEL = 70368879; // Upstart Goblin (spell fuel for discard/bluff)
const UNKNOWN_BACKROW_POOL = [
  10045474, // Infinite Impermanence
  24224830, // Called by the Grave
  40605147, // Solemn Strike
  14087893, // Book of Moon
  83326048, // Dimensional Barrier
  70368879, // Dead Bluff (Upstart Goblin set)
];
const UNKNOWN_HT_POOL = [
  14558127, // Ash Blossom
  97268402, // Effect Veiler
  94145021, // Droll & Lock Bird
  59438930, // Ghost Ogre
  27204311, // Nibiru
  23434538, // Maxx "C"
  70088809, // Fydraulis Harmonia
  70368879, // Dead card / Spell fuel
];
const OPP_GENERIC_EXTRA = [
  29301450, // S:P Little Knight (for opp I:P tag-out!)
  93125329, // Golden Cloud Beast - Malong (for opp Fydraulis!)
  97204936, 97204936, 97204936, 97204936,
];

function makeSeededRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function drawHand(count = 6, rng = Math.random) {
  const pool = [...mainDeckIds];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return { hand: pool.slice(0, count), rest: pool.slice(count) };
}

const T1_SPENDABLE_HTS = new Set([
  14558127, // Ash Blossom
  94145021, // Droll & Lock Bird
  59438930, // Ghost Ogre
  73642296, // Ghost Belle
  27204311, // Nibiru
  97268402, // Effect Veiler
  70088809, // Fydraulis Harmonia
  23434538, // Maxx "C"
  42141493, // Mulcharmy Fuwalos
  84192580, // Mulcharmy Purulia
]);
const T1_DRAW_HTS = new Set([23434538, 42141493, 84192580]); // Maxx "C", Fuwalos, Purulia
const IMPERM_ID = 10045474;

/**
 * Realistic Turn-1 Handtrap Trade Model:
 * - Opening 5 cards (indices 0..4) can be spent on opponent's Turn 1; index 5 is our Turn-2 draw (never spent T1).
 * - More HTs spent T1 => smaller remaining Turn-2 hand (4-5 cards, or +1/+2 draws off Maxx/Fuwalos) facing a WEAKER board!
 * - 0 HTs spent T1 => full 6-card engine/breaker hand facing a STRONGER full/meta/floodgate board!
 */
function simulateTurn1HandtrapTrade(rng = Math.random) {
  const { hand: raw6, rest } = drawHand(6, rng);
  const opening5 = raw6.slice(0, 5);
  const t2Draw = raw6[5];
  const kept = [];
  let spentCount = 0;
  let drawHtTriggered = false;

  for (const cid of opening5) {
    if (spentCount < 2 && T1_SPENDABLE_HTS.has(cid)) {
      spentCount++;
      if (T1_DRAW_HTS.has(cid)) drawHtTriggered = true;
      continue; // spent on opponent's Turn 1!
    }
    if (spentCount < 2 && cid === IMPERM_ID && rng() < 0.60) {
      spentCount++;
      continue; // 60% spent T1, 40% saved as Turn-2 breaker!
    }
    kept.push(cid);
  }
  kept.push(t2Draw); // Turn-2 Draw Phase card!

  // If opponent played 1-2 summons into our Maxx "C" / Fuwalos / Purulia before passing, draw +1..+2 cards!
  if (drawHtTriggered) {
    const extraDraws = rng() < 0.55 ? 1 : 2;
    for (let d = 0; d < extraDraws && d < rest.length; d++) kept.push(rest[d]);
  }

  return { hand: kept, htSpent: spentCount };
}

// Cleanly expand a 310-dim Going-First Champion (e.g. v3-selene.best.json) -> 350-dim Going-Second network!
function initOrExpandG2Model() {
  if (fs.existsSync(modelPath)) {
    if (!fs.existsSync(bestModelPath)) fs.copyFileSync(modelPath, bestModelPath);
    return;
  }
  const srcPath = INIT_FROM ? path.resolve(ROOT, INIT_FROM) : "";
  if (srcPath && fs.existsSync(srcPath)) {
    const src = JSON.parse(fs.readFileSync(srcPath, "utf8"));
    const expectedG2MinDim = (src.cardVocab?.length || 0) * 6 + 16 + OPP_FEATURE_DIM;
    if (src.inputDim >= expectedG2MinDim || (src.actionVocab || []).includes("ENTER_BP")) {
      fs.copyFileSync(srcPath, modelPath);
      fs.copyFileSync(srcPath, bestModelPath);
      console.log(`Initialized Going-Second Net directly from ${path.basename(srcPath)} (D=${src.inputDim}, A=${src.actionDim}) -> ${path.basename(modelPath)}`);
      return;
    }
    const oldD = src.inputDim;
    const H = src.hiddenDim;
    const newD = oldD + OPP_FEATURE_DIM;
    const rng = makeSeededRng(20261216);

    // Expand W1: copy first oldD*H weights identically, tiny ±0.008 init on new 40 opponent rows
    const newW1 = new Array(newD * H);
    for (let i = 0; i < oldD * H; i++) newW1[i] = src.W1[i];
    for (let i = oldD * H; i < newD * H; i++) newW1[i] = Math.round(((rng() * 2 - 1) * 0.008) * 100000) / 100000;

    // Ensure ENTER_BP & STOP are in actionVocab
    const oldVocab = [...src.actionVocab];
    const newVocab = [...oldVocab];
    for (const extraAct of ["ENTER_BP", "STOP"]) {
      if (!newVocab.includes(extraAct)) newVocab.push(extraAct);
    }
    const oldA = oldVocab.length;
    const newA = newVocab.length;
    const newWp = new Array(H * newA);
    const newBp = new Array(newA);
    // Re-wake Going-Second breakers dynamically from universal deck profile + staples!
    const wakeG2Breakers = new Set([
      "ACT:Forbidden Crown@2", "ACT:Infinite Impermanence@2", "ACT:Triple Tactics Talent@2",
      "ACT:S:P Little Knight@4", "ACT:Red-Eyes Dark Dragoon@4", "ENTER_BP"
    ]);
    for (const b of uniProf.g2Breakers || []) {
      wakeG2Breakers.add(`ACT:${b.name}@2`);
      wakeG2Breakers.add(`ACT:${b.name}@4`);
      wakeG2Breakers.add(`ACT:${b.name}@8`);
      wakeG2Breakers.add(`ACT:${b.name}@16`);
    }
    for (let a = 0; a < newA; a++) {
      if (wakeG2Breakers.has(newVocab[a])) newBp[a] = 0.06;
      else newBp[a] = a < oldA ? src.Bp[a] : 0.0;
    }
    for (let i = 0; i < H; i++) {
      for (let a = 0; a < newA; a++) {
        if (a >= oldA || wakeG2Breakers.has(newVocab[a])) {
          newWp[i * newA + a] = Math.round(((rng() * 2 - 1) * 0.02) * 100000) / 100000;
        } else {
          newWp[i * newA + a] = src.Wp[i * oldA + a];
        }
      }
    }

    // Pre-calibrate Value Head to Going-Second full-zone EV scale (~0.55..0.70) so W1/W2 suffer ZERO Gen-1 ValueMSE shock!
    const newWv = src.Wv.map((v) => Math.round(v * 0.30 * 100000) / 100000);
    const expanded = {
      ...src,
      generation: 0,
      totalSamplesTrained: 0,
      inputDim: newD,
      actionDim: newA,
      actionVocab: newVocab,
      W1: newW1,
      Wp: newWp,
      Bp: newBp,
      Wv: newWv,
      Bv: 0.2,
    };
    fs.writeFileSync(modelPath, JSON.stringify(expanded), "utf8");
    fs.copyFileSync(modelPath, bestModelPath);
    console.log(`Expanded Going-First Champion (${path.basename(srcPath)}, D=${oldD}, A=${oldA}) -> Going-Second Universal Net (D=${newD}, A=${newA}) -> ${path.basename(modelPath)}`);
    return;
  }

  // Fallback: initialize fresh from scratch via az_trainer.exe and expand to +40 opp dims
  console.log(execFileSync(TRAINER_EXE, ["init", deckPath, modelPath, "256"]).toString("utf8").trim());
  const tmp = JSON.parse(fs.readFileSync(modelPath, "utf8"));
  const oldD = tmp.inputDim, H = tmp.hiddenDim, oldA = tmp.actionDim;
  const rng = makeSeededRng(4242);
  const newW1 = [...tmp.W1];
  for (let i = 0; i < OPP_FEATURE_DIM * H; i++) newW1.push(Math.round(((rng() * 2 - 1) * 0.02) * 100000) / 100000);
  const newVocab = [...tmp.actionVocab];
  if (!newVocab.includes("ENTER_BP")) newVocab.push("ENTER_BP");
  const newA = newVocab.length;
  const newWp = new Array(H * newA);
  const newBp = new Array(newA);
  for (let a = 0; a < newA; a++) newBp[a] = a < oldA ? tmp.Bp[a] : 0.05;
  for (let i = 0; i < H; i++) for (let a = 0; a < newA; a++) newWp[i * newA + a] = a < oldA ? tmp.Wp[i * oldA + a] : Math.round(((rng() * 2 - 1) * 0.02) * 100000) / 100000;
  tmp.inputDim = oldD + OPP_FEATURE_DIM;
  tmp.actionDim = newA;
  tmp.actionVocab = newVocab;
  tmp.W1 = newW1; tmp.Wp = newWp; tmp.Bp = newBp;
  fs.writeFileSync(modelPath, JSON.stringify(tmp), "utf8");
  fs.copyFileSync(modelPath, bestModelPath);
}

// Sample UNIFORMLY from realistic cards in a bucket (filters out 4000+ ATK / unaffected mega-towers from standard boards!)
function pickFromBucket(buckets, bName, rng, usedIds, allowTowers = false) {
  const raw = buckets[bName] || [];
  if (raw.length === 0) return null;
  const filtered = allowTowers
    ? raw
    : raw.filter((c) => !(c.atk >= 3600 || (c.flags?.unaffected && c.atk >= 2800)));
  const arr = filtered.length > 0 ? filtered : raw;
  for (let tries = 0; tries < 10; tries++) {
    const c = arr[Math.floor(rng() * arr.length)];
    if (c && !usedIds.has(c.id)) { usedIds.add(c.id); return c; }
  }
  return arr[Math.floor(rng() * arr.length)];
}

function attachMonsterSpec(cardObj, rng) {
  const overlays = cardObj.isXyz || cardObj.needsOverlay ? [...GENERIC_XYZ_OVERLAYS.slice(0, 2 + Math.floor(rng() * 2))] : [];
  const def = cardObj.atk < cardObj.def && cardObj.def >= 1800 && rng() < 0.65;
  return { code: cardObj.id, def, overlays };
}

// Build a realistic 3-tier procedural real-card scenario scaled by Turn-1 handtraps spent (`htSpent` = 0, 1, 2+)
function generateGauntletScenario(useUnseen, modeHint, rng, worlds = WORLDS, htSpent = 0) {
  const buckets = useUnseen ? oppPool.unseenBuckets : oppPool.trainBuckets;
  const usedIds = new Set();
  let label = "";
  let baseMZone = [], baseSZone = [], baseGy = [], baseExtra = [...OPP_GENERIC_EXTRA];
  let needsHandFuel = 0;

  const r = rng();
  // Realistic Handtrap-to-Board-Strength coupling:
  //   0 HT spent (full 6-card gas/breaker hand) -> Strong Full / Floodgate / Meta / Mirror board!
  //   1 HT spent (5-card hand or draw-HT hand)  -> Weakened Half-Board (1 disruption)!
  //   2+ HT spent (4-card low-resource hand)    -> Crippled / Minimal Board (0-1 light threat / backrow only)!
  let mode = modeHint;
  if (!mode) {
    if (CURRICULUM === "c1") {
      // Stage C1 (Easy Ramp): crippled & 1-boss half-boards only
      if (htSpent >= 2) mode = "crippled";
      else if (htSpent === 1) mode = r < 0.50 ? "halfboard" : "crippled";
      else mode = r < 0.35 ? "meta-half" : r < 0.80 ? "halfboard" : "crippled";
    } else if (CURRICULUM === "c2") {
      // Stage C2 (Mid Ramp): 1-boss half-boards + 2-boss procedural & floodgates
      if (htSpent >= 2) mode = "crippled";
      else if (htSpent === 1) mode = r < 0.45 ? "meta-half" : "halfboard";
      else mode = r < 0.45 ? "procedural" : r < 0.70 ? "floodgate" : r < 0.90 ? "meta-half" : "halfboard";
    } else if (CURRICULUM === "c3") {
      // Stage C3 (Full Modern Meta Ramp): heavy Dec 2026 Tier 1-3 meta + floodgates + 2-boss
      if (htSpent >= 2) mode = "crippled";
      else if (htSpent === 1) mode = r < 0.55 ? "meta-half" : "halfboard";
      else mode = r < 0.52 ? "meta" : r < 0.76 ? "floodgate" : r < 0.90 ? "procedural" : "conditional";
    } else {
      // Default ("all"): exact unified mix
      if (htSpent >= 2) mode = "crippled";
      else if (htSpent === 1) mode = r < 0.30 ? "meta-half" : (r < 0.82 ? "halfboard" : "crippled");
      else mode = r < 0.40 ? "meta" : r < 0.68 ? "procedural" : r < 0.88 ? "floodgate" : "conditional";
    }
  }

  if (mode === "crippled") {
    // Crippled post-2-HT board: either 1 light disruption (0 set) OR empty monster zone + 1-2 set backrow!
    label = useUnseen ? "unseen:crippled" : `proc:crippled(ht${htSpent})`;
    if (rng() < 0.55) {
      const mBkts = ["mon_neg", "target_rem", "st_neg"];
      const c = pickFromBucket(buckets, mBkts[Math.floor(rng() * mBkts.length)], rng, usedIds, false);
      if (c) {
        baseMZone.push(attachMonsterSpec(c, rng));
        if (c.needsDiscard || c.needsSpellDiscard) needsHandFuel++;
      }
    }
  } else if (mode === "halfboard") {
    // Realistic 1-boss / half-board after 1 Turn-1 handtrap!
    label = useUnseen ? "unseen:half" : `proc:half(ht${htSpent})`;
    const mBkts = ["omni", "mon_neg", "st_neg", "target_rem", "nontarget_rem"];
    const c = pickFromBucket(buckets, mBkts[Math.floor(rng() * mBkts.length)], rng, usedIds, false);
    if (c) {
      baseMZone.push(attachMonsterSpec(c, rng));
      if (c.needsDiscard || c.needsSpellDiscard) needsHandFuel++;
    }
  } else if (mode === "meta-half" && !useUnseen && metaPresets.length > 0) {
    // Weakened 1-boss + 1 signature set trap slice of a real Dec 2026 Tier 1-3 meta board (after 1 Turn-1 handtrap!)
    const mp = metaPresets[Math.floor(rng() * metaPresets.length)];
    label = `meta-half:${mp.id}`;
    const fullM = mp.mzone || [];
    const pickM = fullM.length > 0 ? [fullM[Math.floor(rng() * fullM.length)]] : [];
    baseMZone = pickM.map((m) => ({
      code: m.code, def: !!m.def, overlays: [...(m.overlays || [])],
      equips: [...(m.equips || [])], atkOverride: m.atkOverride || 0
    }));
    const fullS = mp.szone || [];
    baseSZone = fullS.slice(0, 1).map((s) => ({ code: s.code, faceDown: !!s.faceDown }));
    baseGy = [...(mp.gy || [])];
    baseExtra = [...(mp.extra || []), ...OPP_GENERIC_EXTRA];
    needsHandFuel = 1;
  } else if ((mode === "meta" || mode.startsWith("meta:")) && !useUnseen && metaPresets.length > 0) {
    const forcedId = mode.startsWith("meta:") ? mode.slice(5) : "";
    const mp = (forcedId && metaPresets.find((x) => x.id === forcedId)) || metaPresets[Math.floor(rng() * metaPresets.length)];
    label = `meta:${mp.id}`;
    baseMZone = (mp.mzone || []).map((m) => ({
      code: m.code, def: !!m.def, overlays: [...(m.overlays || [])],
      equips: [...(m.equips || [])], atkOverride: m.atkOverride || 0
    }));
    // PRESERVE signature archetype face-down traps (Branded in Red, Dracotail Flame/Horn/Sting, Escape, Rikka Sheet, Great Purification, etc.)!
    baseSZone = (mp.szone || []).map((s) => ({ code: s.code, faceDown: !!s.faceDown }));
    baseGy = [...(mp.gy || [])];
    baseExtra = [...(mp.extra || []), ...OPP_GENERIC_EXTRA];
    needsHandFuel = 1;
  } else if (mode === "conditional" && !useUnseen) {
    // Conditional-fuel self-mirror board puzzle (Witchcrafter-specific when playing WC, universal self-mirror for any other deck!)
    const idOf = (n) => nameToId.get(n.toLowerCase()) || 0;
    if (nameToId.has("witchcrafter madame verre")) {
      label = "cond:wc-mirror";
      const candidates = [
        idOf("Witchcrafter Madame Verre"),
        idOf("Witchcrafter Haine"),
        idOf("Witchcrafter Vice-Madame"),
        idOf("W:P Fancy Ball"),
      ].filter(Boolean);
      for (const cid of candidates.slice(0, 2)) {
        baseMZone.push({ code: cid, def: false, overlays: [] });
      }
      const walp = idOf("Witchcrafter Walpurgis");
      if (walp) baseSZone.push({ code: walp, faceDown: false });
      needsHandFuel = 2;
    } else {
      const bossRules = Object.values(uniProf.bossFuelRules || {});
      const selfMirrorMonsters = bossRules.filter((r) => r.zone === "MZONE" && r.id && ocgCards[String(r.id)]);
      const selfMirrorST = bossRules.filter((r) => r.zone === "SZONE" && r.id && ocgCards[String(r.id)]);
      if (selfMirrorMonsters.length >= 1) {
        label = "cond:self-mirror";
        const picks = [...selfMirrorMonsters].sort(() => rng() - 0.5).slice(0, 2);
        for (const r of picks) {
          const isXyz = ((Number(ocgCards[String(r.id)]?.t || 0)) & 0x800000) !== 0;
          baseMZone.push({ code: r.id, def: false, overlays: isXyz ? GENERIC_XYZ_OVERLAYS.slice(0, 2) : [] });
          if (r.needsDiscard || r.needsSpellDiscard) needsHandFuel = 2;
        }
        if (selfMirrorST.length > 0 && rng() < 0.7) {
          const st = selfMirrorST[Math.floor(rng() * selfMirrorST.length)];
          const isTrap = ((Number(ocgCards[String(st.id)]?.t || 0)) & 0x4) !== 0;
          baseSZone.push({ code: st.id, faceDown: isTrap });
        }
      } else {
        const mp = metaPresets[Math.floor(rng() * metaPresets.length)];
        label = `meta:${mp.id}`;
        baseMZone = (mp.mzone || []).map((m) => ({
          code: m.code, def: !!m.def, overlays: [...(m.overlays || [])],
          equips: [...(m.equips || [])], atkOverride: m.atkOverride || 0,
        }));
        baseSZone = (mp.szone || []).map((s) => ({ code: s.code, faceDown: !!s.faceDown }));
        baseGy = [...(mp.gy || [])];
        baseExtra = [...(mp.extra || []), ...OPP_GENERIC_EXTRA];
        needsHandFuel = 1;
      }
    }
  } else if (mode === "floodgate") {
    label = useUnseen ? "unseen:floodgate" : "proc:floodgate";
    const fg = pickFromBucket(buckets, "floodgate", rng, usedIds, false);
    if (fg) {
      if (fg.isContinuous || fg.isField || fg.isTrap) baseSZone.push({ code: fg.id, faceDown: false });
      else baseMZone.push(attachMonsterSpec(fg, rng));
      if (fg.needsDiscard || fg.needsSpellDiscard) needsHandFuel++;
    }
    // Add 1 backup disruption (realistic floodgate + 1 interaction)
    const backupBkts = ["omni", "mon_neg", "target_rem", "nontarget_rem"];
    const c = pickFromBucket(buckets, backupBkts[Math.floor(rng() * backupBkts.length)], rng, usedIds, false);
    if (c) {
      baseMZone.push(attachMonsterSpec(c, rng));
      if (c.needsDiscard || c.needsSpellDiscard) needsHandFuel++;
    }
  } else {
    // Standard 2-boss Multi-Interaction Board (full Turn-1 combo against 0-HT hand!)
    label = useUnseen ? "unseen:mix" : "proc:mix";
    const mBkts = ["omni", "mon_neg", "st_neg", "target_rem", "nontarget_rem"];
    const allowRareTower = rng() < 0.05;
    for (let k = 0; k < 2; k++) {
      const bName = mBkts[Math.floor(rng() * mBkts.length)];
      const c = pickFromBucket(buckets, bName, rng, usedIds, allowRareTower && k === 0);
      if (c) {
        baseMZone.push(attachMonsterSpec(c, rng));
        if (c.needsDiscard || c.needsSpellDiscard) needsHandFuel++;
      }
    }
    if (rng() < 0.25) {
      const gyc = pickFromBucket(buckets, "gy_disrupt", rng, usedIds, false);
      if (gyc) baseGy.push(gyc.id);
    }
  }

  // Decide visible counts of UNKNOWN set backrow & UNKNOWN opp hand scaled by board strength!
  const isMetaFull = label.startsWith("meta:");
  const isMetaHalf = label.startsWith("meta-half:");
  const unknownSetCount = isMetaFull
    ? Math.min(Math.max(0, 4 - baseSZone.length), rng() < 0.65 ? 0 : 1)
    : isMetaHalf
      ? 0
      : mode === "crippled"
        ? (baseMZone.length === 0 ? (rng() < 0.5 ? 1 : 2) : 0)
        : mode === "halfboard"
          ? (rng() < 0.55 ? 0 : 1)
          : Math.min(5 - baseSZone.length, rng() < 0.25 ? 0 : (rng() < 0.78 ? 1 : 2));
  const unknownHandCount = Math.max(needsHandFuel, mode === "crippled" ? (rng() < 0.5 ? 0 : 1) : (mode === "halfboard" ? 1 : (rng() < 0.60 ? 1 : 2)));

  // Build 4 blind worlds: IDENTICAL visible face-up board, DIFFERENT hidden backrow/hand + defender patience!
  const worldOppBoards = [];
  const allOppIds = new Set([...baseGy, ...baseExtra]);
  for (const m of baseMZone) { allOppIds.add(m.code); for (const ov of m.overlays || []) allOppIds.add(ov); for (const eq of m.equips || []) allOppIds.add(eq); }
  for (const s of baseSZone) allOppIds.add(s.code);

  const patienceSchedule = [0, 1, 2, 3];
  for (let w = 0; w < worlds; w++) {
    const wSZone = baseSZone.map((s) => ({ ...s }));
    for (let u = 0; u < unknownSetCount; u++) {
      // Mix universal set_trap bucket + classic backrow/bluff pool!
      let trapId;
      if (rng() < 0.45) {
        const tc = pickFromBucket(buckets, "set_trap", rng, new Set());
        trapId = tc ? tc.id : UNKNOWN_BACKROW_POOL[0];
      } else {
        trapId = UNKNOWN_BACKROW_POOL[Math.floor(rng() * UNKNOWN_BACKROW_POOL.length)];
      }
      wSZone.push({ code: trapId, faceDown: true });
      allOppIds.add(trapId);
    }
    const wHand = [];
    for (let f = 0; f < needsHandFuel; f++) { wHand.push(GENERIC_SPELL_FUEL); allOppIds.add(GENERIC_SPELL_FUEL); }
    while (wHand.length < unknownHandCount) {
      const ht = UNKNOWN_HT_POOL[Math.floor(rng() * UNKNOWN_HT_POOL.length)];
      wHand.push(ht);
      allOppIds.add(ht);
    }
    worldOppBoards.push({
      mzone: baseMZone,
      szone: wSZone,
      gy: baseGy,
      extra: baseExtra,
      hand: wHand,
      defenderPatience: patienceSchedule[w % patienceSchedule.length],
    });
  }

  const oppProfiles = buildOppProfilesMap([...allOppIds], ocgCards, ocgScripts);
  const visNames = baseMZone.map((m) => ocgCards[String(m.code)]?.n || `#${m.code}`);
  return { label, visNames, unknownSetCount, unknownHandCount, worldOppBoards, oppProfiles, isUnseen: useUnseen };
}

// Persistent Going-Second v2 Daemon (race-proof respawn & automatic crash/timeout recovery!)
class G2Daemon {
  constructor() {
    this.proc = null;
    this.runId = 0;
    this.buf = "";
    this.pending = null;
    this.readyPromise = null;
    this._spawn();
  }
  _spawn() {
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) return;
    this.buf = "";
    let resolveReady;
    const child = spawn(SOLVER_EXE, [ROOT, "--daemon"], { windowsHide: true });
    this.proc = child;
    this.readyPromise = new Promise((r) => { resolveReady = r; });
    child.stdout.on("data", (chunk) => {
      if (this.proc !== child) return;
      this.buf += chunk.toString("utf8");
      let nl;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.type === "ready" && resolveReady) { resolveReady(); resolveReady = null; }
          else if (this.pending && obj.type === "g2_snapshot" && obj.done) {
            const res = this.pending.resolve;
            clearTimeout(this.pending.timer);
            this.pending = null;
            res(obj);
          }
        } catch {}
      }
    });
    child.on("error", (err) => {
      if (this.proc !== child) return;
      console.log(`  ⚠️ [DAEMON WATCHDOG] Process error (${err.message}) — respawning cleanly...`);
      this.proc = null;
      if (resolveReady) { resolveReady(); resolveReady = null; }
      if (this.pending) {
        const res = this.pending.resolve;
        clearTimeout(this.pending.timer);
        this.pending = null;
        res({ verdict: "DAEMON_CRASH", evScore: 0, bestScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0, azSamples: [] });
      }
    });
    child.on("exit", () => {
      if (this.proc !== child) return; // CRITICAL: ignore delayed exit events from previously killed daemons!
      this.proc = null;
      if (resolveReady) { resolveReady(); resolveReady = null; }
      if (this.pending) {
        const res = this.pending.resolve;
        clearTimeout(this.pending.timer);
        this.pending = null;
        console.log("  ⚠️ [DAEMON WATCHDOG] Solver exited unexpectedly — respawning cleanly...");
        res({ verdict: "DAEMON_CRASH", evScore: 0, bestScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0, azSamples: [] });
      }
    });
  }
  async solve(handIds, scenario, maxMs, exportSamples = true, cPuct = 1.65, overrideModelPath = null, deckSeeds = null) {
    for (let attempt = 0; attempt < 2; attempt++) {
      this._spawn();
      await this.readyPromise;
      if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) break;
    }
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      return { verdict: "DAEMON_UNAVAIL", evScore: 0, bestScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0, azSamples: [] };
    }
    const activeChild = this.proc;
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) {
          this.pending = null;
          const hiddenSt = [...new Set((scenario.worldOppBoards || []).flatMap((w) => (w.szone || []).map((s) => ocgCards[String(s.code)]?.n || `#${s.code}`)))].slice(0, 6).join(", ");
          console.log(`  ⚠️ [DAEMON WATCHDOG] Solve timeout on [${scenario.label}] (${(scenario.visNames || []).join(" + ") || "empty"} | ST: ${hiddenSt}) — killing & respawning clean daemon!`);
          this.close();
          resolve({ verdict: "TIMEOUT", evScore: 0, bestScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0, azSamples: [] });
        }
      }, maxMs + 15000);
      this.pending = { runId: myId, resolve, timer };
      const req = {
        runId: myId,
        mainDeck: mainDeckIds,
        extraDeck: extraDeckIds,
        hand: handIds,
        worldOppBoards: scenario.worldOppBoards,
        oppProfiles: scenario.oppProfiles,
        deckProfile,
        deckSeeds: deckSeeds || [101 + myId * 31, 202 + myId * 37, 303 + myId * 41, 404 + myId * 43],
        maxMs,
        threads: THREADS,
        azCPuct: cPuct,
        exportAzSamples: exportSamples,
        azModelPath: overrideModelPath || modelPath,
      };
      try {
        activeChild.stdin.write(JSON.stringify(req) + "\n");
      } catch (err) {
        clearTimeout(timer);
        if (this.pending && this.pending.runId === myId) this.pending = null;
        this.close();
        console.log(`  ⚠️ [DAEMON WATCHDOG] stdin write error (${err.message}) — respawning clean daemon!`);
        resolve({ verdict: "DAEMON_WRITE_ERR", evScore: 0, bestScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0, azSamples: [] });
      }
    });
  }
  close() {
    const old = this.proc;
    this.proc = null; // Detach FIRST so old child's async 'exit' event can never wipe a newly spawned daemon!
    if (old) {
      try { old.stdin.write(JSON.stringify({ cmd: "quit" }) + "\n"); } catch {}
      try { old.kill(); } catch {}
    }
  }
}

// Fixed 16-Board Universal CRN Arena: 10 HELD-OUT UNSEEN-CARD Zero-Shot boards + 6 Dec 2026 Tier 1-3 Modern Meta boards!
function buildG2ArenaSuite() {
  const rng = makeSeededRng(20269999);
  const pinnedMeta = ["branded-chaos", "sacred-beast", "yummy", "blitzclique", "unchained", "dracotail"];
  const unseenTarget = Math.floor(ARENA_BOARDS * 0.625); // 10 of 16
  const suite = [];
  for (let i = 0; i < ARENA_BOARDS; i++) {
    const useUnseen = i < unseenTarget;
    const dSeeds = [9001 + i * 101, 9002 + i * 103, 9003 + i * 107, 9004 + i * 109];
    if (useUnseen) {
      const { hand, htSpent } = simulateTurn1HandtrapTrade(rng);
      const scen = generateGauntletScenario(true, null, rng, ARENA_WORLDS, htSpent);
      suite.push({ hand, scen, dSeeds });
    } else {
      // Pin a full 6-card hand against each of the 6 Dec 2026 Tier 1-3 Meta decks so Arena directly measures modern meta mastery!
      const { hand } = drawHand(6, rng);
      const mid = pinnedMeta[(i - unseenTarget) % pinnedMeta.length];
      const scen = generateGauntletScenario(false, `meta:${mid}`, rng, ARENA_WORLDS, 0);
      suite.push({ hand, scen, dSeeds });
    }
  }
  return suite;
}

async function evaluateG2Arena(daemon, suite, overrideModelPath = null) {
  let sumEv = 0, sumOtk = 0, sumClr = 0, sumMp2 = 0, sumUnseen = 0, nUnseen = 0;
  for (const item of suite) {
    const snap = await daemon.solve(item.hand, item.scen, ARENA_MS, false, 1.65, overrideModelPath, item.dSeeds);
    const ev = Number(snap.evScore || 0);
    sumEv += ev;
    sumOtk += Number(snap.otkRate || 0);
    sumClr += Number(snap.clearRate || 0);
    sumMp2 += Number(snap.avgMp2Int || 0);
    if (item.scen.isUnseen) { sumUnseen += ev; nUnseen++; }
  }
  const n = Math.max(1, suite.length);
  return {
    avgEv: Math.round((sumEv / n) * 100) / 100,
    unseenEv: nUnseen > 0 ? Math.round((sumUnseen / nUnseen) * 100) / 100 : 0,
    otkPct: Math.round((sumOtk / n) * 1000) / 10,
    clearPct: Math.round((sumClr / n) * 1000) / 10,
    avgMp2: Math.round((sumMp2 / n) * 100) / 100,
  };
}

function readJsonl(p) {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

function updateStratifiedBuffer(newSamples) {
  const eliteCap = Math.floor(MAX_REPLAY_SAMPLES * ELITE_FRAC);
  const hardEliteCap = Math.floor(eliteCap * 0.50); // 50% reserved strictly for Hard-Board (Meta / Floodgate / Full 2-Boss / Mirror) wins!
  const lightEliteCap = eliteCap - hardEliteCap;    // 50% reserved for High-EV / Technical OTK wins!
  const recentCap = MAX_REPLAY_SAMPLES - eliteCap;

  const recent = [...readJsonl(recentReplayPath), ...newSamples].slice(-recentCap);
  const allEliteCand = [...readJsonl(eliteReplayPath), ...newSamples];
  const byScoreDesc = (a, b) => (b.evScore ?? b.value * 100) - (a.evScore ?? a.value * 100);

  const hardElite = allEliteCand.filter((s) => s.tier === "hard").sort(byScoreDesc).slice(0, hardEliteCap);
  const lightElite = allEliteCand.filter((s) => s.tier !== "hard").sort(byScoreDesc).slice(0, lightEliteCap);
  // If hardElite isn't full yet, fill remaining slots with best remaining lightElite so ELITE stays full!
  let elite = [...hardElite, ...lightElite];
  if (elite.length < eliteCap) {
    const used = new Set(elite.map((s) => s.sid));
    const extra = allEliteCand.filter((s) => !s.sid || !used.has(s.sid)).sort(byScoreDesc).slice(0, eliteCap - elite.length);
    elite.push(...extra);
  }

  fs.writeFileSync(recentReplayPath, recent.map((s) => JSON.stringify(s)).join("\n") + (recent.length ? "\n" : ""), "utf8");
  fs.writeFileSync(eliteReplayPath, elite.map((s) => JSON.stringify(s)).join("\n") + (elite.length ? "\n" : ""), "utf8");
  const seen = new Set(), merged = [];
  for (const s of [...elite, ...recent]) {
    if (s.sid && seen.has(s.sid)) continue;
    if (s.sid) seen.add(s.sid);
    merged.push(s);
  }
  fs.writeFileSync(replayPath, merged.map((s) => JSON.stringify(s)).join("\n") + (merged.length ? "\n" : ""), "utf8");
  return { total: merged.length, elite: elite.length, hardElite: hardElite.length, recent: recent.length };
}

function writeLogMd(genLogs, bestArena) {
  const lines = [
    `# Witchcrafter-Zero Stage C: Going-Second Universal AlphaZero Log (${deck.name})`,
    `- **Model:** \`${path.basename(modelPath)}\` | **Best Champion:** \`${path.basename(bestModelPath)}\` (Arena EV: **${bestArena.avgEv}** | Unseen-Card EV: **${bestArena.unseenEv}** | OTK: **${bestArena.otkPct}%** | Clear: **${bestArena.clearPct}%**) | **Updated:** ${new Date().toISOString()}`,
    "",
    "| Gen | Avg EV | OTK% | Clear% | MP2 INT | Buffer | Arena Gatekeeper | Trainer Stats |",
    "| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |",
  ];
  for (const r of genLogs) {
    lines.push(`| ${r.gen} | **${r.avgEv}** | ${r.otkPct}% | ${r.clearPct}% | ${r.avgMp2} | ${r.buf} | ${r.arena} | ${r.train} |`);
  }
  fs.writeFileSync(logMdPath, lines.join("\n") + "\n", "utf8");
}

let isPaused = false, activeDaemon = null, resumeWaiters = [];
function setupControls() {
  if (!process.stdin.isTTY) return;
  try {
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding("utf8");
    process.stdin.on("data", (k) => {
      if (k === "\u0003" || k.toLowerCase() === "q") {
        console.log("\n[QUIT] Shutting down cleanly...");
        if (activeDaemon) activeDaemon.close();
        try { process.stdin.setRawMode(false); } catch {}
        process.exit(42);
      } else if (k.toLowerCase() === "p") {
        isPaused = !isPaused;
        console.log(isPaused ? "\n[PAUSED] Press P to resume..." : "\n[RESUMED]");
        if (!isPaused) { const w = resumeWaiters; resumeWaiters = []; w.forEach((f) => f()); }
      }
    });
  } catch {}
}

async function main() {
  initOrExpandG2Model();
  const daemon = new G2Daemon();
  activeDaemon = daemon;
  const arenaSuite = buildG2ArenaSuite();

  try {
    console.log(`=== WITCHCRAFTER-ZERO STAGE C (GOING-SECOND UNIVERSAL GAUNTLET): ${deck.name} [${MODEL_TAG}] ===`);
    console.log(`Pool: ${oppPool.totalSelfContained} auto-decomposed cards (80% Train / 20% Held-Out Unseen Arena) | ${GENS} gens x ${HANDS_PER_GEN} boards (${MS_PER_HAND}ms, ${WORLDS}w, ${THREADS}t)`);
    const unseenCnt = arenaSuite.filter((x) => x.scen.isUnseen).length;
    console.log(`Evaluating Baseline Champion on ${arenaSuite.length} fixed boards (${unseenCnt} Unseen-Card Zero-Shot + ${arenaSuite.length - unseenCnt} Meta/Mirror, ${ARENA_MS}ms/board)...`);
    const base = await evaluateG2Arena(daemon, arenaSuite, bestModelPath);
    let bestArena = { ...base };
    console.log(`[G2 ARENA] Baseline: EV=${base.avgEv} | Unseen-Card EV=${base.unseenEv} | OTK=${base.otkPct}% | Clear=${base.clearPct}% | Avg MP2 INT=${base.avgMp2}`);
    if (EVAL_ONLY) return;

    setupControls();
    const genLogs = [];
    let curLr = LR, curCPuct = 1.65, stale = 0, prevPolLoss = null;

    for (let g = 1; g <= GENS; g++) {
      if (isPaused) await new Promise((r) => resumeWaiters.push(r));
      console.log(`\n--- G2 GENERATION ${g}/${GENS} (${HANDS_PER_GEN} procedural boards x ${WORLDS}w | lr=${curLr.toFixed(5)}, cPuct=${curCPuct.toFixed(2)}) ---`);
      let sumEv = 0, sumOtk = 0, sumClr = 0, sumMp2 = 0;
      const newSamples = [];

      for (let i = 0; i < HANDS_PER_GEN; i++) {
        if (isPaused) await new Promise((r) => resumeWaiters.push(r));
        const { hand, htSpent } = simulateTurn1HandtrapTrade(Math.random);
        const scen = generateGauntletScenario(false, null, Math.random, WORLDS, htSpent);
        const dSeeds = Array.from({ length: WORLDS }, () => Math.floor(Math.random() * 2000000000) + 1);
        const snap = await daemon.solve(hand, scen, MS_PER_HAND, true, curCPuct, modelPath, dSeeds);
        sumEv += Number(snap.evScore || 0);
        sumOtk += Number(snap.otkRate || 0);
        sumClr += Number(snap.clearRate || 0);
        sumMp2 += Number(snap.avgMp2Int || 0);
        if (Array.isArray(snap.azSamples)) {
          const isHardBoard = scen.label.startsWith("meta:") || scen.label.includes("floodgate") || scen.label.includes("mix") || scen.label.startsWith("cond:");
          const tier = isHardBoard ? "hard" : "light";
          for (const s of snap.azSamples) { s.tier = tier; newSamples.push(s); }
        }
        console.log(`  [G${g} ${i + 1}/${HANDS_PER_GEN}] [${scen.label} | ${hand.length}c] vs (${scen.visNames.slice(0, 3).join(" + ") || "empty"} | +${scen.unknownSetCount}Set +${scen.unknownHandCount}H) => ${snap.verdict} EV=${snap.evScore} OTK=${Math.round((snap.otkRate || 0) * 100)}% CLR=${Math.round((snap.clearRate || 0) * 100)}% MP2=${snap.avgMp2Int} (${snap.rollouts}r, +${(snap.azSamples || []).length}s)`);
      }

      const bufInfo = updateStratifiedBuffer(newSamples);
      let trainOut = "(skipped - empty buffer)";
      if (bufInfo.total > 0) {
        const bakPath = modelPath + ".bak";
        fs.copyFileSync(modelPath, bakPath);
        // Gentle LR warm-up while Going-Second buffer is still small (<1200 samples) so v3-selene's combo weights stay rock-solid!
        const effLr = bufInfo.total < 1200 ? Math.min(curLr, 0.00018) : curLr;
        trainOut = execFileSync(TRAINER_EXE, ["train", modelPath, replayPath, String(EPOCHS), String(effLr)]).toString("utf8").trim();
        const polM = /PolicyLoss=([^\s|]+)/.exec(trainOut);
        const accM = /Top1Acc=([\d.]+)%/.exec(trainOut);
        const polLoss = polM ? Number(polM[1]) : NaN;
        const acc = accM ? Number(accM[1]) : 0;
        if (!Number.isFinite(polLoss) || /NaN/i.test(trainOut) || (prevPolLoss && polLoss > prevPolLoss * 1.30) || acc > 96.5) {
          console.log(`  🚨 [TRAINER WATCHDOG] Restoring backup & retrying safely (lr=${Math.max(0.0002, curLr * 0.5).toFixed(5)})`);
          fs.copyFileSync(bakPath, modelPath);
          trainOut = execFileSync(TRAINER_EXE, ["train", modelPath, replayPath, "1", String(Math.max(0.0002, curLr * 0.5))]).toString("utf8").trim() + " [WATCHDOG]";
        } else {
          prevPolLoss = polLoss;
          // Overfit Guard: cool LR gently if Top1Acc climbs past 90% on a mature buffer
          if (acc > 90.0 && bufInfo.total >= 1500) {
            curLr = Math.max(0.0002, curLr * 0.85);
            trainOut += ` [OverfitGuard lr->${curLr.toFixed(5)}]`;
          }
        }
        try { fs.unlinkSync(bakPath); } catch {}
      }
      console.log(`  >> ${trainOut} | Buffer=${bufInfo.total} (elite=${bufInfo.elite} [hard=${bufInfo.hardElite}], recent=${bufInfo.recent})`);

      let arenaNote = "—";
      if (g % ARENA_EVERY === 0 || g === GENS) {
        const cand = await evaluateG2Arena(daemon, arenaSuite, modelPath);
        // Eliminates Winner's Curse forever: when Challenger is within 3.5 EV of stale high-water mark (or after a stale cycle),
        // re-evaluate the incumbent Champion head-to-head on the EXACT same 16 boards and compare directly!
        let h2hChamp = null;
        if (cand.avgEv < bestArena.avgEv && (cand.avgEv >= bestArena.avgEv - 3.5 || stale >= 1)) {
          console.log(`  ⚔️ [G2 ARENA H2H] Candidate=${cand.avgEv} vs stale Champ=${bestArena.avgEv} — re-evaluating incumbent Champion head-to-head...`);
          h2hChamp = await evaluateG2Arena(daemon, arenaSuite, bestModelPath);
          // Unbiased EMA update so a single lucky MCTS spike decays back to the Champion's true mean!
          bestArena = {
            ...h2hChamp,
            avgEv: Math.round(((bestArena.avgEv * 0.45 + h2hChamp.avgEv * 0.55)) * 100) / 100,
            unseenEv: Math.round(((bestArena.unseenEv * 0.45 + h2hChamp.unseenEv * 0.55)) * 100) / 100,
          };
          console.log(`  📊 [G2 ARENA H2H] Live Champ=${h2hChamp.avgEv} (EMA=${bestArena.avgEv}) vs Challenger=${cand.avgEv} (Unseen: ${h2hChamp.unseenEv} vs ${cand.unseenEv})`);
        }

        const directBeat = cand.avgEv >= bestArena.avgEv;
        const h2hBeat = h2hChamp && cand.avgEv >= h2hChamp.avgEv + 0.15;
        if (directBeat || h2hBeat) {
          bestArena = { ...cand };
          fs.copyFileSync(modelPath, bestModelPath);
          stale = 0; curCPuct = 1.65;
          arenaNote = `✅ PROMOTED${h2hBeat && !directBeat ? " (H2H)" : ""} (EV=${cand.avgEv} | Unseen=${cand.unseenEv} | OTK=${cand.otkPct}% | Clr=${cand.clearPct}%)`;
          console.log(`  🏆 [G2 ARENA] ${arenaNote}`);
        } else if (cand.avgEv >= (h2hChamp ? h2hChamp.avgEv : bestArena.avgEv) - 1.0 && stale < 2) {
          stale++;
          arenaNote = `⚠️ HOLD (EV=${cand.avgEv} vs ${h2hChamp ? h2hChamp.avgEv : bestArena.avgEv})`;
          console.log(`  ⚠️ [G2 ARENA] ${arenaNote}`);
        } else {
          stale++;
          fs.copyFileSync(bestModelPath, modelPath);
          curLr = Math.max(0.0002, curLr * 0.88);
          curCPuct = Math.min(1.95, curCPuct + 0.08);
          arenaNote = `⏪ ROLLBACK (EV=${cand.avgEv} < ${h2hChamp ? h2hChamp.avgEv : bestArena.avgEv})`;
          console.log(`  ⏪ [G2 ARENA] ${arenaNote}`);
        }
      }

      genLogs.push({
        gen: g,
        avgEv: (sumEv / HANDS_PER_GEN).toFixed(2),
        otkPct: ((sumOtk / HANDS_PER_GEN) * 100).toFixed(0),
        clearPct: ((sumClr / HANDS_PER_GEN) * 100).toFixed(0),
        avgMp2: (sumMp2 / HANDS_PER_GEN).toFixed(2),
        buf: bufInfo.total,
        arena: arenaNote,
        train: trainOut,
      });
      writeLogMd(genLogs, bestArena);
      if (EARLY_STOP_STALE > 0 && stale >= EARLY_STOP_STALE) { console.log("Early-stop reached."); break; }
    }
  } finally {
    daemon.close();
    activeDaemon = null;
  }
  console.log("\n=== STAGE C GOING-SECOND TRAINING COMPLETE! ===");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
