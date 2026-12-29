// Witchcrafter-Zero: Single-Deck AlphaZero Self-Play & Adversarial Board-Breaker Trainer
// Trains an in-process Policy + Value Neural Network (data/models/<deck>-az.json)
// via PUCT MCTS self-play on real 5-card hands + Meta Weekly #259/#260 handtraps,
// and pits the Going-Second solver against its own Hall-of-Fame boards!
//
// Usage:
//   node scripts/alphazero-train.mjs --deck witchcrafter-endymion --gens 20 --hands-per-gen 30 --ms 8000
//   node scripts/alphazero-train.mjs --deck witchcrafter-endymion --adversarial-only

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildMergedSolverProfile } from "../src/universal-deck-profiler.mjs";
import { analyzeGoingSecondHand } from "../src/going-second-engine.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const G2_EXE = path.join(ROOT, "native", "ocg_going_second.exe");
const TRAINER_EXE = path.join(ROOT, "native", "az_trainer.exe");
const MODELS_DIR = path.join(ROOT, "data", "models");
fs.mkdirSync(MODELS_DIR, { recursive: true });

const args = process.argv.slice(2);
function getFlag(name, def) {
  const idx = args.indexOf("--" + name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : def;
}
const hasFlag = (name) => args.includes("--" + name);

const DEFAULT_SOLVER = fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_5.exe"))
  ? path.join("native", "ocg_live_solver_v4_5.exe")
  : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_4.exe"))
    ? path.join("native", "ocg_live_solver_v4_4.exe")
  : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_3.exe"))
    ? path.join("native", "ocg_live_solver_v4_3.exe")
    : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_2.exe"))
      ? path.join("native", "ocg_live_solver_v4_2.exe")
      : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_1.exe"))
        ? path.join("native", "ocg_live_solver_v4_1.exe")
        : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4.exe"))
          ? path.join("native", "ocg_live_solver_v4.exe")
          : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v3.exe"))
            ? path.join("native", "ocg_live_solver_v3.exe")
            : path.join("native", "ocg_live_solver.exe");
const SOLVER_EXE = path.resolve(ROOT, getFlag("solver", DEFAULT_SOLVER));
const DECK_ID = getFlag("deck", "witchcrafter-endymion");
const MODEL_TAG = getFlag("model-tag", "").trim();
const tagSuffix = MODEL_TAG ? `-${MODEL_TAG}` : "";
const CURRICULUM = getFlag("curriculum", "mixed").toLowerCase(); // pure | ht | mixed
const WORLDS = Math.max(1, Number(getFlag("worlds", "4")));
const ARENA_WORLDS = Math.max(1, Number(getFlag("arena-worlds", "4")));
const ELITE_FRAC = Math.max(0.0, Math.min(0.8, Number(getFlag("replay-elite-frac", "0.35"))));
const GENS = Math.max(1, Number(getFlag("gens", "15")));
const HANDS_PER_GEN = Math.max(4, Number(getFlag("hands-per-gen", "30")));
const MS_PER_HAND = Math.max(2000, Number(getFlag("ms", "8000")));
const HIDDEN_DIM = Math.max(32, Number(getFlag("hidden", "256")));
const EPOCHS = Math.max(1, Number(getFlag("epochs", "2")));
const LR = Number(getFlag("lr", "0.001"));
const MAX_REPLAY_SAMPLES = Math.max(500, Number(getFlag("replay-max", "8000")));
const EARLY_STOP_STALE = Math.max(0, Number(getFlag("early-stop-stale", "8")));
const ADV_EVERY = Math.max(1, Number(getFlag("adv-every", "5")));
const ADV_HANDS = Math.max(2, Number(getFlag("adv-hands", "8")));
const ADV_ONLY = hasFlag("adversarial-only");
const EVAL_ONLY = hasFlag("eval-only");
const EVAL_MODEL_OVERRIDE = getFlag("model-file", "").trim();
const THREADS = Math.max(1, Number(getFlag("threads", String(Math.min(10, Math.max(4, os.cpus().length))))));

const deckPath = path.join(ROOT, "data", "decks", `${DECK_ID}.json`);
const modelPath = path.join(MODELS_DIR, `${DECK_ID}-az${tagSuffix}.json`);
const bestModelPath = path.join(MODELS_DIR, `${DECK_ID}-az${tagSuffix}.best.json`);
const replayPath = path.join(MODELS_DIR, `${DECK_ID}-replay${tagSuffix}.jsonl`);
const eliteReplayPath = path.join(MODELS_DIR, `${DECK_ID}-replay-elite${tagSuffix}.jsonl`);
const recentReplayPath = path.join(MODELS_DIR, `${DECK_ID}-replay-recent${tagSuffix}.jsonl`);
const hofPath = path.join(MODELS_DIR, `${DECK_ID}-hall-of-fame${tagSuffix}.json`);
const logMdPath = path.join(MODELS_DIR, `${DECK_ID}-training-log${tagSuffix}.md`);
const advMdPath = path.join(MODELS_DIR, `${DECK_ID}-adversarial-report${tagSuffix}.md`);
const ARENA_EVERY = Math.max(1, Number(getFlag("arena-every", "3")));
const ARENA_MS = Math.max(2000, Number(getFlag("arena-ms", "4000")));

const deck = JSON.parse(fs.readFileSync(deckPath, "utf8"));
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};

let fuwalosTax = 0.85;
const calibPath = path.join(ROOT, "data", "meta-fuwalos-calibration.json");
if (fs.existsSync(calibPath)) {
  try { fuwalosTax = Number(JSON.parse(fs.readFileSync(calibPath, "utf8")).calibratedFuwalosDrawTax || 0.85); } catch {}
}

const mainDeckIds = [];
const extraDeckIds = [];
const nameToId = new Map();
for (const c of deck.mainDeck || []) {
  nameToId.set(c.name.toLowerCase(), c.id);
  for (let i = 0; i < (c.count || 1); i++) mainDeckIds.push(c.id);
}
for (const c of deck.extraDeck || []) {
  nameToId.set(c.name.toLowerCase(), c.id);
  for (let i = 0; i < (c.count || 1); i++) extraDeckIds.push(c.id);
}
const { deckProfile } = buildMergedSolverProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
const SYSTEM_IDS = [12580477, 55144522, 53129443, 83764718, 19613556, 70095154, 32909498, 89631139, 14558127, 10045474, 27204311, 94145021, 23434538, 42141493, 84192580, 59438930, 26932788, 70088809, 97204936, 93125329];
const allIds = new Set([...mainDeckIds, ...extraDeckIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
const cardsSubset = {};
const scriptsSubset = {};
for (const id of allIds) {
  if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
  if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
}

// Tournament Meta Weekly #259/#260 weighted Blind Multi-World HT sampler (with Fydraulis + reactive Fuwalos/Maxx "C" + timing variety)
function pickHtStep() {
  const r = Math.random();
  return r < 0.55 ? 0 : (r < 0.80 ? 1 : 2);
}

const BLIND_HT_POOL = [
  { w: 0.24, name: "ash", makeSpecs: () => [{ ht: "ash", step: pickHtStep() }] },
  { w: 0.17, name: "imperm", makeSpecs: () => [{ ht: "imperm", step: pickHtStep() }] },
  { w: 0.12, name: "fydraulis", makeSpecs: () => [{ ht: "fydraulis", step: pickHtStep() }] },
  { w: 0.11, name: "droll", makeSpecs: () => [{ ht: "droll", step: 0 }] },
  { w: 0.10, name: "fuwalos_mp", makeSpecs: () => [{ ht: "fuwalos_mp", step: 0 }] },
  { w: 0.09, name: "nibiru", makeSpecs: () => [{ ht: "nibiru", step: 0 }] },
  { w: 0.06, name: "ogre", makeSpecs: () => [{ ht: "ogre", step: pickHtStep() }] },
  { w: 0.05, name: "maxx_c_mp", makeSpecs: () => [{ ht: "maxx_c_mp", step: 0 }] },
  { w: 0.06, name: "ash+imperm", makeSpecs: () => [{ ht: "ash", step: 0 }, { ht: "imperm", step: 1 }] },
];

const nonComboHtIdSet = new Set([14558127, 10045474, 27204311, 94145021, 23434538, 42141493, 84192580, 59438930, 97268402, 70088809]);
for (const nm of deckProfile.handtraps || []) {
  const id = nameToId.get(String(nm).toLowerCase());
  if (id) nonComboHtIdSet.add(id);
}

function sampleFromPool(pool) {
  let r = Math.random();
  for (const h of pool) {
    r -= h.w;
    if (r <= 0) return h;
  }
  return pool[0];
}

function sampleMultiWorldHt(worlds = WORLDS) {
  if (CURRICULUM === "pure") return { name: "none", specs: [], worldHandtraps: null, worldLabels: null };
  const wCount = Math.max(1, worlds);
  const pStandby = CURRICULUM === "ht" ? 0.18 : 0.14;
  const worldHandtraps = [];
  const worldLabels = [];

  if (Math.random() < pStandby) {
    const isMaxx = Math.random() >= 0.72;
    const baseName = isMaxx ? "maxx_c" : "fuwalos";
    for (let w = 0; w < wCount; w++) {
      if (wCount >= 4 && w === wCount - 1) {
        worldHandtraps.push([{ ht: baseName, step: 0 }, { ht: "ash", step: Math.random() < 0.65 ? 0 : 1 }]);
        worldLabels.push(`${baseName}+ash`);
      } else {
        worldHandtraps.push([{ ht: baseName, step: 0 }]);
        worldLabels.push(baseName);
      }
    }
    return { name: `${baseName}+blind`, specs: worldHandtraps[0], worldHandtraps, worldLabels };
  }

  const extraFree = CURRICULUM !== "ht" && wCount >= 4 && Math.random() < 0.50;
  for (let w = 0; w < wCount; w++) {
    if (w === 0 || (extraFree && w === 1)) {
      worldHandtraps.push([]);
      worldLabels.push("none");
    } else {
      const picked = sampleFromPool(BLIND_HT_POOL);
      worldHandtraps.push(picked.makeSpecs());
      worldLabels.push(picked.name);
    }
  }
  return { name: `blind[${worldLabels.join(",")}]`, specs: worldHandtraps[0], worldHandtraps, worldLabels };
}

function randomDeckSeeds(count) {
  const seeds = [];
  for (let i = 0; i < count; i++) seeds.push(Math.floor(Math.random() * 2000000000) + 1);
  return seeds;
}

function makeArenaDeckSeeds(baseSeed, count) {
  const seeds = [];
  for (let i = 0; i < count; i++) seeds.push(baseSeed + i * 10007);
  return seeds;
}

function drawRandomHand(count = 5) {
  const pool = [...mainDeckIds];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

// Pause/Resume (P) & Save+Quit (Q) controls
let isPaused = false;
let resumeResolvers = [];
let activeDaemon = null;

function waitUntilResumed() {
  if (!isPaused) return Promise.resolve();
  return new Promise((r) => resumeResolvers.push(r));
}

function setupControls() {
  if (!process.stdin.isTTY) return;
  try {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (key) => {
      if (key === "\u0003" || key.toLowerCase() === "q") {
        console.log("\n🛑 [QUIT] Saving model & replay buffer and exiting cleanly...");
        if (activeDaemon) activeDaemon.close();
        try { process.stdin.setRawMode(false); } catch {}
        process.exit(42);
      } else if (key.toLowerCase() === "p") {
        if (!isPaused) {
          isPaused = true;
          console.log("\n⏸️  [PAUSED] Freeing 100% CPU... Press [P] to resume or [Q] to quit.");
          if (activeDaemon) activeDaemon.pauseNow();
        } else {
          isPaused = false;
          console.log("\n▶️  [RESUMED] Continuing AlphaZero self-play...");
          const list = resumeResolvers;
          resumeResolvers = [];
          for (const r of list) r();
        }
      }
    });
  } catch {}
}

class AzDaemon {
  constructor() {
    this.proc = null;
    this.runId = 0;
    this.buf = "";
    this.pending = null;
    this._spawn();
  }
  _spawn() {
    if (this.proc) return;
    this.buf = "";
    this.proc = spawn(SOLVER_EXE, [ROOT, "--daemon"], { windowsHide: true });
    this.proc.stdout.on("data", (chunk) => {
      this.buf += chunk.toString("utf8");
      let nl;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        try {
          const snap = JSON.parse(line);
          if (this.pending && snap.type === "snapshot" && snap.runId === this.pending.runId && snap.done) {
            const resolve = this.pending.resolve;
            clearTimeout(this.pending.timer);
            this.pending = null;
            resolve(snap);
          }
        } catch {}
      }
    });
    this.proc.on("exit", () => { this.proc = null; });
  }
  pauseNow() {
    if (this.pending) {
      const resolve = this.pending.resolve;
      clearTimeout(this.pending.timer);
      this.pending = null;
      resolve({ __paused: true });
    }
    this.close();
  }
  _solveOnce(handIds, oppHandtraps, maxMs, seed = 0, exportSamples = true, cPuct = 1.65, overrideModelPath = null, deckSeeds = null, worldHandtraps = null) {
    this._spawn();
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) {
          this.pending = null;
          resolve({ options: [], azSamples: [], rollouts: 0 });
        }
      }, maxMs + 10000);
      this.pending = { runId: myId, resolve, timer };
      try {
        const req = {
          cmd: "solve",
          runId: myId,
          resetTT: true,
          mainDeck: mainDeckIds,
          extraDeck: extraDeckIds,
          hand: handIds,
          prefixResponsesBase64: [],
          committedMacroSteps: 0,
          oppHandtraps,
          maxDepth: 40,
          threads: THREADS,
          maxMs,
          streamCheckpointsMs: [maxMs],
          fuwalosDrawTax: fuwalosTax,
          allowTopdeckDraws: true,
          exportAzSamples: exportSamples,
          azCPuct: cPuct,
          azModelPath: overrideModelPath || modelPath,
          cardsSubset,
          scriptsSubset,
          deckProfile,
        };
        if (seed > 0) req.seed = seed;
        if (Array.isArray(deckSeeds) && deckSeeds.length > 0) req.deckSeeds = deckSeeds;
        if (Array.isArray(worldHandtraps) && worldHandtraps.length > 0) req.worldHandtraps = worldHandtraps;
        this.proc.stdin.write(JSON.stringify(req) + "\n");
      } catch {
        clearTimeout(timer);
        this.pending = null;
        resolve({ __paused: true });
      }
    });
  }
  async solveHand(handIds, oppHandtraps, maxMs, seed = 0, exportSamples = true, cPuct = 1.65, overrideModelPath = null, deckSeeds = null, worldHandtraps = null) {
    while (true) {
      await waitUntilResumed();
      const snap = await this._solveOnce(handIds, oppHandtraps, maxMs, seed, exportSamples, cPuct, overrideModelPath, deckSeeds, worldHandtraps);
      if (snap && snap.__paused) continue;
      return snap;
    }
  }
  close() {
    if (!this.proc) return;
    try { this.proc.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n"); } catch {}
    try { this.proc.kill(); } catch {}
    this.proc = null;
  }
}

function resolveCardId(label) {
  const clean = String(label || "").replace(/@.*$/, "").replace(/\s*\(.*\)$/, "").trim().toLowerCase();
  return nameToId.get(clean) || 0;
}

// Stage 3: Adversarial Board-Breaker Self-Play — pit Going-Second solver against Hall-of-Fame boards!
async function runAdversarialStage(hofBoards) {
  if (!fs.existsSync(G2_EXE) || !hofBoards.length) return;
  const topBoards = hofBoards.slice(0, 5);
  console.log(`\n=== STAGE 3: ADVERSARIAL BOARD-BREAKER SELF-PLAY (${topBoards.length} Hall-of-Fame boards x ${ADV_HANDS} G2 hands) ===`);
  const results = [];
  const mainNames = [];
  for (const c of deck.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) mainNames.push(c.name);
  const drawNameHand = (n) => {
    const p = [...mainNames];
    for (let i = p.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
    return p.slice(0, n);
  };

  for (const b of topBoards) {
    const mzone = (b.zones || []).map(resolveCardId).filter(Boolean).map((code) => ({ code, def: false, overlays: [] }));
    const szone = (b.endSZone || []).map(resolveCardId).filter(Boolean).map((code) => ({ code, faceDown: true }));
    if (mzone.length === 0 && szone.length === 0) continue;
    let brokeCount = 0;
    let totalDamage = 0;
    let bestBreakerLine = "(could not break)";
    for (let h = 0; h < ADV_HANDS; h++) {
      await waitUntilResumed();
      try {
        const g2Res = await analyzeGoingSecondHand({
          deck,
          hand: drawNameHand(6),
          customOppBoard: { name: b.summary, mzone, szone, gy: [], extra: [] },
          maxMs: 6000,
          threads: Math.min(6, THREADS),
        });
        const best = g2Res?.best || g2Res?.options?.[0];
        const dmg = best?.totalDamage || best?.damage || 0;
        const cleared = best?.oppCleared || 0;
        totalDamage += dmg;
        if (dmg >= 8000 || (mzone.length > 0 && cleared >= mzone.length)) {
          brokeCount++;
          if (bestBreakerLine === "(could not break)") {
            bestBreakerLine = (best?.steps || []).slice(0, 5).map((s) => s.label || s).join(" -> ") || "Board Broken";
          }
        }
      } catch {}
    }
    const survivalPct = Math.round(((ADV_HANDS - brokeCount) / ADV_HANDS) * 100);
    results.push({
      summary: b.summary,
      bestInt: b.bestInt,
      ht: b.ht,
      survivalPct,
      avgDamage: Math.round(totalDamage / ADV_HANDS),
      bestBreakerLine,
    });
    console.log(`  [${b.bestInt} INT | ${b.ht}] Survival: ${survivalPct}% (${ADV_HANDS - brokeCount}/${ADV_HANDS} held, avgDmg=${Math.round(totalDamage / ADV_HANDS)}) | ${b.summary}`);
  }
  const md = [
    `# Witchcrafter-Zero Adversarial Board-Breaker Report (${DECK_ID})`,
    `- **Updated:** ${new Date().toISOString()} | **G2 Hands / Board:** ${ADV_HANDS}`,
    ``,
    `| Hall-of-Fame Board | INT | Built Under | Empirical Survival% | Avg G2 Damage | Best G2 Breaker Line |`,
    `| :--- | :---: | :---: | :---: | :---: | :--- |`,
    ...results.map((r) => `| ${r.summary} | **${r.bestInt}** | \`${r.ht}\` | **${r.survivalPct}%** | ${r.avgDamage} | ${r.bestBreakerLine} |`),
    ``,
  ];
  fs.writeFileSync(advMdPath, md.join("\n"), "utf8");
  console.log(`  Saved adversarial report to: ${advMdPath}`);
}

// Deterministic 12-hand Arena Suite (Blind Multi-World Meta HT gauntlet vs Pure Ceiling, each with fixed CRN multi-world deckSeeds!)
function fitArenaWorlds(arr4) {
  const out = [];
  for (let i = 0; i < ARENA_WORLDS; i++) out.push(arr4[i % arr4.length]);
  return out;
}

function buildFixedArenaSuite() {
  let s = 20261209;
  const nextRand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const suite = [];
  const replayNames = ["Witchcrafter Schmietta", "Witchcrafter Creation", "Witchcrafter Celebration", "Triple Tactics Talent", "Forbidden Crown"];
  const replayIds = replayNames.map((n) => nameToId.get(n.toLowerCase())).filter(Boolean);
  if (replayIds.length === 5) {
    const wHts = fitArenaWorlds([[], [{ ht: "ash", step: 1 }], [{ ht: "imperm", step: 0 }], [{ ht: "nibiru", step: 0 }]]);
    suite.push({
      handIds: replayIds,
      ht: { name: "blind(replay)[none,ash@1,imperm,nibiru]", specs: [] },
      worldHandtraps: wHts,
      seed: 77777,
      deckSeeds: makeArenaDeckSeeds(77777, ARENA_WORLDS),
    });
  }
  const blindMixes = [
    { name: "blind[none,ash,imperm,fydraulis]", worlds: [[], [{ ht: "ash", step: 0 }], [{ ht: "imperm", step: 0 }], [{ ht: "fydraulis", step: 0 }]] },
    { name: "blind[none,ash@1,fuwalos_mp,nibiru]", worlds: [[], [{ ht: "ash", step: 1 }], [{ ht: "fuwalos_mp", step: 0 }], [{ ht: "nibiru", step: 0 }]] },
    { name: "blind[none,ash,ash+imperm,imperm@1]", worlds: [[], [{ ht: "ash", step: 0 }], [{ ht: "ash", step: 0 }, { ht: "imperm", step: 1 }], [{ ht: "imperm", step: 1 }]] },
    { name: "blind[none,droll,fydraulis@1,ogre]", worlds: [[], [{ ht: "droll", step: 0 }], [{ ht: "fydraulis", step: 1 }], [{ ht: "ogre", step: 0 }]] },
    { name: "blind[none,imperm,nibiru,maxx_c_mp]", worlds: [[], [{ ht: "imperm", step: 0 }], [{ ht: "nibiru", step: 0 }], [{ ht: "maxx_c_mp", step: 0 }]] },
    { name: "blind[none,ash@2,imperm,fuwalos_mp]", worlds: [[], [{ ht: "ash", step: 2 }], [{ ht: "imperm", step: 0 }], [{ ht: "fuwalos_mp", step: 0 }]] },
    { name: "blind[none,ash@1,droll,fydraulis]", worlds: [[], [{ ht: "ash", step: 1 }], [{ ht: "droll", step: 0 }], [{ ht: "fydraulis", step: 0 }]] },
    { name: "blind[none,ogre@1,imperm@2,droll]", worlds: [[], [{ ht: "ogre", step: 1 }], [{ ht: "imperm", step: 2 }], [{ ht: "droll", step: 0 }]] },
    { name: "fuwalos+blind", worlds: [[{ ht: "fuwalos", step: 0 }], [{ ht: "fuwalos", step: 0 }], [{ ht: "fuwalos", step: 0 }], [{ ht: "fuwalos", step: 0 }, { ht: "ash", step: 0 }]] },
    { name: "fuwalos+blind", worlds: [[{ ht: "fuwalos", step: 0 }], [{ ht: "fuwalos", step: 0 }], [{ ht: "fuwalos", step: 0 }], [{ ht: "fuwalos", step: 0 }, { ht: "ash", step: 1 }]] },
    { name: "maxx_c+blind", worlds: [[{ ht: "maxx_c", step: 0 }], [{ ht: "maxx_c", step: 0 }], [{ ht: "maxx_c", step: 0 }], [{ ht: "maxx_c", step: 0 }, { ht: "ash", step: 0 }]] },
    { name: "blind[none,ash,imperm,ogre]", worlds: [[], [{ ht: "ash", step: 0 }], [{ ht: "imperm", step: 1 }], [{ ht: "ogre", step: 0 }]] },
  ];
  for (let k = 0; suite.length < 12 && k < blindMixes.length; k++) {
    const pool = [...mainDeckIds];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(nextRand() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const base = 70000 + k * 97;
    const wHts = fitArenaWorlds(blindMixes[k].worlds);
    suite.push({
      handIds: pool.slice(0, 5),
      ht: { name: blindMixes[k].name, specs: wHts[0] },
      worldHandtraps: wHts,
      seed: base,
      deckSeeds: makeArenaDeckSeeds(base, ARENA_WORLDS),
    });
  }
  return suite;
}

function buildPureArenaSuite() {
  let s = 20261210;
  const nextRand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const suite = [];
  const replayNames = ["Witchcrafter Schmietta", "Witchcrafter Creation", "Witchcrafter Celebration", "Triple Tactics Talent", "Forbidden Crown"];
  const replayIds = replayNames.map((n) => nameToId.get(n.toLowerCase())).filter(Boolean);
  if (replayIds.length === 5) {
    suite.push({ handIds: replayIds, ht: { name: "none(replay)", specs: [] }, seed: 77777, deckSeeds: makeArenaDeckSeeds(77777, ARENA_WORLDS) });
  }
  let attempt = 0;
  while (suite.length < 12 && attempt++ < 200) {
    const pool = [...mainDeckIds];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(nextRand() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const hand = pool.slice(0, 5);
    const engineCount = hand.filter((id) => !nonComboHtIdSet.has(id)).length;
    if (engineCount < 2) continue;
    const base = 81000 + suite.length * 131;
    suite.push({ handIds: hand, ht: { name: "none", specs: [] }, seed: base, deckSeeds: makeArenaDeckSeeds(base, ARENA_WORLDS) });
  }
  return suite;
}

function buildArenaSuite() {
  return CURRICULUM === "pure" ? buildPureArenaSuite() : buildFixedArenaSuite();
}

async function evaluateArena(daemon, suite, cPuct = 1.65, verbose = false, overrideModelPath = null) {
  let sumScore = 0, sumEvInt = 0, sumPeakInt = 0, maxPeakInt = 0, hands10Plus = 0, sumRollouts = 0;
  for (let i = 0; i < suite.length; i++) {
    const t = suite[i];
    const snap = await daemon.solveHand(t.handIds, t.ht.specs, ARENA_MS, t.seed, false, 1.65, overrideModelPath, t.deckSeeds, t.worldHandtraps || null);
    const top = (snap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
    const bScore = top?.bestScore || 0;
    const bPeakInt = top?.bestInt || 0;
    const bEvInt = top?.evInt ?? bPeakInt;
    const r = snap.rollouts || 0;
    sumScore += bScore;
    sumEvInt += bEvInt;
    sumPeakInt += bPeakInt;
    if (bPeakInt > maxPeakInt) maxPeakInt = bPeakInt;
    if (bPeakInt >= 10) hands10Plus++;
    sumRollouts += r;
    if (verbose) {
      const wTag = Array.isArray(top?.worldInts) && top.worldInts.length > 1 ? ` w=[${top.worldInts.join(",")}]` : "";
      console.log(`  [${i + 1}/${suite.length}] [${t.ht.name}] => ev=${bEvInt} / peak=${bPeakInt} INT (evScore=${bScore}, ${r}r${wTag}) | ${top?.summary || "(brick)"}`);
    }
  }
  return {
    avgScore: Math.round((sumScore / suite.length) * 100) / 100,
    avgEvInt: Math.round((sumEvInt / suite.length) * 100) / 100,
    avgInt: Math.round((sumEvInt / suite.length) * 100) / 100,
    avgPeakInt: Math.round((sumPeakInt / suite.length) * 100) / 100,
    maxPeakInt,
    hands10Plus,
    avgRollouts: Math.round(sumRollouts / suite.length),
  };
}

function readJsonlRecords(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const out = [];
  for (const line of fs.readFileSync(filePath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch {}
  }
  return out;
}

function updateStratifiedReplayBuffer(newSamples) {
  const eliteCap = Math.round(MAX_REPLAY_SAMPLES * ELITE_FRAC);
  const recentCap = Math.max(100, MAX_REPLAY_SAMPLES - eliteCap);

  let recent = readJsonlRecords(recentReplayPath);
  if (recent.length === 0 && !fs.existsSync(eliteReplayPath) && fs.existsSync(replayPath)) {
    recent = readJsonlRecords(replayPath);
  }
  recent = [...recent, ...newSamples].slice(-recentCap);

  let elite = readJsonlRecords(eliteReplayPath).filter((s) => !s.source);
  if (eliteCap > 0) {
    elite = [...elite, ...newSamples.filter((s) => !s.source)]
      .sort((a, b) => ((b.evScore ?? b.value * 32) - (a.evScore ?? a.value * 32)) || ((b.peakInt || 0) - (a.peakInt || 0)))
      .slice(0, eliteCap);
  } else {
    elite = [];
  }

  fs.writeFileSync(recentReplayPath, recent.map((s) => JSON.stringify(s)).join("\n") + (recent.length ? "\n" : ""), "utf8");
  fs.writeFileSync(eliteReplayPath, elite.map((s) => JSON.stringify(s)).join("\n") + (elite.length ? "\n" : ""), "utf8");

  const seenSid = new Set();
  const merged = [];
  for (const s of [...elite, ...recent]) {
    if (s.sid) {
      if (seenSid.has(s.sid)) continue;
      seenSid.add(s.sid);
    }
    merged.push(s);
  }
  fs.writeFileSync(replayPath, merged.map((s) => JSON.stringify(s)).join("\n") + (merged.length ? "\n" : ""), "utf8");
  return { total: merged.length, elite: elite.length, recent: recent.length };
}

function runTrainerWithWatchdog(curEpochs, curLr, prevPolicyLoss, genNum) {
  const bakPath = modelPath + ".pretrain.bak";
  fs.copyFileSync(modelPath, bakPath);
  let trainOut = "";
  try {
    trainOut = execFileSync(TRAINER_EXE, ["train", modelPath, replayPath, String(curEpochs), String(curLr)]).toString("utf8").trim();
    const polM = /PolicyLoss=([^\s|]+)/.exec(trainOut);
    const accM = /Top1Acc=([\d.]+)%/.exec(trainOut);
    const polLoss = polM ? Number(polM[1]) : NaN;
    const acc = accM ? Number(accM[1]) : 0;
    const isNan = !Number.isFinite(polLoss) || /NaN/i.test(trainOut);
    const lossSpike = genNum > 2 && prevPolicyLoss !== null && Number.isFinite(polLoss) && polLoss > prevPolicyLoss * 1.25;
    const overAcc = acc > 96.5;
    if (isNan || lossSpike || overAcc) {
      console.log(`  🚨 [TRAINER WATCHDOG] Triggered (${isNan ? "NaN" : overAcc ? `Top1Acc=${acc}%>96.5%` : `PolicyLoss spike ${polLoss} > ${(prevPolicyLoss * 1.25).toFixed(4)}`}) -> restoring pre-train weights & retrying safely (1 epoch, lr=${Math.max(0.00025, curLr * 0.5).toFixed(5)})`);
      fs.copyFileSync(bakPath, modelPath);
      const retryOut = execFileSync(TRAINER_EXE, ["train", modelPath, replayPath, "1", String(Math.max(0.00025, curLr * 0.5))]).toString("utf8").trim();
      const retryPolM = /PolicyLoss=([^\s|]+)/.exec(retryOut);
      if (!retryPolM || !Number.isFinite(Number(retryPolM[1])) || /NaN/i.test(retryOut)) {
        fs.copyFileSync(bakPath, modelPath);
        return { trainOut: `${retryOut} [RESTORED BAK]`, polLoss: prevPolicyLoss, acc };
      }
      const rAccM = /Top1Acc=([\d.]+)%/.exec(retryOut);
      return { trainOut: `${retryOut} [WATCHDOG]`, polLoss: Number(retryPolM[1]), acc: rAccM ? Number(rAccM[1]) : acc };
    }
    return { trainOut, polLoss, acc };
  } finally {
    try { if (fs.existsSync(bakPath)) fs.unlinkSync(bakPath); } catch {}
  }
}

async function main() {
  if (EVAL_ONLY) {
    const targetModel = EVAL_MODEL_OVERRIDE ? path.resolve(ROOT, EVAL_MODEL_OVERRIDE) : modelPath;
    if (!fs.existsSync(targetModel)) throw new Error(`Model file not found: ${targetModel}`);
    const arenaSuite = buildArenaSuite();
    const daemon = new AzDaemon();
    activeDaemon = daemon;
    try {
      console.log(`=== ARENA BENCHMARK [${CURRICULUM.toUpperCase()}]: ${path.basename(targetModel)} (${arenaSuite.length} hands x ${ARENA_WORLDS}w x ${ARENA_MS}ms, ${THREADS} threads, fixed cPuct=1.65) ===`);
      const res = await evaluateArena(daemon, arenaSuite, 1.65, true, targetModel);
      console.log(`RESULT: Avg Score=${res.avgScore} | Avg EV INT=${res.avgEvInt} | Avg Peak INT=${res.avgPeakInt} | Max Peak=${res.maxPeakInt} | 10+ INT Hands=${res.hands10Plus}/${arenaSuite.length} | Avg Rollouts=${res.avgRollouts}`);
    } finally {
      daemon.close();
      activeDaemon = null;
    }
    return;
  }

  if (!fs.existsSync(modelPath)) {
    console.log("Initializing Gen-0 AlphaZero v2 Residual neural network...");
    console.log(execFileSync(TRAINER_EXE, ["init", deckPath, modelPath, String(HIDDEN_DIM)]).toString("utf8").trim());
  }
  if (!fs.existsSync(bestModelPath)) fs.copyFileSync(modelPath, bestModelPath);

  let hof = [];
  if (fs.existsSync(hofPath)) {
    try { hof = JSON.parse(fs.readFileSync(hofPath, "utf8")); } catch {}
  }

  if (ADV_ONLY) {
    await runAdversarialStage(hof);
    return;
  }

  console.log(`=== WITCHCRAFTER-ZERO ALPHAZERO TRAINER: ${deck.name}${MODEL_TAG ? ` [${MODEL_TAG}]` : ""} (${CURRICULUM.toUpperCase()} | ${WORLDS}-World EV) ===`);
  console.log(`Solver: ${path.basename(SOLVER_EXE)} | Model: ${modelPath} | Generations: ${GENS} x ${HANDS_PER_GEN} hands (${MS_PER_HAND}ms/hand, ${THREADS} threads)`);
  console.log(`Safeguards: ${ARENA_WORLDS}-World CRN Arena every ${ARENA_EVERY} gens (${ARENA_MS}ms) | Stratified Buffer (${Math.round(ELITE_FRAC * 100)}% Elite) | Anti-Stall Confirm | Trainer Watchdog | Early-Stop=${EARLY_STOP_STALE === 0 ? "OFF" : EARLY_STOP_STALE}`);
  console.log(`Controls: Press [P] anytime to Pause/Resume (0% CPU) | [Q] to Save & Quit`);
  setupControls();

  const daemon = new AzDaemon();
  activeDaemon = daemon;
  const genLogs = [];
  const arenaSuite = buildArenaSuite();
  let curLr = LR;
  let curEpochs = EPOCHS;
  let curCPuct = 1.65;
  let staleArenas = 0;
  let prevPolicyLoss = null;

  try {
    console.log(`\n[ARENA] Evaluating starting Champion baseline on ${arenaSuite.length} fixed hands x ${ARENA_WORLDS} worlds (${ARENA_MS}ms/hand)...`);
    const baseArena = await evaluateArena(daemon, arenaSuite, 1.65);
    let bestArenaScore = baseArena.avgScore;
    let bestArenaEvInt = baseArena.avgEvInt;
    console.log(`[ARENA] Baseline Champion: Avg Score=${baseArena.avgScore} | Avg EV INT=${baseArena.avgEvInt} | Avg Peak=${baseArena.avgPeakInt} | 10+ INT=${baseArena.hands10Plus}/${arenaSuite.length}`);

    for (let g = 1; g <= GENS; g++) {
      console.log(`\n--- GENERATION ${g}/${GENS} (Self-Play: ${HANDS_PER_GEN} hands x ${WORLDS}w | epochs=${curEpochs}, lr=${curLr.toFixed(5)}, cPuct=${curCPuct.toFixed(2)}) ---`);
      let sumEvInt = 0, sumPeakInt = 0, sumScore = 0, peakInt = 0, hands10Plus = 0;
      let epHands = 0, seleneHands = 0, crossSheepHands = 0;
      const newSamples = [];
      let sampleSeq = 0;

      for (let i = 0; i < HANDS_PER_GEN; i++) {
        const handIds = drawRandomHand(5);
        const ht = sampleMultiWorldHt(WORLDS);
        const dSeeds = randomDeckSeeds(WORLDS);
        const snap = await daemon.solveHand(handIds, ht.specs, MS_PER_HAND, 0, true, curCPuct, null, dSeeds, ht.worldHandtraps);
        const opts = (snap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0));
        const top = opts[0] || null;
        const bPeakInt = top?.bestInt || 0;
        const bEvInt = top?.evInt ?? bPeakInt;
        const bScore = top?.bestScore || 0;
        sumEvInt += bEvInt;
        sumPeakInt += bPeakInt;
        sumScore += bScore;
        if (bPeakInt > peakInt) peakInt = bPeakInt;
        if (bPeakInt >= 10) hands10Plus++;

        const stepLabels = (top?.steps || []).map((s) => s.label || "");
        if (stepLabels.some((l) => l.includes("[End Phase]"))) epHands++;
        if (stepLabels.some((l) => l.includes("Selene")) || (top?.summary || "").includes("Selene")) seleneHands++;
        if (stepLabels.some((l) => l.includes("Cross-Sheep"))) crossSheepHands++;

        if (bPeakInt > 0 && Array.isArray(snap.azSamples)) {
          const sampleWeight = bPeakInt >= 10 ? 2.5 : (bPeakInt >= 9 || bEvInt >= 7.5 || (ht.name !== "none" && (bPeakInt >= 8 || bEvInt >= 5.5))) ? 2.0 : 1.0;
          for (const smp of snap.azSamples) {
            smp.weight = sampleWeight;
            smp.evScore = bScore;
            smp.peakInt = bPeakInt;
            smp.sid = `${g}_${++sampleSeq}`;
            newSamples.push(smp);
          }
        }

        if (top && bPeakInt >= 4) {
          const lastSt = top.steps?.length ? top.steps[top.steps.length - 1] : null;
          const replayResponsesBase64 = [];
          for (const st of top.steps || []) {
            if (Array.isArray(st.responsesBase64)) replayResponsesBase64.push(...st.responsesBase64);
          }
          const repHtName = top.worldHt || ht.name;
          let repSpecs = ht.specs;
          if (Array.isArray(ht.worldHandtraps) && Array.isArray(ht.worldLabels)) {
            const wi = ht.worldLabels.indexOf(repHtName);
            if (wi >= 0 && Array.isArray(ht.worldHandtraps[wi])) repSpecs = ht.worldHandtraps[wi];
          }
          hof.push({
            gen: g,
            ht: repHtName,
            worldHts: top.worldHts || ht.worldLabels || [],
            htSpecs: repSpecs,
            bestInt: bPeakInt,
            evInt: bEvInt,
            bestScore: top.peakScore ?? bScore,
            evScore: bScore,
            deckSeed: top.deckSeed || dSeeds[0],
            worldInts: top.worldInts || [],
            oppDraws: top.oppDraws || 0,
            summary: top.summary || "",
            handIds,
            zones: top.zoneLayout || [],
            endSZone: lastSt?.szoneAfter || [],
            endHand: lastSt?.handAfter || [],
            endGY: lastSt?.gyAfter || [],
            replayResponsesBase64,
            steps: stepLabels,
          });
          hof.sort((a, b) => b.bestInt - a.bestInt || (b.bestScore || 0) - (a.bestScore || 0));
          hof = hof.slice(0, 30);
        }

        if ((i + 1) % 4 === 0 || i + 1 === HANDS_PER_GEN || bPeakInt >= 8) {
          const wTag = Array.isArray(top?.worldInts) && top.worldInts.length > 1 ? ` w=[${top.worldInts.join(",")}]` : "";
          console.log(`  [Gen ${g} | ${i + 1}/${HANDS_PER_GEN}] [${ht.name.toUpperCase()}] => ev=${bEvInt} / peak=${bPeakInt} INT (evScore=${bScore}, ${snap.rollouts}r${wTag}) | ${top?.summary || "(brick)"}`);
        }
      }

      const bufStats = updateStratifiedReplayBuffer(newSamples);
      fs.writeFileSync(hofPath, JSON.stringify(hof, null, 2), "utf8");

      const trRes = runTrainerWithWatchdog(curEpochs, curLr, prevPolicyLoss, g);
      const trainOut = trRes.trainOut;
      if (Number.isFinite(trRes.polLoss)) prevPolicyLoss = trRes.polLoss;

      const avgEvInt = Math.round((sumEvInt / HANDS_PER_GEN) * 100) / 100;
      const avgPeakInt = Math.round((sumPeakInt / HANDS_PER_GEN) * 100) / 100;
      const avgScore = Math.round((sumScore / HANDS_PER_GEN) * 100) / 100;
      const epPct = Math.round((epHands / HANDS_PER_GEN) * 100);
      const selPct = Math.round((seleneHands / HANDS_PER_GEN) * 100);
      const csPct = Math.round((crossSheepHands / HANDS_PER_GEN) * 100);
      console.log(`  >> ${trainOut}`);
      console.log(`  >> Gen ${g} Summary: Avg EV INT=${avgEvInt} | Avg Peak=${avgPeakInt} | Max Peak=${peakInt} | 10+ INT=${hands10Plus}/${HANDS_PER_GEN} | Avg Score=${avgScore} | EP=${epPct}% Selene=${selPct}% CS=${csPct}% | Buffer=${bufStats.total} (elite=${bufStats.elite}, recent=${bufStats.recent})`);

      // Overfitting guard: only cool down once replay buffer is mature (>= 1500 samples)
      if (bufStats.total >= 1500 && trRes.acc > 90.0) {
        curEpochs = 1;
        curLr = Math.max(0.00025, curLr * 0.80);
        console.log(`  🛡️ [OVERFIT GUARD] Top1Acc=${trRes.acc.toFixed(1)}% > 90% (buffer=${bufStats.total}) -> cooling down to epochs=${curEpochs}, lr=${curLr.toFixed(5)}`);
      }

      // Anti-Stall CRN Multi-World Arena Gatekeeper (fixed cPuct=1.65)
      let arenaNote = "—";
      if (g % ARENA_EVERY === 0) {
        const passesBar = (r) => r.avgScore >= bestArenaScore - 0.10 || (r.avgEvInt > bestArenaEvInt + 0.10 && r.avgScore >= bestArenaScore - 0.25);
        let res = await evaluateArena(daemon, arenaSuite, 1.65);
        const promote = (r, tag = "") => {
          if (r.avgScore > bestArenaScore) bestArenaScore = r.avgScore;
          if (r.avgEvInt > bestArenaEvInt) bestArenaEvInt = r.avgEvInt;
          fs.copyFileSync(modelPath, bestModelPath);
          staleArenas = 0;
          curCPuct = 1.65;
          if (curEpochs > 1) curLr = Math.min(LR, Math.max(curLr, LR * 0.8));
          arenaNote = `✅ PROMOTED${tag} (${r.avgScore} / ${r.avgEvInt} EV INT / 10+:${r.hands10Plus})`;
          console.log(`  🏆 [ARENA] Candidate PROMOTED${tag}! Score=${r.avgScore} | EV INT=${r.avgEvInt} | 10+=${r.hands10Plus}/${arenaSuite.length} | Best=${bestArenaScore} -> saved ${path.basename(bestModelPath)}`);
        };
        const rollback = (r, reason) => {
          staleArenas++;
          fs.copyFileSync(bestModelPath, modelPath);
          curLr = staleArenas >= 3 ? Math.max(0.00045, LR * 0.65) : Math.max(0.00035, curLr * 0.85);
          curCPuct = Math.min(1.95, curCPuct + 0.10);
          arenaNote = `⏪ ROLLBACK (${r.avgScore} < ${bestArenaScore})`;
          console.log(`  ⏪ [ARENA ROLLBACK] ${reason} (${r.avgScore} < ${bestArenaScore}) -> restored Champion, lr=${curLr.toFixed(5)}, self-play cPuct=${curCPuct.toFixed(2)} (stale ${staleArenas}${EARLY_STOP_STALE > 0 ? "/" + EARLY_STOP_STALE : ""})`);
        };

        if (passesBar(res)) {
          promote(res);
        } else if (res.avgScore >= bestArenaScore - 0.45) {
          console.log(`  🔁 [ARENA CONFIRM] Slim miss (${res.avgScore} vs ${bestArenaScore}) -> running 1 confirmation check...`);
          const res2 = await evaluateArena(daemon, arenaSuite, 1.65);
          if (passesBar(res2)) {
            promote(res2, " (confirmed)");
          } else if (res2.avgScore >= bestArenaScore - 0.45 && staleArenas < 1) {
            staleArenas++;
            arenaNote = `⚠️ HOLD (${res2.avgScore} vs ${bestArenaScore})`;
            console.log(`  ⚠️ [ARENA HOLD] Mild miss (${res2.avgScore} vs ${bestArenaScore}) -> keeping Candidate weights for next gen (Champion ${bestArenaScore} untouched)`);
          } else {
            rollback(res2, "Confirmed regression");
          }
        } else {
          rollback(res, "Regression detected");
        }
      }

      genLogs.push({ gen: g, avgEvInt, peakInt, hands10Plus, avgScore, epPct, selPct, csPct, samples: bufStats.total, arenaNote, trainOut });
      const md = [
        `# Witchcrafter-Zero Training Log (${deck.name})`,
        `- **Model:** \`${path.basename(modelPath)}\` | **Best Champion:** \`${path.basename(bestModelPath)}\` (Arena Score: **${bestArenaScore}** | EV INT: **${bestArenaEvInt}**) | **Mode:** \`${CURRICULUM}\` (${WORLDS}w / Arena ${ARENA_WORLDS}w) | **Updated:** ${new Date().toISOString()}`,
        ``,
        `## Generation Progress`,
        `| Gen | EV INT | Peak | 10+ INT | Avg Score | EP / Selene / CS | Buffer | Arena Gatekeeper | Trainer Stats |`,
        `| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |`,
        ...genLogs.map((l) => `| ${l.gen} | **${l.avgEvInt}** | **${l.peakInt}** | ${l.hands10Plus}/${HANDS_PER_GEN} | ${l.avgScore} | ${l.epPct}% / ${l.selPct}% / ${l.csPct}% | ${l.samples} | ${l.arenaNote} | ${l.trainOut} |`),
        ``,
        `## Top Hall-of-Fame Boards Discovered`,
        `| Peak INT | EV INT | Score | HT | World INTs | Endboard |`,
        `| :---: | :---: | :---: | :---: | :---: | :--- |`,
        ...hof.slice(0, 15).map((h) => `| **${h.bestInt}** | ${h.evInt ?? h.bestInt} | ${h.bestScore} | \`${h.ht}\` | ${Array.isArray(h.worldInts) && h.worldInts.length ? `[${h.worldInts.join(",")}]` : "—"} | ${h.summary} |`),
        ``,
      ];
      fs.writeFileSync(logMdPath, md.join("\n"), "utf8");

      if (g % ADV_EVERY === 0 && hof.length > 0) {
        await runAdversarialStage(hof);
      }

      if (EARLY_STOP_STALE > 0 && staleArenas >= EARLY_STOP_STALE) {
        fs.copyFileSync(bestModelPath, modelPath);
        console.log(`\n🛑 [EARLY STOP] ${EARLY_STOP_STALE} consecutive Arena checks did not beat Champion (${bestArenaScore}). Restored best Champion weights and stopping cleanly!`);
        break;
      }
    }
    console.log(`\nALPHAZERO TRAINING COMPLETE!\n  Model:    ${modelPath}\n  Champion: ${bestModelPath}\n  Log:      ${logMdPath}\n  HoF:      ${hofPath}`);
  } finally {
    daemon.close();
    activeDaemon = null;
    if (process.stdin.isTTY) {
      try { process.stdin.setRawMode(false); process.stdin.pause(); } catch {}
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
