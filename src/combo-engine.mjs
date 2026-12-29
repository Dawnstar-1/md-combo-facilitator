// Combo Matcher, HOPT Conflict Checker, 2-Stage Starter->Branch Builder, and Prefix Tree Comparator

function norm(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[""'’`]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

const HANDTRAP_CANONICAL = [
  { key: "maxx", name: "Maxx \"C\"", short: "Maxx C" },
  { key: "fuwalos", name: "Mulcharmy Fuwalos", short: "Fuwalos" },
  { key: "nibiru", name: "Nibiru, the Primal Being", short: "Nibiru" },
  { key: "ash", name: "Ash Blossom & Joyous Spring", short: "Ash" },
  { key: "droll", name: "Droll & Lock Bird", short: "Droll" },
  { key: "imperm", name: "Infinite Impermanence", short: "Imperm" },
  { key: "veiler", name: "Effect Veiler", short: "Veiler" },
  { key: "super poly", name: "Super Polymerization", short: "S-Poly" },
  { key: "bystial", name: "Bystial Magnamhut", short: "Bystial" },
  { key: "belle", name: "Ghost Belle & Haunted Mansion", short: "Belle" },
  { key: "called by", name: "Called by the Grave", short: "CBTG" },
];

function resolveCardArt(cardName, deckIndex, artIndex) {
  const k = norm(cardName);
  const deckCard = deckIndex.byNormName.get(k);
  if (deckCard?.artFile) return deckCard.artFile;
  if (deckCard?.id) return `${deckCard.id}.jpg`;

  const byName = artIndex?.byName || {};
  if (byName[k]?.id) return `${byName[k].id}.jpg`;

  // Fuzzy prefix/substring match against artIndex
  for (const [ak, val] of Object.entries(byName)) {
    if (ak.includes(k) || k.includes(ak)) {
      if (val?.id) return `${val.id}.jpg`;
    }
  }
  return null;
}

function resolveHandtrapBadge(rawLabel, deckIndex, artIndex) {
  const k = norm(rawLabel);
  const found = HANDTRAP_CANONICAL.find((h) => k.includes(h.key));
  const canonicalName = found ? found.name : rawLabel;
  const shortLabel = found ? found.short : rawLabel.slice(0, 10);
  const artFile = resolveCardArt(canonicalName, deckIndex, artIndex);
  return { raw: rawLabel, name: canonicalName, short: shortLabel, artFile };
}

function buildDeckIndex(deck) {
  const byNormName = new Map();
  const allNames = new Set();
  for (const section of ["mainDeck", "extraDeck"]) {
    for (const card of deck?.[section] || []) {
      const key = norm(card.name);
      byNormName.set(key, { ...card, section });
      allNames.add(key);
    }
  }
  return { byNormName, allNames };
}

function cardMatchesSlot(cardName, slot, deckIndex) {
  const key = norm(cardName);
  const meta = deckIndex.byNormName.get(key);

  if (slot.anyOf && slot.anyOf.length > 0) {
    return slot.anyOf.some((target) => norm(target) === key);
  }

  if (slot.tag) {
    const tag = slot.tag.toUpperCase();
    if (tag === "ANY_CARD") return true;
    const isMonster = meta
      ? /monster|fusion|synchro|xyz|link/i.test(meta.cardType || meta.type || "")
      : !/spell|trap|ketu|rahu|branded fusion|crossout|the fallen|flame|horn|sting/i.test(cardName);
    if (tag === "ANY_MONSTER") return isMonster;
    if (tag === "ANY_DRACOTAIL_MONSTER") {
      return isMonster && (key.includes("dracotail") || (meta?.tags || []).includes("DRACOTAIL"));
    }
    if (tag === "ANY_LEVEL_4_MONSTER") return isMonster && Number(meta?.level) === 4;
    return (meta?.tags || []).map((t) => t.toUpperCase()).includes(tag);
  }
  return false;
}

function matchHandToSlots(handCards, slots, deckIndex) {
  if (!slots || slots.length === 0) return { matched: true, assignments: [] };
  if (handCards.length < slots.length) return { matched: false, assignments: [] };

  const indexedSlots = slots.map((s, i) => ({ slot: s, origIdx: i, specificity: s.anyOf ? 2 : 1 }));
  indexedSlots.sort((a, b) => b.specificity - a.specificity);

  const used = new Array(handCards.length).fill(false);
  const assigned = new Array(slots.length).fill(null);

  function backtrack(pos) {
    if (pos === indexedSlots.length) return true;
    const { slot, origIdx } = indexedSlots[pos];
    for (let i = 0; i < handCards.length; i++) {
      if (used[i]) continue;
      if (cardMatchesSlot(handCards[i], slot, deckIndex)) {
        used[i] = true;
        assigned[origIdx] = { slotLabel: slot.label, card: handCards[i], handIndex: i };
        if (backtrack(pos + 1)) return true;
        used[i] = false;
        assigned[origIdx] = null;
      }
    }
    return false;
  }

  const ok = backtrack(0);
  return { matched: ok, assignments: ok ? assigned : [] };
}

function checkDeckRequirements(combo, deckIndex) {
  const missing = [];
  for (const req of combo.requiredCards || []) {
    if (!deckIndex.allNames.has(norm(req))) missing.push(req);
  }
  return { playable: missing.length === 0, missingCards: missing };
}

function checkHoptRequirements(combo, usedHoptSet, hoptCatalogMap) {
  const conflicts = [];
  for (const id of combo.hoptRequired || []) {
    if (usedHoptSet.has(id)) {
      const cat = hoptCatalogMap.get(id);
      conflicts.push({ id, label: cat?.label || id });
    }
  }
  return { hoptBlocked: conflicts.length > 0, hoptConflicts: conflicts };
}

function normStep(step) {
  return String(step || "").toLowerCase().replace(/\s+/g, " ").replace(/[.,;]+$/g, "").trim();
}

function longestCommonPrefix(combos) {
  if (combos.length <= 1) return [];
  const firstSteps = combos[0].steps || [];
  const shared = [];
  for (let i = 0; i < firstSteps.length; i++) {
    const key = normStep(firstSteps[i]);
    if (combos.every((c) => c.steps && i < c.steps.length && normStep(c.steps[i]) === key)) {
      shared.push(firstSteps[i]);
    } else {
      break;
    }
  }
  return shared;
}

// Build 2-stage Starting Plays -> Branches (for sleek numbered overlay HUD!)
function buildStartingPlays(matchedCombos, deckIndex, artIndex) {
  const byOpening = new Map();

  for (const c of matchedCombos) {
    const op = c.openingPlay || {
      id: norm(c.steps?.[0] || c.id).slice(0, 32),
      label: c.name,
      card: c.matchedStarters?.[0]?.card || "",
    };
    if (!byOpening.has(op.id)) {
      byOpening.set(op.id, {
        id: op.id,
        label: op.label,
        starterCard: op.card,
        starterArtFile: resolveCardArt(op.card, deckIndex, artIndex),
        combos: [],
      });
    }
    byOpening.get(op.id).combos.push(c);
  }

  const plays = [];
  for (const group of byOpening.values()) {
    // Sort branches: legal (playable & not HOPT-blocked) first, then highest interruptions
    group.combos.sort((a, b) => {
      if (a.legal !== b.legal) return a.legal ? -1 : 1;
      if (a.hoptBlocked !== b.hoptBlocked) return a.hoptBlocked ? 1 : -1;
      return (b.interruptions?.count ?? 0) - (a.interruptions?.count ?? 0);
    });

    const legalCombos = group.combos.filter((c) => c.legal);
    const refCombos = legalCombos.length > 0 ? legalCombos : group.combos;
    const best = refCombos[0];

    // Union of handtraps played around by any legal branch of this starting play
    const htMap = new Map();
    for (const c of refCombos) {
      for (const h of c.playsAroundIcons || []) {
        if (!htMap.has(h.name)) htMap.set(h.name, h);
      }
    }

    // Shared prefix across legal branches of this starting play
    const sharedSteps = longestCommonPrefix(refCombos);

    // Build handtrap comparison matrix across branches
    const allHtNames = new Map();
    for (const b of group.combos) {
      for (const h of [...(b.playsAroundIcons || []), ...(b.weakToIcons || [])]) {
        if (!allHtNames.has(h.name)) allHtNames.set(h.name, h);
      }
    }
    const handtrapMatrix = [...allHtNames.values()].map((htObj) => ({
      handtrap: htObj.short,
      fullName: htObj.name,
      artFile: htObj.artFile,
      perBranch: group.combos.map((b) => {
        const isSafe = (b.playsAroundIcons || []).some((x) => x.name === htObj.name);
        const isWeak = (b.weakToIcons || []).some((x) => x.name === htObj.name);
        return isSafe ? { status: "safe" } : isWeak ? { status: "weak" } : { status: "neutral" };
      }),
    }));

    plays.push({
      id: group.id,
      label: group.label,
      starterCard: group.starterCard,
      starterArtFile: group.starterArtFile,
      branchCount: group.combos.length,
      legalBranchCount: legalCombos.length,
      allHoptBlocked: legalCombos.length === 0 && group.combos.some((c) => c.hoptBlocked),
      maxInterruptions: best?.interruptions?.count ?? 0,
      bestInterruptionSummary: best?.interruptions?.summary || "",
      topInterruptionCards: best?.interruptionCardArt || [],
      playsAroundIcons: [...htMap.values()],
      sharedSteps,
      handtrapMatrix,
      branches: group.combos.map((c, idx) => ({
        branchIndex: idx + 1,
        ...c,
      })),
    });
  }

  // Sort starting plays: ones with legal branches first, then highest interruptions, then most handtraps played around
  plays.sort((a, b) => {
    const aHas = a.legalBranchCount > 0 ? 1 : 0;
    const bHas = b.legalBranchCount > 0 ? 1 : 0;
    if (aHas !== bHas) return bHas - aHas;
    if (b.maxInterruptions !== a.maxInterruptions) return b.maxInterruptions - a.maxInterruptions;
    return b.playsAroundIcons.length - a.playsAroundIcons.length;
  });

  plays.forEach((p, idx) => {
    p.index = idx + 1;
  });

  return plays;
}

export function evaluateHand({ hand, deck, comboSet, artIndex = {}, usedHopt = [], options = {} }) {
  const {
    includeUnplayable = false,
    includeHoptBlocked = true,
    handtrapFilter = "",
    minInterruptions = 0,
    cardFilter = "",
  } = options;

  const deckIndex = buildDeckIndex(deck);
  const cleanHand = (hand || []).map((c) => String(c || "").trim()).filter(Boolean);
  const usedHoptSet = new Set(usedHopt || []);
  const hoptCatalog = (comboSet?.hoptCatalog || []).map((h) => ({
    ...h,
    artFile: resolveCardArt(h.card, deckIndex, artIndex),
    used: usedHoptSet.has(h.id),
  }));
  const hoptCatalogMap = new Map(hoptCatalog.map((h) => [h.id, h]));

  const matchedCombos = [];
  for (const combo of comboSet?.combos || []) {
    const slotMatch = matchHandToSlots(cleanHand, combo.starterSlots, deckIndex);
    if (!slotMatch.matched) continue;

    const reqCheck = checkDeckRequirements(combo, deckIndex);
    if (!includeUnplayable && !reqCheck.playable) continue;

    const hoptCheck = checkHoptRequirements(combo, usedHoptSet, hoptCatalogMap);
    if (!includeHoptBlocked && hoptCheck.hoptBlocked) continue;

    if ((combo.interruptions?.count ?? 0) < minInterruptions) continue;

    if (handtrapFilter) {
      const htKey = norm(handtrapFilter);
      const plays = (combo.handtraps?.playsAround || []).some((x) => norm(x).includes(htKey));
      if (!plays) continue;
    }

    if (cardFilter) {
      const cfKey = norm(cardFilter);
      const blob = JSON.stringify([combo.name, combo.steps, combo.endboard, combo.requiredCards]).toLowerCase();
      if (!blob.includes(cfKey)) continue;
    }

    // Resolve top 3 interruption cards for the 3-card fanned overlay graphic
    const rawIntCards =
      combo.interruptionCards && combo.interruptionCards.length > 0
        ? combo.interruptionCards
        : (combo.interruptions?.items || []).slice(0, 3).map((x) => x.source.replace(/\s*\(.*?\)/g, "").trim());

    const interruptionCardArt = rawIntCards.slice(0, 3).map((name) => ({
      name,
      artFile: resolveCardArt(name, deckIndex, artIndex),
    }));

    const playsAroundIcons = (combo.handtraps?.playsAround || []).map((h) => resolveHandtrapBadge(h, deckIndex, artIndex));
    const weakToIcons = (combo.handtraps?.weakTo || []).map((h) => resolveHandtrapBadge(h, deckIndex, artIndex));

    matchedCombos.push({
      ...combo,
      playable: reqCheck.playable,
      missingCards: reqCheck.missingCards,
      hoptBlocked: hoptCheck.hoptBlocked,
      hoptConflicts: hoptCheck.hoptConflicts,
      legal: reqCheck.playable && !hoptCheck.hoptBlocked,
      matchedStarters: slotMatch.assignments,
      interruptionCardArt,
      playsAroundIcons,
      weakToIcons,
    });
  }

  matchedCombos.sort((a, b) => {
    if (a.legal !== b.legal) return a.legal ? -1 : 1;
    return (b.interruptions?.count ?? 0) - (a.interruptions?.count ?? 0);
  });

  const startingPlays = buildStartingPlays(matchedCombos, deckIndex, artIndex);

  // Keep backwards-compatible `trees` shape for the web dashboard branch comparator
  const trees = startingPlays.map((sp) => {
    if (sp.branches.length === 1) {
      return {
        type: "single",
        title: sp.label,
        sharedSteps: [],
        combo: sp.branches[0],
        maxInterruptions: sp.maxInterruptions,
      };
    }
    return {
      type: "branch_group",
      title: `${sp.branches.length} Branches from ${sp.label}`,
      starterCard: sp.starterCard,
      starterArtFile: sp.starterArtFile,
      sharedSteps: sp.sharedSteps.length > 0 ? sp.sharedSteps : [`Opening Play: ${sp.label}`],
      branchPointStepNumber: sp.sharedSteps.length + 1,
      branches: sp.branches.map((b) => ({
        ...b,
        remainingSteps: sp.sharedSteps.length > 0 ? (b.steps || []).slice(sp.sharedSteps.length) : b.steps || [],
      })),
      handtrapMatrix: sp.handtrapMatrix,
      maxInterruptions: sp.maxInterruptions,
    };
  });

  const handtrapsInHand = cleanHand.filter((card) => {
    const meta = deckIndex.byNormName.get(norm(card));
    return (meta?.tags || []).includes("HANDTRAP");
  });

  const legalCombos = matchedCombos.filter((c) => c.legal);

  return {
    hand: cleanHand,
    handtrapsInHand,
    usedHopt: [...usedHoptSet],
    hoptCatalog,
    totalMatches: matchedCombos.length,
    playableMatches: legalCombos.length,
    blockedByHopt: matchedCombos.filter((c) => c.playable && c.hoptBlocked).length,
    bestInterruptions: legalCombos.length > 0 ? Math.max(...legalCombos.map((c) => c.interruptions?.count ?? 0)) : 0,
    startingPlays,
    combos: matchedCombos,
    trees,
  };
}
