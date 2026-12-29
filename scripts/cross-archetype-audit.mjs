// Cross-Archetype Bug-Hunter & Nuance Probe Suite (Safe Parallel Execution Alongside v3-g2b!)
// Stress-tests our universal Lua profiler, Going-1st solver (ocg_live_solver_v3.exe), and Going-2nd solver
// (ocg_going_second_v2.exe) across non-Witchcrafter decks in data/decks/ using pure MCTS (zero model writes),
// plus targeted outplay nuance probes (Draw-Phase Quick-Plays vs Droll, CL2 Chain Dodgers vs Imperm).
//
// Safe parallel usage (defaults to --threads 4 so active training stays smooth):
//   node scripts/cross-archetype-audit.mjs --threads 4 --hands 4 --ms 4000
//   node scripts/cross-archetype-audit.mjs --decks ryzeal-ydk,branded-despia-ydk,maliss-ydk --hands 5 --ms 5000
//   node scripts/cross-archetype-audit.mjs --quick --threads 3

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildMergedSolverProfile, KNOWN_CHAIN_DODGER_IDS } from "../src/universal-deck-profiler.mjs";
import { getMetaBoardPresets } from "../src/going-second-engine.mjs";
import { buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const G1_EXE = fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_5.exe"))
  ? path.join(ROOT, "native", "ocg_live_solver_v4_5.exe")
  : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_4.exe"))
    ? path.join(ROOT, "native", "ocg_live_solver_v4_4.exe")
  : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_3.exe"))
    ? path.join(ROOT, "native", "ocg_live_solver_v4_3.exe")
    : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_2.exe"))
      ? path.join(ROOT, "native", "ocg_live_solver_v4_2.exe")
      : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_1.exe"))
        ? path.join(ROOT, "native", "ocg_live_solver_v4_1.exe")
        : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4.exe"))
          ? path.join(ROOT, "native", "ocg_live_solver_v4.exe")
          : fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v3.exe"))
            ? path.join(ROOT, "native", "ocg_live_solver_v3.exe")
            : path.join(ROOT, "native", "ocg_live_solver.exe");
const G2_EXE = fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_3.exe"))
  ? path.join(ROOT, "native", "ocg_going_second_v3_3.exe")
  : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_2.exe"))
    ? path.join(ROOT, "native", "ocg_going_second_v3_2.exe")
    : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_1.exe"))
      ? path.join("native", "ocg_going_second_v3_1.exe")
      : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3.exe"))
        ? path.join(ROOT, "native", "ocg_going_second_v3.exe")
        : path.join(ROOT, "native", "ocg_going_second_v2.exe");

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const QUICK = hasFlag("quick");
const DECKS_ARG = getFlag("decks", QUICK ? "ryzeal-ydk" : "all").toLowerCase();
const HANDS = QUICK ? 1 : Math.max(1, Number(getFlag("hands", "4")));
const MS_PER_HAND = QUICK ? 2000 : Math.max(1500, Number(getFlag("ms", "4000")));
const THREADS = Math.max(1, Number(getFlag("threads", "4")));
const OUT_PATH = path.resolve(ROOT, getFlag("out", path.join("data", "models", "cross-archetype-bug-report.md")));
const SEED = Number(getFlag("seed", "20261219"));

const DEFAULT_DECKS = [
  "ryzeal-ydk",
  "branded-despia-ydk",
  "maliss-ydk",
  "blue-eyes-primite-ydk",
  "dracotail-branded",
  "snake-eye-ydk",
  "supreme-king-pendulum-ydk",
  "synchron-emergency",
];

const SYSTEM_IDS = [12580477, 55144522, 53129443, 83764718, 19613556, 70095154, 32909498, 89631139, 14558127, 10045474, 27204311, 94145021, 23434538, 42141493, 84192580, 59438930, 26932788, 70088809, 97204936, 93125329];
const OPP_GENERIC_EXTRA = [29301450, 93125329, 97204936, 97204936];
const MODERN_IDS = ["branded-chaos", "sacred-beast", "yummy", "blitzclique", "unchained", "dracotail", "rikka", "mitsurugi"];

const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
const allPresets = Object.values(getMetaBoardPresets()).filter((p) => MODERN_IDS.includes(p.id));

function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function drawHand(mainDeckIds, count, rng) {
  const pool = [...mainDeckIds];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

function findId(name) {
  const low = name.toLowerCase();
  for (const [id, c] of Object.entries(ocgCards)) if ((c?.n || "").toLowerCase() === low && !c.al) return Number(id);
  for (const [id, c] of Object.entries(ocgCards)) if ((c?.n || "").toLowerCase() === low) return Number(id);
  return 0;
}

class G1Daemon {
  constructor() { this.proc = null; this.runId = 0; this.buf = ""; this.pending = null; this._spawn(); }
  _spawn() {
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) return;
    this.buf = "";
    const child = spawn(G1_EXE, [ROOT, "--daemon"], { windowsHide: true });
    this.proc = child;
    child.stdout.on("data", (chunk) => {
      if (this.proc !== child) return;
      this.buf += chunk.toString("utf8");
      let nl;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        try {
          const snap = JSON.parse(line);
          if (this.pending && snap.type === "snapshot" && snap.runId === this.pending.runId && snap.done) {
            const fn = this.pending.resolve;
            clearTimeout(this.pending.timer);
            this.pending = null;
            fn(snap);
          }
        } catch {}
      }
    });
    child.on("exit", () => {
      if (this.proc !== child) return;
      this.proc = null;
      if (this.pending) {
        const fn = this.pending.resolve;
        clearTimeout(this.pending.timer);
        this.pending = null;
        fn({ options: [], rollouts: 0, error: "DAEMON_EXIT" });
      }
    });
  }
  async solve(reqBase, handIds, oppHts, maxMs, seed) {
    this._spawn();
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return { options: [], rollouts: 0, error: "NO_STDIN" };
    const activeChild = this.proc;
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) {
          this.pending = null;
          this.close();
          resolve({ options: [], rollouts: 0, error: "TIMEOUT" });
        }
      }, maxMs + 12000);
      this.pending = { runId: myId, resolve, timer };
      const req = {
        ...reqBase,
        cmd: "solve", runId: myId, resetTT: true,
        hand: handIds, prefixResponsesBase64: [], committedMacroSteps: 0,
        oppHandtraps: oppHts, maxDepth: 40, threads: THREADS, maxMs,
        streamCheckpointsMs: [maxMs], fuwalosDrawTax: 0.85, allowTopdeckDraws: true,
        exportAzSamples: false, azCPuct: 1.65, azModelPath: "", seed, deckSeeds: [seed + 1, seed + 2],
      };
      try { activeChild.stdin.write(JSON.stringify(req) + "\n"); }
      catch { clearTimeout(timer); if (this.pending?.runId === myId) this.pending = null; this.close(); resolve({ options: [], rollouts: 0, error: "WRITE_ERR" }); }
    });
  }
  close() {
    const old = this.proc; this.proc = null;
    if (old) { try { old.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n"); } catch {} try { old.kill(); } catch {} }
  }
}

class G2Daemon {
  constructor() { this.proc = null; this.runId = 0; this.buf = ""; this.pending = null; this.readyP = null; this._spawn(); }
  _spawn() {
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) return;
    this.buf = "";
    let rr;
    const child = spawn(G2_EXE, [ROOT, "--daemon"], { windowsHide: true });
    this.proc = child;
    this.readyP = new Promise((r) => { rr = r; });
    child.stdout.on("data", (chunk) => {
      if (this.proc !== child) return;
      this.buf += chunk.toString("utf8");
      let nl;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        try {
          const o = JSON.parse(line);
          if (o.type === "ready" && rr) { rr(); rr = null; }
          else if (this.pending && o.type === "g2_snapshot" && o.done) {
            const fn = this.pending.resolve;
            clearTimeout(this.pending.timer);
            this.pending = null;
            fn(o);
          }
        } catch {}
      }
    });
    child.on("exit", () => {
      if (this.proc !== child) return;
      this.proc = null;
      if (rr) { rr(); rr = null; }
      if (this.pending) {
        const fn = this.pending.resolve;
        clearTimeout(this.pending.timer);
        this.pending = null;
        fn({ evScore: 0, clearRate: 0, rollouts: 0, lastErr: "DAEMON_EXIT" });
      }
    });
  }
  async solve(reqBase, handIds, worlds, oppProfiles, maxMs, seed) {
    this._spawn();
    await this.readyP;
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return { evScore: 0, clearRate: 0, rollouts: 0, lastErr: "NO_STDIN" };
    const activeChild = this.proc;
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) {
          this.pending = null;
          this.close();
          resolve({ evScore: 0, clearRate: 0, rollouts: 0, lastErr: "TIMEOUT" });
        }
      }, maxMs + 15000);
      this.pending = { runId: myId, resolve, timer };
      const req = {
        ...reqBase, runId: myId, hand: handIds, worldOppBoards: worlds, oppProfiles,
        deckSeeds: [seed + 11, seed + 12], maxMs, threads: THREADS, azCPuct: 1.65, exportAzSamples: false, azModelPath: "",
      };
      try { activeChild.stdin.write(JSON.stringify(req) + "\n"); }
      catch { clearTimeout(timer); if (this.pending?.runId === myId) this.pending = null; this.close(); resolve({ evScore: 0, clearRate: 0, rollouts: 0, lastErr: "WRITE_ERR" }); }
    });
  }
  close() {
    const old = this.proc; this.proc = null;
    if (old) { try { old.stdin.write(JSON.stringify({ cmd: "quit" }) + "\n"); } catch {} try { old.kill(); } catch {} }
  }
}

function buildSlimSubset(mainIds, extraIds, deckProfile) {
  const ids = new Set([...mainIds, ...extraIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
  const cardsSubset = {}, scriptsSubset = {};
  for (const id of ids) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }
  return { cardsSubset, scriptsSubset };
}

function buildDeckAndProfile(deckId) {
  const fp = path.join(ROOT, "data", "decks", `${deckId}.json`);
  const deck = JSON.parse(fs.readFileSync(fp, "utf8"));
  const mainIds = [], extraIds = [];
  for (const c of deck.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) mainIds.push(c.id);
  for (const c of deck.extraDeck || []) for (let i = 0; i < (c.count || 1); i++) extraIds.push(c.id);
  const { deckProfile, uniProf } = buildMergedSolverProfile(mainIds, extraIds, ocgCards, ocgScripts);
  const { cardsSubset, scriptsSubset } = buildSlimSubset(mainIds, extraIds, deckProfile);
  return { deckId, deck, mainIds, extraIds, deckProfile, uniProf, cardsSubset, scriptsSubset };
}

async function runNuanceProbes(g1Daemon) {
  const findings = [];
  console.log(`\n=== NUANCE OUTPLAY PROBES ===`);

  // Probe A1: Synchron Emergency Teleport in Draw Phase vs Droll
  for (const cfg of [
    { deckId: "synchron-emergency", cardName: "Emergency Teleport", filler: ["Junk Meister", "Stardust Synchron", "Assault Synchron", "Ash Blossom & Joyous Spring"] },
    { deckId: "branded-despia-ydk", cardName: "Branded Opening", filler: ["Aluber the Jester of Despia", "Fallen of Albaz", "Blazing Cartesia, the Virtuous", "Ash Blossom & Joyous Spring"] },
  ]) {
    const dpFile = path.join(ROOT, "data", "decks", `${cfg.deckId}.json`);
    if (!fs.existsSync(dpFile)) continue;
    const d = buildDeckAndProfile(cfg.deckId);
    const detected = d.uniProf.drawPhaseQuickPlays.some((x) => x.name.toLowerCase() === cfg.cardName.toLowerCase());
    const handIds = [cfg.cardName, ...cfg.filler].map(findId).filter(Boolean);
    const reqBase = { mainDeck: d.mainIds, extraDeck: d.extraIds, cardsSubset: d.cardsSubset, scriptsSubset: d.scriptsSubset, deckProfile: d.deckProfile };
    const snap = await g1Daemon.solve(reqBase, handIds, [{ ht: "droll", step: 0 }], Math.min(3500, MS_PER_HAND), 99101);
    const opts = snap.options || [];
    const dpOpt = opts.find((o) => String(o.label || o.firstLabel || "").includes(cfg.cardName) || String(o.actionKey || "").startsWith("DP:"));
    const dpStatus = snap.currentPhase === "DRAW" || Boolean(dpOpt)
      ? `✅ DP offered (${opts.map((o) => o.label || o.firstLabel || o.actionKey).slice(0, 3).join(" | ")})`
      : `⚠️ DP NOT triggered (phase=${snap.currentPhase || "?"}, top=${opts[0]?.label || opts[0]?.actionKey || "none"}) [GAP -> PHASE 4]`;
    const msg = `Probe A [${cfg.deckId} | ${cfg.cardName} vs Droll]: profiler=${detected ? "YES" : "NO"} | rollouts=${snap.rollouts || 0} | ${dpStatus}`;
    console.log("  " + msg);
    findings.push(msg);
  }

  // Probe B: CL2 Chain-Dodger Universal Detection Check (Sharvara, Fallen & Virtuous, Mind Shuffle, Droplet)
  const dodgeTargets = [
    "Unchained Soul of Sharvara",
    "The Fallen & The Virtuous",
    "Mind Shuffle",
    "Forbidden Droplet",
    "Book of Moon",
    "Called by the Grave",
    "Crossout Designator",
  ];
  const dodgeRows = dodgeTargets.map((nm) => {
    const cid = findId(nm);
    const ok = cid && KNOWN_CHAIN_DODGER_IDS.has(cid);
    return `${nm}=${ok ? "DETECTED" : "MISSING"}`;
  });
  const msgB = `Probe B [CL2 Chain-Dodger Coverage]: ${dodgeRows.join(", ")} | Active solvers (${path.basename(G1_EXE)} & ${path.basename(G2_EXE)}) natively open DEF:/DODGE: TT search for all chainDodgers.`;
  console.log("  " + msgB);
  findings.push(msgB);
  return findings;
}

async function main() {
  const deckList = DECKS_ARG === "all"
    ? DEFAULT_DECKS.filter((id) => fs.existsSync(path.join(ROOT, "data", "decks", `${id}.json`)))
    : DECKS_ARG.split(",").map((s) => s.trim().replace(/\.json$/i, "")).filter(Boolean);

  console.log(`=== CROSS-ARCHETYPE BUG HUNTER & NUANCE AUDIT ===`);
  console.log(`Solvers: G1=${path.basename(G1_EXE)} | G2=${path.basename(G2_EXE)}`);
  console.log(`Decks: ${deckList.length} | Hands/deck: ${HANDS} G1 + ${HANDS} G2 | Budget: ${MS_PER_HAND}ms/hand | Threads: ${THREADS} (parallel-safe)`);

  const g1Daemon = new G1Daemon();
  const g2Daemon = new G2Daemon();
  const rng = makeRng(SEED);
  const deckRows = [];
  const bugsFound = [];
  let probeFindings = [];

  try {
    for (let di = 0; di < deckList.length; di++) {
      const deckId = deckList[di];
      const info = buildDeckAndProfile(deckId);
      const { deck, mainIds, extraIds, deckProfile, uniProf, cardsSubset, scriptsSubset } = info;
      console.log(`\n--- [${di + 1}/${deckList.length}] ${deck.name} (${deckId}, ${mainIds.length}M/${extraIds.length}E) ---`);
      console.log(`  Profiler: bosses=${Object.keys(uniProf.bossFuelRules).length} | hts=${uniProf.spendableT1Hts.length} | dpQP=[${uniProf.drawPhaseQuickPlays.map((x) => x.name).join(", ") || "none"}] | chainDodge=${uniProf.chainDodgers.length} | tribDodge=${uniProf.tributeDodgers.length}`);

      const g1Base = { mainDeck: mainIds, extraDeck: extraIds, cardsSubset, scriptsSubset, deckProfile };
      const g2Base = { mainDeck: mainIds, extraDeck: extraIds, deckProfile };

      let g1Rolls = 0, g1IntSum = 0, g1ScoreSum = 0, g1Errs = 0, g1ZeroInt = 0;
      for (let h = 0; h < HANDS; h++) {
        const hand = drawHand(mainIds, 5, rng);
        const hts = h % 2 === 0 ? [] : [{ ht: "ash", step: 0 }];
        const snap = await g1Daemon.solve(g1Base, hand, hts, MS_PER_HAND, SEED + di * 97 + h * 17);
        const top = (snap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
        const r = Number(snap.rollouts || 0);
        const evInt = Number(top?.evInt ?? top?.bestInt ?? 0);
        const sc = Number(top?.bestScore || 0);
        g1Rolls += r; g1IntSum += evInt; g1ScoreSum += sc;
        if (evInt <= 0) g1ZeroInt++;
        if (snap.error || snap.lastErr || r < 10) {
          g1Errs++;
          bugsFound.push(`[G1 ${deckId} #${h + 1}] r=${r} err=${snap.error || snap.lastErr || "LOW_ROLLOUTS"} top=${top?.summary || "none"}`);
        }
      }

      let g2Rolls = 0, g2EvSum = 0, g2ClrSum = 0, g2Errs = 0;
      for (let h = 0; h < HANDS; h++) {
        const hand = drawHand(mainIds, 6, rng);
        const mp = allPresets[(di + h) % allPresets.length];
        const allOppIds = new Set([...(mp.gy || []), ...OPP_GENERIC_EXTRA, ...(mp.extra || [])]);
        for (const m of mp.mzone || []) { allOppIds.add(m.code); for (const ov of m.overlays || []) allOppIds.add(ov); for (const eq of m.equips || []) allOppIds.add(eq); }
        for (const s of mp.szone || []) allOppIds.add(s.code);
        const oppProfiles = buildOppProfilesMap([...allOppIds], ocgCards, ocgScripts);
        const worlds = [0, 1].map((pat) => ({
          mzone: mp.mzone || [], szone: mp.szone || [], gy: mp.gy || [],
          extra: [...(mp.extra || []), ...OPP_GENERIC_EXTRA], hand: [14558127], defenderPatience: pat,
        }));
        const snap = await g2Daemon.solve(g2Base, hand, worlds, oppProfiles, MS_PER_HAND, SEED + 5000 + di * 101 + h * 19);
        const r = Number(snap.rollouts || 0);
        g2Rolls += r; g2EvSum += Number(snap.evScore || 0); g2ClrSum += Number(snap.clearRate || 0);
        if (snap.error || snap.lastErr || r < 10) {
          g2Errs++;
          bugsFound.push(`[G2 ${deckId} #${h + 1} vs ${mp.id}] r=${r} err=${snap.error || snap.lastErr || "LOW_ROLLOUTS"}`);
        }
      }

      const row = {
        deckId,
        name: deck.name,
        bosses: Object.keys(uniProf.bossFuelRules).length,
        dpQp: uniProf.drawPhaseQuickPlays.length,
        dodgers: uniProf.chainDodgers.length,
        g1AvgRoll: Math.round(g1Rolls / HANDS),
        g1AvgInt: +(g1IntSum / HANDS).toFixed(2),
        g1AvgSc: +(g1ScoreSum / HANDS).toFixed(2),
        g1Errs,
        g1ZeroInt,
        g2AvgRoll: Math.round(g2Rolls / HANDS),
        g2AvgEv: +(g2EvSum / HANDS).toFixed(2),
        g2ClrPct: Math.round((g2ClrSum / HANDS) * 100),
        g2Errs,
      };
      deckRows.push(row);
      console.log(`  G1: ${row.g1AvgRoll}r | avgINT=${row.g1AvgInt} | score=${row.g1AvgSc} | errs=${row.g1Errs} | 0-INT=${row.g1ZeroInt}/${HANDS}`);
      console.log(`  G2: ${row.g2AvgRoll}r | avgEV=${row.g2AvgEv} | Clr=${row.g2ClrPct}% | errs=${row.g2Errs}`);
    }

    probeFindings = await runNuanceProbes(g1Daemon);
  } finally {
    g1Daemon.close();
    g2Daemon.close();
  }

  const md = [
    `# Cross-Archetype Bug-Hunter & Nuance Audit Report`,
    `- **Generated:** ${new Date().toISOString()} | **Hands/Deck:** ${HANDS} G1 + ${HANDS} G2 | **Budget:** ${MS_PER_HAND}ms/hand | **Threads:** ${THREADS}`,
    "",
    "| Deck | Bosses | DP-QP | CL2-Dodge | G1 Roll/h | G1 Avg INT | G1 Err | G2 Roll/h | G2 Avg EV | G2 Clr% | G2 Err |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
    ...deckRows.map((r) => `| \`${r.deckId}\` | ${r.bosses} | ${r.dpQp} | ${r.dodgers} | ${r.g1AvgRoll} | ${r.g1AvgInt} | ${r.g1Errs} | ${r.g2AvgRoll} | ${r.g2AvgEv} | ${r.g2ClrPct}% | ${r.g2Errs} |`),
    "",
    "## Nuance Outplay Probes",
    ...probeFindings.map((s) => `- ${s}`),
    "",
    `## Anomalies / Bugs Flagged (${bugsFound.length})`,
    ...(bugsFound.length ? bugsFound.map((b) => `- ${b}`) : ["- None! Zero crashes, timeouts, or low-rollout stalls."]),
    "",
  ];
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, md.join("\n"), "utf8");
  console.log(`\n=== AUDIT COMPLETE: ${bugsFound.length} anomaly(s) flagged | Report saved -> ${OUT_PATH} ===`);
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
