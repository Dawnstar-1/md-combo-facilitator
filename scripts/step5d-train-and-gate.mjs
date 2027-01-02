// Step 5D: Zero-Pollution Dataset Filter, Native AzTrainer v3 Trainer, and Meta + Unseen CRN Gate
// NEVER overwrites data/models/universal-az-*.best.json! All outputs go into --out-dir.
//
// Usage:
//   node scripts/step5d-train-and-gate.mjs --label gen1 --in-dirs dir1,dir2 --out-dir data/models/step5d-cloud-gen1 --base-react fresh

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TRAINER_EXE = path.join(ROOT, "native", "az_trainer.exe");
const ARENA_SCRIPT = path.join(ROOT, "scripts", "run-real-solver-arena.mjs");
const REACT_OLD_BEST = path.join(ROOT, "data", "models", "universal-az-react.best.json");

const DIMS = { g1: 224, g2: 264, react: 288, actFeat: 32 };

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const LABEL = getFlag("label", "gen1");
const IN_DIRS = getFlag("in-dirs", "").split(",").map((s) => s.trim()).filter(Boolean).map((d) => path.resolve(ROOT, d));
const REPLAY_DIRS = getFlag("replay-dirs", "").split(",").map((s) => s.trim()).filter(Boolean).map((d) => path.resolve(ROOT, d));
const REPLAY_FRAC = Math.max(0, Math.min(1, Number(getFlag("replay-frac", "0.5"))));
const OUT_DIR = path.resolve(ROOT, getFlag("out-dir", path.join("data", "models", `step5d-${LABEL}`)));
const BASE_G1 = path.resolve(ROOT, getFlag("base-g1", path.join("data", "models", "universal-az-g1.best.json")));
const BASE_G2 = path.resolve(ROOT, getFlag("base-g2", path.join("data", "models", "universal-az-g2.best.json")));
const BASE_REACT_RAW = getFlag("base-react", "fresh").trim();
const BASE_REACT = (!BASE_REACT_RAW || BASE_REACT_RAW.toLowerCase() === "fresh") ? "fresh" : path.resolve(ROOT, BASE_REACT_RAW);

const LANES = Math.max(1, Math.min(6, Number(getFlag("lanes", "1"))));
const THREADS_PER_WORKER = Math.max(1, Number(getFlag("threads-per-worker", "4")));
const META_PAIRS = Math.max(2, Number(getFlag("meta-pairs", "16")));
const UNSEEN_PAIRS = Math.max(2, Number(getFlag("unseen-pairs", "12")));
const EVAL_G1_MS = Math.max(1000, Number(getFlag("eval-g1-ms", "4000")));
const EVAL_G1_REC_MS = Math.max(0, Number(getFlag("eval-g1-rec-ms", "2000")));
const EVAL_G2_MS = Math.max(500, Number(getFlag("eval-g2-ms", "2000")));
const EVAL_G3_MS = Math.max(0, Number(getFlag("eval-g3-ms", "2000")));
const SEED = Number(getFlag("seed", "20278501"));
const SKIP_GATE = hasFlag("skip-gate");
const MAX_G1_SAMPLES = Math.max(1000, Number(getFlag("max-g1", "18000")));
const MAX_G2_SAMPLES = Math.max(1000, Number(getFlag("max-g2", "18000")));
const MIN_REACT_SPREAD = Number(getFlag("min-react-spread", "0.03"));

function mulberry32(a) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function relPosix(p) {
  return path.relative(ROOT, p).replace(/\\/g, "/");
}

function readJsonlFromDirs(dirs, filename) {
  const rows = [];
  for (const d of dirs) {
    const fp = path.join(d, filename);
    if (!fs.existsSync(fp)) continue;
    const raw = fs.readFileSync(fp, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); } catch {}
    }
  }
  return rows;
}

function isValidV3Sample(r, expectedStateDim) {
  if (!r || !Array.isArray(r.state) || r.state.length !== expectedStateDim) return false;
  if (!Array.isArray(r.actFeats) || !Array.isArray(r.actProbs)) return false;
  if (r.actFeats.length === 0 || r.actFeats.length !== r.actProbs.length) return false;
  let sumP = 0;
  for (let i = 0; i < r.actFeats.length; i++) {
    const af = r.actFeats[i];
    if (!Array.isArray(af) || af.length !== DIMS.actFeat) return false;
    const p = Number(r.actProbs[i]);
    if (!Number.isFinite(p) || p < 0) return false;
    sumP += p;
  }
  if (sumP <= 0) return false;
  const v = Number(r.value);
  return Number.isFinite(v);
}

function deterministicCap(arr, maxLen, seed) {
  if (arr.length <= maxLen) return arr;
  const rng = mulberry32(seed >>> 0);
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, maxLen);
}

function filterAndNormalizeReact(primaryDirs, replayDirs, replayFrac) {
  const clean = (rows, alreadyNormalized) => {
    const out = [];
    for (const r of rows) {
      if (!isValidV3Sample(r, DIMS.react)) continue;
      const spread = Number(r.meta?.spread ?? 1.0);
      if (!Number.isFinite(spread) || spread < MIN_REACT_SPREAD) continue;
      const rawV = Number(r.value);
      const normV = alreadyNormalized
        ? Math.max(0, Math.min(1, rawV))
        : Math.max(0, Math.min(1, (rawV + 1.0) * 0.5));
      const w = Math.max(0.25, Math.min(3.0, Number(r.weight ?? 1.0)));
      out.push({ ...r, value: Number(normV.toFixed(5)), weight: Number(w.toFixed(4)) });
    }
    return out;
  };
  const primary = clean(readJsonlFromDirs(primaryDirs, "react-samples.jsonl"), false);
  const replayAll = clean(readJsonlFromDirs(replayDirs, "react-samples.jsonl"), true);
  replayAll.sort((a, b) => Number(b.meta?.spread || 0) - Number(a.meta?.spread || 0));
  const keepReplay = replayAll.slice(0, Math.floor(replayAll.length * replayFrac));
  const combined = [...primary, ...keepReplay];

  let t1 = 0, t2Plus = 0, postChainZero = 0, t1ActBest = 0, t1PassBest = 0;
  for (const r of combined) {
    const m = r.meta || {};
    const turn = Number(m.turn || 0);
    if (turn === 1) {
      t1++;
      const qp = Number(m.qPass ?? 0), qa = Number(m.qBestAct ?? 0);
      if (qa > qp + 1e-4) t1ActBest++;
      else if (qp > qa + 1e-4) t1PassBest++;
    } else {
      t2Plus++;
    }
    const trig = m.trigger || "";
    const cand = m.candidate || "";
    const isProactive = turn === 1 && /Mulcharmy|Maxx "C"/i.test(cand);
    if ((!trig || trig === "#0") && !isProactive && turn >= 1 && /Droll|Ash|Veiler|Ghost|Imperm/i.test(cand)) {
      postChainZero++;
    }
  }
  const t1Dec = Math.max(1, t1ActBest + t1PassBest);
  return {
    samples: combined,
    stats: {
      primary: primary.length,
      replayKept: keepReplay.length,
      total: combined.length,
      t1Count: t1,
      t2PlusCount: t2Plus,
      postChainZeroCount: postChainZero,
      t1ActBest,
      t1PassBest,
      t1ActBestPct: Number((100 * t1ActBest / t1Dec).toFixed(1)),
    },
  };
}

function filterPolicySamples(primaryDirs, replayDirs, replayFrac, filename, stateDim, maxLen, seed) {
  const prep = (rows, winTarget) => {
    const out = [];
    for (const r of rows) {
      if (!isValidV3Sample(r, stateDim)) continue;
      const v = Math.max(0, Math.min(1, Number(r.value)));
      let w = Number.isFinite(Number(r.weight)) ? Number(r.weight) : 1.0;
      const dw = r.duelWinner;
      if (dw === winTarget) w *= 1.15;
      else if (dw === 1 - winTarget) w *= 0.90;
      w = Math.max(0.25, Math.min(3.0, w));
      out.push({
        state: r.state,
        actFeats: r.actFeats,
        actProbs: r.actProbs,
        value: Number(v.toFixed(5)),
        weight: Number(w.toFixed(4)),
      });
    }
    return out;
  };
  const winT = filename === "g1-samples.jsonl" ? 0 : 1;
  const primary = prep(readJsonlFromDirs(primaryDirs, filename), winT);
  const replay = deterministicCap(prep(readJsonlFromDirs(replayDirs, filename), winT), Math.floor(maxLen * replayFrac * 0.5), seed + 17);
  const combined = deterministicCap([...primary, ...replay], maxLen, seed);
  return {
    samples: combined,
    stats: { primary: primary.length, replayKept: replay.length, total: combined.length },
  };
}

function writeJsonl(fp, arr) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, arr.map((x) => JSON.stringify(x)).join("\n") + (arr.length ? "\n" : ""));
}

function runTrainer(cmdArgs) {
  const res = spawnSync(TRAINER_EXE, cmdArgs, { cwd: ROOT, encoding: "utf8" });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.status !== 0) {
    throw new Error(`az_trainer.exe failed (exit=${res.status}): ${cmdArgs.join(" ")}`);
  }
  return (res.stdout || "").trim();
}

function assertFiniteWeights(modelPath) {
  const obj = JSON.parse(fs.readFileSync(modelPath, "utf8"));
  let bad = 0;
  for (const key of ["W1", "B1", "W2", "B2", "Wp", "Bp", "Wa", "Ba", "Wq", "Bq", "Wab", "Wv"]) {
    const arr = obj[key];
    if (!Array.isArray(arr)) continue;
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(Number(arr[i]))) bad++;
    }
  }
  if (!Number.isFinite(Number(obj.Bv))) bad++;
  if (bad > 0) throw new Error(`Model ${modelPath} has ${bad} non-finite (NaN/Inf) weights!`);
  return { gen: obj.generation, totalSamples: obj.totalSamplesTrained, badWeights: bad };
}

function runArenaGate(extraArgs) {
  const res = spawnSync(process.execPath, [ARENA_SCRIPT, ...extraArgs], {
    cwd: ROOT,
    stdio: "inherit",
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(`Gate arena eval failed (exit=${res.status}): ${extraArgs.join(" ")}`);
  }
}

function fmtSigned(v, d = 4) { return `${v >= 0 ? "+" : ""}${Number(v).toFixed(d)}`; }

function main() {
  if (IN_DIRS.length === 0) throw new Error("--in-dirs is required");
  if (!fs.existsSync(TRAINER_EXE)) throw new Error(`Missing ${TRAINER_EXE}`);

  const filteredDir = path.join(OUT_DIR, "filtered");
  const reportsDir = path.join(OUT_DIR, "reports");
  fs.mkdirSync(filteredDir, { recursive: true });
  fs.mkdirSync(reportsDir, { recursive: true });

  console.log(`=== STEP 5D TRAIN & GATE (${LABEL}) ===`);
  console.log(`  In dirs: ${IN_DIRS.map(relPosix).join(", ")}`);
  if (REPLAY_DIRS.length) console.log(`  Replay dirs: ${REPLAY_DIRS.map(relPosix).join(", ")} (frac=${REPLAY_FRAC})`);
  console.log(`  Out dir: ${relPosix(OUT_DIR)}`);

  // 1. Filter & Normalize
  const reactDS = filterAndNormalizeReact(IN_DIRS, REPLAY_DIRS, REPLAY_FRAC);
  const g1DS = filterPolicySamples(IN_DIRS, REPLAY_DIRS, REPLAY_FRAC, "g1-samples.jsonl", DIMS.g1, MAX_G1_SAMPLES, SEED + 11);
  const g2DS = filterPolicySamples(IN_DIRS, REPLAY_DIRS, REPLAY_FRAC, "g2-samples.jsonl", DIMS.g2, MAX_G2_SAMPLES, SEED + 29);

  const reactJsonl = path.join(filteredDir, "react-samples.jsonl");
  const g1Jsonl = path.join(filteredDir, "g1-samples.jsonl");
  const g2Jsonl = path.join(filteredDir, "g2-samples.jsonl");
  writeJsonl(reactJsonl, reactDS.samples);
  writeJsonl(g1Jsonl, g1DS.samples);
  writeJsonl(g2Jsonl, g2DS.samples);

  console.log(`  [Filter] React: ${reactDS.stats.total} (primary=${reactDS.stats.primary}, replay=${reactDS.stats.replayKept}, T1=${reactDS.stats.t1Count}, T2+=${reactDS.stats.t2PlusCount}, T1ActBest=${reactDS.stats.t1ActBestPct}%, postChain#0=${reactDS.stats.postChainZeroCount})`);
  console.log(`  [Filter] G1:    ${g1DS.stats.total} (primary=${g1DS.stats.primary}, replay=${g1DS.stats.replayKept})`);
  console.log(`  [Filter] G2/T3: ${g2DS.stats.total} (primary=${g2DS.stats.primary}, replay=${g2DS.stats.replayKept})`);

  // 2. Train Candidates
  const candReact = path.join(OUT_DIR, `universal-az-react-${LABEL}.json`);
  const candG1 = path.join(OUT_DIR, `universal-az-g1-${LABEL}.json`);
  const candG2 = path.join(OUT_DIR, `universal-az-g2-${LABEL}.json`);

  const trainLogs = {};
  if (reactDS.samples.length > 0) {
    if (BASE_REACT === "fresh") {
      runTrainer(["init-universal", candReact, "256", "react"]);
      trainLogs.react = runTrainer(["train", candReact, reactJsonl, "16", "0.0008"]);
    } else {
      fs.copyFileSync(BASE_REACT, candReact);
      trainLogs.react = runTrainer(["train", candReact, reactJsonl, "10", "0.0004"]);
    }
  } else {
    throw new Error("Zero valid react samples after filtering!");
  }

  fs.copyFileSync(BASE_G1, candG1);
  if (g1DS.samples.length > 0) trainLogs.g1 = runTrainer(["train", candG1, g1Jsonl, "8", "0.00035"]);
  else trainLogs.g1 = "SKIPPED (0 samples)";

  fs.copyFileSync(BASE_G2, candG2);
  if (g2DS.samples.length > 0) trainLogs.g2 = runTrainer(["train", candG2, g2Jsonl, "8", "0.00035"]);
  else trainLogs.g2 = "SKIPPED (0 samples)";

  const wCheck = {
    react: assertFiniteWeights(candReact),
    g1: assertFiniteWeights(candG1),
    g2: assertFiniteWeights(candG2),
  };
  console.log(`  [Weights OK] react(gen=${wCheck.react.gen}, bad=0) | g1(gen=${wCheck.g1.gen}, bad=0) | g2(gen=${wCheck.g2.gen}, bad=0)`);

  let reactPassed = false, g1Passed = false, g2Passed = false;
  let gateMetrics = {};

  if (!SKIP_GATE) {
    const commonEval = [
      "--lanes", String(LANES),
      "--threads-per-worker", String(THREADS_PER_WORKER),
      "--g1-ms", String(EVAL_G1_MS),
      "--g1-recovery-ms", String(EVAL_G1_REC_MS),
      "--g2-ms", String(EVAL_G2_MS),
      "--g3-ms", String(EVAL_G3_MS),
      "--max-turns", "7",
    ];

    // 3A. React Gate (vs chokepoint & old universal-az-react.best.json)
    const reactMetaJson = path.join(reportsDir, "react-meta.json");
    const reactUnseenJson = path.join(reportsDir, "react-unseen.json");
    const reactBaseArg = `chokepoint,${relPosix(REACT_OLD_BEST)}`;
    runArenaGate([...commonEval, "--h2h-role", "react", "--duels", String(META_PAIRS), "--seed", String(SEED + 100), "--g1-model", relPosix(BASE_G1), "--g2-model", relPosix(BASE_G2), "--react-model", relPosix(candReact), "--h2h-vs", reactBaseArg, "--json-out", relPosix(reactMetaJson), "--out", relPosix(path.join(reportsDir, "react-meta.md"))]);
    runArenaGate([...commonEval, "--h2h-role", "react", "--unseen-holdout", "--duels", String(UNSEEN_PAIRS), "--seed", String(SEED + 200), "--g1-model", relPosix(BASE_G1), "--g2-model", relPosix(BASE_G2), "--react-model", relPosix(candReact), "--h2h-vs", reactBaseArg, "--json-out", relPosix(reactUnseenJson), "--out", relPosix(path.join(reportsDir, "react-unseen.md"))]);

    const rMeta = JSON.parse(fs.readFileSync(reactMetaJson, "utf8")).results;
    const rUnseen = JSON.parse(fs.readFileSync(reactUnseenJson, "utf8")).results;
    const rChokeM = rMeta.find((x) => x.opp === "chokepoint");
    const rChokeU = rUnseen.find((x) => x.opp === "chokepoint");
    const rOldM = rMeta.find((x) => x.opp !== "chokepoint");
    const rOldU = rUnseen.find((x) => x.opp !== "chokepoint");
    reactPassed = Boolean(
      rChokeM && rChokeU && rOldM && rOldU &&
      rChokeM.st.mean > 0 && rChokeU.st.mean >= -0.01 &&
      (rOldM.st.mean + rOldU.st.mean) > 0
    );
    gateMetrics.react = { vsChokeMeta: rChokeM, vsChokeUnseen: rChokeU, vsOldBestMeta: rOldM, vsOldBestUnseen: rOldU };

    const evalReactFlags = reactPassed
      ? ["--react-mode", "az", "--react-model", relPosix(candReact)]
      : ["--react-mode", "chokepoint"];

    // 3B. G1 Gate
    const g1MetaJson = path.join(reportsDir, "g1-meta.json");
    const g1UnseenJson = path.join(reportsDir, "g1-unseen.json");
    runArenaGate([...commonEval, ...evalReactFlags, "--h2h-role", "g1", "--duels", String(META_PAIRS), "--seed", String(SEED + 300), "--g1-model", relPosix(candG1), "--g2-model", relPosix(BASE_G2), "--h2h-vs", relPosix(BASE_G1), "--json-out", relPosix(g1MetaJson), "--out", relPosix(path.join(reportsDir, "g1-meta.md"))]);
    runArenaGate([...commonEval, ...evalReactFlags, "--h2h-role", "g1", "--unseen-holdout", "--duels", String(UNSEEN_PAIRS), "--seed", String(SEED + 400), "--g1-model", relPosix(candG1), "--g2-model", relPosix(BASE_G2), "--h2h-vs", relPosix(BASE_G1), "--json-out", relPosix(g1UnseenJson), "--out", relPosix(path.join(reportsDir, "g1-unseen.md"))]);

    const g1M = JSON.parse(fs.readFileSync(g1MetaJson, "utf8")).results[0];
    const g1U = JSON.parse(fs.readFileSync(g1UnseenJson, "utf8")).results[0];
    g1Passed = Boolean(g1M && g1U && g1M.st.mean > 0 && g1U.st.mean >= -0.01);
    gateMetrics.g1 = { meta: g1M, unseen: g1U };

    // 3C. G2/T3 Gate
    const g2MetaJson = path.join(reportsDir, "g2-meta.json");
    const g2UnseenJson = path.join(reportsDir, "g2-unseen.json");
    const g1ForG2 = g1Passed ? candG1 : BASE_G1;
    runArenaGate([...commonEval, ...evalReactFlags, "--h2h-role", "g2", "--duels", String(META_PAIRS), "--seed", String(SEED + 500), "--g1-model", relPosix(g1ForG2), "--g2-model", relPosix(candG2), "--h2h-vs", relPosix(BASE_G2), "--json-out", relPosix(g2MetaJson), "--out", relPosix(path.join(reportsDir, "g2-meta.md"))]);
    runArenaGate([...commonEval, ...evalReactFlags, "--h2h-role", "g2", "--unseen-holdout", "--duels", String(UNSEEN_PAIRS), "--seed", String(SEED + 600), "--g1-model", relPosix(g1ForG2), "--g2-model", relPosix(candG2), "--h2h-vs", relPosix(BASE_G2), "--json-out", relPosix(g2UnseenJson), "--out", relPosix(path.join(reportsDir, "g2-unseen.md"))]);

    const g2M = JSON.parse(fs.readFileSync(g2MetaJson, "utf8")).results[0];
    const g2U = JSON.parse(fs.readFileSync(g2UnseenJson, "utf8")).results[0];
    g2Passed = Boolean(g2M && g2U && g2M.st.mean > 0 && g2U.st.mean >= -0.01);
    gateMetrics.g2 = { meta: g2M, unseen: g2U };
  }

  const activeG1 = g1Passed ? relPosix(candG1) : relPosix(BASE_G1);
  const activeG2 = g2Passed ? relPosix(candG2) : relPosix(BASE_G2);
  const activeReact = reactPassed ? relPosix(candReact) : (BASE_REACT === "fresh" ? "" : relPosix(BASE_REACT));
  const activeReactMode = activeReact ? "az" : "chokepoint";

  const manifest = {
    label: LABEL,
    generatedAt: new Date().toISOString(),
    skipGate: SKIP_GATE,
    passed: { react: reactPassed, g1: g1Passed, g2: g2Passed },
    activeG1,
    activeG2,
    activeReact,
    activeReactMode,
    candidates: { g1: relPosix(candG1), g2: relPosix(candG2), react: relPosix(candReact) },
    filteredDir: relPosix(filteredDir),
    samples: { react: reactDS.stats, g1: g1DS.stats, g2: g2DS.stats },
    weightCheck: wCheck,
    trainLogs,
    metrics: gateMetrics,
  };
  const manifestPath = path.join(OUT_DIR, "gate-manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const mdLines = [
    `# Step 5D Co-Training Gate Report (${LABEL})`,
    ``,
    `- **Generated:** ${manifest.generatedAt}`,
    `- **Skip Gate:** ${SKIP_GATE}`,
    `- **Samples:** React=${reactDS.stats.total} (T1ActBest=${reactDS.stats.t1ActBestPct}%, postChain#0=${reactDS.stats.postChainZeroCount}) | G1=${g1DS.stats.total} | G2/T3=${g2DS.stats.total}`,
    `- **Weight Checks:** \`badWeights=0\` across all 3 models`,
    ``,
    `## Verdicts (Zero .best.json Overwrite)`,
    `| Role | Passed | Active Model Next Gen |`,
    `| :--- | :---: | :--- |`,
    `| **React** | ${SKIP_GATE ? "SKIP" : (reactPassed ? "PASS" : "FAIL")} | \`${activeReact || "chokepoint"}\` (\`${activeReactMode}\`) |`,
    `| **G1** | ${SKIP_GATE ? "SKIP" : (g1Passed ? "PASS" : "FAIL")} | \`${activeG1}\` |`,
    `| **G2/T3** | ${SKIP_GATE ? "SKIP" : (g2Passed ? "PASS" : "FAIL")} | \`${activeG2}\` |`,
    ``,
  ];
  if (!SKIP_GATE) {
    mdLines.push(`## Paired CRN Deltas`);
    mdLines.push(`| Role vs Baseline | Meta Δ (t) | Unseen Δ (t) | Verdict |`);
    mdLines.push(`| :--- | :---: | :---: | :---: |`);
    const row = (name, m, u, ok) => `| ${name} | ${fmtSigned(m.st.mean)} (${m.st.t.toFixed(2)}) | ${fmtSigned(u.st.mean)} (${u.st.t.toFixed(2)}) | ${ok ? "PASS" : "FAIL"} |`;
    mdLines.push(row("React vs `chokepoint`", gateMetrics.react.vsChokeMeta, gateMetrics.react.vsChokeUnseen, gateMetrics.react.vsChokeMeta.st.mean > 0 && gateMetrics.react.vsChokeUnseen.st.mean >= -0.01));
    mdLines.push(row("React vs old `react.best`", gateMetrics.react.vsOldBestMeta, gateMetrics.react.vsOldBestUnseen, (gateMetrics.react.vsOldBestMeta.st.mean + gateMetrics.react.vsOldBestUnseen.st.mean) > 0));
    mdLines.push(row("G1 vs base G1", gateMetrics.g1.meta, gateMetrics.g1.unseen, g1Passed));
    mdLines.push(row("G2/T3 vs base G2", gateMetrics.g2.meta, gateMetrics.g2.unseen, g2Passed));
    mdLines.push(``);
  }
  const reportPath = path.join(OUT_DIR, "gate-report.md");
  fs.writeFileSync(reportPath, mdLines.join("\n"));

  console.log(`\n=== GATE COMPLETE (${LABEL}) ===`);
  console.log(`  Verdicts: React=${SKIP_GATE ? "SKIP" : reactPassed} | G1=${SKIP_GATE ? "SKIP" : g1Passed} | G2=${SKIP_GATE ? "SKIP" : g2Passed}`);
  console.log(`  Manifest: ${relPosix(manifestPath)}`);
  console.log(`  Report:   ${relPosix(reportPath)}`);
}

try { main(); } catch (err) {
  console.error("FATAL:", err);
  process.exit(1);
}
