// Step 5B: Multi-Archetype Full-Duel Gauntlet & Counterfactual Reactive Self-Play Collector
// Runs real Turn 1 -> Turn N ocgcore.dll full duels across the 8 meta archetypes.
//
// Usage:
//   node scripts/run-full-duel-gauntlet.mjs --duels 16 --react-mode counterfactual --train-out data/models/react-samples.jsonl --out data/models/step5b-gauntlet.md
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
const MAX_TURNS = Math.max(2, Number(getFlag("max-turns", "6")));
const CF_BUDGET = Math.max(1, Number(getFlag("cf-budget", "4")));
const REACT_MODE = getFlag("react-mode", "chokepoint");
const REACT_MODEL = getFlag("react-model", "") ? path.resolve(ROOT, getFlag("react-model", "")) : "";
const G1_MODEL = path.resolve(ROOT, getFlag("g1-model", path.join("data", "models", "universal-az-g1.best.json")));
const G2_MODEL = path.resolve(ROOT, getFlag("g2-model", path.join("data", "models", "universal-az-g2.best.json")));
const TRAIN_OUT = getFlag("train-out", "") ? path.resolve(ROOT, getFlag("train-out", "")) : "";
const OUT_MD = path.resolve(ROOT, getFlag("out", path.join("data", "models", "step5b-gauntlet.md")));
const AB_COMPARE = hasFlag("ab-compare");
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

function runArenaBatch(reqs) {
  return new Promise((resolve, reject) => {
    const child = spawn(ARENA_EXE, [ROOT, "--daemon"], { cwd: ROOT, windowsHide: true });
    let buf = "";
    const results = new Array(reqs.length);
    let idx = 0;
    const sendNext = () => {
      if (idx >= reqs.length) return;
      child.stdin.write(JSON.stringify({ ...reqs[idx], cmd: "duel", runId: idx }) + "\n");
      idx++;
    };
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error("Gauntlet daemon timeout")); }, Math.max(180000, reqs.length * 30000));
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        if (obj.type === "ready") sendNext();
        else if (obj.type === "duel_result") {
          results[obj.runId] = obj;
          if (results.filter(Boolean).length === reqs.length) {
            clearTimeout(timer);
            try { child.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n"); } catch {}
            resolve(results);
          } else sendNext();
        } else if (obj.type === "error") {
          clearTimeout(timer);
          try { child.kill(); } catch {}
          reject(new Error(`Arena error: ${obj.error}`));
        }
      }
    });
    child.stderr.on("data", () => {});
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

function summarize(label, pairs, results) {
  let p0Wins = 0, p1Wins = 0, draws = 0, sumScore = 0, sumTurns = 0, sumHt = 0, sumInt = 0, sumSamples = 0, sumMs = 0;
  for (const r of results) {
    if (r.winner === 0) p0Wins++;
    else if (r.winner === 1) p1Wins++;
    else draws++;
    sumScore += Number(r.duelScore || 0);
    sumTurns += Number(r.turns || 0);
    sumHt += Number(r.p1HandtrapsFired || 0);
    sumInt += Number(r.p0InterruptsFired || 0);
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
    totalSamples: sumSamples,
    avgMs: sumMs / n,
    rows: results.map((r, i) => ({ pair: `${pairs[i][0].slug} vs ${pairs[i][1].slug}`, ...r })),
  };
}

async function main() {
  const t0 = Date.now();
  const bundles = META_DECKS.map(loadDeckBundle);
  const assets = buildSharedAssets(bundles);
  const pairs = [];
  for (let i = 0; i < DUELS; i++) {
    const a = bundles[i % bundles.length];
    const b = bundles[(i + 1 + Math.floor(i / bundles.length)) % bundles.length];
    pairs.push([a, b, SEED + i * 97]);
  }

  const modes = AB_COMPARE
    ? ["greedy", "chokepoint", ...(REACT_MODEL && fs.existsSync(REACT_MODEL) ? ["az"] : [])]
    : [REACT_MODE];

  console.log(`=== STEP 5B FULL-DUEL GAUNTLET (${DUELS} CRN duels x ${modes.length} mode(s), maxTurns=${MAX_TURNS}) ===`);
  const summaries = [];
  const allSamples = [];

  for (const mode of modes) {
    const reqs = pairs.map(([p0, p1, seed]) => ({
      ...assets,
      seed,
      maxTurns: MAX_TURNS,
      exportReactSamples: mode === "counterfactual" || Boolean(TRAIN_OUT),
      counterfactualBudget: CF_BUDGET,
      p0: { mainDeck: p0.mainDeck, extraDeck: p0.extraDeck, deckProfile: p0.deckProfile, g1ModelPath: G1_MODEL, g2ModelPath: G2_MODEL, reactModelPath: REACT_MODEL, reactMode: mode },
      p1: { mainDeck: p1.mainDeck, extraDeck: p1.extraDeck, deckProfile: p1.deckProfile, g1ModelPath: G1_MODEL, g2ModelPath: G2_MODEL, reactModelPath: REACT_MODEL, reactMode: mode },
    }));
    const results = await runArenaBatch(reqs);
    const s = summarize(mode, pairs, results);
    summaries.push(s);
    console.log(`  [${mode.padEnd(14)}] P0/P1/Cap=${s.p0Wins}/${s.p1Wins}/${s.draws} | avgP0Score=${s.avgP0Score.toFixed(3)} | avgTurns=${s.avgTurns.toFixed(2)} | avgP1HT=${s.avgP1Ht.toFixed(2)} | avgP0INT=${s.avgP0Int.toFixed(2)} | samples=${s.totalSamples} | ${s.avgMs.toFixed(0)}ms/duel`);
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
