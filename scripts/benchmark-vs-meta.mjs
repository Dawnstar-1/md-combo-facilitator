// Witchcrafter-Zero Phase 1: Fair Head-to-Head Meta Benchmark Arena
// Evaluates ANY list of decks on IDENTICAL CRN hand/world seeds with 100% Fair Uniform MCTS (no deck-specific neural bias):
//   - G1 Pure (uncontested max ceiling + FTK% + maxBurn)
//   - G1 Blind 4-World Meta Handtraps (EV + FTK% + maxBurn + bricks)
//   - G2 vs Dec 2026 Modern Meta Endboards w/ realistic Turn-1 HT trades (optional; skip with --g1-only)
//
// Usage:
//   node scripts/benchmark-vs-meta.mjs --decks meta-dc-dec2026-synchron-ftk --g1-only --hands 6 --ms 10000 --threads 6 --out data/models/meta-benchmark-synchron-ftk.md
//   node scripts/benchmark-vs-meta.mjs --decks unchained-brew-v3-optimized-v5,meta-dc-dec2026-unchained-fiendsmith,meta-mdm-dec2026-unchained-pure-impulse --hands 8 --ms 4500 --threads 6 --out data/models/meta-benchmark-unchained.md

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getMetaBoardPresets } from "../src/going-second-engine.mjs";
import { buildMergedSolverProfile, T1_SPENDABLE_HT_IDS, T1_DRAW_HT_IDS } from "../src/universal-deck-profiler.mjs";
import { buildUniversalOpponentPool, buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";
import { loadBanlist, validateDeckLegality } from "../src/md-banlist.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const G1_EXE = fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v4_5.exe"))
  ? path.join(ROOT, "native", "ocg_live_solver_v4_5.exe")
  : path.join(ROOT, "native", "ocg_live_solver_v4_4.exe");
const G2_EXE = fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_3.exe"))
  ? path.join(ROOT, "native", "ocg_going_second_v3_3.exe")
  : path.join(ROOT, "native", "ocg_going_second_v3_2.exe");

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const DECK_LIST = getFlag("decks", "").split(",").map((s) => s.trim()).filter(Boolean);
const HANDS = Math.max(2, Number(getFlag("hands", "8")));
const MS_PER_HAND = Math.max(1500, Number(getFlag("ms", "5000")));
const THREADS = Math.max(1, Math.min(12, Number(getFlag("threads", "6"))));
const SEED = Number(getFlag("seed", "9102026"));
const G1_ONLY = hasFlag("g1-only");
const OUT_PATH = getFlag("out", path.join("data", "models", "meta-benchmark-report.md"));

if (DECK_LIST.length === 0) {
  console.error("Usage: node scripts/benchmark-vs-meta.mjs --decks d1,d2 [--hands 8] [--ms 5000] [--threads 6] [--g1-only] [--out path.md]");
  process.exit(1);
}

const ocgCardsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8"));
const ocgCards = ocgCardsRaw.cards || ocgCardsRaw;
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8"));
const activeBanlist = loadBanlist({ ocgCards });

const SYSTEM_IDS = [
  14558127, 23434538, 10045474, 42141493, 94145021, 97268402,
  59438930, 84192580, 27204311, 73642296, 65681983, 24299458,
  25311006, 84121302, 54693926, 29301450, 40366667, 38814750, 49036338,
];

const G1_BLIND_MIXES = [
  [[14558127], [10045474], [42141493], [94145021]],
  [[14558127], [14558127, 10045474], [97268402], [42141493]],
  [[59438930], [10045474], [23434538], [14558127]],
  [[94145021], [14558127], [42141493, 10045474], [59438930]],
];

function mulberry32(a) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawShuffled(deckIds, count, seed) {
  const rng = mulberry32(seed);
  const pool = [...deckIds];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return { hand: pool.slice(0, count), rest: pool.slice(count) };
}

function expandDeckIds(deckObj) {
  const mainDeckIds = [], extraDeckIds = [];
  for (const c of deckObj.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) mainDeckIds.push(Number(c.id));
  for (const c of deckObj.extraDeck || []) for (let i = 0; i < (c.count || 1); i++) extraDeckIds.push(Number(c.id));
  return { mainDeckIds, extraDeckIds };
}

function buildSlimSubset(mainDeckIds, extraDeckIds, deckProfile) {
  const allIds = new Set([...mainDeckIds, ...extraDeckIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
  const cardsSubset = {}, scriptsSubset = {};
  for (const id of allIds) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }
  return { cardsSubset, scriptsSubset };
}

function simulateT1HtTrade(mainDeckIds, hSeed) {
  const { hand, rest } = drawShuffled(mainDeckIds, 6, hSeed);
  const rng = mulberry32(hSeed ^ 0x5f3759df);
  const avail = [...hand];
  let htSpent = 0, oppHtStripped = 0;
  const spentHtIds = [];
  const drawIdx = avail.findIndex((id) => T1_DRAW_HT_IDS.has(id) || id === 23434538);
  if (drawIdx >= 0 && rng() < 0.85) {
    const id = avail.splice(drawIdx, 1)[0];
    spentHtIds.push(id);
    if (id === 23434538) {
      if (rng() < 0.55) { htSpent += 2; }
      else { oppHtStripped += 1; }
    } else {
      htSpent += rng() < 0.65 ? 1 : 0;
    }
  }
  const spendIdx = avail.findIndex((id) => T1_SPENDABLE_HT_IDS.has(id) && !T1_DRAW_HT_IDS.has(id));
  if (spendIdx >= 0 && rng() < 0.80) {
    const id = avail.splice(spendIdx, 1)[0];
    spentHtIds.push(id);
    htSpent += 1;
  }
  // Keep 6-card going-2nd opening hand minus spent T1 HTs (draw 6th card on turn 2)
  const finalHand = avail.slice(0, 6);
  while (finalHand.length < 4 && rest.length > 0) finalHand.push(rest.shift());
  return { hand: finalHand, htSpent, spentHtIds, oppHtStripped };
}

const POOL_PATH = path.join(ROOT, "data", "universal-opponent-pool.json");
const oppPool = fs.existsSync(POOL_PATH)
  ? JSON.parse(fs.readFileSync(POOL_PATH, "utf8"))
  : buildUniversalOpponentPool(ocgCards, ocgScripts);
const ALL_PRESETS = Object.values(getMetaBoardPresets());
const MODERN_META_IDS = ["branded-chaos", "sacred-beast", "yummy", "blitzclique", "unchained", "dracotail", "rikka", "mitsurugi"];
const MODERN_PRESETS = ALL_PRESETS.filter((p) => MODERN_META_IDS.includes(p.id));
const GENERIC_SPELL_FUEL = 70368879;
const UNKNOWN_HT_POOL = [14558127, 97268402, 94145021, 59438930, 27204311, 23434538, 70088809, 70368879];
const OPP_GENERIC_EXTRA = [29301450, 93125329, 97204936, 97204936, 97204936, 97204936];

function buildScenarioForSlot(slotIdx, htSpent, oppHtStripped = 0) {
  const rng = mulberry32(SEED + 70000 + slotIdx * 997);
  const buckets = oppPool.trainBuckets || {};
  const mp = (MODERN_PRESETS.length > 0 ? MODERN_PRESETS : ALL_PRESETS)[slotIdx % (MODERN_PRESETS.length || ALL_PRESETS.length)];
  let mzone = [], szone = [], gy = [], extra = [...OPP_GENERIC_EXTRA], needsFuel = 0;
  let crippledByOneHt = false;
  if (htSpent >= 2) {
    const bkts = ["mon_neg", "target_rem", "st_neg"];
    const arr = buckets[bkts[slotIdx % bkts.length]] || [];
    const pick = arr[Math.floor(rng() * arr.length)];
    if (pick && rng() < 0.60) mzone.push({ code: pick.id, def: false, overlays: [] });
  } else if (htSpent === 1) {
    if (rng() < 0.25) {
      crippledByOneHt = true;
      const bkts = ["mon_neg", "target_rem", "st_neg"];
      const arr = buckets[bkts[slotIdx % bkts.length]] || [];
      const pick = arr[Math.floor(rng() * arr.length)];
      if (pick && rng() < 0.55) mzone.push({ code: pick.id, def: false, overlays: [] });
    } else {
      const fullM = mp.mzone || [];
      if (fullM.length > 0) {
        const m = fullM[Math.floor(rng() * fullM.length)];
        mzone.push({ code: m.code, def: !!m.def, overlays: [...(m.overlays || [])], equips: [...(m.equips || [])], atkOverride: m.atkOverride || 0 });
      }
      szone = rng() < 0.55 ? (mp.szone || []).slice(0, 1).map((s) => ({ code: s.code, faceDown: !!s.faceDown })) : [];
      gy = rng() < 0.50 ? (mp.gy || []).slice(0, 1) : [];
      extra = [...(mp.extra || []), ...OPP_GENERIC_EXTRA];
      needsFuel = 1;
    }
  } else {
    mzone = (mp.mzone || []).map((m) => ({ code: m.code, def: !!m.def, overlays: [...(m.overlays || [])], equips: [...(m.equips || [])], atkOverride: m.atkOverride || 0 }));
    szone = (mp.szone || []).map((s) => ({ code: s.code, faceDown: !!s.faceDown }));
    gy = [...(mp.gy || [])];
    extra = [...(mp.extra || []), ...OPP_GENERIC_EXTRA];
    needsFuel = 1;
  }
  const allOppIds = new Set([...gy, ...extra]);
  for (const m of mzone) { allOppIds.add(m.code); for (const ov of m.overlays || []) allOppIds.add(ov); for (const eq of m.equips || []) allOppIds.add(eq); }
  for (const s of szone) allOppIds.add(s.code);
  const worlds = [0, 1, 2, 3].map((pat) => {
    const wHand = needsFuel > 0 ? [GENERIC_SPELL_FUEL] : [];
    const htTarget = (htSpent >= 2 || crippledByOneHt || oppHtStripped > 0) ? 0 : (htSpent === 1 ? (rng() < 0.50 ? 1 : 0) : 1);
    while (wHand.length < Math.max(needsFuel, htTarget)) {
      const ht = UNKNOWN_HT_POOL[Math.floor(rng() * UNKNOWN_HT_POOL.length)];
      wHand.push(ht); allOppIds.add(ht);
    }
    return { mzone, szone, gy, extra, hand: wHand, defenderPatience: pat };
  });
  return { label: mp.id, worldOppBoards: worlds, oppProfiles: buildOppProfilesMap([...allOppIds], ocgCards, ocgScripts) };
}

class G1Daemon {
  constructor() {
    this.proc = null; this.runId = 0; this.buf = ""; this.pending = null;
    this._spawn();
  }
  _spawn() {
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) return;
    this.buf = "";
    const child = spawn(G1_EXE, [ROOT, "--daemon"], { windowsHide: true });
    this.proc = child;
    child.stdout.on("data", (chunk) => {
      if (this.proc !== child) return;
      this.buf += chunk.toString("utf8");
      const lines = this.buf.split(/\r?\n/);
      this.buf = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("{")) continue;
        let obj; try { obj = JSON.parse(line); } catch { continue; }
        if (obj.type === "snapshot" && obj.done && this.pending && obj.runId === this.pending.runId) {
          const p = this.pending; this.pending = null; clearTimeout(p.timer); p.resolve(obj);
        }
      }
    });
    child.on("close", () => {
      if (this.proc === child) {
        this.proc = null;
        if (this.pending) { const p = this.pending; this.pending = null; clearTimeout(p.timer); p.resolve({ options: [] }); }
      }
    });
  }
  solveHand(reqBase, hand, worldHts, ms, handSeed, deckSeeds) {
    this._spawn();
    const runId = ++this.runId;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === runId) {
          this.pending = null;
          try { this.proc?.kill(); } catch {}
          this.proc = null;
          resolve({ options: [], timedOut: true });
        }
      }, Math.max(40000, ms * 5 + 15000));
      this.pending = { runId, resolve, timer };
      const req = {
        ...reqBase,
        runId,
        hand,
        worldHts,
        maxMs: ms,
        threads: THREADS,
        handSeed,
        deckSeeds,
        exportAzSamples: false,
        azModelPath: "",
      };
      this.proc.stdin.write(JSON.stringify(req) + "\n");
    });
  }
  close() { try { this.proc?.kill(); } catch {} this.proc = null; }
}

class G2Daemon {
  constructor() {
    this.proc = null; this.runId = 0; this.buf = ""; this.pending = null; this.readyPromise = null;
    this._spawn();
  }
  _spawn() {
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) return;
    this.buf = "";
    let resolveReady;
    const child = spawn(G2_EXE, [ROOT, "--daemon"], { windowsHide: true });
    this.proc = child;
    this.readyPromise = new Promise((r) => { resolveReady = r; });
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
          if (o.type === "ready" && resolveReady) { resolveReady(); resolveReady = null; }
          else if (this.pending && o.type === "g2_snapshot" && o.done) {
            const res = this.pending.resolve;
            clearTimeout(this.pending.timer);
            this.pending = null;
            res(o);
          }
        } catch {}
      }
    });
    child.on("exit", () => {
      if (this.proc !== child) return;
      this.proc = null;
      if (resolveReady) { resolveReady(); resolveReady = null; }
      if (this.pending) {
        const res = this.pending.resolve;
        clearTimeout(this.pending.timer);
        this.pending = null;
        res({ evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0 });
      }
    });
  }
  async solve(reqBase, hand, scenario, ms, deckSeeds, seed) {
    this._spawn();
    await this.readyPromise;
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      return { evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0 };
    }
    const activeChild = this.proc;
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) {
          this.pending = null;
          this.close();
          resolve({ evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0, timedOut: true });
        }
      }, ms + 15000);
      this.pending = { runId: myId, resolve, timer };
      const req = {
        ...reqBase,
        runId: myId,
        hand,
        worldOppBoards: scenario.worldOppBoards,
        oppProfiles: scenario.oppProfiles,
        deckSeeds,
        maxMs: ms,
        threads: THREADS,
        azCPuct: 1.65,
        exportAzSamples: false,
        azModelPath: "",
        ...(seed ? { seed } : {}),
      };
      try { activeChild.stdin.write(JSON.stringify(req) + "\n"); }
      catch {
        clearTimeout(timer);
        if (this.pending && this.pending.runId === myId) this.pending = null;
        this.close();
        resolve({ evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0 });
      }
    });
  }
  close() {
    const old = this.proc;
    this.proc = null;
    if (old) {
      try { old.stdin.write(JSON.stringify({ cmd: "quit" }) + "\n"); } catch {}
      try { old.kill(); } catch {}
    }
  }
}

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

function meanAndSe(arr) {
  if (arr.length === 0) return { mean: 0, se: 0 };
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  if (arr.length < 2) return { mean, se: 0 };
  const v = arr.reduce((a, x) => a + (x - mean) * (x - mean), 0) / (arr.length - 1);
  return { mean, se: Math.sqrt(v / arr.length) };
}

async function benchDeck(deckObj, g1Daemon, g2Daemon) {
  const { mainDeckIds, extraDeckIds } = expandDeckIds(deckObj);
  const { uniProf, deckProfile } = buildMergedSolverProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
  const { cardsSubset, scriptsSubset } = buildSlimSubset(mainDeckIds, extraDeckIds, deckProfile);
  const leg = validateDeckLegality(deckObj, activeBanlist, ocgCards);
  const htCount = uniProf.spendableT1Hts.reduce((acc, h) => acc + (deckObj.mainDeck.find((c) => c.id === h.id)?.count || 0), 0);

  const g1PureReq = { mainDeck: mainDeckIds, extraDeck: extraDeckIds, cardsSubset, scriptsSubset, deckProfile };
  const g1PureScores = [], g1PureInts = [], g1PureFtks = [];
  let g1PureMaxBurn = 0, g1PureBricks = 0;
  let bestBurnSample = null;

  for (let i = 0; i < HANDS; i++) {
    const hSeed = SEED + 1000 + i * 131;
    const { hand } = drawShuffled(mainDeckIds, 5, hSeed);
    const dSeeds = [hSeed + 1, hSeed + 2, hSeed + 3, hSeed + 4];
    const snap = await g1Daemon.solveHand(g1PureReq, hand, [[], [], [], []], MS_PER_HAND, hSeed, dSeeds);
    const top = (snap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
    const sc = Number(top?.bestScore || 0);
    const evInt = Number(top?.evInt ?? top?.bestInt ?? 0);
    const ftkRate = Number(top?.ftkRate ?? (top?.isFtk ? 1 : 0));
    const maxBurn = Number(top?.maxBurn || 0);
    if (evInt <= 0.2 && ftkRate <= 0) g1PureBricks++;
    if (maxBurn > g1PureMaxBurn) g1PureMaxBurn = maxBurn;
    if (top && maxBurn >= 1500 && (!bestBurnSample || maxBurn > bestBurnSample.maxBurn)) {
      bestBurnSample = {
        mode: "G1-Pure",
        handNames: hand.map((id) => ocgCards[String(id)]?.n || String(id)),
        maxBurn,
        isFtk: Boolean(top.isFtk || ftkRate > 0),
        summary: top.summary || "",
        steps: (top.steps || []).map((s) => `${s.actionType}:${s.cardName}${s.details?.length ? ` (${s.details.join("; ")})` : ""}`),
      };
    }
    g1PureScores.push(sc);
    g1PureInts.push(evInt);
    g1PureFtks.push(ftkRate);
    process.stdout.write(`  [${deckObj.id} | Pure ${i + 1}/${HANDS}] sc=${sc.toFixed(2)} int=${evInt.toFixed(2)} ftk=${Math.round(ftkRate * 100)}% burn=${maxBurn}\n`);
  }

  const g1HtScores = [], g1HtInts = [], g1HtFtks = [];
  let g1HtMaxBurn = 0, g1HtBricks = 0;
  for (let i = 0; i < HANDS; i++) {
    const hSeed = SEED + 20000 + i * 151;
    const { hand } = drawShuffled(mainDeckIds, 5, hSeed);
    const wHts = G1_BLIND_MIXES[i % G1_BLIND_MIXES.length];
    const dSeeds = [hSeed + 1, hSeed + 2, hSeed + 3, hSeed + 4];
    const snap = await g1Daemon.solveHand(g1PureReq, hand, wHts, MS_PER_HAND, hSeed, dSeeds);
    const top = (snap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
    const sc = Number(top?.bestScore || 0);
    const evInt = Number(top?.evInt ?? top?.bestInt ?? 0);
    const ftkRate = Number(top?.ftkRate ?? (top?.isFtk ? 1 : 0));
    const maxBurn = Number(top?.maxBurn || 0);
    if (evInt <= 0.2 && ftkRate <= 0) g1HtBricks++;
    if (maxBurn > g1HtMaxBurn) g1HtMaxBurn = maxBurn;
    if (top && maxBurn >= 1500 && (!bestBurnSample || maxBurn > bestBurnSample.maxBurn)) {
      bestBurnSample = {
        mode: "G1-HT",
        handNames: hand.map((id) => ocgCards[String(id)]?.n || String(id)),
        maxBurn,
        isFtk: Boolean(top.isFtk || ftkRate > 0),
        summary: top.summary || "",
        steps: (top.steps || []).map((s) => `${s.actionType}:${s.cardName}${s.details?.length ? ` (${s.details.join("; ")})` : ""}`),
      };
    }
    g1HtScores.push(sc);
    g1HtInts.push(evInt);
    g1HtFtks.push(ftkRate);
    process.stdout.write(`  [${deckObj.id} | HT ${i + 1}/${HANDS}] sc=${sc.toFixed(2)} int=${evInt.toFixed(2)} ftk=${Math.round(ftkRate * 100)}% burn=${maxBurn}\n`);
  }

  const g2Evs = [], g2Clrs = [], g2Otks = [], g2Mp2s = [];
  if (!G1_ONLY && g2Daemon) {
    const g2Req = { mainDeck: mainDeckIds, extraDeck: extraDeckIds, deckProfile };
    for (let i = 0; i < HANDS; i++) {
      const hSeed = SEED + 40000 + i * 173;
      const { hand, htSpent, oppHtStripped } = simulateT1HtTrade(mainDeckIds, hSeed);
      const scen = buildScenarioForSlot(i, htSpent, oppHtStripped);
      const dSeeds = [hSeed + 11, hSeed + 12, hSeed + 13, hSeed + 14];
      const snap = await g2Daemon.solve(g2Req, hand, scen, MS_PER_HAND, dSeeds, hSeed);
      const ev = Number(snap.evScore || 0);
      g2Evs.push(ev);
      g2Clrs.push(Number(snap.clearRate || 0));
      g2Otks.push(Number(snap.otkRate || 0));
      g2Mp2s.push(Number(snap.avgMp2Int || 0));
      process.stdout.write(`  [${deckObj.id} | G2 ${i + 1}/${HANDS}] ev=${ev.toFixed(2)} clr=${Math.round((snap.clearRate || 0) * 100)}% otk=${Math.round((snap.otkRate || 0) * 100)}%\n`);
    }
  }

  const pAvg = meanAndSe(g1PureScores).mean;
  const hAvg = meanAndSe(g1HtScores).mean;
  const g1Norm = Math.min(100, +(((0.3 * pAvg + 0.7 * hAvg) / 12.0) * 100).toFixed(2));
  const g2Avg = g2Evs.length > 0 ? +meanAndSe(g2Evs).mean.toFixed(2) : 0;
  const matchEv = G1_ONLY ? g1Norm : +(0.5 * g1Norm + 0.5 * g2Avg).toFixed(2);
  const perHandMatch = [];
  for (let i = 0; i < HANDS; i++) {
    const gn = Math.min(100, ((0.3 * g1PureScores[i] + 0.7 * g1HtScores[i]) / 12.0) * 100);
    perHandMatch.push(G1_ONLY ? gn : 0.5 * gn + 0.5 * g2Evs[i]);
  }

  return {
    id: deckObj.id,
    name: deckObj.name || deckObj.id,
    mainCount: mainDeckIds.length,
    extraCount: extraDeckIds.length,
    htCount,
    legal: leg.legal,
    violations: leg.violations,
    g1PureScore: +pAvg.toFixed(2),
    g1PureInt: +meanAndSe(g1PureInts).mean.toFixed(2),
    g1PureFtkPct: +(meanAndSe(g1PureFtks).mean * 100).toFixed(1),
    g1PureMaxBurn,
    g1PureBricks,
    g1HtScore: +hAvg.toFixed(2),
    g1HtInt: +meanAndSe(g1HtInts).mean.toFixed(2),
    g1HtFtkPct: +(meanAndSe(g1HtFtks).mean * 100).toFixed(1),
    g1HtMaxBurn,
    g1HtBricks,
    g1Norm,
    g2AvgEv: g2Avg,
    g2ClrPct: g2Clrs.length > 0 ? Math.round(meanAndSe(g2Clrs).mean * 100) : 0,
    g2OtkPct: g2Otks.length > 0 ? Math.round(meanAndSe(g2Otks).mean * 100) : 0,
    g2Mp2: g2Mp2s.length > 0 ? +meanAndSe(g2Mp2s).mean.toFixed(2) : 0,
    matchEv,
    perHandMatch,
    bestBurnSample,
  };
}

async function main() {
  console.log(`=== META BENCHMARK ARENA (FAIR UNIFORM MCTS) ===`);
  console.log(`Solvers: G1=${path.basename(G1_EXE)} | G2=${G1_ONLY ? "(skipped --g1-only)" : path.basename(G2_EXE)}`);
  console.log(`Decks: ${DECK_LIST.join(", ")} | Hands=${HANDS} | Budget=${MS_PER_HAND}ms | Threads=${THREADS} | Seed=${SEED}`);

  const g1Daemon = new G1Daemon();
  const g2Daemon = G1_ONLY ? null : new G2Daemon();
  const results = [];
  try {
    for (const d of DECK_LIST) {
      const obj = loadDeckObj(d);
      console.log(`\n--- Benchmarking ${obj.name || d} (${d}) ---`);
      results.push(await benchDeck(obj, g1Daemon, g2Daemon));
    }
  } finally {
    g1Daemon.close();
    g2Daemon?.close();
  }

  const ref = results[0];
  const lines = [
    `# Meta Benchmark Report (Fair Uniform MCTS)`,
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Solvers:** G1=\`${path.basename(G1_EXE)}\` | G2=${G1_ONLY ? "(skipped)" : `\`${path.basename(G2_EXE)}\``}`,
    `- **Protocol:** ${HANDS} identical CRN hands/regime @ ${MS_PER_HAND}ms/hand, ${THREADS} threads, Seed=${SEED} (0% neural bias)`,
    ``,
    `| Deck | Size / HT | Legality | G1 Pure (Sc / INT / FTK% / MaxBurn) | G1 Blind HT (Sc / INT / FTK% / MaxBurn) | G2 Meta (EV / Clr% / OTK% / MP2) | Match EV | Paired Δ vs #1 (t) |`,
    `| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
  ];

  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    let deltaStr = "—";
    if (i > 0) {
      const diffs = r.perHandMatch.map((x, k) => x - ref.perHandMatch[k]);
      const st = meanAndSe(diffs);
      const t = st.mean / Math.max(0.05, st.se);
      deltaStr = `**${st.mean >= 0 ? "+" : ""}${st.mean.toFixed(2)}** (t=${t >= 0 ? "+" : ""}${t.toFixed(2)})`;
    }
    const g2Str = G1_ONLY ? "—" : `${r.g2AvgEv} / ${r.g2ClrPct}% / ${r.g2OtkPct}% / ${r.g2Mp2}`;
    lines.push(`| **${r.name}** (\`${r.id}\`) | ${r.mainCount}M/${r.extraCount}E (${r.htCount} HT) | ${r.legal ? "LEGAL" : "SNAP"} | ${r.g1PureScore} / ${r.g1PureInt} / ${r.g1PureFtkPct}% / ${r.g1PureMaxBurn} (brk ${r.g1PureBricks}) | ${r.g1HtScore} / ${r.g1HtInt} / ${r.g1HtFtkPct}% / ${r.g1HtMaxBurn} (brk ${r.g1HtBricks}) | ${g2Str} | **${r.matchEv}** | ${deltaStr} |`);
  }

  for (const r of results) {
    if (r.bestBurnSample) {
      lines.push(``, `## Top Burn / FTK Line — ${r.name}`);
      lines.push(`- **Mode:** ${r.bestBurnSample.mode} | **FTK:** ${r.bestBurnSample.isFtk ? "YES" : "NO"} | **Max Burn:** ${r.bestBurnSample.maxBurn}`);
      lines.push(`- **Hand:** ${r.bestBurnSample.handNames.join(", ")}`);
      lines.push(`- **Summary:** ${r.bestBurnSample.summary}`);
      lines.push(`- **Steps:**`);
      for (const s of r.bestBurnSample.steps.slice(0, 35)) lines.push(`  - ${s}`);
    }
  }

  const outFile = path.resolve(ROOT, OUT_PATH);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, lines.join("\n") + "\n", "utf8");
  console.log(`\n=== BENCHMARK COMPLETE -> ${outFile} ===`);
  for (const l of lines.slice(5, 6 + results.length)) console.log(l);
}

main().catch((err) => { console.error(err); process.exit(1); });
