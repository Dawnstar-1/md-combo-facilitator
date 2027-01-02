// Step 5C: Reusable Blind Full-Duel Deck Evaluator & Parallel Daemon Pool
// Zero-Hardcoding & Zero-Peeking:
//   - Pilots BOTH sides symmetrically with universal-az-{g1,g2,react}.best.json inside real ocgcore.dll duels.
//   - Uses mirrored Common Random Numbers (CRN) pairs:
//       G1 duel: P0 = candidate, P1 = opponent (seed = seedBase + i * 97)
//       G2 duel: P0 = opponent,  P1 = candidate (seed = seedBase + i * 97)
//   - Reusable directly by scripts/eval-deck-full-duel.mjs, optimize-decklist.mjs, and brew-deck.mjs.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { buildMergedSolverProfile } from "./universal-deck-profiler.mjs";
import { buildOppProfilesMap } from "./universal-interaction-decomposer.mjs";

export const META_GAUNTLET_SLUGS = [
  "maliss-ydk",
  "ryzeal-ydk",
  "branded-despia-ydk",
  "blue-eyes-primite-ydk",
  "meta-dc-dec2026-unchained-fiendsmith",
  "meta-mdm-dec2026-artmage",
  "supreme-king-pendulum-ydk",
  "meta-dc-dec2026-synchron-ftk",
];

export const UNSEEN_GAUNTLET_SLUGS = [
  "witchcrafter-endymion",
  "dracotail-branded",
  "meta-mdm-dec2026-unchained-pure-impulse",
  "meta-mdm-dec2026-branded-chaos-ritual",
];

export const SYSTEM_IDS = [
  14558127, 23434538, 10045474, 42141493, 94145021, 97268402,
  59438930, 84192580, 27204311, 73642296, 65681983, 24299458,
  29301450, 40366667, 38814750, 49036338,
];

export function loadDeckBundleFromObj(slug, deckObj, ocgCards, ocgScripts) {
  const mainDeck = [];
  const extraDeck = [];
  for (const c of deckObj.mainDeck || []) {
    const cnt = Number(c.count ?? 1);
    for (let i = 0; i < cnt; i++) mainDeck.push(Number(c.id));
  }
  for (const c of deckObj.extraDeck || []) {
    const cnt = Number(c.count ?? 1);
    for (let i = 0; i < cnt; i++) extraDeck.push(Number(c.id));
  }
  const { deckProfile } = buildMergedSolverProfile(mainDeck, extraDeck, ocgCards, ocgScripts);
  return { slug, mainDeck, extraDeck, deckProfile, deckObj };
}

export function loadDeckBundle(rootDir, slug, ocgCards, ocgScripts) {
  const p = path.join(rootDir, "data", "decks", `${slug}.json`);
  const deckObj = JSON.parse(fs.readFileSync(p, "utf8"));
  return loadDeckBundleFromObj(slug, deckObj, ocgCards, ocgScripts);
}

export function buildSharedArenaAssets(bundles, ocgCards, ocgScripts) {
  const allIds = new Set(SYSTEM_IDS);
  for (const b of bundles) {
    for (const id of b.mainDeck) allIds.add(id);
    for (const id of b.extraDeck) allIds.add(id);
    for (const id of b.deckProfile.relatedIds || []) allIds.add(Number(id));
  }
  const cardsSubset = {};
  const scriptsSubset = {};
  for (const id of allIds) {
    const key = String(id);
    if (ocgCards[key]) cardsSubset[key] = ocgCards[key];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }
  const oppProfiles = buildOppProfilesMap([...allIds], ocgCards, ocgScripts);
  return { cardsSubset, scriptsSubset, oppProfiles };
}

export class FullDuelArenaPool {
  constructor(rootDir, workers = 4, exePath = "") {
    this.rootDir = rootDir;
    this.workers = Math.max(1, Number(workers || 4));
    this.exePath = exePath || path.join(rootDir, "native", "ocg_full_duel_arena_v1.exe");
    this.children = [];
    this.freeQueue = [];
    this.waiters = [];
    this.closed = false;
    this.runCounter = 0;
  }

  _spawnWorker(idx) {
    const child = spawn(this.exePath, [this.rootDir, "--daemon"], {
      cwd: this.rootDir,
      windowsHide: true,
    });
    const w = {
      idx,
      child,
      buf: "",
      ready: false,
      pending: null,
      alive: true,
    };
    if (child.stdin) child.stdin.on("error", () => {});
    child.stderr.on("data", () => {});
    child.stdout.on("data", (chunk) => {
      if (!w.alive) return;
      w.buf += chunk.toString("utf8");
      let nl;
      while ((nl = w.buf.indexOf("\n")) >= 0) {
        const line = w.buf.slice(0, nl).trim();
        w.buf = w.buf.slice(nl + 1);
        if (!line) continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        if (obj.type === "ready") {
          w.ready = true;
          this._release(w);
        } else if (obj.type === "duel_result") {
          if (w.pending && obj.runId === w.pending.runId) {
            const p = w.pending;
            w.pending = null;
            clearTimeout(p.timer);
            this._release(w);
            p.resolve(obj);
          }
        } else if (obj.type === "error") {
          if (w.pending) {
            const p = w.pending;
            w.pending = null;
            clearTimeout(p.timer);
            this._release(w);
            p.reject(new Error(`Arena worker ${w.idx} error: ${obj.error}`));
          }
        }
      }
    });
    child.on("error", (err) => {
      w.alive = false;
      if (w.pending) {
        const p = w.pending;
        w.pending = null;
        clearTimeout(p.timer);
        p.reject(err);
      }
    });
    child.on("exit", (code) => {
      w.alive = false;
      if (w.pending) {
        const p = w.pending;
        w.pending = null;
        clearTimeout(p.timer);
        p.reject(new Error(`Arena worker ${w.idx} exited early with code ${code}`));
      }
    });
    this.children.push(w);
    return w;
  }

  _ensureStarted(count) {
    const target = Math.min(this.workers, Math.max(1, count));
    while (this.children.length < target) {
      this._spawnWorker(this.children.length);
    }
  }

  _dispatch(w, job) {
    this.runCounter++;
    const runId = this.runCounter;
    const timer = setTimeout(() => {
      if (w.pending && w.pending.runId === runId) {
        const p = w.pending;
        w.pending = null;
        w.alive = false;
        try { w.child.kill(); } catch {}
        p.reject(new Error(`Arena worker ${w.idx} timeout on runId=${runId}`));
      }
    }, job.timeoutMs || 60000);
    w.pending = { runId, resolve: job.resolve, reject: job.reject, timer };
    try {
      if (!w.child.stdin || w.child.stdin.destroyed || !w.child.stdin.writable) {
        throw new Error(`Arena worker ${w.idx} stdin closed`);
      }
      w.child.stdin.write(JSON.stringify({ ...job.req, cmd: "duel", runId }) + "\n");
    } catch (err) {
      clearTimeout(timer);
      w.pending = null;
      w.alive = false;
      job.reject(err);
    }
  }

  _release(w) {
    if (this.closed || !w.alive) return;
    if (this.waiters.length > 0) {
      const next = this.waiters.shift();
      this._dispatch(w, next);
    } else {
      this.freeQueue.push(w);
    }
  }

  runBatch(reqs, timeoutMs = 60000) {
    if (reqs.length === 0) return Promise.resolve([]);
    if (this.closed) return Promise.reject(new Error("FullDuelArenaPool is closed"));
    this._ensureStarted(reqs.length);
    const results = new Array(reqs.length);
    return Promise.all(
      reqs.map((req, idx) =>
        new Promise((resolve, reject) => {
          const job = { req, timeoutMs, resolve, reject };
          if (this.freeQueue.length > 0) {
            const w = this.freeQueue.shift();
            this._dispatch(w, job);
          } else {
            this.waiters.push(job);
          }
        }).then((res) => {
          results[idx] = res;
        })
      )
    ).then(() => results);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      const j = this.waiters.shift();
      j.reject(new Error("FullDuelArenaPool closed"));
    }
    this.freeQueue.length = 0;
    for (const w of this.children) {
      w.alive = false;
      if (w.pending) {
        clearTimeout(w.pending.timer);
        w.pending.reject(new Error("FullDuelArenaPool closed"));
        w.pending = null;
      }
      try {
        if (w.child.stdin && !w.child.stdin.destroyed && w.child.stdin.writable) {
          w.child.stdin.end(JSON.stringify({ cmd: "stop" }) + "\n");
        }
      } catch {}
      try { w.child.kill(); } catch {}
    }
    this.children.length = 0;
  }
}

export function calcPairedStats(arr) {
  const n = arr.length;
  if (n === 0) return { mean: 0, sd: 0, t: 0, n: 0 };
  const mean = arr.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, sd: 0, t: 0, n };
  const variance = arr.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (n - 1);
  const sd = Math.sqrt(variance);
  const se = sd / Math.sqrt(n);
  const t = se > 1e-9 ? mean / se : (mean === 0 ? 0 : Math.sign(mean) * 99.9);
  return { mean, sd, t, n };
}

export async function evaluateDeckFullDuel({
  pool,
  candidateBundle,
  opponentBundles,
  pairsPerDeck = 64,
  maxTurns = 7,
  activeRollouts = 10,
  seed = 20276001,
  g1Model,
  g2Model,
  reactModel,
  reactMode = "az",
  ocgCards,
  ocgScripts,
}) {
  const t0 = Date.now();
  const assets = buildSharedArenaAssets([candidateBundle, ...opponentBundles], ocgCards, ocgScripts);
  const reqs = [];
  const meta = [];

  for (let i = 0; i < pairsPerDeck; i++) {
    const opp = opponentBundles[i % opponentBundles.length];
    const dSeed = seed + i * 97;
    const candCfg = {
      mainDeck: candidateBundle.mainDeck,
      extraDeck: candidateBundle.extraDeck,
      deckProfile: candidateBundle.deckProfile,
      g1ModelPath: g1Model,
      g2ModelPath: g2Model,
      reactModelPath: reactModel || "",
      reactMode,
      activeRollouts,
      exploreEps: 0.0,
    };
    const oppCfg = {
      mainDeck: opp.mainDeck,
      extraDeck: opp.extraDeck,
      deckProfile: opp.deckProfile,
      g1ModelPath: g1Model,
      g2ModelPath: g2Model,
      reactModelPath: reactModel || "",
      reactMode,
      activeRollouts,
      exploreEps: 0.0,
    };
    // G1: candidate goes first
    reqs.push({ ...assets, seed: dSeed, maxTurns, exportReactSamples: false, p0: candCfg, p1: oppCfg });
    // G2: opponent goes first, candidate goes second
    reqs.push({ ...assets, seed: dSeed, maxTurns, exportReactSamples: false, p0: oppCfg, p1: candCfg });
    meta.push({ oppSlug: opp.slug, seed: dSeed });
  }

  const results = await pool.runBatch(reqs);
  const g1Scores = [];
  const g2Scores = [];
  const combinedScores = [];
  const g1Wins = [];
  const g2Wins = [];
  const g1Caps = [];
  const g2Caps = [];
  const g1T1Int = [];
  const g2HtFired = [];
  let turnsSum = 0;
  let g1W = 0, g1L = 0, g1C = 0;
  let g2W = 0, g2L = 0, g2C = 0;
  const perOppMap = new Map();

  for (let i = 0; i < pairsPerDeck; i++) {
    const r1 = results[i * 2];
    const r2 = results[i * 2 + 1];
    const s1 = Number(r1.duelScore || 0);
    const s2 = -Number(r2.duelScore || 0);
    const sm = 0.5 * (s1 + s2);
    g1Scores.push(s1);
    g2Scores.push(s2);
    combinedScores.push(sm);

    const w1 = r1.winner === 0 ? 1 : 0;
    const w2 = r2.winner === 1 ? 1 : 0;
    const c1 = r1.winner < 0 ? 1 : 0;
    const c2 = r2.winner < 0 ? 1 : 0;
    g1Wins.push(w1);
    g2Wins.push(w2);
    g1Caps.push(c1);
    g2Caps.push(c2);
    if (r1.winner === 0) g1W++; else if (r1.winner === 1) g1L++; else g1C++;
    if (r2.winner === 1) g2W++; else if (r2.winner === 0) g2L++; else g2C++;

    const t1i = Number(r1.p0T1BoardInt || 0);
    const g2h = Number(r2.p1HandtrapsFired || 0);
    g1T1Int.push(t1i);
    g2HtFired.push(g2h);
    turnsSum += Number(r1.turns || 0) + Number(r2.turns || 0);

    const oppSlug = meta[i].oppSlug;
    if (!perOppMap.has(oppSlug)) {
      perOppMap.set(oppSlug, { oppSlug, n: 0, g1Sum: 0, g2Sum: 0, matchSum: 0, g1W: 0, g2W: 0 });
    }
    const po = perOppMap.get(oppSlug);
    po.n++;
    po.g1Sum += s1;
    po.g2Sum += s2;
    po.matchSum += sm;
    po.g1W += w1;
    po.g2W += w2;
  }

  const n = Math.max(1, pairsPerDeck);
  const perOpponent = [...perOppMap.values()].map((po) => ({
    oppSlug: po.oppSlug,
    n: po.n,
    g1Mean: po.g1Sum / po.n,
    g2Mean: po.g2Sum / po.n,
    matchMean: po.matchSum / po.n,
    g1WinRate: po.g1W / po.n,
    g2WinRate: po.g2W / po.n,
  }));

  return {
    slug: candidateBundle.slug,
    mainSize: candidateBundle.mainDeck.length,
    extraSize: candidateBundle.extraDeck.length,
    pairs: pairsPerDeck,
    duels: pairsPerDeck * 2,
    elapsedMs: Date.now() - t0,
    g1Mean: g1Scores.reduce((a, b) => a + b, 0) / n,
    g2Mean: g2Scores.reduce((a, b) => a + b, 0) / n,
    matchMean: combinedScores.reduce((a, b) => a + b, 0) / n,
    g1WinRate: g1W / n,
    g2WinRate: g2W / n,
    matchWinRate: (g1W + g2W) / (2 * n),
    g1W, g1L, g1C,
    g2W, g2L, g2C,
    capRate: (g1C + g2C) / (2 * n),
    avgT1Int: g1T1Int.reduce((a, b) => a + b, 0) / n,
    avgG2Ht: g2HtFired.reduce((a, b) => a + b, 0) / n,
    avgTurns: turnsSum / (2 * n),
    g1Scores,
    g2Scores,
    combinedScores,
    g1Wins,
    g2Wins,
    g1Caps,
    g2Caps,
    g1T1Int,
    g2HtFired,
    perOpponent,
  };
}

export function compareDecksPairedCRN(resBase, resCand) {
  const n = Math.min(resBase.pairs, resCand.pairs);
  const dG1 = [];
  const dG2 = [];
  const dMatch = [];
  const dT1Int = [];
  const dG2Ht = [];
  let diffPairs = 0;

  for (let i = 0; i < n; i++) {
    const dg1 = resCand.g1Scores[i] - resBase.g1Scores[i];
    const dg2 = resCand.g2Scores[i] - resBase.g2Scores[i];
    const dm = 0.5 * (dg1 + dg2);
    dG1.push(dg1);
    dG2.push(dg2);
    dMatch.push(dm);
    dT1Int.push(resCand.g1T1Int[i] - resBase.g1T1Int[i]);
    dG2Ht.push(resCand.g2HtFired[i] - resBase.g2HtFired[i]);
    if (Math.abs(dg1) > 1e-6 || Math.abs(dg2) > 1e-6) diffPairs++;
  }

  return {
    baseSlug: resBase.slug,
    candSlug: resCand.slug,
    pairs: n,
    diffPairs,
    dG1: calcPairedStats(dG1),
    dG2: calcPairedStats(dG2),
    dMatch: calcPairedStats(dMatch),
    dT1Int: calcPairedStats(dT1Int),
    dG2Ht: calcPairedStats(dG2Ht),
    dG1WinRate: resCand.g1WinRate - resBase.g1WinRate,
    dG2WinRate: resCand.g2WinRate - resBase.g2WinRate,
    dMatchWinRate: resCand.matchWinRate - resBase.matchWinRate,
  };
}
