// Exact Multivariate Hypergeometric Stochastic Draw & Unbrick Estimator
// Models deck-thinned draws (Magicians' Souls, Witchcrafter Seed bounce+mulligan, Pittore, Dugares, etc.):
//  - Strictly excludes Going-2nd-only Mulcharmys (Fuwalos / Purulia / Meowls) as Turn-1 drawn interruptions
//  - Strictly deduplicates HOPT interruptions (Ash, Forbidden Crown, Droll, Nibiru, Maxx "C", etc.) against BOTH
//    cards already held/set AND duplicate copies drawn in the same multi-draw!
//  - Stacks non-HOPT interruptions (Infinite Impermanence, Effect Veiler) across multiple copies!
//  - Outputs EXACT: certainInt, medianInt (P50), expectedInt (mean), ceilingInt (P90), drawScoreEV, ceilingScoreP90,
//    and unbrickProb (exact hypergeometric probability of hitting >=1 live starter on brick/low-INT hands!).

function norm(s) {
  return String(s || "").trim().toLowerCase();
}

// Going-1st live non-engine / settable interruption specs when drawn into hand
const DRAWABLE_INT_SPECS = new Map([
  ['maxx "c"', { int: 2, score: 2.05, hopt: true, label: 'Maxx "C"' }],
  ["forbidden crown", { int: 1, score: 1.45, hopt: true, label: "Forbidden Crown" }],
  ["forbidden droplet", { int: 1, score: 1.35, hopt: true, label: "Forbidden Droplet" }],
  ["ash blossom & joyous spring", { int: 1, score: 1.25, hopt: true, label: "Ash Blossom" }],
  ["infinite impermanence", { int: 1, score: 1.20, hopt: false, label: "Imperm" }],
  ["effect veiler", { int: 1, score: 1.12, hopt: false, label: "Veiler" }],
  ["droll & lock bird", { int: 1, score: 1.15, hopt: true, label: "Droll" }],
  ["nibiru, the primal being", { int: 1, score: 1.15, hopt: true, label: "Nibiru" }],
  ["ghost ogre & snow rabbit", { int: 1, score: 1.10, hopt: true, label: "Ghost Ogre" }],
  ["ghost belle & haunted mansion", { int: 1, score: 1.05, hopt: true, label: "Ghost Belle" }],
  ["ghost mourner & moonlit chill", { int: 1, score: 1.05, hopt: true, label: "Mourner" }],
  ["fydraulis harmonia", { int: 1, score: 1.25, hopt: true, label: "Harmonia" }],
  ["k9-17 izuna", { int: 1, score: 1.25, hopt: true, label: "Izuna" }],
  ["griffoh", { int: 1, score: 1.30, hopt: true, label: "Griffoh/BLS" }],
  ["dominus impulse", { int: 1, score: 1.25, hopt: true, label: "Impulse" }],
  ["dominus purge", { int: 1, score: 1.15, hopt: true, label: "Purge" }],
  ["dominus spark", { int: 1, score: 1.15, hopt: true, label: "Spark" }],
  ["bystial magnamhut", { int: 1, score: 1.10, hopt: true, label: "Magnamhut" }],
  ["bystial druiswurm", { int: 1, score: 1.10, hopt: true, label: "Druiswurm" }],
  ["synchro emergency", { int: 1, score: 1.40, hopt: true, label: "Synchro Emergency" }],
  ["verre magic - lacrima of light", { int: 1, score: 1.35, hopt: true, label: "Lacrima (Set)" }],
  ["witchcrafter celebration", { int: 1, score: 1.20, hopt: true, label: "Celebration (Set)", needsWcField: true }],
  ["witchcrafter distortion", { int: 2, score: 2.15, hopt: true, label: "Distortion (Set)", needsLv5Wc: true }],
  ["the fallen & the virtuous", { int: 1, score: 1.30, hopt: true, label: "Fallen & Virtuous" }],
  ["dracotail flame", { int: 1, score: 1.20, hopt: true, label: "Dracotail Flame" }],
  ["dracotail horn", { int: 1, score: 1.15, hopt: true, label: "Dracotail Horn" }],
  ["dracotail sting", { int: 1, score: 1.15, hopt: true, label: "Dracotail Sting" }],
]);

// Explicitly excluded Going 1st (dead if you control a board!)
const GOING_SECOND_ONLY = new Set([
  "mulcharmy fuwalos",
  "mulcharmy purulia",
  "mulcharmy meowls",
]);

// Precomputed small binomial table nCk up to 64 choose 8
const BINOM = [];
for (let n = 0; n <= 65; n++) {
  BINOM[n] = new Float64Array(10);
  BINOM[n][0] = 1;
  for (let k = 1; k <= Math.min(n, 9); k++) {
    BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}

function nCk(n, k) {
  if (k < 0 || k > n) return 0;
  if (n <= 65 && k <= 9) return BINOM[n][k];
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

// Identify deck-specific live starters for unbrick probability
const STARTER_CACHE = new WeakMap();
export function getStarterSet(playSet) {
  if (!playSet) return new Set();
  if (STARTER_CACHE.has(playSet)) return STARTER_CACHE.get(playSet);
  const starters = new Set();
  for (const u of playSet.units || []) {
    if (u.category === "starter") {
      if (u.card) starters.add(norm(u.card));
      for (const h of u.requires?.hand || []) {
        if (!h.startsWith("TAG:")) starters.add(norm(h));
      }
    }
  }
  STARTER_CACHE.set(playSet, starters);
  return starters;
}

/**
 * Exact multivariate hypergeometric draw distribution over remaining cards in state.deck!
 * Returns:
 *   certainInt, medianInt, expectedInt, ceilingInt (P90),
 *   drawIntEV, drawScoreEV, ceilingScoreP90, unbrickProb,
 *   remainingDeckSize, liveIntCardsInDeck, effectiveDraws, topDrawTargets
 */
export function estimateDrawValue(state, baseBoard, playSet) {
  const rawDraws = Math.min(6, Math.max(0, (state.drawCount || 0) + (state.mulliganCount || 0)));
  const certainInt = baseBoard.intCount || 0;
  const certainScore = baseBoard.score || 0;

  if (rawDraws <= 0) {
    return {
      effectiveDraws: 0,
      certainInt,
      medianInt: certainInt,
      expectedInt: certainInt,
      ceilingInt: certainInt,
      drawIntEV: 0,
      drawScoreEV: 0,
      ceilingScoreP90: certainScore,
      unbrickProb: 0,
      remainingDeckSize: Object.values(state.deck || {}).reduce((s, c) => s + Math.max(0, c), 0),
      liveIntCardsInDeck: 0,
      topDrawTargets: [],
    };
  }

  // Cards already owned in hand or ST (HOPT cards already owned give +0 INT if drawn again!)
  const ownedNorm = new Set();
  for (const c of state.hand || []) ownedNorm.add(norm(c));
  for (const c of state.st || []) ownedNorm.add(norm(c.replace(/\s*\(Set\)$/i, "")));

  const hasWcField = (state.field || []).some((f) => /witchcrafter|maid of endymion/i.test(f));
  const hasLv5Wc = (state.field || []).some((f) => /vice-madame|pupils|madame verre|haine|marka/i.test(f));
  const starterSet = getStarterSet(playSet);

  // Build exact remaining deck buckets
  let totalCards = 0;
  let nonHoptCopies = 0;
  let nonHoptScoreSum = 0;
  const hoptBuckets = []; // { name, label, copies, int, score }
  let starterCopies = 0;
  let liveIntCardsInDeck = 0;

  for (const [cardName, rawCnt] of Object.entries(state.deck || {})) {
    const cnt = Math.max(0, rawCnt || 0);
    if (cnt === 0) continue;
    totalCards += cnt;
    const k = norm(cardName);
    if (starterSet.has(k) && !ownedNorm.has(k)) starterCopies += cnt;
    if (GOING_SECOND_ONLY.has(k)) continue;

    const spec = DRAWABLE_INT_SPECS.get(k);
    if (!spec) continue;
    if (spec.needsWcField && !hasWcField) continue;
    if (spec.needsLv5Wc && !hasLv5Wc) continue;

    if (spec.hopt) {
      // Strictly deduplicate against cards already held/set!
      if (ownedNorm.has(k)) continue;
      hoptBuckets.push({ name: cardName, label: spec.label, copies: cnt, int: spec.int, score: spec.score });
      liveIntCardsInDeck += cnt;
    } else {
      // Non-HOPT (e.g. Infinite Impermanence, Effect Veiler) stacks across copies!
      nonHoptCopies += cnt;
      nonHoptScoreSum += cnt * spec.score;
      liveIntCardsInDeck += cnt;
    }
  }

  const D = Math.min(rawDraws, totalCards);
  if (D <= 0 || totalCards <= 0) {
    return {
      effectiveDraws: 0,
      certainInt,
      medianInt: certainInt,
      expectedInt: certainInt,
      ceilingInt: certainInt,
      drawIntEV: 0,
      drawScoreEV: 0,
      ceilingScoreP90: certainScore,
      unbrickProb: 0,
      remainingDeckSize: totalCards,
      liveIntCardsInDeck,
      topDrawTargets: [],
    };
  }

  // Exact hypergeometric unbrick probability: P(hit >= 1 live starter in D draws)
  const totalWays = nCk(totalCards, D);
  const unbrickProb =
    starterCopies > 0 && totalWays > 0
      ? Math.max(0, Math.min(1, 1 - nCk(totalCards - starterCopies, D) / totalWays))
      : 0;

  // Build exact multivariate hypergeometric DP over:
  //   1. Each HOPT bucket (taking >=1 copy adds spec.int ONCE; 2nd/3rd copy adds +0!)
  //   2. Non-HOPT bucket (taking c copies adds +c INT and +c * avgNonHoptScore!)
  //   3. Remaining dead/Mulcharmy/owned-HOPT cards (adds +0 INT!)
  const maxIntAdd = 8;
  const stride = maxIntAdd + 1;
  // dpWays[d * stride + addInt], dpScore[d * stride + addInt]
  let dpWays = new Float64Array((D + 1) * stride);
  let dpScore = new Float64Array((D + 1) * stride);
  dpWays[0] = 1;

  // 1) Process each HOPT bucket
  for (const b of hoptBuckets) {
    const nextWays = new Float64Array((D + 1) * stride);
    const nextScore = new Float64Array((D + 1) * stride);
    const maxTake = Math.min(b.copies, D);
    for (let d = 0; d <= D; d++) {
      for (let inc = 0; inc <= maxIntAdd; inc++) {
        const w = dpWays[d * stride + inc];
        if (w === 0) continue;
        const sc = dpScore[d * stride + inc];
        for (let take = 0; take <= maxTake && d + take <= D; take++) {
          const mult = nCk(b.copies, take);
          const addI = take > 0 ? b.int : 0; // STRICT HOPT DEDUPLICATION!
          const addS = take > 0 ? b.score : 0;
          const nIdx = (d + take) * stride + Math.min(maxIntAdd, inc + addI);
          nextWays[nIdx] += w * mult;
          nextScore[nIdx] += (sc + w * addS) * mult;
        }
      }
    }
    dpWays = nextWays;
    dpScore = nextScore;
  }

  // 2) Process non-HOPT stackable interrupts (Imperm, Veiler)
  if (nonHoptCopies > 0) {
    const avgNonHoptScore = nonHoptScoreSum / nonHoptCopies;
    const nextWays = new Float64Array((D + 1) * stride);
    const nextScore = new Float64Array((D + 1) * stride);
    const maxTake = Math.min(nonHoptCopies, D);
    for (let d = 0; d <= D; d++) {
      for (let inc = 0; inc <= maxIntAdd; inc++) {
        const w = dpWays[d * stride + inc];
        if (w === 0) continue;
        const sc = dpScore[d * stride + inc];
        for (let take = 0; take <= maxTake && d + take <= D; take++) {
          const mult = nCk(nonHoptCopies, take);
          const nIdx = (d + take) * stride + Math.min(maxIntAdd, inc + take);
          nextWays[nIdx] += w * mult;
          nextScore[nIdx] += (sc + w * take * avgNonHoptScore) * mult;
        }
      }
    }
    dpWays = nextWays;
    dpScore = nextScore;
  }

  // 3) Fill remaining draws (D - d) from dead/Mulcharmy/owned-HOPT pool
  const deadCopies = Math.max(0, totalCards - liveIntCardsInDeck);
  const probByAdd = new Float64Array(stride);
  const avgScoreByAdd = new Float64Array(stride);

  let drawIntEV = 0;
  let drawScoreEV = 0;
  for (let inc = 0; inc <= maxIntAdd; inc++) {
    let waysSum = 0;
    let scoreSum = 0;
    for (let d = 0; d <= D; d++) {
      const rem = D - d;
      if (rem > deadCopies) continue;
      const w = dpWays[d * stride + inc];
      if (w === 0) continue;
      const mult = nCk(deadCopies, rem);
      waysSum += w * mult;
      scoreSum += dpScore[d * stride + inc] * mult;
    }
    const p = totalWays > 0 ? waysSum / totalWays : 0;
    probByAdd[inc] = p;
    avgScoreByAdd[inc] = waysSum > 0 ? scoreSum / waysSum : 0;
    drawIntEV += inc * p;
    drawScoreEV += totalWays > 0 ? scoreSum / totalWays : 0;
  }

  // Compute exact Median (P50) and Ceiling (P90 — top 10% realistic high-roll!)
  let cdf = 0;
  let medianAdd = 0;
  let p90Add = 0;
  let foundMed = false;
  let foundP90 = false;
  for (let inc = 0; inc <= maxIntAdd; inc++) {
    cdf += probByAdd[inc];
    if (!foundMed && cdf >= 0.5) {
      medianAdd = inc;
      foundMed = true;
    }
    if (!foundP90 && cdf >= 0.88) {
      p90Add = inc;
      foundP90 = true;
    }
  }
  const ceilingScoreP90 = Number((certainScore + (avgScoreByAdd[p90Add] || p90Add * 1.2)).toFixed(2));

  // Top drawable targets for HUD tooltips/display
  const topDrawTargets = [];
  if (nonHoptCopies > 0) {
    const hitP = 1 - nCk(totalCards - nonHoptCopies, D) / totalWays;
    topDrawTargets.push({ label: "Imperm (Stacks)", probPct: Number((hitP * 100).toFixed(1)) });
  }
  for (const b of hoptBuckets) {
    const hitP = 1 - nCk(totalCards - b.copies, D) / totalWays;
    topDrawTargets.push({ label: b.label, probPct: Number((hitP * 100).toFixed(1)) });
  }
  topDrawTargets.sort((a, b) => b.probPct - a.probPct);

  return {
    effectiveDraws: D,
    certainInt,
    medianInt: certainInt + medianAdd,
    expectedInt: Number((certainInt + drawIntEV).toFixed(2)),
    ceilingInt: certainInt + p90Add,
    drawIntEV: Number(drawIntEV.toFixed(2)),
    drawScoreEV: Number(drawScoreEV.toFixed(2)),
    ceilingScoreP90,
    unbrickProb: Number(unbrickProb.toFixed(3)),
    remainingDeckSize: totalCards,
    liveIntCardsInDeck,
    topDrawTargets: topDrawTargets.slice(0, 4),
  };
}
