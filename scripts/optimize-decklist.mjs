// Witchcrafter-Zero Stage D (Tier 1 + Tier 2): Unified Going-1st + Going-2nd Decklist Optimizer
// Evaluates ratio changes, cuts, deck-size adjustments, handtrap density, AND brand-new tech cards
// (via exact function-preserving neural vocab expansion + optional inline transfer fine-tune) on BOTH:
//   - Going-1st vs realistic Blind Multi-World Meta Handtraps (native/ocg_live_solver_v4.exe)
//   - Going-2nd vs Dec 2026 Tier 1-3 Modern Meta Endboards coupled with Turn-1 HT trades (native/ocg_going_second_v3.exe)
//
// Usage:
//   node scripts/optimize-decklist.mjs --deck witchcrafter-endymion --mode eval --hands 8 --ms 5000
//   node scripts/optimize-decklist.mjs --deck witchcrafter-endymion --try-cut "Forbidden Crown" --hands 10 --ms 6000
//   node scripts/optimize-decklist.mjs --deck witchcrafter-endymion --mutate "-Forbidden Crown,-Forbidden Crown,+Effect Veiler,+Triple Tactics Talent" --hands 10 --ms 6000
//   node scripts/optimize-decklist.mjs --deck witchcrafter-endymion --optimize --rounds 6 --hands 8 --ms 5000 --out data/decks/witchcrafter-endymion-optimized.json
//   node scripts/optimize-decklist.mjs --deck witchcrafter-endymion --discover-tech --swap-out "Forbidden Crown" --hands 8 --ms 5000 --finetune-gens 2

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getMetaBoardPresets } from "../src/going-second-engine.mjs";
import { buildMergedSolverProfile, T1_SPENDABLE_HT_IDS, T1_DRAW_HT_IDS } from "../src/universal-deck-profiler.mjs";
import { buildUniversalOpponentPool, buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";
import { expandModelForNewCards } from "../src/model-vocab-expander.mjs";
import { loadBanlist, getCardLimit, validateDeckLegality } from "../src/md-banlist.mjs";
import { canDeckSummonExtraCard } from "../src/synergy-graph.mjs";
import {
  drawShuffledInvariant,
  analyzeSeedCoreDna,
  discoverRelatedAndBridgeCards,
  getProtectedExtraNames,
  getTangibleTechCandidates,
  getMatchingMechanicBridges,
  getModularEnginePackages,
  getSynergisticExtraDeckPool,
  getDefaultStaplePool,
  proposeEngineLevelMutations,
  buildCompressedDeck,
} from "../src/engine-catalog.mjs";
import { loadEngineIndex, DEFAULT_INDEX_PATH, RACE_CODE_TO_TAG } from "../src/autonomous-engine-miner.mjs";
import { synthesizeGoalPackages } from "../src/goal-package-synthesizer.mjs";
import {
  extractDeckQueries,
  checkTargetClosure,
  isActiveEngineStarter,
  isDeckAccessibleChange,
  evaluateSoftParetoAcceptance,
  getRelevantStratumCardIds,
} from "../src/deck-invariants.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const MODELS_DIR = path.join(ROOT, "data", "models");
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
          : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v3.exe"))
            ? path.join(ROOT, "native", "ocg_live_solver_v3.exe")
            : path.join(ROOT, "native", "ocg_live_solver.exe");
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
const TYPE_EXTRA_MASK = 0x40 | 0x2000 | 0x800000 | 0x4000000;
const DEFAULT_TECH_POOL = [
  "Forbidden Droplet",
  "Super Polymerization",
  "Triple Tactics Thrust",
  "Effect Veiler",
  "Ghost Ogre & Snow Rabbit",
  "Book of Moon",
  "Crossout Designator",
  "Bystial Druiswurm",
  "Dominus Impulse",
  "Ghost Belle & Haunted Mansion",
  "Nibiru, the Primal Being",
  "Dark Ruler No More",
  "Mulcharmy Purulia",
  "A Bao A Qu, the Lightless Shadow",
  "Accesscode Talker",
  "Knightmare Phoenix",
  "Underworld Goddess of the Closed World",
  "Super Starslayer TY-PHON - Sky Crisis",
];

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const DECK_ID = getFlag("deck", "witchcrafter-endymion");
const TRY_CUT = getFlag("try-cut", "").trim();
const MUTATE_SPEC = getFlag("mutate", "").trim();
const DISCOVER_TECH = hasFlag("discover-tech");
const ALLOW_BLOAT = hasFlag("allow-bloat");
const RESUME = hasFlag("resume");
const TECH_POOL_ARG = getFlag("tech-pool", "").trim();
const SWAP_OUT = getFlag("swap-out", "").trim();
const TECH_COPIES = Math.max(1, Math.min(3, Number(getFlag("tech-copies", "2"))));
const HAS_FT_FLAG = args.includes("--finetune-gens");
const FINETUNE_GENS = HAS_FT_FLAG ? Math.max(0, Number(getFlag("finetune-gens", "0"))) : (DISCOVER_TECH ? 1 : 0);
const FINETUNE_HANDS = Math.max(1, Number(getFlag("finetune-hands", "4")));
const FINETUNE_MS = Math.max(1500, Number(getFlag("finetune-ms", "3000")));
const FINETUNE_LR = Math.max(1e-6, Number(getFlag("finetune-lr", "0.0003")));
const BANLIST_PATH = getFlag("banlist", "").trim();
const NO_BANLIST = hasFlag("no-banlist");
const CORE_LOCK_ARG = getFlag("core-lock", "").trim();
const MODE = hasFlag("optimize")
  ? "optimize"
  : DISCOVER_TECH
    ? "discover-tech"
    : (TRY_CUT || MUTATE_SPEC)
      ? "compare"
      : getFlag("mode", "eval").toLowerCase();
const HANDS = Math.max(2, Number(getFlag("hands", "8")));
const CONFIRM_HANDS = Math.max(4, Number(getFlag("confirm-hands", String(HANDS))));
const TEST_HANDS = Math.max(6, Number(getFlag("test-hands", String(Math.max(8, HANDS)))));
const MS_PER_HAND = Math.max(1500, Number(getFlag("ms", "5000")));
const ROUNDS = Math.max(1, Number(getFlag("rounds", "6")));
const G1_WEIGHT = Math.max(0, Math.min(1, Number(getFlag("g1-weight", "0.50"))));
const SEED = Number(getFlag("seed", "20261219"));
// Disjoint 3-Split Seed Ranges (Lean Theorem 3: disjoint_screen_confirm / disjoint_confirm_test)
const SCREEN_SEED_BASE = SEED;
const CONFIRM_SEED_BASE = SEED + 500000;
const TEST_SEED_BASE = SEED + 900000;
const THREADS = Math.max(1, Number(getFlag("threads", String(Math.min(6, Math.max(4, os.cpus().length))))));
const OUT_PATH = getFlag("out", "").trim();

function autoResolveModel(explicitFlag, candidates) {
  if (explicitFlag) {
    const p = path.resolve(ROOT, explicitFlag);
    return fs.existsSync(p) ? p : null;
  }
  for (const rel of candidates) {
    const p = path.join(MODELS_DIR, rel);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const G1_MODEL = autoResolveModel(getFlag("g1-model", ""), [
  `${DECK_ID}-az-v3-selene.best.json`,
  `${DECK_ID}-az-v3-ht2.best.json`,
  `${DECK_ID}-az-v3-ht.best.json`,
  `${DECK_ID}-az-b-ht.best.json`,
  `${DECK_ID}-az-v2.best.json`,
  `${DECK_ID}-az.best.json`,
]);
const G2_MODEL = autoResolveModel(getFlag("g2-model", ""), [
  `${DECK_ID}-az-v3-g2b.best.json`,
  `${DECK_ID}-az-v3-g2.best.json`,
  `${DECK_ID}-az-c-g2.best.json`,
]);

const deckPath = path.join(ROOT, "data", "decks", `${DECK_ID}.json`);
const baseDeck = JSON.parse(fs.readFileSync(deckPath, "utf8"));
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
const activeBanlist = loadBanlist({ lflistPath: BANLIST_PATH, ocgCards, disabled: NO_BANLIST });
const coreLockedMin = new Map();
for (const tok of CORE_LOCK_ARG.split(",").map((s) => s.trim()).filter(Boolean)) {
  const m = /^(.+?)(?::(\d+))?$/.exec(tok);
  if (m) coreLockedMin.set(m[1].trim().toLowerCase(), m[2] ? Math.max(1, Number(m[2])) : 1);
}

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
const MODERN_META_IDS = ["branded-chaos", "sacred-beast", "yummy", "blitzclique", "unchained", "dracotail", "rikka", "mitsurugi"];
const MODERN_PRESETS = ALL_PRESETS.filter((p) => MODERN_META_IDS.includes(p.id));
const SYSTEM_IDS = [12580477, 55144522, 53129443, 83764718, 19613556, 70095154, 32909498, 89631139, 14558127, 10045474, 27204311, 94145021, 23434538, 42141493, 84192580, 59438930, 26932788, 70088809, 97204936, 93125329];
const IMPERM_ID = 10045474;
const GENERIC_SPELL_FUEL = 70368879;
const UNKNOWN_HT_POOL = [14558127, 97268402, 94145021, 59438930, 27204311, 23434538, 70088809, 70368879];
const OPP_GENERIC_EXTRA = [29301450, 93125329, 97204936, 97204936, 97204936, 97204936];

function makeSeededRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function expandDeckIds(deckObj) {
  const mainDeckIds = [], extraDeckIds = [];
  for (const c of deckObj.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) mainDeckIds.push(c.id);
  for (const c of deckObj.extraDeck || []) for (let i = 0; i < (c.count || 1); i++) extraDeckIds.push(c.id);
  return { mainDeckIds, extraDeckIds };
}

function cloneDeck(deckObj) {
  return {
    ...deckObj,
    mainDeck: (deckObj.mainDeck || []).map((c) => ({ ...c })),
    extraDeck: (deckObj.extraDeck || []).map((c) => ({ ...c })),
  };
}

function findCardEntryByName(name) {
  const low = String(name || "").trim().toLowerCase();
  if (!low) return null;
  const hit = Object.entries(ocgCards).find(([, c]) => (c?.n || "").toLowerCase() === low && !c.al)
    || Object.entries(ocgCards).find(([, c]) => (c?.n || "").toLowerCase() === low);
  if (!hit) return null;
  const id = Number(hit[0]);
  const c = hit[1];
  const isExtra = (Number(c?.t || 0) & TYPE_EXTRA_MASK) !== 0;
  return { id, name: c.n, isExtra };
}

function applyMutation(deckObj, mutSpec) {
  const d = cloneDeck(deckObj);
  const tokens = String(mutSpec || "").split(/,(?=\s*[+-])/).map((s) => s.trim()).filter(Boolean);
  for (const tok of tokens) {
    const sign = tok[0];
    const name = tok.slice(1).trim();
    const low = name.toLowerCase();
    if (sign !== "-" && sign !== "+") continue;
    if (sign === "-") {
      const minKeep = coreLockedMin.get(low) || 0;
      const mEntry = d.mainDeck.find((c) => c.name.toLowerCase() === low);
      if (mEntry) {
        if ((mEntry.count || 1) <= minKeep) continue;
        mEntry.count = (mEntry.count || 1) - 1;
        if (mEntry.count <= 0) d.mainDeck = d.mainDeck.filter((c) => c !== mEntry);
        continue;
      }
      const eEntry = d.extraDeck.find((c) => c.name.toLowerCase() === low);
      if (eEntry) {
        if ((eEntry.count || 1) <= minKeep) continue;
        eEntry.count = (eEntry.count || 1) - 1;
        if (eEntry.count <= 0) d.extraDeck = d.extraDeck.filter((c) => c !== eEntry);
      }
    } else {
      const info = findCardEntryByName(name);
      if (!info) continue;
      const lim = getCardLimit(info.id, activeBanlist, ocgCards);
      if (lim <= 0) continue;
      const isExtra = Boolean(info.isExtra);
      const targetList = isExtra ? d.extraDeck : d.mainDeck;
      const entry = targetList.find((c) => c.name.toLowerCase() === low);
      if (entry) {
        if ((entry.count || 1) < lim) {
          if (isExtra) {
            const extraLen = d.extraDeck.reduce((a, c) => a + (c.count || 1), 0);
            if (extraLen < 15) entry.count = (entry.count || 1) + 1;
          } else {
            entry.count = (entry.count || 1) + 1;
          }
        }
      } else {
        if (isExtra) {
          const extraLen = d.extraDeck.reduce((a, c) => a + (c.count || 1), 0);
          if (extraLen < 15) d.extraDeck.push({ id: info.id, name: info.name, count: 1 });
        } else {
          d.mainDeck.push({ id: info.id, name: info.name, count: 1 });
        }
      }
    }
  }
  return d;
}

const _modelCache = new Map();
function loadCachedModel(modelPath) {
  if (!modelPath || !fs.existsSync(modelPath)) return null;
  if (!_modelCache.has(modelPath)) {
    _modelCache.set(modelPath, JSON.parse(fs.readFileSync(modelPath, "utf8")));
  }
  return _modelCache.get(modelPath);
}

function prepareTempModelsForDeck(deckObj, baseG1Path, baseG2Path) {
  const deckCardNames = [
    ...new Set([
      ...(deckObj.mainDeck || []).map((c) => c.name),
      ...(deckObj.extraDeck || []).map((c) => c.name),
    ]),
  ];
  const tempFiles = [];
  const makeSlot = (basePath, tag) => {
    if (!basePath) return { path: "", isTemp: false, addedCards: [] };
    const baseObj = loadCachedModel(basePath);
    if (!baseObj) return { path: "", isTemp: false, addedCards: [] };
    const vocabSet = new Set((baseObj.cardVocab || []).map((n) => String(n).toLowerCase()));
    const missing = deckCardNames.filter((n) => n && !vocabSet.has(n.toLowerCase()));
    if (missing.length === 0) return { path: basePath, isTemp: false, addedCards: [] };
    const exp = expandModelForNewCards(baseObj, missing, { ocgCards, seed: SEED });
    if (exp.addedCards.length === 0) return { path: basePath, isTemp: false, addedCards: [] };
    const rand = Math.floor(Math.random() * 1e9).toString(36);
    const tmpPath = path.join(os.tmpdir(), `opt_exp_${tag}_${process.pid}_${Date.now()}_${rand}.json`);
    fs.writeFileSync(tmpPath, JSON.stringify(exp.model), "utf8");
    tempFiles.push(tmpPath);
    return { path: tmpPath, isTemp: true, addedCards: exp.addedCards };
  };
  const g1 = makeSlot(baseG1Path, "g1");
  const g2 = makeSlot(baseG2Path, "g2");
  const cleanup = () => {
    for (const f of tempFiles) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
    }
  };
  const expandedCards = [...new Set([...g1.addedCards, ...g2.addedCards])];
  return { g1, g2, expandedCards, cleanup };
}

// Race-proof Going-1st Daemon (native/ocg_live_solver_v3.exe)
class G1Daemon {
  constructor() {
    this.proc = null; this.runId = 0; this.buf = ""; this.pending = null;
    this._spawn();
  }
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
            const res = this.pending.resolve;
            clearTimeout(this.pending.timer);
            this.pending = null;
            res(snap);
          }
        } catch {}
      }
    });
    child.on("exit", () => {
      if (this.proc !== child) return;
      this.proc = null;
      if (this.pending) {
        const res = this.pending.resolve;
        clearTimeout(this.pending.timer);
        this.pending = null;
        res({ options: [], rollouts: 0 });
      }
    });
  }
  async solveHand(reqBase, handIds, worldHandtraps, maxMs, seed, deckSeeds, exportSamples = false) {
    this._spawn();
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return { options: [], rollouts: 0 };
    const activeChild = this.proc;
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) {
          this.pending = null;
          this.close();
          resolve({ options: [], rollouts: 0 });
        }
      }, maxMs + 12000);
      this.pending = { runId: myId, resolve, timer };
      const req = {
        ...reqBase,
        cmd: "solve",
        runId: myId,
        resetTT: true,
        hand: handIds,
        prefixResponsesBase64: [],
        committedMacroSteps: 0,
        oppHandtraps: [],
        worldHandtraps,
        maxDepth: 40,
        threads: THREADS,
        maxMs,
        streamCheckpointsMs: [maxMs],
        fuwalosDrawTax: fuwalosTax,
        allowTopdeckDraws: true,
        exportAzSamples: exportSamples,
        azCPuct: 1.65,
        seed,
        deckSeeds,
      };
      try { activeChild.stdin.write(JSON.stringify(req) + "\n"); }
      catch {
        clearTimeout(timer);
        if (this.pending && this.pending.runId === myId) this.pending = null;
        this.close();
        resolve({ options: [], rollouts: 0 });
      }
    });
  }
  close() {
    const old = this.proc;
    this.proc = null;
    if (old) {
      try { old.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n"); } catch {}
      try { old.kill(); } catch {}
    }
  }
}

// Race-proof Going-2nd Daemon (native/ocg_going_second_v2.exe)
class G2Daemon {
  constructor() {
    this.proc = null; this.runId = 0; this.buf = ""; this.pending = null; this.readyPromise = null;
    this._spawn();
  }
  _spawn() {
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) return;
    this.buf = "";
    let resolveReady;
    const child = spawn(G2_EXE, [ROOT, "--daemon"], { windowsHide: true });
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
          const o = JSON.parse(line);
          if (o.type === "ready" && resolveReady) { resolveReady(); resolveReady = null; }
          else if (this.pending && o.type === "g2_snapshot" && o.done) {
            const res = this.pending.resolve;
            clearTimeout(this.pending.timer);
            this.pending = null;
            res(o);
          }
        } catch {}
      }
    });
    child.on("exit", () => {
      if (this.proc !== child) return;
      this.proc = null;
      if (resolveReady) { resolveReady(); resolveReady = null; }
      if (this.pending) {
        const res = this.pending.resolve;
        clearTimeout(this.pending.timer);
        this.pending = null;
        res({ evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0 });
      }
    });
  }
  async solve(reqBase, handIds, scenario, maxMs, deckSeeds, exportSamples = false, seed = 0) {
    this._spawn();
    await this.readyPromise;
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      return { evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0 };
    }
    const activeChild = this.proc;
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) {
          this.pending = null;
          this.close();
          resolve({ evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0 });
        }
      }, maxMs + 15000);
      this.pending = { runId: myId, resolve, timer };
      const req = {
        ...reqBase,
        runId: myId,
        hand: handIds,
        worldOppBoards: scenario.worldOppBoards,
        oppProfiles: scenario.oppProfiles,
        deckSeeds,
        maxMs,
        threads: THREADS,
        azCPuct: 1.65,
        exportAzSamples: exportSamples,
        ...(seed ? { seed } : {}),
      };
      try { activeChild.stdin.write(JSON.stringify(req) + "\n"); }
      catch {
        clearTimeout(timer);
        if (this.pending && this.pending.runId === myId) this.pending = null;
        this.close();
        resolve({ evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0 });
      }
    });
  }
  close() {
    const old = this.proc;
    this.proc = null;
    if (old) {
      try { old.stdin.write(JSON.stringify({ cmd: "quit" }) + "\n"); } catch {}
      try { old.kill(); } catch {}
    }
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
      htSpent++;
      spentHtIds.push(cid);
      continue;
    }
    if (htSpent < 2 && cid === IMPERM_ID && rng() < 0.60) {
      htSpent++;
      spentHtIds.push(cid);
      continue;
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
    // Crippled post-2-HT board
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
      // Half-board after 1 Turn-1 HT (1 boss + 0-1 trap + trimmed GY follow-up)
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
    // Full Dec 2026 Tier 1-3 Meta Endboard!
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

async function inlineTransferFinetune(mainDeckIds, extraDeckIds, deckProfile, cardsSubset, scriptsSubset, g1Exp, g2Exp, g1Daemon, g2Daemon) {
  if (FINETUNE_GENS <= 0 || !fs.existsSync(TRAINER_EXE)) return;
  if (!g1Exp.isTemp && !g2Exp.isTemp) return;
  for (let fg = 1; fg <= FINETUNE_GENS; fg++) {
    if (g1Exp.isTemp && g1Daemon && G1_WEIGHT > 0) {
      const reqBase = {
        mainDeck: mainDeckIds, extraDeck: extraDeckIds,
        azModelPath: g1Exp.path, cardsSubset, scriptsSubset, deckProfile,
      };
      const samples = [];
      for (let i = 0; i < FINETUNE_HANDS; i++) {
        const fSeed = SEED + 900000 + fg * 1009 + i * 79;
        const { hand } = drawShuffled(mainDeckIds, 5, fSeed);
        const wHts = G1_BLIND_MIXES[(fg + i) % G1_BLIND_MIXES.length];
        const dSeeds = [fSeed + 1, fSeed + 2, fSeed + 3, fSeed + 4];
        const snap = await g1Daemon.solveHand(reqBase, hand, wHts, FINETUNE_MS, fSeed, dSeeds, true);
        if (Array.isArray(snap.azSamples)) samples.push(...snap.azSamples);
      }
      if (samples.length > 0) {
        const tmpJsonl = path.join(os.tmpdir(), `opt_ft_g1_${process.pid}_${Date.now()}_${fg}.jsonl`);
        try {
          fs.writeFileSync(tmpJsonl, samples.map((s) => JSON.stringify(s)).join("\n") + "\n", "utf8");
          execFileSync(TRAINER_EXE, ["train", g1Exp.path, tmpJsonl, "1", String(FINETUNE_LR)], { stdio: "ignore" });
        } finally {
          try { if (fs.existsSync(tmpJsonl)) fs.unlinkSync(tmpJsonl); } catch {}
        }
      }
    }
    if (g2Exp.isTemp && g2Daemon && G1_WEIGHT < 1) {
      const reqBase = {
        mainDeck: mainDeckIds, extraDeck: extraDeckIds,
        deckProfile, azModelPath: g2Exp.path,
      };
      const samples = [];
      for (let i = 0; i < FINETUNE_HANDS; i++) {
        const fSeed = SEED + 950000 + fg * 1031 + i * 83;
        const { hand, htSpent, oppHtStripped } = simulateT1HtTrade(mainDeckIds, fSeed);
        const scen = buildScenarioForSlot(fg * 10 + i, htSpent, oppHtStripped);
        const dSeeds = [fSeed + 11, fSeed + 12, fSeed + 13, fSeed + 14];
        const snap = await g2Daemon.solve(reqBase, hand, scen, FINETUNE_MS, dSeeds, true, fSeed);
        if (Array.isArray(snap.azSamples)) samples.push(...snap.azSamples);
      }
      if (samples.length > 0) {
        const tmpJsonl = path.join(os.tmpdir(), `opt_ft_g2_${process.pid}_${Date.now()}_${fg}.jsonl`);
        try {
          fs.writeFileSync(tmpJsonl, samples.map((s) => JSON.stringify(s)).join("\n") + "\n", "utf8");
          execFileSync(TRAINER_EXE, ["train", g2Exp.path, tmpJsonl, "1", String(FINETUNE_LR)], { stdio: "ignore" });
        } finally {
          try { if (fs.existsSync(tmpJsonl)) fs.unlinkSync(tmpJsonl); } catch {}
        }
      }
    }
  }
}

async function evaluateCandidateDeck(label, deckObj, g1Daemon, g2Daemon) {
  const { mainDeckIds, extraDeckIds } = expandDeckIds(deckObj);
  const { deckProfile, uniProf } = buildMergedSolverProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);

  // Build slimDB subset for G1 solver
  const allIds = new Set([...mainDeckIds, ...extraDeckIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
  const cardsSubset = {}, scriptsSubset = {};
  for (const id of allIds) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }

  // Per-card live impact telemetry (drives Dead-Brick Cuts, Dead-ED Swaps, & Auto-Swap D2!)
  const cardStats = new Map();
  const ensureStat = (name, isExtra) => {
    const k = name.toLowerCase();
    let s = cardStats.get(k);
    if (!s) { s = { name, isExtra, drawn: 0, played: 0, scoreSum: 0, scoreN: 0 }; cardStats.set(k, s); }
    return s;
  };
  for (const c of deckObj.mainDeck || []) ensureStat(c.name, false);
  for (const c of deckObj.extraDeck || []) ensureStat(c.name, true);
  const recordTelemetry = (handIds, steps, summaryStr, normScore, spentHtIds = [], isG1 = false) => {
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
    const stepText = (steps || []).map((st) => typeof st === "string" ? st : `${st.actionType || ""} ${st.cardName || ""} ${st.label || ""}`).join(" | ").toLowerCase();
    const sumLow = String(summaryStr || "").toLowerCase();
    for (const [k, s] of cardStats.entries()) {
      if (stepText.includes(k) || sumLow.includes(k) || liveG1HtNames.has(k)) s.played++;
    }
  };

  const exp = prepareTempModelsForDeck(deckObj, G1_MODEL, G2_MODEL);
  let g1ScoreSum = 0, g1IntSum = 0, g1Bricks = 0;
  let g2EvSum = 0, g2OtkSum = 0, g2ClrSum = 0, g2Mp2Sum = 0, htSpentSum = 0;
  try {
    if (FINETUNE_GENS > 0 && (exp.g1.isTemp || exp.g2.isTemp)) {
      await inlineTransferFinetune(mainDeckIds, extraDeckIds, deckProfile, cardsSubset, scriptsSubset, exp.g1, exp.g2, g1Daemon, g2Daemon);
    }

    if (g1Daemon && G1_WEIGHT > 0) {
      const reqBase = {
        mainDeck: mainDeckIds, extraDeck: extraDeckIds,
        azModelPath: exp.g1.path || "", cardsSubset, scriptsSubset, deckProfile,
      };
      for (let i = 0; i < HANDS; i++) {
        const hSeed = SEED + 1000 + i * 131;
        const { hand } = drawShuffled(mainDeckIds, 5, hSeed);
        const wHts = G1_BLIND_MIXES[i % G1_BLIND_MIXES.length];
        const dSeeds = [hSeed + 1, hSeed + 2, hSeed + 3, hSeed + 4];
        const snap = await g1Daemon.solveHand(reqBase, hand, wHts, MS_PER_HAND, hSeed, dSeeds, false);
        const top = (snap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
        const sc = Number(top?.bestScore || 0);
        const evInt = Number(top?.evInt ?? top?.bestInt ?? 0);
        if (evInt <= 0.2) g1Bricks++;
        g1ScoreSum += sc;
        g1IntSum += evInt;
        recordTelemetry(hand, top?.steps || [], top?.summary || "", Math.min(100, (sc / 12.0) * 100), [], true);
      }
    }

    if (g2Daemon && G1_WEIGHT < 1) {
      const reqBase = {
        mainDeck: mainDeckIds, extraDeck: extraDeckIds,
        deckProfile, azModelPath: exp.g2.path || "",
      };
      for (let i = 0; i < HANDS; i++) {
        const hSeed = SEED + 40000 + i * 173;
        const { hand, htSpent, spentHtIds, oppHtStripped } = simulateT1HtTrade(mainDeckIds, hSeed);
        htSpentSum += htSpent;
        const scen = buildScenarioForSlot(i, htSpent, oppHtStripped);
        const dSeeds = [hSeed + 11, hSeed + 12, hSeed + 13, hSeed + 14];
        const snap = await g2Daemon.solve(reqBase, hand, scen, MS_PER_HAND, dSeeds, false, hSeed);
        const ev = Number(snap.evScore || 0);
        g2EvSum += ev;
        g2OtkSum += Number(snap.otkRate || 0);
        g2ClrSum += Number(snap.clearRate || 0);
        g2Mp2Sum += Number(snap.avgMp2Int || 0);
        const b = snap.best || {};
        recordTelemetry(hand, b.steps || [], b.endboardSummary || "", ev, spentHtIds);
      }
    }
  } finally {
    exp.cleanup();
  }

  const g1AvgScore = +(g1ScoreSum / HANDS).toFixed(2);
  const g1AvgInt = +(g1IntSum / HANDS).toFixed(2);
  const g1Norm = Math.min(100, +(g1AvgScore / 12.0 * 100).toFixed(2));
  const g2AvgEv = +(g2EvSum / HANDS).toFixed(2);
  const matchEv = +((G1_WEIGHT * g1Norm) + ((1 - G1_WEIGHT) * g2AvgEv)).toFixed(2);

  const totalObs = Math.max(1, (G1_WEIGHT > 0 ? HANDS : 0) + (G1_WEIGHT < 1 ? HANDS : 0));
  const statRows = [...cardStats.values()].map((s) => {
    const playRate = s.drawn > 0 ? +(s.played / s.drawn).toFixed(2) : +(s.played / totalObs).toFixed(2);
    const avgScoreWhenDrawn = s.scoreN > 0 ? +(s.scoreSum / s.scoreN).toFixed(1) : null;
    const minKeep = coreLockedMin.get(s.name.toLowerCase()) || 0;
    const entry = (s.isExtra ? deckObj.extraDeck : deckObj.mainDeck).find((c) => c.name.toLowerCase() === s.name.toLowerCase());
    const isUnlocked = Boolean(entry && (entry.count || 1) > minKeep);
    return { ...s, playRate, avgScoreWhenDrawn, isUnlocked };
  });
  const deadMain = statRows.filter((s) => !s.isExtra && s.isUnlocked).sort((a, b) => ((b.drawn >= 1 ? 1 : 0) - (a.drawn >= 1 ? 1 : 0)) || (a.playRate - b.playRate) || ((a.avgScoreWhenDrawn || 0) - (b.avgScoreWhenDrawn || 0)));
  const deadExtra = statRows.filter((s) => s.isExtra && s.isUnlocked && s.played === 0);
  const mvpCards = statRows.filter((s) => s.played >= 1).sort((a, b) => (b.playRate - a.playRate) || (b.played - a.played)).slice(0, 8);
  const cardTelemetry = { all: statRows, deadMain: deadMain.slice(0, 8), deadExtra: deadExtra.slice(0, 6), mvpCards };

  return {
    label,
    mainCount: mainDeckIds.length,
    htCount: uniProf.spendableT1Hts.reduce((acc, h) => acc + (deckObj.mainDeck.find((c) => c.id === h.id)?.count || 0), 0),
    g1AvgScore,
    g1AvgInt,
    g1Bricks,
    g1Norm,
    g2AvgEv,
    g2OtkPct: Math.round((g2OtkSum / HANDS) * 100),
    g2ClrPct: Math.round((g2ClrSum / HANDS) * 100),
    g2AvgMp2: +(g2Mp2Sum / HANDS).toFixed(2),
    avgT1HtSpent: +(htSpentSum / HANDS).toFixed(2),
    matchEv,
    cardTelemetry,
    expandedCards: exp.expandedCards,
  };
}

const ENGINE_INDEX = loadEngineIndex(DEFAULT_INDEX_PATH, ocgCards, ocgScripts, activeBanlist);
const MODULAR_PACKAGES = getModularEnginePackages(ocgCards, ocgScripts, activeBanlist, { engineIndex: ENGINE_INDEX });
const STAPLE_POOL = getDefaultStaplePool(ocgCards, ocgScripts, activeBanlist);

function rankSwappableExtraVictims(deckObj, cardTelemetry, coreDna, protectedEd) {
  const canCutEd = (c) => (c.count || 1) > (coreLockedMin.get(c.name.toLowerCase()) || 0);
  const deadSet = new Set((cardTelemetry?.deadExtra || []).map((x) => x.name.toLowerCase()));
  const raceLocks = new Set((coreDna?.locks?.raceLocks || []).map((r) => String(r).toUpperCase().replace(/[^A-Z0-9]/g, "")));
  const primarySet = new Set(coreDna?.primarySetcodes || []);
  const normRaceOf = (id) => {
    try {
      const key = BigInt(ocgCards?.[String(id)]?.ra || "0").toString();
      return (RACE_CODE_TO_TAG[key] || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    } catch { return ""; }
  };
  const isArchEd = (id) => (ocgCards?.[String(id)]?.sc || []).some((sc) => primarySet.has(Number(sc) & 0xfff));

  const swappable = (deckObj?.extraDeck || []).filter((c) => canCutEd(c) && !protectedEd.has(c.name.toLowerCase()));
  if (swappable.length === 0) return (deckObj?.extraDeck || []).filter((c) => canCutEd(c));

  const scored = swappable.map((c, idx) => {
    const low = c.name.toLowerCase();
    const isDead = deadSet.has(low);
    const inArch = isArchEd(c.id);
    const rc = normRaceOf(c.id);
    const violatesLock = raceLocks.size > 0 && rc && !raceLocks.has(rc);
    let tier = 5;
    if (violatesLock && isDead) tier = 0;      // off-lock AND unused -> cut first!
    else if (!inArch && isDead) tier = 1;      // generic non-archetype AND unused (e.g. Muckraker)
    else if (violatesLock) tier = 2;           // off-lock (e.g. I:P before S:P via idx)
    else if (isDead) tier = 3;                 // unused archetype ED
    else if (!inArch) tier = 4;                // other generic non-protected ED
    return { c, tier, idx };
  });
  scored.sort((a, b) => (a.tier - b.tier) || (b.idx - a.idx));
  return scored.map((x) => x.c);
}

function rankSwappableMainVictims(deckObj, cardTelemetry, coreDna, htIds, breakerIds) {
  const statMap = new Map();
  for (const d of (cardTelemetry?.all || cardTelemetry?.deadMain || [])) {
    statMap.set(d.name.toLowerCase(), {
      playRate: Number(d.playRate ?? 1),
      avgScoreWhenDrawn: d.avgScoreWhenDrawn == null ? null : Number(d.avgScoreWhenDrawn),
      scoreN: Number(d.scoreN ?? d.drawn ?? 0),
    });
  }
  // Precompute Deck-searchable targets matched by any anchored query from ANOTHER card in the deck.
  const deckTargetIds = new Set();
  const allSrcIds = new Set([
    ...(deckObj?.mainDeck || []).map((c) => Number(c.id)),
    ...(deckObj?.extraDeck || []).map((c) => Number(c.id)),
  ]);
  for (const srcId of allSrcIds) {
    const qs = extractDeckQueries(srcId, ocgCards, ocgScripts);
    for (const q of qs) {
      if (!q.hasSpecificAnchor) continue;
      for (const mc of (deckObj?.mainDeck || [])) {
        const tid = Number(mc.id);
        if (tid !== srcId && q.matchesCard(tid)) deckTargetIds.add(tid);
      }
    }
  }
  const removable = (deckObj?.mainDeck || []).filter((c) => (c.count || 1) > (coreLockedMin.get(c.name.toLowerCase()) || 0));
  const scored = removable.map((c) => {
    const low = c.name.toLowerCase();
    const isStarter = isActiveEngineStarter(c.id, ocgCards, ocgScripts);
    const isT1Ht = htIds.has(c.id);
    const isPkg = Boolean(c.pkg);
    const isUniqueToolboxTarget = (c.count || 1) === 1 && deckTargetIds.has(Number(c.id));
    const st = statMap.get(low);
    let tier = 4;
    if (!isStarter && !isT1Ht && !isPkg && !isUniqueToolboxTarget) tier = 0; // non-starter surplus flex/floaters
    else if (!isStarter && isT1Ht && (c.count || 1) >= 2) tier = 1;          // surplus 2-3x Turn-1 HTs
    else if (!isStarter) tier = 2;                                           // 1-of HTs, unique 1-of toolbox targets, non-starter pkg
    else if (isStarter && (c.count || 1) >= 3) tier = 3;                     // redundant 3rd copy of unlocked starter
    const scoreVal = (st && st.scoreN >= 2 && st.avgScoreWhenDrawn != null) ? st.avgScoreWhenDrawn : 50;
    const playRate = st ? st.playRate : 1;
    return { c, tier, scoreVal, playRate };
  });
  scored.sort((a, b) => (a.tier - b.tier) || (a.scoreVal - b.scoreVal) || ((b.c.count || 1) - (a.c.count || 1)) || (a.playRate - b.playRate));
  return scored.map((x) => x.c);
}

async function confirmCandidateAdaptive(label, baseDeck, candDeck, g1Daemon, g2Daemon, confSeed) {
  const r1 = await evaluateCandidatePairedFull(label, baseDeck, candDeck, g1Daemon, g2Daemon, { hands: CONFIRM_HANDS, seedBase: confSeed });
  const g1 = evaluateSoftParetoAcceptance(r1.pairedMeta);
  if (g1.accepted) return { res: r1, gate: g1, extended: false };
  const pm1 = r1.pairedMeta;
  const nearMiss = pm1.deltaMatchEv >= 0.80 && pm1.pairedT >= 0.85 && pm1.pairedT < 1.35
    && pm1.deltaG1Pure >= -0.50 && pm1.deltaG1Ht >= -0.45 && pm1.deltaG1Bricks <= 1 && pm1.deltaG2Ev >= -3.50;
  if (!nearMiss) return { res: r1, gate: g1, extended: false };

  console.log(`  [CONF EXTEND] Near-miss (Δ=+${pm1.deltaMatchEv}, t=${pm1.pairedT}) -> running +${CONFIRM_HANDS} fresh disjoint hands...`);
  const r2 = await evaluateCandidatePairedFull(`${label} [EXT]`, baseDeck, candDeck, g1Daemon, g2Daemon, { hands: CONFIRM_HANDS, seedBase: confSeed + 500003 });
  const pm2 = r2.pairedMeta;
  const deltaMatchEv = +((pm1.deltaMatchEv + pm2.deltaMatchEv) / 2).toFixed(2);
  const combinedSE = +(Math.sqrt(pm1.combinedSE * pm1.combinedSE + pm2.combinedSE * pm2.combinedSE) / 2).toFixed(2);
  const pairedT = +(deltaMatchEv / Math.max(0.05, combinedSE)).toFixed(2);
  const deltaG1Pure = +((pm1.deltaG1Pure + pm2.deltaG1Pure) / 2).toFixed(2);
  const deltaG1Ht = +((pm1.deltaG1Ht + pm2.deltaG1Ht) / 2).toFixed(2);
  const deltaG2Ev = +((pm1.deltaG2Ev + pm2.deltaG2Ev) / 2).toFixed(2);
  const deltaG1Bricks = Math.round((pm1.deltaG1Bricks + pm2.deltaG1Bricks) / 2);
  const combinedPm = {
    ...pm1,
    hands: pm1.hands + pm2.hands,
    nPure: pm1.nPure + pm2.nPure,
    nHt: pm1.nHt + pm2.nHt,
    deltaG1Pure,
    deltaG1Ht,
    deltaG1Bricks,
    deltaG2Ev,
    deltaMatchEv,
    combinedSE,
    pairedT,
    extended: true,
  };
  const combinedRes = {
    ...r2,
    label: `${label} [EXTENDED ${combinedPm.hands}h]`,
    g1AvgScore: +((r1.g1AvgScore + r2.g1AvgScore) / 2).toFixed(2),
    g1AvgInt: +((r1.g1AvgInt + r2.g1AvgInt) / 2).toFixed(2),
    g1Bricks: r1.g1Bricks + r2.g1Bricks,
    g2AvgEv: +((r1.g2AvgEv + r2.g2AvgEv) / 2).toFixed(2),
    g2ClrPct: Math.round((r1.g2ClrPct + r2.g2ClrPct) / 2),
    g2OtkPct: Math.round((r1.g2OtkPct + r2.g2OtkPct) / 2),
    g2AvgMp2: +((r1.g2AvgMp2 + r2.g2AvgMp2) / 2).toFixed(2),
    matchEv: +((r1.matchEv + r2.matchEv) / 2).toFixed(2),
    baseMatchEv: +((r1.baseMatchEv + r2.baseMatchEv) / 2).toFixed(2),
    pairedMeta: combinedPm,
  };
  const g2 = evaluateSoftParetoAcceptance(combinedPm, { minMatchEv: 0.45, minT: 1.45 });
  return { res: combinedRes, gate: g2, extended: true };
}

function proposeCandidateMutations(deckObj, cardTelemetry = null, rng = Math.random) {
  const { mainDeckIds, extraDeckIds } = expandDeckIds(deckObj);
  const { uniProf: prof } = buildMergedSolverProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
  const htIds = new Set(prof.spendableT1Hts.map((h) => h.id));
  const breakerIds = new Set(prof.g2Breakers.map((b) => b.id));
  const mainLen = mainDeckIds.length;
  const muts = [];
  const canCut = (c) => (c.count || 1) > (coreLockedMin.get(c.name.toLowerCase()) || 0);
  const canAdd = (c) => (c.count || 1) < getCardLimit(c.id, activeBanlist, ocgCards);

  const seedLike = { main: deckObj.mainDeck, extra: deckObj.extraDeck };
  const dna = analyzeSeedCoreDna(seedLike, ocgCards, ocgScripts);
  let archSeed = seedLike;
  let archDna = dna;
  if (coreLockedMin.size > 0) {
    const coreMain = (deckObj.mainDeck || []).filter((c) => coreLockedMin.has(c.name.toLowerCase()));
    const coreExtra = (deckObj.extraDeck || []).filter((c) => coreLockedMin.has(c.name.toLowerCase()));
    let scopedExtra = coreExtra;
    if (coreMain.length > 0) {
      const mainSc = new Set();
      for (const cm of coreMain) {
        for (const sc of (ocgCards?.[String(cm.id)]?.sc || [])) mainSc.add(Number(sc) & 0xfff);
      }
      if (mainSc.size > 0) {
        scopedExtra = coreExtra.filter((c) => (ocgCards?.[String(c.id)]?.sc || []).some((sc) => mainSc.has(Number(sc) & 0xfff)));
      }
    }
    const coreOnlySeed = { main: coreMain, extra: scopedExtra };
    const coreOnlyDna = analyzeSeedCoreDna(coreOnlySeed, ocgCards, ocgScripts);
    if ((coreOnlyDna.primarySetcodes || []).length > 0 || (coreOnlyDna.setcodes || []).length > 0) {
      archSeed = coreOnlySeed;
      archDna = coreOnlyDna;
    }
  }
  const arch = discoverRelatedAndBridgeCards(archDna, archSeed, ocgCards, ocgScripts, activeBanlist);
  const protectedEd = getProtectedExtraNames(deckObj, MODULAR_PACKAGES);
  const edPool = getSynergisticExtraDeckPool(dna, ocgCards, ocgScripts, activeBanlist, seedLike);

  // 1. ENGINE-LEVEL MUTATIONS: Cut Engine | Replace Engine -> Non-Engine Staples | Swap Engine A -> B | Add Engine!
  const engineMuts = proposeEngineLevelMutations(deckObj, {
    packages: MODULAR_PACKAGES,
    coreDna: dna,
    seedCore: seedLike,
    archCards: arch,
    edPool,
    staplePool: STAPLE_POOL,
    banlist: activeBanlist,
    ocgCards,
    ocgScripts,
    minSize: 40,
    maxSize: 60,
    lockedMap: coreLockedMin,
    deadExtraNames: (cardTelemetry?.deadExtra || []).map((x) => x.name),
    rng,
  });
  for (const em of engineMuts) {
    muts.push({ desc: em.desc, spec: `ENGINE:${em.kind}:${em.desc}`, deck: em.deck, priority: 1 });
  }

  // 2. Telemetry-guided Dead-Brick Cuts (ANY unlocked Main Deck card — including bloated 3-of spells/monsters!)
  const rankedMainVictims = rankSwappableMainVictims(deckObj, cardTelemetry, dna, htIds, breakerIds);
  const deadMainObjs = rankedMainVictims.slice(0, 4);
  if (mainLen > 40) {
    for (const dm of (cardTelemetry?.deadMain || []).slice(0, 3)) {
      muts.push({ desc: `Brick Cut -1 ${dm.name} (play=${Math.round(dm.playRate * 100)}%)`, spec: `-${dm.name}`, priority: 2 });
    }
    for (const c of deckObj.mainDeck) {
      const isBloated3 = mainLen > 42 && (c.count || 1) >= 3 && canCut(c) && !c.pkg;
      if (((c.count || 1) >= 2 && canCut(c) && (htIds.has(c.id) || breakerIds.has(c.id))) || isBloated3) {
        muts.push({ desc: `Cut 1x ${c.name}`, spec: `-${c.name}`, priority: 3 });
      }
    }
  }

  // 2b. Missing Tier-1 Archetype / Related Cards (0-copy cards first so Syncretism/Escape/Chamber/Kamura are never truncated!)
  const curCountOf = (name) => deckObj.mainDeck.find((c) => c.name.toLowerCase() === name.toLowerCase())?.count || 0;
  const missingArch = (arch.mainCandidates || []).filter((a) => {
    const cur = curCountOf(a.name);
    return cur < Math.min(a.limit || 3, getCardLimit(a.id, activeBanlist, ocgCards));
  }).sort((a, b) => {
    const aZero = curCountOf(a.name) === 0 ? 0 : 1;
    const bZero = curCountOf(b.name) === 0 ? 0 : 1;
    return aZero - bZero;
  });
  let archIdx = 0;
  for (const cand of missingArch.slice(0, 14)) {
    if (deadMainObjs.length > 0) {
      let victim = deadMainObjs[archIdx % deadMainObjs.length];
      if (victim.name.toLowerCase() === cand.name.toLowerCase()) {
        victim = deadMainObjs.find((v) => v.name.toLowerCase() !== cand.name.toLowerCase()) || null;
      }
      if (victim) {
        muts.push({ desc: `Arch Swap -1 ${victim.name} -> +1 ${cand.name}`, spec: `-${victim.name},+${cand.name}`, priority: 2 });
      }
      archIdx++;
    }
    if (mainLen < 60) {
      muts.push({ desc: `Arch Add +1x ${cand.name}`, spec: `+${cand.name}`, priority: 2 });
    }
  }

  // 2c. Synthesized Producer->Consumer Mechanic Bridges & Tangible Non-Archetypal Techs (Priority 2)
  if (ENGINE_INDEX) {
    const mechBridges = getMatchingMechanicBridges(dna, seedLike, ocgCards, ocgScripts, activeBanlist, { engineIndex: ENGINE_INDEX });
    for (const br of mechBridges.slice(0, 2)) {
      const db = cloneDeck(deckObj);
      let addedAny = false;
      for (const bm of br.main || []) {
        const curM = db.mainDeck.reduce((a, c) => a + (c.count || 1), 0);
        if (curM >= 60) break;
        const lim = getCardLimit(bm.id, activeBanlist, ocgCards);
        const ex = db.mainDeck.find((c) => c.name.toLowerCase() === bm.name.toLowerCase());
        if (ex) { if ((ex.count || 1) < lim) { ex.count = (ex.count || 1) + 1; addedAny = true; } }
        else if (lim > 0) { db.mainDeck.push({ id: bm.id, name: bm.name, count: 1 }); addedAny = true; }
      }
      for (const be of br.extra || []) {
        const curE = db.extraDeck.reduce((a, c) => a + (c.count || 1), 0);
        if (curE >= 15) break;
        const lim = getCardLimit(be.id, activeBanlist, ocgCards);
        if (lim > 0 && !db.extraDeck.some((c) => c.name.toLowerCase() === be.name.toLowerCase())) {
          db.extraDeck.push({ id: be.id, name: be.name, count: 1 }); addedAny = true;
        }
      }
      if (addedAny) {
        muts.push({ desc: `Mechanic Bridge +${br.label}`, spec: `BRIDGE:${br.id || br.label}`, deck: db, priority: 2 });
      }
    }
    if (deadMainObjs.length > 0) {
      const techCands = getTangibleTechCandidates(dna, seedLike, deckObj, ocgCards, ocgScripts, activeBanlist, { engineIndex: ENGINE_INDEX });
      let techIdx = 0;
      for (const tc of techCands.slice(0, 2)) {
        let victim = deadMainObjs[techIdx % deadMainObjs.length];
        if (victim.name.toLowerCase() === tc.name.toLowerCase()) {
          victim = deadMainObjs.find((v) => v.name.toLowerCase() !== tc.name.toLowerCase()) || null;
        }
        if (victim) {
          muts.push({ desc: `Tangible Tech -1 ${victim.name} -> +1 ${tc.name}`, spec: `-${victim.name},+${tc.name}`, priority: 2 });
        }
        techIdx++;
      }
    }
  }

  // 2d. Phase 2 Goal-Synthesized Atomic Packages (FTK Burn Suites, 3-Hop Zero-NS Bridges, Race-safe Floodgates, Dominus/Gamma)
  try {
    const goalPkgs = synthesizeGoalPackages(deckObj, dna, ocgCards, ocgScripts, activeBanlist);
    for (const gp of goalPkgs.slice(0, 6)) {
      const db = cloneDeck(deckObj);
      // For counter-swap (e.g. -fiendsmith -> +Dominus Impulse), strip the conflicting pkg atomically first!
      if (gp.kind === "counter-swap" && gp.removePkgId) {
        db.mainDeck = db.mainDeck.filter((c) => c.pkg !== gp.removePkgId || (coreLockedMin.get(c.name.toLowerCase()) || 0) > 0);
        db.extraDeck = db.extraDeck.filter((c) => c.pkg !== gp.removePkgId || (coreLockedMin.get(c.name.toLowerCase()) || 0) > 0);
      }
      let changed = false;
      for (const gm of gp.main || []) {
        const lim = getCardLimit(gm.id, activeBanlist, ocgCards);
        if (lim <= 0) continue;
        const ex = db.mainDeck.find((c) => Number(c.id) === Number(gm.id));
        const curCnt = ex ? (ex.count || 1) : 0;
        const target = Math.min(gm.count || 1, lim);
        const need = target - curCnt;
        if (need <= 0) continue;
        const curM = db.mainDeck.reduce((a, c) => a + (c.count || 1), 0);
        if (curM + need > 60) {
          // Make room by trimming unlocked Tier-0 flex if possible
          let toFree = (curM + need) - 60;
          for (const v of deadMainObjs) {
            if (toFree <= 0) break;
            const ve = db.mainDeck.find((c) => Number(c.id) === Number(v.id));
            if (!ve) continue;
            const minK = coreLockedMin.get(ve.name.toLowerCase()) || 0;
            const cut = Math.min(toFree, (ve.count || 1) - minK);
            if (cut > 0) { ve.count -= cut; toFree -= cut; if (ve.count <= 0) db.mainDeck = db.mainDeck.filter((c) => c !== ve); }
          }
        }
        const finalM = db.mainDeck.reduce((a, c) => a + (c.count || 1), 0);
        const add = Math.min(need, Math.max(0, 60 - finalM));
        if (add > 0) {
          if (ex) ex.count = curCnt + add;
          else db.mainDeck.push({ id: gm.id, name: gm.name, count: add });
          changed = true;
        }
      }
      if ((gp.extra || []).length > 0) {
        const edVics = rankSwappableExtraVictims(db, cardTelemetry, dna, protectedEd);
        for (const ge of gp.extra) {
          const lim = getCardLimit(ge.id, activeBanlist, ocgCards);
          if (lim <= 0) continue;
          const ex = db.extraDeck.find((c) => Number(c.id) === Number(ge.id));
          const curCnt = ex ? (ex.count || 1) : 0;
          const need = Math.min(ge.count || 1, lim) - curCnt;
          if (need <= 0) continue;
          for (let k = 0; k < need; k++) {
            const curE = db.extraDeck.reduce((a, c) => a + (c.count || 1), 0);
            if (curE >= 15) {
              const v = edVics.find((x) => !gp.extra.some((g2) => Number(g2.id) === Number(x.id)) && db.extraDeck.some((e) => Number(e.id) === Number(x.id)));
              if (!v) break;
              const ve = db.extraDeck.find((e) => Number(e.id) === Number(v.id));
              ve.count -= 1;
              if (ve.count <= 0) db.extraDeck = db.extraDeck.filter((e) => e !== ve);
            }
            const curEx = db.extraDeck.find((c) => Number(c.id) === Number(ge.id));
            if (curEx) curEx.count += 1;
            else db.extraDeck.push({ id: ge.id, name: ge.name, count: 1 });
            changed = true;
          }
        }
      }
      if (changed) {
        muts.push({ desc: `Goal[${gp.kind}] ${gp.label}`, spec: `GOAL:${gp.id}`, deck: db, priority: gp.kind === "ftk" ? 1 : 2 });
      }
    }
  } catch {}

  // 3. Telemetry-guided Dead-ED Swap (protects installed package EDs; ranks off-lock/unused generic EDs first!)
  const edVictimPool = rankSwappableExtraVictims(deckObj, cardTelemetry, dna, protectedEd);

  const edCandMap = new Map();
  for (const e of [...(arch.extraCandidates || []), ...edPool, ...(arch.bridgeExtra || [])]) {
    if (!e?.id || !e?.name) continue;
    const low = e.name.toLowerCase();
    if (!edCandMap.has(low)) edCandMap.set(low, e);
  }
  const edAddPool = [...edCandMap.values()].filter((e) => {
    const lim = getCardLimit(e.id, activeBanlist, ocgCards);
    const cur = deckObj.extraDeck.find((c) => c.name.toLowerCase() === e.name.toLowerCase())?.count || 0;
    const isCoreOrArch = (arch.extraCandidates || []).some((x) => x.name.toLowerCase() === e.name.toLowerCase())
      || coreLockedMin.has(e.name.toLowerCase());
    const maxCopies = isCoreOrArch ? Math.min(2, lim) : Math.min(1, lim);
    return cur < maxCopies && canDeckSummonExtraCard(e.id, deckObj.mainDeck, ocgCards, ocgScripts);
  });
  for (let i = 0; i < Math.min(10, edAddPool.length) && edVictimPool.length > 0; i++) {
    const edAdd = edAddPool[i];
    const edVictim = edVictimPool[i % edVictimPool.length];
    if (edVictim.name.toLowerCase() !== edAdd.name.toLowerCase()) {
      muts.push({ desc: `ED Swap -1 ${edVictim.name} -> +1 ${edAdd.name}`, spec: `-${edVictim.name},+${edAdd.name}`, priority: 2 });
    }
  }

  // 4. Boost candidates: existing <banlist-limit starters, breakers, or handtraps if mainLen < 60
  if (mainLen < 60) {
    for (const c of deckObj.mainDeck) {
      if ((c.count || 1) >= 1 && canAdd(c) && (htIds.has(c.id) || breakerIds.has(c.id) || prof.chokepoints.some((k) => k.id === c.id))) {
        muts.push({ desc: `Add +1x ${c.name}`, spec: `+${c.name}`, priority: 3 });
      }
    }
  }

  // 5. Direct -1 / +1 ratio swaps between dead/flex cards and legal <limit cards
  const cutPool = (cardTelemetry?.deadMain || []).slice(0, 3).map((d) => deckObj.mainDeck.find((c) => c.name.toLowerCase() === d.name.toLowerCase())).filter(Boolean);
  const fallbackCut = deckObj.mainDeck.filter((c) => (c.count || 1) >= 2 && canCut(c) && (htIds.has(c.id) || breakerIds.has(c.id)));
  const finalCuts = [...new Set([...cutPool, ...fallbackCut])].slice(0, 4);
  const addPool = deckObj.mainDeck.filter((c) => (c.count || 1) >= 1 && canAdd(c));
  for (const a of finalCuts) {
    for (const b of addPool.slice(0, 4)) {
      if (a.id !== b.id) muts.push({ desc: `Swap -1 ${a.name} -> +1 ${b.name}`, spec: `-${a.name},+${b.name}`, priority: 3 });
    }
  }
  // 5b. Multi-Card Trim / Atomic Compress to 40c/42c / Arch-Refactor Bundles (high-signal moves in 43+ card decks!)
  if (mainLen >= 43) {
    const comp40 = buildCompressedDeck(deckObj, 40, rankedMainVictims, coreLockedMin, ocgCards, ocgScripts);
    if (comp40.cutNames.length >= 2 && comp40.endCount <= 42) {
      muts.push({
        desc: `Compress to ${comp40.endCount}c (-${comp40.cutNames.length}: -${comp40.cutNames.slice(0, 5).join(" / -")}${comp40.cutNames.length > 5 ? " ..." : ""})`,
        spec: `COMPRESS:${comp40.endCount}`,
        deck: comp40.deck,
        priority: 1,
      });
    }
  }
  if (mainLen >= 46) {
    const comp42 = buildCompressedDeck(deckObj, 42, rankedMainVictims, coreLockedMin, ocgCards, ocgScripts);
    if (comp42.cutNames.length >= 2 && comp42.endCount !== 40) {
      muts.push({
        desc: `Compress to ${comp42.endCount}c (-${comp42.cutNames.length})`,
        spec: `COMPRESS:${comp42.endCount}`,
        deck: comp42.deck,
        priority: 2,
      });
    }
  }
  if (mainLen >= 44) {
    const pickSafeCuts = (maxN) => {
      const trial = cloneDeck(deckObj);
      const picked = [];
      const order = rankedMainVictims.map((c) => c.name);
      const triedNames = new Set();
      for (const nm of order) {
        if (picked.length >= maxN) break;
        const low = nm.toLowerCase();
        const entry = trial.mainDeck.find((c) => c.name.toLowerCase() === low);
        if (!entry || (entry.count || 1) <= (coreLockedMin.get(low) || 0)) continue;
        if (triedNames.has(`${low}#${entry.count}`)) continue;
        triedNames.add(`${low}#${entry.count}`);
        const nextTrial = cloneDeck(trial);
        const ne = nextTrial.mainDeck.find((c) => c.name.toLowerCase() === low);
        ne.count -= 1;
        if (ne.count <= 0) nextTrial.mainDeck = nextTrial.mainDeck.filter((c) => c !== ne);
        if (!checkTargetClosure(deckObj, nextTrial, ocgCards, ocgScripts).valid) continue;
        trial.mainDeck = nextTrial.mainDeck;
        picked.push(entry.name);
      }
      return { names: picked, deck: trial };
    };
    const trim3 = pickSafeCuts(3);
    if (trim3.names.length >= 2 && (mainLen - trim3.names.length) >= 40) {
      muts.push({
        desc: `Trim -${trim3.names.length}: -${trim3.names.join(" / -")} (${mainLen}->${mainLen - trim3.names.length}c)`,
        spec: trim3.names.map((n) => `-${n}`).join(","),
        priority: 2,
      });
    }
    if (missingArch.length >= 2 && trim3.names.length >= 2) {
      const swapN = Math.min(3, missingArch.length, trim3.names.length);
      const cutN = trim3.names.slice(0, swapN);
      const addN = missingArch.slice(0, swapN).map((a) => a.name);
      const spec = [...cutN.map((n) => `-${n}`), ...addN.map((n) => `+${n}`)].join(",");
      muts.push({
        desc: `Arch Refactor -${cutN.join("/")} -> +${addN.join("/")}`,
        spec,
        priority: 2,
      });
    }
  }

  // Structural Target-Closure Filter (Lean Theorem 4: target_closure_preserved)
  // Blocks cutting a 1-of search target (e.g. -Sanct w/ Engraver) while allowing atomic engine cuts!
  return muts.filter((m) => {
    const candDeck = m.deck ? m.deck : applyMutation(deckObj, m.spec);
    return checkTargetClosure(deckObj, candDeck, ocgCards, ocgScripts).valid;
  });
}

function countDeckDiff(deckA, deckB) {
  const mapCounts = (arr) => {
    const m = new Map();
    for (const c of arr || []) m.set(Number(c.id), (m.get(Number(c.id)) || 0) + (c.count || 1));
    return m;
  };
  const ma = mapCounts(deckA.mainDeck), mb = mapCounts(deckB.mainDeck);
  let mainDiffCards = 0;
  for (const id of new Set([...ma.keys(), ...mb.keys()])) mainDiffCards += Math.abs((ma.get(id) || 0) - (mb.get(id) || 0));
  const ea = mapCounts(deckA.extraDeck), eb = mapCounts(deckB.extraDeck);
  let extraChanged = false;
  for (const id of new Set([...ea.keys(), ...eb.keys()])) {
    if ((ea.get(id) || 0) !== (eb.get(id) || 0)) { extraChanged = true; break; }
  }
  return { mainDiffCards, extraChanged };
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

function calcSampleMeanAndVarMean(arr) {
  const n = arr.length;
  if (n === 0) return { mean: 0, varMean: 0 };
  const mean = arr.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, varMean: 0 };
  const s2 = arr.reduce((a, x) => a + (x - mean) * (x - mean), 0) / (n - 1);
  return { mean, varMean: s2 / n };
}

async function evaluateCandidatePairedFull(label, baseDeck, candDeck, g1Daemon, g2Daemon, opts = {}) {
  const nHands = Math.max(4, Number(opts.hands || HANDS));
  const seedBase = Number(opts.seedBase ?? SCREEN_SEED_BASE);
  const budgetMs = Math.max(1500, Number(opts.ms || MS_PER_HAND));
  const baseIds = expandDeckIds(baseDeck);
  const candIds = expandDeckIds(candDeck);
  const baseProfBundle = buildMergedSolverProfile(baseIds.mainDeckIds, baseIds.extraDeckIds, ocgCards, ocgScripts);
  const candProfBundle = buildMergedSolverProfile(candIds.mainDeckIds, candIds.extraDeckIds, ocgCards, ocgScripts);
  const baseSub = buildSlimSubset(baseIds.mainDeckIds, baseIds.extraDeckIds, baseProfBundle.deckProfile);
  const candSub = buildSlimSubset(candIds.mainDeckIds, candIds.extraDeckIds, candProfBundle.deckProfile);

  const nPure = Math.max(2, Math.round(nHands * 0.30));
  const nHt = Math.max(2, nHands - nPure);
  const totalG1 = nPure + nHt;
  const baseExp = prepareTempModelsForDeck(baseDeck, G1_MODEL, G2_MODEL);
  const candExp = prepareTempModelsForDeck(candDeck, G1_MODEL, G2_MODEL);

  // Two-Stratum Exact Paired CRN (Lean Theorem 7: two_stratum_exact_sum)
  // Splits into Stratum A (changed card OR any Deck searcher drawn) and Stratum Aᶜ (sampled too — NEVER assumed 0!).
  let useTwoStratG1 = false, useTwoStratG2 = false;
  let g1StrA = [], g1StrAc = [], pAG1 = 0, pAcG1 = 0;
  let g2StrA = [], g2StrAc = [], pAG2 = 0, pAcG2 = 0;
  const { relevantIds } = getRelevantStratumCardIds(baseDeck, candDeck, ocgCards, ocgScripts);

  if (!opts.unstratified && relevantIds.size > 0) {
    const SCAN_POOL = 240;
    if (g1Daemon && G1_WEIGHT > 0) {
      for (let i = 0; i < SCAN_POOL; i++) {
        const hSeed = seedBase + 1000 + i * 131;
        const bDraw = drawShuffled(baseIds.mainDeckIds, 9, hSeed);
        const cDraw = drawShuffled(candIds.mainDeckIds, 9, hSeed);
        const bHand = bDraw.hand.slice(0, 5), cHand = cDraw.hand.slice(0, 5);
        const differs = bDraw.hand.join(",") !== cDraw.hand.join(",");
        const hitsRel = bHand.some((id) => relevantIds.has(id)) || cHand.some((id) => relevantIds.has(id));
        const item = { i, hSeed, bHand, cHand };
        if (differs || hitsRel) g1StrA.push(item);
        else g1StrAc.push(item);
      }
      pAG1 = g1StrA.length / SCAN_POOL;
      pAcG1 = 1 - pAG1;
      useTwoStratG1 = pAG1 >= 0.05 && pAG1 <= 0.85 && g1StrA.length >= 2 && g1StrAc.length >= 2;
    }
    if (g2Daemon && G1_WEIGHT < 1) {
      for (let i = 0; i < SCAN_POOL; i++) {
        const hSeed = seedBase + 40000 + i * 173;
        const bTr = simulateT1HtTrade(baseIds.mainDeckIds, hSeed);
        const cTr = simulateT1HtTrade(candIds.mainDeckIds, hSeed);
        const differs = bTr.hand.join(",") !== cTr.hand.join(",") || bTr.htSpent !== cTr.htSpent || bTr.oppHtStripped !== cTr.oppHtStripped;
        const hitsRel = bTr.hand.some((id) => relevantIds.has(id)) || cTr.hand.some((id) => relevantIds.has(id))
          || (bTr.spentHtIds || []).some((id) => relevantIds.has(id)) || (cTr.spentHtIds || []).some((id) => relevantIds.has(id));
        const item = { i, hSeed, bTr, cTr };
        if (differs || hitsRel) g2StrA.push(item);
        else g2StrAc.push(item);
      }
      pAG2 = g2StrA.length / SCAN_POOL;
      pAcG2 = 1 - pAG2;
      useTwoStratG2 = pAG2 >= 0.05 && pAG2 <= 0.85 && g2StrA.length >= 2 && g2StrAc.length >= 2;
    }
  }

  const g1MatchA = [], g1MatchAc = [], g1PureDiffs = [], g1HtDiffs = [], g1MatchAll = [];
  const g2MatchA = [], g2MatchAc = [], g2EvA = [], g2EvAc = [], g2MatchAll = [];
  let bG1Sum = 0, cG1Sum = 0, bG1IntSum = 0, cG1IntSum = 0, bBricks = 0, cBricks = 0, nG1Eval = 0;
  let bG2Sum = 0, cG2Sum = 0, cOtkSum = 0, cClrSum = 0, cMp2Sum = 0, nG2Eval = 0;

  try {
    if (FINETUNE_GENS > 0) {
      const sameVocab = [...baseExp.expandedCards].sort().join(",") === [...candExp.expandedCards].sort().join(",");
      if (sameVocab && (baseExp.g1.isTemp || baseExp.g2.isTemp)) {
        await inlineTransferFinetune(baseIds.mainDeckIds, baseIds.extraDeckIds, baseProfBundle.deckProfile, baseSub.cardsSubset, baseSub.scriptsSubset, baseExp.g1, baseExp.g2, g1Daemon, g2Daemon);
        candExp.g1.path = baseExp.g1.path;
        candExp.g2.path = baseExp.g2.path;
      } else {
        if (baseExp.g1.isTemp || baseExp.g2.isTemp) {
          await inlineTransferFinetune(baseIds.mainDeckIds, baseIds.extraDeckIds, baseProfBundle.deckProfile, baseSub.cardsSubset, baseSub.scriptsSubset, baseExp.g1, baseExp.g2, g1Daemon, g2Daemon);
        }
        if (candExp.g1.isTemp || candExp.g2.isTemp) {
          await inlineTransferFinetune(candIds.mainDeckIds, candIds.extraDeckIds, candProfBundle.deckProfile, candSub.cardsSubset, candSub.scriptsSubset, candExp.g1, candExp.g2, g1Daemon, g2Daemon);
        }
      }
    }

    if (g1Daemon && G1_WEIGHT > 0) {
      const bReq = { mainDeck: baseIds.mainDeckIds, extraDeck: baseIds.extraDeckIds, azModelPath: baseExp.g1.path || "", cardsSubset: baseSub.cardsSubset, scriptsSubset: baseSub.scriptsSubset, deckProfile: baseProfBundle.deckProfile };
      const cReq = { mainDeck: candIds.mainDeckIds, extraDeck: candIds.extraDeckIds, azModelPath: candExp.g1.path || "", cardsSubset: candSub.cardsSubset, scriptsSubset: candSub.scriptsSubset, deckProfile: candProfBundle.deckProfile };
      const runOneG1 = async (slot, isPure, stratumArr) => {
        const wHts = isPure ? [[], [], [], []] : G1_BLIND_MIXES[slot.i % G1_BLIND_MIXES.length];
        const dSeeds = [slot.hSeed + 1, slot.hSeed + 2, slot.hSeed + 3, slot.hSeed + 4];
        const bSnap = await g1Daemon.solveHand(bReq, slot.bHand, wHts, budgetMs, slot.hSeed, dSeeds, false);
        const cSnap = await g1Daemon.solveHand(cReq, slot.cHand, wHts, budgetMs, slot.hSeed, dSeeds, false);
        const bTop = (bSnap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
        const cTop = (cSnap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
        const bSc = Number(bTop?.bestScore || 0), cSc = Number(cTop?.bestScore || 0);
        const bInt = Number(bTop?.evInt ?? bTop?.bestInt ?? 0), cInt = Number(cTop?.evInt ?? cTop?.bestInt ?? 0);
        bG1Sum += bSc; cG1Sum += cSc;
        bG1IntSum += bInt; cG1IntSum += cInt;
        nG1Eval++;
        if (bInt <= 0.2) bBricks++;
        if (cInt <= 0.2) cBricks++;
        if (isPure) g1PureDiffs.push(cSc - bSc);
        else g1HtDiffs.push(cSc - bSc);
        const md = G1_WEIGHT * (Math.min(100, (cSc / 12.0) * 100) - Math.min(100, (bSc / 12.0) * 100));
        g1MatchAll.push(md);
        if (stratumArr) stratumArr.push(md);
      };
      if (useTwoStratG1) {
        const mA = Math.min(g1StrA.length, Math.max(4, Math.round(totalG1 * 0.65)));
        const mAc = Math.min(g1StrAc.length, Math.max(3, totalG1 - mA));
        const pA = Math.max(1, Math.round(mA * 0.30));
        const pAc = Math.max(1, Math.round(mAc * 0.30));
        for (let k = 0; k < mA; k++) await runOneG1(g1StrA[k], k < pA, g1MatchA);
        for (let k = 0; k < mAc; k++) await runOneG1(g1StrAc[k], k < pAc, g1MatchAc);
      } else {
        for (let i = 0; i < totalG1; i++) {
          const hSeed = seedBase + 1000 + i * 131;
          const slot = { i, hSeed, bHand: drawShuffled(baseIds.mainDeckIds, 5, hSeed).hand, cHand: drawShuffled(candIds.mainDeckIds, 5, hSeed).hand };
          await runOneG1(slot, i < nPure, null);
        }
      }
    }

    if (g2Daemon && G1_WEIGHT < 1) {
      const bReq = { mainDeck: baseIds.mainDeckIds, extraDeck: baseIds.extraDeckIds, deckProfile: baseProfBundle.deckProfile, azModelPath: baseExp.g2.path || "" };
      const cReq = { mainDeck: candIds.mainDeckIds, extraDeck: candIds.extraDeckIds, deckProfile: candProfBundle.deckProfile, azModelPath: candExp.g2.path || "" };
      const runOneG2 = async (slot, stratumMatch, stratumEv) => {
        const bScen = buildScenarioForSlot(slot.i, slot.bTr.htSpent, slot.bTr.oppHtStripped);
        const cScen = buildScenarioForSlot(slot.i, slot.cTr.htSpent, slot.cTr.oppHtStripped);
        const dSeeds = [slot.hSeed + 11, slot.hSeed + 12, slot.hSeed + 13, slot.hSeed + 14];
        const bSnap = await g2Daemon.solve(bReq, slot.bTr.hand, bScen, budgetMs, dSeeds, false, slot.hSeed);
        const cSnap = await g2Daemon.solve(cReq, slot.cTr.hand, cScen, budgetMs, dSeeds, false, slot.hSeed);
        const bEv = Number(bSnap.evScore || 0), cEv = Number(cSnap.evScore || 0);
        bG2Sum += bEv; cG2Sum += cEv;
        cOtkSum += Number(cSnap.otkRate || 0);
        cClrSum += Number(cSnap.clearRate || 0);
        cMp2Sum += Number(cSnap.avgMp2Int || 0);
        nG2Eval++;
        const evd = cEv - bEv;
        const md = (1 - G1_WEIGHT) * evd;
        g2MatchAll.push(md);
        if (stratumMatch) stratumMatch.push(md);
        if (stratumEv) stratumEv.push(evd);
      };
      if (useTwoStratG2) {
        const mA = Math.min(g2StrA.length, Math.max(4, Math.round(nHands * 0.65)));
        const mAc = Math.min(g2StrAc.length, Math.max(3, nHands - mA));
        for (let k = 0; k < mA; k++) await runOneG2(g2StrA[k], g2MatchA, g2EvA);
        for (let k = 0; k < mAc; k++) await runOneG2(g2StrAc[k], g2MatchAc, g2EvAc);
      } else {
        for (let i = 0; i < nHands; i++) {
          const hSeed = seedBase + 40000 + i * 173;
          const slot = { i, hSeed, bTr: simulateT1HtTrade(baseIds.mainDeckIds, hSeed), cTr: simulateT1HtTrade(candIds.mainDeckIds, hSeed) };
          await runOneG2(slot, null, null);
        }
      }
    }
  } finally {
    baseExp.cleanup();
    candExp.cleanup();
  }

  let deltaMatchG1 = 0, varMatchG1 = 0;
  if (useTwoStratG1) {
    const sA = calcSampleMeanAndVarMean(g1MatchA);
    const sAc = calcSampleMeanAndVarMean(g1MatchAc);
    deltaMatchG1 = pAG1 * sA.mean + pAcG1 * sAc.mean;
    varMatchG1 = pAG1 * pAG1 * sA.varMean + pAcG1 * pAcG1 * sAc.varMean;
  } else {
    const sAll = calcSampleMeanAndVarMean(g1MatchAll);
    deltaMatchG1 = sAll.mean;
    varMatchG1 = sAll.varMean;
  }

  let deltaMatchG2 = 0, varMatchG2 = 0, deltaG2Ev = 0;
  if (useTwoStratG2) {
    const sA = calcSampleMeanAndVarMean(g2MatchA);
    const sAc = calcSampleMeanAndVarMean(g2MatchAc);
    const eA = calcSampleMeanAndVarMean(g2EvA);
    const eAc = calcSampleMeanAndVarMean(g2EvAc);
    deltaMatchG2 = pAG2 * sA.mean + pAcG2 * sAc.mean;
    varMatchG2 = pAG2 * pAG2 * sA.varMean + pAcG2 * pAcG2 * sAc.varMean;
    deltaG2Ev = +(pAG2 * eA.mean + pAcG2 * eAc.mean).toFixed(2);
  } else {
    const sAll = calcSampleMeanAndVarMean(g2MatchAll);
    deltaMatchG2 = sAll.mean;
    varMatchG2 = sAll.varMean;
    deltaG2Ev = nG2Eval > 0 ? +((cG2Sum - bG2Sum) / nG2Eval).toFixed(2) : 0;
  }

  const g1AvgScore = nG1Eval > 0 ? +(cG1Sum / nG1Eval).toFixed(2) : 0;
  const g1AvgInt = nG1Eval > 0 ? +(cG1IntSum / nG1Eval).toFixed(2) : 0;
  const g1Norm = Math.min(100, +(g1AvgScore / 12.0 * 100).toFixed(2));
  const bG1Norm = nG1Eval > 0 ? Math.min(100, +((bG1Sum / nG1Eval) / 12.0 * 100).toFixed(2)) : 0;
  const g2AvgEv = nG2Eval > 0 ? +(cG2Sum / nG2Eval).toFixed(2) : 0;
  const bG2AvgEv = nG2Eval > 0 ? +(bG2Sum / nG2Eval).toFixed(2) : 0;
  const matchEv = +((G1_WEIGHT * g1Norm) + ((1 - G1_WEIGHT) * g2AvgEv)).toFixed(2);
  const baseMatchEv = +((G1_WEIGHT * bG1Norm) + ((1 - G1_WEIGHT) * bG2AvgEv)).toFixed(2);

  const deltaMatchEv = +(deltaMatchG1 + deltaMatchG2).toFixed(2);
  const combinedSE = Math.sqrt(varMatchG1 + varMatchG2);
  const pairedT = +(deltaMatchEv / Math.max(0.05, combinedSE)).toFixed(2);
  const twoStratum = useTwoStratG1 || useTwoStratG2;

  return {
    label,
    evalMode: twoStratum ? "two-stratum" : "full-paired",
    mainCount: candIds.mainDeckIds.length,
    htCount: candProfBundle.uniProf.spendableT1Hts.reduce((acc, h) => acc + (candDeck.mainDeck.find((c) => c.id === h.id)?.count || 0), 0),
    g1AvgScore,
    g1AvgInt,
    g1Bricks: cBricks,
    g1Norm,
    g2AvgEv,
    g2OtkPct: nG2Eval > 0 ? Math.round((cOtkSum / nG2Eval) * 100) : 0,
    g2ClrPct: nG2Eval > 0 ? Math.round((cClrSum / nG2Eval) * 100) : 0,
    g2AvgMp2: nG2Eval > 0 ? +(cMp2Sum / nG2Eval).toFixed(2) : 0,
    avgT1HtSpent: 0,
    matchEv,
    baseMatchEv,
    cardTelemetry: null,
    expandedCards: candExp.expandedCards,
    pairedMeta: {
      hands: nHands,
      nPure: g1PureDiffs.length,
      nHt: g1HtDiffs.length,
      seedBase,
      twoStratum,
      pAG1: +pAG1.toFixed(2),
      pAG2: +pAG2.toFixed(2),
      deltaG1Pure: g1PureDiffs.length > 0 ? +(g1PureDiffs.reduce((a, b) => a + b, 0) / g1PureDiffs.length).toFixed(2) : 0,
      deltaG1Ht: g1HtDiffs.length > 0 ? +(g1HtDiffs.reduce((a, b) => a + b, 0) / g1HtDiffs.length).toFixed(2) : 0,
      deltaG1Bricks: cBricks - bBricks,
      deltaG2Ev,
      deltaMatchEv,
      combinedSE: +combinedSE.toFixed(2),
      pairedT,
    },
  };
}

async function evaluateCandidateStratified(label, baseDeck, baseRes, candDeck, g1Daemon, g2Daemon, opts = {}) {
  const seedBase = Number(opts.seedBase ?? SCREEN_SEED_BASE);
  const baseIds = expandDeckIds(baseDeck);
  const candIds = expandDeckIds(candDeck);
  const baseProfBundle = buildMergedSolverProfile(baseIds.mainDeckIds, baseIds.extraDeckIds, ocgCards, ocgScripts);
  const candProfBundle = buildMergedSolverProfile(candIds.mainDeckIds, candIds.extraDeckIds, ocgCards, ocgScripts);
  const baseSub = buildSlimSubset(baseIds.mainDeckIds, baseIds.extraDeckIds, baseProfBundle.deckProfile);
  const candSub = buildSlimSubset(candIds.mainDeckIds, candIds.extraDeckIds, candProfBundle.deckProfile);

  const SCAN_POOL = Math.max(200, HANDS * 10);
  const maxAffSlots = Math.max(10, Math.floor(HANDS * 0.85));

  const affG1 = [];
  if (g1Daemon && G1_WEIGHT > 0) {
    for (let i = 0; i < SCAN_POOL; i++) {
      const hSeed = seedBase + 1000 + i * 131;
      const bDraw = drawShuffled(baseIds.mainDeckIds, 9, hSeed);
      const cDraw = drawShuffled(candIds.mainDeckIds, 9, hSeed);
      // Include mid-turn draw shifts (rest.slice(0, 4)) alongside opening 5!
      if (bDraw.hand.join(",") !== cDraw.hand.join(",")) {
        affG1.push({ i, hSeed, bHand: bDraw.hand.slice(0, 5), cHand: cDraw.hand.slice(0, 5) });
      }
    }
  }
  const affG2 = [];
  if (g2Daemon && G1_WEIGHT < 1) {
    for (let i = 0; i < SCAN_POOL; i++) {
      const hSeed = seedBase + 40000 + i * 173;
      const bTr = simulateT1HtTrade(baseIds.mainDeckIds, hSeed);
      const cTr = simulateT1HtTrade(candIds.mainDeckIds, hSeed);
      if (bTr.hand.join(",") !== cTr.hand.join(",") || bTr.htSpent !== cTr.htSpent || bTr.oppHtStripped !== cTr.oppHtStripped) affG2.push({ i, hSeed, bTr, cTr });
    }
  }

  const pAffG1 = affG1.length / SCAN_POOL;
  const pAffG2 = affG2.length / SCAN_POOL;
  const selG1 = affG1.slice(0, maxAffSlots);
  const selG2 = affG2.slice(0, maxAffSlots);

  const baseExp = prepareTempModelsForDeck(baseDeck, G1_MODEL, G2_MODEL);
  const candExp = prepareTempModelsForDeck(candDeck, G1_MODEL, G2_MODEL);

  const g1ScoreDiffs = [], g1IntDiffs = [], g1MatchDiffs = [];
  const g2EvDiffs = [], g2OtkDiffs = [], g2ClrDiffs = [], g2Mp2Diffs = [], g2MatchDiffs = [];
  try {
    if (FINETUNE_GENS > 0) {
      const sameVocab = [...baseExp.expandedCards].sort().join(",") === [...candExp.expandedCards].sort().join(",");
      if (sameVocab && (baseExp.g1.isTemp || baseExp.g2.isTemp)) {
        await inlineTransferFinetune(baseIds.mainDeckIds, baseIds.extraDeckIds, baseProfBundle.deckProfile, baseSub.cardsSubset, baseSub.scriptsSubset, baseExp.g1, baseExp.g2, g1Daemon, g2Daemon);
        candExp.g1.path = baseExp.g1.path;
        candExp.g2.path = baseExp.g2.path;
      } else {
        if (baseExp.g1.isTemp || baseExp.g2.isTemp) {
          await inlineTransferFinetune(baseIds.mainDeckIds, baseIds.extraDeckIds, baseProfBundle.deckProfile, baseSub.cardsSubset, baseSub.scriptsSubset, baseExp.g1, baseExp.g2, g1Daemon, g2Daemon);
        }
        if (candExp.g1.isTemp || candExp.g2.isTemp) {
          await inlineTransferFinetune(candIds.mainDeckIds, candIds.extraDeckIds, candProfBundle.deckProfile, candSub.cardsSubset, candSub.scriptsSubset, candExp.g1, candExp.g2, g1Daemon, g2Daemon);
        }
      }
    }

    if (g1Daemon && G1_WEIGHT > 0 && selG1.length > 0) {
      const bReq = { mainDeck: baseIds.mainDeckIds, extraDeck: baseIds.extraDeckIds, azModelPath: baseExp.g1.path || "", cardsSubset: baseSub.cardsSubset, scriptsSubset: baseSub.scriptsSubset, deckProfile: baseProfBundle.deckProfile };
      const cReq = { mainDeck: candIds.mainDeckIds, extraDeck: candIds.extraDeckIds, azModelPath: candExp.g1.path || "", cardsSubset: candSub.cardsSubset, scriptsSubset: candSub.scriptsSubset, deckProfile: candProfBundle.deckProfile };
      for (const slot of selG1) {
        const wHts = G1_BLIND_MIXES[slot.i % G1_BLIND_MIXES.length];
        const dSeeds = [slot.hSeed + 1, slot.hSeed + 2, slot.hSeed + 3, slot.hSeed + 4];
        const bSnap = await g1Daemon.solveHand(bReq, slot.bHand, wHts, MS_PER_HAND, slot.hSeed, dSeeds, false);
        const cSnap = await g1Daemon.solveHand(cReq, slot.cHand, wHts, MS_PER_HAND, slot.hSeed, dSeeds, false);
        const bTop = (bSnap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
        const cTop = (cSnap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
        const bSc = Number(bTop?.bestScore || 0), cSc = Number(cTop?.bestScore || 0);
        const bInt = Number(bTop?.evInt ?? bTop?.bestInt ?? 0), cInt = Number(cTop?.evInt ?? cTop?.bestInt ?? 0);
        g1ScoreDiffs.push(cSc - bSc);
        g1IntDiffs.push(cInt - bInt);
        const bNorm = Math.min(100, (bSc / 12.0) * 100);
        const cNorm = Math.min(100, (cSc / 12.0) * 100);
        g1MatchDiffs.push(G1_WEIGHT * (cNorm - bNorm));
      }
    }

    if (g2Daemon && G1_WEIGHT < 1 && selG2.length > 0) {
      const bReq = { mainDeck: baseIds.mainDeckIds, extraDeck: baseIds.extraDeckIds, deckProfile: baseProfBundle.deckProfile, azModelPath: baseExp.g2.path || "" };
      const cReq = { mainDeck: candIds.mainDeckIds, extraDeck: candIds.extraDeckIds, deckProfile: candProfBundle.deckProfile, azModelPath: candExp.g2.path || "" };
      for (const slot of selG2) {
        const bScen = buildScenarioForSlot(slot.i, slot.bTr.htSpent, slot.bTr.oppHtStripped);
        const cScen = buildScenarioForSlot(slot.i, slot.cTr.htSpent, slot.cTr.oppHtStripped);
        const dSeeds = [slot.hSeed + 11, slot.hSeed + 12, slot.hSeed + 13, slot.hSeed + 14];
        const bSnap = await g2Daemon.solve(bReq, slot.bTr.hand, bScen, MS_PER_HAND, dSeeds, false, slot.hSeed);
        const cSnap = await g2Daemon.solve(cReq, slot.cTr.hand, cScen, MS_PER_HAND, dSeeds, false, slot.hSeed);
        const bEv = Number(bSnap.evScore || 0), cEv = Number(cSnap.evScore || 0);
        g2EvDiffs.push(cEv - bEv);
        g2OtkDiffs.push(Number(cSnap.otkRate || 0) - Number(bSnap.otkRate || 0));
        g2ClrDiffs.push(Number(cSnap.clearRate || 0) - Number(bSnap.clearRate || 0));
        g2Mp2Diffs.push(Number(cSnap.avgMp2Int || 0) - Number(bSnap.avgMp2Int || 0));
        g2MatchDiffs.push((1 - G1_WEIGHT) * (cEv - bEv));
      }
    }
  } finally {
    baseExp.cleanup();
    candExp.cleanup();
  }

  const mG1Sc = calcSampleMeanAndVarMean(g1ScoreDiffs);
  const mG1Int = calcSampleMeanAndVarMean(g1IntDiffs);
  const mG1Match = calcSampleMeanAndVarMean(g1MatchDiffs);
  const mG2Ev = calcSampleMeanAndVarMean(g2EvDiffs);
  const mG2Otk = calcSampleMeanAndVarMean(g2OtkDiffs);
  const mG2Clr = calcSampleMeanAndVarMean(g2ClrDiffs);
  const mG2Mp2 = calcSampleMeanAndVarMean(g2Mp2Diffs);
  const mG2Match = calcSampleMeanAndVarMean(g2MatchDiffs);

  const g1AvgScore = +(baseRes.g1AvgScore + pAffG1 * mG1Sc.mean).toFixed(2);
  const g1AvgInt = +(baseRes.g1AvgInt + pAffG1 * mG1Int.mean).toFixed(2);
  const g1Norm = Math.min(100, +(g1AvgScore / 12.0 * 100).toFixed(2));
  const g2AvgEv = +(baseRes.g2AvgEv + pAffG2 * mG2Ev.mean).toFixed(2);
  const g2OtkPct = Math.max(0, Math.min(100, Math.round(baseRes.g2OtkPct + pAffG2 * mG2Otk.mean * 100)));
  const g2ClrPct = Math.max(0, Math.min(100, Math.round(baseRes.g2ClrPct + pAffG2 * mG2Clr.mean * 100)));
  const g2AvgMp2 = Math.max(0, +(baseRes.g2AvgMp2 + pAffG2 * mG2Mp2.mean).toFixed(2));
  const matchEv = +((G1_WEIGHT * g1Norm) + ((1 - G1_WEIGHT) * g2AvgEv)).toFixed(2);

  const combinedDelta = pAffG1 * mG1Match.mean + pAffG2 * mG2Match.mean;
  const combinedSE = Math.sqrt((pAffG1 * pAffG1 * mG1Match.varMean) + (pAffG2 * pAffG2 * mG2Match.varMean));
  const pairedT = +(combinedDelta / Math.max(0.05, combinedSE)).toFixed(2);

  // Filter inherited telemetry to cards present in candidate deck
  const presentMain = new Set((candDeck.mainDeck || []).map((c) => c.name.toLowerCase()));
  const presentExtra = new Set((candDeck.extraDeck || []).map((c) => c.name.toLowerCase()));
  const filterRows = (rows) => (rows || []).filter((r) => (r.isExtra ? presentExtra : presentMain).has(r.name.toLowerCase()));
  const cardTelemetry = baseRes.cardTelemetry ? {
    all: filterRows(baseRes.cardTelemetry.all),
    deadMain: filterRows(baseRes.cardTelemetry.deadMain),
    deadExtra: filterRows(baseRes.cardTelemetry.deadExtra),
    mvpCards: filterRows(baseRes.cardTelemetry.mvpCards),
  } : null;

  return {
    label,
    mainCount: candIds.mainDeckIds.length,
    htCount: candProfBundle.uniProf.spendableT1Hts.reduce((acc, h) => acc + (candDeck.mainDeck.find((c) => c.id === h.id)?.count || 0), 0),
    g1AvgScore,
    g1AvgInt,
    g1Bricks: baseRes.g1Bricks,
    g1Norm,
    g2AvgEv,
    g2OtkPct,
    g2ClrPct,
    g2AvgMp2,
    avgT1HtSpent: baseRes.avgT1HtSpent,
    matchEv,
    cardTelemetry,
    expandedCards: candExp.expandedCards,
    stratifiedMeta: {
      scanPool: SCAN_POOL,
      affG1Total: affG1.length,
      affG1Tested: selG1.length,
      pAffG1: +pAffG1.toFixed(3),
      meanAffG1ScoreDiff: +mG1Sc.mean.toFixed(2),
      affG2Total: affG2.length,
      affG2Tested: selG2.length,
      pAffG2: +pAffG2.toFixed(3),
      meanAffG2EvDiff: +mG2Ev.mean.toFixed(2),
      combinedSE: +combinedSE.toFixed(2),
      pairedT,
    },
  };
}

async function evaluateCandidateSmart(label, baseDeck, baseRes, candDeck, g1Daemon, g2Daemon, opts = {}) {
  const { mainDiffCards, extraChanged } = countDeckDiff(baseDeck, candDeck);
  if (mainDiffCards === 0 && !extraChanged) return { ...baseRes, label, evalMode: "identical" };
  // Lean Theorem 1 (stratified_unbiased_of_deck_invariant):
  // Stratification is ONLY unbiased when NO changed card is Deck-accessible / 1->0 / ED / Crossout!
  const accessCheck = isDeckAccessibleChange(baseDeck, candDeck, ocgCards, ocgScripts);
  if (!extraChanged && mainDiffCards > 0 && mainDiffCards <= 4 && !accessCheck.requiresFullPairedCrn) {
    return evaluateCandidateStratified(label, baseDeck, baseRes, candDeck, g1Daemon, g2Daemon, opts);
  }
  return evaluateCandidatePairedFull(label, baseDeck, candDeck, g1Daemon, g2Daemon, opts);
}

function passesAcceptance(candRes, baseRes) {
  if (candRes.pairedMeta) {
    return evaluateSoftParetoAcceptance(candRes.pairedMeta, { minMatchEv: 0.35, minT: 1.35 }).accepted;
  }
  const delta = +(candRes.matchEv - baseRes.matchEv).toFixed(2);
  if (candRes.stratifiedMeta) {
    return delta >= 0.25 && candRes.stratifiedMeta.pairedT >= 1.45;
  }
  return delta >= 0.50;
}

function formatResult(r) {
  const vocabTag = r.expandedCards?.length ? ` [VOCAB +${r.expandedCards.join(", ")}]` : "";
  const pm = r.pairedMeta;
  const sm = r.stratifiedMeta;
  const metaTag = pm
    ? ` [${pm.twoStratum ? `2-STRAT pA=${pm.pAG1}/${pm.pAG2}` : "FULL-PAIRED"} n=${pm.hands} G1Pure=${pm.deltaG1Pure >= 0 ? "+" : ""}${pm.deltaG1Pure} G1HT=${pm.deltaG1Ht >= 0 ? "+" : ""}${pm.deltaG1Ht} Brk=${pm.deltaG1Bricks >= 0 ? "+" : ""}${pm.deltaG1Bricks} G2=${pm.deltaG2Ev >= 0 ? "+" : ""}${pm.deltaG2Ev} t=${pm.pairedT >= 0 ? "+" : ""}${pm.pairedT}]`
    : sm
      ? ` [STRAT G1:${sm.affG1Tested}/${sm.affG1Total}of${sm.scanPool}(Δ=${sm.meanAffG1ScoreDiff >= 0 ? "+" : ""}${sm.meanAffG1ScoreDiff}) G2:${sm.affG2Tested}/${sm.affG2Total}of${sm.scanPool}(Δ=${sm.meanAffG2EvDiff >= 0 ? "+" : ""}${sm.meanAffG2EvDiff}) t=${sm.pairedT >= 0 ? "+" : ""}${sm.pairedT}]`
      : "";
  return `${r.label}${vocabTag}${metaTag} (${r.mainCount}c, ${r.htCount} HT) => MATCH_EV=${r.matchEv} | G1: ${r.g1AvgScore} (${r.g1AvgInt} INT, bricks=${r.g1Bricks}/${pm ? pm.nPure + pm.nHt : HANDS}) | G2: ${r.g2AvgEv} EV (${r.g2ClrPct}% Clr, ${r.g2OtkPct}% OTK, MP2=${r.g2AvgMp2})`;
}

async function runTechDiscovery(startDeck, startRes, g1Daemon, g2Daemon, d2Log = [], opts = {}) {
  const seedLikeStart = { main: startDeck.mainDeck, extra: startDeck.extraDeck };
  const dnaStart = analyzeSeedCoreDna(seedLikeStart, ocgCards, ocgScripts);
  const archStart = discoverRelatedAndBridgeCards(dnaStart, seedLikeStart, ocgCards, ocgScripts, activeBanlist);
  const edPoolStart = getSynergisticExtraDeckPool(dnaStart, ocgCards, ocgScripts, activeBanlist, seedLikeStart);
  let poolNames;
  if (TECH_POOL_ARG) {
    poolNames = TECH_POOL_ARG.split("|").length > 1
      ? TECH_POOL_ARG.split("|").map((s) => s.trim()).filter(Boolean)
      : TECH_POOL_ARG.split(",").map((s) => s.trim()).filter(Boolean);
  } else {
    const aug = [...DEFAULT_TECH_POOL, "Book of Moon"];
    if (ENGINE_INDEX) {
      const tCands = getTangibleTechCandidates(dnaStart, seedLikeStart, startDeck, ocgCards, ocgScripts, activeBanlist, { engineIndex: ENGINE_INDEX });
      for (const tc of tCands.slice(0, 4)) aug.push(tc.name);
    }
    const edAug = [...edPoolStart, ...(archStart.extraCandidates || [])]
      .filter((e) => !startDeck.extraDeck.some((c) => c.name.toLowerCase() === e.name.toLowerCase()))
      .filter((e) => canDeckSummonExtraCard(e.id, startDeck.mainDeck, ocgCards, ocgScripts));
    for (const ec of edAug.slice(0, 6)) aug.push(ec.name);
    poolNames = [...new Set(aug)];
  }
  const startIdx = Math.max(0, Number(opts.startIdx || 0));
  console.log(`\n--- STAGE D2: BRAND-NEW TECH-CARD DISCOVERY (${poolNames.length} candidates${startIdx > 0 ? `, resuming at #${startIdx + 1}` : ""}${SWAP_OUT ? `, swap-out="${SWAP_OUT}"` : ALLOW_BLOAT ? ", add-mode" : ", auto 1-for-1 swap"}${FINETUNE_GENS > 0 ? `, finetune=${FINETUNE_GENS}g x ${FINETUNE_HANDS}h @ ${FINETUNE_MS}ms` : ", zero-shot vocab expansion"}) ---`);
  let bestDeck = cloneDeck(startDeck);
  let bestRes = startRes;
  let upgrades = Number(opts.upgrades || 0);

  for (let idx = startIdx; idx < poolNames.length; idx++) {
    const rawName = poolNames[idx];
    try {
    const info = findCardEntryByName(rawName);
    if (!info) {
      console.log(`  [SKIP] Unresolved card name: "${rawName}"`);
      continue;
    }
    const cardLim = getCardLimit(info.id, activeBanlist, ocgCards);
    if (cardLim <= 0) {
      console.log(`  [SKIP] Forbidden by ${activeBanlist.name}: ${info.name}`);
      continue;
    }
    const low = info.name.toLowerCase();
    const swapLow = SWAP_OUT.toLowerCase();
    let specParts = [];
    let desc = "";

    if (info.isExtra) {
      const existingE = bestDeck.extraDeck.find((c) => c.name.toLowerCase() === low);
      if (existingE) { console.log(`  [SKIP] Extra Deck already contains ${info.name}`); continue; }
      if (!canDeckSummonExtraCard(info.id, bestDeck.mainDeck, ocgCards, ocgScripts)) {
        console.log(`  [SKIP] Extra Deck card not summonable by current Main Deck: ${info.name}`);
        continue;
      }
      const extraLen = bestDeck.extraDeck.reduce((a, c) => a + (c.count || 1), 0);
      if (extraLen < 15) {
        specParts = [`+${info.name}`];
        desc = `Tech ED +1x ${info.name}`;
      } else {
        const curProtectedEd = getProtectedExtraNames(bestDeck, MODULAR_PACKAGES);
        const curSeedLike = { main: bestDeck.mainDeck, extra: bestDeck.extraDeck };
        const curDna = analyzeSeedCoreDna(curSeedLike, ocgCards, ocgScripts);
        const rankedVictims = rankSwappableExtraVictims(bestDeck, bestRes.cardTelemetry, curDna, curProtectedEd);
        const explicitVictim = swapLow && bestDeck.extraDeck.find((c) => c.name.toLowerCase() === swapLow && (c.count || 1) > (coreLockedMin.get(swapLow) || 0));
        const victim = explicitVictim || rankedVictims[0];
        if (!victim) { console.log(`  [SKIP] Extra Deck full (15) and no unlocked ED slot for ${info.name}`); continue; }
        specParts = [`-${victim.name}`, `+${info.name}`];
        desc = `Tech ED -1 ${victim.name} -> +1 ${info.name}`;
      }
    } else {
      const existingM = bestDeck.mainDeck.find((c) => c.name.toLowerCase() === low);
      const curCount = existingM ? (existingM.count || 1) : 0;
      if (curCount >= cardLim) { console.log(`  [SKIP] Main Deck already at limit (${curCount}/${cardLim}x) for ${info.name}`); continue; }
      const maxAdd = cardLim - curCount;
      const desired = Math.min(TECH_COPIES, maxAdd);
      const mainLen = bestDeck.mainDeck.reduce((a, c) => a + (c.count || 1), 0);
      const swapEntry = swapLow ? bestDeck.mainDeck.find((c) => c.name.toLowerCase() === swapLow) : null;
      const swapRemovable = swapEntry ? Math.max(0, (swapEntry.count || 1) - (coreLockedMin.get(swapLow) || 0)) : 0;

      if (swapEntry && swapRemovable > 0) {
        const rmCnt = Math.min(desired, swapRemovable);
        for (let k = 0; k < rmCnt; k++) specParts.push(`-${swapEntry.name}`);
        for (let k = 0; k < rmCnt; k++) specParts.push(`+${info.name}`);
        desc = `Tech -${rmCnt} ${swapEntry.name} -> +${rmCnt} ${info.name}`;
      } else if (!ALLOW_BLOAT && mainLen >= 42) {
        // Smart auto 1-for-1 / 2-for-2 swap against lowest-playRate unlocked Main Deck cards (prevents deck bloat!)
        const victims = [];
        let remNeeded = desired;
        const curMainIds = expandDeckIds(bestDeck);
        const curMainProf = buildMergedSolverProfile(curMainIds.mainDeckIds, curMainIds.extraDeckIds, ocgCards, ocgScripts).uniProf;
        const curMainDna = analyzeSeedCoreDna({ main: bestDeck.mainDeck, extra: bestDeck.extraDeck }, ocgCards, ocgScripts);
        const curHtIds = new Set(curMainProf.spendableT1Hts.map((h) => h.id));
        const curBreakerIds = new Set(curMainProf.g2Breakers.map((b) => b.id));
        const deadOrder = rankSwappableMainVictims(bestDeck, bestRes.cardTelemetry, curMainDna, curHtIds, curBreakerIds);
        const seenVic = new Set();
        const trialDeck = cloneDeck(bestDeck);
        for (const candV of deadOrder) {
          if (remNeeded <= 0) break;
          const vk = candV.name.toLowerCase();
          if (vk === low || seenVic.has(vk)) continue;
          seenVic.add(vk);
          const minKeep = coreLockedMin.get(vk) || 0;
          let removedThis = 0;
          while (removedThis < remNeeded) {
            const te = trialDeck.mainDeck.find((c) => c.name.toLowerCase() === vk);
            if (!te || (te.count || 1) <= minKeep) break;
            const prevCount = te.count;
            const backup = cloneDeck(trialDeck);
            const be = trialDeck.mainDeck.find((c) => c.name.toLowerCase() === vk);
            be.count -= 1;
            if (be.count <= 0) trialDeck.mainDeck = trialDeck.mainDeck.filter((c) => c !== be);
            // Skip any victim whose removal violates Target-Closure (e.g., Fiendsmith's Sanct)!
            if (!checkTargetClosure(bestDeck, trialDeck, ocgCards, ocgScripts).valid) {
              trialDeck.mainDeck = backup.mainDeck;
              break;
            }
            specParts.push(`-${candV.name}`);
            victims.push(candV.name);
            removedThis++;
            remNeeded--;
            if (prevCount <= 1) break;
          }
        }
        const addCnt = desired - remNeeded;
        if (addCnt <= 0) { console.log(`  [SKIP] No unlocked Main Deck card to swap for ${info.name}`); continue; }
        for (let k = 0; k < addCnt; k++) specParts.push(`+${info.name}`);
        desc = `Tech AutoSwap -${victims.join("/")} -> +${addCnt} ${info.name}`;
      } else if (mainLen + desired <= 60) {
        for (let k = 0; k < desired; k++) specParts.push(`+${info.name}`);
        desc = `Tech +${desired}x ${info.name}`;
      } else if (mainLen < 60) {
        const room = Math.min(desired, 60 - mainLen);
        for (let k = 0; k < room; k++) specParts.push(`+${info.name}`);
        desc = `Tech +${room}x ${info.name}`;
      } else {
        console.log(`  [SKIP] Main Deck at 60 and no unlocked flex card for ${info.name}`);
        continue;
      }
    }

    const candDeck = applyMutation(bestDeck, specParts.join(","));
    const tc = checkTargetClosure(bestDeck, candDeck, ocgCards, ocgScripts);
    if (!tc.valid) {
      console.log(`  [SKIP: TARGET-CLOSURE] ${desc} -> ${tc.violations.map((v) => `${v.sourceName} loses ${v.lostTargets.join("/")}`).join("; ")}`);
      d2Log.push(`⛔ ${desc} (target-closure blocked)`);
      continue;
    }
    const scrRes = await evaluateCandidateSmart(desc, bestDeck, bestRes, candDeck, g1Daemon, g2Daemon, { hands: Math.max(6, Math.round(HANDS * 0.65)), seedBase: SCREEN_SEED_BASE });
    const scrDelta = scrRes.pairedMeta ? scrRes.pairedMeta.deltaMatchEv : +(scrRes.matchEv - bestRes.matchEv).toFixed(2);
    console.log(`  [D2 SCR ${scrDelta >= 0 ? "+" : ""}${scrDelta}] ${formatResult(scrRes)}`);
    if (scrDelta < 0.15) {
      d2Log.push(`— ${desc} (screen ${scrDelta >= 0 ? "+" : ""}${scrDelta})`);
      continue;
    }
    // Disjoint Adaptive Confirm (single hypothesis on fresh unseen seeds; auto-extends near-misses!)
    const confSeed = CONFIRM_SEED_BASE + 200000 + d2Log.length * 10007;
    const { res: confRes, gate, extended } = await confirmCandidateAdaptive(`${desc} [CONFIRM]`, bestDeck, candDeck, g1Daemon, g2Daemon, confSeed);
    console.log(`  [D2 CONF${extended ? " EXT" : ""} ${gate.accepted ? "✅" : "❌"} ${confRes.pairedMeta.deltaMatchEv >= 0 ? "+" : ""}${confRes.pairedMeta.deltaMatchEv}] ${formatResult(confRes)}${gate.accepted ? "" : " | BLOCKED: " + gate.reasons.join("; ")}`);
    d2Log.push(`${gate.accepted ? "✅" : "—"} ${desc} (conf${extended ? " ext" : ""} ${confRes.pairedMeta.deltaMatchEv >= 0 ? "+" : ""}${confRes.pairedMeta.deltaMatchEv}, t=${confRes.pairedMeta.pairedT}${gate.accepted ? "" : " | " + gate.reasons.join("; ")})`);
    if (gate.accepted) {
      bestDeck = candDeck;
      bestRes = { ...confRes, cardTelemetry: bestRes.cardTelemetry };
      upgrades++;
      console.log(`  🏆 CONFIRMED TECH UPGRADE (${bestDeck.mainDeck.reduce((a, c) => a + (c.count || 1), 0)}M/${bestDeck.extraDeck.reduce((a, c) => a + (c.count || 1), 0)}E | Confirm Δ=${confRes.pairedMeta.deltaMatchEv >= 0 ? "+" : ""}${confRes.pairedMeta.deltaMatchEv})`);
    }
    } catch (err) {
      console.error(`  [D2 ERROR] ${rawName}: ${err?.message || err}`);
      d2Log.push(`⚠️ ${rawName} (error: ${err?.message || err})`);
    } finally {
      if (typeof opts.onProgress === "function") {
        opts.onProgress({ completedD2Idx: idx, bestDeck, bestRes, upgrades });
      }
    }
  }
  return { bestDeck, bestRes, upgrades };
}

function writeYdkAndReport(outJsonFile, origDeck, finalDeck, baseRes, finalRes, roundLog, d2Log, statusLabel = "COMPLETE") {
  const ydkFile = outJsonFile.replace(/\.json$/i, ".ydk");
  const lines = ["#created by Witchcrafter-Zero Optimizer", "#main"];
  for (const c of finalDeck.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) lines.push(String(c.id));
  lines.push("#extra");
  for (const c of finalDeck.extraDeck || []) for (let i = 0; i < (c.count || 1); i++) lines.push(String(c.id));
  lines.push("!side", "");
  fs.writeFileSync(ydkFile, lines.join("\n"), "utf8");

  const diffList = (a, b) => {
    const ma = new Map(), mb = new Map();
    for (const c of a || []) ma.set(c.name, (ma.get(c.name) || 0) + (c.count || 1));
    for (const c of b || []) mb.set(c.name, (mb.get(c.name) || 0) + (c.count || 1));
    const keys = [...new Set([...ma.keys(), ...mb.keys()])].sort();
    const out = [];
    for (const k of keys) {
      const ca = ma.get(k) || 0, cb = mb.get(k) || 0;
      if (ca !== cb) out.push(`- ${k}: ${ca}x → ${cb}x (${cb - ca > 0 ? "+" : ""}${cb - ca})`);
    }
    return out;
  };
  const mainDiff = diffList(origDeck.mainDeck, finalDeck.mainDeck);
  const extraDiff = diffList(origDeck.extraDeck, finalDeck.extraDeck);
  const leg = validateDeckLegality(finalDeck, activeBanlist, ocgCards);
  const reportFile = outJsonFile.includes("_tmp_")
    ? outJsonFile.replace(/\.json$/i, ".report.md")
    : OUT_PATH
      ? path.join(MODELS_DIR, `${path.basename(outJsonFile, ".json")}-report.md`)
      : path.join(MODELS_DIR, `${DECK_ID}-optimize-report.md`);
  const md = [
    `# Decklist Optimization Report: ${origDeck.name}`,
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Status:** ${statusLabel}`,
    `- **Banlist:** ${activeBanlist.name} | **Final Legality:** ${leg.legal ? "LEGAL" : "ILLEGAL: " + leg.violations.join("; ")}`,
    `- **Baseline:** ${formatResult(baseRes)}`,
    `- **Final:** ${formatResult(finalRes)} ${finalRes?.pairedMeta && /^Held-Out Final/i.test(finalRes.label || "")
      ? `(paired delta **${finalRes.pairedMeta.deltaMatchEv >= 0 ? "+" : ""}${finalRes.pairedMeta.deltaMatchEv.toFixed(2)}** vs paired baseline ${finalRes.baseMatchEv})`
      : `(delta **${(finalRes.matchEv - baseRes.matchEv) >= 0 ? "+" : ""}${(finalRes.matchEv - baseRes.matchEv).toFixed(2)}**)`}`,
    "",
    "## Decklist Diff vs Baseline",
    ...(mainDiff.length || extraDiff.length ? [...mainDiff, ...extraDiff.map((x) => x + " [ED]")] : ["- (No changes accepted)"]),
    "",
    "## Stage D1 Rounds (Best-of-Batch + Engine-Level Mutations)",
    ...(roundLog.length ? roundLog.map((l) => `- ${l}`) : ["- (No D1 rounds executed)"]),
    "",
    "## Stage D2 Tech Discovery",
    ...(d2Log.length ? d2Log.map((l) => `- ${l}`) : ["- (No D2 candidates executed)"]),
    "",
    "## Card Impact Telemetry",
    `- **MVPs:** ${(finalRes.cardTelemetry?.mvpCards || []).map((x) => `${x.name} (${Math.round(x.playRate * 100)}%, n=${x.played})`).join(", ") || "(none)"}`,
    `- **Low-Usage Main:** ${(finalRes.cardTelemetry?.deadMain || []).map((x) => `${x.name} (${Math.round(x.playRate * 100)}%, drawn=${x.drawn})`).join(", ") || "(none)"}`,
    `- **Unused Unlocked Extra:** ${(finalRes.cardTelemetry?.deadExtra || []).map((x) => x.name).join(", ") || "(none)"}`,
    "",
  ];
  fs.writeFileSync(reportFile, md.join("\n"), "utf8");
  return { ydkFile, reportFile };
}

async function main() {
  console.log(`=== WITCHCRAFTER-ZERO STAGE D${DISCOVER_TECH ? "1+D2" : "1"}: VERIFIED UNBIASED OPTIMIZER (${baseDeck.name}) ===`);
  console.log(`Solvers: G1=${path.basename(G1_EXE)} | G2=${path.basename(G2_EXE)} | Banlist=${activeBanlist.name}${coreLockedMin.size > 0 ? ` | CoreLock=${coreLockedMin.size} cards` : ""} | TargetClosure=ON | ExactCRN=ON | 3-Split=ON`);
  console.log(`Mode=${MODE} | Hands=${HANDS} Screen / ${CONFIRM_HANDS} Confirm / ${TEST_HANDS} HeldOutTest | Budget=${MS_PER_HAND}ms/hand | Weights: ${Math.round(G1_WEIGHT * 100)}% G1 / ${Math.round((1 - G1_WEIGHT) * 100)}% G2`);
  console.log(`G1 Model: ${G1_MODEL ? path.basename(G1_MODEL) : "(uniform)"} | G2 Model: ${G2_MODEL ? path.basename(G2_MODEL) : "(uniform)"}`);

  const g1Daemon = G1_WEIGHT > 0 ? new G1Daemon() : null;
  const g2Daemon = G1_WEIGHT < 1 ? new G2Daemon() : null;
  let roundLog = [];
  let d2Log = [];
  const outFile = OUT_PATH
    ? path.resolve(ROOT, OUT_PATH)
    : path.join(ROOT, "data", "decks", `${DECK_ID}-optimized.json`);
  const stateFile = outFile.includes("_tmp_")
    ? outFile.replace(/\.json$/i, ".state.json")
    : path.join(MODELS_DIR, `${path.basename(outFile, ".json")}.optimize-state.json`);

  try {
    let baseRes = null;
    let resumeState = null;
    if (MODE === "optimize" && RESUME && fs.existsSync(stateFile)) {
      try {
        const st = JSON.parse(fs.readFileSync(stateFile, "utf8"));
        if (st && st.baseRes) {
          resumeState = st;
          baseRes = st.baseRes;
          roundLog = Array.isArray(st.roundLog) ? st.roundLog : [];
          d2Log = Array.isArray(st.d2Log) ? st.d2Log : [];
          console.log(`[RESUME] Loaded checkpoint from ${path.basename(stateFile)} (D1 round ${st.completedRound ?? 0}/${ROUNDS}, D2 idx ${st.completedD2Idx ?? -1})`);
          console.log(`  [BASE] ${formatResult(baseRes)}`);
        }
      } catch (err) {
        console.warn(`[RESUME] Failed to parse checkpoint ${path.basename(stateFile)}: ${err?.message || err} — starting fresh.`);
      }
    }
    if (!baseRes) {
      baseRes = await evaluateCandidateDeck("Baseline", baseDeck, g1Daemon, g2Daemon);
      console.log(`  [BASE] ${formatResult(baseRes)}`);
    }

    if (MODE === "compare") {
      const spec = TRY_CUT ? `-${TRY_CUT}` : MUTATE_SPEC;
      const candDeck = applyMutation(baseDeck, spec);
      const tc = checkTargetClosure(baseDeck, candDeck, ocgCards, ocgScripts);
      if (!tc.valid) {
        console.log(`  ⚠️ TARGET-CLOSURE VIOLATION: ${tc.violations.map((v) => `${v.sourceName} loses target (${v.lostTargets.join(", ")}) for ${v.queryDesc}`).join(" | ")}`);
      }
      const access = isDeckAccessibleChange(baseDeck, candDeck, ocgCards, ocgScripts);
      if (access.requiresFullPairedCrn) {
        console.log(`  [ESTIMATOR] Exact Full Paired CRN (${access.reasons.slice(0, 3).join("; ")})`);
      }
      const candRes = await evaluateCandidateSmart(`Candidate (${spec})`, baseDeck, baseRes, candDeck, g1Daemon, g2Daemon);
      const delta = candRes.pairedMeta ? candRes.pairedMeta.deltaMatchEv : +(candRes.matchEv - baseRes.matchEv).toFixed(2);
      const ok = tc.valid && passesAcceptance(candRes, baseRes);
      const tVal = candRes.pairedMeta ? candRes.pairedMeta.pairedT : (candRes.stratifiedMeta ? candRes.stratifiedMeta.pairedT : 0);
      const bad = !tc.valid || delta <= -0.35 || (candRes.stratifiedMeta && delta <= -0.25 && tVal <= -1.45);
      console.log(`  [CAND] ${formatResult(candRes)}`);
      console.log(`  VERDICT: ${ok ? "✅ UPGRADE" : bad ? "❌ DOWNGRADE" : "➖ NEUTRAL / NOISE"} (Match EV delta: ${delta >= 0 ? "+" : ""}${delta}, t=${tVal >= 0 ? "+" : ""}${tVal}${tc.valid ? "" : ", TARGET-CLOSURE VIOLATION"})`);
      if (OUT_PATH && ok) {
        const outFile = path.resolve(ROOT, OUT_PATH);
        fs.writeFileSync(outFile, JSON.stringify(candDeck, null, 2), "utf8");
        console.log(`  Saved upgraded decklist to ${OUT_PATH}`);
      }
    } else if (MODE === "discover-tech") {
      const d2 = await runTechDiscovery(baseDeck, baseRes, g1Daemon, g2Daemon, d2Log);
      const delta = +(d2.bestRes.matchEv - baseRes.matchEv).toFixed(2);
      console.log(`\n=== STAGE D2 COMPLETE: Best Match EV=${d2.bestRes.matchEv} (delta ${delta >= 0 ? "+" : ""}${delta}, upgrades=${d2.upgrades}) ===`);
      if (OUT_PATH && d2.upgrades > 0) {
        const outFile = path.resolve(ROOT, OUT_PATH);
        fs.writeFileSync(outFile, JSON.stringify(d2.bestDeck, null, 2), "utf8");
        const ex = writeYdkAndReport(outFile, baseDeck, d2.bestDeck, baseRes, d2.bestRes, roundLog, d2Log);
        console.log(`  Saved -> ${outFile} | ${ex.ydkFile} | ${ex.reportFile}`);
      }
    } else if (MODE === "optimize") {
      let bestDeck = resumeState?.bestDeck ? cloneDeck(resumeState.bestDeck) : cloneDeck(baseDeck);
      let bestRes = resumeState?.bestRes ? resumeState.bestRes : baseRes;
      const triedSpecs = new Set(resumeState?.triedSpecs || []);
      let completedRound = Number(resumeState?.completedRound ?? 0);
      let completedD2Idx = Number(resumeState?.completedD2Idx ?? -1);
      let d2Upgrades = Number(resumeState?.d2Upgrades ?? 0);

      const saveCheckpoint = (statusLabel, meta = {}) => {
        const curRound = meta.completedRound ?? completedRound;
        const curD2Idx = meta.completedD2Idx ?? completedD2Idx;
        const curD2Up = meta.d2Upgrades ?? d2Upgrades;
        const ckDeck = meta.exportDeck || bestDeck;
        const ckRes = meta.exportRes || bestRes;
        fs.mkdirSync(path.dirname(stateFile), { recursive: true });
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        const payload = {
          deckId: DECK_ID,
          outFile,
          status: statusLabel,
          updatedAt: new Date().toISOString(),
          completedRound: curRound,
          completedD2Idx: curD2Idx,
          d2Upgrades: curD2Up,
          triedSpecs: [...triedSpecs],
          baseRes,
          bestDeck: ckDeck,
          bestRes: ckRes,
          roundLog,
          d2Log,
        };
        fs.writeFileSync(stateFile, JSON.stringify(payload, null, 2), "utf8");
        fs.writeFileSync(outFile, JSON.stringify(ckDeck, null, 2), "utf8");
        return writeYdkAndReport(outFile, baseDeck, ckDeck, baseRes, ckRes, roundLog, d2Log, statusLabel);
      };

      if (!resumeState) {
        saveCheckpoint("IN PROGRESS (Baseline)", { completedRound: 0, completedD2Idx: -1, d2Upgrades: 0 });
      }

      const startRound = completedRound + 1;
      for (let r = startRound; r <= ROUNDS; r++) {
        const rng = makeSeededRng(SEED + r * 313);
        const pool = proposeCandidateMutations(bestDeck, bestRes.cardTelemetry, rng).filter((m) => !triedSpecs.has(m.spec));
        if (pool.length === 0) {
          console.log(`No untried mutations left at Round ${r}.`);
          completedRound = ROUNDS;
          saveCheckpoint(`IN PROGRESS (D1 Exhausted @ R${r})`, { completedRound, completedD2Idx: -1, d2Upgrades: 0 });
          break;
        }
        // Guarantee diverse batch of up to 6: engine-level + rotated Arch/ED/Brick/Bridge/Tech + ratio tweaks!
        const shuffle = (arr) => [...arr].sort(() => rng() - 0.5);
        const p1 = shuffle(pool.filter((m) => m.priority === 1)).slice(0, 1);
        const p2 = shuffle(pool.filter((m) => m.priority === 2)).slice(0, 3);
        const p3 = shuffle(pool.filter((m) => m.priority === 3)).slice(0, Math.max(0, 6 - p1.length - p2.length));
        const batch = [...p1, ...p2, ...p3].slice(0, 6);

        const screenHands = Math.max(6, Math.round(HANDS * 0.65));
        console.log(`\n--- OPTIMIZER ROUND ${r}/${ROUNDS} (Screen=${screenHands}h -> Disjoint Confirm=${CONFIRM_HANDS}h | Batch=${batch.length}) ---`);
        let finalist = null;
        for (const m of batch) {
          triedSpecs.add(m.spec);
          const candDeck = m.deck ? cloneDeck(m.deck) : applyMutation(bestDeck, m.spec);
          const res = await evaluateCandidateSmart(m.desc, bestDeck, bestRes, candDeck, g1Daemon, g2Daemon, { hands: screenHands, seedBase: SCREEN_SEED_BASE + r * 3001 });
          const delta = res.pairedMeta ? res.pairedMeta.deltaMatchEv : +(res.matchEv - bestRes.matchEv).toFixed(2);
          const tVal = res.pairedMeta ? res.pairedMeta.pairedT : (res.stratifiedMeta ? res.stratifiedMeta.pairedT : 0);
          const se = res.pairedMeta
            ? Number(res.pairedMeta.combinedSE || 1.0)
            : (res.stratifiedMeta ? Number(res.stratifiedMeta.combinedSE || 1.0) : 1.0);
          const lcb = +(delta - 0.5 * se).toFixed(3);
          console.log(`  [SCR ${delta >= 0 ? "+" : ""}${delta} lcb=${lcb >= 0 ? "+" : ""}${lcb}] ${formatResult(res)}`);
          const isFinalist = delta >= 0.15 && (tVal >= 0.90 || ((res.evalMode === "full-paired" || res.evalMode === "two-stratum") && delta >= 0.30));
          const beatsFinalist = !finalist
            || lcb > finalist.lcb
            || (lcb === finalist.lcb && tVal > finalist.tVal)
            || (lcb === finalist.lcb && tVal === finalist.tVal && delta > finalist.delta);
          if (isFinalist && beatsFinalist) {
            finalist = { m, candDeck, res, delta, tVal, se, lcb };
          } else {
            roundLog.push(`R${r} — ${m.desc} (screen ${delta >= 0 ? "+" : ""}${delta}, t=${tVal}, lcb=${lcb >= 0 ? "+" : ""}${lcb})`);
          }
        }
        if (finalist) {
          // Stage 2: Disjoint Adaptive Single-Hypothesis Confirmation (Lean Theorem 3: two_stage_single_confirm)
          const confSeed = CONFIRM_SEED_BASE + r * 10007;
          const { res: confRes, gate, extended } = await confirmCandidateAdaptive(`${finalist.m.desc} [CONFIRM]`, bestDeck, finalist.candDeck, g1Daemon, g2Daemon, confSeed);
          const pm = confRes.pairedMeta;
          console.log(`  [CONF${extended ? " EXT" : ""} ${gate.accepted ? "✅" : "❌"} ${pm.deltaMatchEv >= 0 ? "+" : ""}${pm.deltaMatchEv}] ${formatResult(confRes)}${gate.accepted ? "" : " | BLOCKED: " + gate.reasons.join("; ")}`);
          roundLog.push(`R${r} ${gate.accepted ? "★" : "✕"} ${finalist.m.desc} (scr ${finalist.delta >= 0 ? "+" : ""}${finalist.delta} → conf${extended ? " ext" : ""} ${pm.deltaMatchEv >= 0 ? "+" : ""}${pm.deltaMatchEv}, t=${pm.pairedT}, G1P=${pm.deltaG1Pure}, G1H=${pm.deltaG1Ht}, G2=${pm.deltaG2Ev})`);
          if (gate.accepted) {
            bestDeck = finalist.candDeck;
            bestRes = { ...confRes, cardTelemetry: bestRes.cardTelemetry };
            console.log(`  🏆 [R${r}] CONFIRMED ON DISJOINT SPLIT: ${finalist.m.desc} (+${pm.deltaMatchEv} | t=${pm.pairedT} | ${bestDeck.mainDeck.reduce((a, c) => a + (c.count || 1), 0)}M/${bestDeck.extraDeck.reduce((a, c) => a + (c.count || 1), 0)}E)`);
          } else {
            console.log(`  [R${r}] Finalist rejected by disjoint Confirm / Soft-Pareto guardrails.`);
          }
        } else {
          console.log(`  [R${r}] No candidate cleared Screen threshold.`);
        }
        completedRound = r;
        completedD2Idx = -1;
        saveCheckpoint(`IN PROGRESS (D1 Round ${r}/${ROUNDS})`, { completedRound: r, completedD2Idx: -1, d2Upgrades: 0 });
      }

      if (DISCOVER_TECH) {
        const d2 = await runTechDiscovery(bestDeck, bestRes, g1Daemon, g2Daemon, d2Log, {
          startIdx: completedD2Idx + 1,
          upgrades: d2Upgrades,
          onProgress: (p) => {
            bestDeck = p.bestDeck;
            bestRes = p.bestRes;
            d2Upgrades = p.upgrades;
            completedD2Idx = p.completedD2Idx;
            saveCheckpoint(`IN PROGRESS (D2 Tech ${p.completedD2Idx + 1})`, {
              completedRound: Math.max(completedRound, ROUNDS),
              completedD2Idx: p.completedD2Idx,
              d2Upgrades,
            });
          },
        });
        bestDeck = d2.bestDeck;
        bestRes = d2.bestRes;
      }

      // Final Out-of-Sample Held-Out Test Audit & Auto-Rollback (Lean Theorem 6: rollback_guarantees_nonregression)
      const finalDiff = countDeckDiff(baseDeck, bestDeck);
      let finalExportDeck = bestDeck;
      let finalExportRes = bestRes;
      if (finalDiff.mainDiffCards > 0 || finalDiff.extraChanged) {
        console.log(`\n--- FINAL HELD-OUT TEST AUDIT (${TEST_HANDS} untouched hands on TEST_SEED_BASE=${TEST_SEED_BASE}) ---`);
        const testAudit = await evaluateCandidatePairedFull("Held-Out Final vs Baseline", baseDeck, bestDeck, g1Daemon, g2Daemon, { hands: TEST_HANDS, seedBase: TEST_SEED_BASE, unstratified: true });
        const tp = testAudit.pairedMeta;
        const passTest = tp.deltaMatchEv > 0 && tp.deltaG1Pure >= -0.50 && tp.deltaG1Ht >= -0.45 && tp.deltaG1Bricks <= 1 && tp.deltaG2Ev >= -3.50;
        console.log(`  [TEST AUDIT ${passTest ? "✅ KEEP" : "⏪ ROLLBACK"}] ${formatResult(testAudit)}`);
        roundLog.push(`FINAL HELD-OUT AUDIT: ${passTest ? "✅ KEEP" : "⏪ ROLLBACK"} (Δ=${tp.deltaMatchEv >= 0 ? "+" : ""}${tp.deltaMatchEv}, t=${tp.pairedT}, G1Pure=${tp.deltaG1Pure}, G1HT=${tp.deltaG1Ht}, Brk=${tp.deltaG1Bricks}, G2=${tp.deltaG2Ev})`);
        if (!passTest) {
          console.log(`  ⏪ AUTO-ROLLBACK: Candidate failed out-of-sample held-out audit -> reverting safely to Baseline!`);
          finalExportDeck = cloneDeck(baseDeck);
          finalExportRes = baseRes;
        } else {
          finalExportRes = { ...testAudit, cardTelemetry: bestRes.cardTelemetry };
        }
      }

      const ex = saveCheckpoint("COMPLETE", {
        completedRound: Math.max(completedRound, ROUNDS),
        completedD2Idx,
        d2Upgrades,
        exportDeck: finalExportDeck,
        exportRes: finalExportRes,
      });
      const finalSummaryStr = finalExportRes?.pairedMeta && /^Held-Out Final/i.test(finalExportRes.label || "")
        ? `Match EV=${finalExportRes.matchEv} (paired delta ${finalExportRes.pairedMeta.deltaMatchEv >= 0 ? "+" : ""}${finalExportRes.pairedMeta.deltaMatchEv.toFixed(2)} vs paired Base ${finalExportRes.baseMatchEv})`
        : `Match EV=${finalExportRes.matchEv} (vs Base ${baseRes.matchEv})`;
      console.log(`\n=== OPTIMIZATION COMPLETE: ${finalSummaryStr} ===`);
      console.log(`  JSON:   ${outFile}`);
      console.log(`  YDK:    ${ex.ydkFile}`);
      console.log(`  Report: ${ex.reportFile}`);
      console.log(`  State:  ${stateFile}`);
    }
  } finally {
    if (g1Daemon) g1Daemon.close();
    if (g2Daemon) g2Daemon.close();
  }
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
