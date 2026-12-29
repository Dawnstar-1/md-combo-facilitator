// Standalone Universal Full-Tree Engine Explorer (Offline, Zero Server Needed)
// Tests EVERY 1-card engine starter, EVERY unique 2-card engine pair, and Best Plays under Mulcharmy Fuwalos
// using real EDOPro ocgcore.dll v11.0 + Live Turn-2 Evaluator (native/ocg_live_solver.exe --daemon).
//
// Usage:
//   node scripts/full-tree-explorer.mjs --deck witchcrafter-endymion --ms 12000
//   node scripts/full-tree-explorer.mjs --deck witchcrafter-endymion --ms 30000 --resume

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzeDeckForOcg } from "../src/ocg-card-analyzer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SOLVER_EXE = path.join(ROOT, "native", "ocg_live_solver.exe");
const REPORTS_DIR = path.join(ROOT, "data", "reports");
fs.mkdirSync(REPORTS_DIR, { recursive: true });

// Parse CLI flags
const args = process.argv.slice(2);
function getFlag(name, def) {
  const idx = args.indexOf("--" + name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return def;
}
const hasFlag = (name) => args.includes("--" + name);

const DECK_ID = getFlag("deck", "witchcrafter-endymion");
const MS_PER_HAND = Math.max(2000, Number(getFlag("ms", "15000")));
const HT_MS = Math.max(2000, Number(getFlag("ht-ms", String(Math.min(MS_PER_HAND, 12000)))));
const FUWALOS_TOP = Math.max(0, Number(getFlag("fuwalos-top", "25")));
const HT_TOP = Math.max(0, Number(getFlag("ht-top", "12")));
const PHASES_RAW = getFlag("phases", "1,1.5,2,fuwalos,ht");
const PHASES = new Set(PHASES_RAW.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
const RESUME = hasFlag("resume");
const LIMIT = Number(getFlag("limit", "0"));
const OUT_TAG = getFlag("out-tag", "");
const THREADS = Math.max(1, Number(getFlag("threads", String(Math.min(12, Math.max(4, os.cpus().length))))));

const NON_ENGINE_NAMES = new Set([
  "Droll & Lock Bird",
  "Maxx \"C\"",
  "Ash Blossom & Joyous Spring",
  "Mulcharmy Purulia",
  "Mulcharmy Fuwalos",
  "Mulcharmy Meowls",
  "Nibiru, the Primal Being",
  "Effect Veiler",
  "Ghost Ogre & Snow Rabbit",
  "Ghost Belle & Haunted Mansion",
  "Ghost Mourner & Moonlit Chill",
  "Fydraulis Harmonia",
  "Triple Tactics Talent",
  "Forbidden Crown",
  "Forbidden Droplet",
  "Infinite Impermanence",
  "Called by the Grave",
  "Crossout Designator",
  "Dominus Impulse",
  "Dominus Purge",
]);

// Extra system cards required by ocg_live_solver.exe (Handtraps + Turn-2 Probe Cards)
const SYSTEM_IDS = [
  89631139, 14558127, 10045474, 94145021, 59438930, 27204311, 27204312,
  42141493, 84192580, 23434538, 97268402, 99585850, 97489701,
  32909498, 70095154, 40044918, 21844576, 55144522, 12580477, 5318639,
];

const deckPath = path.join(ROOT, "data", "decks", `${DECK_ID}.json`);
if (!fs.existsSync(deckPath)) {
  console.error(`Deck not found: ${deckPath}`);
  process.exit(1);
}

const deck = JSON.parse(fs.readFileSync(deckPath, "utf8"));
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};

// Load empirical DMC Meta Weekly #259/#260 Fuwalos Draw-vs-INT calibration (if generated)
let metaCalib = {
  calibratedFuwalosDrawTax: 1.25,
  avgWinDropPerOppDrawPct: 8.5,
  avgWinGainPerIntPct: 14.0,
  metaHandtrapRates: {
    none: 0.24, ash: 0.16, fuwalos: 0.14, imperm: 0.12, droll: 0.10,
    maxx_c: 0.08, ogre: 0.06, nibiru: 0.04, purulia: 0.02,
    "ash+imperm": 0.015, "fuwalos+ash": 0.015, "ash+droll": 0.01,
  },
};
const calibPath = path.join(ROOT, "data", "meta-fuwalos-calibration.json");
if (fs.existsSync(calibPath)) {
  try { metaCalib = { ...metaCalib, ...JSON.parse(fs.readFileSync(calibPath, "utf8")) }; } catch {}
}
const FUWALOS_TAX = Number(metaCalib.calibratedFuwalosDrawTax || 1.25);

// Smooth empirical survival probability P(Win | INT, OppDraws) calibrated to Meta Weekly #259/#260
function estimateMetaWinPct(bestInt, oppDraws = 0, draws = 0) {
  const baseByInt = [18, 42, 62, 76, 86, 92, 95, 97, 98, 99];
  const base = baseByInt[Math.max(0, Math.min(baseByInt.length - 1, Math.round(bestInt || 0)))];
  const drawPenalty = (oppDraws || 0) * (metaCalib.avgWinDropPerOppDrawPct || 8.5);
  const selfDrawBonus = Math.min(3, draws || 0) * 2.5;
  return Math.round(Math.max(5, Math.min(99, base - drawPenalty + selfDrawBonus)) * 10) / 10;
}

const mainDeckIds = [];
const extraDeckIds = [];
const nameToId = new Map();
for (const c of deck.mainDeck || []) {
  nameToId.set(c.name, c.id);
  for (let i = 0; i < (c.count || 1); i++) mainDeckIds.push(c.id);
}
for (const c of deck.extraDeck || []) {
  nameToId.set(c.name, c.id);
  for (let i = 0; i < (c.count || 1); i++) extraDeckIds.push(c.id);
}

const deckProfile = analyzeDeckForOcg(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
const allIds = new Set([...mainDeckIds, ...extraDeckIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
const cardsSubset = {};
const scriptsSubset = {};
for (const id of allIds) {
  const k = String(id);
  if (ocgCards[k]) cardsSubset[k] = ocgCards[k];
  const sk = `c${id}.lua`;
  if (ocgScripts[sk]) scriptsSubset[sk] = ocgScripts[sk];
}

// Real 100% inert vanilla Ritual Monster (Javelin Beetle, Lv8 EARTH Insect Ritual) for padding 1/1.5/2-card test hands to 5 cards:
// Cannot be Normal Summoned, Tribute Summoned, Set, Activated, discarded as a Spell, or used as a Spellcaster!
const INERT_BLANK_ID = 26932788;
if (ocgCards[String(INERT_BLANK_ID)]) cardsSubset[String(INERT_BLANK_ID)] = ocgCards[String(INERT_BLANK_ID)];
if (ocgScripts[`c${INERT_BLANK_ID}.lua`]) scriptsSubset[`c${INERT_BLANK_ID}.lua`] = ocgScripts[`c${INERT_BLANK_ID}.lua`];

// Identify unique engine cards vs non-engine
const engineCards = (deck.mainDeck || []).filter((c) => !NON_ENGINE_NAMES.has(c.name));
const engineMonsters = engineCards.filter((c) => /monster/i.test(c.cardType || "Monster"));
// Pure inert Spell discard fodder (cannot activate on Turn 1, NOT a settable disruption!) for 1.5-card combos (e.g. Schmietta + any Spell)
const spellDiscardFodder = (deck.mainDeck || []).find((c) => c.name === "Triple Tactics Talent")
  || (deck.mainDeck || []).find((c) => /spell/i.test(c.cardType || "") && NON_ENGINE_NAMES.has(c.name) && c.name !== "Forbidden Droplet" && c.name !== "Forbidden Crown")
  || null;

function padHandTo5(engineList) {
  const names = engineList.map((c) => c.name);
  const ids = engineList.map((c) => c.id);
  while (ids.length < 5) {
    names.push("Javelin Beetle");
    ids.push(INERT_BLANK_ID);
  }
  return { names, ids };
}

// Interactive Pause/Resume (P) & Save+Quit (Q) controller — drops CPU to 0% immediately when paused
let isPaused = false;
let resumeResolvers = [];
let activeDaemon = null;

function waitUntilResumed() {
  if (!isPaused) return Promise.resolve();
  return new Promise((resolve) => resumeResolvers.push(resolve));
}

function setupKeyboardControls() {
  if (!process.stdin.isTTY) return;
  try {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (key) => {
      if (key === "\u0003" || key.toLowerCase() === "q") {
        console.log(`\n\n🛑 [QUIT] Stopping solver and keeping all saved progress...`);
        if (activeDaemon) activeDaemon.close();
        try { process.stdin.setRawMode(false); } catch {}
        console.log(`To continue later, re-run the same command with --resume appended.`);
        process.exit(0);
      } else if (key.toLowerCase() === "p") {
        if (!isPaused) {
          isPaused = true;
          console.log(`\n⏸️  [PAUSED] Freeing 100% CPU now... Press [P] to resume or [Q] to save & quit.`);
          if (activeDaemon) activeDaemon.pauseNow();
        } else {
          isPaused = false;
          console.log(`\n▶️  [RESUMED] Restarting solver and continuing from current hand...`);
          const list = resumeResolvers;
          resumeResolvers = [];
          for (const r of list) r();
        }
      }
    });
  } catch {}
}

// Persistent ocg_live_solver.exe --daemon wrapper (supports instant zero-CPU pause/resume)
class DaemonRunner {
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
          if (this.pending && snap.type === "snapshot" && snap.runId === this.pending.runId) {
            this.pending.lastSnap = snap;
            if (snap.done) {
              const resolve = this.pending.resolve;
              clearTimeout(this.pending.timer);
              this.pending = null;
              resolve(snap);
            }
          }
        } catch {}
      }
    });
    this.proc.on("exit", () => {
      this.proc = null;
    });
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

  _solveOnce(handIds, oppHandtraps, maxMs) {
    this._spawn();
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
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
        maxDepth: 32,
        threads: THREADS,
        maxMs,
        streamCheckpointsMs: [maxMs],
        fuwalosDrawTax: FUWALOS_TAX,
        cardsSubset,
        scriptsSubset,
        deckProfile,
      };
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) {
          const snap = this.pending.lastSnap || { rollouts: 0, ttHitRate: 0, elapsedMs: maxMs, options: [] };
          this.pending = null;
          resolve(snap);
        }
      }, maxMs + 8000);
      this.pending = { runId: myId, resolve, timer, lastSnap: null };
      try {
        this.proc.stdin.write(JSON.stringify(req) + "\n");
      } catch {
        clearTimeout(timer);
        this.pending = null;
        resolve({ __paused: true });
      }
    });
  }

  async solveHand(handIds, oppHandtraps = [], maxMs = MS_PER_HAND) {
    while (true) {
      await waitUntilResumed();
      const snap = await this._solveOnce(handIds, oppHandtraps, maxMs);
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

function summarizeSnap(key, engineNames, snap, underFuwalos = false, handIds = []) {
  const opts = (snap.options || []).filter((o) => Array.isArray(o.steps) && o.steps.length > 0);
  opts.sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0));
  const top = opts[0] || null;
  const sumStr = top?.summary || "(brick / 0 INT)";
  const dm = /\[\+(\d+)\s+Draw/.exec(sumStr);
  const draws = dm ? Number(dm[1]) : 0;
  const lastStep = top?.steps?.length ? top.steps[top.steps.length - 1] : null;
  const endHand = (lastStep?.handAfter || []).filter((n) => n !== "Javelin Beetle");
  const endSZone = lastStep?.szoneAfter || [];
  const endGY = lastStep?.gyAfter || [];
  const replayResponsesBase64 = [];
  for (const st of top?.steps || []) {
    if (Array.isArray(st.responsesBase64)) replayResponsesBase64.push(...st.responsesBase64);
  }
  return {
    key,
    engine: engineNames,
    handIds,
    underFuwalos,
    rollouts: snap.rollouts || 0,
    ttHitRate: snap.ttHitRate || 0,
    elapsedMs: snap.elapsedMs || 0,
    bestInt: top?.bestInt || 0,
    bestScore: top ? Math.round((top.bestScore || 0) * 100) / 100 : 0,
    draws,
    oppDraws: top?.oppDraws || 0,
    metaWinPct: estimateMetaWinPct(top?.bestInt || 0, top?.oppDraws || 0, draws),
    summary: sumStr,
    firstAction: top?.steps?.[0]?.label || "(none)",
    zones: top?.zoneLayout || [],
    endHand,
    endSZone,
    endGY,
    replayResponsesBase64,
    steps: (top?.steps || []).map((s) => s.label + (s.details?.length ? ` [${s.details.slice(0, 3).join(", ")}]` : "")),
    altOpeners: opts.slice(1, 3).map((o) => ({
      firstAction: o.steps?.[0]?.label || "",
      bestInt: o.bestInt || 0,
      oppDraws: o.oppDraws || 0,
      summary: o.summary || "",
    })),
  };
}

const suffix = OUT_TAG ? `-${OUT_TAG}` : "";
const jsonOutPath = path.join(REPORTS_DIR, `${DECK_ID}-full-tree${suffix}.json`);
const mdOutPath = path.join(REPORTS_DIR, `${DECK_ID}-full-tree${suffix}.md`);

let report = {
  deckId: DECK_ID,
  deckName: deck.name,
  msPerHand: MS_PER_HAND,
  threads: THREADS,
  engineCardCount: engineCards.length,
  engineCards: engineCards.map((c) => c.name),
  startedAt: new Date().toISOString(),
  oneCard: {},
  onePointFiveCard: {},
  twoCard: {},
  fuwalos: {},
  htPivots: {},
};

if (RESUME && fs.existsSync(jsonOutPath)) {
  try {
    const prev = JSON.parse(fs.readFileSync(jsonOutPath, "utf8"));
    report.oneCard = prev.oneCard || {};
    report.onePointFiveCard = prev.onePointFiveCard || {};
    report.twoCard = prev.twoCard || {};
    report.fuwalos = prev.fuwalos || {};
    report.htPivots = prev.htPivots || {};
    console.log(`[RESUME] Loaded: ${Object.keys(report.oneCard).length} 1-card, ${Object.keys(report.onePointFiveCard).length} 1.5-card, ${Object.keys(report.twoCard).length} 2-card, ${Object.keys(report.fuwalos).length} Fuwalos, ${Object.keys(report.htPivots).length} HT pivots.`);
  } catch {}
}

function saveReport() {
  report.updatedAt = new Date().toISOString();
  fs.writeFileSync(jsonOutPath, JSON.stringify(report, null, 2), "utf8");

  const oneArr = Object.values(report.oneCard).sort((a, b) => b.bestInt - a.bestInt || b.bestScore - a.bestScore);
  const oneFiveArr = Object.values(report.onePointFiveCard).sort((a, b) => b.bestInt - a.bestInt || b.bestScore - a.bestScore);
  const twoArr = Object.values(report.twoCard).sort((a, b) => b.bestInt - a.bestInt || b.bestScore - a.bestScore);
  const fuwArr = Object.values(report.fuwalos).sort((a, b) => (b.bestInt - b.oppDraws * 0.5) - (a.bestInt - a.oppDraws * 0.5) || b.bestInt - a.bestInt);
  const htArr = Object.values(report.htPivots).sort((a, b) => b.bestInt - a.bestInt || b.bestScore - a.bestScore);

  const lines = [
    `# Full-Tree Engine Report: ${deck.name}`,
    `- **Deck ID:** \`${DECK_ID}\` | **Engine Cards:** ${engineCards.length} | **Budget:** ${MS_PER_HAND}ms/hand (${THREADS} threads)`,
    `- **Updated:** ${report.updatedAt}`,
    "",
    `## 1. All 1-Card Engine Combos (${oneArr.length}/${engineCards.length})`,
    "| Engine Card | Best INT | Draws | Score | Rollouts | Lead | Endboard |",
    "| :--- | :---: | :---: | :---: | :---: | :--- | :--- |",
    ...oneArr.map((r) => `| **${r.engine[0]}** | **${r.bestInt}** | ${r.draws || 0} | ${r.bestScore} | ${r.rollouts} (${r.ttHitRate}%) | ${r.firstAction} | ${r.summary} |`),
    "",
    `## 1b. All 1.5-Card Combos — Monster + Any Spell Discard (${oneFiveArr.length} tested)`,
    "| Engine Monster + Spell Discard | Best INT | Draws | Score | Rollouts | Lead | Endboard |",
    "| :--- | :---: | :---: | :---: | :---: | :--- | :--- |",
    ...oneFiveArr.map((r) => `| **${r.engine[0]} + Any Spell** | **${r.bestInt}** | ${r.draws || 0} | ${r.bestScore} | ${r.rollouts} (${r.ttHitRate}%) | ${r.firstAction} | ${r.summary} |`),
    "",
    `## 2. Top 2-Card Engine Combos (${twoArr.length} tested)`,
    "| Engine Pair | Best INT | Draws | Score | Rollouts | Lead | Endboard |",
    "| :--- | :---: | :---: | :---: | :---: | :--- | :--- |",
    ...twoArr.slice(0, 60).map((r) => `| **${r.engine.join(" + ")}** | **${r.bestInt}** | ${r.draws || 0} | ${r.bestScore} | ${r.rollouts} | ${r.firstAction} | ${r.summary} |`),
    "",
    `## 3. Best Plays Under Mulcharmy Fuwalos — Calibrated to Meta Weekly #259/#260 (${fuwArr.length} tested, Tax=${FUWALOS_TAX})`,
    "| Engine Hand | INT | Opp Draws | Est. Meta Win% | Verdict | Lead | Endboard |",
    "| :--- | :---: | :---: | :---: | :---: | :--- | :--- |",
    ...fuwArr.slice(0, 40).map((r) => {
      const wp = r.metaWinPct ?? estimateMetaWinPct(r.bestInt, r.oppDraws, r.draws);
      const tag = r.oppDraws <= 1 && r.bestInt >= 2 ? "🏆 SWEET SPOT" : (r.oppDraws >= 3 && r.bestInt <= r.oppDraws + 1 ? "⚠️ TOO GREEDY" : (wp >= 65 ? "🔥 WORTH GREED" : "OK"));
      return `| **${r.engine.join(" + ")}** | **${r.bestInt}** | ${r.oppDraws} | **${wp}%** | ${tag} | ${r.firstAction} | ${r.summary} |`;
    }),
    "",
    `## 4. Handtrap Pivot Matrix — All Popular Single & 2-HT Combos (${htArr.length} tested)`,
    "| Hand | Hit By | Pivot INT | Opp Draws | Draws | Est. Meta Win% | Pivot Lead | Pivot Endboard |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :--- | :--- |",
    ...htArr.slice(0, 120).map((r) => `| **${r.engine.join(" + ")}** | \`${r.ht || ""}\` | **${r.bestInt}** | ${r.oppDraws || 0} | ${r.draws || 0} | ${r.metaWinPct ?? estimateMetaWinPct(r.bestInt, r.oppDraws, r.draws)}% | ${r.firstAction} | ${r.summary} |`),
    "",
    `## 5. Meta Weekly #259/#260 Expected Win-Rate & Greed Analysis`,
    "| Starter / Pair | 0-HT INT | Avg HT Pivot INT | Fuwalos (INT / Draws) | Weighted Meta Win% | Recommendation |",
    "| :--- | :---: | :---: | :---: | :---: | :--- |",
    ...(() => {
      const rates = metaCalib.metaHandtrapRates || {};
      const byLabel = new Map();
      for (const h of htArr) {
        const lbl = h.engine.join(" + ");
        if (!byLabel.has(lbl)) byLabel.set(lbl, []);
        byLabel.get(lbl).push(h);
      }
      const rows = [];
      for (const [lbl, list] of byLabel.entries()) {
        const base = report.oneCard[lbl] || report.onePointFiveCard[lbl] || report.twoCard[lbl];
        const baseInt = base?.bestInt || 0;
        const baseWp = estimateMetaWinPct(baseInt, 0, base?.draws || 0);
        const fuw = report.fuwalos[`1C:${lbl}`] || report.fuwalos[`2C:${lbl}`];
        let wSum = (rates.none || 0.24) * baseWp;
        let wDen = (rates.none || 0.24);
        if (fuw) { wSum += (rates.fuwalos || 0.14) * estimateMetaWinPct(fuw.bestInt, fuw.oppDraws, fuw.draws); wDen += (rates.fuwalos || 0.14); }
        let htIntSum = 0;
        for (const h of list) {
          htIntSum += h.bestInt || 0;
          const wt = rates[h.ht] || 0.02;
          wSum += wt * estimateMetaWinPct(h.bestInt, h.oppDraws, h.draws);
          wDen += wt;
        }
        const metaEv = Math.round((wSum / Math.max(0.01, wDen)) * 10) / 10;
        const avgHtInt = Math.round((htIntSum / Math.max(1, list.length)) * 10) / 10;
        const rec = metaEv >= 68 ? "🏆 OPTIMAL META LINE" : (baseInt >= 6 && avgHtInt < 2.0 ? "⚠️ GREEDY (fragile to HTs)" : (baseInt >= 5 && metaEv >= 55 ? "🔥 WORTH THE GREED" : "🛡️ SAFE / MIDRANGE"));
        const fuwStr = fuw ? `${fuw.bestInt} INT / ${fuw.oppDraws}d` : "—";
        rows.push({ metaEv, line: `| **${lbl}** | **${baseInt}** | ${avgHtInt} | ${fuwStr} | **${metaEv}%** | ${rec} |` });
      }
      return rows.sort((a, b) => b.metaEv - a.metaEv).slice(0, 40).map((x) => x.line);
    })(),
    "",
  ];
  fs.writeFileSync(mdOutPath, lines.join("\n"), "utf8");
}

async function main() {
  const total1 = engineCards.length;
  const pairs = [];
  for (let i = 0; i < engineCards.length; i++) {
    for (let j = i + 1; j < engineCards.length; j++) pairs.push([engineCards[i], engineCards[j]]);
  }
  const total2 = LIMIT > 0 ? Math.min(LIMIT, pairs.length) : pairs.length;
  const totalFuw = LIMIT > 0 ? Math.min(LIMIT, total1) : (total1 + Math.min(FUWALOS_TOP, pairs.length));
  const estMin = Math.round((( (LIMIT > 0 ? Math.min(LIMIT, total1) : total1) + total2 + totalFuw ) * (MS_PER_HAND / 1000)) / 60);

  console.log(`=== FULL-TREE ENGINE EXPLORER: ${deck.name} ===`);
  console.log(`Engine cards: ${total1} | 2-card pairs: ${total2} | Fuwalos tests: ${totalFuw} | Budget: ${MS_PER_HAND}ms/hand (${THREADS} threads)`);
  console.log(`Estimated time: ~${estMin} minutes | Saving live to: ${jsonOutPath}`);
  console.log(`Controls: Press [P] anytime to Pause/Resume (drops CPU to 0% immediately) | [Q] to Save & Quit`);

  setupKeyboardControls();
  const daemon = new DaemonRunner();
  activeDaemon = daemon;
  try {
    const oneList = LIMIT > 0 ? engineCards.slice(0, LIMIT) : engineCards;
    const oneFiveList = LIMIT > 0 ? engineMonsters.slice(0, LIMIT) : engineMonsters;
    const twoList = LIMIT > 0 ? pairs.slice(0, LIMIT) : pairs;

    // Phase 1: All 1-card engine starters
    if (PHASES.has("1")) {
      console.log("\n--- PHASE 1: ALL 1-CARD ENGINE COMBOS ---");
      for (let i = 0; i < oneList.length; i++) {
        const c = oneList[i];
        const key = c.name;
        if (report.oneCard[key]) { console.log(`  [${i + 1}/${oneList.length}] SKIP (cached): ${key}`); continue; }
        const { ids } = padHandTo5([c]);
        const snap = await daemon.solveHand(ids, [], MS_PER_HAND);
        const res = summarizeSnap(key, [c.name], snap, false, ids);
        report.oneCard[key] = res;
        saveReport();
        console.log(`  [${i + 1}/${oneList.length}] ${key} => ${res.bestInt} INT (+${res.draws}d, ${res.rollouts}r, ${res.ttHitRate}% TT) | ${res.firstAction} -> ${res.summary}`);
      }
    }

    // Phase 1b: All 1.5-Card Combos (Engine Monster + Pure Inert Spell Discard, e.g. Schmietta + any Spell!)
    if (PHASES.has("1.5") && spellDiscardFodder) {
      console.log(`\n--- PHASE 1b: ALL 1.5-CARD COMBOS (MONSTER + SPELL DISCARD [${spellDiscardFodder.name}]) ---`);
      for (let i = 0; i < oneFiveList.length; i++) {
        const c = oneFiveList[i];
        const key = `${c.name} + Any Spell`;
        if (report.onePointFiveCard[key]) { console.log(`  [${i + 1}/${oneFiveList.length}] SKIP (cached): ${key}`); continue; }
        const { ids } = padHandTo5([c, spellDiscardFodder]);
        const snap = await daemon.solveHand(ids, [], MS_PER_HAND);
        const res = summarizeSnap(key, [c.name, "Any Spell"], snap, false, ids);
        report.onePointFiveCard[key] = res;
        saveReport();
        console.log(`  [${i + 1}/${oneFiveList.length}] ${key} => ${res.bestInt} INT (+${res.draws}d, ${res.rollouts}r, ${res.ttHitRate}% TT) | ${res.firstAction} -> ${res.summary}`);
      }
    }

    // Phase 2: All unique 2-card engine pairs
    if (PHASES.has("2")) {
      console.log("\n--- PHASE 2: ALL 2-CARD ENGINE COMBOS ---");
      for (let i = 0; i < twoList.length; i++) {
        const [a, b] = twoList[i];
        const key = `${a.name} + ${b.name}`;
        if (report.twoCard[key]) continue;
        const { ids } = padHandTo5([a, b]);
        const snap = await daemon.solveHand(ids, [], MS_PER_HAND);
        const res = summarizeSnap(key, [a.name, b.name], snap, false, ids);
        report.twoCard[key] = res;
        saveReport();
        console.log(`  [${i + 1}/${twoList.length}] ${key} => ${res.bestInt} INT (+${res.draws}d, ${res.rollouts}r) | ${res.firstAction} -> ${res.summary}`);
      }
    }

    // Phase 3: Best plays under Mulcharmy Fuwalos (all 1-card + all 1.5-card + top N 2-card pairs)
    if (PHASES.has("fuwalos")) {
      console.log("\n--- PHASE 3: BEST PLAYS UNDER MULCHARMY FUWALOS ---");
      const fuwTargets = oneList.map((c) => ({ key: `1C:${c.name}`, cards: [c] }));
      if (spellDiscardFodder) {
        for (const m of oneFiveList) {
          fuwTargets.push({ key: `1.5C:${m.name} + Any Spell`, cards: [m, spellDiscardFodder] });
        }
      }
      if (LIMIT === 0 && FUWALOS_TOP > 0) {
        const top2 = Object.values(report.twoCard)
          .sort((a, b) => b.bestInt - a.bestInt || b.bestScore - a.bestScore)
          .slice(0, FUWALOS_TOP);
        for (const t of top2) {
          const cA = engineCards.find((c) => c.name === t.engine[0]);
          const cB = engineCards.find((c) => c.name === t.engine[1]);
          if (cA && cB) fuwTargets.push({ key: `2C:${t.key}`, cards: [cA, cB] });
        }
      }
      for (let i = 0; i < fuwTargets.length; i++) {
        const ft = fuwTargets[i];
        if (report.fuwalos[ft.key]) continue;
        const { ids } = padHandTo5(ft.cards);
        const snap = await daemon.solveHand(ids, [{ ht: "fuwalos", step: 0 }], MS_PER_HAND);
        const res = summarizeSnap(ft.key, ft.cards.map((c) => c.name), snap, true, ids);
        report.fuwalos[ft.key] = res;
        saveReport();
        console.log(`  [${i + 1}/${fuwTargets.length}] [FUWALOS] ${ft.cards.map((c) => c.name).join(" + ")} => ${res.bestInt} INT (Opp drew ${res.oppDraws}) | ${res.firstAction}`);
      }
    }

    // Phase 4: Full Handtrap Pivot Matrix (7 single popular HTs + 8 common 2-HT combinations!)
    if (PHASES.has("ht")) {
      console.log("\n--- PHASE 4: FULL HANDTRAP PIVOT MATRIX (SINGLE + 2-HT COMBOS) ---");
      const htTargets = [];
      const playable1 = Object.values(report.oneCard).filter((x) => x.bestInt >= 3);
      for (const p1 of playable1) {
        const c = engineCards.find((x) => x.name === p1.engine[0]);
        if (c) htTargets.push({ label: p1.engine[0], cards: [c] });
      }
      if (spellDiscardFodder) {
        const playable15 = Object.values(report.onePointFiveCard).filter((x) => x.bestInt >= 3);
        for (const p15 of playable15) {
          const c = engineCards.find((x) => x.name === p15.engine[0]);
          if (c && !playable1.some((x) => x.engine[0] === c.name)) htTargets.push({ label: `${c.name} + Spell`, cards: [c, spellDiscardFodder] });
        }
      }
      const top2Ht = Object.values(report.twoCard).sort((a, b) => b.bestInt - a.bestInt || b.bestScore - a.bestScore).slice(0, LIMIT > 0 ? LIMIT : HT_TOP);
      for (const t2 of top2Ht) {
        const cA = engineCards.find((x) => x.name === t2.engine[0]);
        const cB = engineCards.find((x) => x.name === t2.engine[1]);
        if (cA && cB) htTargets.push({ label: t2.key, cards: [cA, cB] });
      }

      const htScenarios = [
        // All popular single handtraps (Fuwalos is already covered in Phase 3)
        { name: "ash",            specs: [{ ht: "ash", step: 0 }] },
        { name: "imperm",         specs: [{ ht: "imperm", step: 0 }] },
        { name: "droll",          specs: [{ ht: "droll", step: 0 }] },
        { name: "nibiru",         specs: [{ ht: "nibiru", step: 0 }] },
        { name: "ogre",           specs: [{ ht: "ogre", step: 0 }] },
        { name: "maxx_c",         specs: [{ ht: "maxx_c", step: 0 }] },
        { name: "purulia",        specs: [{ ht: "purulia", step: 0 }] },
        // Most common Master Duel 2-Handtrap combinations
        { name: "ash+imperm",     specs: [{ ht: "ash", step: 0 }, { ht: "imperm", step: 0 }] },
        { name: "ash+droll",      specs: [{ ht: "ash", step: 0 }, { ht: "droll", step: 0 }] },
        { name: "ash+nibiru",     specs: [{ ht: "ash", step: 0 }, { ht: "nibiru", step: 0 }] },
        { name: "imperm+nibiru",  specs: [{ ht: "imperm", step: 0 }, { ht: "nibiru", step: 0 }] },
        { name: "imperm+droll",   specs: [{ ht: "imperm", step: 0 }, { ht: "droll", step: 0 }] },
        { name: "fuwalos+ash",    specs: [{ ht: "fuwalos", step: 0 }, { ht: "ash", step: 0 }] },
        { name: "fuwalos+imperm", specs: [{ ht: "fuwalos", step: 0 }, { ht: "imperm", step: 0 }] },
        { name: "maxx_c+ash",     specs: [{ ht: "maxx_c", step: 0 }, { ht: "ash", step: 0 }] },
      ];

      const finalHtTargets = LIMIT > 0 ? htTargets.slice(0, LIMIT) : htTargets;
      const finalScenarios = LIMIT > 0 ? htScenarios.slice(0, 3) : htScenarios;
      let idx = 0, total = finalHtTargets.length * finalScenarios.length;
      for (const tgt of finalHtTargets) {
        for (const sc of finalScenarios) {
          idx++;
          const key = `${tgt.label} @ ${sc.name}`;
          if (report.htPivots[key]) continue;
          const { ids } = padHandTo5(tgt.cards);
          const snap = await daemon.solveHand(ids, sc.specs, HT_MS);
          const res = summarizeSnap(key, tgt.cards.map((c) => c.name === spellDiscardFodder?.name ? "Any Spell" : c.name), snap, sc.name.includes("fuwalos") || sc.name.includes("maxx_c") || sc.name.includes("purulia"), ids);
          res.ht = sc.name;
          report.htPivots[key] = res;
          saveReport();
          console.log(`  [${idx}/${total}] [${sc.name.toUpperCase()}] ${tgt.label} => ${res.bestInt} INT (oppD=${res.oppDraws}, +${res.draws}d) | ${res.firstAction}`);
        }
      }
    }

    console.log(`\nDONE! Full report saved to:\n  JSON: ${jsonOutPath}\n  MD:   ${mdOutPath}`);
  } finally {
    daemon.close();
    activeDaemon = null;
    if (process.stdin.isTTY) {
      try { process.stdin.setRawMode(false); process.stdin.pause(); } catch {}
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
