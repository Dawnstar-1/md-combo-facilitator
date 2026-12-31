// Phase 4: Shared Universal AlphaZero Backbone (featureVersion = 3)
// Multi-Deck Collector, Stratified Trainer & Zero-Shot Unseen Deck Transfer Arena
//
// Modes:
//   collect:       Collect card-ID-free v3 G1 & G2 training samples across decks -> JSONL files
//   train:         Balance samples across decks (per-deck cap) & train universal v3 G1/G2 models
//   eval-zeroshot: Compare Zero-Shot Universal v3 vs Uniform MCTS on identical CRN hands for unseen decks
//   full:          Run collect -> train -> eval-zeroshot end-to-end
//
// Examples:
//   node scripts/train-universal-backbone.mjs --mode collect --decks unchained,branded --hands 10 --ms 15000 --out-g1 tmp/g1.jsonl --out-g2 tmp/g2.jsonl
//   node scripts/train-universal-backbone.mjs --mode train --samples-g1 tmp/g1.jsonl --samples-g2 tmp/g2.jsonl --g1-model data/models/universal-az-g1.json --g2-model data/models/universal-az-g2.json --epochs 12
//   node scripts/train-universal-backbone.mjs --mode eval-zeroshot --holdout-decks meta-mdm-dec2026-unchained-pure-impulse,supreme-king-pendulum-ydk,witchcrafter-endymion --g1-model data/models/universal-az-g1.json --g2-model data/models/universal-az-g2.json

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getMetaBoardPresets } from "../src/going-second-engine.mjs";
import { buildMergedSolverProfile, T1_SPENDABLE_HT_IDS, T1_DRAW_HT_IDS } from "../src/universal-deck-profiler.mjs";
import { buildUniversalOpponentPool, buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";
import { G1WorkerPool, G2WorkerPool } from "../src/solver-pool.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const G1_EXE = path.join(ROOT, "native", "ocg_live_solver_v4_5.exe");
const G2_EXE = path.join(ROOT, "native", "ocg_going_second_v3_3.exe");
const TRAINER_EXE = path.join(ROOT, "native", "az_trainer.exe");
const POOL_PATH = path.join(ROOT, "data", "universal-opponent-pool.json");

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const MODE = getFlag("mode", "full");
const DECKS = getFlag("decks", "").split(",").map((s) => s.trim()).filter(Boolean);
const HOLDOUT_DECKS = getFlag("holdout-decks", "").split(",").map((s) => s.trim()).filter(Boolean);
const G1_MODEL = path.resolve(ROOT, getFlag("g1-model", path.join("data", "models", "universal-az-g1.json")));
const G2_MODEL = path.resolve(ROOT, getFlag("g2-model", path.join("data", "models", "universal-az-g2.json")));
const OUT_G1 = path.resolve(ROOT, getFlag("out-g1", path.join("data", "models", "universal-samples-g1.jsonl")));
const OUT_G2 = path.resolve(ROOT, getFlag("out-g2", path.join("data", "models", "universal-samples-g2.jsonl")));
const SAMPLES_G1 = getFlag("samples-g1", OUT_G1);
const SAMPLES_G2 = getFlag("samples-g2", OUT_G2);
const HANDS = Math.max(2, Number(getFlag("hands", "8")));
const G2_HANDS = Math.max(2, Number(getFlag("g2-hands", String(HANDS))));
const MS_PER_HAND = Math.max(1500, Number(getFlag("ms", "15000")));
const EVAL_MS = Math.max(1500, Number(getFlag("eval-ms", "5000")));
const THREADS = Math.max(1, Math.min(12, Number(getFlag("threads", "4"))));
const WORKERS = Math.max(1, Math.min(6, Number(getFlag("workers", String(Math.min(4, THREADS))))));
const HIDDEN = Math.max(64, Number(getFlag("hidden", "256")));
const EPOCHS = Math.max(1, Number(getFlag("epochs", "12")));
const LR = Number(getFlag("lr", "0.0015"));
const MAX_PER_DECK = Math.max(100, Number(getFlag("max-per-deck", "2500")));
const SEED = Number(getFlag("seed", "20261229"));
const G1_ONLY = hasFlag("g1-only");
const REPORT_OUT = path.resolve(ROOT, getFlag("out", path.join("data", "models", "universal-zeroshot-report.md")));
const JSON_OUT = getFlag("json-out", "") ? path.resolve(ROOT, getFlag("json-out", "")) : "";
const BASE_JSON = getFlag("base-json", "") ? path.resolve(ROOT, getFlag("base-json", "")) : "";
const EVAL_LABEL = getFlag("eval-label", "Universal v3");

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

const MODERN_META_IDS = ["branded-chaos", "sacred-beast", "yummy", "blitzclique", "unchained", "dracotail", "rikka", "mitsurugi"];
const GENERIC_SPELL_FUEL = 70368879;
const UNKNOWN_HT_POOL = [14558127, 97268402, 94145021, 59438930, 27204311, 23434538, 70088809, 70368879];
const OPP_GENERIC_EXTRA = [29301450, 93125329, 97204936, 97204936, 97204936, 97204936];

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

function simulateT1HtTrade(mainDeckIds, hSeed) {
  const { hand, rest } = drawShuffled(mainDeckIds, 6, hSeed);
  const rng = mulberry32(hSeed ^ 0x5f3759df);
  const avail = [...hand];
  let htSpent = 0, oppHtStripped = 0;
  const drawIdx = avail.findIndex((id) => T1_DRAW_HT_IDS.has(id) || id === 23434538);
  if (drawIdx >= 0 && rng() < 0.85) {
    const id = avail.splice(drawIdx, 1)[0];
    if (id === 23434538) {
      if (rng() < 0.55) htSpent += 2;
      else oppHtStripped += 1;
    } else {
      htSpent += rng() < 0.65 ? 1 : 0;
    }
  }
  const spendIdx = avail.findIndex((id) => T1_SPENDABLE_HT_IDS.has(id) && !T1_DRAW_HT_IDS.has(id));
  if (spendIdx >= 0 && rng() < 0.80) {
    avail.splice(spendIdx, 1);
    htSpent += 1;
  }
  const finalHand = avail.slice(0, 6);
  while (finalHand.length < 4 && rest.length > 0) finalHand.push(rest.shift());
  return { hand: finalHand, htSpent, oppHtStripped };
}

function ensureModel(modelPath, mode) {
  if (fs.existsSync(modelPath)) return;
  fs.mkdirSync(path.dirname(modelPath), { recursive: true });
  const out = execFileSync(TRAINER_EXE, ["init-universal", modelPath, String(HIDDEN), mode], { encoding: "utf8" });
  console.log(out.trim());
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

function resolveJsonlList(spec) {
  const out = [];
  for (const raw of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const abs = path.resolve(ROOT, raw);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
        if (ent.isFile() && ent.name.endsWith(".jsonl")) out.push(path.join(abs, ent.name));
      }
    } else if (fs.existsSync(abs)) {
      out.push(abs);
    }
  }
  return out;
}

function buildScenarioForSlot(slotIdx, htSpent, oppHtStripped, oppPool, presets, ocgCards, ocgScripts) {
  const rng = mulberry32(SEED + 70000 + slotIdx * 997);
  const buckets = oppPool.trainBuckets || {};
  const mp = presets[slotIdx % presets.length];
  let mzone = [], szone = [], gy = [], extra = [...OPP_GENERIC_EXTRA], needsFuel = 0, crippled = false;
  if (htSpent >= 2) {
    const bkts = ["mon_neg", "target_rem", "st_neg"];
    const arr = buckets[bkts[slotIdx % bkts.length]] || [];
    const pick = arr[Math.floor(rng() * arr.length)];
    if (pick && rng() < 0.60) mzone.push({ code: pick.id, def: false, overlays: [] });
  } else if (htSpent === 1) {
    if (rng() < 0.25) {
      crippled = true;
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
    const htTarget = (htSpent >= 2 || crippled || oppHtStripped > 0) ? 0 : (htSpent === 1 ? (rng() < 0.50 ? 1 : 0) : 1);
    while (wHand.length < Math.max(needsFuel, htTarget)) {
      const ht = UNKNOWN_HT_POOL[Math.floor(rng() * UNKNOWN_HT_POOL.length)];
      wHand.push(ht); allOppIds.add(ht);
    }
    return { mzone, szone, gy, extra, hand: wHand, defenderPatience: pat };
  });
  return { label: mp.id, worldOppBoards: worlds, oppProfiles: buildOppProfilesMap([...allOppIds], ocgCards, ocgScripts) };
}

async function runCollect() {
  if (DECKS.length === 0) throw new Error("--decks is required for collect mode");
  ensureModel(G1_MODEL, "g1");
  if (!G1_ONLY) ensureModel(G2_MODEL, "g2");

  const ocgCardsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8"));
  const ocgCards = ocgCardsRaw.cards || ocgCardsRaw;
  const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8"));
  const oppPool = fs.existsSync(POOL_PATH)
    ? JSON.parse(fs.readFileSync(POOL_PATH, "utf8"))
    : buildUniversalOpponentPool(ocgCards, ocgScripts);
  const allPresets = Object.values(getMetaBoardPresets());
  const modernPresets = allPresets.filter((p) => MODERN_META_IDS.includes(p.id));
  const usePresets = modernPresets.length > 0 ? modernPresets : allPresets;

  fs.mkdirSync(path.dirname(OUT_G1), { recursive: true });
  fs.mkdirSync(path.dirname(OUT_G2), { recursive: true });
  const g1Lines = [];
  const g2Lines = [];

  const g1Pool = new G1WorkerPool({ exePath: G1_EXE, rootDir: ROOT, threads: THREADS, workers: WORKERS, fuwalosTax: 0.85 });
  const g2Pool = G1_ONLY ? null : new G2WorkerPool({ exePath: G2_EXE, rootDir: ROOT, threads: THREADS, workers: WORKERS });

  try {
    for (let di = 0; di < DECKS.length; di++) {
      const slug = DECKS[di];
      const deckObj = loadDeckObj(slug);
      const mainIds = [], extraIds = [];
      for (const c of deckObj.mainDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) mainIds.push(Number(c.id));
      for (const c of deckObj.extraDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) extraIds.push(Number(c.id));
      const { deckProfile } = buildMergedSolverProfile(mainIds, extraIds, ocgCards, ocgScripts);
      const allIds = new Set([...mainIds, ...extraIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
      const cardsSubset = {}, scriptsSubset = {};
      for (const id of allIds) {
        if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
        if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
      }

      const dSeedBase = SEED + di * 100000;
      const g1Req = { mainDeck: mainIds, extraDeck: extraIds, azModelPath: G1_MODEL, cardsSubset, scriptsSubset, deckProfile, allowTopdeckDraws: false };
      const g1Tasks = [];
      for (let i = 0; i < HANDS; i++) {
        const hsP = dSeedBase + 1000 + i * 131;
        const { hand: hP } = drawShuffled(mainIds, 5, hsP);
        g1Tasks.push({ reqBase: g1Req, handIds: hP, worldHandtraps: [[], [], [], []], maxMs: MS_PER_HAND, seed: hsP, deckSeeds: [hsP + 1, hsP + 2, hsP + 3, hsP + 4], exportSamples: true });

        const hsH = dSeedBase + 20000 + i * 151;
        const { hand: hH } = drawShuffled(mainIds, 5, hsH);
        const wHts = G1_BLIND_MIXES[i % G1_BLIND_MIXES.length];
        g1Tasks.push({ reqBase: g1Req, handIds: hH, worldHandtraps: wHts, maxMs: MS_PER_HAND, seed: hsH, deckSeeds: [hsH + 1, hsH + 2, hsH + 3, hsH + 4], exportSamples: true });
      }
      console.log(`[collect] ${slug}: solving ${g1Tasks.length} G1 tasks @ ${MS_PER_HAND}ms...`);
      const g1Snaps = await g1Pool.solveBatch(g1Tasks);
      let g1Cnt = 0;
      for (const snap of g1Snaps) {
        for (const s of snap?.azSamples || []) {
          g1Lines.push(JSON.stringify({ ...s, deck: slug }));
          g1Cnt++;
        }
      }

      let g2Cnt = 0;
      if (!G1_ONLY && g2Pool) {
        const g2Req = { mainDeck: mainIds, extraDeck: extraIds, deckProfile, azModelPath: G2_MODEL };
        const g2Tasks = [];
        for (let i = 0; i < G2_HANDS; i++) {
          const hs = dSeedBase + 40000 + i * 173;
          const { hand, htSpent, oppHtStripped } = simulateT1HtTrade(mainIds, hs);
          const scen = buildScenarioForSlot(i + di * 17, htSpent, oppHtStripped, oppPool, usePresets, ocgCards, ocgScripts);
          g2Tasks.push({ reqBase: g2Req, handIds: hand, scenario: scen, maxMs: MS_PER_HAND, deckSeeds: [hs + 11, hs + 12, hs + 13, hs + 14], exportSamples: true, seed: hs });
        }
        console.log(`[collect] ${slug}: solving ${g2Tasks.length} G2 tasks @ ${MS_PER_HAND}ms...`);
        const g2Snaps = await g2Pool.solveBatch(g2Tasks);
        for (const snap of g2Snaps) {
          for (const s of snap?.azSamples || []) {
            g2Lines.push(JSON.stringify({ ...s, deck: slug }));
            g2Cnt++;
          }
        }
      }
      console.log(`[collect] ${slug}: collected G1=${g1Cnt} G2=${g2Cnt} samples`);
    }
  } finally {
    g1Pool.close();
    if (g2Pool) g2Pool.close();
  }

  fs.writeFileSync(OUT_G1, g1Lines.join("\n") + (g1Lines.length ? "\n" : ""), "utf8");
  if (!G1_ONLY) fs.writeFileSync(OUT_G2, g2Lines.join("\n") + (g2Lines.length ? "\n" : ""), "utf8");
  console.log(`[collect] DONE -> G1=${g1Lines.length} (${OUT_G1}) | G2=${g2Lines.length} (${OUT_G2})`);
}

function buildStratifiedJsonl(filePaths, outPath, maxPerDeck, rngSeed) {
  const byDeck = new Map();
  let totalRaw = 0;
  for (const fp of filePaths) {
    if (!fs.existsSync(fp)) continue;
    const content = fs.readFileSync(fp, "utf8");
    for (const line of content.split(/\r?\n/)) {
      if (!line.trim()) continue;
      totalRaw++;
      let deck = "unknown";
      try {
        const obj = JSON.parse(line);
        if (obj.deck) deck = String(obj.deck);
      } catch {
        continue;
      }
      if (!byDeck.has(deck)) byDeck.set(deck, []);
      byDeck.get(deck).push(line);
    }
  }
  const rng = mulberry32(rngSeed);
  const sizes = [...byDeck.values()].map((a) => a.length).filter((n) => n > 0);
  const rawTarget = sizes.length > 0 ? Math.min(maxPerDeck, Math.max(...sizes)) : maxPerDeck;
  const selected = [];
  const counts = {};
  for (const [deck, arr] of byDeck.entries()) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    const desired = Math.min(maxPerDeck, Math.min(rawTarget, Math.floor(arr.length * 2.5)));
    let take;
    if (desired <= arr.length) {
      take = arr.slice(0, desired);
    } else {
      take = [...arr];
      while (take.length < desired) {
        take.push(arr[Math.floor(rng() * arr.length)]);
      }
    }
    counts[deck] = `${take.length}/${arr.length}`;
    for (const l of take) selected.push(l);
  }
  for (let i = selected.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [selected[i], selected[j]] = [selected[j], selected[i]];
  }
  fs.writeFileSync(outPath, selected.join("\n") + (selected.length ? "\n" : ""), "utf8");
  return { totalRaw, kept: selected.length, counts };
}

function runTrain() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "uni-train-"));
  try {
    ensureModel(G1_MODEL, "g1");
    const g1Files = resolveJsonlList(SAMPLES_G1);
    if (g1Files.length > 0) {
      const balG1 = path.join(tmpDir, "bal-g1.jsonl");
      const info = buildStratifiedJsonl(g1Files, balG1, MAX_PER_DECK, SEED + 1);
      console.log(`[train] G1 stratified: ${info.kept}/${info.totalRaw} samples | per-deck=${JSON.stringify(info.counts)}`);
      if (info.kept > 0) {
        const out = execFileSync(TRAINER_EXE, ["train", G1_MODEL, balG1, String(EPOCHS), String(LR)], { encoding: "utf8" });
        console.log(`[train] G1: ${out.trim()}`);
      }
    } else {
      console.log(`[train] WARN: no G1 JSONL files found for "${SAMPLES_G1}"`);
    }

    if (!G1_ONLY) {
      ensureModel(G2_MODEL, "g2");
      const g2Files = resolveJsonlList(SAMPLES_G2);
      if (g2Files.length > 0) {
        const balG2 = path.join(tmpDir, "bal-g2.jsonl");
        const info = buildStratifiedJsonl(g2Files, balG2, MAX_PER_DECK, SEED + 2);
        console.log(`[train] G2 stratified: ${info.kept}/${info.totalRaw} samples | per-deck=${JSON.stringify(info.counts)}`);
        if (info.kept > 0) {
          const out = execFileSync(TRAINER_EXE, ["train", G2_MODEL, balG2, String(EPOCHS), String(LR)], { encoding: "utf8" });
          console.log(`[train] G2: ${out.trim()}`);
        }
      } else {
        console.log(`[train] WARN: no G2 JSONL files found for "${SAMPLES_G2}"`);
      }
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

function pairedStats(aArr, bArr) {
  const n = Math.min(aArr.length, bArr.length);
  if (n === 0) return { d: 0, t: 0 };
  const diffs = [];
  for (let i = 0; i < n; i++) diffs.push(aArr[i] - bArr[i]);
  const mean = diffs.reduce((s, x) => s + x, 0) / n;
  if (n < 2) return { d: mean, t: 0 };
  const v = diffs.reduce((s, x) => s + (x - mean) * (x - mean), 0) / (n - 1);
  const se = Math.sqrt(v / n);
  return { d: mean, t: se > 1e-6 ? mean / se : 0 };
}

function runEvalZeroShot() {
  if (HOLDOUT_DECKS.length === 0) throw new Error("--holdout-decks is required for eval-zeroshot mode");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "uni-zs-"));
  const baseJson = BASE_JSON || path.join(tmpDir, "base.json");
  const baseMd = path.join(tmpDir, "base.md");
  const zsJson = path.join(tmpDir, "zs.json");
  const zsMd = path.join(tmpDir, "zs.md");

  try {
    const commonArgs = [
      path.join(ROOT, "scripts", "benchmark-vs-meta.mjs"),
      "--decks", HOLDOUT_DECKS.join(","),
      "--seed", String(SEED),
      "--hands", String(HANDS),
      "--ms", String(EVAL_MS),
      "--warmup-gens", "0",
      "--threads", String(THREADS),
      "--workers", String(WORKERS),
    ];
    if (G1_ONLY) commonArgs.push("--g1-only");

    if (BASE_JSON && fs.existsSync(BASE_JSON)) {
      console.log(`[eval-zeroshot] Reusing cached Uniform MCTS baseline: ${BASE_JSON}`);
    } else {
      fs.mkdirSync(path.dirname(baseJson), { recursive: true });
      console.log(`[eval-zeroshot] Running Uniform MCTS baseline (${HOLDOUT_DECKS.join(", ")})...`);
      const rBase = spawnSync(process.execPath, [...commonArgs, "--out", baseMd, "--json-out", baseJson], { cwd: ROOT, stdio: "inherit" });
      if (rBase.status !== 0) process.exit(rBase.status || 1);
    }

    console.log(`[eval-zeroshot] Running ${EVAL_LABEL} (${HOLDOUT_DECKS.join(", ")})...`);
    const zsArgs = [...commonArgs, "--az-g1", G1_MODEL, "--out", zsMd, "--json-out", zsJson];
    if (!G1_ONLY) zsArgs.push("--az-g2", G2_MODEL);
    const rZs = spawnSync(process.execPath, zsArgs, { cwd: ROOT, stdio: "inherit" });
    if (rZs.status !== 0) process.exit(rZs.status || 1);

    const bData = JSON.parse(fs.readFileSync(baseJson, "utf8"));
    const zData = JSON.parse(fs.readFileSync(zsJson, "utf8"));
    const bMap = new Map((bData.results || []).map((r) => [r.id, r]));
    const zMap = new Map((zData.results || []).map((r) => [r.id, r]));

    const lines = [
      `# Phase 4 Zero-Shot Transfer Proof (${EVAL_LABEL} vs Uniform MCTS)`,
      "",
      `- **Holdout (Unseen) Decks:** ${HOLDOUT_DECKS.join(", ")}`,
      `- **CRN Seed:** \`${SEED}\` | **Hands/deck:** ${HANDS} | **Budget:** ${EVAL_MS}ms/hand`,
      `- **G1 Model:** \`${path.basename(G1_MODEL)}\` | **G2 Model:** \`${G1_ONLY ? "(skipped)" : path.basename(G2_MODEL)}\``,
      "",
      `| Unseen Deck | Uniform EV | ${EVAL_LABEL} EV | Δ Match EV (t) | Δ G1 Pure (t) | Δ G1 Blind HT (t) | Δ G2 Meta (t) |`,
      "| :--- | :---: | :---: | :---: | :---: | :---: | :---: |",
    ];
    let sumDelta = 0, cnt = 0;
    const deckSummaries = [];
    const sign = (x) => (Number(x) >= 0 ? `+${Number(x).toFixed(2)}` : `${Number(x).toFixed(2)}`);
    for (const id of HOLDOUT_DECKS) {
      const b = bMap.get(id), z = zMap.get(id);
      if (!b || !z) continue;
      const pMatch = pairedStats(z.perHandMatch || [], b.perHandMatch || []);
      const pPure = pairedStats(z.g1PureScores || [], b.g1PureScores || []);
      const pHt = pairedStats(z.g1HtScores || [], b.g1HtScores || []);
      const pG2 = G1_ONLY ? { d: 0, t: 0 } : pairedStats(z.g2Evs || [], b.g2Evs || []);
      const bG2 = Number(b.g2AvgEv ?? b.g2Ev ?? 0);
      const zG2 = Number(z.g2AvgEv ?? z.g2Ev ?? 0);
      const dG2 = zG2 - bG2;
      lines.push(`| ${id} | ${b.matchEv.toFixed(2)} | ${z.matchEv.toFixed(2)} | **${sign(pMatch.d)}** (${pMatch.t.toFixed(2)}) | ${sign(pPure.d)} (${pPure.t.toFixed(2)}) | ${sign(pHt.d)} (${pHt.t.toFixed(2)}) | ${G1_ONLY ? "n/a" : `${sign(dG2)} (${pG2.t.toFixed(2)})`} |`);
      sumDelta += pMatch.d;
      cnt++;
      deckSummaries.push({
        id,
        uniformEv: b.matchEv,
        modelEv: z.matchEv,
        deltaMatch: Number(pMatch.d.toFixed(3)),
        tMatch: Number(pMatch.t.toFixed(3)),
        deltaPure: Number(pPure.d.toFixed(3)),
        deltaHt: Number(pHt.d.toFixed(3)),
        uniformG2: bG2,
        modelG2: zG2,
        deltaG2: Number(dG2.toFixed(3)),
        tG2: Number(pG2.t.toFixed(3)),
      });
    }
    const avgDelta = cnt > 0 ? sumDelta / cnt : 0;
    lines.push("");
    lines.push(`**Mean Zero-Shot Transfer Δ across ${cnt} unseen decks:** ${avgDelta >= 0 ? "+" : ""}${avgDelta.toFixed(2)} Match EV`);
    fs.mkdirSync(path.dirname(REPORT_OUT), { recursive: true });
    fs.writeFileSync(REPORT_OUT, lines.join("\n") + "\n", "utf8");
    if (JSON_OUT) {
      fs.mkdirSync(path.dirname(JSON_OUT), { recursive: true });
      fs.writeFileSync(JSON_OUT, JSON.stringify({
        label: EVAL_LABEL,
        seed: SEED,
        hands: HANDS,
        evalMs: EVAL_MS,
        g1Model: path.basename(G1_MODEL),
        g2Model: path.basename(G2_MODEL),
        meanDelta: Number(avgDelta.toFixed(3)),
        decks: deckSummaries,
      }, null, 2) + "\n", "utf8");
    }
    console.log("\n" + lines.join("\n"));
    console.log(`\nReport saved: ${REPORT_OUT}`);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

function runPromoteGate() {
  const gen1JsonPath = path.resolve(ROOT, getFlag("gen1-json", ""));
  const gen2JsonPath = path.resolve(ROOT, getFlag("gen2-json", ""));
  const gen1G1 = path.resolve(ROOT, getFlag("gen1-g1", ""));
  const gen1G2 = path.resolve(ROOT, getFlag("gen1-g2", ""));
  const gen2G1 = path.resolve(ROOT, getFlag("gen2-g1", ""));
  const gen2G2 = path.resolve(ROOT, getFlag("gen2-g2", ""));
  const outG1 = path.resolve(ROOT, getFlag("out-g1", path.join("data", "models", "universal-az-g1.best.json")));
  const outG2 = path.resolve(ROOT, getFlag("out-g2", path.join("data", "models", "universal-az-g2.best.json")));
  const outReport = path.resolve(ROOT, getFlag("out-report", path.join("data", "models", "universal-deep-report.md")));
  const cand1Label = getFlag("cand1-label", "Gen-1 (45s Deep Teacher)");
  const cand2Label = getFlag("cand2-label", "Gen-2 (Guided Self-Play)");
  const speedDecks = getFlag("speed-deck", "").split(",").map((s) => s.trim()).filter(Boolean);

  const g1Data = JSON.parse(fs.readFileSync(gen1JsonPath, "utf8"));
  const g2Data = JSON.parse(fs.readFileSync(gen2JsonPath, "utf8"));
  const gen2Wins = Number(g2Data.meanDelta) > Number(g1Data.meanDelta);
  const champLabel = gen2Wins ? cand2Label : cand1Label;
  const champG1 = gen2Wins ? gen2G1 : gen1G1;
  const champG2 = gen2Wins ? gen2G2 : gen1G2;
  fs.mkdirSync(path.dirname(outG1), { recursive: true });
  fs.copyFileSync(champG1, outG1);
  fs.copyFileSync(champG2, outG2);

  const g1Map = new Map((g1Data.decks || []).map((d) => [d.id, d]));
  const g2Map = new Map((g2Data.decks || []).map((d) => [d.id, d]));
  const ids = [...new Set([...g1Map.keys(), ...g2Map.keys()])];
  const sign = (x) => (Number(x) >= 0 ? `+${Number(x).toFixed(2)}` : `${Number(x).toFixed(2)}`);
  const lines = [
    "# Phase 4A Universal Backbone v3 — Promotion Gate Report",
    "",
    `- **Promoted Champion:** **${champLabel}** -> \`${path.basename(outG1)}\` / \`${path.basename(outG2)}\``,
    `- **${cand1Label} Mean Δ vs Uniform (5s):** **${sign(g1Data.meanDelta)} Match EV**`,
    `- **${cand2Label} Mean Δ vs Uniform (5s):** **${sign(g2Data.meanDelta)} Match EV**`,
    `- **Unseen Holdout Set (${ids.length} decks):** ${ids.join(", ")}`,
    "",
    `| Unseen Deck | Uniform (5s) | ${cand1Label} (5s) | Δ (t) | ${cand2Label} (5s) | Δ (t) | Cand2 vs Cand1 G2 |`,
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];
  for (const id of ids) {
    const a = g1Map.get(id), b = g2Map.get(id);
    if (!a || !b) continue;
    lines.push(`| ${id} | ${a.uniformEv.toFixed(2)} | ${a.modelEv.toFixed(2)} | ${sign(a.deltaMatch)} (${a.tMatch.toFixed(2)}) | ${b.modelEv.toFixed(2)} | **${sign(b.deltaMatch)}** (${b.tMatch.toFixed(2)}) | ${b.modelG2.toFixed(2)} vs ${a.modelG2.toFixed(2)} |`);
  }

  if (speedDecks.length > 0) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "uni-spd-"));
    try {
      const sBaseJson = path.join(tmpDir, "u15.json");
      const sChampJson = path.join(tmpDir, "c5.json");
      console.log(`[promote-gate] Speed-equivalence probe on unseen ${speedDecks.join(", ")}: Champion 5s vs Uniform 15s (${HANDS}h)...`);
      spawnSync(process.execPath, [
        path.join(ROOT, "scripts", "benchmark-vs-meta.mjs"),
        "--decks", speedDecks.join(","), "--seed", String(SEED), "--hands", String(HANDS),
        "--ms", "15000", "--warmup-gens", "0", "--threads", String(THREADS), "--workers", String(WORKERS),
        "--out", path.join(tmpDir, "u15.md"), "--json-out", sBaseJson,
      ], { cwd: ROOT, stdio: "inherit" });
      spawnSync(process.execPath, [
        path.join(ROOT, "scripts", "benchmark-vs-meta.mjs"),
        "--decks", speedDecks.join(","), "--seed", String(SEED), "--hands", String(HANDS),
        "--ms", "5000", "--az-g1", outG1, "--az-g2", outG2,
        "--warmup-gens", "0", "--threads", String(THREADS), "--workers", String(WORKERS),
        "--out", path.join(tmpDir, "c5.md"), "--json-out", sChampJson,
      ], { cwd: ROOT, stdio: "inherit" });
      if (fs.existsSync(sBaseJson) && fs.existsSync(sChampJson)) {
        const uMap = new Map((JSON.parse(fs.readFileSync(sBaseJson, "utf8")).results || []).map((r) => [r.id, r]));
        const cMap = new Map((JSON.parse(fs.readFileSync(sChampJson, "utf8")).results || []).map((r) => [r.id, r]));
        lines.push("");
        lines.push(`## Speed-Equivalence Probe (Unseen Decks, ${HANDS} CRN hands, \`seed=${SEED}\`)`);
        lines.push("| Unseen Deck | Uniform 15s EV | Champ 5s EV | Δ 5s vs 15s (t) | G1P (15s→5s) | G1HT (15s→5s) | G2 (15s→5s) |");
        lines.push("| :--- | :---: | :---: | :---: | :---: | :---: | :---: |");
        for (const sd of speedDecks) {
          const u = uMap.get(sd), c = cMap.get(sd);
          if (!u || !c) continue;
          const p = pairedStats(c.perHandMatch || [], u.perHandMatch || []);
          lines.push(`| ${sd} | ${u.matchEv.toFixed(2)} | ${c.matchEv.toFixed(2)} | **${sign(p.d)}** (${p.t.toFixed(2)}) | ${u.g1PureScore.toFixed(2)}→${c.g1PureScore.toFixed(2)} | ${u.g1HtScore.toFixed(2)}→${c.g1HtScore.toFixed(2)} | ${Number(u.g2AvgEv ?? 0).toFixed(2)}→${Number(c.g2AvgEv ?? 0).toFixed(2)} |`);
        }
      }
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }

  fs.mkdirSync(path.dirname(outReport), { recursive: true });
  fs.writeFileSync(outReport, lines.join("\n") + "\n", "utf8");
  console.log("\n" + lines.join("\n"));
  console.log(`\nPromotion gate report saved: ${outReport}`);
}

async function main() {
  if (MODE === "collect") await runCollect();
  else if (MODE === "train") runTrain();
  else if (MODE === "eval-zeroshot") runEvalZeroShot();
  else if (MODE === "promote-gate") runPromoteGate();
  else if (MODE === "full") {
    await runCollect();
    runTrain();
    if (HOLDOUT_DECKS.length > 0) runEvalZeroShot();
  } else {
    throw new Error(`Unknown mode: ${MODE}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
