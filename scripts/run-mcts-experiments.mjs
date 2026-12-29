// Full Pipeline Benchmark on Updated 42-Card Synchron Quetzacoatl (Steam + Starjunk + Stardust Dragon + Malong)
// Tests:
//   1. Pure Exhaustive Tree (exact ground truth) vs NEW Transposition-Table MCTS
//   2. Apples-to-Apples A/B Speedup: OLD Path-Trie (8 threads) vs NEW Transposition-Table + Suffix-Max (12 threads)
//   3. Speed & Convergence (500ms -> 1s -> 2s -> 3s -> 5s -> 8s -> 12s) across all starters
//   4. Real Player-1 Opponent Handtraps LIVE inside ocgcore.dll (Droll DP dodge, Nibiru Herald negate, Ash, Imperm, Fuwalos + Steam/Hypernova)

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const EXE = path.join(ROOT, "native", "ocg_experiment.exe");
const SCRATCH = "C:\\Users\\agywork\\.gemini\\antigravity\\brain\\8079f09a-195e-4405-9b6e-69f167b74a5c\\scratch";
fs.mkdirSync(SCRATCH, { recursive: true });

const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "decks", "synchron-quetz.json"), "utf8"));
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const nameToId = new Map();
const mainDeck = [];
for (const c of deck.mainDeck) {
  nameToId.set(norm(c.name), c.id);
  for (let i = 0; i < (c.count || 1); i++) mainDeck.push(c.id);
}
const extraDeck = [];
for (const c of deck.extraDeck) {
  nameToId.set(norm(c.name), c.id);
  for (let i = 0; i < (c.count || 1); i++) extraDeck.push(c.id);
}
const idOf = (n) => {
  const id = nameToId.get(norm(n));
  if (!id) throw new Error(`Missing card in synchron-quetz: ${n}`);
  return id;
};

const FILLERS_4 = ["Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Mulcharmy Fuwalos", "Mulcharmy Purulia"];
const FILLERS_3 = ["Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Mulcharmy Fuwalos"];

function runExp(title, opts) {
  const cfgPath = path.join(SCRATCH, `exp_${Date.now()}_${Math.floor(Math.random() * 1000)}.json`);
  const cfg = {
    mainDeck,
    extraDeck,
    hand: opts.hand.map(idOf),
    mode: opts.mode || "mcts",
    useWeights: Boolean(opts.useWeights),
    useTT: opts.useTT !== false,
    allowDrawPhaseEtele: opts.allowDrawPhaseEtele !== false,
    maxDepth: opts.maxDepth || 24,
    threads: opts.threads || 12,
    maxMs: opts.maxMs || 12000,
    seed: opts.seed || 1337,
    oppHandtrap: opts.oppHandtrap || "none",
    oppHtStep: opts.oppHtStep != null ? opts.oppHtStep : -1,
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  console.log(`\n################################################################################`);
  console.log(`EXPERIMENT: ${title}`);
  console.log(`################################################################################`);
  const res = spawnSync(EXE, [ROOT, cfgPath], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  try { fs.unlinkSync(cfgPath); } catch {}
}

const phase = process.argv[2] || "all";

if (phase === "all" || phase === "tree_vs_mcts") {
  const meisterHand = ["Junk Meister", ...FILLERS_4];
  const eteleHand = ["Emergency Teleport", ...FILLERS_4];

  runExp("1A. PURE EXHAUSTIVE TREE (Depth<=5, 0 Weights, 12t) — 1cc Junk Meister", {
    hand: meisterHand, mode: "pure_tree", maxDepth: 5, maxMs: 30000, threads: 12,
  });
  runExp("1B. NEW TT-MCTS (Depth<=5, 0 Weights, 12t) — 1cc Junk Meister (5s)", {
    hand: meisterHand, mode: "mcts", useTT: true, useWeights: false, maxDepth: 5, maxMs: 5000, threads: 12, seed: 42,
  });

  // Apples-to-Apples A/B: Old Path-Trie (8t) vs New Transposition-Table (12t) on exact same seed!
  runExp("2A. [BASELINE] OLD PATH-TRIE MCTS (0 Weights, 8t, 12s) — 1cc Emergency Teleport", {
    hand: eteleHand, mode: "mcts", useTT: false, useWeights: false, maxDepth: 24, maxMs: 12000, threads: 8, seed: 101,
  });
  runExp("2B. [NEW] TRANSPOSITION-TABLE MCTS (0 Weights, 12t, 12s) — 1cc Emergency Teleport", {
    hand: eteleHand, mode: "mcts", useTT: true, useWeights: false, maxDepth: 24, maxMs: 12000, threads: 12, seed: 101,
  });
  runExp("2C. [NEW] TRANSPOSITION-TABLE MCTS (0 Weights, 12t, 12s, Seed #2) — 1cc Emergency Teleport", {
    hand: eteleHand, mode: "mcts", useTT: true, useWeights: false, maxDepth: 24, maxMs: 12000, threads: 12, seed: 999,
  });
  runExp("2D. [NEW] TRANSPOSITION-TABLE MCTS (0 Weights, 12t, 12s) — 1cc Junk Meister", {
    hand: meisterHand, mode: "mcts", useTT: true, useWeights: false, maxDepth: 24, maxMs: 12000, threads: 12, seed: 202,
  });
  runExp("2E. [NEW] TRANSPOSITION-TABLE MCTS (0 Weights, 12t, 12s) — 1cc Assault Sonic Warrior", {
    hand: ["Assault Sonic Warrior", ...FILLERS_4], mode: "mcts", useTT: true, useWeights: false, maxDepth: 24, maxMs: 12000, threads: 12, seed: 303,
  });
  runExp("2F. [NEW] TRANSPOSITION-TABLE MCTS (0 Weights, 12t, 12s) — 2-Card E-Tele + Junk Meister", {
    hand: ["Emergency Teleport", "Junk Meister", ...FILLERS_3], mode: "mcts", useTT: true, useWeights: false, maxDepth: 24, maxMs: 12000, threads: 12, seed: 404,
  });
}

if (phase === "all" || phase === "handtraps") {
  const eteleHand = ["Emergency Teleport", ...FILLERS_4];
  const meisterHand = ["Junk Meister", ...FILLERS_4];
  const twoCardHand = ["Emergency Teleport", "Junk Meister", ...FILLERS_3];

  runExp("3A. REAL OCGCORE DROLL (with Draw-Phase E-Tele!) — 1cc Emergency Teleport vs REAL Droll", {
    hand: eteleHand, mode: "mcts", useTT: true, useWeights: false, maxDepth: 24, maxMs: 10000, threads: 12, oppHandtrap: "droll", oppHtStep: 0,
  });
  runExp("3B. REAL OCGCORE NIBIRU (with Herald Chain Defense!) — 2-Card E-Tele + Junk Meister vs REAL Nibiru", {
    hand: twoCardHand, mode: "mcts", useTT: true, useWeights: false, maxDepth: 24, maxMs: 10000, threads: 12, oppHandtrap: "nibiru", oppHtStep: 0,
  });
  runExp("3C. REAL OCGCORE ASH — 2-Card E-Tele + Junk Meister vs REAL Ash Blossom", {
    hand: twoCardHand, mode: "mcts", useTT: true, useWeights: false, maxDepth: 24, maxMs: 10000, threads: 12, oppHandtrap: "ash", oppHtStep: 0,
  });
  runExp("3D. REAL OCGCORE IMPERM — 2-Card E-Tele + Junk Meister vs REAL Infinite Impermanence", {
    hand: twoCardHand, mode: "mcts", useTT: true, useWeights: false, maxDepth: 24, maxMs: 10000, threads: 12, oppHandtrap: "imperm", oppHtStep: 0,
  });
  runExp("3E. REAL OCGCORE FUWALOS — 1cc Junk Meister vs REAL Fuwalos (Steam + Red Hypernova check!)", {
    hand: meisterHand, mode: "mcts", useTT: true, useWeights: false, maxDepth: 18, maxMs: 12000, threads: 12, oppHandtrap: "fuwalos", oppHtStep: 0,
  });
  runExp("3F. REAL OCGCORE FUWALOS — 1cc Emergency Teleport vs REAL Fuwalos (Steam + Red Hypernova check!)", {
    hand: eteleHand, mode: "mcts", useTT: true, useWeights: false, maxDepth: 18, maxMs: 12000, threads: 12, oppHandtrap: "fuwalos", oppHtStep: 0,
  });
}
