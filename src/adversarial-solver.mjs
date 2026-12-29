// Mathematical Adversarial Expectiminimax Solver + Self-Play TD Feature Learner
// Models a 2-player zero-sum game:
//   MAX (Player) chooses micro-play units to maximize endboard interruptions
//   MIN (Optimal Opponent) chooses WHEN to fire each handtrap in subset T to minimize endboard interruptions!
// Evaluates across 0-HT, 1-HT, and 2-HT Meta Handtrap distributions to discover:
//   1. True resilient optimal lines (e.g., baiting Ash/Imperm before committing Normal Summon)
//   2. Exact deck chokepoints (which step each handtrap hurts most)
//   3. Learned linear state-value weights theta (Ridge / TD-fitted over simulated hands) for instant evaluation!

import fs from "node:fs";
import path from "node:path";
import {
  buildDeckMeta,
  createInitialState,
  canRunUnit,
  applyUnit,
  applyHandtrap,
  scoreBoard,
} from "./state-planner.mjs";
import { buildMetaHandtrapDistribution } from "./meta-weights.mjs";

// Real Master Duel Meta Usage-Weighted Scenarios (computed via exact Hypergeometric opening-hand math!)
export const META_DISTRIBUTION = buildMetaHandtrapDistribution();
export const META_HT_SCENARIOS = META_DISTRIBUTION.scenarios;

// Judge-accurate check whether a specific handtrap can legally be activated on THIS unit at THIS exact state!
// Guarantees we NEVER suggest impossible handtraps (e.g., Bystial on Lukias, Impulse on Arthalion/Lukias, etc.)!
export function canOpponentFireHt(state, unit, ht) {
  if (!unit || unit.category === "set") return false;
  const id = unit.id || "";
  const eff = unit.effects || {};
  const req = unit.requires || {};
  const ss = unit.specialSummons != null ? unit.specialSummons : Math.max(0, (unit.summons || 0) - (unit.needsNormalSummon ? 1 : 0));
  const ed = unit.edDeckSummons != null ? unit.edDeckSummons : ((eff.extraToField?.length || 0) + (eff.deckToField?.length || 0));
  const handSum =
    unit.handSummons != null
      ? unit.handSummons
      : (unit.needsNormalSummon ? 1 : 0) + (id.startsWith("ss_walbaz") || id === "ss_cartesia_hand" ? 1 : 0);
  const gySum =
    unit.gySummons != null
      ? unit.gySummons
      : (eff.gyToField?.length || 0) + (id === "ns_ecclesia_walbaz_cartesia" ? 1 : 0);
  const controlsAnyCard = (state.field?.length || 0) > 0 || (state.st?.length || 0) > 0;
  const activatesOnFieldMonster =
    Boolean(unit.needsNormalSummon && id !== "ns_cartesia") ||
    (Boolean(req.field?.length) && unit.category !== "link") ||
    id === "ss_walbaz_albion_cartesia" ||
    Boolean((unit.hopt || []).includes("arthalion_bounce"));
  const usedHandOrGyMonEffect = (state.usedHopt || []).some((h) =>
    ["faimena_fuse", "walbaz_ss", "urgula_return", "shrouded_act", "lukias_set", "urgula_set", "mululu_set", "pan_set", "faimena_set"].includes(h)
  );

  if (ht === "maxx_c") {
    return !state.floodgates.includes("maxx_c") && ss > 0;
  }
  if (ht === "fuwalos") {
    return !state.floodgates.includes("fuwalos") && ed > 0;
  }
  if (ht === "purulia") {
    // Mulcharmy Purulia: draws on Normal or Special Summon from the HAND
    return !state.floodgates.includes("purulia") && handSum > 0;
  }
  if (ht === "meowls") {
    // Mulcharmy Meowls: draws on Special Summon from GY or Banishment
    return !state.floodgates.includes("meowls") && gySum > 0;
  }
  if (ht === "nibiru") {
    return state.summonCount >= 5 || state.summonCount + (unit.summons || 0) >= 5;
  }
  if (ht === "droll") {
    return Boolean(unit.usesSearch) && !state.floodgates.includes("droll");
  }
  if (ht === "ash") {
    // Ash Blossom: adds from Deck, SS from Deck, or sends from Deck to GY
    return (
      Boolean(unit.usesSearch) ||
      Boolean(unit.onHandtrap?.ash) ||
      id.startsWith("rahu_") ||
      id.startsWith("branded_fusion") ||
      id === "verte_mirrorjade" ||
      id === "ss_walbaz_albion_cartesia" ||
      id === "ns_walbaz_ecclesia_cartesia" ||
      id === "ns_ecclesia_walbaz_cartesia" ||
      id === "shrouded_send_albaz"
    );
  }
  if (ht === "purge") {
    // Dominus Purge: negates effects that ADD from Deck to Hand (and spell/NS is on field so opp controls a card!)
    return Boolean(unit.usesSearch);
  }
  if (ht === "imperm") {
    // Imperm / Veiler / Mourner: negates a monster effect activated ON FIELD
    return activatesOnFieldMonster;
  }
  if (ht === "ogre" || ht === "harmonia") {
    // Ghost Ogre & Fydraulis Harmonia: trigger when a monster YOU CONTROL activates its effect on the field -> destroys monster!
    return activatesOnFieldMonster;
  }
  if (ht === "impulse") {
    // Dominus Impulse: requires opp to control a card (on-field Spell/Monster always satisfies; hand Faimena requires existing card on field/S/T!)
    // Negates activated effects that Special Summon (NOT inherent Link/SS, NOT Lukias search, NOT Arthalion bounce!)
    if (ss <= 0 || unit.category === "link" || id === "ss_cartesia_hand" || id === "ss_walbaz_albion_body" || id === "ss_walbaz_dogma_safe") {
      return false;
    }
    if (id.startsWith("faimena_") && !controlsAnyCard) return false;
    return true;
  }
  if (ht === "bystial") {
    // Ghost Belle / Bystials / D.D. Crow: ONLY legal on GY revives/returns/triggers — NEVER on NS Lukias or Ketu or Rahu!
    return Boolean(unit.onHandtrap?.bystial) || Boolean(req.gy?.length);
  }
  const triggersHandOrGyMonster =
    id.startsWith("faimena_") ||
    id.startsWith("ss_walbaz_") ||
    id.startsWith("urgula_gy_") ||
    id === "shrouded_send_albaz" ||
    Boolean(eff.autoSetDracotail) ||
    Boolean(eff.autoSetTraps);

  if (ht === "izuna") {
    // K9-17 Izuna: Quick Effect SS from hand during Main Phase if opp activates a monster effect in HAND or GY!
    // Sends K9-ØØ Lupis -> Lupis SS -> persistent open Rank-5 threat (Ripper OR N.As.H. Knight)!
    return !state.floodgates.includes("izuna_live") && triggersHandOrGyMonster;
  }
  if (ht === "izuna_ripper") {
    // Spending active Izuna+Lupis as K9-17 "Ripper" to negate a hand/GY monster effect!
    return state.floodgates.includes("izuna_live") && triggersHandOrGyMonster;
  }
  if (ht === "izuna_nash") {
    // Spending active Izuna+Lupis as N.As.H. Knight to non-destructively attach 1 face-up monster!
    const willHaveFieldMon = (state.field?.length || 0) > 0 || (eff.handToField?.length || 0) > 0 || (eff.extraToField?.length || 0) > 0 || (eff.deckToField?.length || 0) > 0 || (eff.gyToField?.length || 0) > 0;
    return state.floodgates.includes("izuna_live") && willHaveFieldMon;
  }
  if (ht === "griffoh") {
    // Griffoh -> Mind Shuffle -> Skull Archfiend -> BLS Soldier of Light & Darkness (Turn-0 Banish 1 card you control!)
    // Legal whenever this step leaves a card on field or S/T (works even on inherent summons like NS Cartesia / Link S:P / Verte!)
    const willHaveControl =
      (state.field?.length || 0) > 0 ||
      (state.st?.length || 0) > 0 ||
      (eff.handToField?.length || 0) > 0 ||
      (eff.extraToField?.length || 0) > 0 ||
      (eff.deckToField?.length || 0) > 0 ||
      (eff.gyToField?.length || 0) > 0 ||
      Boolean(eff.autoSetDracotail) ||
      Boolean(eff.autoSetTraps) ||
      (eff.setCard?.length || 0) > 0;
    return willHaveControl;
  }
  if (ht === "spark") {
    // Dominus Spark: legal only if a hand/GY monster effect activated this turn AND player has/summons a field monster!
    const willHaveFieldMon = (state.field?.length || 0) > 0 || (eff.handToField?.length || 0) > 0 || (eff.extraToField?.length || 0) > 0;
    return usedHandOrGyMonEffect && willHaveFieldMon && activatesOnFieldMonster;
  }
  return false;
}

function fastStateHash(state, remHtsKey) {
  return (
    remHtsKey +
    "#" +
    state.hand.slice().sort().join(",") +
    "|" +
    state.field.slice().sort().join(",") +
    "|" +
    state.st.slice().sort().join(",") +
    "|" +
    state.gy.slice().sort().join(",") +
    "|" +
    state.usedHopt.slice().sort().join(",") +
    "|" +
    (state.normalSummonUsed ? 1 : 0) +
    (state.fusionLocked ? 1 : 0) +
    Math.min(5, state.summonCount) +
    state.floodgates.join("")
  );
}

// Memoized Two-Player Expectiminimax Solver for a fixed opponent handtrap set `remHts`!
// Returns { value, intCount, worstChokepoint: { unitId, unitLabel, ht, drop } | null, bestPath }
function solveAgainstHandtraps(state, remHts, playSet, deckMeta, artIndex, depth, memo, budget) {
  const sortedHts = remHts.slice().sort();
  const htKey = sortedHts.join("+");
  const hKey = `${depth}:${fastStateHash(state, htKey)}`;
  if (memo.has(hKey)) return memo.get(hKey);

  const curBoard = scoreBoard(state, playSet, deckMeta, artIndex);
  // Base option: stop playing here (pass turn with current board!)
  let best = {
    value: curBoard.score,
    intCount: curBoard.intCount,
    board: curBoard,
    path: [],
    chokepoint: null,
  };

  if (depth <= 0 || budget.nodes <= 0) {
    memo.set(hKey, best);
    return best;
  }

  const legalUnits = (playSet.units || []).filter((u) => canRunUnit(state, u, deckMeta));
  if (legalUnits.length === 0) {
    memo.set(hKey, best);
    return best;
  }

  // Evaluate each candidate player action (MAX node)
  for (const unit of legalUnits) {
    if (budget.nodes <= 0) break;
    budget.nodes--;

    // Branch 1: Opponent holds all remaining handtraps (lets this unit resolve cleanly!)
    const resolvedState = applyUnit(state, unit, deckMeta);
    let outcome = solveAgainstHandtraps(resolvedState, sortedHts, playSet, deckMeta, artIndex, depth - 1, memo, budget);
    let worstVal = outcome.value;
    let worstInt = outcome.intCount;
    let worstBoard = outcome.board;
    let worstPath = [unit.label, ...outcome.path];
    let worstChokepoint = outcome.chokepoint;

    const cleanVal = worstVal;

    // Branch 2 (MIN node): Optimal opponent can choose to fire ANY legal handtrap from `sortedHts` RIGHT HERE!
    const triedHts = new Set();
    for (let i = 0; i < sortedHts.length; i++) {
      const ht = sortedHts[i];
      if (triedHts.has(ht)) continue;
      triedHts.add(ht);
      if (!canOpponentFireHt(state, unit, ht)) continue;

      const nextHts = sortedHts.slice(0, i).concat(sortedHts.slice(i + 1));
      let afterHtState;

      if (ht === "nibiru") {
        // Opponent fires Nibiru right AFTER the 5th summon resolves!
        const baseForNib = state.summonCount >= 5 ? state : resolvedState;
        afterHtState = applyHandtrap(baseForNib, unit, "nibiru", deckMeta).nextState;
      } else if (ht === "maxx_c" || ht === "fuwalos" || ht === "purulia" || ht === "meowls" || ht === "izuna") {
        // Opponent chains Maxx C / Mulcharmy / K9-17 Izuna (+ Lupis): action resolves, persistent threat activates!
        afterHtState = applyHandtrap(resolvedState, unit, ht, deckMeta).nextState;
      } else {
        // Ash / Purge / Imperm / Droll / Ogre / Harmonia (Malong/Packbit) / Griffoh (BLS Banish) / Impulse / Spark / Bystial
        afterHtState = applyHandtrap(state, unit, ht, deckMeta).nextState;
      }

      const htOutcome = solveAgainstHandtraps(afterHtState, nextHts, playSet, deckMeta, artIndex, depth - 1, memo, budget);
      if (htOutcome.value < worstVal) {
        worstVal = htOutcome.value;
        worstInt = htOutcome.intCount;
        worstBoard = htOutcome.board;
        worstPath = [`${unit.label} [hit by ${ht.toUpperCase()}]`, ...htOutcome.path];
        worstChokepoint = {
          unitId: unit.id,
          unitLabel: unit.label,
          ht,
          drop: Number((cleanVal - htOutcome.value).toFixed(2)),
        };
      }
    }

    if (worstVal > best.value || (worstVal === best.value && worstPath.length < best.path.length)) {
      best = {
        value: worstVal,
        intCount: worstInt,
        board: worstBoard,
        path: worstPath,
        chokepoint: worstChokepoint,
      };
    }
  }

  memo.set(hKey, best);
  return best;
}

// Extract numeric feature vector phi(state) for the lightweight mathematical ML state-value model!
export function extractStateFeatures(state, deckMeta) {
  const used = new Set(state.usedHopt || []);
  const countHand = (rx) => state.hand.filter((c) => rx.test(c)).length;
  const hasAny = (list, rx) => list.some((c) => rx.test(c));

  return [
    1.0, // bias
    state.normalSummonUsed ? 0 : 1,
    state.fusionLocked ? 1 : 0,
    Math.min(6, state.summonCount) / 6.0,
    state.floodgates.includes("droll") ? 1 : 0,
    state.floodgates.includes("maxx_c") ? 1 : 0,
    Math.min(6, state.hand.length) / 6.0,
    countHand(/dracotail lukias/i),
    countHand(/dracotail faimena/i),
    countHand(/dracotail urgula/i),
    countHand(/dracotail mululu/i),
    countHand(/dracotail pan/i),
    countHand(/ketu dracotail/i) + (hasAny(state.st, /ketu/i) ? 1 : 0),
    countHand(/rahu dracotail/i) + (hasAny(state.st, /rahu/i) ? 1 : 0),
    countHand(/fallen of the white dragon/i),
    countHand(/branded fusion/i),
    hasAny(state.field, /secreterion/i) ? 1 : 0,
    hasAny(state.field, /s:p little knight/i) ? 1 : 0,
    hasAny(state.field, /mirrorjade/i) ? 1 : 0,
    hasAny(state.field, /gulamel/i) ? 1 : 0,
    hasAny(state.field, /arthalion/i) ? 1 : 0,
    hasAny(state.field, /verte/i) ? 1 : 0,
    state.st.filter((c) => /flame|horn|sting|fallen & the virtuous/i.test(c)).length / 4.0,
    used.has("ketu_act") ? 1 : 0,
    used.has("rahu_act") ? 1 : 0,
    used.has("lukias_search") ? 1 : 0,
    used.has("faimena_fuse") ? 1 : 0,
    used.has("urgula_return") ? 1 : 0,
    used.has("walbaz_ss") ? 1 : 0,
  ];
}

export function predictLearnedValue(state, deckMeta, model) {
  if (!model?.weights || model.weights.length === 0) return null;
  const phi = extractStateFeatures(state, deckMeta);
  let sum = 0;
  for (let i = 0; i < Math.min(phi.length, model.weights.length); i++) {
    sum += phi[i] * model.weights[i];
  }
  return Number(Math.max(0, sum).toFixed(2));
}

// Evaluate ONE candidate immediate unit adversarially across 0-HT, 1-HT, and 2-HT meta scenarios!
export function evaluateUnitAdversarially(state, firstUnit, playSet, deckMeta, artIndex, opts = {}) {
  const { depth = 5, maxNodesPerScenario = 140, includeTwoHt = true } = opts;
  const scenarios = includeTwoHt ? META_HT_SCENARIOS : META_HT_SCENARIOS.filter((s) => s.count <= 1);

  const afterFirst = applyUnit(state, firstUnit, deckMeta);
  const memo = new Map();

  let evWeighted = 0;
  let wTotal = 0;
  let zeroHtInt = 0;
  let zeroHtScore = 0;
  let zeroHtBoard = null;
  let zeroHtPath = [];

  let oneHtSum = 0;
  let oneHtW = 0;
  let twoHtSum = 0;
  let twoHtW = 0;

  const htBreakdown = [];
  let worstChokepoint = null;
  let worstDrop = 0;

  for (const sc of scenarios) {
    const budget = { nodes: maxNodesPerScenario };

    // Account for opponent firing a handtrap RIGHT ON `firstUnit` vs holding for later!
    const cleanRes = solveAgainstHandtraps(afterFirst, sc.hts, playSet, deckMeta, artIndex, depth - 1, memo, budget);
    let minVal = cleanRes.value;
    let minInt = cleanRes.intCount;
    let minBoard = cleanRes.board;
    let minChoke = cleanRes.chokepoint;

    if (sc.count === 0) {
      zeroHtInt = cleanRes.intCount;
      zeroHtScore = cleanRes.value;
      zeroHtBoard = cleanRes.board;
      zeroHtPath = [firstUnit.label, ...cleanRes.path];
    } else {
      const tried = new Set();
      for (let i = 0; i < sc.hts.length; i++) {
        const ht = sc.hts[i];
        if (tried.has(ht)) continue;
        tried.add(ht);
        if (!canOpponentFireHt(state, firstUnit, ht)) continue;

        const restHts = sc.hts.slice(0, i).concat(sc.hts.slice(i + 1));
        let afterHt;
        if (ht === "nibiru") {
          const base = state.summonCount >= 5 ? state : afterFirst;
          afterHt = applyHandtrap(base, firstUnit, "nibiru", deckMeta).nextState;
        } else if (ht === "maxx_c" || ht === "fuwalos" || ht === "purulia" || ht === "meowls" || ht === "izuna") {
          afterHt = applyHandtrap(afterFirst, firstUnit, ht, deckMeta).nextState;
        } else {
          afterHt = applyHandtrap(state, firstUnit, ht, deckMeta).nextState;
        }

        const r = solveAgainstHandtraps(afterHt, restHts, playSet, deckMeta, artIndex, depth - 1, memo, { nodes: maxNodesPerScenario });
        if (r.value < minVal) {
          minVal = r.value;
          minInt = r.intCount;
          minBoard = r.board;
          minChoke = {
            unitId: firstUnit.id,
            unitLabel: firstUnit.label,
            ht,
            drop: Number((zeroHtScore - r.value).toFixed(2)),
          };
        }
      }
    }

    evWeighted += sc.weight * minVal;
    wTotal += sc.weight;

    if (sc.count === 1) {
      oneHtSum += sc.weight * minInt;
      oneHtW += sc.weight;
      htBreakdown.push({
        ht: sc.id,
        label: sc.label,
        survivingInt: minInt,
        survivingScore: Number(minVal.toFixed(2)),
        chokepoint: minChoke?.unitLabel || null,
      });
      if (minChoke && minChoke.drop > worstDrop) {
        worstDrop = minChoke.drop;
        worstChokepoint = minChoke;
      }
    } else if (sc.count === 2) {
      twoHtSum += sc.weight * minInt;
      twoHtW += sc.weight;
    }
  }

  return {
    metaEV: Number((evWeighted / Math.max(1e-6, wTotal)).toFixed(2)),
    zeroHtInt,
    zeroHtScore: Number(zeroHtScore.toFixed(2)),
    oneHtAvgInt: oneHtW > 0 ? Number((oneHtSum / oneHtW).toFixed(1)) : zeroHtInt,
    twoHtAvgInt: twoHtW > 0 ? Number((twoHtSum / twoHtW).toFixed(1)) : zeroHtInt,
    zeroHtBoard,
    zeroHtPath,
    worstChokepoint,
    htBreakdown,
  };
}

// Deal a random 5-card opening hand from the actual 40-card Main Deck
function sampleOpeningHand(deck) {
  const pool = [];
  for (const c of deck.mainDeck || []) {
    for (let i = 0; i < (c.count || 1); i++) pool.push(c.name);
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, 5);
}

// Solve linear ridge regression (X^T X + lambda I) w = X^T y using Gaussian elimination
function fitRidgeRegression(X, y, lambda = 1.5) {
  const n = X.length;
  const d = X[0].length;
  const A = Array.from({ length: d }, () => new Float64Array(d));
  const b = new Float64Array(d);

  for (let i = 0; i < n; i++) {
    const row = X[i];
    const yi = y[i];
    for (let j = 0; j < d; j++) {
      b[j] += row[j] * yi;
      const rj = row[j];
      if (rj === 0) continue;
      for (let k = j; k < d; k++) A[j][k] += rj * row[k];
    }
  }
  for (let j = 0; j < d; j++) {
    A[j][j] += lambda;
    for (let k = 0; k < j; k++) A[j][k] = A[k][j];
  }

  // Gauss-Jordan elimination
  const aug = A.map((row, i) => {
    const r = new Float64Array(d + 1);
    r.set(row);
    r[d] = b[i];
    return r;
  });

  for (let col = 0; col < d; col++) {
    let pivot = col;
    for (let r = col + 1; r < d; r++) {
      if (Math.abs(aug[r][col]) > Math.abs(aug[pivot][col])) pivot = r;
    }
    [aug[col], aug[pivot]] = [aug[pivot], aug[col]];
    const diag = aug[col][col] || 1e-8;
    for (let k = col; k <= d; k++) aug[col][k] /= diag;
    for (let r = 0; r < d; r++) {
      if (r === col) continue;
      const f = aug[r][col];
      if (f === 0) continue;
      for (let k = col; k <= d; k++) aug[r][k] -= f * aug[col][k];
    }
  }

  return Array.from({ length: d }, (_, i) => Number(aug[i][d].toFixed(4)));
}

// Monte Carlo Adversarial Trainer: deals N random hands, solves optimal lines vs 0/1/2 HTs,
// aggregates exact deck-wide chokepoints, starter EV rankings, and fits the Ridge state-value model!
export function trainAdversarialModel({ deck, playSet, artIndex = {}, numHands = 200 }) {
  const t0 = Date.now();
  const deckMeta = buildDeckMeta(deck);

  const X = [];
  const y = [];

  const chokepointStats = new Map(); // key: `${ht}|${unitLabel}` -> { ht, unitLabel, hits, totalDrop }
  const starterStats = new Map();    // key: unitId -> { id, label, seen, pickedBest, sumEV, sum0, sum1, sum2 }

  let playableHands = 0;
  let sumZeroInt = 0;
  let sumOneInt = 0;
  let sumTwoInt = 0;
  let sumEV = 0;

  for (let h = 0; h < numHands; h++) {
    const hand = sampleOpeningHand(deck);
    const state = createInitialState(hand, deck);
    const legalFirst = (playSet.units || []).filter((u) => canRunUnit(state, u, deckMeta));
    if (legalFirst.length === 0) {
      X.push(extractStateFeatures(state, deckMeta));
      y.push(0);
      continue;
    }

    playableHands++;
    let bestOpt = null;
    const evals = [];

    for (const u of legalFirst) {
      const ev = evaluateUnitAdversarially(state, u, playSet, deckMeta, artIndex, {
        depth: 5,
        maxNodesPerScenario: 90,
        includeTwoHt: true,
      });
      evals.push({ unit: u, ev });
      if (!bestOpt || ev.metaEV > bestOpt.ev.metaEV) bestOpt = { unit: u, ev };

      if (!starterStats.has(u.id)) {
        starterStats.set(u.id, { id: u.id, label: u.label, seen: 0, pickedBest: 0, sumEV: 0, sum0: 0, sum1: 0, sum2: 0 });
      }
      const stRec = starterStats.get(u.id);
      stRec.seen++;
      stRec.sumEV += ev.metaEV;
      stRec.sum0 += ev.zeroHtInt;
      stRec.sum1 += ev.oneHtAvgInt;
      stRec.sum2 += ev.twoHtAvgInt;
    }

    if (bestOpt) {
      starterStats.get(bestOpt.unit.id).pickedBest++;
      sumZeroInt += bestOpt.ev.zeroHtInt;
      sumOneInt += bestOpt.ev.oneHtAvgInt;
      sumTwoInt += bestOpt.ev.twoHtAvgInt;
      sumEV += bestOpt.ev.metaEV;

      X.push(extractStateFeatures(state, deckMeta));
      y.push(bestOpt.ev.metaEV);

      // Also add post-first-step training sample
      const s1 = applyUnit(state, bestOpt.unit, deckMeta);
      X.push(extractStateFeatures(s1, deckMeta));
      y.push(bestOpt.ev.metaEV);

      // Record exact chokepoints discovered against this optimal line!
      for (const hb of bestOpt.ev.htBreakdown || []) {
        if (!hb.chokepoint) continue;
        const drop = Math.max(0, bestOpt.ev.zeroHtInt - hb.survivingInt);
        if (drop <= 0) continue;
        const ck = `${hb.ht}|${hb.chokepoint}`;
        if (!chokepointStats.has(ck)) {
          chokepointStats.set(ck, { ht: hb.ht, htLabel: hb.label, step: hb.chokepoint, hits: 0, totalIntDrop: 0 });
        }
        const rec = chokepointStats.get(ck);
        rec.hits++;
        rec.totalIntDrop += drop;
      }
    }
  }

  const weights = X.length >= 10 ? fitRidgeRegression(X, y, 2.0) : [];

  const chokepoints = [...chokepointStats.values()]
    .map((c) => ({
      ...c,
      avgIntDrop: Number((c.totalIntDrop / c.hits).toFixed(2)),
      dangerScore: Number(((c.hits / Math.max(1, playableHands)) * (c.totalIntDrop / c.hits)).toFixed(2)),
    }))
    .sort((a, b) => b.dangerScore - a.dangerScore)
    .slice(0, 12);

  const starterRankings = [...starterStats.values()]
    .map((s) => ({
      id: s.id,
      label: s.label,
      seen: s.seen,
      winRatePct: Math.round((s.pickedBest / Math.max(1, s.seen)) * 100),
      avgMetaEV: Number((s.sumEV / s.seen).toFixed(2)),
      avg0HtInt: Number((s.sum0 / s.seen).toFixed(2)),
      avg1HtInt: Number((s.sum1 / s.seen).toFixed(2)),
      avg2HtInt: Number((s.sum2 / s.seen).toFixed(2)),
    }))
    .sort((a, b) => b.avgMetaEV - a.avgMetaEV);

  return {
    deckId: deck.id,
    trainedAt: new Date().toISOString(),
    elapsedMs: Date.now() - t0,
    numHands,
    playableRatePct: Math.round((playableHands / Math.max(1, numHands)) * 100),
    avgMetaEV: Number((sumEV / Math.max(1, playableHands)).toFixed(2)),
    avg0HtInt: Number((sumZeroInt / Math.max(1, playableHands)).toFixed(2)),
    avg1HtInt: Number((sumOneInt / Math.max(1, playableHands)).toFixed(2)),
    avg2HtInt: Number((sumTwoInt / Math.max(1, playableHands)).toFixed(2)),
    chokepoints,
    starterRankings,
    weights,
  };
}

export function saveModel(modelsDir, model) {
  fs.mkdirSync(modelsDir, { recursive: true });
  fs.writeFileSync(path.join(modelsDir, `${model.deckId}-model.json`), JSON.stringify(model, null, 2), "utf8");
}

export function loadModel(modelsDir, deckId) {
  const p = path.join(modelsDir, `${deckId}-model.json`);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}
