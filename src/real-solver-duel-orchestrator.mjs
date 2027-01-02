// Step 5D: Real-Solver Full-Duel Orchestrator
// Wires real MCTS engines into the real ocgcore.dll full-duel arena with ZERO peeking & ZERO hardcoding:
//   Stage 1: ocg_live_solver_v4_5.exe (blind 4-world HT-resilient MCTS) generates P0's t1Plan
//   Stage 2: OcgFullDuelArena Phase A executes t1Plan live vs P1's universal-az-react handtraps -> t2Snapshot
//   Stage 3: ocg_going_second_v3_3.exe MCTS solves P1's t2Plan vs the EXACT real Turn-1 board (hidden P0 hand count only!)
//   Stage 4: OcgFullDuelArena Phase B executes t2Plan live vs P0's universal-az-react disruptions and plays out Turns 2 -> maxTurns

import path from "node:path";
import { G1WorkerPool, G2WorkerPool } from "./solver-pool.mjs";
import { FullDuelArenaPool, buildSharedArenaAssets } from "./full-duel-evaluator.mjs";

const NEUTRAL_FILLER_ID = 70368879; // Upstart Goblin placeholder for hidden P0 hand count / overlay material count

function mulberry32(a) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function dealDeterministic(mainDeck, seed) {
  const rng = mulberry32(seed >>> 0);
  const pool = [...mainDeck];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return { hand: pool.slice(0, 5), deck: pool.slice(5) };
}

const G1_BLIND_WORLDS = [
  [],
  [{ ht: "ash", step: 0 }],
];

function buildZeroPeekingOppBoard(snap) {
  const mzone = (snap.p0MZone || []).map((m) => ({
    code: Number(m.code),
    def: Boolean(m.def),
    atkOverride: 0,
    overlays: Array(Math.max(0, Number(m.overlayCount || 0))).fill(NEUTRAL_FILLER_ID),
  }));
  const szone = (snap.p0SZone || []).map((s) => ({
    code: Number(s.code),
    faceDown: Boolean(s.faceDown),
  }));
  return {
    defenderPatience: 1,
    oppLP: Number(snap.p0LP || 8000),
    myLP: Number(snap.p1LP || 8000),
    mzone,
    szone,
    gy: (snap.p0GY || []).map(Number),
    extra: (snap.p0Extra || []).map(Number),
    // STRICT ZERO-PEEKING: only hand size using neutral placeholder ID
    hand: Array(Math.max(0, Number(snap.p0HandCount || 0))).fill(NEUTRAL_FILLER_ID),
  };
}

function buildZeroPeekingT3OppBoard(snap) {
  const mzone = (snap.p1MZone || []).map((m) => ({
    code: Number(m.code),
    def: Boolean(m.def),
    atkOverride: 0,
    overlays: Array(Math.max(0, Number(m.overlayCount || 0))).fill(NEUTRAL_FILLER_ID),
  }));
  const szone = (snap.p1SZone || []).map((s) => ({
    code: Number(s.code),
    faceDown: Boolean(s.faceDown),
  }));
  return {
    defenderPatience: 1,
    oppLP: Number(snap.p1LP || 8000),
    myLP: Number(snap.p0LP || 8000),
    mzone,
    szone,
    gy: (snap.p1GY || []).map(Number),
    extra: (snap.p1Extra || []).map(Number),
    // STRICT ZERO-PEEKING: only hand size using neutral placeholder ID
    hand: Array(Math.max(0, Number(snap.p1HandCount || 0))).fill(NEUTRAL_FILLER_ID),
  };
}

function buildT3MyBoard(snap) {
  const mzone = (snap.p0MZone || []).map((m) => ({
    code: Number(m.code),
    def: Boolean(m.def),
    atkOverride: 0,
    overlays: (m.overlays || []).map(Number),
  }));
  const szone = (snap.p0SZone || []).map((s) => ({
    code: Number(s.code),
    faceDown: Boolean(s.faceDown),
  }));
  return {
    mzone,
    szone,
    gy: (snap.p0GY || []).map(Number),
    banished: (snap.p0Banished || []).map(Number),
    extra: (snap.p0Extra || []).map(Number),
    deck: (snap.p0Deck || []).map(Number),
  };
}

export class RealSolverDuelOrchestrator {
  constructor(rootDir, opts = {}) {
    this.rootDir = rootDir;
    this.lanes = Math.max(1, Math.min(6, Number(opts.lanes || 4)));
    this.threadsPerWorker = Math.max(1, Number(opts.threadsPerWorker || 2));
    this.totalThreads = this.lanes * this.threadsPerWorker;
    this.g1Exe = opts.g1Exe || path.join(rootDir, "native", "ocg_live_solver_v4_5.exe");
    this.g2Exe = opts.g2Exe || path.join(rootDir, "native", "ocg_going_second_v3_3.exe");
    this.arenaExe = opts.arenaExe || path.join(rootDir, "native", "ocg_full_duel_arena_v1.exe");

    this.g1Pool = new G1WorkerPool({ exePath: this.g1Exe, rootDir, workers: this.lanes, threads: this.totalThreads, fuwalosTax: 0.85 });
    this.g2Pool = new G2WorkerPool({ exePath: this.g2Exe, rootDir, workers: this.lanes, threads: this.totalThreads });
    this.arenaPool = new FullDuelArenaPool(rootDir, this.lanes, this.arenaExe);
  }

  async runBatch(duelSpecs, ocgCards, ocgScripts) {
    if (!duelSpecs || duelSpecs.length === 0) return [];
    const n = duelSpecs.length;

    // Collect shared subsets per unique bundle pairing
    const bundleSet = new Set();
    for (const s of duelSpecs) { bundleSet.add(s.p0Bundle); bundleSet.add(s.p1Bundle); }
    const sharedAssets = buildSharedArenaAssets([...bundleSet], ocgCards, ocgScripts);

    // Prepare deterministic hands & decks for every duel
    const deals = duelSpecs.map((s) => ({
      p0: dealDeterministic(s.p0Bundle.mainDeck, s.seed ^ 0x13579bdf),
      p1: dealDeterministic(s.p1Bundle.mainDeck, s.seed ^ 0x2468ace1),
    }));

    // Stage 1: Real v4_5 G1 MCTS (blind 4-world handtrap-resilient Turn-1 plan)
    const g1Tasks = duelSpecs.map((s, i) => {
      const p0Assets = buildSharedArenaAssets([s.p0Bundle], ocgCards, ocgScripts);
      return {
        reqBase: {
          mainDeck: s.p0Bundle.mainDeck,
          extraDeck: s.p0Bundle.extraDeck,
          cardsSubset: p0Assets.cardsSubset,
          scriptsSubset: p0Assets.scriptsSubset,
          deckProfile: s.p0Bundle.deckProfile,
          azModelPath: s.p0G1Model || s.g1Model,
          allowTopdeckDraws: false,
        },
        handIds: deals[i].p0.hand,
        worldHandtraps: G1_BLIND_WORLDS,
        maxMs: s.g1Ms || 6000,
        seed: s.seed + 11,
        deckSeeds: [s.seed + 101, s.seed + 202],
        exportSamples: Boolean(s.exportG1),
      };
    });
    const g1Results = await this.g1Pool.solveBatch(g1Tasks);

    // Stage 2A: Arena Phase A1 (execute P0's t1Plan live vs P1's reactive handtraps; stop on T1_PLAN_BREAK or Turn-2 MP1)
    const phaseAReqs = duelSpecs.map((s, i) => {
      const topOpt = (g1Results[i]?.options || [])[0] || null;
      const t1Plan = topOpt?.t1Plan || [];
      return {
        ...sharedAssets,
        seed: s.seed,
        maxTurns: s.maxTurns || 7,
        stopAtTurn2Start: true,
        stopOnT1PlanBreak: Boolean(s.enableT1Recovery !== false),
        exportReactSamples: Boolean(s.exportReact),
        counterfactualBudget: Math.max(1, Math.min(3, s.cfBudget || 4)),
        activeRollouts: s.arenaRecoveryRollouts ?? 8,
        p0: {
          mainDeck: s.p0Bundle.mainDeck,
          extraDeck: s.p0Bundle.extraDeck,
          exactHand: deals[i].p0.hand,
          exactDeck: deals[i].p0.deck,
          deckProfile: s.p0Bundle.deckProfile,
          g1ModelPath: s.p0G1Model || s.g1Model,
          g2ModelPath: s.p0G2Model || s.g2Model,
          reactModelPath: s.p0ReactModel || s.reactModel || "",
          reactMode: s.p0ReactMode || "az",
          exploreEps: Number(s.exploreEps || 0.0),
          activeRollouts: s.arenaRecoveryRollouts ?? 8,
          t1Plan,
        },
        p1: {
          mainDeck: s.p1Bundle.mainDeck,
          extraDeck: s.p1Bundle.extraDeck,
          exactHand: deals[i].p1.hand,
          exactDeck: deals[i].p1.deck,
          deckProfile: s.p1Bundle.deckProfile,
          g1ModelPath: s.g1Model,
          g2ModelPath: s.p1G2Model || s.g2Model,
          reactModelPath: s.p1ReactModel || s.reactModel || "",
          reactMode: s.p1ReactMode || "az",
          exploreEps: Number(s.exploreEps || 0.0),
          activeRollouts: s.arenaRecoveryRollouts ?? 8,
        },
      };
    });
    const phaseA1Res = await this.arenaPool.runBatch(phaseAReqs, 120000);

    // Stage 2B: Real v4_5 Turn-1 Post-Handtrap Re-Solve (zero-peeking: only publicly revealed P1 cards!)
    const recIndexMap = [];
    const recTasks = [];
    for (let i = 0; i < n; i++) {
      const a1 = phaseA1Res[i];
      const bSnap = a1?.t1BreakSnapshot;
      if (!bSnap || a1.winReason !== "T1_PLAN_BREAK") continue;
      const s = duelSpecs[i];
      recIndexMap.push(i);
      recTasks.push({
        reqBase: {
          mainDeck: s.p0Bundle.mainDeck,
          extraDeck: s.p0Bundle.extraDeck,
          cardsSubset: sharedAssets.cardsSubset,
          scriptsSubset: sharedAssets.scriptsSubset,
          deckProfile: s.p0Bundle.deckProfile,
          azModelPath: s.p0G1Model || s.g1Model,
          allowTopdeckDraws: false,
          arenaPrefixReplay: {
            p0ExactDeck: bSnap.p0ExactDeck,
            p1PublicHand: bSnap.p1PublicHand,
            arenaSeed: bSnap.arenaSeed,
            p0PrefixResps: bSnap.p0PrefixResps,
            p1ChainActs: bSnap.p1ChainActs,
            p1EffYnActs: bSnap.p1EffYnActs,
            p1SubActs: bSnap.p1SubActs,
          },
        },
        handIds: deals[i].p0.hand,
        worldHandtraps: [[]],
        maxMs: s.g1RecoveryMs || 3500,
        seed: s.seed + 71,
        deckSeeds: [s.seed + 707],
        exportSamples: Boolean(s.exportG1),
      });
    }
    const recRaw = recTasks.length > 0 ? await this.g1Pool.solveBatch(recTasks) : [];

    // Stage 2C: Arena Phase A2 (resume T1_PLAN_BREAK duels with freshly solved post-HT t1Plan -> Turn-2 MP1)
    const phaseA2Reqs = [];
    const recByIdx = new Array(n).fill(null);
    for (let ri = 0; ri < recIndexMap.length; ri++) {
      const i = recIndexMap[ri];
      const bSnap = phaseA1Res[i].t1BreakSnapshot;
      const recRes = recRaw[ri];
      recByIdx[i] = recRes;
      const recTop = (recRes?.options || [])[0] || null;
      const recPlan = recTop?.t1Plan || [];
      phaseA2Reqs.push({
        ...phaseAReqs[i],
        stopAtTurn2Start: true,
        stopOnT1PlanBreak: false,
        resumePrefixBase64: bSnap.prefixResponsesBase64 || [],
        p0: {
          ...phaseAReqs[i].p0,
          t1Plan: recPlan,
        },
      });
    }
    const phaseA2Raw = phaseA2Reqs.length > 0 ? await this.arenaPool.runBatch(phaseA2Reqs, 120000) : [];
    const phaseARes = phaseA1Res.slice();
    for (let ri = 0; ri < recIndexMap.length; ri++) {
      const i = recIndexMap[ri];
      const a1 = phaseA1Res[i];
      const a2 = phaseA2Raw[ri];
      phaseARes[i] = {
        ...a2,
        t1PlanStepsMatched: Number(a1.t1PlanStepsMatched || 0) + Number(a2.t1PlanStepsMatched || 0),
        t1PlanStepsTotal: Number(a1.t1PlanStepsTotal || 0) + Number(a2.t1PlanStepsTotal || 0),
        p1HandtrapsFired: Number(a1.p1HandtrapsFired || 0) + Number(a2.p1HandtrapsFired || 0),
        reactSamples: [...(a1.reactSamples || []), ...(a2.reactSamples || [])],
      };
    }

    // Stage 3: Real v3_3 G2 MCTS (for duels that reached Turn 2!)
    const g2IndexMap = [];
    const g2Tasks = [];
    for (let i = 0; i < n; i++) {
      const aRes = phaseARes[i];
      const snap = aRes?.t2Snapshot;
      if (!snap || aRes.winReason !== "TURN2_HANDOFF") continue;
      const s = duelSpecs[i];
      const oppBoard = buildZeroPeekingOppBoard(snap);
      const p1Assets = buildSharedArenaAssets([s.p1Bundle], ocgCards, ocgScripts);
      g2IndexMap.push(i);
      g2Tasks.push({
        reqBase: {
          mainDeck: s.p1Bundle.mainDeck,
          extraDeck: s.p1Bundle.extraDeck,
          cardsSubset: p1Assets.cardsSubset,
          scriptsSubset: p1Assets.scriptsSubset,
          deckProfile: s.p1Bundle.deckProfile,
          azModelPath: s.p1G2Model || s.g2Model,
        },
        handIds: (snap.p1Hand || deals[i].p1.hand).map(Number),
        scenario: {
          worldOppBoards: [oppBoard],
          oppProfiles: sharedAssets.oppProfiles,
        },
        maxMs: s.g2Ms || 2500,
        deckSeeds: [s.seed + 505, s.seed + 606],
        exportSamples: Boolean(s.exportG2),
        seed: s.seed + 29,
      });
    }
    const g2Raw = g2Tasks.length > 0 ? await this.g2Pool.solveBatch(g2Tasks) : [];
    const g2ByIdx = new Array(n).fill(null);
    for (let gi = 0; gi < g2IndexMap.length; gi++) g2ByIdx[g2IndexMap[gi]] = g2Raw[gi];

    // Stage 4A: Arena Phase B1 (resume exact Turn-2 state, execute P1's t2Plan live vs P0's react defense; optionally stop at Turn-3 MP1)
    const phaseBIndexMap = [];
    const phaseBReqs = [];
    for (let i = 0; i < n; i++) {
      const aRes = phaseARes[i];
      const snap = aRes?.t2Snapshot;
      if (!snap || aRes.winReason !== "TURN2_HANDOFF") continue;
      const s = duelSpecs[i];
      const t2Plan = g2ByIdx[i]?.best?.planSteps || [];
      phaseBIndexMap.push(i);
      phaseBReqs.push({
        ...phaseAReqs[i],
        stopAtTurn2Start: false,
        stopAtTurn3Start: Boolean(s.enableT3Solver !== false),
        stopOnT1PlanBreak: false,
        resumePrefixBase64: snap.prefixResponsesBase64 || [],
        exportReactSamples: Boolean(s.exportReact),
        counterfactualBudget: Math.max(1, s.cfBudget || 4),
        p1: {
          ...phaseAReqs[i].p1,
          t2Plan,
        },
      });
    }
    const phaseB1Raw = phaseBReqs.length > 0 ? await this.arenaPool.runBatch(phaseBReqs, 180000) : [];
    const phaseB1ByIdx = new Array(n).fill(null);
    for (let bi = 0; bi < phaseBIndexMap.length; bi++) phaseB1ByIdx[phaseBIndexMap[bi]] = phaseB1Raw[bi];

    // Stage 4B: Real v3_3 Turn-3 MCTS for P0 (zero-peeking: P1 public zones + hand count only!)
    const t3IndexMap = [];
    const t3Tasks = [];
    for (let bi = 0; bi < phaseBIndexMap.length; bi++) {
      const i = phaseBIndexMap[bi];
      const b1 = phaseB1ByIdx[i];
      const t3Snap = b1?.t3Snapshot;
      if (!t3Snap || b1.winReason !== "TURN3_HANDOFF") continue;
      const s = duelSpecs[i];
      const p0Assets = buildSharedArenaAssets([s.p0Bundle], ocgCards, ocgScripts);
      t3IndexMap.push(i);
      t3Tasks.push({
        reqBase: {
          mainDeck: s.p0Bundle.mainDeck,
          extraDeck: s.p0Bundle.extraDeck,
          cardsSubset: p0Assets.cardsSubset,
          scriptsSubset: p0Assets.scriptsSubset,
          deckProfile: s.p0Bundle.deckProfile,
          azModelPath: s.p0G2Model || s.g2Model,
          myBoard: buildT3MyBoard(t3Snap),
        },
        handIds: (t3Snap.p0Hand || []).map(Number),
        scenario: {
          worldOppBoards: [buildZeroPeekingT3OppBoard(t3Snap)],
          oppProfiles: sharedAssets.oppProfiles,
        },
        maxMs: s.g3Ms || s.g2Ms || 2500,
        deckSeeds: [s.seed + 909, s.seed + 1010],
        exportSamples: Boolean(s.exportG2),
        seed: s.seed + 53,
      });
    }
    const t3Raw = t3Tasks.length > 0 ? await this.g2Pool.solveBatch(t3Tasks) : [];
    const t3ByIdx = new Array(n).fill(null);
    const phaseB2Reqs = [];
    for (let ti = 0; ti < t3IndexMap.length; ti++) {
      const i = t3IndexMap[ti];
      const t3Snap = phaseB1ByIdx[i].t3Snapshot;
      const t3Res = t3Raw[ti];
      t3ByIdx[i] = t3Res;
      const t3Plan = t3Res?.best?.planSteps || [];
      const t2Plan = g2ByIdx[i]?.best?.planSteps || [];
      phaseB2Reqs.push({
        ...phaseAReqs[i],
        stopAtTurn2Start: false,
        stopAtTurn3Start: false,
        stopOnT1PlanBreak: false,
        resumePrefixBase64: t3Snap.prefixResponsesBase64 || [],
        exportReactSamples: Boolean(duelSpecs[i].exportReact),
        counterfactualBudget: Math.max(1, duelSpecs[i].cfBudget || 4),
        p0: {
          ...phaseAReqs[i].p0,
          t3Plan,
        },
        p1: {
          ...phaseAReqs[i].p1,
          t2Plan,
        },
      });
    }
    const phaseB2Raw = phaseB2Reqs.length > 0 ? await this.arenaPool.runBatch(phaseB2Reqs, 180000) : [];
    const phaseB2ByIdx = new Array(n).fill(null);
    for (let ti = 0; ti < t3IndexMap.length; ti++) phaseB2ByIdx[t3IndexMap[ti]] = phaseB2Raw[ti];

    const phaseBByIdx = new Array(n).fill(null);
    for (let bi = 0; bi < phaseBIndexMap.length; bi++) {
      const i = phaseBIndexMap[bi];
      const b1 = phaseB1ByIdx[i];
      const b2 = phaseB2ByIdx[i];
      if (!b2) { phaseBByIdx[i] = b1; continue; }
      phaseBByIdx[i] = {
        ...b2,
        p0InterruptsFired: Number(b1.p0InterruptsFired || 0) + Number(b2.p0InterruptsFired || 0),
        p1HandtrapsFired: Number(b1.p1HandtrapsFired || 0) + Number(b2.p1HandtrapsFired || 0),
        t2PlanStepsMatched: Number(b1.t2PlanStepsMatched || 0) + Number(b2.t2PlanStepsMatched || 0),
        t2PlanStepsTotal: Number(b1.t2PlanStepsTotal || b2.t2PlanStepsTotal || 0),
        t3PlanStepsMatched: Number(b2.t3PlanStepsMatched || 0),
        t3PlanStepsTotal: Number(b2.t3PlanStepsTotal || 0),
        reactSamples: [...(b1.reactSamples || []), ...(b2.reactSamples || [])],
      };
    }

    // Assemble complete results + training sample streams
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const aRes = phaseARes[i];
      const bRes = phaseBByIdx[i];
      const finalRes = bRes || aRes;
      const g1Top = (g1Results[i]?.options || [])[0] || null;
      const recRes = recByIdx[i];
      const recTop = (recRes?.options || [])[0] || null;
      const g2Res = g2ByIdx[i];
      const t3Res = t3ByIdx[i];
      const t1Matched = Number(aRes.t1PlanStepsMatched || finalRes.t1PlanStepsMatched || 0);
      const t1Total = Number(aRes.t1PlanStepsTotal || finalRes.t1PlanStepsTotal || 0);
      const t2Matched = Number(finalRes.t2PlanStepsMatched || 0);
      const t2Total = Number(finalRes.t2PlanStepsTotal || 0);
      const t3Matched = Number(finalRes.t3PlanStepsMatched || 0);
      const t3Total = Number(finalRes.t3PlanStepsTotal || 0);

      out[i] = {
        winner: finalRes.winner,
        winReason: finalRes.winReason,
        turns: finalRes.turns,
        p0LP: finalRes.p0LP,
        p1LP: finalRes.p1LP,
        duelScore: Number(finalRes.duelScore || 0),
        p0T1FieldInt: Number(aRes.t2Snapshot?.p0T1FieldInt ?? finalRes.p0T1FieldInt ?? 0),
        p0T1BoardInt: Number(aRes.t2Snapshot?.p0T1BoardInt ?? finalRes.p0T1BoardInt ?? 0),
        p1HandtrapsFired: Number(aRes.p1HandtrapsFired || 0) + Number(bRes?.p1HandtrapsFired || 0),
        p0InterruptsFired: Number(bRes?.p0InterruptsFired || 0),
        t1PlanMatched: t1Matched,
        t1PlanTotal: t1Total,
        t1PlanRate: t1Total > 0 ? t1Matched / t1Total : 0,
        t2PlanMatched: t2Matched,
        t2PlanTotal: t2Total,
        t2PlanRate: t2Total > 0 ? t2Matched / t2Total : 0,
        t3PlanMatched: t3Matched,
        t3PlanTotal: t3Total,
        t3PlanRate: t3Total > 0 ? t3Matched / t3Total : 0,
        g1Rollouts: Number(g1Results[i]?.rollouts || 0) + Number(recRes?.rollouts || 0),
        g1EvInt: Number(g1Top?.evInt || 0),
        g1EvScore: Number(g1Top?.bestScore || 0),
        g2Rollouts: Number(g2Res?.rollouts || 0) + Number(t3Res?.rollouts || 0),
        g2EvScore: Number(g2Res?.evScore || 0),
        t1RecoveryTriggered: Boolean(recRes),
        t1RecoveryPlanLen: (recTop?.t1Plan || []).length,
        t3SolverTriggered: Boolean(t3Res),
        t3PlanLen: (t3Res?.best?.planSteps || []).length,
        reactSamples: [...(aRes.reactSamples || []), ...(bRes?.reactSamples || [])],
        g1Samples: [...(g1Results[i]?.azSamples || []), ...(recRes?.azSamples || [])].map((smp) => ({ ...smp, duelWinner: finalRes.winner, g1EvScore: Number(g1Top?.bestScore || 0) })),
        g2Samples: [
          ...(g2Res?.azSamples || []).map((smp) => ({ ...smp, duelWinner: finalRes.winner, g2EvScore: Number(g2Res?.evScore || 0) })),
          ...(t3Res?.azSamples || []).map((smp) => ({ ...smp, duelWinner: finalRes.winner, g2EvScore: Number(t3Res?.evScore || 0) })),
        ],
      };
    }
    return out;
  }

  close() {
    this.g1Pool.close();
    this.g2Pool.close();
    this.arenaPool.close();
  }
}
