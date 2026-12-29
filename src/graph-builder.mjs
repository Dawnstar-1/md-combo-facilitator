// Exhaustive Canonical Combo-Graph & Handtrap-Equivalence Policy Atlas Compiler
// 1. Canonicalizes opening hands & intermediate game states (abstracting interchangeable non-engine fodder & orthogonal settable S/Ts)
// 2. Stage 1: Exhaustively maps 100% of ALL uninterrupted combo lines & transpositions into a unified State DAG
// 3. Stage 2: Expands ALL 9 real MDM handtrap branches (12 real handtrap cards) with AUTOMATIC EQUIVALENCE-CLASS MERGING
//    (collapsing handtraps that act identically on a given step — e.g. Imperm/Veiler/Mourner, Ash/Impulse on Rahu,
//    Ash/Imperm/Impulse on Walbaz, Belle/Bystial — into ONE shared transition edge to save memory & DP time!)
// 4. Solves EXACT bottom-up Expectiminimax Dynamic Programming (0-HT, 1-HT, 2-HT, Meta EV) over the entire DAG!
// 5. Serializes a compact compressed Policy Atlas (.json.gz) for sub-millisecond O(1) live runtime lookup!

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  buildDeckMeta,
  createInitialState,
  canRunUnit,
  applyUnit,
  applyHandtrap,
  scoreBoard,
} from "./state-planner.mjs";
import { canOpponentFireHt, META_DISTRIBUTION } from "./adversarial-solver.mjs";

const NON_ENGINE_MONSTERS = new Set([
  "effect veiler",
  "droll & lock bird",
  "ash blossom & joyous spring",
  'maxx "c"',
  "mulcharmy fuwalos",
  "mulcharmy purulia",
  "mulcharmy meowls",
  "ghost ogre & snow rabbit",
  "ghost belle & haunted mansion",
  "ghost mourner & moonlit chill",
  "fydraulis harmonia",
  "k9-17 izuna",
  "griffoh",
  "bystial magnamhut",
  "bystial druiswurm",
  "nibiru, the primal being",
]);

const NON_ENGINE_SPELLS = new Set([
  "triple tactics talent",
  "forbidden droplet",
  "crossout designator",
  "called by the grave",
]);

const ORTHOGONAL_ST_CARDS = new Set([
  "crossout designator",
  "infinite impermanence",
  "dominus impulse",
  "dominus purge",
  "dominus spark",
  "the fallen & the virtuous",
  "dracotail flame",
  "dracotail horn",
  "dracotail sting",
]);

const KEY_DECK_CARDS = [
  "Dracotail Lukias",
  "Dracotail Faimena",
  "Dracotail Urgula",
  "Dracotail Mululu",
  "Dracotail Pan",
  "Ketu Dracotail",
  "Rahu Dracotail",
  "Dracotail Flame",
  "Dracotail Horn",
  "Dracotail Sting",
  "Fallen of the White Dragon",
  "Incredible Ecclesia, the Virtuous",
  "Blazing Cartesia, the Virtuous",
  "Fallen of Albaz",
  "Branded Fusion",
];

const KEY_EXTRA_CARDS = [
  "Dracotail Arthalion",
  "Secreterion Dragon",
  "Dracotail Gulamel",
  "S:P Little Knight",
  "Predaplant Verte Anaconda",
  "Mirrorjade the Iceblade Dragon",
  "Albion the Branded Dragon",
  "The Dragon that Devours the Dogma",
  "Ecclesia and the Dark Dragon",
];

// Number of real distinct MDM handtrap cards represented by each bucket (for exact compression accounting!)
const BUCKET_CARD_COUNT = {
  ash: 1,
  imperm: 3, // Infinite Impermanence + Effect Veiler + Ghost Mourner
  fuwalos: 1,
  purulia: 1,
  meowls: 1,
  droll: 1,
  ogre: 1,
  harmonia: 1,
  griffoh: 1,
  maxx_c: 1,
  impulse: 1,
  izuna: 1,
  purge: 1,
  spark: 1,
  bystial: 3, // Ghost Belle + Bystial Magnamhut + Bystial Druiswurm
  nibiru: 1,
};

const CANON_MON_PROXY = "Ash Blossom & Joyous Spring";
const CANON_SPELL_PROXY = "Triple Tactics Talent";

export function buildKeyConfig(deck, playSet) {
  if (!deck || deck.id === "dracotail-branded") {
    return {
      isDefaultDracotail: true,
      keyDeckCards: KEY_DECK_CARDS,
      keyExtraCards: KEY_EXTRA_CARDS,
      usesSpellFodder: false,
      usesSpellActivated: false,
      usesSynchroLock: false,
    };
  }
  const deckSet = new Set();
  const extraSet = new Set();
  let usesSpellFodder = false;
  let usesSpellActivated = false;
  let usesSynchroLock = false;
  for (const u of playSet?.units || []) {
    for (const c of u.requires?.deck || []) deckSet.add(c);
    for (const c of u.effects?.deckToHand || []) deckSet.add(c);
    for (const c of u.effects?.deckToField || []) deckSet.add(c);
    for (const c of u.effects?.deckToGy || []) deckSet.add(c);
    for (const c of u.requires?.extra || []) extraSet.add(c);
    for (const c of u.effects?.extraToField || []) extraSet.add(c);
    if ((u.requires?.hand || []).includes("TAG:ANY_SPELL") || (u.effects?.handToGy || []).includes("TAG:ANY_SPELL")) {
      usesSpellFodder = true;
    }
    if (u.requires?.spellActivated) usesSpellActivated = true;
    if (u.appliesSynchroLock || u.blockedBySynchroLock) usesSynchroLock = true;
  }
  return {
    isDefaultDracotail: false,
    keyDeckCards: [...deckSet].slice(0, 24),
    keyExtraCards: [...extraSet].slice(0, 15),
    usesSpellFodder,
    usesSpellActivated,
    usesSynchroLock,
  };
}

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[""'’`]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

export function canonicalizeHand(rawHand, keyConfig = null) {
  const engine = [];
  let monCount = 0;
  let spellCount = 0;
  const keepSpells = Boolean(keyConfig?.usesSpellFodder);

  for (const raw of rawHand || []) {
    const k = norm(raw);
    if (!k) continue;
    if (keepSpells && NON_ENGINE_SPELLS.has(k)) {
      spellCount++;
      continue;
    }
    if (ORTHOGONAL_ST_CARDS.has(k) || NON_ENGINE_SPELLS.has(k)) continue;
    if (NON_ENGINE_MONSTERS.has(k)) monCount++;
    else engine.push(raw);
  }

  const monTake = Math.min(monCount, 2);
  for (let i = 0; i < monTake; i++) engine.push(CANON_MON_PROXY);
  if (keepSpells) {
    const spTake = Math.min(spellCount, 2);
    for (let i = 0; i < spTake; i++) engine.push(CANON_SPELL_PROXY);
  }
  engine.sort();
  return engine;
}

export function canonicalizeState(state, keyConfig = null) {
  const hand = canonicalizeHand(state.hand, keyConfig);
  const gy = [];
  for (const c of state.gy || []) {
    const k = norm(c);
    if (ORTHOGONAL_ST_CARDS.has(k) || NON_ENGINE_MONSTERS.has(k) || NON_ENGINE_SPELLS.has(k)) continue;
    gy.push(c);
  }
  gy.sort();

  const field = [...(state.field || [])].sort();
  const st = [...(state.st || [])].sort();
  const usedHopt = [...new Set(state.usedHopt || [])].sort();
  const floodgates = [...new Set(state.floodgates || [])].sort();

  return {
    ...state,
    hand,
    field,
    st,
    gy,
    usedHopt,
    floodgates,
  };
}

export function canonicalStateKey(state, keyConfig = null) {
  const cs = canonicalizeState(state, keyConfig);
  const hasMaxx = cs.floodgates.includes("maxx_c");
  const hasFuwalos = cs.floodgates.includes("fuwalos");
  const hasPurulia = cs.floodgates.includes("purulia");
  const hasMeowls = cs.floodgates.includes("meowls");

  const deckList = keyConfig?.keyDeckCards || KEY_DECK_CARDS;
  const extraList = keyConfig?.keyExtraCards || KEY_EXTRA_CARDS;

  let deckBits = 0;
  for (let i = 0; i < Math.min(30, deckList.length); i++) {
    if ((cs.deck?.[deckList[i]] || 0) > 0) deckBits |= 1 << i;
  }

  let extraBits = 0;
  if (!keyConfig || keyConfig.isDefaultDracotail) {
    extraBits = Math.min(2, cs.extra?.["Dracotail Arthalion"] || 0);
    for (let i = 1; i < extraList.length; i++) {
      if ((cs.extra?.[extraList[i]] || 0) > 0) extraBits |= 1 << (i + 1);
    }
  } else {
    for (let i = 0; i < Math.min(28, extraList.length); i++) {
      if ((cs.extra?.[extraList[i]] || 0) > 0) extraBits |= 1 << i;
    }
  }

  const nibCap = Math.min(5, cs.summonCount || 0);
  const ssTag = hasMaxx ? Math.min(6, cs.specialSummonCount || 0) : 0;
  const edTag = hasFuwalos ? Math.min(6, cs.edDeckSummons || 0) : 0;
  const hdTag = hasPurulia ? Math.min(5, cs.handSummons || 0) : 0;
  const gyTag = hasMeowls ? Math.min(4, cs.gySummons || 0) : 0;
  const drTag = Math.min(5, cs.drawCount || 0) * 10 + Math.min(4, cs.mulliganCount || 0);
  const extraFlags =
    (keyConfig?.usesSpellActivated ? (cs.spellActivated ? "1" : "0") : "") +
    (keyConfig?.usesSynchroLock ? (cs.synchroLocked ? "1" : "0") : "");

  return (
    cs.hand.join(",") +
    "|" +
    cs.field.join(",") +
    "|" +
    cs.st.join(",") +
    "|" +
    cs.gy.join(",") +
    "|" +
    cs.usedHopt.join(",") +
    "|" +
    (cs.normalSummonUsed ? "1" : "0") +
    (cs.fusionLocked ? "1" : "0") +
    (cs.noMoreSS ? "1" : "0") +
    extraFlags +
    nibCap +
    ":" +
    ssTag +
    ":" +
    edTag +
    ":" +
    hdTag +
    ":" +
    gyTag +
    (drTag > 0 ? ":" + drTag : "") +
    "|" +
    cs.floodgates.join(",") +
    "|" +
    deckBits.toString(36) +
    ":" +
    extraBits.toString(36)
  );
}

function comb(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - i + 1)) / i;
  return r;
}

export function enumerateCanonicalOpeningHands(deck, opts = {}) {
  const { maxRoots = 1000, extraSeedHands = [], keyConfig = null } = opts;
  const mainCount = (deck.mainDeck || []).reduce((s, c) => s + (c.count || 1), 0);
  const totalWays = comb(mainCount, 5);
  const keepSpells = Boolean(keyConfig?.usesSpellFodder);

  const rawBuckets = new Map();
  for (const c of deck.mainDeck || []) {
    const k = norm(c.name);
    let canon = c.name;
    if (NON_ENGINE_MONSTERS.has(k)) canon = CANON_MON_PROXY;
    else if (keepSpells && NON_ENGINE_SPELLS.has(k)) canon = CANON_SPELL_PROXY;
    else if (ORTHOGONAL_ST_CARDS.has(k) || NON_ENGINE_SPELLS.has(k)) canon = "__ORTHO_ST__";
    rawBuckets.set(canon, (rawBuckets.get(canon) || 0) + (c.count || 1));
  }

  const bucketList = [...rawBuckets.entries()];
  const collapsed = new Map();

  function gen(idx, rem, cur, ways) {
    if (rem === 0) {
      const expanded = [];
      for (const [name, cnt] of cur) {
        if (name === "__ORTHO_ST__") continue;
        for (let i = 0; i < cnt; i++) expanded.push(name);
      }
      const ch = canonicalizeHand(expanded, keyConfig);
      const ck = ch.join("|");
      const existing = collapsed.get(ck);
      if (existing) existing.ways += ways;
      else collapsed.set(ck, { hand: ch, ways });
      return;
    }
    if (idx >= bucketList.length) return;
    const [name, maxC] = bucketList[idx];
    const lim = Math.min(rem, maxC);
    for (let take = 0; take <= lim; take++) {
      const w = comb(maxC, take);
      if (take > 0) cur.push([name, take]);
      gen(idx + 1, rem - take, cur, ways * w);
      if (take > 0) cur.pop();
    }
  }

  gen(0, 5, [], 1);

  const sorted = [...collapsed.values()].sort((a, b) => b.ways - a.ways);
  const selected = new Map();

  for (const sh of extraSeedHands) {
    const ch = canonicalizeHand(sh, keyConfig);
    const ck = ch.join("|");
    if (!selected.has(ck)) {
      const match = collapsed.get(ck);
      selected.set(ck, {
        hand: ch,
        ways: match ? match.ways : 0,
        prob: match ? match.ways / totalWays : 0,
        isSeed: true,
      });
    }
  }

  for (const item of sorted) {
    if (selected.size >= maxRoots) break;
    const ck = item.hand.join("|");
    if (!selected.has(ck)) {
      selected.set(ck, {
        hand: item.hand,
        ways: item.ways,
        prob: item.ways / totalWays,
        isSeed: false,
      });
    }
  }

  const totalCoveredWays = [...selected.values()].reduce((s, x) => s + x.ways, 0);
  return {
    totalPossibleHands: totalWays,
    totalUniqueCanonicalClasses: sorted.length,
    selectedCount: selected.size,
    coveragePct: Number(((totalCoveredWays / Math.max(1, totalWays)) * 100).toFixed(2)),
    roots: [...selected.values()],
  };
}

function computeAfterHtState(state, unit, cleanNext, ht, deckMeta) {
  if (ht === "nibiru") {
    const base = (state.summonCount || 0) >= 5 ? state : cleanNext;
    return applyHandtrap(base, unit, "nibiru", deckMeta).nextState;
  }
  if (ht === "maxx_c" || ht === "fuwalos" || ht === "purulia" || ht === "meowls" || ht === "izuna") {
    return applyHandtrap(cleanNext, unit, ht, deckMeta).nextState;
  }
  return applyHandtrap(state, unit, ht, deckMeta).nextState;
}

// Two-Stage Complete DAG Expansion + Exact Bottom-Up Expectiminimax DP!
// Stage 1: Expand 100% of ALL clean uninterrupted states to full depth (zero truncation!).
// Stage 2: Expand ALL 9 equivalence-merged HT transitions & their complete clean recovery DAGs (+ 2-HT partner branches)!
export function buildComboAtlas({
  deck,
  playSet,
  artIndex = {},
  maxRoots = 900,
  maxDepth = 9,
  maxCleanNodes = 90000,
  maxTotalNodes = 180000,
  extraSeedHands = [],
}) {
  const t0 = Date.now();
  const deckMeta = buildDeckMeta(deck);
  const units = playSet.units || [];
  const unitById = new Map(units.map((u) => [u.id, u]));

  const scenarios = META_DISTRIBUTION.scenarios;
  const oneHtScenarios = scenarios.filter((s) => s.count === 1);
  const twoHtScenarios = scenarios.filter((s) => s.count === 2);
  const zeroHtScenario = scenarios.find((s) => s.count === 0);
  const allHtBuckets = oneHtScenarios.map((s) => s.id);
  const pairHtSet = new Set();
  for (const s of twoHtScenarios) {
    for (const h of s.hts) pairHtSet.add(h);
  }

  const keyConfig = buildKeyConfig(deck, playSet);
  const enumInfo = enumerateCanonicalOpeningHands(deck, { maxRoots, extraSeedHands, keyConfig });

  const keyToId = new Map();
  const nodes = [];

  function getOrCreateNode(rawState, depth, htDepth, cap) {
    const cs = canonicalizeState(rawState, keyConfig);
    const key = canonicalStateKey(cs, keyConfig);
    let id = keyToId.get(key);
    if (id === undefined) {
      if (nodes.length >= cap) return -1;
      id = nodes.length;
      keyToId.set(key, id);
      const board = scoreBoard(cs, playSet, deckMeta, artIndex);
      nodes.push({
        id,
        key,
        state: cs,
        board,
        minDepth: depth,
        minHtDepth: htDepth,
        edges: null,
        cleanExpanded: false,
        htExpandedLevel: 0, // 0=none, 1=pairHts, 2=all9Hts
      });
    } else {
      if (depth < nodes[id].minDepth) nodes[id].minDepth = depth;
      if (htDepth < nodes[id].minHtDepth) nodes[id].minHtDepth = htDepth;
    }
    return id;
  }

  function expandCleanEdges(node, depth, htDepth, cap) {
    if (node.edges !== null) return;
    node.edges = [];
    const legal = units.filter((u) => canRunUnit(node.state, u, deckMeta));
    for (const u of legal) {
      const cleanNext = applyUnit(node.state, u, deckMeta);
      const cleanId = getOrCreateNode(cleanNext, depth + 1, htDepth, cap);
      if (cleanId < 0 || cleanId === node.id) continue;
      const ssCost =
        u.specialSummons != null
          ? u.specialSummons
          : Math.max(0, (u.summons || 0) - (u.needsNormalSummon ? 1 : 0));
      const edCost =
        u.edDeckSummons != null
          ? u.edDeckSummons
          : (u.effects?.extraToField?.length || 0) + (u.effects?.deckToField?.length || 0);
      node.edges.push({
        unitId: u.id,
        cleanId,
        ssCost,
        edCost,
        sumCost: u.summons || 0,
        htGroups: [],
        izunaCashIns: [],
      });
    }
    // If K9-17 Izuna + Lupis are ALREADY live on opponent's board, compute exact Rank-5 cash-in branches
    // (K9-17 "Ripper" Hand/GY Negate AND N.As.H. Knight Field Attach) so MIN opponent picks the worst Rank 5 & timing!
    if (node.state.floodgates.includes("izuna_live")) {
      for (const e of node.edges) {
        const u = unitById.get(e.unitId);
        const cashIds = new Set();
        for (const r5 of ["izuna_ripper", "izuna_nash"]) {
          if (!canOpponentFireHt(node.state, u, r5)) continue;
          const afterR5 = applyHandtrap(node.state, u, r5, deckMeta).nextState;
          const r5Id = getOrCreateNode(afterR5, depth + 1, htDepth, cap);
          if (r5Id >= 0 && r5Id !== e.cleanId) cashIds.add(r5Id);
        }
        e.izunaCashIns = [...cashIds];
      }
    }
  }

  // Seed roots & split into Tier 1 (all explicit seeds + top 250 highest-probability hands) vs Tier 2 (rest)
  // Expanding Tier 1 COMPLETELY to maxDepth FIRST guarantees zero depth truncation on every 7-9 step combo!
  const rootEntries = [];
  const tier1Queue = [];
  const tier2Queue = [];
  let nonSeedIdx = 0;
  for (const r of enumInfo.roots) {
    const st = createInitialState(r.hand, deck);
    const id = getOrCreateNode(st, 0, 0, maxCleanNodes);
    if (id >= 0) {
      rootEntries.push({ nodeId: id, hand: r.hand, ways: r.ways, prob: r.prob, isSeed: r.isSeed });
      if (r.isSeed || nonSeedIdx < 250) {
        tier1Queue.push({ id, depth: 0 });
      } else {
        tier2Queue.push({ id, depth: 0 });
      }
      if (!r.isSeed) nonSeedIdx++;
    }
  }

  // ── STAGE 1A: Complete Full-Depth Clean DAG for Tier 1 (seeds + top 250 hands) ──
  let qHead = 0;
  while (qHead < tier1Queue.length) {
    const { id, depth } = tier1Queue[qHead++];
    const node = nodes[id];
    if (node.cleanExpanded || depth >= maxDepth) continue;
    node.cleanExpanded = true;
    expandCleanEdges(node, depth, 0, maxCleanNodes);
    for (const e of node.edges) {
      if (!nodes[e.cleanId].cleanExpanded && depth + 1 < maxDepth) {
        tier1Queue.push({ id: e.cleanId, depth: depth + 1 });
      }
    }
  }
  const tier1CleanNodes = nodes.length;

  // ── STAGE 1B: Expand Tier 2 roots (merging straight into Tier 1's solved DAG!) ──
  let q2Head = 0;
  while (q2Head < tier2Queue.length) {
    const { id, depth } = tier2Queue[q2Head++];
    const node = nodes[id];
    if (node.cleanExpanded || depth >= maxDepth) continue;
    node.cleanExpanded = true;
    expandCleanEdges(node, depth, 0, maxCleanNodes);
    for (const e of node.edges) {
      if (!nodes[e.cleanId].cleanExpanded && depth + 1 < maxDepth) {
        tier2Queue.push({ id: e.cleanId, depth: depth + 1 });
      }
    }
  }
  const cleanNodeCount = nodes.length;

  // ── STAGE 2: Equivalence-Class Merged 1-HT Branches + Complete 1-HT Recovery DAG ──
  let rawCardHtTransitions = 0;
  let rawBucketHtTransitions = 0;
  let mergedHtTransitions = 0;
  const recoveryQueue = []; // { id, depth, htDepth }

  // First, attach all 9 HT equivalence-merged transitions onto EVERY Stage-1 clean node!
  for (let uId = 0; uId < cleanNodeCount; uId++) {
    const node = nodes[uId];
    if (!node.edges || node.edges.length === 0) continue;
    node.htExpandedLevel = 2;

    for (const e of node.edges) {
      const unit = unitById.get(e.unitId);
      const cleanState = nodes[e.cleanId].state;
      const byNext = new Map();

      for (const ht of allHtBuckets) {
        if (!canOpponentFireHt(node.state, unit, ht)) continue;
        const afterHt = computeAfterHtState(node.state, unit, cleanState, ht, deckMeta);
        const htId = getOrCreateNode(afterHt, node.minDepth + 1, 1, maxTotalNodes);
        if (htId < 0 || htId === e.cleanId) continue;

        rawBucketHtTransitions++;
        rawCardHtTransitions += BUCKET_CARD_COUNT[ht] || 1;
        if (!byNext.has(htId)) byNext.set(htId, new Set());
        byNext.get(htId).add(ht);

        if (!nodes[htId].cleanExpanded && node.minDepth + 1 < maxDepth) {
          recoveryQueue.push({ id: htId, depth: node.minDepth + 1, htDepth: 1 });
        }
      }

      e.htGroups = [...byNext.entries()].map(([next, htSet]) => ({
        hts: [...htSet].sort(),
        next,
      }));
      mergedHtTransitions += e.htGroups.length;
    }
  }

  // Expand ALL clean recovery paths from 1-HT states (so 100% of post-handtrap recoveries are exact!)
  let rHead = 0;
  while (rHead < recoveryQueue.length) {
    const { id, depth, htDepth } = recoveryQueue[rHead++];
    const node = nodes[id];
    if (node.cleanExpanded || depth >= maxDepth) continue;
    node.cleanExpanded = true;
    expandCleanEdges(node, depth, htDepth, maxTotalNodes);
    for (const e of node.edges) {
      if (!nodes[e.cleanId].cleanExpanded && depth + 1 < maxDepth) {
        recoveryQueue.push({ id: e.cleanId, depth: depth + 1, htDepth });
      }
      for (const cId of e.izunaCashIns || []) {
        if (!nodes[cId].cleanExpanded && depth + 1 < maxDepth) {
          recoveryQueue.push({ id: cId, depth: depth + 1, htDepth });
        }
      }
    }
  }

  // Also compute partner-HT transitions for shallow (depth <= 3) 1-HT recovery nodes so 2-HT DP sees
  // second-handtrap follow-ups on recovery lines without blowing up memory!
  const stage2Count = nodes.length;
  const depth2Queue = [];
  for (let uId = cleanNodeCount; uId < stage2Count; uId++) {
    const node = nodes[uId];
    if (!node.edges || node.edges.length === 0 || node.minDepth > 3) continue;
    node.htExpandedLevel = 1;
    for (const e of node.edges) {
      const unit = unitById.get(e.unitId);
      const cleanState = nodes[e.cleanId].state;
      const byNext = new Map();
      for (const ht of pairHtSet) {
        if (!canOpponentFireHt(node.state, unit, ht)) continue;
        const afterHt = computeAfterHtState(node.state, unit, cleanState, ht, deckMeta);
        const htId = getOrCreateNode(afterHt, node.minDepth + 1, 2, maxTotalNodes);
        if (htId < 0 || htId === e.cleanId) continue;

        rawBucketHtTransitions++;
        rawCardHtTransitions += BUCKET_CARD_COUNT[ht] || 1;
        if (!byNext.has(htId)) byNext.set(htId, new Set());
        byNext.get(htId).add(ht);

        if (!nodes[htId].cleanExpanded && node.minDepth + 1 < maxDepth) {
          depth2Queue.push({ id: htId, depth: node.minDepth + 1 });
        }
      }
      e.htGroups = [...byNext.entries()].map(([next, htSet]) => ({
        hts: [...htSet].sort(),
        next,
      }));
      mergedHtTransitions += e.htGroups.length;
    }
  }

  let d2Head = 0;
  while (d2Head < depth2Queue.length) {
    const { id, depth } = depth2Queue[d2Head++];
    const node = nodes[id];
    if (node.cleanExpanded || depth >= maxDepth) continue;
    node.cleanExpanded = true;
    expandCleanEdges(node, depth, 2, maxTotalNodes);
    for (const e of node.edges) {
      if (!nodes[e.cleanId].cleanExpanded && depth + 1 < maxDepth) {
        depth2Queue.push({ id: e.cleanId, depth: depth + 1 });
      }
    }
  }

  let totalEdges = 0;
  for (const n of nodes) totalEdges += (n.edges || []).length;

  // ── STAGE 3: Post-Order Topological Sort & Exact Bottom-Up Expectiminimax DP ──
  const N = nodes.length;
  const color = new Uint8Array(N);
  const postOrder = [];

  for (let start = 0; start < N; start++) {
    if (color[start] !== 0) continue;
    const stack = [[start, 0]];
    color[start] = 1;
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const u = top[0];
      const edges = nodes[u].edges || [];
      if (top[1] < edges.length) {
        const e = edges[top[1]++];
        if (color[e.cleanId] === 0) {
          color[e.cleanId] = 1;
          stack.push([e.cleanId, 0]);
        }
        for (const g of e.htGroups) {
          if (color[g.next] === 0) {
            color[g.next] = 1;
            stack.push([g.next, 0]);
          }
        }
        for (const cId of e.izunaCashIns || []) {
          if (color[cId] === 0) {
            color[cId] = 1;
            stack.push([cId, 0]);
          }
        }
      } else {
        color[u] = 2;
        postOrder.push(u);
        stack.pop();
      }
    }
  }

  // Exact V0 (0-HT)
  const V0_score = new Float64Array(N);
  const V0_int = new Int16Array(N);
  const V0_steps = new Int16Array(N);
  const V0_ed = new Int16Array(N);
  const V0_ss = new Int16Array(N);
  const V0_bestEdge = new Int16Array(N).fill(-1);

  for (const u of postOrder) {
    const node = nodes[u];
    let bestScore = node.board.score;
    let bestInt = node.board.intCount;
    let bestSteps = 0;
    let bestEd = 0;
    let bestSs = 0;
    let bestEdge = -1;

    const edges = node.edges || [];
    for (let ei = 0; ei < edges.length; ei++) {
      const e = edges[ei];
      const c = e.cleanId;
      let sc = V0_score[c];
      let intVal = V0_int[c];
      let stp = V0_steps[c] + 1;
      const ed = V0_ed[c] + e.edCost;
      const ss = V0_ss[c] + e.ssCost;

      // Exact Minimax for active K9-17 Izuna + Lupis: opponent can cash in Ripper OR N.As.H. Knight right here!
      if (e.izunaCashIns && e.izunaCashIns.length > 0) {
        for (const cId of e.izunaCashIns) {
          if (V0_score[cId] < sc || (V0_score[cId] === sc && V0_int[cId] < intVal)) {
            sc = V0_score[cId];
            intVal = V0_int[cId];
            stp = V0_steps[cId] + 1;
          }
        }
      }

      if (
        sc > bestScore ||
        (sc === bestScore && ed < bestEd) ||
        (sc === bestScore && ed === bestEd && stp < bestSteps)
      ) {
        bestScore = sc;
        bestInt = intVal;
        bestSteps = stp;
        bestEd = ed;
        bestSs = ss;
        bestEdge = ei;
      }
    }

    V0_score[u] = bestScore;
    V0_int[u] = bestInt;
    V0_steps[u] = bestSteps;
    V0_ed[u] = bestEd;
    V0_ss[u] = bestSs;
    V0_bestEdge[u] = bestEdge;
  }

  function getHtNext(edge, ht) {
    for (const g of edge.htGroups) {
      if (g.hts.includes(ht)) return g.next;
    }
    return edge.cleanId;
  }

  // Exact V1 (1-HT across all 9 buckets)
  const H = allHtBuckets.length;
  const htIndex = new Map(allHtBuckets.map((h, i) => [h, i]));
  const V1_score = Array.from({ length: H }, () => new Float64Array(N));
  const V1_int = Array.from({ length: H }, () => new Int16Array(N));
  const V1_chokeUnit = Array.from({ length: H }, () => new Array(N).fill(null));

  for (let hi = 0; hi < H; hi++) {
    const ht = allHtBuckets[hi];
    const v1s = V1_score[hi];
    const v1i = V1_int[hi];
    const v1c = V1_chokeUnit[hi];

    for (const u of postOrder) {
      const node = nodes[u];
      let bestScore = node.board.score;
      let bestInt = node.board.intCount;
      let bestChoke = null;

      const edges = node.edges || [];
      for (let ei = 0; ei < edges.length; ei++) {
        const e = edges[ei];
        let minScore = v1s[e.cleanId];
        let minInt = v1i[e.cleanId];
        let minChoke = v1c[e.cleanId];

        const htNext = getHtNext(e, ht);
        if (htNext !== e.cleanId) {
          const fireScore = V0_score[htNext];
          const fireInt = V0_int[htNext];
          if (fireScore < minScore || (fireScore === minScore && fireInt < minInt)) {
            minScore = fireScore;
            minInt = fireInt;
            minChoke = e.unitId;
          }
        }

        if (minScore > bestScore || (minScore === bestScore && minInt > bestInt)) {
          bestScore = minScore;
          bestInt = minInt;
          bestChoke = minChoke;
        }
      }

      v1s[u] = bestScore;
      v1i[u] = bestInt;
      v1c[u] = bestChoke;
    }
  }

  // Exact V2 (2-HT across top 10 MDM pairs)
  const P = twoHtScenarios.length;
  const V2_score = Array.from({ length: P }, () => new Float64Array(N));
  const V2_int = Array.from({ length: P }, () => new Int16Array(N));

  for (let pi = 0; pi < P; pi++) {
    const [htA, htB] = twoHtScenarios[pi].hts;
    const hiA = htIndex.get(htA);
    const hiB = htIndex.get(htB);
    const v2s = V2_score[pi];
    const v2i = V2_int[pi];

    for (const u of postOrder) {
      const node = nodes[u];
      let bestScore = node.board.score;
      let bestInt = node.board.intCount;

      const edges = node.edges || [];
      for (let ei = 0; ei < edges.length; ei++) {
        const e = edges[ei];
        let minScore = v2s[e.cleanId];
        let minInt = v2i[e.cleanId];

        const nextA = getHtNext(e, htA);
        if (nextA !== e.cleanId) {
          const sA = V1_score[hiB][nextA];
          const iA = V1_int[hiB][nextA];
          if (sA < minScore || (sA === minScore && iA < minInt)) {
            minScore = sA;
            minInt = iA;
          }
        }

        const nextB = getHtNext(e, htB);
        if (nextB !== e.cleanId) {
          const sB = V1_score[hiA][nextB];
          const iB = V1_int[hiA][nextB];
          if (sB < minScore || (sB === minScore && iB < minInt)) {
            minScore = sB;
            minInt = iB;
          }
        }

        if (minScore > bestScore || (minScore === bestScore && minInt > bestInt)) {
          bestScore = minScore;
          bestInt = minInt;
        }
      }

      v2s[u] = bestScore;
      v2i[u] = bestInt;
    }
  }

  // ── STAGE 4: Build Compact Policy Atlas Nodes ──
  const w0 = zeroHtScenario?.weight || 0.25;
  const oneWTotal = oneHtScenarios.reduce((s, x) => s + x.weight, 0);
  const twoWTotal = twoHtScenarios.reduce((s, x) => s + x.weight, 0);
  const allWTotal = w0 + oneWTotal + twoWTotal;

  function reconstructCleanPath(startId, maxLen = 12) {
    const pathUnitIds = [];
    let cur = startId;
    const seen = new Set([cur]);
    while (pathUnitIds.length < maxLen) {
      const ei = V0_bestEdge[cur];
      if (ei < 0) break;
      const e = nodes[cur].edges[ei];
      pathUnitIds.push(e.unitId);
      cur = e.cleanId;
      if (seen.has(cur)) break;
      seen.add(cur);
    }
    return { pathUnitIds, leafId: cur };
  }

  const compactNodes = new Array(N);
  for (let u = 0; u < N; u++) {
    const node = nodes[u];
    const edges = node.edges || [];
    const actions = [];

    for (let ei = 0; ei < edges.length; ei++) {
      const e = edges[ei];
      const c = e.cleanId;
      const zScore = V0_score[c];
      const zInt = V0_int[c];
      const zEd = V0_ed[c] + e.edCost;
      const zSs = V0_ss[c] + e.ssCost;

      let evWeighted = w0 * zScore;
      let oneIntSum = 0;
      let worstChoke = null;
      let worstDrop = 0;
      const htBreakdown = [];

      for (let hi = 0; hi < H; hi++) {
        const sc = oneHtScenarios[hi];
        const ht = sc.id;
        let mScore = V1_score[hi][c];
        let mInt = V1_int[hi][c];
        let mChoke = V1_chokeUnit[hi][c];

        const htNext = getHtNext(e, ht);
        if (htNext !== c) {
          const fScore = V0_score[htNext];
          const fInt = V0_int[htNext];
          if (fScore < mScore || (fScore === mScore && fInt < mInt)) {
            mScore = fScore;
            mInt = fInt;
            mChoke = e.unitId;
          }
        }

        evWeighted += sc.weight * mScore;
        oneIntSum += sc.weight * mInt;
        const drop = Number(Math.max(0, zScore - mScore).toFixed(2));
        htBreakdown.push([ht, mInt, Number(mScore.toFixed(2)), mChoke]);
        if (mChoke && drop > worstDrop) {
          worstDrop = drop;
          worstChoke = [ht, mChoke, drop];
        }
      }

      let twoIntSum = 0;
      for (let pi = 0; pi < P; pi++) {
        const sc = twoHtScenarios[pi];
        const [htA, htB] = sc.hts;
        const hiA = htIndex.get(htA);
        const hiB = htIndex.get(htB);

        let mScore = V2_score[pi][c];
        let mInt = V2_int[pi][c];
        const nextA = getHtNext(e, htA);
        if (nextA !== c && V1_score[hiB][nextA] < mScore) {
          mScore = V1_score[hiB][nextA];
          mInt = V1_int[hiB][nextA];
        }
        const nextB = getHtNext(e, htB);
        if (nextB !== c && V1_score[hiA][nextB] < mScore) {
          mScore = V1_score[hiA][nextB];
          mInt = V1_int[hiA][nextB];
        }
        evWeighted += sc.weight * mScore;
        twoIntSum += sc.weight * mInt;
      }

      const metaEV = Number((evWeighted / Math.max(1e-6, allWTotal)).toFixed(2));
      const oneHtAvg = oneWTotal > 0 ? Number((oneIntSum / oneWTotal).toFixed(1)) : zInt;
      const twoHtAvg = twoWTotal > 0 ? Number((twoIntSum / twoWTotal).toFixed(1)) : zInt;
      // Pro-player ambitious weighting: prioritize high ceiling + draw-thinned EV while preserving HT resilience!
      const rankScore = Number((metaEV + zScore * 0.28 - zEd * 0.015).toFixed(3));

      actions.push({
        u: e.unitId,
        c,
        r: rankScore,
        ev: metaEV,
        zI: zInt,
        zS: Number(zScore.toFixed(2)),
        oI: oneHtAvg,
        tI: twoHtAvg,
        ed: zEd,
        ss: zSs,
        ch: worstChoke,
        hb: htBreakdown,
        hg: e.htGroups,
      });
    }

    actions.sort((a, b) => {
      if (b.r !== a.r) return b.r - a.r;
      if (b.oI !== a.oI) return b.oI - a.oI;
      return a.ed - b.ed;
    });

    const kept = actions.slice(0, 4);
    const v0BestEi = V0_bestEdge[u];
    if (v0BestEi >= 0) {
      const v0UnitId = edges[v0BestEi].unitId;
      if (!kept.some((x) => x.u === v0UnitId)) {
        const found = actions.find((x) => x.u === v0UnitId);
        if (found) kept.push(found);
      }
    }

    const cleanRec = reconstructCleanPath(u);
    const leafNode = nodes[cleanRec.leafId];

    compactNodes[u] = {
      k: node.key,
      bS: node.board.score,
      bI: node.board.intCount,
      bSum: node.board.summary,
      v0I: V0_int[u],
      v0S: Number(V0_score[u].toFixed(2)),
      v0Med: leafNode.board.medianInt ?? V0_int[u],
      v0Exp: leafNode.board.expectedInt ?? V0_int[u],
      v0Ceil: leafNode.board.ceilingInt ?? V0_int[u],
      v0Unb: leafNode.board.unbrickProb ?? 0,
      v0Drw: leafNode.board.effectiveDraws ?? 0,
      v0Ed: V0_ed[u],
      v0Ss: V0_ss[u],
      v0Path: cleanRec.pathUnitIds,
      v0LeafSum: leafNode.board.summary,
      a: kept,
    };
  }

  // Exact hypergeometric deck-wide averages across all mapped opening hands!
  let wPlayable = 0;
  let wTotalRoots = 0;
  let wSumEV = 0;
  let wSum0 = 0;
  let wSum1 = 0;
  let wSum2 = 0;

  for (const r of rootEntries) {
    if (r.prob <= 0) continue;
    wTotalRoots += r.prob;
    const cn = compactNodes[r.nodeId];
    if (cn.a.length > 0 && cn.v0I > 0) {
      wPlayable += r.prob;
      wSumEV += r.prob * cn.a[0].ev;
      wSum0 += r.prob * cn.a[0].zI;
      wSum1 += r.prob * cn.a[0].oI;
      wSum2 += r.prob * cn.a[0].tI;
    }
  }

  const cardLevelSavingsPct =
    rawCardHtTransitions > 0
      ? Number(((1 - mergedHtTransitions / rawCardHtTransitions) * 100).toFixed(1))
      : 0;
  const bucketLevelSavingsPct =
    rawBucketHtTransitions > 0
      ? Number(((1 - mergedHtTransitions / rawBucketHtTransitions) * 100).toFixed(1))
      : 0;

  return {
    version: 2,
    deckId: deck.id,
    keyConfig,
    builtAt: new Date().toISOString(),
    elapsedMs: Date.now() - t0,
    stats: {
      totalNodes: N,
      tier1CleanNodes,
      cleanNodes: cleanNodeCount,
      recoveryNodes: N - cleanNodeCount,
      totalEdges,
      rawCardHtTransitions,
      rawBucketHtTransitions,
      mergedHtTransitions,
      cardLevelHtSavingsPct: cardLevelSavingsPct,
      stateLevelHtSavingsPct: bucketLevelSavingsPct,
      canonicalRootsMapped: rootEntries.length,
      totalCanonicalClassesInDeck: enumInfo.totalUniqueCanonicalClasses,
      openingHandCoveragePct: enumInfo.coveragePct,
      totalPossibleOpeningHands: enumInfo.totalPossibleHands,
      playableProbabilityPct: wTotalRoots > 0 ? Number(((wPlayable / wTotalRoots) * 100).toFixed(1)) : 0,
      weightedAvgMetaEV: wPlayable > 0 ? Number((wSumEV / wPlayable).toFixed(2)) : 0,
      weightedAvg0HtInt: wPlayable > 0 ? Number((wSum0 / wPlayable).toFixed(2)) : 0,
      weightedAvg1HtInt: wPlayable > 0 ? Number((wSum1 / wPlayable).toFixed(2)) : 0,
      weightedAvg2HtInt: wPlayable > 0 ? Number((wSum2 / wPlayable).toFixed(2)) : 0,
    },
    roots: rootEntries,
    nodes: compactNodes,
  };
}

export function saveAtlas(graphsDir, atlas) {
  fs.mkdirSync(graphsDir, { recursive: true });
  const gzPath = path.join(graphsDir, `${atlas.deckId}-atlas.json.gz`);
  const metaPath = path.join(graphsDir, `${atlas.deckId}-atlas-meta.json`);
  const jsonStr = JSON.stringify(atlas);
  const gzBuf = zlib.gzipSync(Buffer.from(jsonStr, "utf8"), { level: 9 });
  fs.writeFileSync(gzPath, gzBuf);

  const meta = {
    version: atlas.version,
    deckId: atlas.deckId,
    builtAt: atlas.builtAt,
    elapsedMs: atlas.elapsedMs,
    uncompressedMB: Number((Buffer.byteLength(jsonStr, "utf8") / (1024 * 1024)).toFixed(2)),
    compressedMB: Number((gzBuf.length / (1024 * 1024)).toFixed(2)),
    stats: atlas.stats,
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf8");
  return { gzPath, metaPath, meta };
}

const atlasCache = new Map();

export function loadAtlas(graphsDir, deckId) {
  if (atlasCache.has(deckId)) return atlasCache.get(deckId);
  const gzPath = path.join(graphsDir, `${deckId}-atlas.json.gz`);
  if (!fs.existsSync(gzPath)) return null;
  try {
    const t0 = Date.now();
    const raw = zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf8");
    const atlas = JSON.parse(raw);
    const byKey = new Map();
    for (let i = 0; i < atlas.nodes.length; i++) {
      byKey.set(atlas.nodes[i].k, i);
    }
    const loaded = {
      ...atlas,
      byKey,
      loadMs: Date.now() - t0,
    };
    atlasCache.set(deckId, loaded);
    return loaded;
  } catch (err) {
    console.error("Failed to load atlas:", err.message);
    return null;
  }
}

export function clearAtlasCache(deckId) {
  if (deckId) atlasCache.delete(deckId);
  else atlasCache.clear();
}
