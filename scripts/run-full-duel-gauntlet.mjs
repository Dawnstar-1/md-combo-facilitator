// Step 5B: Multi-Archetype Full-Duel Gauntlet & Counterfactual Reactive Self-Play Collector
// Runs real Turn 1 -> Turn N ocgcore.dll full duels across the 8 meta archetypes.
//
// Usage:
//   node scripts/run-full-duel-gauntlet.mjs --duels 16 --workers 4 --react-mode counterfactual --train-out data/models/react-samples.jsonl --out data/models/step5b-gauntlet.md
//   node scripts/run-full-duel-gauntlet.mjs --duels 64 --workers 4 --react-model data/models/universal-az-react-gen1.json --h2h-vs greedy,chokepoint --out data/models/step5b-h2h.md
//   node scripts/run-full-duel-gauntlet.mjs --duels 8 --ab-compare --react-model data/models/universal-az-react.best.json --out data/models/step5b-ab.md

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildMergedSolverProfile } from "../src/universal-deck-profiler.mjs";
import { buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ARENA_EXE = path.join(ROOT, "native", "ocg_full_duel_arena_v1.exe");

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const DUELS = Math.max(2, Number(getFlag("duels", "8")));
const WORKERS = Math.max(1, Number(getFlag("workers", "4")));
const MAX_TURNS = Math.max(2, Number(getFlag("max-turns", "6")));
const CF_BUDGET = Math.max(1, Number(getFlag("cf-budget", "4")));
const REACT_MODE = getFlag("react-mode", "chokepoint");
const REACT_MODEL = getFlag("react-model", "") ? path.resolve(ROOT, getFlag("react-model", "")) : "";
const EXPLORE_EPS_RAW = getFlag("explore-eps", "");
const EXPLORE_EPS = EXPLORE_EPS_RAW !== "" ? Number(EXPLORE_EPS_RAW) : null;
const ACTIVE_ROLLOUTS = Math.max(0, Number(getFlag("active-rollouts", "0")));
const G1_MODEL = path.resolve(ROOT, getFlag("g1-model", path.join("data", "models", "universal-az-g1.best.json")));
const G2_MODEL = path.resolve(ROOT, getFlag("g2-model", path.join("data", "models", "universal-az-g2.best.json")));
const TRAIN_OUT = getFlag("train-out", "") ? path.resolve(ROOT, getFlag("train-out", "")) : "";
const OUT_MD = path.resolve(ROOT, getFlag("out", path.join("data", "models", "step5b-gauntlet.md")));
const AB_COMPARE = hasFlag("ab-compare");
const H2H_VS_RAW = getFlag("h2h-vs", "");
const H2H_VS = H2H_VS_RAW ? H2H_VS_RAW.split(",").map((s) => s.trim()).filter(Boolean) : [];
const UNSEEN_HOLDOUT = hasFlag("unseen-holdout");
const SEED = Number(getFlag("seed", "20270601"));

const META_DECKS = [
  "maliss-ydk",
  "ryzeal-ydk",
  "branded-despia-ydk",
  "blue-eyes-primite-ydk",
  "meta-dc-dec2026-unchained-fiendsmith",
  "meta-mdm-dec2026-artmage",
  "supreme-king-pendulum-ydk",
  "meta-dc-dec2026-synchron-ftk",
];

const UNSEEN_DECKS = [
  "witchcrafter-endymion",
  "dracotail-branded",
  "meta-mdm-dec2026-unchained-pure-impulse",
  "meta-mdm-dec2026-branded-chaos-ritual",
];

const ACTIVE_DECKS = UNSEEN_HOLDOUT ? UNSEEN_DECKS : META_DECKS;

const SYSTEM_IDS = [
  14558127, 23434538, 10045474, 42141493, 94145021, 97268402,
  59438930, 84192580, 27204311, 73642296, 65681983, 24299458,
  29301450, 40366667, 38814750, 49036338,
];

const ocgCardsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8"));
const ocgCards = ocgCardsRaw.cards || ocgCardsRaw;
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8"));

function loadDeckBundle(slug) {
  const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "decks", `${slug}.json`), "utf8"));
  const mainDeck = [], extraDeck = [];
  for (const c of deck.mainDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) mainDeck.push(Number(c.id));
  for (const c of deck.extraDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) extraDeck.push(Number(c.id));
  const { deckProfile } = buildMergedSolverProfile(mainDeck, extraDeck, ocgCards, ocgScripts);
  return { slug, mainDeck, extraDeck, deckProfile };
}

function buildSharedAssets(bundles) {
  const allIds = new Set(SYSTEM_IDS);
  for (const b of bundles) {
    for (const id of b.mainDeck) allIds.add(id);
    for (const id of b.extraDeck) allIds.add(id);
    for (const id of b.deckProfile.relatedIds || []) allIds.add(Number(id));
  }
  const cardsSubset = {}, scriptsSubset = {};
  for (const id of allIds) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }
  const oppProfiles = buildOppProfilesMap([...allIds], ocgCards, ocgScripts);
  return { cardsSubset, scriptsSubset, oppProfiles };
}

function runArenaBatch(reqs, workers = WORKERS) {
  if (reqs.length === 0) return Promise.resolve([]);
  const nWorkers = Math.max(1, Math.min(workers, reqs.length));
  return new Promise((resolve, reject) => {
    const results = new Array(reqs.length);
    const children = [];
    let nextIdx = 0;
    let completed = 0;
    let failed = false;
    const timeoutMs = Math.max(180000, Math.ceil(reqs.length / nWorkers) * 30000);
    const cleanup = () => {
      for (const c of children) {
        try { if (c.stdin && !c.stdin.destroyed && c.stdin.writable) c.stdin.end(JSON.stringify({ cmd: "stop" }) + "\n"); } catch {}
        try { c.kill(); } catch {}
      }
    };
    const timer = setTimeout(() => {
      if (failed) return;
      failed = true;
      cleanup();
      reject(new Error(`Gauntlet daemon pool timeout (${completed}/${reqs.length} done)`));
    }, timeoutMs);

    const fail = (err) => {
      if (failed) return;
      failed = true;
      clearTimeout(timer);
      cleanup();
      reject(err);
    };

    for (let w = 0; w < nWorkers; w++) {
      const child = spawn(ARENA_EXE, [ROOT, "--daemon"], { cwd: ROOT, windowsHide: true });
      child.stdin.on("error", () => {});
      children.push(child);
      let buf = "";
      let active = false;
      const sendNext = () => {
        if (failed || nextIdx >= reqs.length) {
          if (!active) try { child.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n"); } catch {}
          return;
        }
        const i = nextIdx++;
        active = true;
        child.stdin.write(JSON.stringify({ ...reqs[i], cmd: "duel", runId: i }) + "\n");
      };
      child.stdout.on("data", (chunk) => {
        if (failed) return;
        buf += chunk.toString("utf8");
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let obj;
          try { obj = JSON.parse(line); } catch { continue; }
          if (obj.type === "ready") {
            sendNext();
          } else if (obj.type === "duel_result") {
            active = false;
            results[obj.runId] = obj;
            completed++;
            if (completed === reqs.length) {
              clearTimeout(timer);
              cleanup();
              resolve(results);
              return;
            }
            sendNext();
          } else if (obj.type === "error") {
            fail(new Error(`Arena worker ${w} error: ${obj.error}`));
            return;
          }
        }
      });
      child.stderr.on("data", () => {});
      child.on("error", (e) => fail(e));
      child.on("exit", (code) => {
        if (!failed && completed < reqs.length && active) {
          fail(new Error(`Arena worker ${w} exited early with code ${code} (${completed}/${reqs.length} done)`));
        }
      });
    }
  });
}

function calcStats(arr) {
  const n = arr.length;
  if (n === 0) return { mean: 0, sd: 0, t: 0 };
  const mean = arr.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, sd: 0, t: 0 };
  const variance = arr.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (n - 1);
  const sd = Math.sqrt(variance);
  const se = sd / Math.sqrt(n);
  const t = se > 1e-9 ? mean / se : (mean === 0 ? 0 : Math.sign(mean) * 99.9);
  return { mean, sd, t };
}

function summarize(label, pairs, results) {
  let p0Wins = 0, p1Wins = 0, draws = 0, sumScore = 0, sumTurns = 0, sumHt = 0, sumInt = 0, sumT1Int = 0, sumSamples = 0, sumMs = 0;
  for (const r of results) {
    if (r.winner === 0) p0Wins++;
    else if (r.winner === 1) p1Wins++;
    else draws++;
    sumScore += Number(r.duelScore || 0);
    sumTurns += Number(r.turns || 0);
    sumHt += Number(r.p1HandtrapsFired || 0);
    sumInt += Number(r.p0InterruptsFired || 0);
    sumT1Int += Number(r.p0T1BoardInt || 0);
    sumSamples += (r.reactSamples || []).length;
    sumMs += Number(r.durationMs || 0);
  }
  const n = results.length || 1;
  return {
    label,
    n: results.length,
    p0Wins, p1Wins, draws,
    avgP0Score: sumScore / n,
    avgTurns: sumTurns / n,
    avgP1Ht: sumHt / n,
    avgP0Int: sumInt / n,
    avgT1Int: sumT1Int / n,
    totalSamples: sumSamples,
    avgMs: sumMs / n,
    rows: results.map((r, i) => ({ pair: `${pairs[i][0].slug} vs ${pairs[i][1].slug}`, ...r })),
  };
}

function buildReq(assets, p0, p1, seed, p0Mode, p1Mode, exportReact = false) {
  const epsObj = EXPLORE_EPS !== null && Number.isFinite(EXPLORE_EPS) ? { exploreEps: EXPLORE_EPS } : {};
  return {
    ...assets,
    seed,
    maxTurns: MAX_TURNS,
    exportReactSamples: exportReact,
    counterfactualBudget: CF_BUDGET,
    activeRollouts: ACTIVE_ROLLOUTS,
    p0: { mainDeck: p0.mainDeck, extraDeck: p0.extraDeck, deckProfile: p0.deckProfile, g1ModelPath: G1_MODEL, g2ModelPath: G2_MODEL, reactModelPath: REACT_MODEL, reactMode: p0Mode, activeRollouts: ACTIVE_ROLLOUTS, ...epsObj },
    p1: { mainDeck: p1.mainDeck, extraDeck: p1.extraDeck, deckProfile: p1.deckProfile, g1ModelPath: G1_MODEL, g2ModelPath: G2_MODEL, reactModelPath: REACT_MODEL, reactMode: p1Mode, activeRollouts: ACTIVE_ROLLOUTS, ...epsObj },
  };
}

async function runH2H(assets, pairs, t0) {
  if (!REACT_MODEL || !fs.existsSync(REACT_MODEL)) {
    throw new Error(`--h2h-vs requires an existing --react-model (got: ${REACT_MODEL || "(empty)"})`);
  }
  const setLabel = UNSEEN_HOLDOUT ? "UNSEEN HOLDOUT (4 decks)" : "META (8 archetypes)";
  console.log(`=== STEP 5B MIRRORED H2H CRN PROOF: ${setLabel} ===`);
  console.log(`    Model: ${path.basename(REACT_MODEL)} | Baselines: ${H2H_VS.join(", ")} | Pairs: ${pairs.length} | Workers: ${WORKERS} | maxTurns: ${MAX_TURNS}`);

  const h2hSummaries = [];
  const detailSections = [];

  for (const opp of H2H_VS) {
    const tOpp = Date.now();
    const reqs = [];
    for (const [p0, p1, seed] of pairs) {
      reqs.push(buildReq(assets, p0, p1, seed, "az", opp, false));     // A-G1: P0=az vs P1=opp
      reqs.push(buildReq(assets, p0, p1, seed, opp, "az", false));     // A-G2: P0=opp vs P1=az
      reqs.push(buildReq(assets, p0, p1, seed, opp, opp, false));      // Base: P0=opp vs P1=opp
    }
    const results = await runArenaBatch(reqs, WORKERS);

    const dG1 = [], dG2 = [], dTot = [];
    let azG1W = 0, azG1L = 0, azG1C = 0;
    let azG2W = 0, azG2L = 0, azG2C = 0;
    let baseG1W = 0, baseG1L = 0, baseG1C = 0;
    let g1ScoreSum = 0, g2ScoreSum = 0, baseG1Sum = 0, baseG2Sum = 0;
    let g1P1HtSum = 0, g2P1HtSum = 0, baseP1HtSum = 0;
    let g1P0IntSum = 0, g2P0IntSum = 0, baseP0IntSum = 0;
    const rows = [];

    for (let i = 0; i < pairs.length; i++) {
      const g1 = results[i * 3];
      const g2 = results[i * 3 + 1];
      const base = results[i * 3 + 2];

      const azG1 = Number(g1.duelScore || 0);
      const bG1 = Number(base.duelScore || 0);
      const azG2 = -Number(g2.duelScore || 0);
      const bG2 = -Number(base.duelScore || 0);
      const dg1 = azG1 - bG1;
      const dg2 = azG2 - bG2;
      const dtot = 0.5 * (dg1 + dg2);
      dG1.push(dg1);
      dG2.push(dg2);
      dTot.push(dtot);

      g1ScoreSum += azG1; g2ScoreSum += azG2;
      baseG1Sum += bG1; baseG2Sum += bG2;
      g1P1HtSum += Number(g1.p1HandtrapsFired || 0);
      g2P1HtSum += Number(g2.p1HandtrapsFired || 0);
      baseP1HtSum += Number(base.p1HandtrapsFired || 0);
      g1P0IntSum += Number(g1.p0InterruptsFired || 0);
      g2P0IntSum += Number(g2.p0InterruptsFired || 0);
      baseP0IntSum += Number(base.p0InterruptsFired || 0);

      if (g1.winner === 0) azG1W++; else if (g1.winner === 1) azG1L++; else azG1C++;
      if (g2.winner === 1) azG2W++; else if (g2.winner === 0) azG2L++; else azG2C++;
      if (base.winner === 0) baseG1W++; else if (base.winner === 1) baseG1L++; else baseG1C++;

      rows.push({
        pair: `${pairs[i][0].slug} vs ${pairs[i][1].slug}`,
        seed: pairs[i][2],
        dg1, dg2, dtot,
        g1W: g1.winner, g2W: g2.winner, bW: base.winner,
        g1Turns: g1.turns, g2Turns: g2.turns, bTurns: base.turns,
      });
    }

    const stG1 = calcStats(dG1);
    const stG2 = calcStats(dG2);
    const stTot = calcStats(dTot);
    const n = pairs.length;
    const elapsedS = ((Date.now() - tOpp) / 1000).toFixed(1);
    console.log(`  [az vs ${opp.padEnd(10)}] dG1=${stG1.mean >= 0 ? "+" : ""}${stG1.mean.toFixed(4)} (t=${stG1.t.toFixed(2)}) | dG2=${stG2.mean >= 0 ? "+" : ""}${stG2.mean.toFixed(4)} (t=${stG2.t.toFixed(2)}) | dTotal=${stTot.mean >= 0 ? "+" : ""}${stTot.mean.toFixed(4)} (t=${stTot.t.toFixed(2)}) | AZ G1 W/L/C=${azG1W}/${azG1L}/${azG1C} G2 W/L/C=${azG2W}/${azG2L}/${azG2C} | Base P0/P1/C=${baseG1W}/${baseG1L}/${baseG1C} | ${elapsedS}s`);

    h2hSummaries.push({
      opp, n, elapsedS,
      stG1, stG2, stTot,
      azG1W, azG1L, azG1C,
      azG2W, azG2L, azG2C,
      baseG1W, baseG1L, baseG1C,
      avgG1: g1ScoreSum / n, avgG2: g2ScoreSum / n,
      avgBaseG1: baseG1Sum / n, avgBaseG2: baseG2Sum / n,
      g1P0Int: g1P0IntSum / n, baseP0Int: baseP0IntSum / n,
      g2P1Ht: g2P1HtSum / n, baseP1Ht: baseP1HtSum / n,
      rows,
    });

    const changedRows = rows.filter((r) => Math.abs(r.dtot) > 1e-6).sort((a, b) => Math.abs(b.dtot) - Math.abs(a.dtot));
    detailSections.push(
      `## Non-Zero Diff Pairs: \`az\` vs \`${opp}\` (${changedRows.length}/${n} pairs differed)`,
      `| Matchup | Seed | Δ G1 | Δ G2 | Combined Δ | G1 W | G2 W | Base W |`,
      `| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
      ...changedRows.slice(0, 24).map((r) => `| ${r.pair} | ${r.seed} | ${r.dg1 >= 0 ? "+" : ""}${r.dg1.toFixed(4)} | ${r.dg2 >= 0 ? "+" : ""}${r.dg2.toFixed(4)} | ${r.dtot >= 0 ? "+" : ""}${r.dtot.toFixed(4)} | ${r.g1W >= 0 ? `P${r.g1W}` : "CAP"} | ${r.g2W >= 0 ? `P${r.g2W}` : "CAP"} | ${r.bW >= 0 ? `P${r.bW}` : "CAP"} |`),
      ``
    );
  }

  const lines = [
    `# Step 5B: Mirrored H2H CRN Proof — ${setLabel}`,
    ``,
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Reactive Model:** \`${path.basename(REACT_MODEL)}\``,
    `- **Active Pilots:** G1=\`${path.basename(G1_MODEL)}\` | G2=\`${path.basename(G2_MODEL)}\``,
    `- **Pairs/baseline:** ${pairs.length} (3 duels/pair: A-G1, A-G2, Base; CRN seed \`${SEED}\`, maxTurns=${MAX_TURNS}, workers=${WORKERS})`,
    `- **Decks (${ACTIVE_DECKS.length}):** ${ACTIVE_DECKS.map((d) => `\`${d}\``).join(", ")}`,
    ``,
    `## Mirrored CRN Summary`,
    `| Baseline | Δ G1 (t) | Δ G2 (t) | Combined Δ (t) | AZ G1 W/L/Cap | AZ G2 W/L/Cap | Base P0/P1/Cap | G1 INT (az/base) | G2 HT (az/base) | Time |`,
    `| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
    ...h2hSummaries.map((s) => `| \`${s.opp}\` | ${s.stG1.mean >= 0 ? "+" : ""}${s.stG1.mean.toFixed(4)} (${s.stG1.t.toFixed(2)}) | ${s.stG2.mean >= 0 ? "+" : ""}${s.stG2.mean.toFixed(4)} (${s.stG2.t.toFixed(2)}) | **${s.stTot.mean >= 0 ? "+" : ""}${s.stTot.mean.toFixed(4)}** (${s.stTot.t.toFixed(2)}) | ${s.azG1W}/${s.azG1L}/${s.azG1C} | ${s.azG2W}/${s.azG2L}/${s.azG2C} | ${s.baseG1W}/${s.baseG1L}/${s.baseG1C} | ${s.g1P0Int.toFixed(2)}/${s.baseP0Int.toFixed(2)} | ${s.g2P1Ht.toFixed(2)}/${s.baseP1Ht.toFixed(2)} | ${s.elapsedS}s |`),
    ``,
    ...detailSections,
  ];
  fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
  fs.writeFileSync(OUT_MD, lines.join("\n"));
  console.log(`Report saved: ${OUT_MD} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}

async function main() {
  const t0 = Date.now();
  const bundles = ACTIVE_DECKS.map(loadDeckBundle);
  const assets = buildSharedAssets(bundles);
  const pairs = [];
  for (let i = 0; i < DUELS; i++) {
    const a = bundles[i % bundles.length];
    const b = bundles[(i + 1 + Math.floor(i / bundles.length)) % bundles.length];
    pairs.push([a, b, SEED + i * 97]);
  }

  if (H2H_VS.length > 0) {
    await runH2H(assets, pairs, t0);
    return;
  }

  const modes = AB_COMPARE
    ? ["greedy", "chokepoint", ...(REACT_MODEL && fs.existsSync(REACT_MODEL) ? ["az"] : [])]
    : [REACT_MODE];

  console.log(`=== STEP 5B FULL-DUEL GAUNTLET (${DUELS} CRN duels x ${modes.length} mode(s), workers=${WORKERS}, maxTurns=${MAX_TURNS}, decks=${ACTIVE_DECKS.length}) ===`);
  const summaries = [];
  const allSamples = [];

  for (const mode of modes) {
    const reqs = pairs.map(([p0, p1, seed]) => buildReq(assets, p0, p1, seed, mode, mode, mode === "counterfactual" || Boolean(TRAIN_OUT)));
    const results = await runArenaBatch(reqs, WORKERS);
    const s = summarize(mode, pairs, results);
    summaries.push(s);
    console.log(`  [${mode.padEnd(14)}] P0/P1/Cap=${s.p0Wins}/${s.p1Wins}/${s.draws} (cap=${((100*s.draws)/Math.max(1,s.n)).toFixed(1)}%) | avgP0Score=${s.avgP0Score.toFixed(3)} | avgTurns=${s.avgTurns.toFixed(2)} | avgT1INT=${s.avgT1Int.toFixed(2)} | avgP1HT=${s.avgP1Ht.toFixed(2)} | avgP0INT=${s.avgP0Int.toFixed(2)} | samples=${s.totalSamples} | ${s.avgMs.toFixed(0)}ms/duel`);
    if (TRAIN_OUT) for (const r of results) for (const smp of r.reactSamples || []) allSamples.push(smp);
  }

  if (TRAIN_OUT && allSamples.length > 0) {
    fs.mkdirSync(path.dirname(TRAIN_OUT), { recursive: true });
    fs.writeFileSync(TRAIN_OUT, allSamples.map((s) => JSON.stringify(s)).join("\n") + "\n");
    console.log(`Saved ${allSamples.length} counterfactual react samples -> ${TRAIN_OUT}`);
  }

  const lines = [
    `# Step 5B: Full-Duel Reactive Gauntlet`,
    ``,
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Duels/mode:** ${DUELS} (CRN seed \`${SEED}\`, maxTurns=${MAX_TURNS})`,
    `- **Active Pilots:** G1=\`${path.basename(G1_MODEL)}\` | G2=\`${path.basename(G2_MODEL)}\``,
    ``,
    `## Mode Summary`,
    `| React Mode | P0 Wins | P1 Wins | Turn Cap | Avg P0 Score | Avg Turns | Avg P1 HT | Avg P0 INT | CF Samples | Avg ms/duel |`,
    `| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
    ...summaries.map((s) => `| \`${s.label}\` | ${s.p0Wins} | ${s.p1Wins} | ${s.draws} | ${s.avgP0Score.toFixed(3)} | ${s.avgTurns.toFixed(2)} | ${s.avgP1Ht.toFixed(2)} | ${s.avgP0Int.toFixed(2)} | ${s.totalSamples} | ${s.avgMs.toFixed(0)} |`),
    ``,
    `## Matchup Details (${summaries[0].label})`,
    `| Matchup | Winner | Turns | P0/P1 LP | P0 Score | P1 HT | P0 INT | T1 Board INT |`,
    `| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
    ...summaries[0].rows.map((r) => `| ${r.pair} | ${r.winner >= 0 ? `P${r.winner}` : "CAP"} | ${r.turns} | ${r.p0LP}/${r.p1LP} | ${r.duelScore} | ${r.p1HandtrapsFired} | ${r.p0InterruptsFired} | ${r.p0T1BoardInt} |`),
    ``,
  ];
  fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
  fs.writeFileSync(OUT_MD, lines.join("\n"));
  console.log(`Report saved: ${OUT_MD} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}

main().catch((err) => { console.error("FATAL:", err); process.exit(1); });
