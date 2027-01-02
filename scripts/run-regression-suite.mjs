// Single Mandatory Regression Gate for Witchcrafter-Zero / Brew-Zero
// Runs syntax checks, Lean 4 proof audit (zero sorryAx!), all 3 invariant/synthesizer/island suites,
// and an optional fast live parallel Brew-Zero smoke test (--with-smoke).
//
// Usage:
//   node scripts/run-regression-suite.mjs
//   node scripts/run-regression-suite.mjs --with-smoke

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const WITH_SMOKE = process.argv.includes("--with-smoke");
const SKIP_PROBES = process.argv.includes("--skip-probes");

const SYNTAX_TARGETS = [
  "src/engine-catalog.mjs",
  "src/goal-package-synthesizer.mjs",
  "src/deck-invariants.mjs",
  "src/universal-deck-profiler.mjs",
  "src/solver-pool.mjs",
  "scripts/build-ocg-cache.mjs",
  "scripts/brew-deck.mjs",
  "scripts/optimize-decklist.mjs",
  "scripts/benchmark-vs-meta.mjs",
  "scripts/audit-depth-bias.mjs",
  "scripts/train-universal-backbone.mjs",
  "scripts/verify-invariants.mjs",
  "scripts/verify-goal-synthesizer.mjs",
  "scripts/verify-islands.mjs",
  "scripts/verify-solver-probes.mjs",
  "scripts/verify-universal-az.mjs",
  "scripts/verify-full-duel-arena.mjs",
  "scripts/run-full-duel-gauntlet.mjs",
  "src/full-duel-evaluator.mjs",
  "scripts/eval-deck-full-duel.mjs",
  "src/real-solver-duel-orchestrator.mjs",
  "scripts/run-real-solver-arena.mjs",
  "scripts/step5d-train-and-gate.mjs",
];

function runStep(title, cmd, cmdArgs, opts = {}) {
  const t0 = Date.now();
  process.stdout.write(`> ${title}... `);
  const res = spawnSync(cmd, cmdArgs, {
    cwd: opts.cwd || ROOT,
    encoding: "utf8",
    stdio: opts.stdio || "pipe",
  });
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  if (res.status !== 0) {
    console.log(`FAIL (${dt}s, exit=${res.status})`);
    if (res.stdout) {
      const failLines = res.stdout.split(/\r?\n/).filter((l) => /\bFAIL\b/.test(l)).slice(0, 30);
      if (failLines.length > 0) console.log("--- FAILED LINES ---\n" + failLines.join("\n") + "\n--------------------");
      console.log(res.stdout.slice(-1500));
    }
    if (res.stderr) console.log(res.stderr.slice(-1500));
    process.exit(res.status || 1);
  }
  console.log(`PASS (${dt}s)`);
  return res;
}

console.log("=== BREW-ZERO / WITCHCRAFTER-ZERO REGRESSION GATE ===");
const tAll = Date.now();

// 1. JS Syntax Checks
for (const rel of SYNTAX_TARGETS) {
  runStep(`node --check ${rel}`, process.execPath, ["--check", path.join(ROOT, rel)]);
}

// 2. Lean 4 Theorem Verification (ZERO sorryAx!)
const leanExe = path.join(os.homedir(), ".elan", "bin", "lean.exe");
if (fs.existsSync(leanExe)) {
  const leanRes = runStep("Lean 4 OptimizerTheorems.lean", leanExe, ["OptimizerTheorems.lean"], {
    cwd: path.join(ROOT, "proofs"),
  });
  const combined = `${leanRes.stdout || ""}\n${leanRes.stderr || ""}`;
  if (/sorryAx/i.test(combined)) {
    console.error("FAIL: sorryAx detected in Lean proofs!");
    process.exit(1);
  }
  console.log("  OK: 0 sorryAx axioms across all Lean theorems.");
} else {
  console.log("  WARN: lean.exe not found at ~/.elan/bin/lean.exe (skipped)");
}

// 3. Automated Multi-Archetype Suites
const inv = runStep("verify-invariants.mjs", process.execPath, [path.join(ROOT, "scripts/verify-invariants.mjs")]);
console.log("  " + (inv.stdout.trim().split("\n").pop() || ""));
const gs = runStep("verify-goal-synthesizer.mjs", process.execPath, [path.join(ROOT, "scripts/verify-goal-synthesizer.mjs")]);
console.log("  " + (gs.stdout.trim().split("\n").pop() || ""));
const isl = runStep("verify-islands.mjs", process.execPath, [path.join(ROOT, "scripts/verify-islands.mjs")]);
console.log("  " + (isl.stdout.trim().split("\n").pop() || ""));

if (!SKIP_PROBES) {
  const prb = runStep("verify-solver-probes.mjs (Tier 2 Golden Live-Duel Probes)", process.execPath, [path.join(ROOT, "scripts/verify-solver-probes.mjs")]);
  console.log("  " + (prb.stdout.trim().split("\n").pop() || ""));
  const uaz = runStep("verify-universal-az.mjs (Tier 2B Universal AZ v3)", process.execPath, [path.join(ROOT, "scripts/verify-universal-az.mjs")]);
  console.log("  " + (uaz.stdout.trim().split("\n").pop() || ""));
  const fda = runStep("verify-full-duel-arena.mjs (Tier 2C Full-Duel Reactive Arena)", process.execPath, [path.join(ROOT, "scripts/verify-full-duel-arena.mjs")]);
  console.log("  " + (fda.stdout.trim().split("\n").pop() || ""));
} else {
  console.log("  SKIP: verify-solver-probes.mjs + verify-universal-az.mjs + verify-full-duel-arena.mjs (--skip-probes)");
}

// 4. Optional Fast Live Parallel Brew-Zero Smoke Test
if (WITH_SMOKE) {
  const smokeRes = runStep(
    "Live parallel Brew-Zero smoke (unchained-step1-smoke, 4w)",
    process.execPath,
    [
      path.join(ROOT, "scripts/brew-deck.mjs"),
      "--core", "Unchained Soul of Shyama:2+,Unchained Twins - Sarama:1+,Unchained Twins - Rakea:1+,Unchained Twins - Aruha:1+,Unchained Soul Lord of Yama:1+,D/D/D Wave High King Caesar:1+,Reincarnation of the Unchained:2+",
      "--name", "unchained-step1-smoke",
      "--fast", "--fair-only",
      "--max-shells", "6", "--hands", "4", "--ms", "2000",
      "--fair-evo-rounds", "1", "--island-elites", "2",
      "--no-kb", "--threads", "4", "--workers", "4",
    ]
  );
  const outJson = path.join(ROOT, "data/decks/unchained-step1-smoke-brew.json");
  if (!fs.existsSync(outJson)) {
    console.error("FAIL: smoke deck JSON missing!");
    process.exit(1);
  }
  const deck = JSON.parse(fs.readFileSync(outJson, "utf8"));
  const ghosts = [...(deck.mainDeck || []), ...(deck.extraDeck || [])].filter((c) => Number(c.count ?? 1) <= 0);
  if (ghosts.length > 0) {
    console.error(`FAIL: ${ghosts.length} ghost (count<=0) entries in smoke deck!`);
    process.exit(1);
  }
  const lastLine = (smokeRes.stdout || "").trim().split("\n").filter((l) => /BREW-ZERO COMPLETE/.test(l)).pop() || "";
  console.log(`  OK: ${lastLine} | ghosts=0`);
}

console.log(`\n=== REGRESSION GATE PASSED (${((Date.now() - tAll) / 1000).toFixed(1)}s) ===`);
