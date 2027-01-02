// Step 5D: Real-Solver Full-Duel Arena CLI (v4_5 Turn-1 + v3_3 Turn-2 + universal-az-react Live Execution)
//
// Usage:
//   node scripts/run-real-solver-arena.mjs --duels 32 --lanes 4 --g1-ms 2500 --g2-ms 2000 --max-turns 7 --seed 20278001 --out data/models/step5d-real-arena-proof32.md
//   node scripts/run-real-solver-arena.mjs --duels 128 --lanes 4 --explore-eps 0.18 --export-dir data/models/step5d-s1-data --out data/models/step5d-s1-collect.md
//   node scripts/run-real-solver-arena.mjs --duels 32 --lanes 4 --react-model data/models/universal-az-react-v3.json --h2h-vs data/models/universal-az-react.best.json,chokepoint --out data/models/step5d-react-v3-h2h.md

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RealSolverDuelOrchestrator } from "../src/real-solver-duel-orchestrator.mjs";
import {
  META_GAUNTLET_SLUGS,
  UNSEEN_GAUNTLET_SLUGS,
  loadDeckBundle,
  calcPairedStats,
} from "../src/full-duel-evaluator.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const DUELS = Math.max(2, Number(getFlag("duels", "32")));
const LANES = Math.max(1, Math.min(6, Number(getFlag("lanes", "2"))));
const THREADS_PER_WORKER = Math.max(1, Number(getFlag("threads-per-worker", String(Math.max(1, Math.floor(8 / LANES))))));
const G1_MS = Math.max(500, Number(getFlag("g1-ms", "6000")));
const G1_RECOVERY_MS = Math.max(0, Number(getFlag("g1-recovery-ms", "3500")));
const G2_MS = Math.max(500, Number(getFlag("g2-ms", "2500")));
const G3_MS = Math.max(0, Number(getFlag("g3-ms", String(G2_MS))));
const MAX_TURNS = Math.max(2, Number(getFlag("max-turns", "7")));
const RECOVERY_ROLLOUTS = Math.max(0, Number(getFlag("recovery-rollouts", "8")));
const CF_BUDGET = Math.max(1, Number(getFlag("cf-budget", "4")));
const EXPLORE_EPS = Number(getFlag("explore-eps", "0.0"));
const SEED = Number(getFlag("seed", "20278001"));
const REACT_MODE = getFlag("react-mode", "az");
const H2H_ROLE = getFlag("h2h-role", "react").toLowerCase();
const JSON_OUT = getFlag("json-out", "").trim() ? path.resolve(ROOT, getFlag("json-out", "").trim()) : "";
const UNSEEN_HOLDOUT = hasFlag("unseen-holdout");
const H2H_VS_RAW = getFlag("h2h-vs", "");
const H2H_VS = H2H_VS_RAW ? H2H_VS_RAW.split(",").map((s) => s.trim()).filter(Boolean) : [];
const EXPORT_DIR = getFlag("export-dir", "").trim() ? path.resolve(ROOT, getFlag("export-dir", "").trim()) : "";
const OUT_MD = path.resolve(ROOT, getFlag("out", path.join("data", "models", "step5d-real-arena.md")));

const G1_MODEL = path.resolve(ROOT, getFlag("g1-model", path.join("data", "models", "universal-az-g1.best.json")));
const G2_MODEL = path.resolve(ROOT, getFlag("g2-model", path.join("data", "models", "universal-az-g2.best.json")));
const REACT_MODEL = path.resolve(ROOT, getFlag("react-model", path.join("data", "models", "universal-az-react.best.json")));

const ocgCardsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8"));
const ocgCards = ocgCardsRaw.cards || ocgCardsRaw;
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8"));

const ACTIVE_SLUGS = UNSEEN_HOLDOUT ? UNSEEN_GAUNTLET_SLUGS : META_GAUNTLET_SLUGS;

function resolveOppSpec(tok) {
  if (tok === "greedy" || tok === "chokepoint") return { label: tok, mode: tok, model: "" };
  const p = path.resolve(ROOT, tok);
  return { label: path.basename(p), mode: "az", model: p };
}

function fmtSigned(v, d = 4) { return `${v >= 0 ? "+" : ""}${v.toFixed(d)}`; }

function summarize(pairs, results) {
  let p0W = 0, p1W = 0, cap = 0, capP0Pos = 0, capP1Pos = 0;
  let sumSc = 0, sumTurns = 0, sumFInt = 0, sumBInt = 0, sumHt = 0, sumP0Int = 0;
  let sumT1M = 0, sumT1T = 0, sumT2M = 0, sumT2T = 0, sumT3M = 0, sumT3T = 0, sumG1R = 0, sumG2R = 0;
  let t1RecTrig = 0, t1RecOk = 0, t3Trig = 0, t3Ok = 0;
  for (const r of results) {
    if (r.winner === 0) p0W++;
    else if (r.winner === 1) p1W++;
    else { cap++; if (r.duelScore > 0) capP0Pos++; else if (r.duelScore < 0) capP1Pos++; }
    sumSc += r.duelScore;
    sumTurns += r.turns;
    sumFInt += r.p0T1FieldInt;
    sumBInt += r.p0T1BoardInt;
    sumHt += r.p1HandtrapsFired;
    sumP0Int += r.p0InterruptsFired;
    sumT1M += r.t1PlanMatched; sumT1T += r.t1PlanTotal;
    sumT2M += r.t2PlanMatched; sumT2T += r.t2PlanTotal;
    sumT3M += Number(r.t3PlanMatched || 0); sumT3T += Number(r.t3PlanTotal || 0);
    sumG1R += r.g1Rollouts; sumG2R += r.g2Rollouts;
    if (r.t1RecoveryTriggered) { t1RecTrig++; if (Number(r.t1RecoveryPlanLen || 0) > 0) t1RecOk++; }
    if (r.t3SolverTriggered) { t3Trig++; if (Number(r.t3PlanLen || 0) > 0) t3Ok++; }
  }
  const n = Math.max(1, results.length);
  const dec = Math.max(1, p0W + p1W);
  return {
    n: results.length, p0W, p1W, cap, capP0Pos, capP1Pos,
    p0DecRate: p0W / dec,
    avgP0Score: sumSc / n,
    avgTurns: sumTurns / n,
    avgT1FieldInt: sumFInt / n,
    avgT1BoardInt: sumBInt / n,
    avgP1Ht: sumHt / n,
    avgP0Int: sumP0Int / n,
    t1MatchRate: sumT1T > 0 ? sumT1M / sumT1T : 0,
    t2MatchRate: sumT2T > 0 ? sumT2M / sumT2T : 0,
    t3MatchRate: sumT3T > 0 ? sumT3M / sumT3T : 0,
    avgG1Rollouts: sumG1R / n,
    avgG2Rollouts: sumG2R / n,
    t1RecTrig, t1RecOk, t3Trig, t3Ok,
    rows: results.map((r, i) => ({ pair: `${pairs[i][0].slug} vs ${pairs[i][1].slug}`, seed: pairs[i][2], ...r })),
  };
}

async function main() {
  const t0 = Date.now();
  const bundles = ACTIVE_SLUGS.map((s) => loadDeckBundle(ROOT, s, ocgCards, ocgScripts));
  const pairs = [];
  for (let i = 0; i < DUELS; i++) {
    const a = bundles[i % bundles.length];
    const b = bundles[(i + 1 + Math.floor(i / bundles.length)) % bundles.length];
    pairs.push([a, b, SEED + i * 97]);
  }

  const orch = new RealSolverDuelOrchestrator(ROOT, { lanes: LANES, threadsPerWorker: THREADS_PER_WORKER });
  try {
    if (H2H_VS.length > 0) {
      const setLabel = UNSEEN_HOLDOUT ? "UNSEEN HOLDOUT (4 decks)" : "META (8 archetypes)";
      const roleLabel = H2H_ROLE.toUpperCase();
      console.log(`=== STEP 5D REAL-SOLVER MIRRORED H2H CRN (${roleLabel}): ${setLabel} ===`);
      console.log(`    Candidates: G1=${path.basename(G1_MODEL)} G2=${path.basename(G2_MODEL)} React=${REACT_MODE === "az" ? path.basename(REACT_MODEL) : REACT_MODE} | Baselines: ${H2H_VS.join(", ")} | Pairs: ${pairs.length} | Lanes: ${LANES} | G1=${G1_MS}ms G2=${G2_MS}ms G3=${G3_MS}ms maxT=${MAX_TURNS}`);
      const h2hOut = [];
      for (const oppRaw of H2H_VS) {
        const opp = resolveOppSpec(oppRaw);
        const tOpp = Date.now();
        const specs = [];
        for (const [a, b, dSeed] of pairs) {
          const baseCommon = {
            p0Bundle: a, p1Bundle: b, seed: dSeed, maxTurns: MAX_TURNS,
            g1Ms: G1_MS, g1RecoveryMs: G1_RECOVERY_MS, enableT1Recovery: G1_RECOVERY_MS > 0,
            g2Ms: G2_MS, g3Ms: G3_MS, enableT3Solver: G3_MS > 0,
            g1Model: G1_MODEL, g2Model: G2_MODEL, reactModel: REACT_MODEL,
            p0ReactMode: REACT_MODE, p1ReactMode: REACT_MODE,
            arenaRecoveryRollouts: RECOVERY_ROLLOUTS,
          };
          if (H2H_ROLE === "g1") {
            const oppPath = path.resolve(ROOT, oppRaw);
            specs.push({ ...baseCommon, p0G1Model: G1_MODEL });
            specs.push({ ...baseCommon, p0G1Model: oppPath });
          } else if (H2H_ROLE === "g2") {
            const oppPath = path.resolve(ROOT, oppRaw);
            specs.push({ ...baseCommon, p0G2Model: G2_MODEL, p1G2Model: oppPath });
            specs.push({ ...baseCommon, p0G2Model: oppPath, p1G2Model: G2_MODEL });
            specs.push({ ...baseCommon, p0G2Model: oppPath, p1G2Model: oppPath });
          } else {
            specs.push({ ...baseCommon, p0ReactMode: "az", p0ReactModel: REACT_MODEL, p1ReactMode: opp.mode, p1ReactModel: opp.model });
            specs.push({ ...baseCommon, p0ReactMode: opp.mode, p0ReactModel: opp.model, p1ReactMode: "az", p1ReactModel: REACT_MODEL });
            specs.push({ ...baseCommon, p0ReactMode: opp.mode, p0ReactModel: opp.model, p1ReactMode: opp.mode, p1ReactModel: opp.model });
          }
        }
        const results = await orch.runBatch(specs, ocgCards, ocgScripts);
        const dG1 = [], dG2 = [], dTot = [];
        let g1W = 0, g1L = 0, g1C = 0, g2W = 0, g2L = 0, g2C = 0;
        if (H2H_ROLE === "g1") {
          for (let i = 0; i < pairs.length; i++) {
            const rc = results[i * 2], rb = results[i * 2 + 1];
            const dg1 = rc.duelScore - rb.duelScore;
            dG1.push(dg1); dG2.push(0); dTot.push(dg1);
            if (rc.winner === 0) g1W++; else if (rc.winner === 1) g1L++; else g1C++;
          }
        } else {
          for (let i = 0; i < pairs.length; i++) {
            const r1 = results[i * 3], r2 = results[i * 3 + 1], rb = results[i * 3 + 2];
            const dg1 = r1.duelScore - rb.duelScore;
            const dg2 = rb.duelScore - r2.duelScore;
            dG1.push(dg1); dG2.push(dg2); dTot.push(0.5 * (dg1 + dg2));
            if (r1.winner === 0) g1W++; else if (r1.winner === 1) g1L++; else g1C++;
            if (r2.winner === 1) g2W++; else if (r2.winner === 0) g2L++; else g2C++;
          }
        }
        const s1 = calcPairedStats(dG1), s2 = calcPairedStats(dG2), st = calcPairedStats(dTot);
        const dt = ((Date.now() - tOpp) / 1000).toFixed(1);
        console.log(`  [${H2H_ROLE} vs ${opp.label.padEnd(28)}] dG1=${fmtSigned(s1.mean)} (t=${s1.t.toFixed(2)}) | dG2=${fmtSigned(s2.mean)} (t=${s2.t.toFixed(2)}) | dTotal=${fmtSigned(st.mean)} (t=${st.t.toFixed(2)}) | G1=${g1W}/${g1L}/${g1C} G2=${g2W}/${g2L}/${g2C} | ${dt}s`);
        h2hOut.push({ opp: opp.label, s1, s2, st, g1W, g1L, g1C, g2W, g2L, g2C, dt });
      }
      const candName = H2H_ROLE === "g1" ? path.basename(G1_MODEL) : (H2H_ROLE === "g2" ? path.basename(G2_MODEL) : path.basename(REACT_MODEL));
      const lines = [
        `# Step 5D: Real-Solver Mirrored H2H CRN (${roleLabel}) — ${setLabel}`,
        ``,
        `- **Generated:** ${new Date().toISOString()}`,
        `- **Candidate Model:** \`${candName}\` (role=\`${H2H_ROLE}\`)`,
        `- **Pilots:** G1=\`${path.basename(G1_MODEL)}\` (${G1_MS}ms) | G2=\`${path.basename(G2_MODEL)}\` (${G2_MS}ms) | G3=${G3_MS}ms | React=${REACT_MODE === "az" ? `\`${path.basename(REACT_MODEL)}\`` : `\`${REACT_MODE}\``} | maxTurns=${MAX_TURNS}`,
        ``,
        `| Baseline | Δ G1 (t) | Δ G2 (t) | Combined Δ (t) | Cand G1 W/L/C | Cand G2 W/L/C | Time |`,
        `| :--- | :---: | :---: | :---: | :---: | :---: | :---: |`,
        ...h2hOut.map((h) => `| \`${h.opp}\` | ${fmtSigned(h.s1.mean)} (${h.s1.t.toFixed(2)}) | ${fmtSigned(h.s2.mean)} (${h.s2.t.toFixed(2)}) | **${fmtSigned(h.st.mean)}** (${h.st.t.toFixed(2)}) | ${h.g1W}/${h.g1L}/${h.g1C} | ${h.g2W}/${h.g2L}/${h.g2C} | ${h.dt}s |`),
        ``,
      ];
      fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
      fs.writeFileSync(OUT_MD, lines.join("\n"));
      if (JSON_OUT) {
        fs.mkdirSync(path.dirname(JSON_OUT), { recursive: true });
        fs.writeFileSync(JSON_OUT, JSON.stringify({ role: H2H_ROLE, setLabel, candidate: candName, pairs: pairs.length, results: h2hOut }, null, 2));
      }
      console.log(`Report saved: ${OUT_MD}`);
      return;
    }

    const exportMode = Boolean(EXPORT_DIR);
    console.log(`=== STEP 5D REAL-SOLVER FULL-DUEL ARENA (${DUELS} duels, lanes=${LANES}, G1=${G1_MS}ms, G2=${G2_MS}ms, maxTurns=${MAX_TURNS}, react=${REACT_MODE}) ===`);
    const allResults = [];
    const chunkSize = Math.max(LANES * 2, 16);
    for (let start = 0; start < pairs.length; start += chunkSize) {
      const slice = pairs.slice(start, start + chunkSize);
      const specs = slice.map(([a, b, dSeed]) => ({
        p0Bundle: a, p1Bundle: b, seed: dSeed, maxTurns: MAX_TURNS,
        g1Ms: G1_MS, g1RecoveryMs: G1_RECOVERY_MS, enableT1Recovery: G1_RECOVERY_MS > 0, g2Ms: G2_MS, g3Ms: G3_MS, enableT3Solver: G3_MS > 0,
        g1Model: G1_MODEL, g2Model: G2_MODEL, reactModel: REACT_MODEL,
        p0ReactMode: REACT_MODE, p1ReactMode: REACT_MODE,
        arenaRecoveryRollouts: RECOVERY_ROLLOUTS,
        exploreEps: EXPLORE_EPS,
        cfBudget: CF_BUDGET,
        exportG1: exportMode,
        exportG2: exportMode,
        exportReact: exportMode,
      }));
      const res = await orch.runBatch(specs, ocgCards, ocgScripts);
      for (const r of res) allResults.push(r);
      const doneN = allResults.length;
      const curP0W = allResults.filter((x) => x.winner === 0).length;
      const curP1W = allResults.filter((x) => x.winner === 1).length;
      const curFI = allResults.reduce((acc, x) => acc + x.p0T1FieldInt, 0) / doneN;
      console.log(`  [${doneN}/${pairs.length}] P0W=${curP0W} P1W=${curP1W} Cap=${doneN - curP0W - curP1W} | T1FieldInt=${curFI.toFixed(2)} | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }

    const s = summarize(pairs, allResults);
    console.log(`\n=== SUMMARY ===`);
    console.log(`  P0W/P1W/Cap = ${s.p0W}/${s.p1W}/${s.cap} (Decisive P0 Win% = ${(100 * s.p0DecRate).toFixed(1)}%, Cap P0+/P1+ = ${s.capP0Pos}/${s.capP1Pos})`);
    console.log(`  avgP0Score  = ${fmtSigned(s.avgP0Score, 3)} | avgTurns = ${s.avgTurns.toFixed(2)}`);
    console.log(`  T1FieldInt  = ${s.avgT1FieldInt.toFixed(2)} | T1BoardInt = ${s.avgT1BoardInt.toFixed(2)}`);
    console.log(`  P1HT        = ${s.avgP1Ht.toFixed(2)} | P0INT = ${s.avgP0Int.toFixed(2)}`);
    console.log(`  t1PlanMatch = ${(100 * s.t1MatchRate).toFixed(1)}% | t2PlanMatch = ${(100 * s.t2MatchRate).toFixed(1)}% | t3PlanMatch = ${(100 * s.t3MatchRate).toFixed(1)}%`);
    console.log(`  t1Recoveries = ${s.t1RecOk}/${s.t1RecTrig} succeeded | t3Solves = ${s.t3Ok}/${s.t3Trig} succeeded`);
    console.log(`  avgRollouts = G1:${s.avgG1Rollouts.toFixed(0)} | G2:${s.avgG2Rollouts.toFixed(0)}`);

    if (EXPORT_DIR) {
      fs.mkdirSync(EXPORT_DIR, { recursive: true });
      const g1All = [], g2All = [], reactAll = [];
      for (const r of allResults) {
        for (const x of r.g1Samples || []) g1All.push(x);
        for (const x of r.g2Samples || []) g2All.push(x);
        for (const x of r.reactSamples || []) reactAll.push(x);
      }
      fs.writeFileSync(path.join(EXPORT_DIR, "g1-samples.jsonl"), g1All.map((x) => JSON.stringify(x)).join("\n") + (g1All.length ? "\n" : ""));
      fs.writeFileSync(path.join(EXPORT_DIR, "g2-samples.jsonl"), g2All.map((x) => JSON.stringify(x)).join("\n") + (g2All.length ? "\n" : ""));
      fs.writeFileSync(path.join(EXPORT_DIR, "react-samples.jsonl"), reactAll.map((x) => JSON.stringify(x)).join("\n") + (reactAll.length ? "\n" : ""));
      console.log(`  Exported: G1=${g1All.length} | G2=${g2All.length} | React=${reactAll.length} -> ${EXPORT_DIR}`);
    }

    const lines = [
      `# Step 5D: Real-Solver Full-Duel Arena Proof`,
      ``,
      `- **Generated:** ${new Date().toISOString()}`,
      `- **Pilots:** G1=\`${path.basename(G1_MODEL)}\` (${G1_MS}ms) | G2=\`${path.basename(G2_MODEL)}\` (${G2_MS}ms) | React=\`${path.basename(REACT_MODEL)}\` (\`${REACT_MODE}\`)`,
      `- **Duels:** ${s.n} (${ACTIVE_SLUGS.length} decks, maxTurns=${MAX_TURNS}, seed \`${SEED}\`, lanes=${LANES}, elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s)`,
      ``,
      `## Aggregate Metrics`,
      `| P0 Wins | P1 Wins | Turn Cap | Decisive P0 Win% | Avg P0 Score | **T1 Field INT** | T1 Total INT | P1 HT | P0 INT | T1 Plan Match% | T2 Plan Match% | T3 Plan Match% | Avg G1/G2+3 Rollouts |`,
      `| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
      `| ${s.p0W} | ${s.p1W} | ${s.cap} (${s.capP0Pos}+/${s.capP1Pos}-) | **${(100 * s.p0DecRate).toFixed(1)}%** | **${fmtSigned(s.avgP0Score, 3)}** | **${s.avgT1FieldInt.toFixed(2)}** | ${s.avgT1BoardInt.toFixed(2)} | ${s.avgP1Ht.toFixed(2)} | ${s.avgP0Int.toFixed(2)} | ${(100 * s.t1MatchRate).toFixed(1)}% | ${(100 * s.t2MatchRate).toFixed(1)}% | ${(100 * s.t3MatchRate).toFixed(1)}% | ${s.avgG1Rollouts.toFixed(0)}/${s.avgG2Rollouts.toFixed(0)} |`,
      ``,
      `## Matchup Details`,
      `| Matchup | Winner | Turns | LP | Score | T1 Field/Total INT | P1 HT | P0 INT | T1 Plan | T2 Plan | T3 Plan | G1/G2+3 Rollouts |`,
      `| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
      ...s.rows.map((r) => `| ${r.pair} | ${r.winner >= 0 ? `P${r.winner}` : "CAP"} | ${r.turns} | ${r.p0LP}/${r.p1LP} | ${fmtSigned(r.duelScore, 3)} | ${r.p0T1FieldInt}/${r.p0T1BoardInt} | ${r.p1HandtrapsFired} | ${r.p0InterruptsFired} | ${r.t1PlanMatched}/${r.t1PlanTotal} | ${r.t2PlanMatched}/${r.t2PlanTotal} | ${r.t3PlanMatched || 0}/${r.t3PlanTotal || 0} | ${r.g1Rollouts}/${r.g2Rollouts} |`),
      ``,
    ];
    fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
    fs.writeFileSync(OUT_MD, lines.join("\n"));
    if (JSON_OUT) {
      fs.mkdirSync(path.dirname(JSON_OUT), { recursive: true });
      fs.writeFileSync(JSON_OUT, JSON.stringify({ ...s, rows: undefined }, null, 2));
    }
    console.log(`Report saved: ${OUT_MD} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } finally {
    orch.close();
  }
}

main().catch((err) => { console.error("FATAL:", err); process.exit(1); });
