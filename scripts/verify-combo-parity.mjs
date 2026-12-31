// Step 5A: Elite Human Combo Parity Benchmark Suite
// Runs real Master Duel Meta 1-card and 2-card combos against our legal Jan 8, 2027 meta decks
// using the live EDOPro ocgcore.dll Going-1st solver and grades endboards against human guides.
//
// Usage:
//   node scripts/verify-combo-parity.mjs --ms 20000 --threads 4 --workers 4 --out data/models/combo-parity-audit-20s.md
//   node scripts/verify-combo-parity.mjs --uniform --ms 20000 --only maliss-dormouse-1cc,ryzeal-ice-1cc

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildMergedSolverProfile } from "../src/universal-deck-profiler.mjs";
import { G1WorkerPool } from "../src/solver-pool.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const G1_EXE = path.join(ROOT, "native", "ocg_live_solver_v4_5.exe");
const BENCH_PATH = path.join(ROOT, "data", "human-combo-benchmarks.json");
const HT_BENCH_PATH = path.join(ROOT, "data", "human-ht-benchmarks.json");
const DEFAULT_AZ_G1 = path.join(ROOT, "data", "models", "universal-az-g1.best.json");

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const MS_PER_COMBO = Math.max(1500, Number(getFlag("ms", "15000")));
const THREADS = Math.max(1, Math.min(12, Number(getFlag("threads", "4"))));
const WORKERS = Math.max(1, Math.min(6, Number(getFlag("workers", String(Math.min(4, THREADS))))));
const UNIFORM = hasFlag("uniform");
const HT_GAUNTLET = hasFlag("ht-gauntlet");
const AZ_G1 = UNIFORM ? "" : path.resolve(ROOT, getFlag("az-g1", DEFAULT_AZ_G1));
const ONLY_FILTER = getFlag("only", "").split(",").map((s) => s.trim()).filter(Boolean);
const OUT_PATH = path.resolve(ROOT, getFlag("out", path.join("data", "models", "combo-parity-audit.md")));
const SEED = Number(getFlag("seed", "20261230"));

const SYSTEM_IDS = [
  14558127, 23434538, 10045474, 42141493, 94145021, 97268402,
  59438930, 84192580, 27204311, 73642296, 65681983, 24299458,
  25311006, 84121302, 54693926, 29301450, 40366667, 38814750, 49036338,
];

const ocgCardsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8"));
const ocgCards = ocgCardsRaw.cards || ocgCardsRaw;
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8"));

function expandDeck(slug) {
  const deckPath = path.join(ROOT, "data", "decks", `${slug}.json`);
  const deck = JSON.parse(fs.readFileSync(deckPath, "utf8"));
  const mainIds = [];
  const extraIds = [];
  for (const c of deck.mainDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) mainIds.push(Number(c.id));
  for (const c of deck.extraDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) extraIds.push(Number(c.id));
  const { deckProfile } = buildMergedSolverProfile(mainIds, extraIds, ocgCards, ocgScripts);
  const allIds = new Set([...mainIds, ...extraIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
  const cardsSubset = {};
  const scriptsSubset = {};
  for (const id of allIds) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }
  return { deck, mainIds, extraIds, deckProfile, cardsSubset, scriptsSubset };
}

function resolveExactHandIds(deck, handNames, comboId) {
  const remaining = new Map();
  const idByName = new Map();
  for (const c of deck.mainDeck || []) {
    const k = String(c.name || "").toLowerCase();
    remaining.set(k, (remaining.get(k) || 0) + Number(c.count ?? 1));
    idByName.set(k, Number(c.id));
  }
  const handIds = [];
  for (const nm of handNames) {
    const k = String(nm || "").toLowerCase();
    const avail = remaining.get(k) || 0;
    if (avail <= 0) {
      throw new Error(`[${comboId}] Card not available in ${deck.id}: "${nm}"`);
    }
    remaining.set(k, avail - 1);
    handIds.push(idByName.get(k));
  }
  return handIds;
}

function countHandHtBonus(summary) {
  let handHt = 0;
  const htMatch = String(summary || "").match(/\[\+(\d+)\s+Hand HT\]/i);
  if (htMatch) handHt += Number(htMatch[1]);
  if (/\[\+Maxx "C"\]/i.test(String(summary || ""))) handHt += 1;
  return handHt;
}

function computeBoardInt(bestInt, summary) {
  return Math.max(0, Number(bestInt || 0) - countHandHtBonus(summary));
}

function gradeHtCombo(evBoardInt, avgOppDraws, minEvBoardInt, maxAvgOppDraws) {
  if (evBoardInt >= minEvBoardInt + 1.0 && avgOppDraws <= maxAvgOppDraws) return "EXCEEDS";
  if (evBoardInt >= minEvBoardInt && avgOppDraws <= maxAvgOppDraws) return "PASS";
  if (evBoardInt >= Math.max(1.0, minEvBoardInt - 0.75)) return "PARTIAL";
  return "FAIL";
}

function gradeCombo(boardInt, isFtk, maxBurn, minInt, allowFtk) {
  if ((allowFtk && isFtk) || boardInt >= minInt + 1) return "EXCEEDS";
  if (boardInt >= minInt) return "PARITY";
  if (boardInt >= Math.max(1, minInt - 1) || (allowFtk && maxBurn >= 4000)) return "PARTIAL";
  return "MISS";
}

function formatStep(st) {
  const base = `${st.actionType || "ACT"}:${st.cardName || st.label || "?"}`;
  const extras = [];
  if (Array.isArray(st.searched) && st.searched.length > 0) extras.push(`+hand[${st.searched.map((x) => x.name).join(",")}]`);
  if (Array.isArray(st.summoned) && st.summoned.length > 0) extras.push(`+mz[${st.summoned.map((x) => x.name).join(",")}]`);
  if (Array.isArray(st.deckSummoned) && st.deckSummoned.length > 0) extras.push(`+deckSS[${st.deckSummoned.map((x) => x.name).join(",")}]`);
  if (Array.isArray(st.details) && st.details.length > 0) extras.push(st.details.slice(0, 3).join("; "));
  return extras.length > 0 ? `${base} (${extras.join(" | ")})` : base;
}

async function main() {
  const t0 = Date.now();
  const benchFile = HT_GAUNTLET ? HT_BENCH_PATH : BENCH_PATH;
  const allCombos = JSON.parse(fs.readFileSync(benchFile, "utf8"));
  const combos = ONLY_FILTER.length > 0 ? allCombos.filter((c) => ONLY_FILTER.includes(c.id)) : allCombos;
  if (combos.length === 0) throw new Error("No combos selected.");
  if (!UNIFORM && !fs.existsSync(AZ_G1)) throw new Error(`AZ G1 model not found: ${AZ_G1}`);

  const modeLabel = UNIFORM ? "Uniform MCTS (0% neural)" : `Universal AZ v3 (${path.basename(AZ_G1)})`;
  const titleLabel = HT_GAUNTLET ? "STEP 5A PART 2: HANDTRAP RESILIENCE GAUNTLET" : "STEP 5A: HUMAN COMBO PARITY AUDIT";
  const gauntletWorlds = [
    [{ ht: "ash", step: 0 }],
    [{ ht: "imperm", step: 0 }],
    [{ ht: "fuwalos_mp", step: 0 }],
    [{ ht: "nibiru", step: 0 }],
  ];
  console.log(`=== ${titleLabel} (${combos.length} ${HT_GAUNTLET ? "archetypes" : "combos"} @ ${MS_PER_COMBO}ms | ${modeLabel}) ===`);

  const deckCache = new Map();
  const tasks = [];
  for (let i = 0; i < combos.length; i++) {
    const c = combos[i];
    if (!deckCache.has(c.deck)) deckCache.set(c.deck, expandDeck(c.deck));
    const d = deckCache.get(c.deck);
    const handIds = resolveExactHandIds(d.deck, c.hand, c.id);
    const cSeed = SEED + i * 1009;
    tasks.push({
      combo: c,
      reqBase: {
        mainDeck: d.mainIds,
        extraDeck: d.extraIds,
        azModelPath: AZ_G1,
        cardsSubset: d.cardsSubset,
        scriptsSubset: d.scriptsSubset,
        deckProfile: d.deckProfile,
        allowTopdeckDraws: false,
      },
      handIds,
      worldHandtraps: HT_GAUNTLET ? gauntletWorlds : [[], [], [], []],
      maxMs: MS_PER_COMBO,
      seed: cSeed,
      deckSeeds: [cSeed + 1, cSeed + 2, cSeed + 3, cSeed + 4],
      exportSamples: false,
    });
  }

  const pool = new G1WorkerPool({ exePath: G1_EXE, rootDir: ROOT, threads: THREADS, workers: WORKERS });
  let snaps;
  try {
    snaps = await pool.solveBatch(tasks);
  } finally {
    pool.close();
  }

  const rows = [];
  const counts = HT_GAUNTLET
    ? { EXCEEDS: 0, PASS: 0, PARTIAL: 0, FAIL: 0 }
    : { EXCEEDS: 0, PARITY: 0, PARTIAL: 0, MISS: 0 };
  for (let i = 0; i < tasks.length; i++) {
    const c = tasks[i].combo;
    const snap = snaps[i] || { options: [], rollouts: 0 };
    const top = [...(snap.options || [])].sort((a, b) => (b.evScore ?? b.bestScore ?? 0) - (a.evScore ?? a.bestScore ?? 0))[0] || null;
    const bestInt = Number(top?.bestInt ?? top?.evInt ?? 0);
    const evInt = Number(top?.evInt ?? bestInt);
    const bestScore = Number(top?.bestScore || 0);
    const isFtk = Boolean(top?.isFtk || Number(top?.ftkRate || 0) >= 0.5);
    const maxBurn = Number(top?.maxBurn || 0);
    const rollouts = Number(snap.rollouts || 0);
    const summary = top?.summary || "(no play)";
    const repHandHt = countHandHtBonus(summary);
    const boardInt = computeBoardInt(bestInt, summary);
    const evBoardInt = Math.max(0, evInt - repHandHt);
    const oppDraws = Number(top?.oppDraws || 0);
    const worldHts = Array.isArray(top?.worldHts) ? top.worldHts : [];
    const worldInts = Array.isArray(top?.worldInts) ? top.worldInts : [];
    const worldScores = Array.isArray(top?.worldScores) ? top.worldScores : [];
    const verdict = HT_GAUNTLET
      ? gradeHtCombo(evBoardInt, oppDraws, c.minEvBoardInt, c.maxAvgOppDraws)
      : gradeCombo(boardInt, isFtk, maxBurn, c.minInt, c.allowFtk);
    counts[verdict]++;
    const row = {
      combo: c,
      verdict,
      bestInt,
      boardInt,
      evInt,
      evBoardInt,
      repHandHt,
      oppDraws,
      htFired: Boolean(top?.htFired),
      htNegated: Boolean(top?.htNegated),
      worldHts,
      worldInts,
      worldScores,
      bestScore,
      isFtk,
      maxBurn,
      rollouts,
      summary,
      zoneLayout: top?.zoneLayout || [],
      topBosses: (top?.topBosses || []).map((b) => b.name),
      steps: (top?.steps || []).map(formatStep),
    };
    rows.push(row);
    if (HT_GAUNTLET) {
      if (worldHts.length !== 4 || worldHts.some((h) => h === "none")) {
        throw new Error(`[${c.id}] HT gauntlet schema error: expected 4 active HT worlds, got ${JSON.stringify(worldHts)}`);
      }
      const wBreakdown = worldHts.map((ht, wi) => `${ht}:${Math.max(0, Number(worldInts[wi] ?? 0) - repHandHt)}/${Number(worldScores[wi] ?? 0).toFixed(1)}`).join(" ");
      console.log(`  [${verdict.padEnd(7)}] ${c.id.padEnd(32)} EVBoardINT=${evBoardInt.toFixed(2)} (min ${c.minEvBoardInt}) | EV=${bestScore.toFixed(2)} | ${wBreakdown} | oppDraws=${oppDraws} | rollouts=${rollouts} | ${row.summary}`);
    } else {
      console.log(`  [${verdict.padEnd(7)}] ${c.id.padEnd(32)} BoardINT=${boardInt.toFixed(2)} (min ${c.minInt}) | TotalINT=${bestInt.toFixed(2)} | Sc=${bestScore.toFixed(2)} | Burn=${maxBurn}${isFtk ? " FTK!" : ""} | rollouts=${rollouts} | ${row.summary}`);
    }
  }

  const md = HT_GAUNTLET
    ? [
        "# Step 5A Part 2: 8-Archetype Handtrap Resilience Gauntlet",
        "",
        `- **Generated:** ${new Date().toISOString()}`,
        `- **Solver:** \`${path.basename(G1_EXE)}\` | **Pilot:** ${modeLabel}`,
        `- **Worlds:** Blind 4-HT Gauntlet (\`ash\`, \`imperm\`, \`fuwalos_mp\`, \`nibiru\`) | \`allowTopdeckDraws: false\``,
        `- **Budget:** ${MS_PER_COMBO}ms/archetype | **Threads:** ${THREADS} (${WORKERS} workers) | **Seed:** \`${SEED}\``,
        `- **Scorecard:** **${counts.EXCEEDS} EXCEEDS** | **${counts.PASS} PASS** | **${counts.PARTIAL} PARTIAL** | **${counts.FAIL} FAIL** (${rows.length} total)`,
        "",
        "## Summary Table (Board INT = Total INT − Rep Kept Hand HT)",
        "| ID | Archetype | Verdict | EV Board INT (min) | Total EV INT | EV Score | Per-HT Board INT / Score | Rep Opp Draws | Rollouts | Rep Endboard Summary |",
        "| :--- | :--- | :---: | :---: | :---: | :---: | :--- | :---: | :---: | :--- |",
        ...rows.map((r) => {
          const wStr = r.worldHts.map((ht, wi) => `${ht}:${Math.max(0, Number(r.worldInts[wi] ?? 0) - r.repHandHt)}/${Number(r.worldScores[wi] ?? 0).toFixed(1)}`).join(", ");
          return `| \`${r.combo.id}\` | ${r.combo.archetype} | **${r.verdict}** | ${r.evBoardInt.toFixed(2)} (${r.combo.minEvBoardInt}) | ${r.evInt.toFixed(2)} | ${r.bestScore.toFixed(2)} | ${wStr} | ${r.oppDraws} | ${r.rollouts} | ${r.summary.replace(/\|/g, "/")} |`;
        }),
        "",
        "## Detailed Representative Traces",
        ...rows.flatMap((r) => [
          `### ${r.combo.id} — **${r.verdict}** (EV Board ${r.evBoardInt.toFixed(2)}/${r.combo.minEvBoardInt} INT, EV=${r.bestScore.toFixed(2)}, Rep OppDraws=${r.oppDraws}, htFired=${r.htFired}, htNegated=${r.htNegated})`,
          `- **Hand:** ${r.combo.hand.join(" + ")}`,
          `- **HT Target:** ${r.combo.htTarget}`,
          `- **Per-World (Total INT / Score):** ${r.worldHts.map((ht, wi) => `\`${ht}\`: ${r.worldInts[wi]}/${Number(r.worldScores[wi] ?? 0).toFixed(2)}`).join(" | ")}`,
          `- **AI Rep Summary:** ${r.summary}`,
          `- **Zones:** ${r.zoneLayout.join(" | ") || "(empty)"}`,
          "- **Steps:**",
          ...(r.steps.length > 0 ? r.steps.map((s, idx) => `  ${idx + 1}. ${s}`) : ["  (no steps)"]),
          "",
        ]),
      ]
    : [
        "# Step 5A: Elite Human Combo Parity Audit",
        "",
        `- **Generated:** ${new Date().toISOString()}`,
        `- **Solver:** \`${path.basename(G1_EXE)}\` | **Pilot:** ${modeLabel}`,
        `- **Budget:** ${MS_PER_COMBO}ms/combo | **Threads:** ${THREADS} (${WORKERS} workers) | **Seed:** \`${SEED}\``,
        `- **Scorecard:** **${counts.EXCEEDS} EXCEEDS** | **${counts.PARITY} PARITY** | **${counts.PARTIAL} PARTIAL** | **${counts.MISS} MISS** (${rows.length} total)`,
        "",
        "## Summary Table",
        "| ID | Archetype | Verdict | Board INT (min) | Total INT | Score | Burn/FTK | Rollouts | AI Endboard Summary | Human Guide Target |",
        "| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- | :--- |",
        ...rows.map((r) => `| \`${r.combo.id}\` | ${r.combo.archetype} | **${r.verdict}** | ${r.boardInt.toFixed(2)} (${r.combo.minInt}) | ${r.bestInt.toFixed(2)} | ${r.bestScore.toFixed(2)} | ${r.isFtk ? "FTK" : r.maxBurn} | ${r.rollouts} | ${r.summary.replace(/\|/g, "/")} | ${r.combo.humanTarget.replace(/\|/g, "/")} |`),
        "",
        "## Detailed Step Traces",
        ...rows.flatMap((r) => [
          `### ${r.combo.id} — **${r.verdict}** (Board ${r.boardInt.toFixed(2)}/${r.combo.minInt} INT, Total ${r.bestInt.toFixed(2)}, Sc=${r.bestScore.toFixed(2)})`,
          `- **Source:** ${r.combo.sourceUrl}`,
          `- **Hand:** ${r.combo.hand.join(" + ")}`,
          `- **Human Target:** ${r.combo.humanTarget}`,
          `- **AI Summary:** ${r.summary}`,
          `- **Top Bosses:** ${r.topBosses.join(", ") || "(none)"}`,
          `- **Zones:** ${r.zoneLayout.join(" | ") || "(empty)"}`,
          "- **Steps:**",
          ...(r.steps.length > 0 ? r.steps.map((s, idx) => `  ${idx + 1}. ${s}`) : ["  (no steps)"]),
          "",
        ]),
      ];

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, md.join("\n") + "\n", "utf8");
  const summaryLine = HT_GAUNTLET
    ? `${counts.EXCEEDS} EXCEEDS | ${counts.PASS} PASS | ${counts.PARTIAL} PARTIAL | ${counts.FAIL} FAIL`
    : `${counts.EXCEEDS} EXCEEDS | ${counts.PARITY} PARITY | ${counts.PARTIAL} PARTIAL | ${counts.MISS} MISS`;
  console.log(`\n=== SUMMARY: ${summaryLine} (${((Date.now() - t0) / 1000).toFixed(1)}s) ===`);
  console.log(`Report saved: ${OUT_PATH}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
