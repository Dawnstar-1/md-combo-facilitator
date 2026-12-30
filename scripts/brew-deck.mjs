// Brew-Zero: Alternate Seed-Core-to-Full-Deck Evolutionary Pipeline
// Give it an immutable 4-10 card core -> discovers legal 40-60 card shells around it,
// runs a Strict Synergy Gate MCTS tournament (preventing meta engines from hijacking your core!),
// and co-evolves the AlphaZero pilot + decklist (engines, archetype ratios, Extra Deck, staples)
// using exact function-preserving vocab expansion (src/model-vocab-expander.mjs)!
//
// Usage:
//   node scripts/brew-deck.mjs --core "Witchcrafter Schmietta:3,Witchcrafter Creation:3,Witchcrafter Vice-Madame:1" --name wc-brew --threads 6
//   node scripts/brew-deck.mjs --core-ydk data/decks/my-core.ydk --name my-brew --size-range 40-50 --synergy-mode strict --graduate --threads 6

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildMergedSolverProfile, T1_SPENDABLE_HT_IDS, T1_DRAW_HT_IDS } from "../src/universal-deck-profiler.mjs";
import { getMetaBoardPresets } from "../src/going-second-engine.mjs";
import { buildUniversalOpponentPool, buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";
import { expandModelForNewCards } from "../src/model-vocab-expander.mjs";
import { loadBanlist, getCardLimit, validateDeckLegality } from "../src/md-banlist.mjs";
import {
  parseSeedCore,
  analyzeSeedCoreDna,
  discoverRelatedAndBridgeCards,
  getModularEnginePackages,
  getSynergisticExtraDeckPool,
  getDefaultStaplePool,
  assembleCandidateShells,
  drawShuffledInvariant,
  proposeEngineLevelMutations,
  getProtectedExtraNames,
  getTangibleTechCandidates,
  getMatchingMechanicBridges,
  buildCompressedDeck,
} from "../src/engine-catalog.mjs";
import { canDeckSummonExtraCard } from "../src/synergy-graph.mjs";
import {
  checkTargetClosure,
  isActiveEngineStarter,
  getRelevantStratumCardIds,
  evaluateSoftParetoAcceptance,
} from "../src/deck-invariants.mjs";
import { G1WorkerPool, G2WorkerPool } from "../src/solver-pool.mjs";
import { synthesizeGoalPackages } from "../src/goal-package-synthesizer.mjs";
import {
  DEFAULT_INDEX_PATH,
  loadEngineIndex,
  saveEngineIndex,
  updateEngineViability,
} from "../src/autonomous-engine-miner.mjs";
import {
  DEFAULT_KB_PATH,
  computeBanlistHash,
  extractDnaBuckets,
  loadBrewKnowledge,
  saveBrewKnowledge,
  recordBrewRunToKnowledge,
} from "../src/brew-knowledge.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DECKS_DIR = path.join(ROOT, "data", "decks");
const MODELS_DIR = path.join(ROOT, "data", "models");
fs.mkdirSync(DECKS_DIR, { recursive: true });
fs.mkdirSync(MODELS_DIR, { recursive: true });

const G1_EXE = fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_5.exe"))
  ? path.join(ROOT, "native", "ocg_live_solver_v4_5.exe")
  : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_4.exe"))
    ? path.join(ROOT, "native", "ocg_live_solver_v4_4.exe")
  : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_3.exe"))
    ? path.join(ROOT, "native", "ocg_live_solver_v4_3.exe")
    : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_2.exe"))
      ? path.join(ROOT, "native", "ocg_live_solver_v4_2.exe")
      : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_1.exe"))
        ? path.join(ROOT, "native", "ocg_live_solver_v4_1.exe")
        : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4.exe"))
          ? path.join(ROOT, "native", "ocg_live_solver_v4.exe")
          : path.join(ROOT, "native", "ocg_live_solver_v3.exe");
const G2_EXE = fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_3.exe"))
  ? path.join(ROOT, "native", "ocg_going_second_v3_3.exe")
  : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_2.exe"))
    ? path.join(ROOT, "native", "ocg_going_second_v3_2.exe")
    : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_1.exe"))
      ? path.join(ROOT, "native", "ocg_going_second_v3_1.exe")
      : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3.exe"))
        ? path.join(ROOT, "native", "ocg_going_second_v3.exe")
        : path.join(ROOT, "native", "ocg_going_second_v2.exe");
const TRAINER_EXE = path.join(ROOT, "native", "az_trainer.exe");

const args = process.argv.slice(2);
function getFlag(name, defVal = "") {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const CORE_ARG = getFlag("core", "").trim();
const CORE_YDK = getFlag("core-ydk", "").trim();
if (!CORE_ARG && !CORE_YDK) {
  console.error("Usage: node scripts/brew-deck.mjs --core \"Card A:3,Card B:2,...\" --name my-brew [--size-range 40-50] [--synergy-mode strict|soft|arch-first] [--fast] [--graduate]");
  process.exit(1);
}

const FAST = hasFlag("fast");
const BREW_NAME = getFlag("name", "custom-brew").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "custom-brew";
const SIZE_RANGE = getFlag("size-range", "").trim();
const [MIN_SIZE_RAW, MAX_SIZE_RAW] = SIZE_RANGE ? SIZE_RANGE.split("-").map((x) => Number(x)) : [NaN, NaN];
const MIN_SIZE = Math.max(40, Math.min(60, Number(getFlag("min-size", Number.isFinite(MIN_SIZE_RAW) ? String(MIN_SIZE_RAW) : "40"))));
const MAX_SIZE = Math.max(MIN_SIZE, Math.min(60, Number(getFlag("max-size", Number.isFinite(MAX_SIZE_RAW) ? String(MAX_SIZE_RAW) : "60"))));
const SYNERGY_MODE = getFlag("synergy-mode", "strict").toLowerCase(); // strict | soft | arch-first
const BANLIST_PATH = getFlag("banlist", "").trim();
const NO_BANLIST = hasFlag("no-banlist");
const MAX_SHELLS = Math.max(1, Number(getFlag("max-shells", FAST ? "3" : "8")));
const FAIR_ONLY = hasFlag("fair-only");
const FAIR_EVO_ROUNDS = Math.max(0, Number(getFlag("fair-evo-rounds", FAST ? "1" : "3")));
const ISLAND_ELITES = Math.max(1, Math.min(4, Number(getFlag("island-elites", FAST ? "2" : "4"))));
const BENCHMARK_META_ARG = getFlag("benchmark-meta", "").trim();
const COEVO_CYCLES = FAIR_ONLY ? 0 : Math.max(0, Number(getFlag("coevo-cycles", FAST ? "0" : "2")));
const HANDS = Math.max(2, Number(getFlag("hands", FAST ? "3" : "6")));
const MS_PER_HAND = Math.max(1500, Number(getFlag("ms", FAST ? "2000" : "4000")));
const TRAIN_GENS = Math.max(1, Number(getFlag("train-gens", FAST ? "1" : "2")));
const TRAIN_HANDS = Math.max(2, Number(getFlag("train-hands", FAST ? "3" : "6")));
const TRAIN_MS = Math.max(1500, Number(getFlag("train-ms", FAST ? "2000" : "5000")));
const TRAIN_LR = Number(getFlag("lr", "0.0004"));
const PLAYOFF_WARMUP_GENS = Math.max(0, Number(getFlag("playoff-warmup-gens", "0")));
const PLAYOFF_WARMUP_HANDS = Math.max(2, Number(getFlag("playoff-warmup-hands", "8")));
const PLAYOFF_WARMUP_MS = Math.max(1500, Number(getFlag("playoff-warmup-ms", "4000")));
const PLAYOFF_MS = Math.max(1500, Number(getFlag("playoff-ms", String(MS_PER_HAND))));
const USE_UNIVERSAL_BACKBONE = hasFlag("universal-backbone") || Boolean(getFlag("universal-g1", "")) || Boolean(getFlag("universal-g2", ""));
const DEFAULT_UNI_G1 = path.join(MODELS_DIR, "universal-az-g1.best.json");
const DEFAULT_UNI_G2 = path.join(MODELS_DIR, "universal-az-g2.best.json");
const UNIVERSAL_G1 = USE_UNIVERSAL_BACKBONE ? path.resolve(ROOT, getFlag("universal-g1", DEFAULT_UNI_G1)) : "";
const UNIVERSAL_G2 = USE_UNIVERSAL_BACKBONE ? path.resolve(ROOT, getFlag("universal-g2", DEFAULT_UNI_G2)) : "";
if (USE_UNIVERSAL_BACKBONE && (!fs.existsSync(UNIVERSAL_G1) || !fs.existsSync(UNIVERSAL_G2))) {
  console.error(`ERROR: --universal-backbone requested, but model files not found: ${UNIVERSAL_G1} / ${UNIVERSAL_G2}`);
  process.exit(1);
}
const GRADUATE = hasFlag("graduate");
const NO_KB = hasFlag("no-kb");
const RETEST_PRUNED = hasFlag("retest-pruned");
const RESUME = hasFlag("resume");
const SEED = Number(getFlag("seed", "20261220"));
const THREADS = Math.max(1, Number(getFlag("threads", String(Math.min(6, Math.max(3, os.cpus().length))))));
const WORKERS = Math.max(1, Math.min(6, Number(getFlag("workers", String(Math.min(6, Math.max(1, THREADS)))))));
const OPP_FEATURE_DIM = 40;

const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
const activeBanlist = loadBanlist({ lflistPath: BANLIST_PATH, ocgCards, disabled: NO_BANLIST });

let fuwalosTax = 0.85;
const calibPath = path.join(ROOT, "data", "meta-fuwalos-calibration.json");
if (fs.existsSync(calibPath)) {
  try { fuwalosTax = Number(JSON.parse(fs.readFileSync(calibPath, "utf8")).calibratedFuwalosDrawTax || 0.85); } catch {}
}

const POOL_PATH = path.join(ROOT, "data", "universal-opponent-pool.json");
const oppPool = fs.existsSync(POOL_PATH)
  ? JSON.parse(fs.readFileSync(POOL_PATH, "utf8"))
  : buildUniversalOpponentPool(ocgCards, ocgScripts);

const ALL_PRESETS = Object.values(getMetaBoardPresets());
const MODERN_IDS = ["branded-chaos", "sacred-beast", "yummy", "blitzclique", "unchained", "dracotail", "rikka", "mitsurugi"];
const MODERN_PRESETS = ALL_PRESETS.filter((p) => MODERN_IDS.includes(p.id));
const SYSTEM_IDS = [12580477, 55144522, 53129443, 83764718, 19613556, 70095154, 32909498, 89631139, 14558127, 10045474, 27204311, 94145021, 23434538, 42141493, 84192580, 59438930, 26932788, 70088809, 97204936, 93125329];
const IMPERM_ID = 10045474;
const GENERIC_SPELL_FUEL = 70368879;
const UNKNOWN_HT_POOL = [14558127, 97268402, 94145021, 59438930, 27204311, 23434538, 70088809, 70368879];
const OPP_GENERIC_EXTRA = [29301450, 93125329, 97204936, 97204936];

function makeSeededRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function cloneDeck(deckObj) {
  return {
    ...deckObj,
    packagesUsed: [...(deckObj.packagesUsed || [])],
    mainDeck: (deckObj.mainDeck || []).map((c) => ({ ...c })),
    extraDeck: (deckObj.extraDeck || []).map((c) => ({ ...c })),
  };
}

function expandDeckIds(deckObj) {
  const mainDeckIds = [], extraDeckIds = [];
  for (const c of deckObj.mainDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) mainDeckIds.push(c.id);
  for (const c of deckObj.extraDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) extraDeckIds.push(c.id);
  return { mainDeckIds, extraDeckIds };
}

function buildSlimDb(mainDeckIds, extraDeckIds, deckProfile) {
  const ids = new Set([...mainDeckIds, ...extraDeckIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
  const cardsSubset = {}, scriptsSubset = {};
  for (const id of ids) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }
  return { cardsSubset, scriptsSubset };
}

// Race-proof Going-1st & Going-2nd daemons
class G1Daemon {
  constructor() { this.proc = null; this.runId = 0; this.buf = ""; this.pending = null; this._spawn(); }
  _spawn() {
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) return;
    this.buf = "";
    const child = spawn(G1_EXE, [ROOT, "--daemon"], { windowsHide: true });
    this.proc = child;
    child.stdout.on("data", (chunk) => {
      if (this.proc !== child) return;
      this.buf += chunk.toString("utf8");
      let nl;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        try {
          const snap = JSON.parse(line);
          if (this.pending && snap.type === "snapshot" && snap.runId === this.pending.runId && snap.done) {
            const fn = this.pending.resolve; clearTimeout(this.pending.timer); this.pending = null; fn(snap);
          }
        } catch {}
      }
    });
    child.on("exit", () => {
      if (this.proc !== child) return;
      this.proc = null;
      if (this.pending) { const fn = this.pending.resolve; clearTimeout(this.pending.timer); this.pending = null; fn({ options: [], rollouts: 0, azSamples: [] }); }
    });
  }
  async solveHand(reqBase, handIds, worldHandtraps, maxMs, seed, deckSeeds, exportSamples = false) {
    this._spawn();
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return { options: [], rollouts: 0, azSamples: [] };
    const activeChild = this.proc;
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) { this.pending = null; this.close(); resolve({ options: [], rollouts: 0, azSamples: [] }); }
      }, maxMs + 12000);
      this.pending = { runId: myId, resolve, timer };
      const req = {
        ...reqBase, cmd: "solve", runId: myId, resetTT: true,
        hand: handIds, prefixResponsesBase64: [], committedMacroSteps: 0,
        oppHandtraps: [], worldHandtraps, maxDepth: 40, threads: THREADS, maxMs,
        streamCheckpointsMs: [maxMs], fuwalosDrawTax: fuwalosTax, allowTopdeckDraws: true,
        exportAzSamples: exportSamples, azCPuct: 1.65, seed, deckSeeds,
      };
      try { activeChild.stdin.write(JSON.stringify(req) + "\n"); }
      catch { clearTimeout(timer); if (this.pending?.runId === myId) this.pending = null; this.close(); resolve({ options: [], rollouts: 0, azSamples: [] }); }
    });
  }
  close() {
    const old = this.proc; this.proc = null;
    if (old) { try { old.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n"); } catch {} try { old.kill(); } catch {} }
  }
}

class G2Daemon {
  constructor() { this.proc = null; this.runId = 0; this.buf = ""; this.pending = null; this.readyP = null; this._spawn(); }
  _spawn() {
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) return;
    this.buf = "";
    let rr;
    const child = spawn(G2_EXE, [ROOT, "--daemon"], { windowsHide: true });
    this.proc = child;
    this.readyP = new Promise((r) => { rr = r; });
    child.stdout.on("data", (chunk) => {
      if (this.proc !== child) return;
      this.buf += chunk.toString("utf8");
      let nl;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        try {
          const o = JSON.parse(line);
          if (o.type === "ready" && rr) { rr(); rr = null; }
          else if (this.pending && o.type === "g2_snapshot" && o.done) {
            const fn = this.pending.resolve; clearTimeout(this.pending.timer); this.pending = null; fn(o);
          }
        } catch {}
      }
    });
    child.on("exit", () => {
      if (this.proc !== child) return;
      this.proc = null;
      if (rr) { rr(); rr = null; }
      if (this.pending) { const fn = this.pending.resolve; clearTimeout(this.pending.timer); this.pending = null; fn({ evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0, azSamples: [] }); }
    });
  }
  async solve(reqBase, handIds, scenario, maxMs, deckSeeds, exportSamples = false, seed = 0) {
    this._spawn();
    await this.readyP;
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return { evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0, azSamples: [] };
    const activeChild = this.proc;
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) { this.pending = null; this.close(); resolve({ evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0, azSamples: [] }); }
      }, maxMs + 15000);
      this.pending = { runId: myId, resolve, timer };
      const req = {
        ...reqBase, runId: myId, hand: handIds,
        worldOppBoards: scenario.worldOppBoards, oppProfiles: scenario.oppProfiles,
        deckSeeds, maxMs, threads: THREADS, azCPuct: 1.65, exportAzSamples: exportSamples,
        ...(seed ? { seed } : {}),
      };
      try { activeChild.stdin.write(JSON.stringify(req) + "\n"); }
      catch { clearTimeout(timer); if (this.pending?.runId === myId) this.pending = null; this.close(); resolve({ evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0, azSamples: [] }); }
    });
  }
  close() {
    const old = this.proc; this.proc = null;
    if (old) { try { old.stdin.write(JSON.stringify({ cmd: "quit" }) + "\n"); } catch {} try { old.kill(); } catch {} }
  }
}

function drawShuffled(mainDeckIds, count, seed) {
  return drawShuffledInvariant(mainDeckIds, count, seed);
}

function simulateT1HtTrade(mainDeckIds, seed) {
  const MAXX_C_ID = 23434538;
  const { hand: raw6, rest, rng } = drawShuffled(mainDeckIds, 6, seed);
  const htRng = makeSeededRng((seed ^ 0x51a7b3c9) >>> 0);
  const opening5 = raw6.slice(0, 5);
  const t2Draw = raw6[5];
  const spentHtIds = [];
  const consumedIdx = new Set();
  let htSpent = 0;
  let extraDraws = 0;
  let oppHtStripped = false;

  // 1. Prioritize Maxx "C" FIRST (lingering draw HT: NEVER skipped by htSpent cap!)
  for (let i = 0; i < opening5.length; i++) {
    const cid = opening5[i];
    if (cid !== MAXX_C_ID || consumedIdx.has(i)) continue;
    consumedIdx.add(i);
    spentHtIds.push(cid);
    const r = htRng();
    if (r < 0.33) {
      // Negated by opp Ash/Crossout: trades 1-for-1 and strips 1 opp HT!
      oppHtStripped = true;
    } else if (r < 0.765) {
      // ~65% of resolves: opp passes on crippled board + 1-2 draws
      htSpent = Math.max(htSpent, 2);
      extraDraws = Math.max(extraDraws, htRng() < 0.65 ? 1 : 2);
    } else {
      // ~35% of resolves: opp plays into Maxx "C" -> 4-5 extra draws!
      htSpent = Math.max(htSpent, 1);
      extraDraws = Math.max(extraDraws, htRng() < 0.55 ? 4 : 5);
    }
    break;
  }

  // 2. Then Mulcharmys (T1_DRAW_HT_IDS excluding Maxx "C")
  for (let i = 0; i < opening5.length; i++) {
    if (htSpent >= 2 || consumedIdx.has(i)) continue;
    const cid = opening5[i];
    if (!T1_DRAW_HT_IDS.has(cid) || cid === MAXX_C_ID) continue;
    consumedIdx.add(i);
    spentHtIds.push(cid);
    const r = htRng();
    if (r < 0.33) {
      // Negated by opp Ash/Crossout -> strips 1 opp HT!
      oppHtStripped = true;
    } else if (r < 0.63) {
      // ~45% of resolves: opp stops on crippled board + 1 draw
      htSpent = Math.max(htSpent, 2);
      extraDraws = Math.max(extraDraws, 1);
    } else {
      // ~55% of resolves: opp plays through -> 2-3 draws
      htSpent = Math.max(htSpent, 1);
      extraDraws = Math.max(extraDraws, htRng() < 0.55 ? 2 : 3);
    }
  }

  // 3. Remaining 1-for-1 handtraps (non-Imperm first, then Imperm at 60%) up to htSpent < 2
  const kept = [];
  for (let i = 0; i < opening5.length; i++) {
    if (consumedIdx.has(i)) continue;
    const cid = opening5[i];
    if (htSpent < 2 && T1_SPENDABLE_HT_IDS.has(cid) && !T1_DRAW_HT_IDS.has(cid) && cid !== IMPERM_ID) {
      htSpent++; spentHtIds.push(cid); continue;
    }
    if (htSpent < 2 && cid === IMPERM_ID && rng() < 0.60) {
      htSpent++; spentHtIds.push(cid); continue;
    }
    kept.push(cid);
  }
  kept.push(t2Draw);
  for (let i = 0; i < extraDraws && i < rest.length; i++) kept.push(rest[i]);
  return { hand: kept, htSpent, spentHtIds, oppHtStripped };
}

function buildScenarioForSlot(slotIdx, htSpent, oppHtStripped = false) {
  const rng = makeSeededRng(SEED + 70000 + slotIdx * 997);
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
      // Turn-1 HT hit a fatal chokepoint -> opponent forced to pass on weak/empty board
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
    gy = [...(mp.gy || [])]; extra = [...(mp.extra || []), ...OPP_GENERIC_EXTRA]; needsFuel = 1;
  }
  const allOppIds = new Set([...gy, ...extra]);
  for (const m of mzone) { allOppIds.add(m.code); for (const ov of m.overlays || []) allOppIds.add(ov); for (const eq of m.equips || []) allOppIds.add(eq); }
  for (const s of szone) allOppIds.add(s.code);
  const worlds = [0, 1, 2, 3].map((pat) => {
    const wHand = needsFuel > 0 ? [GENERIC_SPELL_FUEL] : [];
    const htTarget = (htSpent >= 2 || crippledByOneHt || oppHtStripped) ? 0 : (htSpent === 1 ? (rng() < 0.50 ? 1 : 0) : 1);
    while (wHand.length < Math.max(needsFuel, htTarget)) {
      const ht = UNKNOWN_HT_POOL[Math.floor(rng() * UNKNOWN_HT_POOL.length)];
      wHand.push(ht); allOppIds.add(ht);
    }
    return { mzone, szone, gy, extra, hand: wHand, defenderPatience: pat };
  });
  return { label: mp.id, worldOppBoards: worlds, oppProfiles: buildOppProfilesMap([...allOppIds], ocgCards, ocgScripts) };
}

const G1_BLIND_MIXES = [
  [[], [{ ht: "ash", step: 0 }], [{ ht: "fuwalos", step: 0 }], [{ ht: "fydraulis", step: 0 }]],
  [[], [{ ht: "ash", step: 1 }], [{ ht: "fuwalos_mp", step: 0 }], [{ ht: "maxx_c", step: 0 }]],
  [[], [{ ht: "ash", step: 0 }], [{ ht: "ash", step: 0 }, { ht: "imperm", step: 1 }], [{ ht: "fuwalos", step: 0 }]],
  [[], [{ ht: "droll", step: 0 }], [{ ht: "fydraulis", step: 1 }], [{ ht: "maxx_c_mp", step: 0 }]],
  [[], [{ ht: "imperm", step: 0 }], [{ ht: "nibiru", step: 0 }], [{ ht: "fuwalos_mp", step: 0 }]],
  [[{ ht: "fuwalos", step: 0 }], [{ ht: "maxx_c", step: 0 }], [{ ht: "fuwalos_mp", step: 0 }], [{ ht: "fuwalos", step: 0 }, { ht: "ash", step: 0 }]],
];

function didPlayCoreCard(steps, summaryStr, coreNamesLower, coreAllNamesLower) {
  const joinedSteps = (steps || []).map((s) => {
    if (typeof s === "string") return s;
    return `${s.actionType || ""} ${s.cardName || ""} ${s.label || ""}`;
  }).join(" | ").toLowerCase();
  const sumLow = String(summaryStr || "").toLowerCase();
  // Active play check: core card appeared in an actual action step (not pure passive discard) or endboard summary
  for (const s of steps || []) {
    const txt = (typeof s === "string" ? s : `${s.actionType || ""} ${s.cardName || ""} ${s.label || ""}`).toLowerCase();
    if (/^discard\b/.test(txt)) continue;
    for (const nm of coreAllNamesLower) {
      if (nm && txt.includes(nm)) return true;
    }
  }
  for (const nm of coreAllNamesLower) {
    if (nm && (joinedSteps.includes(nm) || sumLow.includes(nm))) return true;
  }
  return false;
}

function computeSynergyAdjustedScore(matchEv, coreReachedRate, coreActiveUsageRate, coreSynergyLift, reachedN = 0, unreachedN = 0, hasForeignEngine = true) {
  if (SYNERGY_MODE === "soft") return { synergyEv: matchEv, penalty: 0, bonus: 0 };
  let penalty = 0;
  let bonus = 0;
  const liftReliable = reachedN >= 3 && unreachedN >= 3;
  if (SYNERGY_MODE === "strict") {
    // Fair to legitimate 50-60 card inter-bridged decks! Measures actual core participation & lift rather than raw deck size.
    // Only apply the negative-coreLift "parasite" penalty when a foreign engine package is actually installed;
    // pure shells cannot hijack their own core with a foreign engine.
    if (coreActiveUsageRate < 0.60) penalty += 25 * (0.60 - coreActiveUsageRate);
    if (coreReachedRate < 0.45) penalty += 25 * (0.45 - coreReachedRate);
    if (hasForeignEngine && liftReliable && coreSynergyLift < -3.0 && !(coreReachedRate >= 0.55 && coreActiveUsageRate >= 0.65)) {
      penalty += Math.min(12.0, 1.5 * Math.abs(coreSynergyLift + 3.0));
    }
    if (coreActiveUsageRate >= 0.70 && coreReachedRate >= 0.55) {
      if (liftReliable && coreSynergyLift >= 0) bonus += Math.min(4.0, 1.5 + coreSynergyLift * 0.15);
      else if (!liftReliable) bonus += 1.5;
    }
  } else if (SYNERGY_MODE === "arch-first") {
    if (coreActiveUsageRate < 0.50) penalty += 12 * (0.50 - coreActiveUsageRate);
    if (coreActiveUsageRate >= 0.70) bonus += 1.0;
  }
  return {
    synergyEv: +(matchEv - penalty + bonus).toFixed(2),
    penalty: +penalty.toFixed(2),
    bonus: +bonus.toFixed(2),
  };
}

const _modelFeatureVersionCache = new Map();
function isUniversalV3Model(modelPath) {
  if (!modelPath || !fs.existsSync(modelPath)) return false;
  if (_modelFeatureVersionCache.has(modelPath)) return _modelFeatureVersionCache.get(modelPath);
  let isV3 = false;
  try {
    const raw = JSON.parse(fs.readFileSync(modelPath, "utf8"));
    isV3 = Number(raw.featureVersion || 1) >= 3;
  } catch {}
  _modelFeatureVersionCache.set(modelPath, isV3);
  return isV3;
}

function prepareExpandedModelPair(deckObj, g1Path, g2Path) {
  if (!g1Path && !g2Path) return { g1Path: "", g2Path: "", g1Obj: null, g2Obj: null, added: [], cleanup: () => {} };
  const allNames = [...new Set([...(deckObj.mainDeck || []).map((c) => c.name), ...(deckObj.extraDeck || []).map((c) => c.name)])];
  const tmpFiles = [];
  const expandSlot = (srcPath, tag) => {
    if (!srcPath || !fs.existsSync(srcPath)) return { path: "", obj: null, added: [] };
    if (isUniversalV3Model(srcPath)) return { path: srcPath, obj: null, added: [] };
    const srcObj = JSON.parse(fs.readFileSync(srcPath, "utf8"));
    const vocab = new Set((srcObj.cardVocab || []).map((n) => String(n).toLowerCase()));
    const missing = allNames.filter((n) => n && !vocab.has(n.toLowerCase()));
    if (missing.length === 0) return { path: srcPath, obj: srcObj, added: [] };
    const exp = expandModelForNewCards(srcObj, missing, { ocgCards, seed: SEED });
    const tmpPath = path.join(os.tmpdir(), `brew_exp_${tag}_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1e6)}.json`);
    fs.writeFileSync(tmpPath, JSON.stringify(exp.model), "utf8");
    tmpFiles.push(tmpPath);
    return { path: tmpPath, obj: exp.model, added: exp.addedCards };
  };
  const g1 = expandSlot(g1Path, "g1");
  const g2 = expandSlot(g2Path, "g2");
  return {
    g1Path: g1.path,
    g2Path: g2.path,
    g1IsTemp: tmpFiles.includes(g1.path),
    g2IsTemp: tmpFiles.includes(g2.path),
    added: [...new Set([...g1.added, ...g2.added])],
    cleanup: () => { for (const f of tmpFiles) { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {} } },
  };
}

async function evaluateDeckWithSynergy(label, deckObj, seedCore, g1Daemon, g2Daemon, g1ModelPath = "", g2ModelPath = "", evalOpts = {}) {
  const evalHands = Math.max(2, Number(evalOpts.hands || HANDS));
  const evalMs = Math.max(1500, Number(evalOpts.ms || MS_PER_HAND));
  const evalSeedBase = Number(evalOpts.seedBase ?? SEED);
  const { mainDeckIds, extraDeckIds } = expandDeckIds(deckObj);
  const { deckProfile, uniProf } = buildMergedSolverProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
  const { cardsSubset, scriptsSubset } = buildSlimDb(mainDeckIds, extraDeckIds, deckProfile);
  const coreMainIds = new Set(seedCore.main.map((c) => c.id));
  const coreMainNamesLower = new Set(seedCore.main.map((c) => c.name.toLowerCase()));
  const coreAllNamesLower = new Set([...seedCore.main, ...seedCore.extra].map((c) => c.name.toLowerCase()));
  const lockedMap = seedCore.lockedMap || new Map();

  // Per-card live impact telemetry
  const cardStats = new Map();
  const ensureStat = (name, isExtra) => {
    const k = name.toLowerCase();
    let s = cardStats.get(k);
    if (!s) { s = { name, isExtra, drawn: 0, played: 0, scoreSum: 0, scoreN: 0 }; cardStats.set(k, s); }
    return s;
  };
  for (const c of deckObj.mainDeck || []) ensureStat(c.name, false);
  for (const c of deckObj.extraDeck || []) ensureStat(c.name, true);
  const recordHandTelemetry = (handIds, steps, summaryStr, normScore, spentHtIds = [], isG1 = false) => {
    const drawnNames = new Set();
    const liveG1HtNames = new Set();
    for (const id of handIds) {
      const nm = ocgCards?.[String(id)]?.n;
      if (!nm) continue;
      const low = nm.toLowerCase();
      drawnNames.add(low);
      if (isG1 && normScore > 0 && ((T1_SPENDABLE_HT_IDS.has(id) && !T1_DRAW_HT_IDS.has(id)) || id === 23434538)) {
        liveG1HtNames.add(low);
      }
    }
    for (const k of drawnNames) {
      const s = cardStats.get(k);
      if (s) { s.drawn++; s.scoreSum += normScore; s.scoreN++; }
    }
    const spentNames = new Set();
    for (const id of spentHtIds || []) {
      const nm = ocgCards?.[String(id)]?.n;
      if (!nm) continue;
      spentNames.add(nm.toLowerCase());
    }
    for (const k of spentNames) {
      const s = cardStats.get(k);
      if (!s) continue;
      if (!drawnNames.has(k)) { s.drawn++; s.scoreSum += normScore; s.scoreN++; }
      s.played++;
    }
    const stepText = (steps || []).map((st) => typeof st === "string"
      ? st
      : `${st.actionType || ""} ${st.cardName || ""} ${st.label || ""} ${(st.details || []).join(" ")}`
    ).join(" | ").toLowerCase();
    const sumLow = String(summaryStr || "").toLowerCase();
    for (const [k, s] of cardStats.entries()) {
      if (stepText.includes(k) || sumLow.includes(k) || liveG1HtNames.has(k)) s.played++;
    }
  };

  const exp = prepareExpandedModelPair(deckObj, g1ModelPath, g2ModelPath);
  let g1ScoreSum = 0, g1IntSum = 0, g1Bricks = 0, g1FtkCount = 0, g1MaxBurn = 0;
  let g2EvSum = 0, g2ClrSum = 0, g2OtkSum = 0, g2Mp2Sum = 0;
  let totalObs = 0, coreOpenedObs = 0, coreUsedOnOpened = 0, coreReachedObs = 0;
  const reachedScores = [], unreachedScores = [];

  try {
    // Going-1st paired CRN evaluation (parallelized across worker pool!)
    const g1Base = { mainDeck: mainDeckIds, extraDeck: extraDeckIds, azModelPath: exp.g1Path, cardsSubset, scriptsSubset, deckProfile };
    const g1Meta = [];
    const g1Tasks = [];
    for (let i = 0; i < evalHands; i++) {
      const hSeed = evalSeedBase + 1000 + i * 131;
      const { hand } = drawShuffled(mainDeckIds, 5, hSeed);
      const wHts = G1_BLIND_MIXES[i % G1_BLIND_MIXES.length];
      g1Meta.push({ hand });
      g1Tasks.push({ reqBase: g1Base, handIds: hand, worldHandtraps: wHts, maxMs: evalMs, seed: hSeed, deckSeeds: [hSeed + 1, hSeed + 2, hSeed + 3, hSeed + 4], exportSamples: false });
    }
    const g1Snaps = typeof g1Daemon.solveBatch === "function"
      ? await g1Daemon.solveBatch(g1Tasks)
      : await Promise.all(g1Tasks.map((t) => g1Daemon.solveHand(t.reqBase, t.handIds, t.worldHandtraps, t.maxMs, t.seed, t.deckSeeds, t.exportSamples)));

    for (let i = 0; i < evalHands; i++) {
      const hand = g1Meta[i].hand;
      const snap = g1Snaps[i] || { options: [] };
      const top = (snap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
      const sc = Number(top?.bestScore || 0);
      const evInt = Number(top?.evInt ?? top?.bestInt ?? 0);
      const normSc = Math.min(100, (sc / 12.0) * 100);
      if (evInt <= 0.2) g1Bricks++;
      if (top?.isFtk || Number(top?.ftkRate || 0) >= 0.5) g1FtkCount++;
      if (Number(top?.maxBurn || 0) > g1MaxBurn) g1MaxBurn = Number(top.maxBurn);
      g1ScoreSum += sc; g1IntSum += evInt;
      recordHandTelemetry(hand, top?.steps || [], top?.summary || "", normSc, [], true);

      const opened = coreMainIds.size > 0 ? hand.some((id) => coreMainIds.has(id)) : true;
      const played = didPlayCoreCard(top?.steps || [], top?.summary || "", coreMainNamesLower, coreAllNamesLower);
      totalObs++;
      if (played) { coreReachedObs++; reachedScores.push(normSc); }
      else unreachedScores.push(normSc);
      if (opened) { coreOpenedObs++; if (played) coreUsedOnOpened++; }
    }

    // Going-2nd paired CRN evaluation (parallelized across worker pool!)
    const g2Base = { mainDeck: mainDeckIds, extraDeck: extraDeckIds, deckProfile, azModelPath: exp.g2Path };
    const g2Meta = [];
    const g2Tasks = [];
    for (let i = 0; i < evalHands; i++) {
      const hSeed = evalSeedBase + 40000 + i * 173;
      const { hand, htSpent, spentHtIds, oppHtStripped } = simulateT1HtTrade(mainDeckIds, hSeed);
      const scen = buildScenarioForSlot(i, htSpent, oppHtStripped);
      g2Meta.push({ hand, spentHtIds });
      g2Tasks.push({ reqBase: g2Base, handIds: hand, scenario: scen, maxMs: evalMs, deckSeeds: [hSeed + 11, hSeed + 12, hSeed + 13, hSeed + 14], exportSamples: false, seed: hSeed });
    }
    const g2Snaps = typeof g2Daemon.solveBatch === "function"
      ? await g2Daemon.solveBatch(g2Tasks)
      : await Promise.all(g2Tasks.map((t) => g2Daemon.solve(t.reqBase, t.handIds, t.scenario, t.maxMs, t.deckSeeds, t.exportSamples, t.seed)));

    for (let i = 0; i < evalHands; i++) {
      const { hand, spentHtIds } = g2Meta[i];
      const snap = g2Snaps[i] || {};
      const ev = Number(snap.evScore || 0);
      g2EvSum += ev; g2ClrSum += Number(snap.clearRate || 0); g2OtkSum += Number(snap.otkRate || 0); g2Mp2Sum += Number(snap.avgMp2Int || 0);
      const b = snap.best || {};
      recordHandTelemetry(hand, b.steps || [], b.endboardSummary || "", ev, spentHtIds);

      const opened = coreMainIds.size > 0 ? hand.some((id) => coreMainIds.has(id)) : true;
      const played = didPlayCoreCard(b.steps || [], b.endboardSummary || "", coreMainNamesLower, coreAllNamesLower);
      totalObs++;
      if (played) { coreReachedObs++; reachedScores.push(ev); }
      else unreachedScores.push(ev);
      if (opened) { coreOpenedObs++; if (played) coreUsedOnOpened++; }
    }
  } finally {
    if (!g1ModelPath && !g2ModelPath) exp.cleanup();
  }
  const keptTemp = { g1Path: exp.g1Path, g2Path: exp.g2Path, g1IsTemp: exp.g1IsTemp, g2IsTemp: exp.g2IsTemp, added: exp.added, cleanup: exp.cleanup };

  const g1AvgScore = +(g1ScoreSum / evalHands).toFixed(2);
  const g1AvgInt = +(g1IntSum / evalHands).toFixed(2);
  const g1Norm = Math.min(100, +(g1AvgScore / 12.0 * 100).toFixed(2));
  const g2AvgEv = +(g2EvSum / evalHands).toFixed(2);
  const matchEv = +(0.50 * g1Norm + 0.50 * g2AvgEv).toFixed(2);

  const coreOpenRate = totalObs > 0 ? coreOpenedObs / totalObs : 0;
  const coreReachedRate = totalObs > 0 ? coreReachedObs / totalObs : 0;
  const coreActiveUsageRate = coreOpenedObs > 0 ? coreUsedOnOpened / coreOpenedObs : coreReachedRate;
  const avg = (arr) => arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  const wAvg = avg(reachedScores);
  const woAvg = avg(unreachedScores);
  const coreSynergyLift = (wAvg !== null && woAvg !== null) ? +(wAvg - woAvg).toFixed(2) : 0;
  const hasForeignEngine = (deckObj.packagesUsed || []).length > 0;
  const adj = computeSynergyAdjustedScore(matchEv, coreReachedRate, coreActiveUsageRate, coreSynergyLift, reachedScores.length, unreachedScores.length, hasForeignEngine);

  // Build sorted card impact telemetry
  const statRows = [...cardStats.values()].map((s) => {
    const playRate = s.drawn > 0 ? +(s.played / s.drawn).toFixed(2) : +(s.played / Math.max(1, totalObs)).toFixed(2);
    const avgScoreWhenDrawn = s.scoreN > 0 ? +(s.scoreSum / s.scoreN).toFixed(1) : null;
    const isUnlocked = (() => {
      const minKeep = lockedMap.get(s.name.toLowerCase()) || 0;
      const entry = (s.isExtra ? deckObj.extraDeck : deckObj.mainDeck).find((c) => c.name.toLowerCase() === s.name.toLowerCase());
      return Boolean(entry && (entry.count || 1) > minKeep);
    })();
    return { ...s, playRate, avgScoreWhenDrawn, isUnlocked };
  });
  const deadMain = statRows.filter((s) => !s.isExtra && s.isUnlocked && s.drawn >= 1).sort((a, b) => (a.playRate - b.playRate) || ((a.avgScoreWhenDrawn || 0) - (b.avgScoreWhenDrawn || 0)));
  const deadExtra = statRows.filter((s) => s.isExtra && s.isUnlocked && s.played === 0);
  const mvpCards = statRows.filter((s) => s.played >= 1).sort((a, b) => (b.playRate - a.playRate) || (b.played - a.played)).slice(0, 8);
  const cardTelemetry = { all: statRows, deadMain: deadMain.slice(0, 6), deadExtra: deadExtra.slice(0, 6), mvpCards };

  return {
    label,
    mainCount: mainDeckIds.length,
    extraCount: extraDeckIds.length,
    htCount: uniProf.spendableT1Hts.reduce((acc, h) => acc + (deckObj.mainDeck.find((c) => c.id === h.id)?.count || 0), 0),
    g1AvgScore,
    g1AvgInt,
    g1Bricks,
    g1FtkPct: Math.round((g1FtkCount / evalHands) * 100),
    g1MaxBurn,
    island: deckObj.island || "general",
    g2AvgEv,
    g2ClrPct: Math.round((g2ClrSum / evalHands) * 100),
    g2OtkPct: Math.round((g2OtkSum / evalHands) * 100),
    g2AvgMp2: +(g2Mp2Sum / evalHands).toFixed(2),
    matchEv,
    coreOpenPct: Math.round(coreOpenRate * 100),
    coreReachedPct: Math.round(coreReachedRate * 100),
    coreUsedPct: Math.round(coreActiveUsageRate * 100),
    coreLift: coreSynergyLift,
    synergyEv: adj.synergyEv,
    penalty: adj.penalty,
    bonus: adj.bonus,
    cardTelemetry,
    expandedCards: keptTemp.added,
    _exp: (g1ModelPath || g2ModelPath) ? keptTemp : null,
  };
}

function initBrewModels(deckJsonPath, g1Path, g2Path) {
  console.log(execFileSync(TRAINER_EXE, ["init", deckJsonPath, g1Path, "256"]).toString("utf8").trim());
  const src = JSON.parse(fs.readFileSync(g1Path, "utf8"));
  const oldD = src.inputDim, H = src.hiddenDim, oldA = src.actionDim;
  const newD = oldD + OPP_FEATURE_DIM;
  const rng = makeSeededRng(20261220);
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
  console.log(`Initialized Brew G2 Net: inputDim=${newD} (+${OPP_FEATURE_DIM} opp dims), actionDim=${newA}`);
}

const REPLAY_BUF_MAX = 1500;

/**
 * Exact function-preserving zero-padding for buffered replay samples whenever a model's
 * cardVocab grows from oldC -> newC (splices (newC-oldC)*6 zeros right at oldC*6!).
 */
function padBufferForExpandedVocab(buf, oldC, newC) {
  if (!Array.isArray(buf) || buf.length === 0 || newC <= oldC) return;
  const padLen = (newC - oldC) * 6;
  const insertAt = oldC * 6;
  const zeros = new Array(padLen).fill(0);
  for (const s of buf) {
    if (!s || !Array.isArray(s.state) || s.state.length < insertAt) continue;
    s.state = [...s.state.slice(0, insertAt), ...zeros, ...s.state.slice(insertAt)];
  }
}

function getModelCardVocabLen(modelPath) {
  try {
    const m = JSON.parse(fs.readFileSync(modelPath, "utf8"));
    return Array.isArray(m.cardVocab) ? m.cardVocab.length : 0;
  } catch { return 0; }
}

async function runPilotBurst(deckObj, g1Path, g2Path, g1Daemon, g2Daemon, cycle, g1Buf, g2Buf, opts = {}) {
  const gens = Math.max(1, Number(opts.gens ?? TRAIN_GENS));
  const hands = Math.max(2, Number(opts.hands ?? TRAIN_HANDS));
  const ms = Math.max(1500, Number(opts.ms ?? TRAIN_MS));
  const { mainDeckIds, extraDeckIds } = expandDeckIds(deckObj);
  const { deckProfile } = buildMergedSolverProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
  const { cardsSubset, scriptsSubset } = buildSlimDb(mainDeckIds, extraDeckIds, deckProfile);

  const trainEpochs = (isUniversalV3Model(g1Path) || isUniversalV3Model(g2Path)) ? "4" : "1";
  for (let g = 1; g <= gens; g++) {
    let addedG1 = 0, addedG2 = 0;
    const g1Base = { mainDeck: mainDeckIds, extraDeck: extraDeckIds, azModelPath: g1Path, cardsSubset, scriptsSubset, deckProfile };
    const g1Tasks = [];
    for (let i = 0; i < hands; i++) {
      const s = SEED + 300000 + cycle * 10007 + g * 1009 + i * 73;
      const { hand } = drawShuffled(mainDeckIds, 5, s);
      const wHts = i % 2 === 0 ? [[], [], [], []] : G1_BLIND_MIXES[(cycle + g + i) % G1_BLIND_MIXES.length];
      g1Tasks.push({ reqBase: g1Base, handIds: hand, worldHandtraps: wHts, maxMs: ms, seed: s, deckSeeds: [s + 1, s + 2, s + 3, s + 4], exportSamples: true });
    }
    const g1Snaps = typeof g1Daemon.solveBatch === "function"
      ? await g1Daemon.solveBatch(g1Tasks)
      : await Promise.all(g1Tasks.map((t) => g1Daemon.solveHand(t.reqBase, t.handIds, t.worldHandtraps, t.maxMs, t.seed, t.deckSeeds, true)));
    for (const snap of g1Snaps) {
      if (Array.isArray(snap?.azSamples)) { g1Buf.push(...snap.azSamples); addedG1 += snap.azSamples.length; }
    }
    if (g1Buf.length > REPLAY_BUF_MAX) g1Buf.splice(0, g1Buf.length - REPLAY_BUF_MAX);
    if (g1Buf.length > 0) {
      const tmp = path.join(os.tmpdir(), `brew_g1_c${cycle}_g${g}_${process.pid}.jsonl`);
      try {
        fs.writeFileSync(tmp, g1Buf.map((x) => JSON.stringify(x)).join("\n") + "\n", "utf8");
        execFileSync(TRAINER_EXE, ["train", g1Path, tmp, trainEpochs, String(TRAIN_LR)], { stdio: "ignore" });
      } finally { try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {} }
    }

    const g2Base = { mainDeck: mainDeckIds, extraDeck: extraDeckIds, deckProfile, azModelPath: g2Path };
    const g2Tasks = [];
    for (let i = 0; i < hands; i++) {
      const s = SEED + 600000 + cycle * 10009 + g * 1031 + i * 89;
      const { hand, htSpent, oppHtStripped } = simulateT1HtTrade(mainDeckIds, s);
      const scen = buildScenarioForSlot(cycle * 20 + g * 5 + i, htSpent, oppHtStripped);
      g2Tasks.push({ reqBase: g2Base, handIds: hand, scenario: scen, maxMs: ms, deckSeeds: [s + 11, s + 12, s + 13, s + 14], exportSamples: true, seed: s });
    }
    const g2Snaps = typeof g2Daemon.solveBatch === "function"
      ? await g2Daemon.solveBatch(g2Tasks)
      : await Promise.all(g2Tasks.map((t) => g2Daemon.solve(t.reqBase, t.handIds, t.scenario, t.maxMs, t.deckSeeds, true, t.seed)));
    for (const snap of g2Snaps) {
      if (Array.isArray(snap?.azSamples)) { g2Buf.push(...snap.azSamples); addedG2 += snap.azSamples.length; }
    }
    if (g2Buf.length > REPLAY_BUF_MAX) g2Buf.splice(0, g2Buf.length - REPLAY_BUF_MAX);
    if (g2Buf.length > 0) {
      const tmp = path.join(os.tmpdir(), `brew_g2_c${cycle}_g${g}_${process.pid}.jsonl`);
      try {
        fs.writeFileSync(tmp, g2Buf.map((x) => JSON.stringify(x)).join("\n") + "\n", "utf8");
        execFileSync(TRAINER_EXE, ["train", g2Path, tmp, trainEpochs, String(TRAIN_LR)], { stdio: "ignore" });
      } finally { try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {} }
    }
    console.log(`  [${opts.tag || `Pilot Burst C${cycle}`} G${g}/${gens}] G1 +${addedG1}s (buf=${g1Buf.length}) | G2 +${addedG2}s (buf=${g2Buf.length})`);
  }
}

async function warmupTempPilotPair(deckObj, g1Pool, g2Pool, seedTag) {
  if (PLAYOFF_WARMUP_GENS <= 0 || !fs.existsSync(TRAINER_EXE)) {
    return { g1Path: UNIVERSAL_G1, g2Path: UNIVERSAL_G2, cleanup: () => {} };
  }
  const stamp = `${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const tmpDeck = path.join(os.tmpdir(), `brew_po_deck_${stamp}.json`);
  const tmpG1 = path.join(os.tmpdir(), `brew_po_g1_${stamp}.json`);
  const tmpG2 = path.join(os.tmpdir(), `brew_po_g2_${stamp}.json`);
  const cleanup = () => {
    for (const f of [tmpDeck, tmpG1, tmpG2]) { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {} }
  };
  try {
    fs.writeFileSync(tmpDeck, JSON.stringify(deckObj), "utf8");
    if (USE_UNIVERSAL_BACKBONE && fs.existsSync(UNIVERSAL_G1) && fs.existsSync(UNIVERSAL_G2)) {
      fs.copyFileSync(UNIVERSAL_G1, tmpG1);
      fs.copyFileSync(UNIVERSAL_G2, tmpG2);
    } else {
      initBrewModels(tmpDeck, tmpG1, tmpG2);
    }
    await runPilotBurst(deckObj, tmpG1, tmpG2, g1Pool, g2Pool, seedTag, [], [], {
      gens: PLAYOFF_WARMUP_GENS,
      hands: PLAYOFF_WARMUP_HANDS,
      ms: PLAYOFF_WARMUP_MS,
      tag: `${USE_UNIVERSAL_BACKBONE ? "UniWarmup" : "PlayoffWarmup"}[${deckObj.island || deckObj.id}]`,
    });
    return { g1Path: tmpG1, g2Path: tmpG2, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

function proposeBrewMutations(deckObj, seedCore, archCards, rankedPackages, edPool, staplePool, rng, cardTelemetry = null, kbOpts = {}, islandKey = null) {
  const activeIsland = islandKey || deckObj.island || "general";
  const locked = seedCore.lockedMap;
  const muts = [];
  const mainLen = deckObj.mainDeck.reduce((a, c) => a + (c.count || 1), 0);
  const extraLen = deckObj.extraDeck.reduce((a, c) => a + (c.count || 1), 0);
  const unlockedMain = deckObj.mainDeck.filter((c) => (c.count || 1) > (locked.get(c.name.toLowerCase()) || 0));
  const unlockedExtra = deckObj.extraDeck.filter((c) => (c.count || 1) > (locked.get(c.name.toLowerCase()) || 0));

  const tryAddCard = (d, card, isExtra) => {
    const list = isExtra ? d.extraDeck : d.mainDeck;
    const lim = getCardLimit(card.id, activeBanlist, ocgCards);
    if (lim <= 0) return false;
    const ex = list.find((c) => c.name.toLowerCase() === card.name.toLowerCase());
    if (ex) {
      if ((ex.count || 1) >= lim) return false;
      ex.count = (ex.count || 1) + 1;
      return true;
    }
    list.push({ id: card.id, name: card.name, count: 1, cardType: card.cardType, level: card.level || 0 });
    return true;
  };
  const tryRemoveOne = (d, name, isExtra) => {
    const low = name.toLowerCase();
    const minKeep = locked.get(low) || 0;
    const list = isExtra ? d.extraDeck : d.mainDeck;
    const ex = list.find((c) => c.name.toLowerCase() === low);
    if (!ex || (ex.count || 1) <= minKeep) return false;
    ex.count = (ex.count || 1) - 1;
    if (ex.count <= 0) {
      if (isExtra) d.extraDeck = d.extraDeck.filter((c) => c !== ex);
      else d.mainDeck = d.mainDeck.filter((c) => c !== ex);
    }
    return true;
  };

  // 1. Telemetry-guided Dead-ED Swap (protects installed engine bridges & ftk-lock goal ED cards!)
  const protectedEd = getProtectedExtraNames(deckObj, rankedPackages.map((x) => x.pkg));
  if (activeIsland === "ftk-lock") {
    const usedGoalIds = new Set(deckObj.goalPackagesUsed || []);
    for (const gp of kbOpts.goalPackages || []) {
      if (gp.kind === "ftk" || usedGoalIds.has(gp.id)) {
        for (const ge of gp.extra || []) if (ge?.name) protectedEd.add(ge.name.toLowerCase());
      }
    }
  }
  const swappableExtra = unlockedExtra.filter((c) => !protectedEd.has(c.name.toLowerCase()));
  const edCandidateMap = new Map();
  for (const e of [...(archCards.extraCandidates || []), ...edPool, ...(archCards.bridgeExtra || [])]) {
    if (!e?.id || !e?.name) continue;
    const low = e.name.toLowerCase();
    if (!edCandidateMap.has(low)) edCandidateMap.set(low, e);
  }
  const edMissing = [...edCandidateMap.values()]
    .filter((e) => {
      const lim = getCardLimit(e.id, activeBanlist, ocgCards);
      const cur = deckObj.extraDeck.find((c) => c.name.toLowerCase() === e.name.toLowerCase())?.count || 0;
      const isCoreOrArch = (archCards.extraCandidates || []).some((x) => x.name.toLowerCase() === e.name.toLowerCase())
        || (seedCore.extra || []).some((x) => x.name.toLowerCase() === e.name.toLowerCase());
      const maxCopies = isCoreOrArch ? Math.min(2, lim) : Math.min(1, lim);
      return cur < maxCopies;
    })
    .filter((e) => canDeckSummonExtraCard(e.id, deckObj.mainDeck, ocgCards, ocgScripts));
  if (edMissing.length > 0 && (extraLen < 15 || swappableExtra.length > 0)) {
    const deadSwappable = (cardTelemetry?.deadExtra || [])
      .map((x) => swappableExtra.find((c) => c.name.toLowerCase() === x.name.toLowerCase()))
      .filter(Boolean);
    const victimPool = deadSwappable.length > 0 ? deadSwappable : swappableExtra;
    const edTries = Math.min(2, edMissing.length);
    for (let k = 0; k < edTries; k++) {
      const addEd = edMissing[Math.floor(rng() * Math.min(6, edMissing.length))];
      const d = cloneDeck(deckObj);
      if (extraLen >= 15) {
        const cutEd = victimPool[Math.floor(rng() * victimPool.length)];
        if (cutEd && cutEd.name.toLowerCase() !== addEd.name.toLowerCase() && tryRemoveOne(d, cutEd.name, true) && tryAddCard(d, { id: addEd.id, name: addEd.name, cardType: addEd.cardType || "Link", level: addEd.level || 0 }, true)) {
          muts.push({ bucket: "ed", desc: `ED Swap -1 ${cutEd.name} -> +1 ${addEd.name}`, deck: d });
        }
      } else if (tryAddCard(d, { id: addEd.id, name: addEd.name, cardType: addEd.cardType || "Link", level: addEd.level || 0 }, true)) {
        muts.push({ bucket: "ed", desc: `ED Add +1 ${addEd.name}`, deck: d });
      }
    }
  }

  // 2. Telemetry-guided Dead-Brick Trim OR Staple/Tech Swap (targets lowest playRate unlocked Main card!)
  const deadMainName = cardTelemetry?.deadMain?.[0]?.name;
  const deadCut = (deadMainName && unlockedMain.find((c) => c.name.toLowerCase() === deadMainName.toLowerCase()))
    || unlockedMain[0];
  const candStaple = staplePool.filter((s) => {
    const ex = deckObj.mainDeck.find((c) => c.name.toLowerCase() === s.name.toLowerCase());
    return (ex ? ex.count : 0) < s.limit;
  });
  if (candStaple.length > 0 && deadCut) {
    const addSt = candStaple[Math.floor(rng() * Math.min(6, candStaple.length))];
    if (deadCut.name.toLowerCase() !== addSt.name.toLowerCase()) {
      const d = cloneDeck(deckObj);
      if (tryRemoveOne(d, deadCut.name, false) && tryAddCard(d, addSt, false)) {
        muts.push({ bucket: "trim-ratio", desc: `Tech Swap -1 ${deadCut.name} -> +1 ${addSt.name}`, deck: d });
      }
    }
  }
  if (deadCut && mainLen > MIN_SIZE) {
    const dTrim = cloneDeck(deckObj);
    if (tryRemoveOne(dTrim, deadCut.name, false)) {
      muts.push({ bucket: "trim-ratio", desc: `Brick Trim -1 ${deadCut.name} (${mainLen}->${mainLen - 1}c)`, deck: dTrim });
    }
  }

  // 3. Flexible Core Ratio Mutation (prefer same-size 40->40 swaps when compact!)
  const flexMain = (seedCore.flexibleCards || []).filter((fc) => !fc.isExtra);
  if (flexMain.length > 0) {
    const fc = flexMain[Math.floor(rng() * flexMain.length)];
    const cur = deckObj.mainDeck.find((c) => c.name.toLowerCase() === fc.name.toLowerCase())?.count || 0;
    const d = cloneDeck(deckObj);
    if (cur < fc.maxCount) {
      const swapCandidates = [deadCut, ...unlockedMain].filter((x) => x && x.name.toLowerCase() !== fc.name.toLowerCase());
      const swapOut = swapCandidates[0] || null;
      if (mainLen <= MIN_SIZE + 2 && swapOut && tryRemoveOne(d, swapOut.name, false) && tryAddCard(d, { id: fc.id, name: fc.name, cardType: "Monster", level: 0 }, false)) {
        muts.push({ bucket: "trim-ratio", desc: `Core Ratio Swap -1 ${swapOut.name} -> +1 ${fc.name} (${cur}->${cur + 1}x)`, deck: d });
      } else if (mainLen < MAX_SIZE && tryAddCard(d, { id: fc.id, name: fc.name, cardType: "Monster", level: 0 }, false)) {
        muts.push({ bucket: "trim-ratio", desc: `Core Ratio +1 ${fc.name} (${cur}->${cur + 1}x)`, deck: d });
      }
    } else if (cur > fc.minCount && mainLen > MIN_SIZE && tryRemoveOne(d, fc.name, false)) {
      muts.push({ bucket: "trim-ratio", desc: `Core Ratio -1 ${fc.name} (${cur}->${cur - 1}x)`, deck: d });
    }
  }

  // 3b. Installed Turn-0 Counter / Handtrap Ratio Bump (same-size swap, e.g., Dominus Impulse 2->3x, Droll 1->2x!)
  const bumpableCounters = (deckObj.mainDeck || []).filter((c) => {
    const lim = Math.min(3, getCardLimit(c.id, activeBanlist, ocgCards));
    return Number(c.count ?? 1) < lim && (T1_SPENDABLE_HT_IDS.has(c.id) || /dominus/i.test(c.name));
  });
  if (bumpableCounters.length > 0) {
    const ht = bumpableCounters[Math.floor(rng() * bumpableCounters.length)];
    const curHt = Number(ht.count ?? 1);
    const swapOut = [deadCut, ...unlockedMain].find((x) => x && x.name.toLowerCase() !== ht.name.toLowerCase() && !/dominus/i.test(x.name));
    if (swapOut) {
      const dh = cloneDeck(deckObj);
      if (tryRemoveOne(dh, swapOut.name, false) && tryAddCard(dh, { id: ht.id, name: ht.name, cardType: ht.cardType || "Trap", level: ht.level || 0 }, false)) {
        muts.push({ bucket: "trim-ratio", desc: `Counter Ratio Swap -1 ${swapOut.name} -> +1 ${ht.name} (${curHt}->${curHt + 1}x)`, deck: dh });
      }
    }
  }

  // 4. 2-Hop Graph Bridge Card Add/Swap (cross-engine bridges discovered directly from Lua!)
  const bridgePool = (archCards.bridgeMain || []).filter((b) => {
    const ex = deckObj.mainDeck.find((c) => c.name.toLowerCase() === b.name.toLowerCase());
    return (ex ? ex.count : 0) < b.limit;
  });
  if (bridgePool.length > 0 && (mainLen < MAX_SIZE || unlockedMain.length > 0)) {
    const addB = bridgePool[Math.floor(rng() * Math.min(6, bridgePool.length))];
    const d = cloneDeck(deckObj);
    if (mainLen < MAX_SIZE && tryAddCard(d, { id: addB.id, name: addB.name, cardType: "Monster", level: addB.level || 0 }, false)) {
      muts.push({ bucket: "arch-tech", desc: `Bridge Add +1 ${addB.name} (${addB.reasons?.[0] || "2-hop"})`, deck: d });
    } else if (unlockedMain.length > 0) {
      const cutM = unlockedMain[unlockedMain.length - 1];
      if (cutM.name.toLowerCase() !== addB.name.toLowerCase() && tryRemoveOne(d, cutM.name, false) && tryAddCard(d, { id: addB.id, name: addB.name, cardType: "Monster", level: addB.level || 0 }, false)) {
        muts.push({ bucket: "arch-tech", desc: `Bridge Swap -1 ${cutM.name} -> +1 ${addB.name}`, deck: d });
      }
    }
  }

  // 4b. Tangible Non-Archetypal Tech Swap (ONLY techs with real mechanical interaction with current core!)
  if (kbOpts.engineIndex && deadCut) {
    const techCands = getTangibleTechCandidates(kbOpts.coreDna, seedCore, deckObj, ocgCards, ocgScripts, activeBanlist, { engineIndex: kbOpts.engineIndex });
    if (techCands.length > 0) {
      const pickT = techCands[Math.floor(rng() * Math.min(6, techCands.length))];
      if (pickT.name.toLowerCase() !== deadCut.name.toLowerCase()) {
        const dt = cloneDeck(deckObj);
        if (tryRemoveOne(dt, deadCut.name, false) && tryAddCard(dt, pickT, false)) {
          muts.push({ bucket: "arch-tech", desc: `Tangible Tech -1 ${deadCut.name} -> +1 ${pickT.name} (${pickT.matchReasons?.[0] || "tech"})`, deck: dt });
        }
      }
    }
  }

  // 4c. Synthesized 1-Hop & 2-Hop Producer->Consumer Mechanic Bridges (Gold Sarc+Blaster, Curtain+Witch+Artemis, Trap Holic, Subspace Battle, etc.!)
  if (kbOpts.engineIndex && kbOpts.coreDna) {
    const mechBridges = getMatchingMechanicBridges(kbOpts.coreDna, seedCore, ocgCards, ocgScripts, activeBanlist, { engineIndex: kbOpts.engineIndex });
    if (mechBridges.length > 0) {
      const pickBr = mechBridges[Math.floor(rng() * Math.min(4, mechBridges.length))];
      const db = cloneDeck(deckObj);
      let addedAny = false;
      for (const bm of pickBr.main || []) {
        if (db.mainDeck.reduce((a, c) => a + (c.count || 1), 0) < MAX_SIZE && tryAddCard(db, bm, false)) addedAny = true;
      }
      for (const be of pickBr.extra || []) {
        if (db.extraDeck.reduce((a, c) => a + (c.count || 1), 0) < 15 && tryAddCard(db, be, true)) addedAny = true;
      }
      if (addedAny) {
        muts.push({ bucket: "arch-tech", desc: `Mechanic Bridge +${pickBr.label} (${pickBr.reasons?.[0] || pickBr.kind})`, deck: db });
      }
    }
  }

  // 5. Archetype / Related card ratio/add mutation (draws from top 12 so Kamura/Escape/Syncretism/3rd Prison get tested!)
  const candArch = (archCards.mainCandidates || []).filter((a) => {
    const ex = deckObj.mainDeck.find((c) => c.name.toLowerCase() === a.name.toLowerCase());
    return (ex ? ex.count : 0) < a.limit;
  });
  if (candArch.length > 0 && (mainLen < MAX_SIZE || unlockedMain.length > 0)) {
    const addA = candArch[Math.floor(rng() * Math.min(12, candArch.length))];
    const d = cloneDeck(deckObj);
    if (deadCut && deadCut.name.toLowerCase() !== addA.name.toLowerCase()) {
      const ds = cloneDeck(deckObj);
      if (tryRemoveOne(ds, deadCut.name, false) && tryAddCard(ds, addA, false)) {
        muts.push({ bucket: "arch-tech", desc: `Related Swap -1 ${deadCut.name} -> +1 ${addA.name}`, deck: ds });
      }
    }
    if (mainLen < MAX_SIZE && tryAddCard(d, addA, false)) {
      muts.push({ bucket: "arch-tech", desc: `Related Add +1 ${addA.name}`, deck: d });
    }
  }

  // 6. Full Engine-Level Mutations: Cut Engine | Replace Engine -> Non-Engine Staples | Swap Engine A -> B | Add Engine!
  //    In the "pure-counter" island, skip adding foreign engines so its niche stays pure+counters.
  const engineMuts = proposeEngineLevelMutations(deckObj, {
    packages: rankedPackages.map((x) => x.pkg),
    coreDna: kbOpts.coreDna || null,
    seedCore,
    archCards,
    edPool,
    staplePool,
    banlist: activeBanlist,
    ocgCards,
    ocgScripts,
    minSize: MIN_SIZE,
    maxSize: MAX_SIZE,
    lockedMap: locked,
    deadExtraNames: (cardTelemetry?.deadExtra || []).map((x) => x.name),
    knowledge: kbOpts.knowledge || null,
    banlistHash: kbOpts.banlistHash || "",
    rng,
  });
  for (const em of engineMuts) {
    if (activeIsland === "pure-counter" && (em.kind === "add-engine" || em.kind === "swap-engine")) continue;
    muts.unshift({ bucket: "engine", desc: em.desc, deck: em.deck, pkgId: em.pkgId || "" });
  }

  // 6b. Atomic Compress to 40c / 42c Macro-Operator (escapes bloated local optima cleanly!)
  const compressVictimOrder = [
    ...(cardTelemetry?.deadMain || []).map((x) => x.name),
    ...unlockedMain
      .slice()
      .sort((a, b) => (isActiveEngineStarter(a.id, ocgCards, ocgScripts) ? 1 : 0) - (isActiveEngineStarter(b.id, ocgCards, ocgScripts) ? 1 : 0))
      .map((c) => c.name),
  ];
  if (mainLen >= 43 && MIN_SIZE <= 40) {
    const c40 = buildCompressedDeck(deckObj, 40, compressVictimOrder, locked, ocgCards, ocgScripts);
    if (c40.cutNames.length >= 2 && c40.endCount <= 42) {
      muts.push({
        bucket: "compress",
        desc: `Compress to ${c40.endCount}c (-${c40.cutNames.length}: -${c40.cutNames.slice(0, 4).join(" / -")}${c40.cutNames.length > 4 ? " ..." : ""})`,
        deck: c40.deck,
      });
    }
  }
  if (mainLen >= 46 && MIN_SIZE <= 42) {
    const c42 = buildCompressedDeck(deckObj, 42, compressVictimOrder, locked, ocgCards, ocgScripts);
    if (c42.cutNames.length >= 2 && c42.endCount !== 40) {
      muts.push({
        bucket: "compress",
        desc: `Compress to ${c42.endCount}c (-${c42.cutNames.length})`,
        deck: c42.deck,
      });
    }
  }

  // 7. Phase 2 Goal-Synthesized Atomic Packages (FTK Burn Suites, 3-Hop Zero-NS Bridges, Floodgates, Dominus/Gamma)
  try {
    const goalPkgs = synthesizeGoalPackages(deckObj, kbOpts.coreDna || {}, ocgCards, ocgScripts, activeBanlist);
    for (const gp of goalPkgs.slice(0, 4)) {
      const db = cloneDeck(deckObj);
      if (gp.kind === "counter-swap" && gp.removePkgId) {
        db.mainDeck = db.mainDeck.filter((c) => c.pkg !== gp.removePkgId || (locked.get(c.name.toLowerCase()) || 0) > 0);
        db.extraDeck = db.extraDeck.filter((c) => c.pkg !== gp.removePkgId || (locked.get(c.name.toLowerCase()) || 0) > 0);
      }
      let changed = false;
      const isCounterGoal = gp.kind === "turn0-counter" || gp.kind === "counter-swap";
      const toAddMain = [];
      for (const gm of gp.main || []) {
        const lim = getCardLimit(gm.id, activeBanlist, ocgCards);
        const ex = db.mainDeck.find((c) => Number(c.id) === Number(gm.id));
        const curCnt = ex ? (ex.count || 1) : 0;
        const need = Math.min(gm.count || 1, lim) - curCnt;
        if (need > 0) toAddMain.push({ gm, need });
      }
      const needTotal = toAddMain.reduce((a, x) => a + x.need, 0);
      // For compact decks (<= MIN_SIZE + 2), swap out lowest-usage unlocked non-starters instead of bloating 40->42c / 42->44c!
      if (isCounterGoal && needTotal > 0 && mainLen <= MIN_SIZE + 2) {
        const gpIdSet = new Set((gp.main || []).map((g) => Number(g.id)));
        const stapleIdSet = new Set((staplePool || []).map((s) => Number(s.id)));
        const deadOrder = new Map((cardTelemetry?.deadMain || []).map((x, idx) => [String(x.name || "").toLowerCase(), idx]));
        const curDbLen = () => db.mainDeck.reduce((a, c) => a + (c.count || 1), 0);
        while (curDbLen() + needTotal > MIN_SIZE) {
          const candidates = db.mainDeck
            .filter((c) => !gpIdSet.has(Number(c.id)) && (c.count || 1) > (locked.get(c.name.toLowerCase()) || 0))
            .map((c) => ({
              c,
              isDead: deadOrder.has(c.name.toLowerCase()) ? deadOrder.get(c.name.toLowerCase()) : 999,
              isStaple: stapleIdSet.has(Number(c.id)) ? 0 : 1,
              isStarter: isActiveEngineStarter(c.id, ocgCards, ocgScripts) ? 1 : 0,
            }))
            .sort((a, b) => (a.isStarter - b.isStarter) || (a.isDead - b.isDead) || (a.isStaple - b.isStaple));
          let cutOne = false;
          for (const cand of candidates) {
            const trial = cloneDeck(db);
            const tc = trial.mainDeck.find((x) => Number(x.id) === Number(cand.c.id));
            if (!tc) continue;
            tc.count -= 1;
            if (tc.count <= 0) trial.mainDeck = trial.mainDeck.filter((x) => x !== tc);
            if (!checkTargetClosure(deckObj, trial, ocgCards, ocgScripts).valid) continue;
            db.mainDeck = trial.mainDeck;
            cutOne = true;
            break;
          }
          if (!cutOne) break;
        }
      }
      for (const { gm, need } of toAddMain) {
        const ex = db.mainDeck.find((c) => Number(c.id) === Number(gm.id));
        const curM = db.mainDeck.reduce((a, c) => a + (c.count || 1), 0);
        const add = Math.min(need, Math.max(0, MAX_SIZE - curM));
        if (add > 0) { if (ex) ex.count += add; else db.mainDeck.push({ id: gm.id, name: gm.name, count: add }); changed = true; }
      }
      if (isCounterGoal && db.mainDeck.reduce((a, c) => a + (c.count || 1), 0) < MIN_SIZE) {
        addItemsRespectingLimit(db.mainDeck, staplePool, activeBanlist, ocgCards, MIN_SIZE);
      }
      const prot = getProtectedExtraNames(db, rankedPackages.map((x) => x.pkg));
      for (const ge of gp.extra || []) {
        const lim = getCardLimit(ge.id, activeBanlist, ocgCards);
        const ex = db.extraDeck.find((c) => Number(c.id) === Number(ge.id));
        const curCnt = ex ? (ex.count || 1) : 0;
        const need = Math.min(ge.count || 1, lim) - curCnt;
        for (let k = 0; k < need; k++) {
          const curE = db.extraDeck.reduce((a, c) => a + (c.count || 1), 0);
          if (curE >= 15) {
            const vic = db.extraDeck.find((e) => !prot.has(e.name.toLowerCase()) && (e.count || 1) > (locked.get(e.name.toLowerCase()) || 0) && !gp.extra.some((g2) => Number(g2.id) === Number(e.id)));
            if (!vic) break;
            vic.count -= 1;
            if (vic.count <= 0) db.extraDeck = db.extraDeck.filter((e) => e !== vic);
          }
          const curEx = db.extraDeck.find((c) => Number(c.id) === Number(ge.id));
          if (curEx) curEx.count += 1;
          else db.extraDeck.push({ id: ge.id, name: ge.name, count: 1 });
          changed = true;
        }
      }
      if (changed) {
        muts.push({ bucket: "goal", desc: `Goal[${gp.kind}] ${gp.label}`, deck: db, pkgId: gp.id });
      }
    }
  } catch {}

  // Verify every proposed mutation strictly respects banlist + immutable core + target-closure!
  return muts.filter((m) => {
    const v = validateDeckLegality(m.deck, activeBanlist, ocgCards);
    if (!v.legal) return false;
    for (const [k, minC] of locked.entries()) {
      const mC = m.deck.mainDeck.find((c) => c.name.toLowerCase() === k)?.count || 0;
      const eC = m.deck.extraDeck.find((c) => c.name.toLowerCase() === k)?.count || 0;
      if (mC + eC < minC) return false;
    }
    if (!checkTargetClosure(deckObj, m.deck, ocgCards, ocgScripts).valid) return false;
    return true;
  });
}

function writeYdk(deckObj, outYdkPath) {
  const lines = ["#created by Brew-Zero", "#main"];
  for (const c of deckObj.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) lines.push(String(c.id));
  lines.push("#extra");
  for (const c of deckObj.extraDeck || []) for (let i = 0; i < (c.count || 1); i++) lines.push(String(c.id));
  lines.push("!side", "");
  fs.writeFileSync(outYdkPath, lines.join("\n"), "utf8");
}

function selectMutationBatch(allMuts, rng, islandKey = "general", maxBatch = 6) {
  const shuffle = (arr) => [...arr].sort(() => rng() - 0.5);
  const picked = [];
  const pickedDescs = new Set();
  const take = (arr, n) => {
    for (const item of shuffle(arr)) {
      if (picked.length >= maxBatch || n <= 0) break;
      if (pickedDescs.has(item.desc)) continue;
      pickedDescs.add(item.desc);
      picked.push(item);
      n--;
    }
  };
  take(allMuts.filter((m) => m.bucket === "goal"), islandKey === "ftk-lock" ? 2 : 1);
  take(allMuts.filter((m) => m.bucket === "compress"), 1);
  if (islandKey !== "pure-counter") take(allMuts.filter((m) => m.bucket === "engine"), 1);
  take(allMuts.filter((m) => m.bucket === "ed"), 1);
  take(allMuts.filter((m) => m.bucket === "arch-tech"), 1);
  take(allMuts.filter((m) => m.bucket === "trim-ratio"), 1);
  take(allMuts, maxBatch - picked.length);
  return picked;
}

function calcSampleMeanAndVarMean(arr) {
  const n = arr.length;
  if (n === 0) return { mean: 0, varMean: 0 };
  const mean = arr.reduce((a, b) => a + b, 0) / n;
  if (n === 1) return { mean, varMean: 4.0 };
  const v = arr.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (n - 1);
  return { mean, varMean: v / n };
}

/**
 * Garnet-Safe Two-Stratum Exact Paired CRN Evaluator (Lean Theorems 7, 9, 10).
 * Scans SCAN_POOL seeds, partitions into Stratum A (changed card OR any Deck searcher/setter drawn)
 * and Stratum B (complement), runs BOTH baseDeck & candDeck in parallel via worker pools,
 * and returns exact unbiased deltaMatchEv, combinedSE, pairedT, lcb, and Soft-Pareto pairedMeta!
 */
async function evaluateBrewCandidateTwoStratum(label, baseDeck, candDeck, seedCore, g1Pool, g2Pool, opts = {}) {
  const evalHands = Math.max(4, Number(opts.hands || HANDS));
  const evalMs = Math.max(1000, Number(opts.ms || MS_PER_HAND));
  const evalSeedBase = Number(opts.seedBase || SEED);
  const bExp = expandDeckIds(baseDeck);
  const cExp = expandDeckIds(candDeck);
  const bProfBundle = buildMergedSolverProfile(bExp.mainDeckIds, bExp.extraDeckIds, ocgCards, ocgScripts);
  const cProfBundle = buildMergedSolverProfile(cExp.mainDeckIds, cExp.extraDeckIds, ocgCards, ocgScripts);
  const bDb = buildSlimDb(bExp.mainDeckIds, bExp.extraDeckIds, bProfBundle.deckProfile);
  const cDb = buildSlimDb(cExp.mainDeckIds, cExp.extraDeckIds, cProfBundle.deckProfile);
  const { relevantIds: relIds } = getRelevantStratumCardIds(baseDeck, candDeck, ocgCards, ocgScripts);
  const hasRel = relIds.size > 0;

  const coreMainIds = new Set((seedCore.main || []).map((c) => c.id));
  const coreAllNamesLower = [...new Set([...(seedCore.main || []).map((c) => c.name.toLowerCase()), ...(seedCore.extra || []).map((c) => c.name.toLowerCase())])];
  const SCAN_POOL = Math.max(160, evalHands * 12);
  const hitsRel = (arr) => arr.some((id) => relIds.has(id));

  const g1A = [], g1B = [];
  for (let i = 0; i < SCAN_POOL; i++) {
    const hSeed = evalSeedBase + 1000 + i * 131;
    const bD = drawShuffled(bExp.mainDeckIds, 9, hSeed);
    const cD = drawShuffled(cExp.mainDeckIds, 9, hSeed);
    const inA = hasRel && (hitsRel(bD.hand) || hitsRel(cD.hand) || bD.hand.join(",") !== cD.hand.join(","));
    const slot = { i, hSeed, bHand: bD.hand.slice(0, 5), cHand: cD.hand.slice(0, 5), wHts: (i % 2 === 0 ? [[]] : G1_BLIND_MIXES[i % G1_BLIND_MIXES.length]), isPure: i % 2 === 0 };
    if (inA) g1A.push(slot); else g1B.push(slot);
  }
  const g2A = [], g2B = [];
  for (let i = 0; i < SCAN_POOL; i++) {
    const hSeed = evalSeedBase + 40000 + i * 173;
    const bTr = simulateT1HtTrade(bExp.mainDeckIds, hSeed);
    const cTr = simulateT1HtTrade(cExp.mainDeckIds, hSeed);
    const inA = hasRel && (hitsRel(bTr.hand) || hitsRel(cTr.hand) || bTr.hand.join(",") !== cTr.hand.join(",") || bTr.htSpent !== cTr.htSpent);
    const slot = { i, hSeed, bTr, cTr };
    if (inA) g2A.push(slot); else g2B.push(slot);
  }

  const pickStrat = (A, B, budget) => {
    const pA = A.length / SCAN_POOL;
    if (A.length === 0) return { pA: 0, selA: [], selB: B.slice(0, budget) };
    if (B.length === 0) return { pA: 1, selA: A.slice(0, budget), selB: [] };
    const nB = Math.min(B.length, Math.max(2, Math.round(budget * 0.25)));
    const nA = Math.min(A.length, Math.max(2, budget - nB));
    return { pA, selA: A.slice(0, nA), selB: B.slice(0, Math.min(B.length, budget - nA)) };
  };
  const sg1 = pickStrat(g1A, g1B, evalHands);
  const sg2 = pickStrat(g2A, g2B, evalHands);

  const bG1Req = { mainDeck: bExp.mainDeckIds, extraDeck: bExp.extraDeckIds, azModelPath: UNIVERSAL_G1, cardsSubset: bDb.cardsSubset, scriptsSubset: bDb.scriptsSubset, deckProfile: bProfBundle.deckProfile };
  const cG1Req = { mainDeck: cExp.mainDeckIds, extraDeck: cExp.extraDeckIds, azModelPath: UNIVERSAL_G1, cardsSubset: cDb.cardsSubset, scriptsSubset: cDb.scriptsSubset, deckProfile: cProfBundle.deckProfile };
  const bG2Req = { mainDeck: bExp.mainDeckIds, extraDeck: bExp.extraDeckIds, deckProfile: bProfBundle.deckProfile, azModelPath: UNIVERSAL_G2 };
  const cG2Req = { mainDeck: cExp.mainDeckIds, extraDeck: cExp.extraDeckIds, deckProfile: cProfBundle.deckProfile, azModelPath: UNIVERSAL_G2 };

  const allG1Slots = [...sg1.selA.map((s) => ({ s, isA: true })), ...sg1.selB.map((s) => ({ s, isA: false }))];
  const g1Tasks = [];
  for (const { s } of allG1Slots) {
    const ds = [s.hSeed + 1, s.hSeed + 2, s.hSeed + 3, s.hSeed + 4];
    g1Tasks.push({ reqBase: bG1Req, handIds: s.bHand, worldHandtraps: s.wHts, maxMs: evalMs, seed: s.hSeed, deckSeeds: ds });
    g1Tasks.push({ reqBase: cG1Req, handIds: s.cHand, worldHandtraps: s.wHts, maxMs: evalMs, seed: s.hSeed, deckSeeds: ds });
  }
  const allG2Slots = [...sg2.selA.map((s) => ({ s, isA: true })), ...sg2.selB.map((s) => ({ s, isA: false }))];
  const g2Tasks = [];
  for (const { s } of allG2Slots) {
    const ds = [s.hSeed + 11, s.hSeed + 12, s.hSeed + 13, s.hSeed + 14];
    g2Tasks.push({ reqBase: bG2Req, handIds: s.bTr.hand, scenario: buildScenarioForSlot(s.i, s.bTr.htSpent, s.bTr.oppHtStripped), maxMs: evalMs, deckSeeds: ds, seed: s.hSeed });
    g2Tasks.push({ reqBase: cG2Req, handIds: s.cTr.hand, scenario: buildScenarioForSlot(s.i, s.cTr.htSpent, s.cTr.oppHtStripped), maxMs: evalMs, deckSeeds: ds, seed: s.hSeed });
  }

  const g1Snaps = await g1Pool.solveBatch(g1Tasks);
  const g2Snaps = await g2Pool.solveBatch(g2Tasks);

  const g1DiffA = [], g1DiffB = [], g1PureDiffs = [], g1HtDiffs = [];
  let cG1Sum = 0, cG1IntSum = 0, cG1Ftk = 0, cG1MaxBurn = 0, bBricks = 0, cBricks = 0;
  let totalObs = 0, coreOpenedObs = 0, coreUsedOnOpened = 0, coreReachedObs = 0;
  const reachedScores = [], unreachedScores = [];

  for (let k = 0; k < allG1Slots.length; k++) {
    const { s, isA } = allG1Slots[k];
    const bTop = (g1Snaps[2 * k]?.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
    const cTop = (g1Snaps[2 * k + 1]?.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
    const bSc = Number(bTop?.bestScore || 0), cSc = Number(cTop?.bestScore || 0);
    const bInt = Number(bTop?.evInt ?? bTop?.bestInt ?? 0), cInt = Number(cTop?.evInt ?? cTop?.bestInt ?? 0);
    if (bInt <= 0.2) bBricks++;
    if (cInt <= 0.2) cBricks++;
    if (cTop?.isFtk || Number(cTop?.ftkRate || 0) >= 0.5) cG1Ftk++;
    if (Number(cTop?.maxBurn || 0) > cG1MaxBurn) cG1MaxBurn = Number(cTop.maxBurn);
    const bNorm = Math.min(100, (bSc / 12.0) * 100);
    const cNorm = Math.min(100, (cSc / 12.0) * 100);
    cG1Sum += cSc; cG1IntSum += cInt;
    if (s.isPure) g1PureDiffs.push(cSc - bSc); else g1HtDiffs.push(cSc - bSc);
    if (isA) g1DiffA.push(0.50 * (cNorm - bNorm)); else g1DiffB.push(0.50 * (cNorm - bNorm));

    const opened = coreMainIds.size > 0 ? s.cHand.some((id) => coreMainIds.has(id)) : true;
    const played = didPlayCoreCard(cTop?.steps || [], cTop?.summary || "", coreAllNamesLower, coreAllNamesLower);
    totalObs++;
    if (played) { coreReachedObs++; reachedScores.push(cNorm); } else unreachedScores.push(cNorm);
    if (opened) { coreOpenedObs++; if (played) coreUsedOnOpened++; }
  }

  const g2DiffA = [], g2DiffB = [], g2RawDiffs = [];
  let cG2Sum = 0, cG2ClrSum = 0;
  for (let k = 0; k < allG2Slots.length; k++) {
    const { s, isA } = allG2Slots[k];
    const bEv = Number(g2Snaps[2 * k]?.evScore || 0);
    const cEv = Number(g2Snaps[2 * k + 1]?.evScore || 0);
    cG2Sum += cEv; cG2ClrSum += Number(g2Snaps[2 * k + 1]?.clearRate || 0);
    g2RawDiffs.push(cEv - bEv);
    if (isA) g2DiffA.push(0.50 * (cEv - bEv)); else g2DiffB.push(0.50 * (cEv - bEv));

    const cb = g2Snaps[2 * k + 1]?.best || {};
    const opened = coreMainIds.size > 0 ? s.cTr.hand.some((id) => coreMainIds.has(id)) : true;
    const played = didPlayCoreCard(cb.steps || [], cb.endboardSummary || "", coreAllNamesLower, coreAllNamesLower);
    totalObs++;
    if (played) { coreReachedObs++; reachedScores.push(cEv); } else unreachedScores.push(cEv);
    if (opened) { coreOpenedObs++; if (played) coreUsedOnOpened++; }
  }

  const mG1A = calcSampleMeanAndVarMean(g1DiffA), mG1B = calcSampleMeanAndVarMean(g1DiffB);
  const mG2A = calcSampleMeanAndVarMean(g2DiffA), mG2B = calcSampleMeanAndVarMean(g2DiffB);
  const pAG1 = sg1.pA, pBG1 = 1 - pAG1, pAG2 = sg2.pA, pBG2 = 1 - pAG2;
  const deltaMatchEv = +(pAG1 * mG1A.mean + pBG1 * mG1B.mean + pAG2 * mG2A.mean + pBG2 * mG2B.mean).toFixed(2);
  const totalVar = (pAG1 * pAG1 * mG1A.varMean) + (pBG1 * pBG1 * mG1B.varMean) + (pAG2 * pAG2 * mG2A.varMean) + (pBG2 * pBG2 * mG2B.varMean);
  const combinedSE = Math.max(0.25, Math.sqrt(Math.max(0, totalVar)));
  const pairedT = +(deltaMatchEv / combinedSE).toFixed(2);
  const lcb = +(deltaMatchEv - 0.5 * combinedSE).toFixed(3);

  const g1AvgScore = +(cG1Sum / Math.max(1, allG1Slots.length)).toFixed(2);
  const g1AvgInt = +(cG1IntSum / Math.max(1, allG1Slots.length)).toFixed(2);
  const g2AvgEv = +(cG2Sum / Math.max(1, allG2Slots.length)).toFixed(2);
  const matchEv = +(0.50 * Math.min(100, (g1AvgScore / 12.0) * 100) + 0.50 * g2AvgEv).toFixed(2);
  const coreReachedRate = totalObs > 0 ? coreReachedObs / totalObs : 0;
  const coreActiveUsageRate = coreOpenedObs > 0 ? coreUsedOnOpened / coreOpenedObs : coreReachedRate;
  const avg = (arr) => arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  const wAvg = avg(reachedScores), woAvg = avg(unreachedScores);
  const coreLift = (wAvg !== null && woAvg !== null) ? +(wAvg - woAvg).toFixed(2) : 0;
  const hasForeignEngine = (candDeck.packagesUsed || []).length > 0;
  const adj = computeSynergyAdjustedScore(matchEv, coreReachedRate, coreActiveUsageRate, coreLift, reachedScores.length, unreachedScores.length, hasForeignEngine);

  return {
    label,
    island: candDeck.island || "general",
    mainCount: cExp.mainDeckIds.length,
    extraCount: cExp.extraDeckIds.length,
    htCount: cProfBundle.uniProf.spendableT1Hts.reduce((acc, h) => acc + (candDeck.mainDeck.find((c) => c.id === h.id)?.count || 0), 0),
    g1AvgScore,
    g1AvgInt,
    g1Bricks: cBricks,
    g1FtkPct: Math.round((cG1Ftk / Math.max(1, allG1Slots.length)) * 100),
    g1MaxBurn: cG1MaxBurn,
    g2AvgEv,
    g2ClrPct: Math.round((cG2ClrSum / Math.max(1, allG2Slots.length)) * 100),
    matchEv,
    coreReachedPct: Math.round(coreReachedRate * 100),
    coreUsedPct: Math.round(coreActiveUsageRate * 100),
    coreLift,
    synergyEv: adj.synergyEv,
    penalty: adj.penalty,
    bonus: adj.bonus,
    lcb,
    pairedMeta: {
      twoStratum: true,
      pAG1: +pAG1.toFixed(3),
      pAG2: +pAG2.toFixed(3),
      deltaMatchEv,
      deltaG1Pure: g1PureDiffs.length ? +(g1PureDiffs.reduce((a, b) => a + b, 0) / g1PureDiffs.length).toFixed(2) : 0,
      deltaG1Ht: g1HtDiffs.length ? +(g1HtDiffs.reduce((a, b) => a + b, 0) / g1HtDiffs.length).toFixed(2) : 0,
      deltaG1Bricks: cBricks - bBricks,
      deltaG2Ev: g2RawDiffs.length ? +(g2RawDiffs.reduce((a, b) => a + b, 0) / g2RawDiffs.length).toFixed(2) : 0,
      combinedSE: +combinedSE.toFixed(2),
      pairedT,
    },
  };
}

function fmtRow(r) {
  const vTag = r.expandedCards?.length ? ` [VOCAB +${r.expandedCards.length}]` : "";
  const islTag = r.island && r.island !== "general" ? `[${r.island}] ` : "";
  const ftkTag = r.g1FtkPct > 0 ? ` | FTK=${r.g1FtkPct}%` : (r.g1MaxBurn >= 2000 ? ` | Burn=${r.g1MaxBurn}` : "");
  return `${islTag}${r.label}${vTag} (${r.mainCount}M/${r.extraCount}E, ${r.htCount} HT) => SYNERGY_EV=${r.synergyEv} (Match=${r.matchEv}, Pen=-${r.penalty}, Bon=+${r.bonus}) | Core[Reach=${r.coreReachedPct}%, Used=${r.coreUsedPct}%, Lift=${r.coreLift >= 0 ? "+" : ""}${r.coreLift}] | G1=${r.g1AvgScore} (${r.g1AvgInt} INT) | G2=${r.g2AvgEv} (${r.g2ClrPct}% Clr)${ftkTag}`;
}

async function main() {
  console.log(`=== BREW-ZERO: IMMUTABLE CORE -> FULL DECK EVOLUTION [${BREW_NAME}] ===`);
  console.log(`Solvers: G1=${path.basename(G1_EXE)} | G2=${path.basename(G2_EXE)} | Banlist=${activeBanlist.name}`);
  console.log(`Config: Size=${MIN_SIZE}-${MAX_SIZE} | Synergy=${SYNERGY_MODE} | Shells=${MAX_SHELLS} | FairIslands=${ISLAND_ELITES}x${FAIR_EVO_ROUNDS}r | CoEvo=${COEVO_CYCLES}c | Eval=${HANDS}G1+${HANDS}G2 @ ${MS_PER_HAND}ms | Threads=${THREADS} | Workers=${WORKERS}x${Math.max(1, Math.floor(THREADS / WORKERS))}t${FAIR_ONLY ? " | FAIR-ONLY" : ""}${USE_UNIVERSAL_BACKBONE ? ` | UNIVERSAL-V3(${path.basename(UNIVERSAL_G1)})` : ""}`);

  const seedCore = parseSeedCore(CORE_ARG, CORE_YDK ? path.resolve(ROOT, CORE_YDK) : "", ocgCards, ocgScripts, activeBanlist);
  if (seedCore.main.length === 0 && seedCore.extra.length === 0) {
    throw new Error("No valid immutable seed cards resolved!");
  }
  for (const w of seedCore.warnings) console.log(`  ⚠️ ${w}`);
  const coreFmt = (c) => c.flexible ? `${c.minCount}-${c.maxCount}x ${c.name} (start ${c.count}x)` : `${c.count}x ${c.name} (pinned)`;
  console.log(`Immutable Core: Main=[${seedCore.main.map(coreFmt).join(", ") || "none"}] | Extra=[${seedCore.extra.map(coreFmt).join(", ") || "none"}]`);

  const banlistHash = computeBanlistHash(activeBanlist);
  const knowledge = NO_KB ? null : loadBrewKnowledge(DEFAULT_KB_PATH);
  const engineIndex = loadEngineIndex(DEFAULT_INDEX_PATH, ocgCards, ocgScripts, activeBanlist);
  const dna = analyzeSeedCoreDna(seedCore, ocgCards, ocgScripts);
  const arch = discoverRelatedAndBridgeCards(dna, seedCore, ocgCards, ocgScripts, activeBanlist);
  const packages = getModularEnginePackages(ocgCards, ocgScripts, activeBanlist, { engineIndex, retestPruned: RETEST_PRUNED });
  const edPool = getSynergisticExtraDeckPool(dna, ocgCards, ocgScripts, activeBanlist, seedCore);
  const staples = getDefaultStaplePool(ocgCards, ocgScripts, activeBanlist);
  const { shells, rankedPackages, goalPackages } = assembleCandidateShells(
    seedCore, dna, arch, packages, edPool, staples, activeBanlist, ocgCards, ocgScripts,
    { maxShells: MAX_SHELLS, minSize: MIN_SIZE, maxSize: MAX_SIZE, synergyMode: SYNERGY_MODE, knowledge, banlistHash }
  );
  console.log(`DNA: setcodes=[${dna.setcodes.map((x) => "0x" + x.toString(16)).join(",")}] | Related=${arch.mainCandidates.length}M/${arch.extraCandidates.length}E | 2-Hop Bridges=${arch.bridgeMain.length}M/${arch.bridgeExtra.length}E | GoalPkgs=${(goalPackages || []).length} | EngineIndex=${packages.length} | KB=${knowledge ? `ON(runs=${knowledge.runs.length},hash=${banlistHash})` : "OFF"}`);
  for (const gp of (goalPackages || []).slice(0, 4)) console.log(`  [GOAL:${gp.kind}] ${gp.label}`);
  for (const ch of (arch.discoveredChains || []).slice(0, 4)) console.log(`  [BRIDGE] ${ch}`);

  const g1Daemon = new G1WorkerPool({ exePath: G1_EXE, rootDir: ROOT, threads: THREADS, workers: WORKERS, fuwalosTax });
  const g2Daemon = new G2WorkerPool({ exePath: G2_EXE, rootDir: ROOT, threads: THREADS, workers: WORKERS });
  let p1Rows = [];
  let p2Log = [];
  let p2KbEvents = [];
  let fairPlayoffRows = [];
  let metaBenchRows = [];
  let islandStates = {};
  let completedFairRound = 0;
  let bestDeck = null;
  let bestRes = null;
  let startCycle = 1;

  const outJsonPath = path.join(DECKS_DIR, `${BREW_NAME}-brew.json`);
  const outYdkPath = path.join(DECKS_DIR, `${BREW_NAME}-brew.ydk`);
  const reportPath = path.join(MODELS_DIR, `${BREW_NAME}-brew-report.md`);
  const statePath = path.join(MODELS_DIR, `${BREW_NAME}-brew.state.json`);
  const g1ModelPath = path.join(MODELS_DIR, `${BREW_NAME}-brew-g1.json`);
  const g2ModelPath = path.join(MODELS_DIR, `${BREW_NAME}-brew-g2.json`);

  const saveBrewState = (completedPhase1, completedCycle) => {
    try {
      const p1Summary = p1Rows.map((x) => {
        const r = x?.res || {};
        return {
          island: x?.shell?.island || r.island || "general",
          res: {
            label: r.label,
            island: r.island || x?.shell?.island || "general",
            mainCount: r.mainCount,
            extraCount: r.extraCount,
            htCount: r.htCount,
            synergyEv: r.synergyEv,
            matchEv: r.matchEv,
            penalty: r.penalty,
            bonus: r.bonus,
            coreOpenPct: r.coreOpenPct,
            coreReachedPct: r.coreReachedPct,
            coreUsedPct: r.coreUsedPct,
            coreLift: r.coreLift,
            g1AvgScore: r.g1AvgScore,
            g1AvgInt: r.g1AvgInt,
            g1FtkPct: r.g1FtkPct || 0,
            g1MaxBurn: r.g1MaxBurn || 0,
            g2AvgEv: r.g2AvgEv,
            g2ClrPct: r.g2ClrPct,
            g2OtkPct: r.g2OtkPct,
          },
        };
      });
      fs.writeFileSync(statePath, JSON.stringify({
        brewName: BREW_NAME,
        completedPhase1,
        completedFairRound,
        completedCycle,
        islandStates,
        fairPlayoffRows,
        metaBenchRows,
        bestRes,
        p1Summary,
        p2Log,
        updatedAt: new Date().toISOString(),
      }, null, 2), "utf8");
    } catch {}
  };

  let loadedState = null;
  if (RESUME && fs.existsSync(statePath) && fs.existsSync(outJsonPath)) {
    try { loadedState = JSON.parse(fs.readFileSync(statePath, "utf8")); } catch {}
  }

  try {
    // PHASE 1: Island-Diverse Successive Halving Multi-Shell MCTS Tournament (Strict Synergy Gate, 0% Neural Bias)
    if (loadedState && loadedState.completedPhase1) {
      bestDeck = JSON.parse(fs.readFileSync(outJsonPath, "utf8"));
      bestRes = loadedState.bestRes;
      p1Rows = (loadedState.p1Summary || []).map((x) => ({ shell: null, res: x.res }));
      p2Log = loadedState.p2Log || [];
      islandStates = loadedState.islandStates || {};
      fairPlayoffRows = loadedState.fairPlayoffRows || [];
      metaBenchRows = loadedState.metaBenchRows || [];
      completedFairRound = Number(loadedState.completedFairRound || 0);
      startCycle = Number(loadedState.completedCycle || 0) + 1;
      console.log(`\n[RESUME] Skipping Phase 1 (loaded champion ${bestDeck.mainCount}M/${bestDeck.extraCount}E, FairRound=${completedFairRound}/${FAIR_EVO_ROUNDS}, CoEvo=${startCycle}/${COEVO_CYCLES})`);
    } else if (shells.length > 3) {
      const screenHands = Math.max(2, Math.ceil(HANDS * 0.5));
      const screenMs = Math.max(1500, Math.round(MS_PER_HAND * 0.55));
      console.log(`\n--- PHASE 1A: ISLAND-DIVERSE SUCCESSIVE HALVING SCREEN (${shells.length} shells x ${screenHands}G1+${screenHands}G2 @ ${screenMs}ms) ---`);
      const screenRows = [];
      for (let i = 0; i < shells.length; i++) {
        const s = shells[i];
        const res = await evaluateDeckWithSynergy(s.deck.name, s.deck, seedCore, g1Daemon, g2Daemon, UNIVERSAL_G1, UNIVERSAL_G2, { hands: screenHands, ms: screenMs, seedBase: SEED });
        screenRows.push({ shell: s.deck, res });
        console.log(`  [1A ${i + 1}/${shells.length}] ${fmtRow(res)}`);
      }
      screenRows.sort((a, b) => b.res.synergyEv - a.res.synergyEv);
      // Select #1 shell from each distinct strategy island first (up to 4), then backfill by highest synergyEv
      const maxFinalists = Math.min(4, screenRows.length);
      const finalists = [];
      const seenIslands = new Set();
      const finalistIds = new Set();
      for (const row of screenRows) {
        const isl = row.shell.island || "general";
        if (seenIslands.has(isl)) continue;
        seenIslands.add(isl);
        finalists.push(row);
        finalistIds.add(row.shell.id);
        if (finalists.length >= maxFinalists) break;
      }
      for (const row of screenRows) {
        if (finalists.length >= maxFinalists) break;
        if (finalistIds.has(row.shell.id)) continue;
        finalists.push(row);
        finalistIds.add(row.shell.id);
      }
      console.log(`\n--- PHASE 1B: ISLAND-DIVERSE DEEP FINALS (${finalists.length} finalists across ${seenIslands.size} islands x ${HANDS}G1+${HANDS}G2 @ ${MS_PER_HAND}ms, fresh seeds) ---`);
      for (let i = 0; i < finalists.length; i++) {
        const f = finalists[i];
        const res = await evaluateDeckWithSynergy(f.shell.name, f.shell, seedCore, g1Daemon, g2Daemon, UNIVERSAL_G1, UNIVERSAL_G2, { hands: HANDS, ms: MS_PER_HAND, seedBase: SEED + 200000 });
        p1Rows.push({ shell: f.shell, res });
        console.log(`  [1B ${i + 1}/${finalists.length}] ${fmtRow(res)}`);
      }
      // Keep eliminated shells appended to p1Rows for report visibility
      p1Rows.sort((a, b) => b.res.synergyEv - a.res.synergyEv);
      bestDeck = cloneDeck(p1Rows[0].shell);
      bestRes = p1Rows[0].res;
      for (const sr of screenRows) {
        if (!finalistIds.has(sr.shell.id)) p1Rows.push({ shell: sr.shell, res: { ...sr.res, label: `[Screened] ${sr.res.label}` } });
      }
      console.log(`  🏆 PHASE 1 WINNER: ${fmtRow(bestRes)}`);
      bestDeck.id = `${BREW_NAME}-brew`;
      bestDeck.name = `${BREW_NAME} (Brew-Zero)`;
      fs.writeFileSync(outJsonPath, JSON.stringify(bestDeck, null, 2), "utf8");
      saveBrewState(true, 0);
    } else {
      console.log(`\n--- PHASE 1: MULTI-SHELL MCTS TOURNAMENT (${shells.length} legal shells) ---`);
      for (let i = 0; i < shells.length; i++) {
        const s = shells[i];
        const res = await evaluateDeckWithSynergy(s.deck.name, s.deck, seedCore, g1Daemon, g2Daemon, UNIVERSAL_G1, UNIVERSAL_G2);
        p1Rows.push({ shell: s.deck, res });
        console.log(`  [${i + 1}/${shells.length}] ${fmtRow(res)}`);
      }
      p1Rows.sort((a, b) => b.res.synergyEv - a.res.synergyEv);
      bestDeck = cloneDeck(p1Rows[0].shell);
      bestRes = p1Rows[0].res;
      console.log(`  🏆 PHASE 1 WINNER: ${fmtRow(bestRes)}`);
      bestDeck.id = `${BREW_NAME}-brew`;
      bestDeck.name = `${BREW_NAME} (Brew-Zero)`;
      fs.writeFileSync(outJsonPath, JSON.stringify(bestDeck, null, 2), "utf8");
      saveBrewState(true, 0);
    }

    // PHASE 2A: Equal-Budget Fair Multi-Island MAP-Elites Evolution
    // (Lean Theorems 7, 9, 10: Garnet-Safe Two-Stratum Paired CRN -> LCB Screen -> Disjoint Confirm + Soft-Pareto!)
    if (FAIR_EVO_ROUNDS > 0 && completedFairRound < FAIR_EVO_ROUNDS) {
      if (Object.keys(islandStates).length === 0) {
        const topByIsland = new Map();
        for (const row of p1Rows) {
          if (!row.shell) continue;
          const isl = row.shell.island || row.res.island || "general";
          if (!topByIsland.has(isl) || row.res.synergyEv > topByIsland.get(isl).res.synergyEv) {
            topByIsland.set(isl, { deck: cloneDeck(row.shell), res: row.res });
          }
        }
        const sortedIslands = [...topByIsland.entries()].sort((a, b) => b[1].res.synergyEv - a[1].res.synergyEv).slice(0, ISLAND_ELITES);
        for (const [isl, st] of sortedIslands) islandStates[isl] = st;
      }
      const activeIslandKeys = Object.keys(islandStates);
      if (activeIslandKeys.length > 0) {
        const screenMs = Math.max(1500, Math.round(MS_PER_HAND * 0.45));
        const screenHands = FAST ? Math.max(4, HANDS) : Math.max(6, HANDS);
        const confirmHands = FAST ? Math.max(4, HANDS) : Math.max(8, HANDS);
        console.log(`\n--- PHASE 2A: FAIR MAP-ELITES + LEAN TWO-STRATUM LCB CONFIRM (${activeIslandKeys.length} islands: ${activeIslandKeys.join(", ")} | rounds ${completedFairRound + 1}..${FAIR_EVO_ROUNDS} | Screen=${screenHands}h@${screenMs}ms -> Confirm=${confirmHands}h@${MS_PER_HAND}ms) ---`);
        const fairRng = makeSeededRng(SEED + 777);
        const maxBatch = FAST ? 4 : 6;
        for (let r = completedFairRound + 1; r <= FAIR_EVO_ROUNDS; r++) {
          const roundSeed = SEED + 250000 + r * 5003;
          console.log(`\n  [Fair Round ${r}/${FAIR_EVO_ROUNDS} | Screen seed=${roundSeed}]`);
          for (let islIdx = 0; islIdx < activeIslandKeys.length; islIdx++) {
            const isl = activeIslandKeys[islIdx];
            const st = islandStates[isl];
            const incRes = await evaluateDeckWithSynergy(`Incumbent R${r}`, st.deck, seedCore, g1Daemon, g2Daemon, UNIVERSAL_G1, UNIVERSAL_G2, { hands: HANDS, ms: MS_PER_HAND, seedBase: roundSeed });
            st.res = incRes;
            console.log(`    [INC ${isl}] ${fmtRow(incRes)}`);
            const allMuts = proposeBrewMutations(st.deck, seedCore, arch, rankedPackages, edPool, staples, fairRng, incRes.cardTelemetry, { knowledge, banlistHash, engineIndex, coreDna: dna, goalPackages }, isl);
            const batch = selectMutationBatch(allMuts, fairRng, isl, maxBatch);
            let finalist = null;
            for (const m of batch) {
              const scr = await evaluateBrewCandidateTwoStratum(m.desc, st.deck, m.deck, seedCore, g1Daemon, g2Daemon, { hands: screenHands, ms: screenMs, seedBase: roundSeed });
              const pm = scr.pairedMeta;
              console.log(`    [SCR ${isl} ${pm.deltaMatchEv >= 0 ? "+" : ""}${pm.deltaMatchEv} t=${pm.pairedT >= 0 ? "+" : ""}${pm.pairedT} lcb=${scr.lcb >= 0 ? "+" : ""}${scr.lcb} pA=${pm.pAG1}/${pm.pAG2}] ${m.desc}`);
              if (m.pkgId) p2KbEvents.push({ pkgId: m.pkgId, delta: pm.deltaMatchEv, coreLift: scr.coreLift, coreUsedPct: scr.coreUsedPct });
              const eligible = pm.deltaMatchEv >= 0.25 && pm.pairedT >= 0.75 && scr.penalty <= (incRes.penalty || 0) + 2.0;
              if (eligible && (!finalist || scr.lcb > finalist.scr.lcb || (scr.lcb === finalist.scr.lcb && pm.pairedT > finalist.scr.pairedMeta.pairedT))) {
                finalist = { m, scr };
              }
            }
            if (finalist) {
              const confSeed = SEED + 700000 + r * 10007 + islIdx * 997;
              const conf = await evaluateBrewCandidateTwoStratum(`${finalist.m.desc} [CONFIRM]`, st.deck, finalist.m.deck, seedCore, g1Daemon, g2Daemon, { hands: confirmHands, ms: MS_PER_HAND, seedBase: confSeed });
              const cpm = conf.pairedMeta;
              const gate = evaluateSoftParetoAcceptance(cpm, { minMatchEv: 0.35, minT: 1.25 });
              const ok = gate.accepted && conf.penalty <= (incRes.penalty || 0) + 2.0;
              console.log(`    [CONF ${isl} ${ok ? "✅" : "❌"} ${cpm.deltaMatchEv >= 0 ? "+" : ""}${cpm.deltaMatchEv} t=${cpm.pairedT >= 0 ? "+" : ""}${cpm.pairedT} G1P=${cpm.deltaG1Pure} G1H=${cpm.deltaG1Ht} Brk=${cpm.deltaG1Bricks} G2=${cpm.deltaG2Ev}] ${finalist.m.desc}${ok ? "" : " | BLOCKED: " + [...gate.reasons, ...(conf.penalty > (incRes.penalty || 0) + 2.0 ? [`penalty ${conf.penalty}>${incRes.penalty}`] : [])].join("; ")}`);
              if (ok) {
                st.deck = cloneDeck(finalist.m.deck);
                st.deck.id = `${BREW_NAME}-island-${isl}`;
                st.deck.name = `${BREW_NAME} (Brew-Zero | ${isl})`;
                st.deck.island = isl;
                st.deck.mainCount = st.deck.mainDeck.reduce((a, x) => a + Number(x.count ?? 1), 0);
                st.deck.extraCount = st.deck.extraDeck.reduce((a, x) => a + Number(x.count ?? 1), 0);
                st.res = conf;
                const islJson = path.join(DECKS_DIR, `${BREW_NAME}-island-${isl}.json`);
                const islYdk = path.join(DECKS_DIR, `${BREW_NAME}-island-${isl}.ydk`);
                fs.writeFileSync(islJson, JSON.stringify(st.deck, null, 2), "utf8");
                writeYdk(st.deck, islYdk);
                p2Log.push(`Fair R${r} [${isl}]: ✅ CONFIRMED **${finalist.m.desc}** (Δ=${cpm.deltaMatchEv >= 0 ? "+" : ""}${cpm.deltaMatchEv}, t=${cpm.pairedT}, ${st.deck.mainCount}M/${st.deck.extraCount}E)`);
                console.log(`    🏆 [${isl} R${r}] CONFIRMED: ${finalist.m.desc} (Δ=${cpm.deltaMatchEv >= 0 ? "+" : ""}${cpm.deltaMatchEv}, t=${cpm.pairedT})`);
              } else {
                p2Log.push(`Fair R${r} [${isl}]: Blocked finalist ${finalist.m.desc} at Disjoint Confirm (Δ=${cpm.deltaMatchEv}, t=${cpm.pairedT})`);
              }
            } else {
              p2Log.push(`Fair R${r} [${isl}]: No mutation passed LCB Screen gate.`);
              console.log(`    [${isl} R${r}] No mutation passed LCB Screen gate.`);
            }
          }
          completedFairRound = r;
          saveBrewState(true, 0);
        }
      }
    }

    // PHASE 2B: Fair Cross-Island Playoff (+ Optional --benchmark-meta Head-to-Head on Fresh CRN Seeds!)
    const playoffIslands = Object.entries(islandStates);
    if (playoffIslands.length > 0 && fairPlayoffRows.length === 0) {
      const playoffSeed = SEED + 400000;
      const poMode = `${USE_UNIVERSAL_BACKBONE ? "Universal v3 + " : ""}${PLAYOFF_WARMUP_GENS > 0 ? `PLAYOFF WARMUP ${PLAYOFF_WARMUP_GENS}g x ${PLAYOFF_WARMUP_HANDS}h @ ${PLAYOFF_WARMUP_MS}ms` : "Uniform MCTS"}`;
      console.log(`\n--- PHASE 2B: FAIR CROSS-ISLAND PLAYOFF (${playoffIslands.length} evolved islands x ${HANDS}G1+${HANDS}G2 @ ${PLAYOFF_MS}ms, CRN seed=${playoffSeed}, ${poMode}) ---`);
      const livePlayoff = [];
      let poIdx = 0;
      for (const [isl, st] of playoffIslands) {
        poIdx++;
        st.deck.id = `${BREW_NAME}-island-${isl}`;
        st.deck.name = `${BREW_NAME} (Brew-Zero | ${isl})`;
        const wm = await warmupTempPilotPair(st.deck, g1Daemon, g2Daemon, 900 + poIdx);
        let res;
        try {
          res = await evaluateDeckWithSynergy(`Island[${isl}] Final`, st.deck, seedCore, g1Daemon, g2Daemon, wm.g1Path, wm.g2Path, { hands: HANDS, ms: PLAYOFF_MS, seedBase: playoffSeed });
          if (res._exp) res._exp.cleanup();
        } finally {
          wm.cleanup();
        }
        livePlayoff.push({ isl, deck: st.deck, res });
        fairPlayoffRows.push({ island: isl, res });
        const islJson = path.join(DECKS_DIR, `${BREW_NAME}-island-${isl}.json`);
        const islYdk = path.join(DECKS_DIR, `${BREW_NAME}-island-${isl}.ydk`);
        fs.writeFileSync(islJson, JSON.stringify(st.deck, null, 2), "utf8");
        writeYdk(st.deck, islYdk);
        console.log(`  [PLAYOFF ${isl}] ${fmtRow(res)}`);
      }
      const playoffScore = (r) => +(r.matchEv - (r.penalty || 0)).toFixed(2);
      livePlayoff.sort((a, b) => (playoffScore(b.res) - playoffScore(a.res)) || (b.res.matchEv - a.res.matchEv));
      bestDeck = cloneDeck(livePlayoff[0].deck);
      bestDeck.id = `${BREW_NAME}-brew`;
      bestDeck.name = `${BREW_NAME} (Brew-Zero | ${livePlayoff[0].isl})`;
      bestDeck.island = livePlayoff[0].isl;
      bestRes = livePlayoff[0].res;
      console.log(`  🏆 OVERALL FAIR PLAYOFF WINNER: ${fmtRow(bestRes)}`);
      fs.writeFileSync(outJsonPath, JSON.stringify(bestDeck, null, 2), "utf8");

      if (BENCHMARK_META_ARG) {
        const metaIds = BENCHMARK_META_ARG.split(",").map((s) => s.trim()).filter(Boolean);
        console.log(`\n--- META BENCHMARK COMPARISON (Same CRN seed=${playoffSeed}, ${poMode}) ---`);
        let mIdx = 0;
        for (const mid of metaIds) {
          mIdx++;
          const mp = path.join(DECKS_DIR, mid.endsWith(".json") ? mid : `${mid}.json`);
          if (!fs.existsSync(mp)) { console.log(`  ⚠️ Benchmark deck not found: ${mp}`); continue; }
          const mDeck = JSON.parse(fs.readFileSync(mp, "utf8"));
          mDeck.island = "meta-benchmark";
          const wm = await warmupTempPilotPair(mDeck, g1Daemon, g2Daemon, 950 + mIdx);
          let mRes;
          try {
            mRes = await evaluateDeckWithSynergy(mDeck.name || mid, mDeck, seedCore, g1Daemon, g2Daemon, wm.g1Path, wm.g2Path, { hands: HANDS, ms: PLAYOFF_MS, seedBase: playoffSeed });
            if (mRes._exp) mRes._exp.cleanup();
          } finally {
            wm.cleanup();
          }
          const dMatch = +(bestRes.matchEv - mRes.matchEv).toFixed(2);
          metaBenchRows.push({ id: mid, label: mDeck.name || mid, res: mRes, deltaMatchEv: dMatch });
          console.log(`  [META ${dMatch >= 0 ? "WIN " : "LAG "}${dMatch >= 0 ? "+" : ""}${dMatch} MatchEV] ${fmtRow(mRes)}`);
        }
      }
      saveBrewState(true, 0);
    }

    // PHASE 2C: Joint Pilot <-> Brew Co-Evolution (optional when COEVO_CYCLES > 0 && !FAIR_ONLY)
    if (COEVO_CYCLES > 0 && startCycle <= COEVO_CYCLES && fs.existsSync(TRAINER_EXE)) {
      console.log(`\n--- PHASE 2C: PILOT <-> BREW CO-EVOLUTION (cycles ${startCycle}..${COEVO_CYCLES} | Persistent Replay + Best-of-Batch) ---`);
      if (!fs.existsSync(g1ModelPath) || !fs.existsSync(g2ModelPath)) {
        initBrewModels(outJsonPath, g1ModelPath, g2ModelPath);
      }
      const g1Buf = [];
      const g2Buf = [];
      const rng = makeSeededRng(SEED + 555);

      for (let c = startCycle; c <= COEVO_CYCLES; c++) {
        console.log(`\n  [Cycle ${c}/${COEVO_CYCLES}] Training pilot on current champion (${bestDeck.mainDeck.reduce((a, x) => a + x.count, 0)}M/${bestDeck.extraDeck.reduce((a, x) => a + x.count, 0)}E)...`);
        await runPilotBurst(bestDeck, g1ModelPath, g2ModelPath, g1Daemon, g2Daemon, c, g1Buf, g2Buf);

        // Re-evaluate incumbent with newly trained nets & gather fresh per-card telemetry!
        const incRes = await evaluateDeckWithSynergy(`Incumbent C${c}`, bestDeck, seedCore, g1Daemon, g2Daemon, g1ModelPath, g2ModelPath);
        if (incRes._exp) incRes._exp.cleanup();
        bestRes = incRes;
        console.log(`  [INC C${c}] ${fmtRow(bestRes)}`);

        const allMuts = proposeBrewMutations(bestDeck, seedCore, arch, rankedPackages, edPool, staples, rng, bestRes.cardTelemetry, { knowledge, banlistHash, engineIndex, coreDna: dna }, bestDeck.island || "general");
        const muts = selectMutationBatch(allMuts, rng, bestDeck.island || "general", 6);
        let winner = null;
        const evaledCandidates = [];
        for (const m of muts) {
          const res = await evaluateDeckWithSynergy(m.desc, m.deck, seedCore, g1Daemon, g2Daemon, g1ModelPath, g2ModelPath);
          const delta = +(res.synergyEv - bestRes.synergyEv).toFixed(2);
          console.log(`  [MUT C${c} ${delta >= 0 ? "+" : ""}${delta}] ${fmtRow(res)}`);
          evaledCandidates.push({ m, res, delta });
          if (m.pkgId) {
            p2KbEvents.push({ pkgId: m.pkgId, delta, coreLift: res.coreLift, coreUsedPct: res.coreUsedPct });
          }
          if (delta >= 0.50 && (!winner || res.synergyEv > winner.res.synergyEv)) {
            winner = { m, res, delta };
          }
        }
        if (winner) {
          const oldG1C = getModelCardVocabLen(g1ModelPath);
          const oldG2C = getModelCardVocabLen(g2ModelPath);
          if (winner.res._exp) {
            if (winner.res._exp.g1IsTemp && fs.existsSync(winner.res._exp.g1Path)) {
              const newG1C = getModelCardVocabLen(winner.res._exp.g1Path);
              fs.copyFileSync(winner.res._exp.g1Path, g1ModelPath);
              padBufferForExpandedVocab(g1Buf, oldG1C, newG1C);
            }
            if (winner.res._exp.g2IsTemp && fs.existsSync(winner.res._exp.g2Path)) {
              const newG2C = getModelCardVocabLen(winner.res._exp.g2Path);
              fs.copyFileSync(winner.res._exp.g2Path, g2ModelPath);
              padBufferForExpandedVocab(g2Buf, oldG2C, newG2C);
            }
          }
          bestDeck = cloneDeck(winner.m.deck);
          bestDeck.mainCount = bestDeck.mainDeck.reduce((a, x) => a + (x.count || 1), 0);
          bestDeck.extraCount = bestDeck.extraDeck.reduce((a, x) => a + (x.count || 1), 0);
          bestRes = winner.res;
          fs.writeFileSync(outJsonPath, JSON.stringify(bestDeck, null, 2), "utf8");
          p2Log.push(`Cycle ${c}: ✅ PROMOTED BEST-OF-${evaledCandidates.length} **${winner.m.desc}** (+${winner.delta} → SYNERGY_EV=${winner.res.synergyEv}, CoreUsed=${winner.res.coreUsedPct}%)`);
          console.log(`  🏆 [C${c}] PROMOTED BEST-OF-${evaledCandidates.length}: ${winner.m.desc} (+${winner.delta} → SYNERGY_EV=${winner.res.synergyEv})`);
        } else {
          console.log(`  [C${c}] No mutation cleared +0.50 Synergy EV threshold.`);
          for (const ec of evaledCandidates) p2Log.push(`Cycle ${c}: Rejected ${ec.m.desc} (${ec.delta >= 0 ? "+" : ""}${ec.delta})`);
        }
        // Clean up ALL temp expanded model files from this cycle
        for (const ec of evaledCandidates) { if (ec.res._exp) ec.res._exp.cleanup(); }
        saveBrewState(true, c);
      }
    }
  } finally {
    g1Daemon.close();
    g2Daemon.close();
  }

  bestDeck.mainCount = bestDeck.mainDeck.reduce((a, x) => a + (x.count || 1), 0);
  bestDeck.extraCount = bestDeck.extraDeck.reduce((a, x) => a + (x.count || 1), 0);
  const finalLeg = validateDeckLegality(bestDeck, activeBanlist, ocgCards);
  let kbSummaryLine = "disabled (--no-kb)";
  if (knowledge) {
    const kbRes = recordBrewRunToKnowledge(knowledge, {
      brewName: BREW_NAME,
      coreDna: dna,
      seedCore,
      banlistHash,
      p1Rows,
      p2Events: p2KbEvents,
      finalDeck: bestDeck,
      finalRes: bestRes,
    });
    saveBrewKnowledge(knowledge, DEFAULT_KB_PATH);
    kbSummaryLine = `updated ${kbRes.updatedPriors} DNA-scoped prior entries | verifiedBridge=${kbRes.bankedBridge ? "BANKED" : "none"} | totalRuns=${knowledge.runs.length} | banlistHash=${banlistHash}`;
    console.log(`  [KB] ${kbSummaryLine}`);
    const dnaTags = extractDnaBuckets(dna);
    const p1Med = p1Rows.length > 0 ? p1Rows.map((x) => x.res.synergyEv || 0).sort((a, b) => a - b)[Math.floor(p1Rows.length / 2)] : 0;
    let idxUpdates = 0;
    for (const row of p1Rows) {
      for (const pid of row.shell?.packagesUsed || []) {
        if (updateEngineViability(engineIndex, pid, dnaTags, { coreLift: row.res.coreLift, deltaEv: (row.res.synergyEv || 0) - p1Med, synergyEv: row.res.synergyEv }, banlistHash)) idxUpdates++;
      }
    }
    for (const ev of p2KbEvents) {
      if (updateEngineViability(engineIndex, ev.pkgId, dnaTags, { coreLift: ev.coreLift, deltaEv: ev.delta, synergyEv: bestRes.synergyEv }, banlistHash)) idxUpdates++;
    }
    saveEngineIndex(engineIndex, DEFAULT_INDEX_PATH);
    const vCount = (engineIndex.engines || []).filter((e) => e.status === "viable").length;
    const pCount = (engineIndex.engines || []).filter((e) => e.status === "pruned").length;
    console.log(`  [ENGINE-INDEX] updated ${idxUpdates} engine outcomes (viable=${vCount}, pruned=${pCount}, total=${engineIndex.engines.length})`);
  }
  fs.writeFileSync(outJsonPath, JSON.stringify(bestDeck, null, 2), "utf8");
  writeYdk(bestDeck, outYdkPath);

  const md = [
    `# Brew-Zero Report: ${BREW_NAME}`,
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Banlist:** ${activeBanlist.name} | **Final Legality:** ${finalLeg.legal ? "LEGAL" : "ILLEGAL: " + finalLeg.violations.join("; ")}`,
    `- **Synergy Mode:** \`${SYNERGY_MODE}\` | **Final Deck Size:** ${bestDeck.mainCount} Main / ${bestDeck.extraCount} Extra`,
    `- **Pilot Backbone:** ${USE_UNIVERSAL_BACKBONE ? `Universal AlphaZero v3 (\`${path.basename(UNIVERSAL_G1)}\` / \`${path.basename(UNIVERSAL_G2)}\`)` : "Uniform MCTS"}`,
    `- **Cross-Run Knowledge Update:** ${kbSummaryLine}`,
    `- **Immutable Core:** ${seedCore.main.map((c) => `${c.count}x ${c.name}`).concat(seedCore.extra.map((c) => `${c.count}x ${c.name} (ED)`)).join(", ")}`,
    `- **Final Score:** \`SYNERGY_EV=${bestRes.synergyEv}\` | \`MATCH_EV=${bestRes.matchEv}\` | Core Reach=${bestRes.coreReachedPct}% | Core Used=${bestRes.coreUsedPct}% | Core Lift=${bestRes.coreLift >= 0 ? "+" : ""}${bestRes.coreLift}`,
    "",
    "## Discovered Yugipedia Related Cards & 2-Hop Cross-Engine Bridges",
    `- **Tier-1 Related Main (${arch.mainCandidates.length}):** ${arch.mainCandidates.slice(0, 14).map((c) => c.name).join(", ") || "(none)"}`,
    `- **Tier-2 2-Hop Bridge Main (${arch.bridgeMain.length}):** ${arch.bridgeMain.slice(0, 12).map((c) => c.name).join(", ") || "(none)"}`,
    ...((arch.discoveredChains || []).length > 0 ? arch.discoveredChains.slice(0, 8).map((ch) => `- Chain: \`${ch}\``) : ["- (No multi-hop GY/series chains triggered)"]),
    "",
    "## Phase 1: Island-Diverse Multi-Shell MCTS Tournament",
    "| Rank | Island | Shell | Size | SYNERGY_EV | Match EV | Reach | Used | Lift | G1 Score | G2 EV | FTK% |",
    "| :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
    ...p1Rows.map((x, idx) => `| ${idx + 1} | ${x.res.island || x.shell?.island || "general"} | ${x.res.label} | ${x.res.mainCount}M/${x.res.extraCount}E | **${x.res.synergyEv}** | ${x.res.matchEv} | ${x.res.coreReachedPct}% | ${x.res.coreUsedPct}% | ${x.res.coreLift >= 0 ? "+" : ""}${x.res.coreLift} | ${x.res.g1AvgScore} | ${x.res.g2AvgEv} | ${x.res.g1FtkPct || 0}% |`),
    "",
    ...(fairPlayoffRows.length > 0 ? [
      "## Phase 2B: Fair MAP-Elites Island Playoff",
      "| Island | Size | SYNERGY_EV | Match EV | G1 Score | G2 EV | Clear% | FTK% |",
      "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
      ...fairPlayoffRows.map((p) => `| ${p.island} | ${p.res.mainCount}M/${p.res.extraCount}E | **${p.res.synergyEv}** | ${p.res.matchEv} | ${p.res.g1AvgScore} | ${p.res.g2AvgEv} | ${p.res.g2ClrPct}% | ${p.res.g1FtkPct || 0}% |`),
      "",
    ] : []),
    ...(metaBenchRows.length > 0 ? [
      "## Meta Benchmark Comparison",
      "| Meta Benchmark | Size | Match EV | Winner Δ Match EV | G1 Score | G2 EV | Clear% | FTK% |",
      "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
      ...metaBenchRows.map((mb) => `| ${mb.label} (\`${mb.id}\`) | ${mb.res.mainCount}M/${mb.res.extraCount}E | ${mb.res.matchEv} | **${mb.deltaMatchEv >= 0 ? "+" : ""}${mb.deltaMatchEv}** | ${mb.res.g1AvgScore} | ${mb.res.g2AvgEv} | ${mb.res.g2ClrPct}% | ${mb.res.g1FtkPct || 0}% |`),
      "",
    ] : []),
    "## Phase 2: Evolution Log",
    ...(p2Log.length > 0 ? p2Log.map((l) => `- ${l}`) : ["- (No evolution rounds executed)"]),
    "",
    "## Card Impact Telemetry (MVPs & Low-Usage Slots)",
    `- **MVPs:** ${(bestRes.cardTelemetry?.mvpCards || []).map((x) => `${x.name} (play=${Math.round(x.playRate * 100)}%, n=${x.played})`).join(", ") || "(none)"}`,
    `- **Low-Usage Main Candidates:** ${(bestRes.cardTelemetry?.deadMain || []).map((x) => `${x.name} (play=${Math.round(x.playRate * 100)}%, drawn=${x.drawn})`).join(", ") || "(none)"}`,
    `- **Unused Unlocked Extra:** ${(bestRes.cardTelemetry?.deadExtra || []).map((x) => x.name).join(", ") || "(none)"}`,
    "",
    "## Final Main Deck (" + bestDeck.mainCount + ")",
    ...bestDeck.mainDeck.map((c) => `- ${c.count}x ${c.name}`),
    "",
    "## Final Extra Deck (" + bestDeck.extraCount + ")",
    ...bestDeck.extraDeck.map((c) => `- ${c.count}x ${c.name}`),
    "",
  ];
  fs.writeFileSync(reportPath, md.join("\n"), "utf8");

  console.log(`\n=== BREW-ZERO COMPLETE: ${finalLeg.legal ? "LEGAL" : "ILLEGAL"} (${bestDeck.mainCount}M/${bestDeck.extraCount}E) | SYNERGY_EV=${bestRes.synergyEv} ===`);
  console.log(`  JSON:   ${outJsonPath}`);
  console.log(`  YDK:    ${outYdkPath}`);
  console.log(`  Report: ${reportPath}`);

  if (GRADUATE) {
    console.log(`\n--- GRADUATING WINNER INTO FULL TRAIN-DECK PIPELINE ---`);
    const grad = spawnSync(process.execPath, [
      path.join(ROOT, "scripts", "train-deck.mjs"),
      "--deck", `${BREW_NAME}-brew`,
      "--tag", "brew-grad",
      "--discover-tech",
      "--resume",
      "--threads", String(THREADS),
    ], { cwd: ROOT, stdio: "inherit" });
    if (grad.status === 42) {
      console.log(`\n⏸️  [BREW GRADUATION PAUSED] Re-run with --resume --graduate to continue training cleanly.`);
      process.exit(0);
    }
    if (grad.status !== 0) process.exit(grad.status || 1);
  }
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
