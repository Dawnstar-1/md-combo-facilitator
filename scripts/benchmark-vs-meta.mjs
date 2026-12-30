// Witchcrafter-Zero Phase 1: Fair Head-to-Head Meta Benchmark Arena
// Evaluates ANY list of decks on IDENTICAL CRN hand/world seeds with 100% Fair Uniform MCTS (no deck-specific neural bias):
//   - G1 Pure (uncontested max ceiling + FTK% + maxBurn)
//   - G1 Blind 4-World Meta Handtraps (EV + FTK% + maxBurn + bricks)
//   - G2 vs Dec 2026 Modern Meta Endboards w/ realistic Turn-1 HT trades (optional; skip with --g1-only)
//
// Usage:
//   node scripts/benchmark-vs-meta.mjs --decks meta-dc-dec2026-synchron-ftk --g1-only --hands 6 --ms 10000 --threads 6 --out data/models/meta-benchmark-synchron-ftk.md
//   node scripts/benchmark-vs-meta.mjs --decks unchained-brew-v3-optimized-v5,meta-dc-dec2026-unchained-fiendsmith,meta-mdm-dec2026-unchained-pure-impulse --hands 8 --ms 4500 --threads 6 --out data/models/meta-benchmark-unchained.md

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getMetaBoardPresets } from "../src/going-second-engine.mjs";
import { buildMergedSolverProfile, T1_SPENDABLE_HT_IDS, T1_DRAW_HT_IDS } from "../src/universal-deck-profiler.mjs";
import { buildUniversalOpponentPool, buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";
import { loadBanlist, validateDeckLegality } from "../src/md-banlist.mjs";
import { G1WorkerPool, G2WorkerPool } from "../src/solver-pool.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const G1_EXE = fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_5.exe"))
  ? path.join(ROOT, "native", "ocg_live_solver_v4_5.exe")
  : path.join(ROOT, "native", "ocg_live_solver_v4_4.exe");
const G2_EXE = fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_3.exe"))
  ? path.join(ROOT, "native", "ocg_going_second_v3_3.exe")
  : path.join(ROOT, "native", "ocg_going_second_v3_2.exe");
const TRAINER_EXE = path.join(ROOT, "native", "az_trainer.exe");
const OPP_FEATURE_DIM = 40;
const REPLAY_BUF_MAX = 1500;

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const DECK_LIST = getFlag("decks", "").split(",").map((s) => s.trim()).filter(Boolean);
const HANDS = Math.max(2, Number(getFlag("hands", "8")));
const MS_PER_HAND = Math.max(1500, Number(getFlag("ms", "5000")));
const THREADS = Math.max(1, Math.min(12, Number(getFlag("threads", "6"))));
const WORKERS = Math.max(1, Math.min(6, Number(getFlag("workers", String(Math.min(6, Math.max(1, THREADS)))))));
const WARMUP_GENS = Math.max(0, Number(getFlag("warmup-gens", "0")));
const WARMUP_HANDS = Math.max(2, Number(getFlag("warmup-hands", "8")));
const WARMUP_MS = Math.max(1500, Number(getFlag("warmup-ms", "4000")));
const WARMUP_LR = Math.max(1e-6, Number(getFlag("warmup-lr", "0.0005")));
const SEED = Number(getFlag("seed", "9102026"));
const G1_ONLY = hasFlag("g1-only");
const OUT_PATH = getFlag("out", path.join("data", "models", "meta-benchmark-report.md"));
const JSON_OUT_PATH = getFlag("json-out", "");
const FIXED_AZ_G1 = getFlag("az-g1", "") ? path.resolve(ROOT, getFlag("az-g1", "")) : "";
const FIXED_AZ_G2 = getFlag("az-g2", "") ? path.resolve(ROOT, getFlag("az-g2", "")) : "";

if (DECK_LIST.length === 0) {
  console.error("Usage: node scripts/benchmark-vs-meta.mjs --decks d1,d2 [--hands 8] [--ms 5000] [--threads 6] [--g1-only] [--out path.md]");
  process.exit(1);
}

const ocgCardsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8"));
const ocgCards = ocgCardsRaw.cards || ocgCardsRaw;
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8"));
const activeBanlist = loadBanlist({ ocgCards });

const SYSTEM_IDS = [
  14558127, 23434538, 10045474, 42141493, 94145021, 97268402,
  59438930, 84192580, 27204311, 73642296, 65681983, 24299458,
  25311006, 84121302, 54693926, 29301450, 40366667, 38814750, 49036338,
];

const G1_BLIND_MIXES = [
  [[], [{ ht: "ash", step: 0 }], [{ ht: "fuwalos", step: 0 }], [{ ht: "fydraulis", step: 0 }]],
  [[], [{ ht: "ash", step: 1 }], [{ ht: "fuwalos_mp", step: 0 }], [{ ht: "maxx_c", step: 0 }]],
  [[], [{ ht: "ash", step: 0 }], [{ ht: "ash", step: 0 }, { ht: "imperm", step: 1 }], [{ ht: "fuwalos", step: 0 }]],
  [[], [{ ht: "droll", step: 0 }], [{ ht: "fydraulis", step: 1 }], [{ ht: "maxx_c_mp", step: 0 }]],
  [[], [{ ht: "imperm", step: 0 }], [{ ht: "nibiru", step: 0 }], [{ ht: "fuwalos_mp", step: 0 }]],
  [[{ ht: "fuwalos", step: 0 }], [{ ht: "maxx_c", step: 0 }], [{ ht: "fuwalos_mp", step: 0 }], [{ ht: "fuwalos", step: 0 }, { ht: "ash", step: 0 }]],
];

function mulberry32(a) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawShuffled(deckIds, count, seed) {
  const rng = mulberry32(seed);
  const pool = [...deckIds];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return { hand: pool.slice(0, count), rest: pool.slice(count) };
}

function expandDeckIds(deckObj) {
  const mainDeckIds = [], extraDeckIds = [];
  for (const c of deckObj.mainDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) mainDeckIds.push(Number(c.id));
  for (const c of deckObj.extraDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) extraDeckIds.push(Number(c.id));
  return { mainDeckIds, extraDeckIds };
}

function buildSlimSubset(mainDeckIds, extraDeckIds, deckProfile) {
  const allIds = new Set([...mainDeckIds, ...extraDeckIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
  const cardsSubset = {}, scriptsSubset = {};
  for (const id of allIds) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }
  return { cardsSubset, scriptsSubset };
}

function simulateT1HtTrade(mainDeckIds, hSeed) {
  const { hand, rest } = drawShuffled(mainDeckIds, 6, hSeed);
  const rng = mulberry32(hSeed ^ 0x5f3759df);
  const avail = [...hand];
  let htSpent = 0, oppHtStripped = 0;
  const spentHtIds = [];
  const drawIdx = avail.findIndex((id) => T1_DRAW_HT_IDS.has(id) || id === 23434538);
  if (drawIdx >= 0 && rng() < 0.85) {
    const id = avail.splice(drawIdx, 1)[0];
    spentHtIds.push(id);
    if (id === 23434538) {
      if (rng() < 0.55) { htSpent += 2; }
      else { oppHtStripped += 1; }
    } else {
      htSpent += rng() < 0.65 ? 1 : 0;
    }
  }
  const spendIdx = avail.findIndex((id) => T1_SPENDABLE_HT_IDS.has(id) && !T1_DRAW_HT_IDS.has(id));
  if (spendIdx >= 0 && rng() < 0.80) {
    const id = avail.splice(spendIdx, 1)[0];
    spentHtIds.push(id);
    htSpent += 1;
  }
  // Keep 6-card going-2nd opening hand minus spent T1 HTs (draw 6th card on turn 2)
  const finalHand = avail.slice(0, 6);
  while (finalHand.length < 4 && rest.length > 0) finalHand.push(rest.shift());
  return { hand: finalHand, htSpent, spentHtIds, oppHtStripped };
}

const POOL_PATH = path.join(ROOT, "data", "universal-opponent-pool.json");
const oppPool = fs.existsSync(POOL_PATH)
  ? JSON.parse(fs.readFileSync(POOL_PATH, "utf8"))
  : buildUniversalOpponentPool(ocgCards, ocgScripts);
const ALL_PRESETS = Object.values(getMetaBoardPresets());
const MODERN_META_IDS = ["branded-chaos", "sacred-beast", "yummy", "blitzclique", "unchained", "dracotail", "rikka", "mitsurugi"];
const MODERN_PRESETS = ALL_PRESETS.filter((p) => MODERN_META_IDS.includes(p.id));
const GENERIC_SPELL_FUEL = 70368879;
const UNKNOWN_HT_POOL = [14558127, 97268402, 94145021, 59438930, 27204311, 23434538, 70088809, 70368879];
const OPP_GENERIC_EXTRA = [29301450, 93125329, 97204936, 97204936, 97204936, 97204936];

function buildScenarioForSlot(slotIdx, htSpent, oppHtStripped = 0) {
  const rng = mulberry32(SEED + 70000 + slotIdx * 997);
  const buckets = oppPool.trainBuckets || {};
  const mp = (MODERN_PRESETS.length > 0 ? MODERN_PRESETS : ALL_PRESETS)[slotIdx % (MODERN_PRESETS.length || ALL_PRESETS.length)];
  let mzone = [], szone = [], gy = [], extra = [...OPP_GENERIC_EXTRA], needsFuel = 0;
  let crippledByOneHt = false;
  if (htSpent >= 2) {
    const bkts = ["mon_neg", "target_rem", "st_neg"];
    const arr = buckets[bkts[slotIdx % bkts.length]] || [];
    const pick = arr[Math.floor(rng() * arr.length)];
    if (pick && rng() < 0.60) mzone.push({ code: pick.id, def: false, overlays: [] });
  } else if (htSpent === 1) {
    if (rng() < 0.25) {
      crippledByOneHt = true;
      const bkts = ["mon_neg", "target_rem", "st_neg"];
      const arr = buckets[bkts[slotIdx % bkts.length]] || [];
      const pick = arr[Math.floor(rng() * arr.length)];
      if (pick && rng() < 0.55) mzone.push({ code: pick.id, def: false, overlays: [] });
    } else {
      const fullM = mp.mzone || [];
      if (fullM.length > 0) {
        const m = fullM[Math.floor(rng() * fullM.length)];
        mzone.push({ code: m.code, def: !!m.def, overlays: [...(m.overlays || [])], equips: [...(m.equips || [])], atkOverride: m.atkOverride || 0 });
      }
      szone = rng() < 0.55 ? (mp.szone || []).slice(0, 1).map((s) => ({ code: s.code, faceDown: !!s.faceDown })) : [];
      gy = rng() < 0.50 ? (mp.gy || []).slice(0, 1) : [];
      extra = [...(mp.extra || []), ...OPP_GENERIC_EXTRA];
      needsFuel = 1;
    }
  } else {
    mzone = (mp.mzone || []).map((m) => ({ code: m.code, def: !!m.def, overlays: [...(m.overlays || [])], equips: [...(m.equips || [])], atkOverride: m.atkOverride || 0 }));
    szone = (mp.szone || []).map((s) => ({ code: s.code, faceDown: !!s.faceDown }));
    gy = [...(mp.gy || [])];
    extra = [...(mp.extra || []), ...OPP_GENERIC_EXTRA];
    needsFuel = 1;
  }
  const allOppIds = new Set([...gy, ...extra]);
  for (const m of mzone) { allOppIds.add(m.code); for (const ov of m.overlays || []) allOppIds.add(ov); for (const eq of m.equips || []) allOppIds.add(eq); }
  for (const s of szone) allOppIds.add(s.code);
  const worlds = [0, 1, 2, 3].map((pat) => {
    const wHand = needsFuel > 0 ? [GENERIC_SPELL_FUEL] : [];
    const htTarget = (htSpent >= 2 || crippledByOneHt || oppHtStripped > 0) ? 0 : (htSpent === 1 ? (rng() < 0.50 ? 1 : 0) : 1);
    while (wHand.length < Math.max(needsFuel, htTarget)) {
      const ht = UNKNOWN_HT_POOL[Math.floor(rng() * UNKNOWN_HT_POOL.length)];
      wHand.push(ht); allOppIds.add(ht);
    }
    return { mzone, szone, gy, extra, hand: wHand, defenderPatience: pat };
  });
  return { label: mp.id, worldOppBoards: worlds, oppProfiles: buildOppProfilesMap([...allOppIds], ocgCards, ocgScripts) };
}

function initTempG2FromG1(g1Path, g2Path) {
  const src = JSON.parse(fs.readFileSync(g1Path, "utf8"));
  const oldD = src.inputDim, H = src.hiddenDim, oldA = src.actionDim;
  const newD = oldD + OPP_FEATURE_DIM;
  const rng = mulberry32(20261229);
  const newW1 = new Array(newD * H);
  for (let i = 0; i < oldD * H; i++) newW1[i] = src.W1[i];
  for (let i = oldD * H; i < newD * H; i++) newW1[i] = Math.round(((rng() * 2 - 1) * 0.01) * 100000) / 100000;
  const newVocab = [...src.actionVocab];
  for (const k of ["ENTER_BP", "STOP"]) if (!newVocab.includes(k)) newVocab.push(k);
  const newA = newVocab.length;
  const newWp = new Array(H * newA);
  const newBp = new Array(newA);
  for (let a = 0; a < newA; a++) newBp[a] = a < oldA ? src.Bp[a] : 0.05;
  for (let h = 0; h < H; h++) for (let a = 0; a < newA; a++) newWp[h * newA + a] = a < oldA ? src.Wp[h * oldA + a] : Math.round(((rng() * 2 - 1) * 0.02) * 100000) / 100000;
  const g2 = { ...src, inputDim: newD, actionDim: newA, actionVocab: newVocab, W1: newW1, Wp: newWp, Bp: newBp, Bv: 0.2 };
  fs.writeFileSync(g2Path, JSON.stringify(g2), "utf8");
}

async function runEqualBudgetWarmup(deckObj, mainDeckIds, extraDeckIds, deckProfile, cardsSubset, scriptsSubset, g1Pool, g2Pool) {
  if (WARMUP_GENS <= 0 || !fs.existsSync(TRAINER_EXE)) {
    return { g1ModelPath: "", g2ModelPath: "", cleanup: () => {} };
  }
  const stamp = `${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const tmpDeck = path.join(os.tmpdir(), `bench_deck_${stamp}.json`);
  const tmpG1 = path.join(os.tmpdir(), `bench_g1_${stamp}.json`);
  const tmpG2 = path.join(os.tmpdir(), `bench_g2_${stamp}.json`);
  const files = [tmpDeck, tmpG1, ...(G1_ONLY ? [] : [tmpG2])];
  const cleanup = () => {
    for (const f of files) { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {} }
  };

  try {
    fs.writeFileSync(tmpDeck, JSON.stringify(deckObj), "utf8");
    execFileSync(TRAINER_EXE, ["init", tmpDeck, tmpG1, "256"], { stdio: "ignore" });
    if (!G1_ONLY) initTempG2FromG1(tmpG1, tmpG2);

    const g1Buf = [];
    const g2Buf = [];
    for (let g = 1; g <= WARMUP_GENS; g++) {
      const tg = Date.now();
      const g1Base = { mainDeck: mainDeckIds, extraDeck: extraDeckIds, azModelPath: tmpG1, cardsSubset, scriptsSubset, deckProfile };
      const g1Tasks = [];
      for (let i = 0; i < WARMUP_HANDS; i++) {
        const s = SEED + 500000 + g * 1009 + i * 73;
        const { hand } = drawShuffled(mainDeckIds, 5, s);
        const wHts = i % 2 === 0 ? [[], [], [], []] : G1_BLIND_MIXES[(g + i) % G1_BLIND_MIXES.length];
        g1Tasks.push({ reqBase: g1Base, handIds: hand, worldHandtraps: wHts, maxMs: WARMUP_MS, seed: s, deckSeeds: [s + 1, s + 2, s + 3, s + 4], exportSamples: true });
      }
      const g1Snaps = await g1Pool.solveBatch(g1Tasks);
      let addedG1 = 0, scSum = 0, maxBurn = 0, ftkHits = 0;
      for (const snap of g1Snaps) {
        if (Array.isArray(snap?.azSamples)) { g1Buf.push(...snap.azSamples); addedG1 += snap.azSamples.length; }
        const top = (snap?.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
        scSum += Number(top?.bestScore || 0);
        if (Number(top?.maxBurn || 0) > maxBurn) maxBurn = Number(top.maxBurn);
        if (top?.isFtk || Number(top?.ftkRate || 0) >= 0.5) ftkHits++;
      }
      if (g1Buf.length > REPLAY_BUF_MAX) g1Buf.splice(0, g1Buf.length - REPLAY_BUF_MAX);
      if (g1Buf.length > 0) {
        const tmpJ = path.join(os.tmpdir(), `bench_g1_${stamp}_g${g}.jsonl`);
        try {
          fs.writeFileSync(tmpJ, g1Buf.map((x) => JSON.stringify(x)).join("\n") + "\n", "utf8");
          execFileSync(TRAINER_EXE, ["train", tmpG1, tmpJ, "1", String(WARMUP_LR)], { stdio: "ignore" });
        } finally { try { if (fs.existsSync(tmpJ)) fs.unlinkSync(tmpJ); } catch {} }
      }

      let g2Str = "";
      if (!G1_ONLY && g2Pool) {
        const g2Base = { mainDeck: mainDeckIds, extraDeck: extraDeckIds, deckProfile, azModelPath: tmpG2 };
        const g2Tasks = [];
        for (let i = 0; i < WARMUP_HANDS; i++) {
          const s = SEED + 800000 + g * 1031 + i * 89;
          const { hand, htSpent, oppHtStripped } = simulateT1HtTrade(mainDeckIds, s);
          const scen = buildScenarioForSlot(g * 20 + i, htSpent, oppHtStripped);
          g2Tasks.push({ reqBase: g2Base, handIds: hand, scenario: scen, maxMs: WARMUP_MS, deckSeeds: [s + 11, s + 12, s + 13, s + 14], exportSamples: true, seed: s });
        }
        const g2Snaps = await g2Pool.solveBatch(g2Tasks);
        let addedG2 = 0, evSum = 0;
        for (const snap of g2Snaps) {
          if (Array.isArray(snap?.azSamples)) { g2Buf.push(...snap.azSamples); addedG2 += snap.azSamples.length; }
          evSum += Number(snap?.evScore || 0);
        }
        if (g2Buf.length > REPLAY_BUF_MAX) g2Buf.splice(0, g2Buf.length - REPLAY_BUF_MAX);
        if (g2Buf.length > 0) {
          const tmpJ2 = path.join(os.tmpdir(), `bench_g2_${stamp}_g${g}.jsonl`);
          try {
            fs.writeFileSync(tmpJ2, g2Buf.map((x) => JSON.stringify(x)).join("\n") + "\n", "utf8");
            execFileSync(TRAINER_EXE, ["train", tmpG2, tmpJ2, "1", String(WARMUP_LR)], { stdio: "ignore" });
          } finally { try { if (fs.existsSync(tmpJ2)) fs.unlinkSync(tmpJ2); } catch {} }
        }
        g2Str = ` | G2 avgEV=${(evSum / WARMUP_HANDS).toFixed(2)} (+${addedG2}s)`;
      }
      const dt = ((Date.now() - tg) / 1000).toFixed(1);
      console.log(`  [Warmup ${deckObj.id} G${g}/${WARMUP_GENS}] G1 avgSc=${(scSum / WARMUP_HANDS).toFixed(2)} maxBurn=${maxBurn} ftk=${Math.round((ftkHits / WARMUP_HANDS) * 100)}% (+${addedG1}s, buf=${g1Buf.length})${g2Str} (${dt}s)`);
    }
    return { g1ModelPath: tmpG1, g2ModelPath: G1_ONLY ? "" : tmpG2, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

function loadDeckObj(nameOrPath) {
  const tryPaths = [
    path.resolve(ROOT, nameOrPath),
    path.join(ROOT, "data", "decks", `${nameOrPath}.json`),
    path.join(ROOT, "data", "decks", nameOrPath),
  ];
  for (const p of tryPaths) {
    if (fs.existsSync(p) && p.endsWith(".json")) {
      return JSON.parse(fs.readFileSync(p, "utf8"));
    }
  }
  throw new Error(`Deck not found: ${nameOrPath}`);
}

function meanAndSe(arr) {
  if (arr.length === 0) return { mean: 0, se: 0 };
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  if (arr.length < 2) return { mean, se: 0 };
  const v = arr.reduce((a, x) => a + (x - mean) * (x - mean), 0) / (arr.length - 1);
  return { mean, se: Math.sqrt(v / arr.length) };
}

async function benchDeck(deckObj, g1Pool, g2Pool) {
  const { mainDeckIds, extraDeckIds } = expandDeckIds(deckObj);
  const { uniProf, deckProfile } = buildMergedSolverProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
  const { cardsSubset, scriptsSubset } = buildSlimSubset(mainDeckIds, extraDeckIds, deckProfile);
  const leg = validateDeckLegality(deckObj, activeBanlist, ocgCards);
  const htCount = uniProf.spendableT1Hts.reduce((acc, h) => acc + (deckObj.mainDeck.find((c) => c.id === h.id)?.count || 0), 0);

  const warmup = (FIXED_AZ_G1 || FIXED_AZ_G2)
    ? { g1ModelPath: FIXED_AZ_G1, g2ModelPath: FIXED_AZ_G2, cleanup: () => {} }
    : await runEqualBudgetWarmup(deckObj, mainDeckIds, extraDeckIds, deckProfile, cardsSubset, scriptsSubset, g1Pool, g2Pool);
  const g1PureScores = [], g1PureInts = [], g1PureFtks = [];
  const g1HtScores = [], g1HtInts = [], g1HtFtks = [];
  const g2Evs = [], g2Clrs = [], g2Otks = [], g2Mp2s = [];
  let g1PureMaxBurn = 0, g1PureBricks = 0;
  let g1HtMaxBurn = 0, g1HtBricks = 0;
  let bestBurnSample = null;

  try {
    const g1PureReq = { mainDeck: mainDeckIds, extraDeck: extraDeckIds, azModelPath: warmup.g1ModelPath, cardsSubset, scriptsSubset, deckProfile };
    const pureMeta = [], pureTasks = [];
    for (let i = 0; i < HANDS; i++) {
      const hSeed = SEED + 1000 + i * 131;
      const { hand } = drawShuffled(mainDeckIds, 5, hSeed);
      const dSeeds = [hSeed + 1, hSeed + 2, hSeed + 3, hSeed + 4];
      pureMeta.push({ hand });
      pureTasks.push({ reqBase: g1PureReq, handIds: hand, worldHandtraps: [[], [], [], []], maxMs: MS_PER_HAND, seed: hSeed, deckSeeds: dSeeds, exportSamples: false });
    }
    const pureSnaps = await g1Pool.solveBatch(pureTasks);
    for (let i = 0; i < HANDS; i++) {
      const hand = pureMeta[i].hand;
      const top = (pureSnaps[i]?.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
      const sc = Number(top?.bestScore || 0);
      const evInt = Number(top?.evInt ?? top?.bestInt ?? 0);
      const ftkRate = Number(top?.ftkRate ?? (top?.isFtk ? 1 : 0));
      const maxBurn = Number(top?.maxBurn || 0);
      if (evInt <= 0.2 && ftkRate <= 0) g1PureBricks++;
      if (maxBurn > g1PureMaxBurn) g1PureMaxBurn = maxBurn;
      if (top && maxBurn >= 1500 && (!bestBurnSample || maxBurn > bestBurnSample.maxBurn)) {
        bestBurnSample = {
          mode: "G1-Pure",
          handNames: hand.map((id) => ocgCards[String(id)]?.n || String(id)),
          maxBurn,
          isFtk: Boolean(top.isFtk || ftkRate > 0),
          summary: top.summary || "",
          steps: (top.steps || []).map((s) => `${s.actionType}:${s.cardName}${s.details?.length ? ` (${s.details.join("; ")})` : ""}`),
        };
      }
      g1PureScores.push(sc);
      g1PureInts.push(evInt);
      g1PureFtks.push(ftkRate);
      process.stdout.write(`  [${deckObj.id} | Pure ${i + 1}/${HANDS}] sc=${sc.toFixed(2)} int=${evInt.toFixed(2)} ftk=${Math.round(ftkRate * 100)}% burn=${maxBurn}\n`);
    }

    const htMeta = [], htTasks = [];
    for (let i = 0; i < HANDS; i++) {
      const hSeed = SEED + 20000 + i * 151;
      const { hand } = drawShuffled(mainDeckIds, 5, hSeed);
      const wHts = G1_BLIND_MIXES[i % G1_BLIND_MIXES.length];
      const dSeeds = [hSeed + 1, hSeed + 2, hSeed + 3, hSeed + 4];
      htMeta.push({ hand });
      htTasks.push({ reqBase: g1PureReq, handIds: hand, worldHandtraps: wHts, maxMs: MS_PER_HAND, seed: hSeed, deckSeeds: dSeeds, exportSamples: false });
    }
    const htSnaps = await g1Pool.solveBatch(htTasks);
    for (let i = 0; i < HANDS; i++) {
      const hand = htMeta[i].hand;
      const top = (htSnaps[i]?.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
      const sc = Number(top?.bestScore || 0);
      const evInt = Number(top?.evInt ?? top?.bestInt ?? 0);
      const ftkRate = Number(top?.ftkRate ?? (top?.isFtk ? 1 : 0));
      const maxBurn = Number(top?.maxBurn || 0);
      if (evInt <= 0.2 && ftkRate <= 0) g1HtBricks++;
      if (maxBurn > g1HtMaxBurn) g1HtMaxBurn = maxBurn;
      if (top && maxBurn >= 1500 && (!bestBurnSample || maxBurn > bestBurnSample.maxBurn)) {
        bestBurnSample = {
          mode: "G1-HT",
          handNames: hand.map((id) => ocgCards[String(id)]?.n || String(id)),
          maxBurn,
          isFtk: Boolean(top.isFtk || ftkRate > 0),
          summary: top.summary || "",
          steps: (top.steps || []).map((s) => `${s.actionType}:${s.cardName}${s.details?.length ? ` (${s.details.join("; ")})` : ""}`),
        };
      }
      g1HtScores.push(sc);
      g1HtInts.push(evInt);
      g1HtFtks.push(ftkRate);
      process.stdout.write(`  [${deckObj.id} | HT ${i + 1}/${HANDS}] sc=${sc.toFixed(2)} int=${evInt.toFixed(2)} ftk=${Math.round(ftkRate * 100)}% burn=${maxBurn}\n`);
    }

    if (!G1_ONLY && g2Pool) {
      const g2Req = { mainDeck: mainDeckIds, extraDeck: extraDeckIds, deckProfile, azModelPath: warmup.g2ModelPath };
      const g2Tasks = [];
      for (let i = 0; i < HANDS; i++) {
        const hSeed = SEED + 40000 + i * 173;
        const { hand, htSpent, oppHtStripped } = simulateT1HtTrade(mainDeckIds, hSeed);
        const scen = buildScenarioForSlot(i, htSpent, oppHtStripped);
        const dSeeds = [hSeed + 11, hSeed + 12, hSeed + 13, hSeed + 14];
        g2Tasks.push({ reqBase: g2Req, handIds: hand, scenario: scen, maxMs: MS_PER_HAND, deckSeeds: dSeeds, exportSamples: false, seed: hSeed });
      }
      const g2Snaps = await g2Pool.solveBatch(g2Tasks);
      for (let i = 0; i < HANDS; i++) {
        const snap = g2Snaps[i] || {};
        const ev = Number(snap.evScore || 0);
        g2Evs.push(ev);
        g2Clrs.push(Number(snap.clearRate || 0));
        g2Otks.push(Number(snap.otkRate || 0));
        g2Mp2s.push(Number(snap.avgMp2Int || 0));
        process.stdout.write(`  [${deckObj.id} | G2 ${i + 1}/${HANDS}] ev=${ev.toFixed(2)} clr=${Math.round((snap.clearRate || 0) * 100)}% otk=${Math.round((snap.otkRate || 0) * 100)}%\n`);
      }
    }
  } finally {
    warmup.cleanup();
  }

  const pAvg = meanAndSe(g1PureScores).mean;
  const hAvg = meanAndSe(g1HtScores).mean;
  const g1Norm = Math.min(100, +(((0.3 * pAvg + 0.7 * hAvg) / 12.0) * 100).toFixed(2));
  const g2Avg = g2Evs.length > 0 ? +meanAndSe(g2Evs).mean.toFixed(2) : 0;
  const matchEv = G1_ONLY ? g1Norm : +(0.5 * g1Norm + 0.5 * g2Avg).toFixed(2);
  const perHandMatch = [];
  for (let i = 0; i < HANDS; i++) {
    const gn = Math.min(100, ((0.3 * g1PureScores[i] + 0.7 * g1HtScores[i]) / 12.0) * 100);
    perHandMatch.push(G1_ONLY ? gn : 0.5 * gn + 0.5 * g2Evs[i]);
  }

  return {
    id: deckObj.id,
    name: deckObj.name || deckObj.id,
    mainCount: mainDeckIds.length,
    extraCount: extraDeckIds.length,
    htCount,
    legal: leg.legal,
    violations: leg.violations,
    g1PureScore: +pAvg.toFixed(2),
    g1PureInt: +meanAndSe(g1PureInts).mean.toFixed(2),
    g1PureFtkPct: +(meanAndSe(g1PureFtks).mean * 100).toFixed(1),
    g1PureMaxBurn,
    g1PureBricks,
    g1HtScore: +hAvg.toFixed(2),
    g1HtInt: +meanAndSe(g1HtInts).mean.toFixed(2),
    g1HtFtkPct: +(meanAndSe(g1HtFtks).mean * 100).toFixed(1),
    g1HtMaxBurn,
    g1HtBricks,
    g1Norm,
    g2AvgEv: g2Avg,
    g2ClrPct: g2Clrs.length > 0 ? Math.round(meanAndSe(g2Clrs).mean * 100) : 0,
    g2OtkPct: g2Otks.length > 0 ? Math.round(meanAndSe(g2Otks).mean * 100) : 0,
    g2Mp2: g2Mp2s.length > 0 ? +meanAndSe(g2Mp2s).mean.toFixed(2) : 0,
    matchEv,
    perHandMatch,
    g1PureScores,
    g1HtScores,
    g2Evs,
    bestBurnSample,
  };
}

async function main() {
  const modeLabel = (FIXED_AZ_G1 || FIXED_AZ_G2)
    ? `FIXED UNIVERSAL AZ BACKBONE (${path.basename(FIXED_AZ_G1 || FIXED_AZ_G2)})`
    : (WARMUP_GENS > 0 ? `EQUAL-BUDGET PILOT WARM-UP (${WARMUP_GENS}g x ${WARMUP_HANDS}h @ ${WARMUP_MS}ms)` : "FAIR UNIFORM MCTS (0% neural bias)");
  console.log(`=== META BENCHMARK ARENA (${modeLabel}) ===`);
  console.log(`Solvers: G1=${path.basename(G1_EXE)} | G2=${G1_ONLY ? "(skipped --g1-only)" : path.basename(G2_EXE)}`);
  console.log(`Decks: ${DECK_LIST.join(", ")} | Hands=${HANDS} | Budget=${MS_PER_HAND}ms | Threads=${THREADS} | Workers=${WORKERS}x${Math.max(1, Math.floor(THREADS / WORKERS))}t | Seed=${SEED}`);

  const g1Pool = new G1WorkerPool({ exePath: G1_EXE, rootDir: ROOT, threads: THREADS, workers: WORKERS });
  const g2Pool = G1_ONLY ? null : new G2WorkerPool({ exePath: G2_EXE, rootDir: ROOT, threads: THREADS, workers: WORKERS });
  const results = [];
  try {
    for (const d of DECK_LIST) {
      const obj = loadDeckObj(d);
      console.log(`\n--- Benchmarking ${obj.name || d} (${d}) ---`);
      results.push(await benchDeck(obj, g1Pool, g2Pool));
    }
  } finally {
    g1Pool.close();
    g2Pool?.close();
  }

  const ref = results[0];
  const lines = [
    `# Meta Benchmark Report (${WARMUP_GENS > 0 ? "Equal-Budget Pilot Warm-Up" : "Fair Uniform MCTS"})`,
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Solvers:** G1=\`${path.basename(G1_EXE)}\` | G2=${G1_ONLY ? "(skipped)" : `\`${path.basename(G2_EXE)}\``}`,
    `- **Protocol:** ${HANDS} identical CRN hands/regime @ ${MS_PER_HAND}ms/hand, ${THREADS} threads (${WORKERS} workers), Seed=${SEED} (${WARMUP_GENS > 0 ? `Equal-Budget Warm-Up: ${WARMUP_GENS}g x ${WARMUP_HANDS}h @ ${WARMUP_MS}ms` : "0% neural bias"})`,
    ``,
    `| Deck | Size / HT | Legality | G1 Pure (Sc / INT / FTK% / MaxBurn) | G1 Blind HT (Sc / INT / FTK% / MaxBurn) | G2 Meta (EV / Clr% / OTK% / MP2) | Match EV | Paired Δ vs #1 (t) |`,
    `| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
  ];

  const jsonResults = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    let deltaStr = "—";
    let pairedDeltaVsRef = null;
    let pairedTVsRef = null;
    if (i > 0) {
      const diffs = r.perHandMatch.map((x, k) => x - ref.perHandMatch[k]);
      const st = meanAndSe(diffs);
      const t = st.mean / Math.max(0.05, st.se);
      pairedDeltaVsRef = +st.mean.toFixed(4);
      pairedTVsRef = +t.toFixed(4);
      deltaStr = `**${st.mean >= 0 ? "+" : ""}${st.mean.toFixed(2)}** (t=${t >= 0 ? "+" : ""}${t.toFixed(2)})`;
    }
    const g2Str = G1_ONLY ? "—" : `${r.g2AvgEv} / ${r.g2ClrPct}% / ${r.g2OtkPct}% / ${r.g2Mp2}`;
    lines.push(`| **${r.name}** (\`${r.id}\`) | ${r.mainCount}M/${r.extraCount}E (${r.htCount} HT) | ${r.legal ? "LEGAL" : "SNAP"} | ${r.g1PureScore} / ${r.g1PureInt} / ${r.g1PureFtkPct}% / ${r.g1PureMaxBurn} (brk ${r.g1PureBricks}) | ${r.g1HtScore} / ${r.g1HtInt} / ${r.g1HtFtkPct}% / ${r.g1HtMaxBurn} (brk ${r.g1HtBricks}) | ${g2Str} | **${r.matchEv}** | ${deltaStr} |`);
    jsonResults.push({
      id: r.id,
      name: r.name,
      mainCount: r.mainCount,
      extraCount: r.extraCount,
      htCount: r.htCount,
      legal: r.legal,
      violations: r.violations,
      g1PureScore: r.g1PureScore,
      g1PureInt: r.g1PureInt,
      g1PureFtkPct: r.g1PureFtkPct,
      g1PureMaxBurn: r.g1PureMaxBurn,
      g1PureBricks: r.g1PureBricks,
      g1HtScore: r.g1HtScore,
      g1HtInt: r.g1HtInt,
      g1HtFtkPct: r.g1HtFtkPct,
      g1HtMaxBurn: r.g1HtMaxBurn,
      g1HtBricks: r.g1HtBricks,
      g1Norm: r.g1Norm,
      g2AvgEv: r.g2AvgEv,
      g2ClrPct: r.g2ClrPct,
      g2OtkPct: r.g2OtkPct,
      g2Mp2: r.g2Mp2,
      matchEv: r.matchEv,
      pairedDeltaVsRef,
      pairedTVsRef,
      perHandMatch: r.perHandMatch,
      g1PureScores: r.g1PureScores,
      g1HtScores: r.g1HtScores,
      g2Evs: r.g2Evs,
    });
  }

  for (const r of results) {
    if (r.bestBurnSample) {
      lines.push(``, `## Top Burn / FTK Line — ${r.name}`);
      lines.push(`- **Mode:** ${r.bestBurnSample.mode} | **FTK:** ${r.bestBurnSample.isFtk ? "YES" : "NO"} | **Max Burn:** ${r.bestBurnSample.maxBurn}`);
      lines.push(`- **Hand:** ${r.bestBurnSample.handNames.join(", ")}`);
      lines.push(`- **Summary:** ${r.bestBurnSample.summary}`);
      lines.push(`- **Steps:**`);
      for (const s of r.bestBurnSample.steps.slice(0, 35)) lines.push(`  - ${s}`);
    }
  }

  const outFile = path.resolve(ROOT, OUT_PATH);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, lines.join("\n") + "\n", "utf8");
  if (JSON_OUT_PATH) {
    const jsonFile = path.resolve(ROOT, JSON_OUT_PATH);
    fs.mkdirSync(path.dirname(jsonFile), { recursive: true });
    fs.writeFileSync(
      jsonFile,
      JSON.stringify(
        {
          generated: new Date().toISOString(),
          seed: SEED,
          hands: HANDS,
          ms: MS_PER_HAND,
          warmupGens: WARMUP_GENS,
          warmupHands: WARMUP_HANDS,
          warmupMs: WARMUP_MS,
          g1Only: G1_ONLY,
          results: jsonResults,
        },
        null,
        2
      ) + "\n",
      "utf8"
    );
    console.log(`=== BENCHMARK JSON -> ${jsonFile} ===`);
  }
  console.log(`\n=== BENCHMARK COMPLETE -> ${outFile} ===`);
  for (const l of lines.slice(5, 6 + results.length)) console.log(l);
}

main().catch((err) => { console.error(err); process.exit(1); });
