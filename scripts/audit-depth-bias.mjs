// Phase 3: 3-Check Anti-Solver-Bias Depth-Scaling Audit
// Tests whether a brewed deck genuinely beats a human competitive benchmark —
// or merely benefits from shallow MCTS search / weaker pilot lines.
//
// Check 1: Structural Sanity & Copy-Weighted Human Overlap (legality, ED summonability, card diffs)
// Check 2A: Shallow Uniform MCTS (3000ms, 0 warm-up gens)
// Check 2B + Check 3: Deep Equal-Budget Held-Out (15000ms, 3 warm-up gens x 8 hands @ 5000ms)
//
// Usage:
//   node scripts/audit-depth-bias.mjs --label maliss --meta maliss-ydk --brews maliss-cloud-s8-brew --seed 20261229 --hands 24 --threads 4 --workers 4

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadBanlist, validateDeckLegality } from "../src/md-banlist.mjs";
import { canDeckSummonExtraCard } from "../src/synergy-graph.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}

const LABEL = getFlag("label", "").trim();
const META_ID = getFlag("meta", "").trim();
const BREW_IDS = getFlag("brews", "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const SEED = Number(getFlag("seed", "20261229"));
const HANDS = Math.max(2, Number(getFlag("hands", "24")));
const SHALLOW_MS = Math.max(1500, Number(getFlag("shallow-ms", "3000")));
const DEEP_MS = Math.max(1500, Number(getFlag("deep-ms", "15000")));
const DEEP_WARMUP_GENS = Math.max(0, Number(getFlag("deep-warmup-gens", "3")));
const DEEP_WARMUP_HANDS = Math.max(2, Number(getFlag("deep-warmup-hands", "8")));
const DEEP_WARMUP_MS = Math.max(1500, Number(getFlag("deep-warmup-ms", "5000")));
const THREADS = Math.max(1, Math.min(12, Number(getFlag("threads", "4"))));
const WORKERS = Math.max(1, Math.min(6, Number(getFlag("workers", "4"))));
const OUT_PATH = getFlag("out", path.join("data", "models", `cloud-depth-audit-${LABEL || "run"}.md`));

if (!LABEL || !META_ID || BREW_IDS.length === 0) {
  console.error(
    "Usage: node scripts/audit-depth-bias.mjs --label <name> --meta <deckId> --brews <id1,id2,...> [--seed 20261229] [--hands 24] [--shallow-ms 3000] [--deep-ms 15000] [--deep-warmup-gens 3] [--deep-warmup-hands 8] [--deep-warmup-ms 5000] [--threads 4] [--workers 4] [--out path.md]"
  );
  process.exit(1);
}

const ocgCardsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8"));
const ocgCards = ocgCardsRaw.cards || ocgCardsRaw;
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8"));
const activeBanlist = loadBanlist({ ocgCards });

function loadDeckObj(nameOrPath) {
  const tryPaths = [
    path.resolve(ROOT, nameOrPath),
    path.join(ROOT, "data", "decks", `${nameOrPath}.json`),
    path.join(ROOT, "data", "decks", nameOrPath),
  ];
  for (const p of tryPaths) {
    if (fs.existsSync(p) && p.endsWith(".json")) {
      return JSON.parse(fs.readFileSync(p, "utf8"));
    }
  }
  throw new Error(`Deck not found: ${nameOrPath}`);
}

function cardName(id) {
  return ocgCards[String(id)]?.n || `Card#${id}`;
}

function toCountMap(entries) {
  const m = new Map();
  for (const c of entries || []) {
    const id = Number(c.id);
    const cnt = Number(c.count ?? 1);
    if (cnt > 0) m.set(id, (m.get(id) || 0) + cnt);
  }
  return m;
}

function mapTotal(m) {
  let s = 0;
  for (const v of m.values()) s += v;
  return s;
}

function computeMultisetOverlap(brewMap, metaMap) {
  let shared = 0;
  const onlyInBrew = [];
  const onlyInMeta = [];
  const allIds = new Set([...brewMap.keys(), ...metaMap.keys()]);
  for (const id of allIds) {
    const b = brewMap.get(id) || 0;
    const m = metaMap.get(id) || 0;
    shared += Math.min(b, m);
    if (b > m) onlyInBrew.push({ id, name: cardName(id), diff: b - m });
    if (m > b) onlyInMeta.push({ id, name: cardName(id), diff: m - b });
  }
  const union = mapTotal(brewMap) + mapTotal(metaMap) - shared;
  const jaccardPct = union > 0 ? +((shared / union) * 100).toFixed(1) : 100;
  onlyInBrew.sort((a, b) => b.diff - a.diff || a.name.localeCompare(b.name));
  onlyInMeta.sort((a, b) => b.diff - a.diff || a.name.localeCompare(b.name));
  return {
    sharedCopies: shared,
    totalBrew: mapTotal(brewMap),
    totalMeta: mapTotal(metaMap),
    jaccardPct,
    onlyInBrew: onlyInBrew.map((x) => `${x.diff}x ${x.name}`),
    onlyInMeta: onlyInMeta.map((x) => `${x.diff}x ${x.name}`),
  };
}

function auditDeckStructure(deckObj, metaDeckObj) {
  const leg = validateDeckLegality(deckObj, activeBanlist, ocgCards);
  const unsummonableEd = [];
  for (const ed of deckObj.extraDeck || []) {
    const cnt = Number(ed.count ?? 1);
    if (cnt <= 0) continue;
    const ok = canDeckSummonExtraCard(Number(ed.id), deckObj.mainDeck || [], ocgCards, ocgScripts);
    if (!ok) unsummonableEd.push(`${cnt}x ${cardName(ed.id)}`);
  }
  const mainMap = toCountMap(deckObj.mainDeck);
  const extraMap = toCountMap(deckObj.extraDeck);
  const mainOverlap = computeMultisetOverlap(mainMap, toCountMap(metaDeckObj.mainDeck));
  const extraOverlap = computeMultisetOverlap(extraMap, toCountMap(metaDeckObj.extraDeck));
  return {
    id: deckObj.id,
    name: deckObj.name || deckObj.id,
    mainCount: mapTotal(mainMap),
    extraCount: mapTotal(extraMap),
    legal: leg.legal,
    violations: leg.violations || [],
    unsummonableEd,
    mainOverlap,
    extraOverlap,
  };
}

function meanAndSe(arr) {
  if (!arr || arr.length === 0) return { mean: 0, se: 0 };
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  if (arr.length < 2) return { mean, se: 0 };
  const v = arr.reduce((a, x) => a + (x - mean) * (x - mean), 0) / (arr.length - 1);
  return { mean, se: Math.sqrt(v / arr.length) };
}

function pairedStats(candArr, refArr) {
  if (!Array.isArray(candArr) || !Array.isArray(refArr) || candArr.length === 0 || candArr.length !== refArr.length) {
    return { delta: 0, t: 0 };
  }
  const diffs = candArr.map((x, i) => Number(x) - Number(refArr[i]));
  const st = meanAndSe(diffs);
  return { delta: +st.mean.toFixed(2), t: +(st.mean / Math.max(0.05, st.se)).toFixed(2) };
}

function classifyVerdict(struct, deltaShallow, deltaDeep, tDeep) {
  const depthDrift = +(deltaDeep - deltaShallow).toFixed(2);
  if (!struct.legal || struct.unsummonableEd.length > 0) {
    return { label: "FAIL — STRUCTURAL", depthDrift };
  }
  if (deltaShallow > 0.5 && (deltaDeep < 0 || depthDrift <= -3.0)) {
    return { label: "BIAS ALERT — PILOT-DEPTH BIAS", depthDrift };
  }
  if (deltaDeep > 0 && tDeep >= 1.5 && depthDrift >= -1.5) {
    return { label: "PASS — DEPTH-INVARIANT WIN", depthDrift };
  }
  if (deltaDeep >= -1.0 && depthDrift >= -2.5) {
    return { label: "BORDERLINE / TIE (Depth-Stable)", depthDrift };
  }
  return { label: "STRUCTURAL GAP — HUMAN META AHEAD", depthDrift };
}

function fmtSigned(n) {
  const v = Number(n);
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}`;
}

function runBenchPhase(phaseLabel, ms, warmupGens, warmupHands, warmupMs, outMd, outJson, allDecks) {
  console.log(`\n=== [${LABEL}] ${phaseLabel}: ${ms}ms, warmup=${warmupGens}g x ${warmupHands}h @ ${warmupMs}ms, hands=${HANDS}, seed=${SEED} ===`);
  const cmdArgs = [
    path.join(ROOT, "scripts", "benchmark-vs-meta.mjs"),
    "--decks", allDecks.join(","),
    "--seed", String(SEED),
    "--hands", String(HANDS),
    "--ms", String(ms),
    "--warmup-gens", String(warmupGens),
    "--warmup-hands", String(warmupHands),
    "--warmup-ms", String(warmupMs),
    "--threads", String(THREADS),
    "--workers", String(WORKERS),
    "--out", outMd,
    "--json-out", outJson,
  ];
  const res = spawnSync(process.execPath, cmdArgs, { cwd: ROOT, stdio: "inherit" });
  if (res.status !== 0) {
    throw new Error(`${phaseLabel} failed with exit code ${res.status}`);
  }
  return JSON.parse(fs.readFileSync(path.resolve(ROOT, outJson), "utf8"));
}

function main() {
  const outFile = path.resolve(ROOT, OUT_PATH);
  const outDir = path.dirname(outFile);
  fs.mkdirSync(outDir, { recursive: true });
  const outJsonFile = outFile.replace(/\.md$/i, ".json");
  const baseName = path.basename(outFile);
  const filePrefix = baseName.toLowerCase().includes("cloud") ? "cloud-depth" : "depth";
  const shallowMd = path.join(outDir, `${filePrefix}-shallow-${LABEL}.md`);
  const shallowJson = path.join(outDir, `${filePrefix}-shallow-${LABEL}.json`);
  const deepMd = path.join(outDir, `${filePrefix}-deep-${LABEL}.md`);
  const deepJson = path.join(outDir, `${filePrefix}-deep-${LABEL}.json`);

  const allDeckIds = [META_ID, ...BREW_IDS];
  const metaDeckObj = loadDeckObj(META_ID);
  const loadedDecks = allDeckIds.map((id) => loadDeckObj(id));

  console.log(`=== PHASE 3 ANTI-SOLVER-BIAS DEPTH-SCALING AUDIT [${LABEL}] ===`);
  console.log(`Meta Ref: ${META_ID} | Candidates: ${BREW_IDS.join(", ")}`);
  console.log(`Shallow: ${SHALLOW_MS}ms (0g) | Deep: ${DEEP_MS}ms (${DEEP_WARMUP_GENS}g x ${DEEP_WARMUP_HANDS}h @ ${DEEP_WARMUP_MS}ms) | Hands=${HANDS} | Seed=${SEED}`);

  // Check 1: Structural Sanity & Human Overlap
  console.log(`\n--- Check 1: Structural Sanity & Human Overlap ---`);
  const structById = new Map();
  for (const d of loadedDecks) {
    const s = auditDeckStructure(d, metaDeckObj);
    structById.set(d.id, s);
    console.log(
      `  [${d.id}] ${s.mainCount}M/${s.extraCount}E | ${s.legal ? "LEGAL" : `SNAP(${s.violations.length})`} | UnsummonableED=${s.unsummonableEd.length}${s.unsummonableEd.length ? ` [${s.unsummonableEd.join(", ")}]` : ""} | MainOverlap=${s.mainOverlap.sharedCopies}/${s.mainOverlap.totalMeta} (${s.mainOverlap.jaccardPct}%) | EDOverlap=${s.extraOverlap.sharedCopies}/${s.extraOverlap.totalMeta} (${s.extraOverlap.jaccardPct}%)`
    );
  }

  // Check 2A: Shallow Uniform MCTS
  const shallowData = runBenchPhase("CHECK 2A (SHALLOW)", SHALLOW_MS, 0, DEEP_WARMUP_HANDS, SHALLOW_MS, shallowMd, shallowJson, allDeckIds);

  // Check 2B + 3: Deep Equal-Budget Held-Out
  const deepData = runBenchPhase("CHECK 2B+3 (DEEP)", DEEP_MS, DEEP_WARMUP_GENS, DEEP_WARMUP_HANDS, DEEP_WARMUP_MS, deepMd, deepJson, allDeckIds);

  const shallowRef = shallowData.results[0];
  const deepRef = deepData.results[0];

  const comparisons = [];
  for (let i = 1; i < allDeckIds.length; i++) {
    const sh = shallowData.results[i];
    const dp = deepData.results[i];
    const st = structById.get(dp.id) || structById.get(allDeckIds[i]);
    const shPair = pairedStats(sh.perHandMatch, shallowRef.perHandMatch);
    const dpPair = pairedStats(dp.perHandMatch, deepRef.perHandMatch);
    const g1pPair = pairedStats(dp.g1PureScores, deepRef.g1PureScores);
    const g1hPair = pairedStats(dp.g1HtScores, deepRef.g1HtScores);
    const g2Pair = pairedStats(dp.g2Evs, deepRef.g2Evs);
    const verdict = classifyVerdict(st, shPair.delta, dpPair.delta, dpPair.t);

    comparisons.push({
      id: dp.id,
      name: dp.name,
      structural: st,
      shallow: {
        matchEv: sh.matchEv,
        deltaVsMeta: shPair.delta,
        tVsMeta: shPair.t,
        g1PureScore: sh.g1PureScore,
        g1HtScore: sh.g1HtScore,
        g2AvgEv: sh.g2AvgEv,
      },
      deep: {
        matchEv: dp.matchEv,
        deltaVsMeta: dpPair.delta,
        tVsMeta: dpPair.t,
        g1PureScore: dp.g1PureScore,
        g1PureDelta: g1pPair.delta,
        g1PureT: g1pPair.t,
        g1PureMaxBurn: dp.g1PureMaxBurn,
        g1PureFtkPct: dp.g1PureFtkPct,
        g1PureBricks: dp.g1PureBricks,
        g1HtScore: dp.g1HtScore,
        g1HtDelta: g1hPair.delta,
        g1HtT: g1hPair.t,
        g1HtMaxBurn: dp.g1HtMaxBurn,
        g1HtFtkPct: dp.g1HtFtkPct,
        g1HtBricks: dp.g1HtBricks,
        g2AvgEv: dp.g2AvgEv,
        g2Delta: g2Pair.delta,
        g2T: g2Pair.t,
        g2ClrPct: dp.g2ClrPct,
        g2OtkPct: dp.g2OtkPct,
      },
      depthDrift: verdict.depthDrift,
      verdict: verdict.label,
    });
  }

  const lines = [
    `# Phase 3 Anti-Solver-Bias Depth-Scaling Audit: ${LABEL}`,
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Meta Reference (#1):** **${deepRef.name}** (\`${deepRef.id}\`, ${deepRef.mainCount}M/${deepRef.extraCount}E, ${structById.get(deepRef.id)?.legal ? "LEGAL" : "SNAP"})`,
    `- **Held-Out Protocol:** Seed=\`${SEED}\`, ${HANDS} identical CRN hands/regime`,
    `- **Shallow (Check 2A):** \`${SHALLOW_MS}ms/hand\`, \`0\` warm-up gens (uniform MCTS)`,
    `- **Deep (Check 2B+3):** \`${DEEP_MS}ms/hand\`, \`${DEEP_WARMUP_GENS}g x ${DEEP_WARMUP_HANDS}h @ ${DEEP_WARMUP_MS}ms\` equal-budget warm-up`,
    `- **Raw Sub-Reports:** [shallow](${path.basename(shallowMd)}) | [deep](${path.basename(deepMd)})`,
    ``,
    `## Summary: Depth-Invariance Verdict`,
    `| Deck | Shallow Meta / Cand | Shallow Δ (t) | Deep Meta / Cand | Deep Δ (t) | Depth Drift | Structural | Verdict |`,
    `| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |`,
  ];

  for (const c of comparisons) {
    const structStr = `${c.structural.legal ? "LEGAL" : "SNAP"}, ED-bad=${c.structural.unsummonableEd.length}`;
    lines.push(
      `| **${c.name}** (\`${c.id}\`) | ${shallowRef.matchEv} / ${c.shallow.matchEv} | **${fmtSigned(c.shallow.deltaVsMeta)}** (t=${fmtSigned(c.shallow.tVsMeta)}) | ${deepRef.matchEv} / ${c.deep.matchEv} | **${fmtSigned(c.deep.deltaVsMeta)}** (t=${fmtSigned(c.deep.tVsMeta)}) | **${fmtSigned(c.depthDrift)}** | ${structStr} | **${c.verdict}** |`
    );
  }

  lines.push(
    ``,
    `## Deep Per-Regime Breakdown (\`${DEEP_MS}ms\`, \`${DEEP_WARMUP_GENS}g\` Warm-Up)`,
    `| Deck | G1 Pure (Δ, t) | Pure FTK% / MaxBurn / Brk | G1 Blind HT (Δ, t) | HT FTK% / MaxBurn / Brk | G2 Meta EV (Δ, t) | G2 Clr% / OTK% |`,
    `| :--- | :---: | :---: | :---: | :---: | :---: | :---: |`,
    `| **${deepRef.name}** *(Meta Ref)* | ${deepRef.g1PureScore} (—) | ${deepRef.g1PureFtkPct}% / ${deepRef.g1PureMaxBurn} / ${deepRef.g1PureBricks} | ${deepRef.g1HtScore} (—) | ${deepRef.g1HtFtkPct}% / ${deepRef.g1HtMaxBurn} / ${deepRef.g1HtBricks} | ${deepRef.g2AvgEv} (—) | ${deepRef.g2ClrPct}% / ${deepRef.g2OtkPct}% |`
  );

  for (const c of comparisons) {
    lines.push(
      `| **${c.name}** (\`${c.id}\`) | ${c.deep.g1PureScore} (${fmtSigned(c.deep.g1PureDelta)}, t=${fmtSigned(c.deep.g1PureT)}) | ${c.deep.g1PureFtkPct}% / ${c.deep.g1PureMaxBurn} / ${c.deep.g1PureBricks} | ${c.deep.g1HtScore} (${fmtSigned(c.deep.g1HtDelta)}, t=${fmtSigned(c.deep.g1HtT)}) | ${c.deep.g1HtFtkPct}% / ${c.deep.g1HtMaxBurn} / ${c.deep.g1HtBricks} | ${c.deep.g2AvgEv} (${fmtSigned(c.deep.g2Delta)}, t=${fmtSigned(c.deep.g2T)}) | ${c.deep.g2ClrPct}% / ${c.deep.g2OtkPct}% |`
    );
  }

  lines.push(
    ``,
    `## Check 1: Structural Sanity & Copy-Weighted Overlap vs Meta`,
    `| Deck | Size | Legality | Unsummonable ED | Main Overlap (Jaccard) | ED Overlap (Jaccard) |`,
    `| :--- | :---: | :---: | :--- | :---: | :---: |`
  );

  for (const d of loadedDecks) {
    const s = structById.get(d.id);
    const legStr = s.legal ? "LEGAL" : `SNAP (${s.violations.length})`;
    const badEdStr = s.unsummonableEd.length ? s.unsummonableEd.join(", ") : "None";
    lines.push(
      `| **${s.name}** (\`${s.id}\`) | ${s.mainCount}M/${s.extraCount}E | ${legStr} | ${badEdStr} | ${s.mainOverlap.sharedCopies}/${s.mainOverlap.totalMeta} (${s.mainOverlap.jaccardPct}%) | ${s.extraOverlap.sharedCopies}/${s.extraOverlap.totalMeta} (${s.extraOverlap.jaccardPct}%) |`
    );
  }

  for (const c of comparisons) {
    lines.push(``, `### Exact Card Diff: \`${c.id}\` vs \`${META_ID}\``);
    lines.push(`- **Main only in brew:** ${c.structural.mainOverlap.onlyInBrew.length ? c.structural.mainOverlap.onlyInBrew.join(", ") : "(none)"}`);
    lines.push(`- **Main only in meta:** ${c.structural.mainOverlap.onlyInMeta.length ? c.structural.mainOverlap.onlyInMeta.join(", ") : "(none)"}`);
    lines.push(`- **Extra only in brew:** ${c.structural.extraOverlap.onlyInBrew.length ? c.structural.extraOverlap.onlyInBrew.join(", ") : "(none)"}`);
    lines.push(`- **Extra only in meta:** ${c.structural.extraOverlap.onlyInMeta.length ? c.structural.extraOverlap.onlyInMeta.join(", ") : "(none)"}`);
    if (c.structural.violations.length > 0) {
      lines.push(`- **Banlist violations:** ${c.structural.violations.join("; ")}`);
    }
  }

  fs.writeFileSync(outFile, lines.join("\n") + "\n", "utf8");
  fs.writeFileSync(
    outJsonFile,
    JSON.stringify(
      {
        generated: new Date().toISOString(),
        label: LABEL,
        seed: SEED,
        hands: HANDS,
        shallowMs: SHALLOW_MS,
        deepMs: DEEP_MS,
        deepWarmupGens: DEEP_WARMUP_GENS,
        deepWarmupHands: DEEP_WARMUP_HANDS,
        deepWarmupMs: DEEP_WARMUP_MS,
        metaRef: {
          id: deepRef.id,
          name: deepRef.name,
          shallowMatchEv: shallowRef.matchEv,
          deepMatchEv: deepRef.matchEv,
          structural: structById.get(deepRef.id),
        },
        comparisons,
      },
      null,
      2
    ) + "\n",
    "utf8"
  );

  console.log(`\n=== DEPTH AUDIT COMPLETE -> ${outFile} ===`);
  for (const c of comparisons) {
    console.log(
      `  [${c.id}] Shallow Δ=${fmtSigned(c.shallow.deltaVsMeta)} (t=${fmtSigned(c.shallow.tVsMeta)}) -> Deep Δ=${fmtSigned(c.deep.deltaVsMeta)} (t=${fmtSigned(c.deep.tVsMeta)}) | Drift=${fmtSigned(c.depthDrift)} | ${c.verdict}`
    );
  }
}

main();
