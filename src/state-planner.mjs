// Dynamic Duel State-Machine + Micro-Play Lookahead Planner
// Evaluates exact live board/hand/GY/Deck/Extra/NS/HOPT/Lock/Floodgate state
// and recommends 1 optimal step at a time with instant handtrap adaptation!

import { evaluateUnitAdversarially, predictLearnedValue, canOpponentFireHt } from "./adversarial-solver.mjs";
import { canonicalStateKey } from "./graph-builder.mjs";
import { BUCKET_META, buildMetaHandtrapDistribution } from "./meta-weights.mjs";
import { estimateDrawValue } from "./draw-estimator.mjs";

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[""'’`]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

const HANDTRAP_META = [
  { key: "maxx", id: "maxx_c", name: 'Maxx "C"', short: "Maxx C" },
  { key: "fuwalos", id: "fuwalos", name: "Mulcharmy Fuwalos", short: "Fuwalos" },
  { key: "purulia", id: "purulia", name: "Mulcharmy Purulia", short: "Purulia" },
  { key: "meowls", id: "meowls", name: "Mulcharmy Meowls", short: "Meowls" },
  { key: "harmonia", id: "harmonia", name: "Fydraulis Harmonia", short: "Harmonia" },
  { key: "griffoh", id: "griffoh", name: "Griffoh", short: "Griffoh" },
  { key: "izuna", id: "izuna", name: "K9-17 Izuna", short: "Izuna" },
  { key: "ripper", id: "izuna_ripper", name: 'K9-17 "Ripper"', short: "Ripper" },
  { key: "nash", id: "izuna_nash", name: "N.As.H. Knight", short: "N.As.H." },
  { key: "nibiru", id: "nibiru", name: "Nibiru, the Primal Being", short: "Nibiru" },
  { key: "ash", id: "ash", name: "Ash Blossom & Joyous Spring", short: "Ash" },
  { key: "purge", id: "purge", name: "Dominus Purge", short: "Purge" },
  { key: "droll", id: "droll", name: "Droll & Lock Bird", short: "Droll" },
  { key: "ogre", id: "ogre", name: "Ghost Ogre & Snow Rabbit", short: "Ogre" },
  { key: "impulse", id: "impulse", name: "Dominus Impulse", short: "Impulse" },
  { key: "spark", id: "spark", name: "Dominus Spark", short: "Spark" },
  { key: "imperm", id: "imperm", name: "Infinite Impermanence", short: "Imperm" },
  { key: "veiler", id: "imperm", name: "Effect Veiler", short: "Veiler" },
  { key: "mourner", id: "imperm", name: "Ghost Mourner & Moonlit Chill", short: "Mourner" },
  { key: "super poly", id: "spoly", name: "Super Polymerization", short: "S-Poly" },
  { key: "bystial", id: "bystial", name: "Bystial Magnamhut", short: "Bystial" },
  { key: "belle", id: "bystial", name: "Ghost Belle & Haunted Mansion", short: "Belle" },
];

function resolveArt(cardName, deckMeta, artIndex) {
  const clean = String(cardName || "").replace(/\s*\(Set\)$/i, "").trim();
  const k = norm(clean);
  const dc = deckMeta.byNorm.get(k);
  if (dc?.artFile) return dc.artFile;
  if (dc?.id) return `${dc.id}.jpg`;
  const byName = artIndex?.byName || {};
  if (byName[k]?.id) return `${byName[k].id}.jpg`;
  for (const [ak, val] of Object.entries(byName)) {
    if ((ak.includes(k) || k.includes(ak)) && val?.id) return `${val.id}.jpg`;
  }
  return null;
}

function resolveHtBadge(rawName, deckMeta, artIndex) {
  const k = norm(rawName);
  const found = HANDTRAP_META.find((h) => k.includes(h.key));
  const name = found ? found.name : rawName;
  const short = found ? found.short : rawName.slice(0, 9);
  return { name, short, artFile: resolveArt(name, deckMeta, artIndex) };
}

export function buildDeckMeta(deck) {
  const byNorm = new Map();
  for (const sec of ["mainDeck", "extraDeck"]) {
    for (const c of deck?.[sec] || []) {
      byNorm.set(norm(c.name), { ...c, section: sec });
    }
  }
  return { byNorm, deck };
}

function isMonster(cardName, deckMeta) {
  const m = deckMeta.byNorm.get(norm(cardName));
  if (m) return /monster|fusion|synchro|xyz|link/i.test(m.cardType || m.type || "");
  return !/spell|trap|ketu|rahu|branded fusion|crossout|the fallen|flame|horn|sting/i.test(cardName);
}

function isDracotailMonster(cardName, deckMeta) {
  return isMonster(cardName, deckMeta) && norm(cardName).includes("dracotail");
}

function isDragonDracotail(cardName, deckMeta) {
  return /dracotail (urgula|mululu|pan)/i.test(cardName);
}

function isSpellcaster(cardName, deckMeta) {
  const m = deckMeta.byNorm.get(norm(cardName));
  return Boolean(m && ((m.tags || []).includes("SPELLCASTER") || /spellcaster/i.test(m.race || ""))) ||
    /lukias|faimena|ecclesia|cartesia|veiler|droll|witchcrafter|endymion|magician|selene|artemis|vice-madame|pupils|dragoon/i.test(cardName);
}

function isSpellCard(cardName, deckMeta) {
  const m = deckMeta.byNorm.get(norm(cardName));
  if (m) return /spell/i.test(m.cardType || m.type || "");
  return /creation|holiday|confusion|celebration|walpurgis|bystreet|empire|verre magic|gaze of timaeus|magicalized|talent|droplet|crown|tuning|synchro|ketu|rahu|branded fusion|crossout|fallen & the virtuous/i.test(cardName);
}

function isLowWitchcrafterTributer(cardName) {
  return /^witchcrafter (genni|potterie|pittore|schmietta)$/i.test(cardName);
}

function isWitchcrafterMonster(cardName, deckMeta) {
  return isMonster(cardName, deckMeta) && /witchcrafter|maid of endymion/i.test(cardName);
}

function isWitchcrafterSpell(cardName, deckMeta) {
  return isSpellCard(cardName, deckMeta) && /witchcrafter|verre magic/i.test(cardName);
}

function isLv6DarkSpellcaster(cardName) {
  return /witchcrafter (haine|marka)|pharaoh's servant|dark magician/i.test(cardName);
}

function isLv4OrLowerSpellcaster(cardName, deckMeta) {
  const m = deckMeta.byNorm.get(norm(cardName));
  if (m && isSpellcaster(cardName, deckMeta) && m.level != null && m.level <= 4) return true;
  return /regulus|verre, the maid|genni|potterie|terracottan|pittore|schmietta|seed|magicians' souls|droll|veiler/i.test(cardName);
}

function isExactLv4Spellcaster(cardName, deckMeta) {
  const m = deckMeta.byNorm.get(norm(cardName));
  if (m && isSpellcaster(cardName, deckMeta) && m.level === 4) return true;
  return /regulus|verre, the maid|schmietta|witchcrafter seed/i.test(cardName);
}

function isSynchronTuner(cardName) {
  return /synchron|junk converter|stardust trail|wheel synchron|revolution synchron|assault synchron|jet synchron|junk synchron|stardust synchron|crimson/i.test(cardName) && /synchron/i.test(cardName);
}

function cloneState(st) {
  return {
    hand: [...st.hand],
    field: [...st.field],
    st: [...st.st],
    gy: [...st.gy],
    banished: [...st.banished],
    deck: { ...st.deck },
    extra: { ...st.extra },
    usedHopt: [...st.usedHopt],
    normalSummonUsed: st.normalSummonUsed,
    fusionLocked: st.fusionLocked,
    synchroLocked: Boolean(st.synchroLocked),
    spellActivated: Boolean(st.spellActivated),
    noMoreSS: Boolean(st.noMoreSS),
    tributedThisTurn: Boolean(st.tributedThisTurn),
    summonCount: st.summonCount,
    specialSummonCount: st.specialSummonCount || 0,
    edDeckSummons: st.edDeckSummons || 0,
    handSummons: st.handSummons || 0,
    gySummons: st.gySummons || 0,
    drawCount: st.drawCount || 0,
    mulliganCount: st.mulliganCount || 0,
    floodgates: [...st.floodgates],
  };
}

export function createInitialState(hand, deck) {
  const deckCounts = {};
  for (const c of deck?.mainDeck || []) {
    deckCounts[c.name] = (deckCounts[c.name] || 0) + (c.count || 1);
  }
  const cleanHand = (hand || []).map((x) => String(x || "").trim()).filter(Boolean);
  for (const card of cleanHand) {
    if (deckCounts[card] > 0) deckCounts[card] -= 1;
  }

  const extraCounts = {};
  for (const c of deck?.extraDeck || []) {
    extraCounts[c.name] = (extraCounts[c.name] || 0) + (c.count || 1);
  }

  return {
    hand: cleanHand,
    field: [],
    st: [],
    gy: [],
    banished: [],
    deck: deckCounts,
    extra: extraCounts,
    usedHopt: [],
    normalSummonUsed: false,
    fusionLocked: false,
    synchroLocked: false,
    spellActivated: false,
    noMoreSS: false,
    tributedThisTurn: false,
    summonCount: 0,
    specialSummonCount: 0,
    edDeckSummons: 0,
    handSummons: 0,
    gySummons: 0,
    drawCount: 0,
    mulliganCount: 0,
    floodgates: [],
  };
}

function findGenericInHand(hand, tag, excludeNames, deckMeta) {
  const exSet = new Set((excludeNames || []).map(norm));
  const candidates = [];
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    if (exSet.has(norm(c))) continue;
    let ok = false;
    if (tag === "TAG:ANY_DRACOTAIL_MONSTER") ok = isDracotailMonster(c, deckMeta);
    else if (tag === "TAG:ANY_DRAGON_DRACOTAIL") ok = isDragonDracotail(c, deckMeta);
    else if (tag === "TAG:ANY_SPELLCASTER") ok = isSpellcaster(c, deckMeta);
    else if (tag === "TAG:ANY_SPELL") ok = isSpellCard(c, deckMeta);
    else if (tag === "TAG:ANY_WITCHCRAFTER_MONSTER") ok = isWitchcrafterMonster(c, deckMeta);
    else if (tag === "TAG:ANY_LOW_WITCHCRAFTER") ok = isLowWitchcrafterTributer(c);
    else if (tag === "TAG:ANY_WITCHCRAFTER_SPELL") ok = isWitchcrafterSpell(c, deckMeta);
    else if (tag === "TAG:ANY_LV6_DARK_SPELLCASTER") ok = isLv6DarkSpellcaster(c);
    else if (tag === "TAG:ANY_LV4_SPELLCASTER") ok = isLv4OrLowerSpellcaster(c, deckMeta);
    else if (tag === "TAG:ANY_EXACT_LV4_SPELLCASTER") ok = isExactLv4Spellcaster(c, deckMeta);
    else if (tag === "TAG:ANY_SYNCHRON_TUNER") ok = isSynchronTuner(c);
    else ok = isMonster(c, deckMeta);
    if (!ok) continue;
    const meta = deckMeta.byNorm.get(norm(c));
    const isHt = (meta?.tags || []).includes("HANDTRAP");
    const isBrick = /urgula|pan|albaz|shrouded/i.test(c);
    const priority = isBrick ? 0 : isHt ? 1 : 2;
    candidates.push({ idx: i, card: c, priority });
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0] || null;
}

function hasCardInHandOrSet(state, cardName) {
  const k = norm(cardName);
  if (state.hand.some((c) => norm(c) === k)) return "hand";
  if (state.st.some((c) => norm(c) === k || norm(c) === norm(`${cardName} (Set)`))) return "st";
  return null;
}

function removeOne(arr, cardName) {
  const k = norm(cardName);
  const idx = arr.findIndex((c) => norm(c) === k || norm(c) === norm(`${cardName} (Set)`));
  if (idx >= 0) return arr.splice(idx, 1)[0];
  return null;
}

export function canRunUnit(state, unit, deckMeta) {
  if (unit.needsNormalSummon && state.normalSummonUsed) return false;
  if (unit.blockedByFusionLock && state.fusionLocked) return false;
  if (unit.blockedBySynchroLock && state.synchroLocked) return false;
  const ssThisStep = unit.specialSummons != null ? unit.specialSummons : Math.max(0, (unit.summons || 0) - (unit.needsNormalSummon ? 1 : 0));
  if (state.noMoreSS && ssThisStep > 0) return false;
  if (unit.usesSearch && state.floodgates.includes("droll")) return false;

  const usedSet = new Set(state.usedHopt);
  for (const h of unit.hopt || []) {
    if (usedSet.has(h)) return false;
  }

  const req = unit.requires || {};
  if (req.spellActivated && !state.spellActivated) return false;
  if (req.requiresTribute && !state.tributedThisTurn) return false;
  if (req.minFieldMonsters && state.field.filter((x) => x !== "Primal Being Token").length < req.minFieldMonsters) return false;
  if (req.maxFieldMonsters != null && state.field.length > req.maxFieldMonsters) return false;
  if (req.minGySpellcasters && state.gy.filter((x) => isSpellcaster(x, deckMeta)).length < req.minGySpellcasters) return false;
  if (req.minGySpells && state.gy.filter((x) => isSpellCard(x, deckMeta)).length < req.minGySpells) return false;
  // Real Master Duel / EDOPro 5-MMZ + 1-EMZ Monster Zone guard!
  const effCheck = unit.effects || {};
  const fieldRemoved =
    (effCheck.fieldToGy?.length || 0) +
    (effCheck.fieldToBanish?.length || 0) +
    (effCheck.fieldToExtra?.length || 0) +
    (effCheck.fieldAnyToGy || 0);
  const mmzAdded =
    (effCheck.handToField?.length || 0) +
    (effCheck.gyToField?.length || 0) +
    (effCheck.anyGyToField?.length ? 1 : 0);
  const edAdded = effCheck.extraToField?.length || 0;
  const remainingAfterCost = Math.max(0, state.field.length - fieldRemoved);
  if (remainingAfterCost + mmzAdded > 5) return false;
  if (remainingAfterCost + mmzAdded + edAdded > 6) return false;
  if (effCheck.smartDiscard && state.hand.length + (effCheck.deckToHand?.length || 0) - (effCheck.consumeCard?.length || 0) < effCheck.smartDiscard) return false;
  for (const h of req.usedHopt || []) {
    if (!usedSet.has(h)) return false;
  }
  for (const h of req.notUsedHopt || []) {
    if (usedSet.has(h)) return false;
  }
  for (const c of req.banished || []) {
    if (!state.banished.some((x) => norm(x) === norm(c))) return false;
  }
  for (const c of req.notOnField || []) {
    if (state.field.some((x) => norm(x) === norm(c))) return false;
  }
  if (req.anyField && req.anyField.length > 0) {
    const ok = req.anyField.some((c) => state.field.some((x) => norm(x) === norm(c)));
    if (!ok) return false;
  }
  if (req.anyField2 && req.anyField2.length > 0) {
    // Ensure a distinct field monster matches anyField2 (cannot reuse the exact same monster as anyField!)
    const fCopy = [...state.field];
    if (req.anyField && req.anyField.length > 0) {
      const idx1 = fCopy.findIndex((x) => req.anyField.some((c) => norm(c) === norm(x)));
      if (idx1 >= 0) fCopy.splice(idx1, 1);
    }
    const ok2 = req.anyField2.some((c) => fCopy.some((x) => norm(x) === norm(c)));
    if (!ok2) return false;
  }
  if (req.anyGy && req.anyGy.length > 0) {
    const ok = req.anyGy.some((c) => state.gy.some((x) => norm(x) === norm(c)));
    if (!ok) return false;
  }
  if (req.anyFieldOrGy && req.anyFieldOrGy.length > 0) {
    const ok = req.anyFieldOrGy.some(
      (c) => state.field.some((x) => norm(x) === norm(c)) || state.gy.some((x) => norm(x) === norm(c))
    );
    if (!ok) return false;
  }
  const tempHand = [...state.hand];

  // Check notInHand
  for (const c of req.notInHand || []) {
    if (tempHand.some((x) => norm(x) === norm(c))) return false;
  }

  // Check exact hand cards first, then generic tags
  const exactHand = (req.hand || []).filter((c) => !c.startsWith("TAG:"));
  const tagHand = (req.hand || []).filter((c) => c.startsWith("TAG:"));
  for (const c of exactHand) {
    if (!removeOne(tempHand, c)) return false;
  }
  for (const t of tagHand) {
    const match = findGenericInHand(tempHand, t, [], deckMeta);
    if (!match) return false;
    tempHand.splice(match.idx, 1);
  }

  // Check handOrSet
  for (const c of req.handOrSet || []) {
    const loc = hasCardInHandOrSet(state, c);
    if (!loc) return false;
  }

  // Check field (supports exact names and TAG: matchers!)
  const tempField = [...state.field];
  for (const c of req.field || []) {
    if (c.startsWith("TAG:")) {
      const m = findGenericInHand(tempField, c, [], deckMeta);
      if (!m) return false;
      tempField.splice(m.idx, 1);
    } else if (!removeOne(tempField, c)) {
      return false;
    }
  }

  // Check fieldOrHand
  for (const c of req.fieldOrHand || []) {
    if (!removeOne(tempField, c) && !removeOne(tempHand, c)) return false;
  }

  // Check gy (supports TAG:ANY_SPELLCASTER + notInGy)
  for (const c of req.notInGy || []) {
    if (state.gy.some((x) => norm(x) === norm(c))) return false;
  }
  const tempGy = [...state.gy];
  for (const c of req.gy || []) {
    if (c.startsWith("TAG:")) {
      const m = findGenericInHand(tempGy, c, [], deckMeta);
      if (!m) return false;
      tempGy.splice(m.idx, 1);
    } else if (!removeOne(tempGy, c)) {
      return false;
    }
  }

  // Check face-up or set S/T requirements (e.g. Witchcrafter Walpurgis active in Field Zone!)
  for (const c of req.st || []) {
    if (!state.st.some((x) => norm(x) === norm(c) || norm(x) === norm(`${c} (Set)`))) return false;
  }

  // Check deck (and anyDeck for multi-target Deck summons like Junk Speeder when 1-ofs are drawn!)
  for (const c of req.deck || []) {
    if (!state.deck[c] || state.deck[c] <= 0) return false;
  }
  if (req.anyDeck && req.anyDeck.length > 0) {
    if (!req.anyDeck.some((c) => (state.deck[c] || 0) > 0)) return false;
  }

  // Check extra
  for (const c of req.extra || []) {
    if (!state.extra[c] || state.extra[c] <= 0) return false;
  }

  return true;
}

function autoSetDracotailSpellTrap(next, count, trapsOnly) {
  const usedSet = new Set(next.usedHopt);
  const hasDroll = next.floodgates.includes("droll");
  const hasCard = (name) =>
    next.hand.some((c) => norm(c) === norm(name)) ||
    next.st.some((c) => norm(c) === norm(name) || norm(c) === norm(`${name} (Set)`));

  const priority = trapsOnly
    ? ["Dracotail Flame", "Dracotail Horn", "Dracotail Sting"]
    : [
        ...(!usedSet.has("rahu_act") && !hasCard("Rahu Dracotail") ? ["Rahu Dracotail"] : []),
        ...(!usedSet.has("ketu_act") && !hasDroll && !hasCard("Ketu Dracotail") ? ["Ketu Dracotail"] : []),
        "Dracotail Flame",
        "Dracotail Horn",
        "Dracotail Sting",
      ];

  let setSoFar = 0;
  for (const name of priority) {
    if (setSoFar >= count) break;
    if ((next.deck[name] || 0) <= 0) continue;
    if (hasCard(name)) continue;
    next.deck[name] -= 1;
    next.st.push(`${name} (Set)`);
    setSoFar++;
  }
}

export function applyUnit(state, unit, deckMeta) {
  const next = cloneState(state);
  const eff = unit.effects || {};
  const keepSet = new Set((eff.keepInHand || []).map(norm));

  if (unit.needsNormalSummon) next.normalSummonUsed = true;
  if (unit.appliesFusionLock) next.fusionLocked = true;
  if (unit.appliesSynchroLock) next.synchroLocked = true;
  if (unit.marksSpellActivated || (unit.card && isSpellCard(unit.card, deckMeta))) next.spellActivated = true;
  if (unit.appliesNoMoreSS) next.noMoreSS = true;
  if (unit.marksTribute || /tribute/i.test(unit.id || "")) next.tributedThisTurn = true;
  const totalSum = unit.summons || 0;
  next.summonCount += totalSum;
  // Separate Special Summons (Maxx C) and Extra/Deck Summons (Fuwalos)!
  const ssThisStep = unit.specialSummons != null ? unit.specialSummons : Math.max(0, totalSum - (unit.needsNormalSummon ? 1 : 0));
  const edDeckThisStep =
    unit.edDeckSummons != null
      ? unit.edDeckSummons
      : (eff.extraToField?.length || 0) + (eff.deckToField?.length || 0);
  next.specialSummonCount += ssThisStep;
  next.edDeckSummons += edDeckThisStep;
  const handSumThisStep =
    unit.handSummons != null
      ? unit.handSummons
      : (unit.needsNormalSummon ? 1 : 0) + (unit.id?.startsWith("ss_walbaz") || unit.id === "ss_cartesia_hand" ? 1 : 0);
  const gySumThisStep =
    unit.gySummons != null
      ? unit.gySummons
      : (eff.gyToField?.length || 0) + (unit.id === "ns_ecclesia_walbaz_cartesia" ? 1 : 0);
  next.handSummons = (next.handSummons || 0) + handSumThisStep;
  next.gySummons = (next.gySummons || 0) + gySumThisStep;
  if (unit.draws) next.drawCount = (next.drawCount || 0) + unit.draws;
  if (unit.mulligans) next.mulliganCount = (next.mulliganCount || 0) + unit.mulligans;

  for (const h of [...(unit.hopt || []), ...(eff.markHopt || [])]) {
    if (!next.usedHopt.includes(h)) next.usedHopt.push(h);
  }

  // Track which Dracotail monsters were sent to GY during THIS unit so we enforce exact per-card HOPT on GY Set!
  const sentToGy = [];
  const trackGy = (c) => {
    if (!c) return;
    next.gy.push(c);
    sentToGy.push(c);
  };

  for (const c of eff.consumeCard || []) {
    const removed = removeOne(next.hand, c) || removeOne(next.st, c);
    if (removed) next.gy.push(removed.replace(/\s*\(Set\)$/i, ""));
  }

  for (const c of eff.handToGy || []) {
    if (c.startsWith("TAG:")) {
      const m = findGenericInHand(next.hand, c, eff.keepInHand || [], deckMeta);
      if (m) {
        next.hand.splice(m.idx, 1);
        trackGy(m.card);
      }
    } else if (!keepSet.has(norm(c))) {
      if (removeOne(next.hand, c)) trackGy(c);
    }
  }

  for (const c of eff.fieldToGy || []) {
    if (c.startsWith("TAG:")) {
      const m = findGenericInHand(next.field, c, [], deckMeta);
      if (m) {
        next.field.splice(m.idx, 1);
        trackGy(m.card);
      }
    } else if (removeOne(next.field, c)) trackGy(c);
  }

  for (const c of eff.fieldToBanish || []) {
    if (c.startsWith("TAG:")) {
      const m = findGenericInHand(next.field, c, [], deckMeta);
      if (m) {
        next.field.splice(m.idx, 1);
        next.banished.push(m.card);
      }
    } else if (removeOne(next.field, c)) {
      next.banished.push(c);
    }
  }

  for (const c of eff.fieldToExtra || []) {
    if (removeOne(next.field, c)) {
      next.extra[c] = (next.extra[c] || 0) + 1;
    }
  }

  if (eff.fieldAnyToGy && eff.fieldAnyToGy > 0) {
    // Pay field Tribute / Synchro / Link costs BEFORE summoning new monsters from hand/extra/deck!
    const bossRx = /dragoon|vice-madame|pupils|fancy ball|quartet|little knight|mirrorjade|secreterion|gulamel|blazar|quasar|baronne|dis pater|savage|majestic|madame verre|haine|herald of the arc light|scrap warrior|victim sanctuary|kewl tune|crimson dragon/i;
    const req = unit.requires || {};
    let remCount = eff.fieldAnyToGy;
    if (req.anyField && req.anyField.length > 0 && remCount > 0) {
      const i1 = next.field.findIndex((m) => req.anyField.some((r) => norm(r) === norm(m)));
      if (i1 >= 0) {
        trackGy(next.field.splice(i1, 1)[0]);
        remCount--;
      }
    }
    if (req.anyField2 && req.anyField2.length > 0 && remCount > 0) {
      const i2 = next.field.findIndex((m) => req.anyField2.some((r) => norm(r) === norm(m)));
      if (i2 >= 0) {
        trackGy(next.field.splice(i2, 1)[0]);
        remCount--;
      }
    }
    for (let k = 0; k < remCount; k++) {
      let idx = next.field.findIndex((m) => m !== "Primal Being Token" && !bossRx.test(m));
      if (idx < 0) idx = next.field.findIndex((m) => m !== "Primal Being Token");
      if (idx >= 0) {
        const rem = next.field.splice(idx, 1)[0];
        trackGy(rem);
      }
    }
  }

  for (const c of eff.handToField || []) {
    if (removeOne(next.hand, c)) next.field.push(c);
  }

  for (const c of eff.fieldOrHandToGy || []) {
    if (removeOne(next.field, c)) trackGy(c);
    else if (removeOne(next.hand, c)) trackGy(c);
  }

  for (const c of eff.deckToHand || []) {
    if ((next.deck[c] || 0) > 0) {
      next.deck[c] -= 1;
      next.hand.push(c);
    }
  }

  // Summon Extra Deck monster FIRST (e.g. Junk Speeder in EMZ) so deckToField respects exact 5-MMZ + 1-EMZ cap!
  for (const c of eff.extraToField || []) {
    if ((next.extra[c] || 0) > 0) {
      next.extra[c] -= 1;
      next.field.push(c);
    }
  }

  for (const c of eff.deckToField || []) {
    // Real Master Duel 5-MMZ + 1-EMZ cap (prevents Speeder from summoning 4 onto a 3-open-MMZ field!)
    if (next.field.length >= 6) break;
    if ((next.deck[c] || 0) > 0) {
      next.deck[c] -= 1;
      next.field.push(c);
    }
  }

  for (const c of eff.deckToGy || []) {
    if ((next.deck[c] || 0) > 0) {
      next.deck[c] -= 1;
      trackGy(c);
    }
  }

  for (const c of eff.extraToGy || []) {
    if ((next.extra[c] || 0) > 0) {
      next.extra[c] -= 1;
      next.gy.push(c);
    }
  }

  for (const c of eff.gyToDeck || []) {
    if (c.startsWith("TAG:")) {
      const m = findGenericInHand(next.gy, c, [], deckMeta);
      if (m) {
        next.gy.splice(m.idx, 1);
        next.deck[m.card] = (next.deck[m.card] || 0) + 1;
      }
    } else if (removeOne(next.gy, c)) {
      next.deck[c] = (next.deck[c] || 0) + 1;
    }
  }

  for (const c of eff.gyToField || []) {
    if (removeOne(next.gy, c)) next.field.push(c);
  }
  if (eff.anyGyToField && eff.anyGyToField.length > 0) {
    for (const c of eff.anyGyToField) {
      if (removeOne(next.gy, c)) {
        next.field.push(c);
        break;
      }
    }
  }

  for (const c of eff.gyToHand || []) {
    if (removeOne(next.gy, c)) next.hand.push(c);
  }

  if (eff.arthalionReturnGy) {
    const maxRet = eff.arthalionReturnGy.max || 1;
    const prio = eff.arthalionReturnGy.priority || ["Fallen of the White Dragon", "Dracotail Faimena", "Dracotail Lukias", "Dracotail Mululu", "Dracotail Pan"];
    let returned = 0;
    for (const name of prio) {
      if (returned >= maxRet) break;
      if (removeOne(next.gy, name)) {
        next.hand.push(name);
        returned++;
      }
    }
  }

  for (const c of eff.gyToBanish || []) {
    if (removeOne(next.gy, c)) next.banished.push(c);
  }

  for (const c of eff.banishedToField || []) {
    if (next.field.length < 6 && removeOne(next.banished, c)) next.field.push(c);
  }

  for (const c of eff.extraToBanish || []) {
    if ((next.extra[c] || 0) > 0) {
      next.extra[c] -= 1;
      next.banished.push(c);
    }
  }

  for (const c of eff.handToDeck || []) {
    if (c.startsWith("TAG:")) {
      const m = findGenericInHand(next.hand, c, [], deckMeta);
      if (m) {
        next.hand.splice(m.idx, 1);
        next.deck[m.card] = (next.deck[m.card] || 0) + 1;
      }
    } else if (removeOne(next.hand, c)) {
      next.deck[c] = (next.deck[c] || 0) + 1;
    }
  }

  for (const c of eff.stToHand || []) {
    const removed = removeOne(next.st, c);
    if (removed) next.hand.push(removed.replace(/\s*\(Set\)$/i, ""));
  }

  for (const c of eff.stToGy || []) {
    const removed = removeOne(next.st, c);
    if (removed) next.gy.push(removed.replace(/\s*\(Set\)$/i, ""));
  }

  for (const c of eff.handToSet || []) {
    if (removeOne(next.hand, c)) {
      const setLabel = c.endsWith("(Set)") ? c : `${c} (Set)`;
      if (!next.st.includes(setLabel)) next.st.push(setLabel);
    }
  }

  for (const c of eff.setCard || []) {
    if (!next.st.includes(c)) next.st.push(c);
  }

  // Enforce strict per-card HOPT on Dracotail GY Set triggers!
  // Count unique Dracotail *_set HOPTs triggered by (a) explicit unit.hopt/markHopt *_set tags or (b) TAG-resolved Dracotail cards sent to GY.
  const dtailHoptMap = {
    "dracotail lukias": "lukias_set",
    "dracotail urgula": "urgula_set",
    "dracotail faimena": "faimena_set",
    "dracotail mululu": "mululu_set",
    "dracotail pan": "pan_set",
  };
  const freshSetHopts = new Set();
  for (const h of [...(unit.hopt || []), ...(eff.markHopt || [])]) {
    if (h.endsWith("_set") && !state.usedHopt.includes(h)) {
      freshSetHopts.add(h);
      if (!next.usedHopt.includes(h)) next.usedHopt.push(h);
    }
  }
  for (const c of sentToGy) {
    const hId = dtailHoptMap[norm(c)];
    // Note: Faimena discarded for her OWN activation (faimena_fuse) is NOT Fusion Material!
    if (hId === "faimena_set" && (unit.hopt || []).includes("faimena_fuse")) continue;
    if (hId && !state.usedHopt.includes(hId)) {
      freshSetHopts.add(hId);
      if (!next.usedHopt.includes(hId)) next.usedHopt.push(hId);
    }
  }

  if (eff.autoSetDracotail) {
    const allowed = Math.min(eff.autoSetDracotail, freshSetHopts.size);
    if (allowed > 0) autoSetDracotailSpellTrap(next, allowed, false);
  }
  if (eff.autoSetTraps) {
    const allowed = Math.min(eff.autoSetTraps, freshSetHopts.size);
    if (allowed > 0) autoSetDracotailSpellTrap(next, allowed, true);
  }

  // Exact Going-1st optimal discard (Synchro Fellowship discard 1, Jet Synchron GY Revive discard 1)
  if (eff.smartDiscard && eff.smartDiscard > 0) {
    const keepSetDisc = new Set([...(eff.deckToHand || []), ...(eff.keepInHand || [])].map(norm));
    for (let d = 0; d < eff.smartDiscard; d++) {
      const pick = pickSmartDiscard(next.hand, keepSetDisc);
      if (pick && removeOne(next.hand, pick)) trackGy(pick);
    }
  }

  return next;
}

export function pickSmartDiscard(hand, keepNormSet = new Set()) {
  if (!hand || hand.length === 0) return null;
  const counts = new Map();
  for (const c of hand) counts.set(norm(c), (counts.get(norm(c)) || 0) + 1);

  const scoreDiscard = (card) => {
    const n = norm(card);
    if (keepNormSet.has(n)) return -1000;
    if (/mulcharmy (fuwalos|purulia|meowls)/i.test(card)) return 100;
    if (/jet synchron|scrap synchron|witchcrafter marka|witchcrafter schmietta|witchcrafter pittore|witchcrafter genni/i.test(card)) return 85;
    if ((counts.get(n) || 0) >= 2 && /synchro emergency|junk signal|duel evolution|crossout/i.test(card)) return 75;
    if (/stardust synchron|assault synchron/i.test(card)) return 65;
    if (/droll & lock bird|ghost ogre|crossout designator|duel evolution/i.test(card)) return 50;
    if ((counts.get(n) || 0) >= 2) return 45;
    if (/synchro emergency|infinite impermanence|forbidden crown/i.test(card)) return 30;
    if (/ash blossom|fydraulis harmonia|maxx/i.test(card)) return 15;
    return 20;
  };

  let best = null;
  let bestSc = -9999;
  for (const c of hand) {
    const sc = scoreDiscard(c);
    if (sc > bestSc) {
      bestSc = sc;
      best = c;
    }
  }
  return best || hand[0];
}

const FIELD_THREAT_PRIORITY = [
  "Cosmic Blazar Dragon",
  "Shooting Majestic Star Dragon",
  "Red-Eyes Dark Dragoon",
  "Baronne de Fleur",
  "Bystial Dis Pater",
  "Crimson Dragon",
  "Junk Speeder",
  "Witchcrafter Vice-Madame",
  "Witchcrafter Madame Verre",
  "W:P Fancy Ball",
  "Charmer Quartet in Bloom",
  "Witchcrafter Haine",
  "Witchcrafter Pupils",
  "Selene, Queen of the Master Magicians",
  "Mirrorjade the Iceblade Dragon",
  "Secreterion Dragon",
  "Dracotail Gulamel",
  "Predaplant Verte Anaconda",
  "S:P Little Knight",
  "Albion the Sanctifire Dragon",
  "Ecclesia and the Dark Dragon",
  "Blazing Cartesia, the Virtuous",
  "Dracotail Mululu",
  "Dracotail Lukias",
  "Dracotail Arthalion",
  "Fallen of the White Dragon",
  "Incredible Ecclesia, the Virtuous",
  "Dracotail Urgula",
  "Albion the Branded Dragon",
];

function pickHighestImpactFieldMonster(field) {
  if (!field || field.length === 0) return null;
  for (const name of FIELD_THREAT_PRIORITY) {
    const found = field.find((c) => norm(c) === norm(name));
    if (found) return found;
  }
  return field.find((c) => c !== "Primal Being Token") || field[0];
}

function isExtraDeckMonsterName(name, deckMeta) {
  const m = deckMeta?.byNorm?.get(norm(name));
  if (m) return m.section === "extraDeck";
  return /secreterion|mirrorjade|gulamel|arthalion|little knight|verte|ecclesia and the dark|albion the|lubellion|rindbrumm|titaniklad|khaos|mixousia|dogma/i.test(name);
}

// Apply an opponent's handtrap at the current step (or globally!)
export function applyHandtrap(state, activeUnit, htKey, deckMeta) {
  const next = cloneState(state);
  const key = norm(htKey);
  let note = "";

  if (key === "maxx_c" || key === "maxx") {
    if (!next.floodgates.includes("maxx_c")) next.floodgates.push("maxx_c");
    note = "Maxx \"C\" active — re-ranking all lines for minimal Special Summons!";
    return { nextState: next, note };
  }

  if (key === "fuwalos") {
    if (!next.floodgates.includes("fuwalos")) next.floodgates.push("fuwalos");
    note = "Mulcharmy Fuwalos active — minimizing Extra Deck & Main Deck Special Summons!";
    return { nextState: next, note };
  }

  if (key === "purulia") {
    if (!next.floodgates.includes("purulia")) next.floodgates.push("purulia");
    note = "Mulcharmy Purulia active — minimizing Normal & Special Summons from hand!";
    return { nextState: next, note };
  }

  if (key === "meowls") {
    if (!next.floodgates.includes("meowls")) next.floodgates.push("meowls");
    note = "Mulcharmy Meowls active — avoiding unnecessary GY/Banish revives!";
    return { nextState: next, note };
  }

  if (key === "izuna") {
    // K9-17 Izuna triggers on hand/GY monster effect -> sends K9-ØØ Lupis -> Lupis SS -> open Rank-5 threat!
    if (!next.floodgates.includes("izuna_live")) next.floodgates.push("izuna_live");
    note = "K9-17 Izuna + Lupis LIVE! Opponent threatens Quick Rank-5: K9-17 \"Ripper\" (Hand/GY negate) OR N.As.H. Knight (Attach)!";
    return { nextState: next, note };
  }

  if (key === "izuna_ripper" || key === "ripper") {
    // Spend Izuna+Lupis -> K9-17 "Ripper" negates a hand/GY monster effect!
    next.floodgates = next.floodgates.filter((f) => f !== "izuna_live");
    if (activeUnit) {
      const id = activeUnit.id || "";
      const eff = activeUnit.effects || {};
      if (id.startsWith("faimena_")) {
        const actHopt = (activeUnit.hopt || [])[0];
        if (actHopt && !next.usedHopt.includes(actHopt)) next.usedHopt.push(actHopt);
        if (removeOne(next.hand, "Dracotail Faimena")) next.gy.push("Dracotail Faimena");
        return { nextState: next, note: "K9-17 \"Ripper\" negated Dracotail Faimena in hand!" };
      }
      if (id.startsWith("urgula_gy_") || id === "shrouded_send_albaz") {
        const actHopt = (activeUnit.hopt || [])[0];
        if (actHopt && !next.usedHopt.includes(actHopt)) next.usedHopt.push(actHopt);
        return { nextState: next, note: `K9-17 "Ripper" negated ${activeUnit.label}!` };
      }
      if (id.startsWith("ss_walbaz_")) {
        // Negates Walbaz hand-SS effect (Albion/Dogma still sent for cost!)
        const spec = activeUnit.onHandtrap?.ash;
        if (spec) {
          const res = applyCustomHtSpec(next, spec, activeUnit, deckMeta);
          removeOne(res.field, "Fallen of the White Dragon");
          res.gy.push("Fallen of the White Dragon");
          return { nextState: res, note: "K9-17 \"Ripper\" negated Walbaz in hand (ED send for cost still triggers in EP!)." };
        }
      }
      // On a Fusion that triggers Dracotail GY Set(s): Fusion resolves, Ripper negates 1 GY Set trigger!
      if (eff.autoSetDracotail || eff.autoSetTraps) {
        const prevStLen = next.st.length;
        const resolved = applyUnit(next, activeUnit, deckMeta);
        if (resolved.st.length > prevStLen) {
          const cancelled = resolved.st.pop();
          const base = cancelled.replace(/\s*\(Set\)$/i, "");
          resolved.deck[base] = (resolved.deck[base] || 0) + 1;
        }
        return { nextState: resolved, note: "K9-17 \"Ripper\" negated 1 Dracotail GY Set trigger!" };
      }
    }
    return { nextState: next, note: "K9-17 \"Ripper\" negated hand/GY monster effect." };
  }

  if (key === "izuna_nash" || key === "nash") {
    // Spend Izuna+Lupis -> N.As.H. Knight non-destructively attaches highest-impact monster on field as Xyz material!
    next.floodgates = next.floodgates.filter((f) => f !== "izuna_live");
    const resolved = activeUnit ? applyUnit(next, activeUnit, deckMeta) : next;
    const victim = pickHighestImpactFieldMonster(resolved.field);
    if (victim && removeOne(resolved.field, victim)) {
      resolved.banished.push(victim); // Attached under N.As.H. Knight (NOT in GY!)
      return {
        nextState: resolved,
        note: `N.As.H. Knight attached ${victim} as Xyz material (no GY trigger)!`,
      };
    }
    return { nextState: resolved, note: "N.As.H. Knight resolved." };
  }

  if (key === "ogre") {
    // Ghost Ogre destroys ONLY the 1 face-up activated monster on field (effect still resolves!)
    if (activeUnit) {
      const resolved = applyUnit(next, activeUnit, deckMeta);
      const removed = removeOne(resolved.field, activeUnit.card);
      if (removed) resolved.gy.push(removed);
      return {
        nextState: resolved,
        note: `Ghost Ogre destroyed ${activeUnit.card} on field (effect still resolved!).`,
      };
    }
    return { nextState: next, note: "Ghost Ogre resolved." };
  }

  if (key === "harmonia") {
    // Fydraulis Harmonia (reveal 6):
    //   1) Destroys the activated monster on field (to GY), effect still resolves.
    //   2) Sends Synchro from ED (Golden Cloud Beast - Malong / Enigmaster Packbit):
    //      - If you ONLY had 1 monster on field -> identical to Ghost Ogre (merges automatically!)
    //      - If you had 2+ monsters on field -> Malong/Packbit ALSO removes a 2nd monster off your field!
    if (activeUnit) {
      const resolved = applyUnit(next, activeUnit, deckMeta);
      const destroyed = removeOne(resolved.field, activeUnit.card);
      if (destroyed) resolved.gy.push(destroyed);

      const secondVictim = pickHighestImpactFieldMonster(resolved.field);
      if (secondVictim && removeOne(resolved.field, secondVictim)) {
        if (isExtraDeckMonsterName(secondVictim, deckMeta)) {
          // Malong bounces Extra Deck monster back to Extra Deck (no GY trigger!)
          resolved.extra[secondVictim] = (resolved.extra[secondVictim] || 0) + 1;
          return {
            nextState: resolved,
            note: `Fydraulis Harmonia popped ${destroyed || activeUnit.card} AND Malong bounced ${secondVictim} to Extra Deck!`,
          };
        } else {
          // Packbit pushes Main Deck monster into S/T zone (locked out of monster zone & GY!)
          resolved.banished.push(secondVictim);
          return {
            nextState: resolved,
            note: `Fydraulis Harmonia popped ${destroyed || activeUnit.card} AND Packbit pushed ${secondVictim} to S/T!`,
          };
        }
      }
      return {
        nextState: resolved,
        note: `Fydraulis Harmonia destroyed ${destroyed || activeUnit.card} on field (1 monster -> same state as Ogre!).`,
      };
    }
    return { nextState: next, note: "Fydraulis Harmonia resolved." };
  }

  if (key === "griffoh" || key === "bls") {
    // Next Pack: Griffoh -> Mind Shuffle -> Skull Archfiend -> BLS Soldier of Light & Darkness!
    // Effect resolves, then BLS Special Summons and BANISHES 1 card you control (no GY triggers!).
    const resolved = activeUnit ? applyUnit(next, activeUnit, deckMeta) : next;
    const victim = pickHighestImpactFieldMonster(resolved.field);
    if (victim && removeOne(resolved.field, victim)) {
      resolved.banished.push(victim);
      return {
        nextState: resolved,
        note: `Griffoh → Mind Shuffle → BLS banished ${victim} from field (bypassed GY!).`,
      };
    }
    if (resolved.st.length > 0) {
      const stVictim = resolved.st.pop();
      resolved.banished.push(stVictim.replace(/\s*\(Set\)$/i, ""));
      return {
        nextState: resolved,
        note: `Griffoh → Mind Shuffle → BLS banished ${stVictim} from S/T!`,
      };
    }
    return { nextState: resolved, note: "Griffoh → BLS resolved." };
  }

  if (key === "spark") {
    // Dominus Spark: banishes 1 monster on field (effect still resolves!)
    if (activeUnit) {
      const resolved = applyUnit(next, activeUnit, deckMeta);
      const removed = removeOne(resolved.field, activeUnit.card) || resolved.field.pop();
      if (removed) resolved.banished.push(removed);
      return {
        nextState: resolved,
        note: `Dominus Spark banished ${removed || activeUnit.card} from field!`,
      };
    }
    return { nextState: next, note: "Dominus Spark resolved." };
  }

  if (key === "purge") {
    // Dominus Purge: negates effects that add from Deck to Hand (identical to Ash on searches!)
    const pSpec = activeUnit?.onHandtrap?.ash;
    if (pSpec) {
      const res = applyCustomHtSpec(next, pSpec, activeUnit, deckMeta);
      return { nextState: res, note: `Dominus Purge negated ${activeUnit.label}!` };
    }
  }

  if (key === "impulse") {
    // Dominus Impulse negates an effect that includes Special Summoning!
    // Only the activated card's activation HOPT is consumed (NEVER downstream summon/GY triggers!).
    const impSpec = activeUnit?.onHandtrap?.impulse || activeUnit?.onHandtrap?.ash;
    if (impSpec) {
      const res = applyCustomHtSpec(next, impSpec, activeUnit, deckMeta);
      return { nextState: res, note: impSpec.note || `Dominus Impulse negated ${activeUnit.label}!` };
    }
    if (activeUnit) {
      // Only consume the activation HOPT (first hopt tag, e.g. faimena_fuse / mululu_fuse / cartesia_fuse / rahu_act)
      const actHopt = (activeUnit.hopt || [])[0];
      if (actHopt && !next.usedHopt.includes(actHopt)) next.usedHopt.push(actHopt);
      if (activeUnit.needsNormalSummon) {
        next.normalSummonUsed = true;
        if (activeUnit.card && removeOne(next.hand, activeUnit.card)) next.field.push(activeUnit.card);
      }
      for (const c of activeUnit.effects?.consumeCard || []) {
        const rem = removeOne(next.hand, c) || removeOne(next.st, c);
        if (rem) next.gy.push(rem.replace(/\s*\(Set\)$/i, ""));
      }
      if (activeUnit.card === "Dracotail Faimena" || activeUnit.id?.startsWith("faimena_")) {
        if (removeOne(next.hand, "Dracotail Faimena")) next.gy.push("Dracotail Faimena");
      }
      return {
        nextState: next,
        note: `Dominus Impulse negated ${activeUnit.label}! Recalculating pivot...`,
      };
    }
    return { nextState: next, note: "Dominus Impulse resolved." };
  }

  if (key === "nibiru" || key === "nib") {
    // Wipe all monsters on field to GY, place Primal Being Token on field!
    for (const m of next.field) {
      if (m !== "Primal Being Token") next.gy.push(m);
    }
    next.field = ["Primal Being Token"];
    next.summonCount += 1;
    note = "Nibiru resolved — field wiped to GY (Token on field). Re-solving recovery from GY/Set/Hand!";
    return { nextState: next, note };
  }

  if (key === "droll") {
    const spec = activeUnit?.onHandtrap?.droll;
    if (spec) {
      const res = applyCustomHtSpec(next, spec, activeUnit, deckMeta);
      if (!res.floodgates.includes("droll")) res.floodgates.push("droll");
      return { nextState: res, note: spec.note || "Droll active — pivoted to zero-search lines!" };
    }
    if (!next.floodgates.includes("droll")) next.floodgates.push("droll");
    note = "Droll & Lock Bird active — all Deck-to-Hand searches disabled; showing Set/Fusion lines!";
    return { nextState: next, note };
  }

  // Step-specific Ash / Imperm / Bystial
  const mappedKey = key === "veiler" ? "imperm" : key === "belle" ? "bystial" : key;
  const spec = activeUnit?.onHandtrap?.[mappedKey];

  if (spec) {
    const res = applyCustomHtSpec(next, spec, activeUnit, deckMeta);
    return { nextState: res, note: spec.note || `${htKey.toUpperCase()} hit ${activeUnit.label} — adapted line!` };
  }

  // Clean generic fallback if unit doesn't define a custom handler for that handtrap
  if (activeUnit) {
    for (const h of activeUnit.hopt || []) {
      if (!next.usedHopt.includes(h)) next.usedHopt.push(h);
    }
    if (activeUnit.needsNormalSummon) next.normalSummonUsed = true;
    for (const c of activeUnit.effects?.consumeCard || []) {
      const rem = removeOne(next.hand, c) || removeOne(next.st, c);
      if (rem) next.gy.push(rem.replace(/\s*\(Set\)$/i, ""));
    }
    note = `${htKey.toUpperCase()} interrupted ${activeUnit.label} (OPT marked used) — recalculating best pivot!`;
  } else {
    note = `Recorded ${htKey.toUpperCase()}.`;
  }

  return { nextState: next, note };
}

function applyCustomHtSpec(next, spec, unit, deckMeta) {
  if (spec.nibiruWipe) {
    for (const m of next.field) next.gy.push(m);
    next.field = ["Primal Being Token"];
  }
  if (spec.consumeNS) next.normalSummonUsed = true;
  if (spec.setFloodgate && !next.floodgates.includes(spec.setFloodgate)) {
    next.floodgates.push(spec.setFloodgate);
  }
  for (const h of spec.consumeHopt || []) {
    if (!next.usedHopt.includes(h)) next.usedHopt.push(h);
  }
  for (const c of spec.consumeCard || []) {
    const rem = removeOne(next.hand, c) || removeOne(next.st, c);
    if (rem) next.gy.push(rem.replace(/\s*\(Set\)$/i, ""));
  }
  for (const c of spec.handToField || []) {
    if (removeOne(next.hand, c)) next.field.push(c);
  }
  for (const c of spec.handToGy || []) {
    if (c.startsWith("TAG:")) {
      const m = findGenericInHand(next.hand, c, [], deckMeta);
      if (m) { next.hand.splice(m.idx, 1); next.gy.push(m.card); }
    } else if (removeOne(next.hand, c)) next.gy.push(c);
  }
  for (const c of spec.fieldToGy || []) {
    if (removeOne(next.field, c)) next.gy.push(c);
  }
  for (const c of spec.fieldOrHandToGy || []) {
    if (removeOne(next.field, c)) next.gy.push(c);
    else if (removeOne(next.hand, c)) next.gy.push(c);
  }
  for (const c of spec.deckToHand || []) {
    if ((next.deck[c] || 0) > 0) { next.deck[c] -= 1; next.hand.push(c); }
  }
  for (const c of spec.deckToGy || []) {
    if ((next.deck[c] || 0) > 0) { next.deck[c] -= 1; next.gy.push(c); }
  }
  for (const c of spec.extraToField || []) {
    if ((next.extra[c] || 0) > 0) { next.extra[c] -= 1; next.field.push(c); }
  }
  for (const c of spec.extraToGy || []) {
    if ((next.extra[c] || 0) > 0) { next.extra[c] -= 1; next.gy.push(c); }
  }
  for (const c of spec.gyToBanish || []) {
    if (removeOne(next.gy, c)) next.banished.push(c);
  }
  for (const c of spec.setCard || []) {
    if (!next.st.includes(c)) next.st.push(c);
  }
  if (spec.autoSetDracotail) autoSetDracotailSpellTrap(next, spec.autoSetDracotail, false);
  if (spec.autoSetTraps) autoSetDracotailSpellTrap(next, spec.autoSetTraps, true);
  return next;
}

// Score an endboard state by total interruptions + resilience
export function scoreBoard(state, playSet, deckMeta, artIndex) {
  const vals = playSet.interruptionValues || {};
  let totalScore = 0;
  let intCount = 0;
  const items = [];
  const seen = new Set();

  const hasLv5Wc = state.field.some((f) => /vice-madame|pupils|madame verre|haine|marka/i.test(f));
  const addZone = (list, zoneName) => {
    for (const card of list) {
      if (card === "Witchcrafter Distortion (Set)" && !hasLv5Wc) continue;
      const def = vals[card];
      if (!def || def.zone !== zoneName) continue;
      if (seen.has(card)) continue;
      seen.add(card);
      totalScore += def.score;
      intCount += def.count;
      if (def.count > 0) {
        items.push({
          name: card.replace(/\s*\(Set\)$/i, ""),
          display: card,
          type: def.type,
          score: def.score,
          count: def.count,
          artFile: resolveArt(card, deckMeta, artIndex),
        });
      }
    }
  };

  addZone(state.field, "field");
  addZone(state.st, "st");

  // Opened settable Quick-Play / Trap interruptions in hand (0 summons, 0 searches, immune to HTs — auto-set at end of MP1!)
  for (const card of state.hand) {
    const setKey = `${card} (Set)`;
    if (setKey === "Witchcrafter Distortion (Set)" && !hasLv5Wc) continue;
    const def = vals[setKey];
    if (!def || def.zone !== "st" || seen.has(setKey)) continue;
    seen.add(setKey);
    totalScore += def.score;
    intCount += def.count;
    if (def.count > 0) {
      items.push({
        name: card,
        display: setKey,
        type: def.type,
        score: def.score,
        count: def.count,
        artFile: resolveArt(card, deckMeta, artIndex),
      });
    }
  }

  // Realistic Hand Interruption Check:
  // Dracotail Faimena in hand is ONLY a live interruption if you have >= 1 OTHER monster in hand or on field to fuse it with!
  const faimenaIdx = state.hand.findIndex((c) => norm(c) === "dracotail faimena");
  if (faimenaIdx >= 0) {
    const otherHandMonsters = state.hand.filter((c, i) => i !== faimenaIdx && isMonster(c, deckMeta));
    const hasFieldMonster = state.field.some((c) => c !== "Primal Being Token");
    const hasPartner = otherHandMonsters.length > 0 || hasFieldMonster;
    const hasPan = otherHandMonsters.some((c) => norm(c) === "dracotail pan");
    const def = vals["Dracotail Faimena"] || { score: 1.35, count: 1, type: "Hand Quick-Fusion" };

    if (hasPartner) {
      const fScore = def.score + (hasPan ? 0.35 : 0);
      totalScore += fScore;
      intCount += def.count;
      items.push({
        name: "Dracotail Faimena",
        display: hasPan ? "Dracotail Faimena + Pan (Hand)" : "Dracotail Faimena (Hand)",
        type: hasPan ? "Hand Quick-Fusion + Pan Pop" : def.type,
        score: fScore,
        count: def.count,
        artFile: resolveArt("Dracotail Faimena", deckMeta, artIndex),
      });
    } else {
      // Stranded Faimena without fusion material is follow-up only
      totalScore += 0.25;
    }
  }

  // Witchcrafter Golem Aruru in hand is live +1 INT Bounce/Protection if controlling a Spellcaster!
  if (state.hand.some((c) => norm(c) === "witchcrafter golem aruru") && state.field.some((c) => isSpellcaster(c, deckMeta))) {
    const def = vals["Witchcrafter Golem Aruru"] || { score: 1.25, count: 1, type: "Hand Quick Bounce / Protection" };
    totalScore += def.score;
    intCount += def.count;
    items.push({
      name: "Witchcrafter Golem Aruru",
      display: "Witchcrafter Golem Aruru (Hand)",
      type: def.type,
      score: def.score,
      count: def.count,
      artFile: resolveArt("Witchcrafter Golem Aruru", deckMeta, artIndex),
    });
  }

  // Witchcrafter Marka in GY is a live +1 INT Non-Targeting Tribute if controlling a Witchcrafter!
  if (state.gy.some((c) => norm(c) === "witchcrafter marka") && state.field.some((c) => isWitchcrafterMonster(c, deckMeta))) {
    const def = vals["Witchcrafter Marka (GY)"] || { score: 1.35, count: 1, type: "GY Revive + Non-Target Tribute Opp Monster" };
    totalScore += def.score;
    intCount += def.count;
    items.push({
      name: "Witchcrafter Marka",
      display: "Witchcrafter Marka (GY)",
      type: def.type,
      score: def.score,
      count: def.count,
      artFile: resolveArt("Witchcrafter Marka", deckMeta, artIndex),
    });
  }

  // Shooting Majestic Star Dragon + Assault Synchron in GY = 2 Clean Omni-Negates (Banishes self to negate -> Assault GY revives it immediately!)
  if (
    state.field.some((c) => norm(c) === "shooting majestic star dragon") &&
    state.gy.some((c) => norm(c) === "assault synchron") &&
    !(state.usedHopt || []).includes("assault_gy_revive")
  ) {
    totalScore += 1.55;
    intCount += 1;
    items.push({
      name: "Shooting Majestic (2nd Negate via Assault GY)",
      display: "Shooting Majestic + Assault GY",
      type: "2nd Omni-Negate + Banish (Assault Synchron GY Revive)",
      score: 1.55,
      count: 1,
      artFile: resolveArt("Assault Synchron", deckMeta, artIndex),
    });
  }

  // Insulator scaling: Victim Sanctuary & Junk Signal ONLY deliver full insulation value on top of a real multi-negate board (>=2 real INT)!
  if (playSet?.deckId === "synchron-emergency" && intCount < 2) {
    if (state.field.some((c) => norm(c) === "stardust dragon - victim sanctuary")) totalScore -= 0.45;
    if (state.st.some((c) => /junk signal/i.test(c)) || state.hand.some((c) => norm(c) === "junk signal")) totalScore -= 0.30;
  }

  // Exact Meta Draw-Tax Penalties under Maxx "C" & Mulcharmy (Fuwalos / Purulia / Meowls)!
  if (state.floodgates.includes("maxx_c")) {
    totalScore -= (state.specialSummonCount || 0) * 0.85;
  }
  if (state.floodgates.includes("fuwalos")) {
    // Fuwalos ONLY draws on Extra Deck & Main Deck Special Summons (NOT GY revives!)
    totalScore -= (state.edDeckSummons || 0) * 0.80;
  }
  if (state.floodgates.includes("purulia")) {
    // Purulia ONLY draws on Normal & Special Summons from the HAND!
    totalScore -= (state.handSummons || 0) * 0.78;
  }
  if (state.floodgates.includes("meowls")) {
    // Meowls ONLY draws on Special Summons from GY / Banishment!
    totalScore -= (state.gySummons || 0) * 0.72;
  }
  if (state.floodgates.includes("izuna_live")) {
    // If opponent still holds active Izuna + Lupis at end of MP1, N.As.H. Knight attaches your single highest-value face-up monster!
    const bestFieldItem = items
      .filter((it) => state.field.some((f) => norm(f) === norm(it.display) || norm(f) === norm(it.name)))
      .sort((a, b) => b.score - a.score)[0];
    if (bestFieldItem) {
      totalScore -= bestFieldItem.score;
      intCount = Math.max(0, intCount - bestFieldItem.count);
    }
  }
  if (
    !state.floodgates.includes("maxx_c") &&
    !state.floodgates.includes("fuwalos") &&
    !state.floodgates.includes("purulia")
  ) {
    if (state.summonCount < 5) totalScore += 0.12;
  }

  items.sort((a, b) => b.score - a.score);
  const certainScore = Number(totalScore.toFixed(2));
  const drawStats = estimateDrawValue(state, { intCount, score: certainScore }, playSet);
  const ceilingBonus = Math.max(0, (drawStats.ceilingScoreP90 || certainScore) - certainScore);
  const unbrickBonus = intCount <= 1 ? 1.65 * (drawStats.unbrickProb || 0) : 0;
  const proScore = Number((certainScore + 0.90 * (drawStats.drawScoreEV || 0) + 0.25 * ceilingBonus + unbrickBonus).toFixed(2));

  const drawNote =
    drawStats.effectiveDraws > 0
      ? ` [+${drawStats.effectiveDraws} Draw${drawStats.effectiveDraws > 1 ? "s" : ""}: Med ${drawStats.medianInt} / Ceil ${drawStats.ceilingInt}${intCount <= 1 && drawStats.unbrickProb >= 0.15 ? ` / ${Math.round(drawStats.unbrickProb * 100)}% Unbrick` : ""}]`
      : "";

  return {
    score: proScore,
    certainScore,
    intCount,
    certainInt: intCount,
    medianInt: drawStats.medianInt,
    expectedInt: drawStats.expectedInt,
    ceilingInt: drawStats.ceilingInt,
    drawIntEV: drawStats.drawIntEV,
    drawScoreEV: drawStats.drawScoreEV,
    unbrickProb: drawStats.unbrickProb,
    effectiveDraws: drawStats.effectiveDraws,
    topDrawTargets: drawStats.topDrawTargets,
    items,
    top3Cards: items.slice(0, 3).map((x) => ({ name: x.name, artFile: x.artFile })),
    summary: (items.map((x) => x.name).join(" + ") || (drawStats.effectiveDraws > 0 ? "Draw-Out Line" : "No board interruptions yet")) + drawNote,
  };
}

function stateKey(st) {
  return [
    [...st.hand].sort().join(","),
    [...st.field].sort().join(","),
    [...st.st].sort().join(","),
    [...st.gy].sort().join(","),
    [...st.banished].sort().join(","),
    [...st.usedHopt].sort().join(","),
    st.normalSummonUsed ? 1 : 0,
    st.fusionLocked ? 1 : 0,
    st.tributedThisTurn ? 1 : 0,
    st.drawCount || 0,
    st.mulliganCount || 0,
    st.floodgates.join(","),
  ].join("|");
}

const HT_LABELS = Object.fromEntries(
  Object.entries(BUCKET_META).map(([k, v]) => [k, v.label])
);

const ORDERED_HT_BUCKETS = buildMetaHandtrapDistribution().buckets.map((b) => b.id);

// Build a clean, 100% state-accurate visual card-art equation for any micro-play unit!
// Resolves exact materials on field, exact GY revive target, exact Deck summons, and exact summoning mechanic (SYNCHRO / FUSE / LINK / XYZ / NS / SS / REVIVE / TRIBUTE / SEARCH / SET)!
export function buildVisualFlow(unit, deckMeta, artIndex, state = null) {
  const eff = unit.effects || {};
  const req = unit.requires || {};
  const id = unit.id || "";
  const extraTargets = eff.extraToField || [];
  const firstExtraMeta = extraTargets.length > 0 ? deckMeta?.byNorm?.get(norm(extraTargets[0])) : null;
  const firstExtraType = String(firstExtraMeta?.cardType || firstExtraMeta?.type || "").toLowerCase();

  let badge = "ACT";
  if (id.startsWith("synchro_") || firstExtraType.includes("synchro")) badge = "SYNCHRO";
  else if (id.includes("xyz") || firstExtraType.includes("xyz")) badge = "XYZ";
  else if (unit.category === "link" || id.startsWith("link_") || id.startsWith("verte_") || firstExtraType.includes("link")) badge = "LINK";
  else if (firstExtraType.includes("fusion") || id.includes("faimena_") || id.includes("rahu_") || id.includes("cartesia_") || id.includes("mululu_") || id.includes("branded_fusion") || id.includes("fusion")) badge = "FUSE";
  else if (unit.needsNormalSummon) badge = "NS";
  else if (id.includes("tribute") || id.startsWith("junk_signal_")) badge = "TRIBUTE";
  else if (id.includes("revive") || id.includes("gy_ss") || id.startsWith("starjunk_ss")) badge = "REVIVE";
  else if (id.startsWith("set_")) badge = "SET";
  else if (id.includes("urgula_gy")) badge = "GY +1";
  else if (id.startsWith("ss_") || id.includes("_ss_")) badge = "SS";
  else if (id.startsWith("ketu_") || id.startsWith("rota_") || id.includes("_search_")) badge = "SEARCH";

  const makeItem = (name, zone = "") => {
    const clean = String(name || "").replace(/\s*\(Set\)$/i, "").trim();
    const isTag = clean.startsWith("TAG:");
    const label = isTag
      ? clean
          .replace("TAG:ANY_DRAGON_DRACOTAIL", "Dragon DT")
          .replace("TAG:ANY_DRACOTAIL_MONSTER", "Dtail")
          .replace("TAG:ANY_SPELLCASTER", "Spellcaster")
          .replace("TAG:ANY_MONSTER", "Any Mon")
      : clean
          .replace(/^Dracotail\s+/i, "")
          .replace(/, the Virtuous$/i, "")
          .replace(/ the Iceblade Dragon$/i, "")
          .replace(/ the Branded Dragon$/i, "")
          .replace(/^Fallen of the White Dragon$/i, "Walbaz")
          .replace(/^Predaplant Verte Anaconda$/i, "Verte")
          .replace(/^S:P Little Knight$/i, "S:P")
          .replace(/^Secreterion Dragon$/i, "Secreterion")
          .replace(/^Ecclesia and the Dark Dragon$/i, "Ecclesia Syn")
          .replace(/^Stardust Dragon - Victim Sanctuary$/i, "Victim Sanctuary")
          .replace(/^Accel Synchro Stardust Dragon$/i, "Accel Stardust")
          .replace(/^Golden Cloud Beast - Malong$/i, "Malong")
          .replace(/^Herald of the Arc Light$/i, "Herald")
          .replace(/^Duel Evolution - Assault Zone$/i, "Duel Evolution");
    return {
      name: clean,
      short: label,
      artFile: isTag ? null : resolveArt(clean, deckMeta, artIndex),
      isGeneric: isTag,
      zone,
    };
  };

  // Resolve ACTUAL cards from current state so every material, tribute, GY revive, and Deck SS is 100% explicit!
  const simField = state ? [...state.field] : [];
  const simHand = state ? [...state.hand] : [];
  const simGy = state ? [...state.gy] : [];
  const simDeck = state ? { ...state.deck } : null;
  const extraSet = new Set(extraTargets.map(norm));

  const inputs = [];
  const seenIn = new Set();
  const pushIn = (c, z = "") => {
    if (!c) return;
    const clean = String(c).replace(/\s*\(Set\)$/i, "").trim();
    const key = `${norm(clean)}|${z}`;
    if (seenIn.has(key)) return;
    seenIn.add(key);
    inputs.push(makeItem(clean, z));
  };

  // 1. Hand / Spell / Trap activators & costs
  for (const c of eff.consumeCard || []) {
    removeOne(simHand, c);
    pushIn(c, "H");
  }
  for (const c of eff.handToGy || []) {
    if (c.startsWith("TAG:")) {
      const m = state ? findGenericInHand(simHand, c, [], deckMeta) : null;
      if (m) {
        simHand.splice(m.idx, 1);
        pushIn(m.card, "H");
      } else pushIn(c, "H");
    } else {
      removeOne(simHand, c);
      pushIn(c, "H");
    }
  }
  for (const c of eff.handToField || []) {
    removeOne(simHand, c);
    pushIn(c, "H");
  }
  for (const c of eff.handToSet || []) {
    removeOne(simHand, c);
    pushIn(c, "H");
  }
  for (const c of eff.handToBanish || []) {
    removeOne(simHand, c);
    pushIn(c, "H");
  }

  // 2. GY banish costs (e.g. Synchro Fellowship GY / Jet Synchron GY / Assault Synchron GY)
  for (const c of eff.gyToBanish || []) {
    removeOne(simGy, c);
    pushIn(c, "GY");
  }

  // 3. Explicit Field materials / tributes
  const fieldZoneTag = badge === "TRIBUTE" ? "TRIB" : "FLD";
  for (const c of eff.fieldToGy || []) {
    if (c.startsWith("TAG:")) {
      const m = state ? findGenericInHand(simField, c, [], deckMeta) : null;
      if (m) {
        simField.splice(m.idx, 1);
        pushIn(m.card, fieldZoneTag);
      } else pushIn(c, fieldZoneTag);
    } else {
      removeOne(simField, c);
      pushIn(c, fieldZoneTag);
    }
  }
  for (const c of eff.fieldToBanish || []) {
    removeOne(simField, c);
    pushIn(c, "FLD");
  }
  for (const c of eff.fieldToExtra || []) {
    removeOne(simField, c);
    pushIn(c, "FLD");
  }
  for (const c of eff.fieldOrHandToGy || []) {
    if (removeOne(simField, c)) pushIn(c, "FLD");
    else {
      removeOne(simHand, c);
      pushIn(c, "H");
    }
  }

  // 4. Generic Field materials / Tributes (fieldAnyToGy) — pick ACTUAL cards from state.field!
  if (eff.fieldAnyToGy && eff.fieldAnyToGy > 0 && state) {
    const bossRx = /dragoon|vice-madame|pupils|fancy ball|quartet|little knight|mirrorjade|secreterion|gulamel|blazar|quasar|baronne|dis pater|savage|majestic|madame verre|haine|herald of the arc light|scrap warrior|victim sanctuary|kewl tune|crimson dragon/i;
    let remaining = eff.fieldAnyToGy;
    // If unit requires one of req.anyField (e.g. Junk Synchron / Starjunk Synchron for Junk Speeder!), pick that exact tuner FIRST!
    if (req.anyField && req.anyField.length > 0 && remaining > 0) {
      const reqMatchIdx = simField.findIndex((m) => req.anyField.some((r) => norm(r) === norm(m)));
      if (reqMatchIdx >= 0) {
        const picked = simField.splice(reqMatchIdx, 1)[0];
        pushIn(picked, fieldZoneTag);
        remaining--;
      }
    }
    // If unit also requires a specific non-Tuner in req.anyField2 (e.g. Assault Sonic / Junk Meister for Junk Speeder!), pick it SECOND!
    if (req.anyField2 && req.anyField2.length > 0 && remaining > 0) {
      const reqMatchIdx2 = simField.findIndex((m) => req.anyField2.some((r) => norm(r) === norm(m)));
      if (reqMatchIdx2 >= 0) {
        const picked2 = simField.splice(reqMatchIdx2, 1)[0];
        pushIn(picked2, fieldZoneTag);
        remaining--;
      }
    }
    for (let k = 0; k < remaining; k++) {
      let idx = simField.findIndex((m) => m !== "Primal Being Token" && !bossRx.test(m));
      if (idx < 0) idx = simField.findIndex((m) => m !== "Primal Being Token");
      if (idx >= 0) {
        const picked = simField.splice(idx, 1)[0];
        pushIn(picked, fieldZoneTag);
      }
    }
  }

  // Fallback for trigger units with no card-movement cost (e.g. Stardust Synchron on-field trigger)
  if (inputs.length === 0) {
    for (const c of req.handOrSet || []) pushIn(c, "H");
    for (const c of req.field || []) pushIn(c, "FLD");
    for (const c of req.hand || []) pushIn(c, "H");
    if (inputs.length === 0 && req.gy) {
      for (const c of req.gy) pushIn(c, "GY");
    }
    if (inputs.length === 0 && unit.card && !extraSet.has(norm(unit.card))) {
      pushIn(unit.card, "FLD");
    }
  }

  // ── OUTPUTS (RIGHT of arrow) + FOLLOW-UP DECK SUMMONS (separate row for Speeder!) ──
  const outputs = [];
  const followUps = [];
  const seenOut = new Set();
  const pushOut = (c, z = "") => {
    if (!c) return;
    const clean = String(c).replace(/\s*\(Set\)$/i, "").trim();
    const key = `${norm(clean)}|${z}`;
    if (seenOut.has(key)) return;
    seenOut.add(key);
    outputs.push(makeItem(clean, z));
  };

  for (const c of extraTargets) pushOut(c, "ED");

  // Resolve ACTUAL deckToField cards currently remaining in state.deck (capped by open Main Monster Zones!)
  const actualDeckSummons = [];
  const openMmzSlots = state ? Math.max(0, 6 - simField.length - extraTargets.length) : 5;
  for (const c of eff.deckToField || []) {
    if (actualDeckSummons.length >= openMmzSlots) break;
    if (!simDeck || (simDeck[c] || 0) > 0) {
      if (simDeck) simDeck[c] = Math.max(0, (simDeck[c] || 0) - 1);
      actualDeckSummons.push(c);
    }
  }
  if (extraTargets.length > 0 && actualDeckSummons.length >= 2) {
    // e.g. Junk Speeder -> show Junk Speeder cleanly in main equation, and ALL Deck summons in dedicated "DECK SS:" row!
    for (const c of actualDeckSummons) followUps.push(makeItem(c, "DECK"));
  } else {
    for (const c of actualDeckSummons) pushOut(c, "DECK");
  }

  // Resolve ACTUAL GY revive target(s)!
  const actualGyRevives = [];
  for (const c of eff.gyToField || []) {
    if (!state || removeOne(simGy, c)) {
      actualGyRevives.push(c);
      pushOut(c, "GY→F");
    }
  }
  if (eff.anyGyToField && eff.anyGyToField.length > 0) {
    let pickedGy = null;
    if (state) {
      for (const c of eff.anyGyToField) {
        if (removeOne(simGy, c)) {
          pickedGy = c;
          break;
        }
      }
    } else {
      pickedGy = eff.anyGyToField[0];
    }
    if (pickedGy) {
      actualGyRevives.push(pickedGy);
      pushOut(pickedGy, "GY→F");
    }
  }

  // Searches / Adds to Hand
  const actualAdds = [];
  for (const c of eff.deckToHand || []) {
    if (!simDeck || (simDeck[c] || 0) > 0) {
      if (simDeck) simDeck[c] = Math.max(0, (simDeck[c] || 0) - 1);
      actualAdds.push(c);
      pushOut(c, "+H");
    }
  }
  for (const c of eff.gyToHand || []) {
    if (!state || removeOne(simGy, c)) {
      actualAdds.push(c);
      pushOut(c, "+H");
    }
  }
  for (const c of eff.banishedToField || []) {
    actualGyRevives.push(c);
    pushOut(c, "BAN→F");
  }
  for (const c of eff.setCard || []) pushOut(c, "SET");
  for (const c of eff.handToSet || []) pushOut(c, "SET");

  // Resolve EXACT smart discard (e.g. Synchro Fellowship discard 1, Jet Synchron GY Revive discard 1)
  const discards = [];
  if (eff.smartDiscard && eff.smartDiscard > 0) {
    const simHandPostAdd = [...simHand, ...actualAdds];
    const keepSetDisc = new Set([...actualAdds, ...(eff.keepInHand || [])].map(norm));
    for (let d = 0; d < eff.smartDiscard; d++) {
      const pick = pickSmartDiscard(simHandPostAdd, keepSetDisc);
      if (pick && removeOne(simHandPostAdd, pick)) {
        discards.push(makeItem(pick, "DISC"));
      }
    }
  }

  // If pure field summon / mill with no other outputs (e.g. NS Starjunk / SS Assault Synchron)
  if (outputs.length === 0) {
    for (const c of eff.handToField || []) pushOut(c, "FLD");
    for (const c of eff.deckToGy || []) pushOut(c, "MILL");
  }

  // Build crystal-clear exact-target plain-English summary (NEVER vague "Revive Lv2/1" or "Tribute 1"!)
  const fmtNames = (arr) => arr.map((x) => x.name).join(" + ");
  const parts = [];
  const needsMeisterLvReduce =
    badge === "SYNCHRO" &&
    extraTargets.some((c) => norm(c) === "junk speeder" || norm(c) === "herald of the arc light") &&
    inputs.some((x) => norm(x.name) === "junk meister");

  if (badge === "SYNCHRO" || badge === "FUSE" || badge === "LINK" || badge === "XYZ") {
    if (needsMeisterLvReduce) {
      const targetLv = extraTargets.some((c) => norm(c) === "junk speeder") ? 2 : 3;
      parts.push(`Junk Meister eff (Lv 4 → ${targetLv})`);
    }
    const verbWord = badge === "SYNCHRO" ? "Synchro" : badge === "FUSE" ? "Fusion" : badge === "LINK" ? "Link" : "Xyz";
    const matStr = inputs.length > 0 ? ` (${fmtNames(inputs)})` : "";
    const edStr = extraTargets.join(" + ");
    parts.push(`${verbWord} ${edStr}${matStr}`);
    if (followUps.length > 0) parts.push(`Deck SS: ${followUps.map((f) => f.name).join(", ")}`);
    else if (actualDeckSummons.length > 0) parts.push(`Deck SS: ${actualDeckSummons.join(", ")}`);
    if (actualGyRevives.length > 0) parts.push(`Revive GY: ${actualGyRevives.join(", ")}`);
    if (actualAdds.length > 0) parts.push(`Add: ${actualAdds.join(" + ")}`);
  } else if (badge === "TRIBUTE") {
    const actCard = (eff.consumeCard || [])[0] || unit.card || "";
    const tribs = inputs.filter((x) => x.zone === "TRIB" || x.zone === "FLD").map((x) => x.name);
    const tribStr = tribs.length > 0 ? `Tribute ${tribs.join(" + ")}` : "Tribute";
    parts.push(`${actCard ? `${actCard}: ` : ""}${tribStr}`);
    if (actualDeckSummons.length > 0) parts.push(`Deck SS: ${actualDeckSummons.join(" + ")}`);
    if (actualAdds.length > 0) parts.push(`Add: ${actualAdds.join(" + ")}`);
  } else if (badge === "SET") {
    parts.push(`Set ${(eff.handToSet || eff.setCard || [unit.card]).join(" + ")}`);
  } else {
    const leadVerb = badge === "NS" ? "NS" : badge === "REVIVE" ? "SS" : badge === "SS" ? "SS" : "";
    const inNames = inputs.map((x) => (x.zone === "GY" ? `${x.name} (GY)` : x.name));
    if (leadVerb && inNames.length > 0) parts.push(`${leadVerb} ${inNames.join(" + ")}`);
    else if (inNames.length > 0) parts.push(inNames.join(" + "));
    if (actualDeckSummons.length > 0) parts.push(`Deck SS: ${actualDeckSummons.join(" + ")}`);
    if (actualGyRevives.length > 0) parts.push(`Revive ${actualGyRevives.join(" + ")} (GY)`);
    if (actualAdds.length > 0) parts.push(`Add: ${actualAdds.join(" + ")}`);
    if ((eff.deckToGy || []).length > 0) parts.push(`Mill: ${eff.deckToGy.join(" + ")}`);
  }
  if (discards.length > 0) parts.push(`Discard: ${discards.map((d) => d.name).join(" + ")}`);
  const resolvedText = parts.join(" → ") || unit.label;

  let extraTag = "";
  if (eff.autoSetTraps) extraTag = `+${eff.autoSetTraps} Trap${eff.autoSetTraps > 1 ? "s" : ""}`;
  else if (eff.autoSetDracotail) extraTag = `+${eff.autoSetDracotail} DT S/T`;
  else if (discards.length > 0) extraTag = `DISC: ${discards[0].short}`;

  return {
    badge,
    inputs: inputs.slice(0, 3),
    outputs: outputs.slice(0, 4),
    followUps: followUps.slice(0, 5),
    followUpLabel: followUps.length > 0 ? "DECK SS" : "",
    discards,
    needsMeisterLvReduce,
    resolvedText,
    extraTag,
  };
}

// Compute ONLY the handtraps that can ACTUALLY legally activate on THIS exact unit at THIS state!
// Pairs identical-effect handtraps (from mergedHtGroups when available, e.g. Ash/Purge, Ogre/Harmonia)
// so the user never sees impossible options like Bystial on Lukias or Impulse on Arthalion!
export function getLegalHandtrapsForUnit(state, unit, deckMeta, artIndex, mergedHtGroups = null) {
  if (!unit) return [];
  const legalIds = ORDERED_HT_BUCKETS.filter((ht) => canOpponentFireHt(state, unit, ht));
  if (legalIds.length === 0) return [];

  // Group equivalent handtraps that lead to the EXACT same post-state!
  const grouped = [];
  const used = new Set();

  if (Array.isArray(mergedHtGroups) && mergedHtGroups.length > 0) {
    for (const g of mergedHtGroups) {
      const hts = (g.hts || []).filter((h) => legalIds.includes(h) && !used.has(h));
      if (hts.length === 0) continue;
      // Sort by meta priority so primary card (e.g. Ash before Purge, Ogre before Harmonia) comes first!
      hts.sort((a, b) => ORDERED_HT_BUCKETS.indexOf(a) - ORDERED_HT_BUCKETS.indexOf(b));
      for (const h of hts) used.add(h);
      const primary = hts[0];
      const pm = BUCKET_META[primary] || { short: primary, key: "", label: primary, cardName: primary };
      const pairLabel = hts.map((h) => BUCKET_META[h]?.short || h).join(" / ");
      grouped.push({
        id: primary,
        hts,
        key: pm.key,
        short: pairLabel,
        label: hts.map((h) => BUCKET_META[h]?.label || h).join(" = "),
        artFile: resolveArt(pm.cardName, deckMeta, artIndex),
        secondaryArtFile: hts.length > 1 ? resolveArt(BUCKET_META[hts[1]]?.cardName, deckMeta, artIndex) : null,
        survivingInt: g.surviving0HtInt ?? null,
      });
    }
  }

  for (const ht of legalIds) {
    if (used.has(ht)) continue;
    const m = BUCKET_META[ht] || { short: ht, key: "", label: ht, cardName: ht };
    grouped.push({
      id: ht,
      hts: [ht],
      key: m.key,
      short: m.short,
      label: m.label,
      artFile: resolveArt(m.cardName, deckMeta, artIndex),
      secondaryArtFile: null,
      survivingInt: null,
    });
  }

  // Sort by meta frequency of the primary handtrap
  grouped.sort((a, b) => ORDERED_HT_BUCKETS.indexOf(a.id) - ORDERED_HT_BUCKETS.indexOf(b.id));

  // If K9-17 Izuna + Lupis are ALREADY live on opponent's board, surface 1-click Ripper & N.As.H. Knight resolutions!
  if (state.floodgates.includes("izuna_live")) {
    if (canOpponentFireHt(state, unit, "izuna_ripper")) {
      grouped.unshift({
        id: "izuna_ripper",
        hts: ["izuna_ripper"],
        key: "X",
        short: "Ripper (Negate)",
        label: 'K9-17 "Ripper" — Negate Hand/GY Effect',
        artFile: resolveArt('K9-17 "Ripper"', deckMeta, artIndex),
        secondaryArtFile: null,
        survivingInt: null,
      });
    }
    if (canOpponentFireHt(state, unit, "izuna_nash")) {
      grouped.unshift({
        id: "izuna_nash",
        hts: ["izuna_nash"],
        key: "K",
        short: "N.As.H. (Attach)",
        label: "N.As.H. Knight — Attach Monster as Xyz Mat",
        artFile: resolveArt("N.As.H. Knight", deckMeta, artIndex),
        secondaryArtFile: null,
        survivingInt: null,
      });
    }
  }
  return grouped;
}

function countOrthogonalHandBonus(state, leafSummary, playSet) {
  const vals = playSet.interruptionValues || {};
  const leafLower = String(leafSummary || "").toLowerCase();
  let bonusInt = 0;
  let bonusScore = 0;
  const bonusNames = [];
  const seen = new Set();
  for (const c of state.hand || []) {
    const setKey = `${c} (Set)`;
    const def = vals[setKey];
    if (!def || def.zone !== "st" || seen.has(setKey)) continue;
    seen.add(setKey);
    if (!leafLower.includes(c.toLowerCase())) {
      bonusInt += def.count || 0;
      bonusScore += def.score || 0;
      bonusNames.push(c);
    }
  }
  return { bonusInt, bonusScore, bonusNames };
}

const META_DIST_CACHE = buildMetaHandtrapDistribution();
const HT_OPEN_PROB_PCT = Object.fromEntries(
  (META_DIST_CACHE.buckets || []).map((b) => [b.id, Math.round((b.prob || 0) * 100)])
);

function buildScaryHandtraps(htBreakdown, certainInt) {
  const threats = [];
  for (const hb of htBreakdown || []) {
    const dropInt = Math.max(0, certainInt - (hb.survivingInt || 0));
    if (dropInt <= 0) continue;
    const usagePct = HT_OPEN_PROB_PCT[hb.ht] || 10;
    const risk = Number(((usagePct / 100) * dropInt).toFixed(2));
    threats.push({
      ht: hb.ht,
      label: BUCKET_META[hb.ht]?.short || hb.label || hb.ht,
      dropInt,
      survivingInt: hb.survivingInt,
      usagePct,
      risk,
      chokepoint: hb.chokepoint || null,
    });
  }
  threats.sort((a, b) => b.risk - a.risk || b.dropInt - a.dropInt);
  return threats.slice(0, 3);
}

// Priority-Guided Beam Search for deep 12-15 step combos (Witchcrafter / Synchron / Dracotail)
function beamSearchBestLeaf(startState, firstUnit, playSet, deckMeta, artIndex, { maxDepth = 14, beamWidth = 36, deadlineMs = 0 } = {}) {
  const units = playSet.units || [];
  const afterFirst = firstUnit ? applyUnit(startState, firstUnit, deckMeta) : startState;
  const initEval = scoreBoard(afterFirst, playSet, deckMeta, artIndex);
  const initPath = firstUnit ? [firstUnit] : [];

  let bestLeaf = { state: afterFirst, path: initPath, eval: initEval };
  let frontier = [bestLeaf];
  const visited = new Set([stateKey(afterFirst)]);

  // Heuristic potential score so mid-combo engine states (Speeder, Walpurgis, Scrap Warrior, Malong, Accel, Crimson, Blazar->Majestic) survive beam pruning!
  const enginePotential = (st) => {
    let ep = Math.min(5, st.field.length) * 0.38;
    if (st.st.some((x) => /walpurgis|empire/i.test(x))) ep += 0.8;
    if (st.field.some((x) => /junk speeder/i.test(x))) ep += 6.5;
    if (st.field.some((x) => /scrap warrior|vice-madame|cross-sheep|selene|magicians' souls|accel synchro|kewl tune|assault sonic warrior/i.test(x))) ep += 2.6;
    if (st.field.some((x) => /golden cloud beast|the star ham|crimson dragon|stardust dragon/i.test(x))) ep += 2.4;
    if (st.field.some((x) => /cosmic blazar/i.test(x)) && (st.gy.some((x) => /wheel synchron|synchro fellowship/i.test(x)) || st.field.some((x) => /crimson dragon/i.test(x)))) ep += 3.2;
    if (st.tributedThisTurn && st.gy.some((x) => /victim sanctuary/i.test(x)) && !(st.usedHopt || []).includes("victim_gy_ss")) ep += 2.5;
    if (st.field.some((x) => /wheel synchron/i.test(x)) && !(st.usedHopt || []).includes("wheel_extra_ns") && st.hand.some((x) => /junk synchron|starjunk synchron|assault sonic/i.test(x))) ep += 2.2;
    if (st.hand.some((x) => /synchro fellowship|junk signal|junk synchron|starjunk synchron|scrap synchron|celebration|walpurgis|gaze of timaeus|verre, the maid|genni, the maid/i.test(x))) ep += 1.6;
    if (st.gy.some((x) => /synchro fellowship/i.test(x)) && st.hand.some((x) => /junk synchron|starjunk synchron/i.test(x))) ep += 2.2;
    return ep;
  };
  const beamPriority = (item) => item.eval.score + enginePotential(item.state);

  for (let depth = initPath.length; depth < maxDepth && frontier.length > 0; depth++) {
    if (deadlineMs > 0 && Date.now() > deadlineMs) break;
    const nextGen = [];
    for (const cur of frontier) {
      for (const nu of units) {
        if (!canRunUnit(cur.state, nu, deckMeta)) continue;
        const ns = applyUnit(cur.state, nu, deckMeta);
        const k = stateKey(ns);
        if (visited.has(k)) continue;
        visited.add(k);
        const ev = scoreBoard(ns, playSet, deckMeta, artIndex);
        const item = { state: ns, path: [...cur.path, nu], eval: ev };
        if (
          ev.score > bestLeaf.eval.score ||
          (ev.score === bestLeaf.eval.score && ev.certainInt > bestLeaf.eval.certainInt) ||
          (ev.score === bestLeaf.eval.score && ev.certainInt === bestLeaf.eval.certainInt && item.path.length < bestLeaf.path.length)
        ) {
          bestLeaf = item;
        }
        nextGen.push(item);
      }
      if (deadlineMs > 0 && Date.now() > deadlineMs) break;
    }
    if (nextGen.length === 0) break;

    // Stratified Diversity Beam: prevent 80 permutations of an early 5-INT board from crowding out
    // high-ceiling setup engines (Scrap Warrior -> Fellowship -> Junk Speeder, Walpurgis -> Vice-Madame -> Souls)!
    nextGen.sort((a, b) => beamPriority(b) - beamPriority(a));
    const chosen = [];
    const chosenSet = new Set();
    const summaryCap = new Map();
    const mainQuota = Math.max(1, Math.floor(beamWidth * 0.72));
    for (const it of nextGen) {
      if (chosen.length >= mainQuota) break;
      const sumKey = `${it.eval.summary}|${it.state.field.length}`;
      const cnt = summaryCap.get(sumKey) || 0;
      if (cnt >= 3) continue; // at most 3 permutations of the same intermediate board!
      summaryCap.set(sumKey, cnt + 1);
      chosen.push(it);
      chosenSet.add(it);
    }
    // Reserve remaining ~28% of beam specifically for highest pure engine-potential lines (Speeder / Scrap Warrior / Walpurgis)
    const byEngine = nextGen
      .filter((it) => !chosenSet.has(it))
      .sort((a, b) => enginePotential(b.state) - enginePotential(a.state) || b.eval.score - a.eval.score);
    for (const it of byEngine) {
      if (chosen.length >= beamWidth) break;
      chosen.push(it);
    }
    frontier = chosen;
  }
  return bestLeaf;
}

// Fast beam-guided 16-HT Expectiminimax evaluator for a single specific hand
function evaluateUnitDeepBeamAdversarial(state, firstUnit, cleanLeaf, playSet, deckMeta, artIndex, { includeTwoHt = true, recBeamW = 14, recDepth = 10, deadlineMs = 0 } = {}) {
  const dist = META_DIST_CACHE;
  const scenarios = dist.scenarios || [];
  const cleanScore = cleanLeaf.eval.score;
  const cleanInt = cleanLeaf.eval.intCount;
  const cleanPath = cleanLeaf.path || [firstUnit];

  // Evaluate 1-HT resilience across all active MDM buckets by testing opponent firing at EVERY legal step along cleanPath
  const oneHtResults = new Map();
  const htBreakdown = [];
  let worstChokepoint = null;
  let worstDrop = 0;

  // Precompute intermediate states along cleanPath
  const pathStates = [state];
  for (let i = 0; i < cleanPath.length; i++) {
    pathStates.push(applyUnit(pathStates[i], cleanPath[i], deckMeta));
  }

  for (const b of dist.buckets || []) {
    const ht = b.id;
    let minScore = cleanScore;
    let minInt = cleanInt;
    let chokeLabel = null;
    let chokeUnitId = null;

    if (deadlineMs <= 0 || Date.now() < deadlineMs) {
      // Opponent picks the WORST legal chokepoint step along our combo (MIN player!)
      for (let stepIdx = 0; stepIdx < Math.min(cleanPath.length, 6); stepIdx++) {
        const stBefore = pathStates[stepIdx];
        const unit = cleanPath[stepIdx];
        if (!canOpponentFireHt(stBefore, unit, ht)) continue;
        const hitRes = applyHandtrap(stBefore, unit, ht, deckMeta);
        const postHtState = hitRes?.nextState || hitRes?.state || hitRes;
        if (!postHtState || !postHtState.field) continue;

        const recLeaf = beamSearchBestLeaf(postHtState, null, playSet, deckMeta, artIndex, {
          maxDepth: recDepth,
          beamWidth: recBeamW,
          deadlineMs,
        });
        if (recLeaf.eval.score < minScore || (recLeaf.eval.score === minScore && recLeaf.eval.intCount < minInt)) {
          minScore = recLeaf.eval.score;
          minInt = recLeaf.eval.intCount;
          chokeLabel = unit.label;
          chokeUnitId = unit.id;
        }
      }
    }

    oneHtResults.set(ht, { score: minScore, int: minInt, chokeLabel, chokeUnitId });
    htBreakdown.push({
      ht,
      label: HT_LABELS[ht] || ht,
      survivingInt: minInt,
      survivingScore: Number(minScore.toFixed(2)),
      chokepoint: chokeLabel,
    });
    const drop = Number(Math.max(0, cleanScore - minScore).toFixed(2));
    if (chokeLabel && drop > worstDrop) {
      worstDrop = drop;
      worstChokepoint = { ht, unitId: chokeUnitId, unitLabel: chokeLabel, drop };
    }
  }

  // Combine 0-HT, 1-HT, and conservative 2-HT scenarios weighted by exact MDM probabilities
  let evWeighted = 0;
  let allW = 0;
  let oneIntSum = 0;
  let oneW = 0;
  let twoIntSum = 0;
  let twoW = 0;

  for (const sc of scenarios) {
    const w = sc.weight || 0;
    if (w <= 0) continue;
    if (sc.count === 0) {
      evWeighted += w * cleanScore;
      allW += w;
    } else if (sc.count === 1) {
      const r = oneHtResults.get(sc.hts[0]) || { score: cleanScore, int: cleanInt };
      evWeighted += w * r.score;
      allW += w;
      oneIntSum += w * r.int;
      oneW += w;
    } else if (sc.count === 2 && includeTwoHt) {
      const rA = oneHtResults.get(sc.hts[0]) || { score: cleanScore, int: cleanInt };
      const rB = oneHtResults.get(sc.hts[1]) || { score: cleanScore, int: cleanInt };
      const dropA = Math.max(0, cleanScore - rA.score);
      const dropB = Math.max(0, cleanScore - rB.score);
      const estScore = Math.max(0, cleanScore - Math.min(cleanScore, dropA + dropB * 0.72));
      const dropIntA = Math.max(0, cleanInt - rA.int);
      const dropIntB = Math.max(0, cleanInt - rB.int);
      const estInt = Math.max(0, Math.round(cleanInt - Math.min(cleanInt, dropIntA + dropIntB * 0.72)));
      evWeighted += w * estScore;
      allW += w;
      twoIntSum += w * estInt;
      twoW += w;
    }
  }

  return {
    metaEV: Number((evWeighted / Math.max(1e-6, allW)).toFixed(2)),
    oneHtAvgInt: oneW > 0 ? Number((oneIntSum / oneW).toFixed(1)) : cleanInt,
    twoHtAvgInt: twoW > 0 ? Number((twoIntSum / twoW).toFixed(1)) : Math.max(0, cleanInt - 2),
    htBreakdown,
    worstChokepoint,
  };
}

// Stage 2: Dedicated Depth-15 Priority-Guided Beam Search + 16-HT Expectiminimax on ONE specific hand!
export function planNextOptionsDeepBeam(state, playSet, deckMeta, artIndex, { maxDepth = 15, beamWidth = 60, maxMs = 2600 } = {}) {
  const tStart = performance.now ? performance.now() : Date.now();
  const deadline = Date.now() + maxMs;
  const units = playSet.units || [];
  const currentBoard = scoreBoard(state, playSet, deckMeta, artIndex);
  const immediateUnits = units.filter((u) => canRunUnit(state, u, deckMeta));

  if (immediateUnits.length === 0) {
    return {
      source: "deep-beam-16ht",
      atlasNodeId: null,
      lookupMs: Number(((performance.now ? performance.now() : Date.now()) - tStart).toFixed(2)),
      currentBoard,
      isComplete: true,
      isFork: false,
      handtrapsInHand: state.hand.filter((c) => (deckMeta.byNorm.get(norm(c))?.tags || []).includes("HANDTRAP")),
      options: [],
      handtrapButtons: [],
    };
  }

  // Phase 1 (~55% budget for deep Synchron climbs, ~42% otherwise): wide beam clean search for every immediate legal starter/move
  const isDeepComboDeck = playSet?.deckId === "synchron-emergency";
  const effDepth = isDeepComboDeck ? Math.max(maxDepth, 24) : maxDepth;
  const effBeamW = isDeepComboDeck ? Math.max(beamWidth, 90) : beamWidth;
  const phase1Share = isDeepComboDeck ? 0.56 : 0.42;
  const cleanDeadline = Date.now() + Math.round(maxMs * phase1Share);
  const perMoveMs = Math.max(60, Math.floor((maxMs * (phase1Share - 0.02)) / Math.max(1, immediateUnits.length)));
  const candidates = [];
  for (const firstUnit of immediateUnits) {
    const moveDeadline = Math.min(cleanDeadline, Date.now() + perMoveMs);
    const cleanLeaf = beamSearchBestLeaf(state, firstUnit, playSet, deckMeta, artIndex, {
      maxDepth: effDepth,
      beamWidth: effBeamW,
      deadlineMs: moveDeadline,
    });
    candidates.push({ firstUnit, cleanLeaf });
  }

  // Sort by deep clean ProScore + ceiling and run full 16-HT Expectiminimax on top 4 contenders with dedicated Phase-2 budget!
  candidates.sort((a, b) => b.cleanLeaf.eval.score - a.cleanLeaf.eval.score || b.cleanLeaf.eval.certainInt - a.cleanLeaf.eval.certainInt);
  const finalists = candidates.slice(0, maxMs < 700 ? 3 : 4);
  const options = [];
  const phase2Start = Date.now();
  const phase2Budget = Math.max(220, deadline - phase2Start);
  const perFinalistMs = Math.max(70, Math.floor(phase2Budget / Math.max(1, finalists.length)));

  for (const { firstUnit, cleanLeaf } of finalists) {
    const finDeadline = Date.now() + perFinalistMs;
    const adv = evaluateUnitDeepBeamAdversarial(state, firstUnit, cleanLeaf, playSet, deckMeta, artIndex, {
      includeTwoHt: true,
      recBeamW: maxMs < 700 ? 6 : 10,
      recDepth: maxMs < 700 ? 8 : 10,
      deadlineMs: finDeadline,
    });

    const pathSafe = new Map();
    const pathWeak = new Map();
    const addBadge = (map, name) => {
      const b = resolveHtBadge(name, deckMeta, artIndex);
      if (!map.has(b.name)) map.set(b.name, b);
    };
    for (const hb of adv.htBreakdown || []) {
      const drop = Math.max(0, cleanLeaf.eval.intCount - hb.survivingInt);
      if (hb.survivingInt >= 3 && drop <= 1) addBadge(pathSafe, hb.ht === "maxx_c" ? 'Maxx "C"' : hb.label);
      else if (drop >= 2 || hb.survivingInt <= 1) addBadge(pathWeak, hb.ht === "maxx_c" ? 'Maxx "C"' : hb.label);
    }

    const preSetPenalty =
      firstUnit.id.startsWith("set_") &&
      candidates.some((c) => !c.firstUnit.id.startsWith("set_") && c.cleanLeaf.eval.intCount >= cleanLeaf.eval.intCount)
        ? 0.25
        : 0;
    const rankScore = Number((adv.metaEV + cleanLeaf.eval.score * 0.30 - (cleanLeaf.state.edDeckSummons || 0) * 0.015 - preSetPenalty).toFixed(2));
    const scaryHandtraps = buildScaryHandtraps(adv.htBreakdown, cleanLeaf.eval.intCount);

    options.push({
      unitId: firstUnit.id,
      label: firstUnit.label,
      instruction: firstUnit.instruction,
      card: firstUnit.card,
      cardArtFile: resolveArt(firstUnit.card, deckMeta, artIndex),
      category: firstUnit.category,
      visualFlow: buildVisualFlow(firstUnit, deckMeta, artIndex, state),
      legalHandtraps: getLegalHandtrapsForUnit(state, firstUnit, deckMeta, artIndex, null),
      scaryHandtraps,
      summonsThisStep: firstUnit.summons || 0,
      nibiruWarning: state.summonCount < 5 && state.summonCount + (firstUnit.summons || 0) >= 5,
      rankScore,
      metaEV: adv.metaEV,
      zeroHtInt: cleanLeaf.eval.intCount,
      certainInt: cleanLeaf.eval.certainInt ?? cleanLeaf.eval.intCount,
      medianInt: cleanLeaf.eval.medianInt ?? cleanLeaf.eval.intCount,
      expectedInt: cleanLeaf.eval.expectedInt ?? cleanLeaf.eval.intCount,
      ceilingInt: cleanLeaf.eval.ceilingInt ?? cleanLeaf.eval.intCount,
      unbrickProb: cleanLeaf.eval.unbrickProb ?? 0,
      effectiveDraws: cleanLeaf.eval.effectiveDraws ?? 0,
      topDrawTargets: cleanLeaf.eval.topDrawTargets ?? [],
      oneHtAvgInt: adv.oneHtAvgInt,
      twoHtAvgInt: adv.twoHtAvgInt,
      fuwalosEdDraws: cleanLeaf.state.edDeckSummons || 0,
      maxxCSpecialSummons: cleanLeaf.state.specialSummonCount || 0,
      mlValue: null,
      worstChokepoint: adv.worstChokepoint,
      htBreakdown: adv.htBreakdown,
      projectedScore: cleanLeaf.eval.score,
      projectedInterruptions: cleanLeaf.eval.intCount,
      deltaInterruptions: cleanLeaf.eval.intCount - currentBoard.intCount,
      projectedSummary: cleanLeaf.eval.summary,
      top3Cards: cleanLeaf.eval.top3Cards,
      projectedSummons: cleanLeaf.state.summonCount,
      stepsRemaining: cleanLeaf.path.length,
      projectedPath: cleanLeaf.path.map((u) => u.label),
      projectedPathUnitIds: cleanLeaf.path.map((u) => u.id),
      playsAroundIcons: [...pathSafe.values()].slice(0, 5),
      weakToIcons: [...pathWeak.values()].slice(0, 4),
    });
  }

  options.sort((a, b) => {
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
    if (b.certainInt !== a.certainInt) return b.certainInt - a.certainInt;
    return a.projectedSummons - b.projectedSummons;
  });

  const topOptions = options.slice(0, 4).map((opt, idx) => ({ index: idx + 1, ...opt }));
  const isFork = topOptions.length >= 2 && Math.abs(topOptions[0].projectedScore - topOptions[1].projectedScore) <= 1.8;
  const elapsedMs = Number(((performance.now ? performance.now() : Date.now()) - tStart).toFixed(2));
  const activeLegalHts = topOptions[0]?.legalHandtraps || [];

  return {
    source: "deep-beam-16ht",
    atlasNodeId: null,
    lookupMs: elapsedMs,
    currentBoard,
    isComplete: topOptions.length === 0,
    isFork,
    handtrapsInHand: state.hand.filter((c) => (deckMeta.byNorm.get(norm(c))?.tags || []).includes("HANDTRAP")),
    options: topOptions,
    handtrapButtons: activeLegalHts.map((h) => ({
      key: h.key,
      id: h.id,
      hts: h.hts,
      label: h.short,
      fullLabel: h.label,
      artFile: h.artFile,
      secondaryArtFile: h.secondaryArtFile,
      survivingInt: h.survivingInt,
      targetUnitId: topOptions[0]?.unitId || null,
      targetCard: topOptions[0]?.card || null,
    })),
  };
}

// Fast O(1) Policy Atlas Lookup (sub-millisecond!), with seamless fast Beam fallback (<400ms)!
export function planNextOptions(state, playSet, deckMeta, artIndex, learnedModel = null, atlas = null) {
  const tStart = performance.now ? performance.now() : Date.now();
  const units = playSet.units || [];
  const unitById = new Map(units.map((u) => [u.id, u]));
  const currentBoard = scoreBoard(state, playSet, deckMeta, artIndex);

  // ── FAST PATH: O(1) Precomputed Canonical State-Transition DAG Lookup ──
  if (atlas && atlas.byKey) {
    const cKey = canonicalStateKey(state, atlas.keyConfig || null);
    const nodeId = atlas.byKey.get(cKey);
    if (nodeId !== undefined) {
      const node = atlas.nodes[nodeId];
      // Guard against unexpanded Atlas frontier/root nodes (node.a empty due to maxCleanNodes cap) when legal plays exist!
      const atlasActions = node.a || [];
      const hasLegalPlay = units.some((u) => canRunUnit(state, u, deckMeta));
      if (atlasActions.length > 0 || !hasLegalPlay) {
        const options = [];

        for (const act of atlasActions) {
        const unit = unitById.get(act.u);
        if (!unit || !canRunUnit(state, unit, deckMeta)) continue;

        const cleanNode = atlas.nodes[act.c];
        const pathUnitIds = [act.u, ...(cleanNode?.v0Path || [])];
        const projectedPath = pathUnitIds.map((uid) => unitById.get(uid)?.label || uid);
        const leafSummary = cleanNode?.v0LeafSum || cleanNode?.bSum || "";
        const ortho = countOrthogonalHandBonus(state, leafSummary, playSet);
        const projInt = act.zI + ortho.bonusInt;
        const projScore = Number((act.zS + ortho.bonusScore).toFixed(2));
        const finalSummary = ortho.bonusNames.length > 0
          ? (leafSummary && leafSummary !== "No board interruptions yet" ? `${leafSummary} + ${ortho.bonusNames.join(" + ")}` : ortho.bonusNames.join(" + "))
          : leafSummary;

        // Reconstruct top3Cards cleanly from leaf summary
        const top3Cards = finalSummary
          .split(" + ")
          .map((s) => s.trim())
          .filter((s) => s && s !== "No board interruptions yet")
          .slice(0, 3)
          .map((name) => ({ name, artFile: resolveArt(name, deckMeta, artIndex) }));

        const htBreakdown = (act.hb || []).map(([ht, survInt, survScore, chokeUid]) => ({
          ht,
          label: HT_LABELS[ht] || ht,
          survivingInt: survInt + ortho.bonusInt,
          survivingScore: Number((survScore + ortho.bonusScore).toFixed(2)),
          chokepoint: chokeUid ? (unitById.get(chokeUid)?.label || chokeUid) : null,
        }));

        const pathSafe = new Map();
        const pathWeak = new Map();
        const addBadge = (map, name) => {
          const b = resolveHtBadge(name, deckMeta, artIndex);
          if (!map.has(b.name)) map.set(b.name, b);
        };
        for (const hb of htBreakdown) {
          const drop = Math.max(0, projInt - hb.survivingInt);
          if (hb.survivingInt >= 3 && drop <= 1) {
            addBadge(pathSafe, hb.ht === "maxx_c" ? 'Maxx "C"' : hb.label);
          } else if (drop >= 2 || hb.survivingInt <= 1) {
            addBadge(pathWeak, hb.ht === "maxx_c" ? 'Maxx "C"' : hb.label);
          }
        }

        const worstChokepoint = act.ch
          ? {
              ht: act.ch[0],
              unitId: act.ch[1],
              unitLabel: unitById.get(act.ch[1])?.label || act.ch[1],
              drop: act.ch[2],
            }
          : null;

        const mergedHtGroups = (act.hg || []).map((g) => ({
          hts: g.hts,
          label: g.hts.map((h) => HT_LABELS[h] || h).join(" = "),
          nextNodeId: g.next,
          surviving0HtInt: (atlas.nodes[g.next]?.v0I || 0) + ortho.bonusInt,
        }));

        const legalHandtraps = getLegalHandtrapsForUnit(state, unit, deckMeta, artIndex, mergedHtGroups);
        const visualFlow = buildVisualFlow(unit, deckMeta, artIndex, state);
        const scaryHandtraps = buildScaryHandtraps(htBreakdown, projInt);
        const projMed = (cleanNode?.v0Med ?? act.zI) + ortho.bonusInt;
        const projExp = Number(((cleanNode?.v0Exp ?? act.zI) + ortho.bonusInt).toFixed(2));
        const projCeil = (cleanNode?.v0Ceil ?? act.zI) + ortho.bonusInt;
        const projUnb = cleanNode?.v0Unb ?? 0;
        const projDrw = cleanNode?.v0Drw ?? 0;

        options.push({
          index: options.length + 1,
          unitId: unit.id,
          label: unit.label,
          instruction: unit.instruction,
          card: unit.card,
          cardArtFile: resolveArt(unit.card, deckMeta, artIndex),
          category: unit.category,
          visualFlow,
          legalHandtraps,
          scaryHandtraps,
          summonsThisStep: unit.summons || 0,
          nibiruWarning: state.summonCount < 5 && state.summonCount + (unit.summons || 0) >= 5,
          rankScore: act.r,
          metaEV: Number((act.ev + ortho.bonusScore).toFixed(2)),
          zeroHtInt: projInt,
          certainInt: projInt,
          medianInt: projMed,
          expectedInt: projExp,
          ceilingInt: projCeil,
          unbrickProb: projUnb,
          effectiveDraws: projDrw,
          oneHtAvgInt: Number((act.oI + ortho.bonusInt).toFixed(1)),
          twoHtAvgInt: Number((act.tI + ortho.bonusInt).toFixed(1)),
          fuwalosEdDraws: act.ed,
          maxxCSpecialSummons: act.ss,
          mlValue: null,
          worstChokepoint,
          htBreakdown,
          mergedHtGroups,
          projectedScore: projScore,
          projectedInterruptions: projInt,
          deltaInterruptions: projInt - currentBoard.intCount,
          projectedSummary: finalSummary,
          top3Cards,
          projectedSummons: (state.summonCount || 0) + act.ss + (unit.needsNormalSummon ? 1 : 0),
          stepsRemaining: pathUnitIds.length,
          projectedPath,
          projectedPathUnitIds: pathUnitIds,
          playsAroundIcons: [...pathSafe.values()].slice(0, 5),
          weakToIcons: [...pathWeak.values()].slice(0, 4),
        });
      }

      const topOptions = options.slice(0, 4);
      const isFork =
        topOptions.length >= 2 &&
        (Math.abs(topOptions[0].projectedScore - topOptions[1].projectedScore) <= 1.6 ||
          topOptions[0].fuwalosEdDraws !== topOptions[1].fuwalosEdDraws);
      const handtrapsInHand = state.hand.filter((c) => (deckMeta.byNorm.get(norm(c))?.tags || []).includes("HANDTRAP"));
      const elapsedMs = Number(((performance.now ? performance.now() : Date.now()) - tStart).toFixed(2));

      const activeLegalHts = topOptions[0]?.legalHandtraps || [];
      return {
        source: "atlas",
        atlasNodeId: nodeId,
        lookupMs: elapsedMs,
        currentBoard,
        isComplete: topOptions.length === 0,
        isFork,
        handtrapsInHand,
        options: topOptions,
        handtrapButtons: activeLegalHts.map((h) => ({
          key: h.key,
          id: h.id,
          hts: h.hts,
          label: h.short,
          fullLabel: h.label,
          artFile: h.artFile,
          secondaryArtFile: h.secondaryArtFile,
          survivingInt: h.survivingInt,
          targetUnitId: topOptions[0]?.unitId || null,
          targetCard: topOptions[0]?.card || null,
        })),
      };
      }
    }
  }

  // ── FAST FALLBACK PATH: Depth-16 Fast Beam (<450ms!) for custom or unexpanded states ──
  // Background Stage-2 Deep Beam (Depth 19, Beam 110 + full 16-HT) refines right after!
  return planNextOptionsDeepBeam(state, playSet, deckMeta, artIndex, {
    maxDepth: 16,
    beamWidth: 28,
    maxMs: 450,
  });
}

// ── Human-Readable Spent OPT Labels (Active Deck Only — Never Shows Unspent Checklist!) ──
const HOPT_LABELS = {
  // Synchron Emergency
  armor_ss: "Junk Armor (Eff 1: Auto-SS)",
  armor_tribute: "Junk Armor (Eff 2: Tribute SS)",
  meister_ss: "Junk Meister (Eff 1: Hand SS)",
  meister_search: "Junk Meister (Eff 2: Search)",
  sonic_ss: "Assault Sonic Warrior (Eff 1: Hand SS)",
  sonic_search: "Assault Sonic Warrior (Eff 2: Search)",
  stardust_gy_revive: "Stardust Synchron (Eff 1: Tribute SS)",
  stardust_sync_search: "Stardust Synchron (Eff 2: Search)",
  fellowship_act: "Synchro Fellowship (Eff 1: Search)",
  fellowship_gy: "Synchro Fellowship (Eff 2: GY Extra NS)",
  junk_signal_act: "Junk Signal (Activation)",
  junk_speeder_ss: "Junk Speeder (Deck SS)",
  scrap_warrior_search: "Scrap Warrior (Search / Mill)",
  fullspeed_search: "Full-Speed Warrior (Search)",
  starjunk_ss: "Starjunk Synchron (Eff 1: SS + Revive)",
  junk_sync_revive: "Junk Synchron (GY Revive)",
  psi_search: "Psi-Reflector (Search)",
  duel_evo_act: "Duel Evolution (Search)",
  rota_used: "ROTA (Used)",
  assault_sync_ss: "Assault Synchron (Eff 1: Hand SS)",
  assault_gy_revive: "Assault Synchron (Eff 2: GY Banish)",
  jet_gy_revive: "Jet Synchron (GY Revive)",
  accel_revive: "Accel Stardust (Eff 1: GY Revive)",
  accel_tribute: "Accel Stardust (Eff 2: Tribute Tag)",
  victim_gy_ss: "Victim Sanctuary (Eff 2: GY Banish SS)",
  wheel_extra_ns: "Wheel Synchron (Eff 1: Extra NS)",
  wheel_gy_lv: "Wheel Synchron (Eff 2: GY Lv Reduce)",
  crimson_tag: "Crimson Dragon (Tag-Out)",
  dis_pater_revive: "Bystial Dis Pater (Eff 1: Banish SS)",
  set_synchro_emergency: "Synchro Emergency (Set)",
  set_junk_signal: "Junk Signal (Set)",
  // Witchcrafter Endymion
  walpurgis_act: "Witchcrafter Walpurgis (Activate)",
  walpurgis_foolish: "Witchcrafter Walpurgis (Deck Send)",
  creation_act: "Witchcrafter Creation (Search)",
  holiday_act: "Witchcrafter Holiday (Revive)",
  draping_act: "Witchcrafter Draping (Used)",
  confusion_act: "Witchcrafter Confusion (Fusion)",
  souls_send: "Magicians' Souls (Eff 1: Send & SS)",
  souls_draw: "Magicians' Souls (Eff 2: Draw)",
  schmietta_ss: "WC Schmietta (Eff 1: Tribute SS)",
  schmietta_gy: "WC Schmietta (Eff 2: GY Send)",
  pittore_ss: "WC Pittore (Eff 1: Tribute SS)",
  pittore_gy: "WC Pittore (Eff 2: GY Draw)",
  genni_ss: "WC Genni (Eff 1: Tribute SS)",
  genni_gy: "WC Genni (Eff 2: GY Copy)",
  potterie_ss: "WC Potterie (Eff 1: Tribute SS)",
  verre_maid_ss: "WC Verre (Eff 1: Tribute SS)",
  marka_ss: "WC Marka (Eff 1: Hand SS)",
  marka_gy: "WC Marka (Eff 2: GY Tribute)",
  seed_bounce: "The Seed of Endymion (Eff 1: Bounce)",
  seed_gy: "The Seed of Endymion (Eff 2: GY Mulligan)",
  empire_act: "Empire of Endymion (Search)",
  vice_madame_ss: "WC Vice-Madame (Deck SS)",
  vice_madame_set: "WC Vice-Madame (Set Spell)",
  selene_revive: "Selene (GY Revive)",
  dugares_draw: "Dugares (Draw 2)",
  gaze_timaeus: "The Gaze of Timaeus (Fusion)",
  // Dracotail Branded
  lukias_search: "Dracotail Lukias (Search)",
  faimena_fuse: "Dracotail Faimena (Hand Fusion)",
  mululu_fuse: "Dracotail Mululu (Fusion)",
  ketu_act: "Ketu Dracotail (Search / Fuse)",
  rahu_act: "Rahu Dracotail (Deck Fusion)",
  urgula_gy: "Dracotail Urgula (GY Recycle)",
  pan_gy: "Dracotail Pan (GY Pop)",
  branded_fusion: "Branded Fusion (Activation)",
  walbaz_ss: "Fallen of the White Dragon (Hand SS)",
  cartesia_fuse: "Blazing Cartesia (Fusion)",
  albion_fuse: "Albion the Branded Dragon (Fusion)",
  mirrorjade_send: "Mirrorjade (Banish / Send)",
  verte_eff: "Verte Anaconda (Copy Fusion)",
};

export function formatSpentHopt(usedHopt = []) {
  return (usedHopt || []).map((id) => {
    const label =
      HOPT_LABELS[id] ||
      String(id)
        .replace(/_/g, " ")
        .replace(/\b\w/g, (m) => m.toUpperCase());
    return { id, label };
  });
}

// ── Granular Chain-Link-by-Chain-Link Phase Decomposition ──
// Splits a compound micro-play unit into interactive execution phases:
//   Phase 1: Activate / Summon (asks if Opponent chains a legal Handtrap!)
//   Phase 2: Resolve Summon (tells you the EXACT card to summon!)
//   Phase 3: Activate On-Summon Trigger (asks if Opponent chains Ash/Imperm/Ogre/Droll!)
//   Phase 4: Resolve Search / Add (tells you the EXACT card to add!)
export function decomposeUnitIntoPhases(state, unit, deckMeta, artIndex, legalHandtraps = []) {
  if (!unit) return [];
  const vf = buildVisualFlow(unit, deckMeta, artIndex, state);
  const eff = unit.effects || {};
  const allHts = legalHandtraps || [];

  const filterHts = (predicate) =>
    allHts.filter((h) => {
      const ids = h.hts && h.hts.length ? h.hts : [h.id];
      return ids.some(predicate);
    });

  const isSummonWindowHt = (ht) => ["nibiru", "maxx_c", "fuwalos", "purulia", "meowls", "griffoh", "izuna"].includes(ht);
  const isSpellActHt = (ht) => ["ash", "impulse", "purge", "maxx_c", "fuwalos", "purulia", "droll", "bystial", "izuna"].includes(ht);
  const isMonsterEffHt = (ht) => ["ash", "imperm", "ogre", "harmonia", "droll", "impulse", "purge", "bystial", "izuna", "maxx_c", "fuwalos", "purulia"].includes(ht);

  const deckSummons = [
    ...(vf.followUps || []),
    ...(vf.outputs || []).filter((o) => o.zone === "DECK"),
  ];
  const gyRevives = (vf.outputs || []).filter((o) => o.zone === "GY→F");
  const adds = (vf.outputs || []).filter((o) => o.zone === "+H");
  const edSummons = (vf.outputs || []).filter((o) => o.zone === "ED");
  const mills = (vf.outputs || []).filter((o) => o.zone === "MILL");

  const phases = [];
  const addPhase = ({ kind, badge, title, detail, cards, checkHt, hts, confirmLabel }) => {
    phases.push({
      phaseIndex: phases.length,
      kind,
      badge,
      title,
      detail,
      cards: (cards || []).slice(0, 5),
      checkHt: Boolean(checkHt && (hts || []).length > 0),
      legalHandtraps: checkHt ? hts || [] : [],
      confirmLabel: confirmLabel || "✓ DONE [SPACE]",
    });
  };

  const spellCard = (eff.consumeCard || [])[0] || null;
  const handMonster = (eff.handToField || [])[0] || null;

  // Pattern 1: Spell/Tribute Summon from Deck + On-Summon Search (e.g. Junk Signal -> Assault Sonic -> Scrap Synchron, E-Tele -> Psi -> Assault Sonic, Junk Armor -> Meister -> Search)
  if ((vf.badge === "TRIBUTE" || spellCard || unit.id.includes("armor_1cc") || unit.id.includes("armor_tribute")) && deckSummons.length > 0 && adds.length > 0) {
    const actName = spellCard || unit.card || vf.inputs[0]?.name || "Card";
    const tribs = vf.inputs.filter((x) => x.zone === "TRIB" || x.zone === "FLD").map((x) => x.name);
    const costStr = tribs.length > 0 ? ` (Tribute ${tribs.join(" + ")})` : "";
    const actHts = filterHts(isSpellActHt);
    addPhase({
      kind: "activate",
      badge: vf.badge === "TRIBUTE" ? "TRIBUTE" : "ACTIVATE",
      title: `Activate ${actName}${costStr}`,
      detail: actHts.length > 0 ? "Confirm if opponent lets it resolve, or press a handtrap if chained." : "Activate card effect.",
      cards: vf.inputs,
      checkHt: true,
      hts: actHts.length > 0 ? actHts : allHts,
      confirmLabel: "✓ RESOLVED [SPACE]",
    });
    addPhase({
      kind: "summon",
      badge: "DECK SS",
      title: `Summon from Deck: ${deckSummons.map((c) => c.name).join(" + ")}`,
      detail: `Special Summon ${deckSummons.map((c) => c.name).join(" + ")} from Deck to Field.`,
      cards: deckSummons,
      checkHt: false,
      confirmLabel: "✓ SUMMONED [SPACE]",
    });
    const trigName = deckSummons[0].name;
    const trigHts = filterHts(isMonsterEffHt);
    addPhase({
      kind: "trigger",
      badge: "TRIGGER",
      title: `Activate ${trigName} on-summon effect`,
      detail: trigHts.length > 0 ? "Confirm if effect resolves, or press a handtrap (Ash / Imperm / Ogre / Droll)." : "Activate on-summon trigger.",
      cards: [deckSummons[0]],
      checkHt: true,
      hts: trigHts.length > 0 ? trigHts : allHts,
      confirmLabel: "✓ RESOLVED [SPACE]",
    });
    addPhase({
      kind: "search",
      badge: "ADD +H",
      title: `Add to Hand: ${adds.map((c) => c.name).join(" + ")}`,
      detail: `Search ${adds.map((c) => c.name).join(" + ")} from Deck to Hand.`,
      cards: adds,
      checkHt: false,
      confirmLabel: "✓ ADDED [SPACE]",
    });
  }
  // Pattern 2: Extra Deck Summon (SYNCHRO / FUSE / LINK / XYZ) + On-Summon Effect (Junk Speeder / Scrap Warrior / Accel Stardust)
  else if (edSummons.length > 0 && (deckSummons.length > 0 || adds.length > 0 || gyRevives.length > 0 || mills.length > 0)) {
    const edName = edSummons.map((c) => c.name).join(" + ");
    const matStr = vf.inputs.length > 0 ? ` (${vf.inputs.map((x) => x.name).join(" + ")})` : "";
    if (vf.needsMeisterLvReduce) {
      const targetLv = edSummons.some((c) => norm(c.name) === "junkspeeder") ? 2 : 3;
      addPhase({
        kind: "activate",
        badge: "LV MOD",
        title: `Activate Junk Meister on field (Reduce Lv 4 → ${targetLv})`,
        detail: `Target Junk Meister on field to reduce its Level to ${targetLv} for Synchro ${edName}.`,
        cards: vf.inputs.filter((x) => norm(x.name) === "junkmeister"),
        checkHt: false,
        confirmLabel: "✓ LV REDUCED [SPACE]",
      });
    }
    const sumHts = filterHts(isSummonWindowHt);
    addPhase({
      kind: "summon",
      badge: vf.badge,
      title: `${vf.badge === "SYNCHRO" ? "Synchro" : vf.badge === "FUSE" ? "Fusion" : vf.badge === "LINK" ? "Link" : "Xyz"} Summon ${edName}${matStr}`,
      detail: `Send ${vf.inputs.map((x) => x.name).join(" + ") || "materials"} → Summon ${edName} from Extra Deck.`,
      cards: [...vf.inputs, ...edSummons],
      checkHt: true,
      hts: sumHts,
      confirmLabel: "✓ SUMMONED [SPACE]",
    });
    const effHts = filterHts(isMonsterEffHt);
    addPhase({
      kind: "trigger",
      badge: "TRIGGER",
      title: `Activate ${edName} on-summon effect`,
      detail: effHts.length > 0 ? "Confirm if opponent lets it resolve, or press a handtrap if chained." : "Activate on-summon effect.",
      cards: edSummons,
      checkHt: true,
      hts: effHts.length > 0 ? effHts : allHts,
      confirmLabel: "✓ RESOLVED [SPACE]",
    });
    const resCards = [...deckSummons, ...gyRevives, ...adds, ...mills];
    const resParts = [];
    if (deckSummons.length > 0) resParts.push(`Deck SS: ${deckSummons.map((c) => c.name).join(", ")}`);
    if (gyRevives.length > 0) resParts.push(`Revive GY: ${gyRevives.map((c) => c.name).join(" + ")}`);
    if (adds.length > 0) resParts.push(`Add: ${adds.map((c) => c.name).join(" + ")}`);
    if (mills.length > 0) resParts.push(`Send to GY: ${mills.map((c) => c.name).join(" + ")}`);
    addPhase({
      kind: "resolve",
      badge: deckSummons.length > 0 ? "DECK SS" : adds.length > 0 ? "ADD +H" : "RESOLVE",
      title: resParts.join(" → "),
      detail: `Resolve ${edName}: ${resParts.join(" → ")}.`,
      cards: resCards,
      checkHt: false,
      confirmLabel: "✓ DONE [SPACE]",
    });
  }
  // Pattern 3: Normal Summon or Hand SS Monster + On-Summon Search / Auto-SS / GY Revive (NS Stardust -> Junk Signal, Junk Meister -> Armor, NS Junk Synchron -> Revive)
  else if (handMonster && (adds.length > 0 || deckSummons.length > 0 || gyRevives.length > 0)) {
    const isNs = Boolean(unit.needsNormalSummon);
    const isSingleChainHandRevive = !isNs && gyRevives.length > 0 && unit.id.startsWith("starjunk_");
    if (isSingleChainHandRevive) {
      addPhase({
        kind: "activate",
        badge: "ACTIVATE",
        title: `Activate ${handMonster} in Hand (Target ${gyRevives.map((c) => c.name).join(" + ")} in GY)`,
        detail: "Confirm if opponent lets Starjunk resolve, or press Bystial / Izuna / Purulia if chained.",
        cards: [...vf.inputs, ...gyRevives],
        checkHt: true,
        hts: allHts,
        confirmLabel: "✓ RESOLVED [SPACE]",
      });
      addPhase({
        kind: "summon",
        badge: "SS + REVIVE",
        title: `Summon ${handMonster} + Revive ${gyRevives.map((c) => c.name).join(" + ")} (GY)`,
        detail: `Special Summon ${handMonster} from Hand and ${gyRevives.map((c) => c.name).join(" + ")} from GY.`,
        cards: [...vf.inputs, ...gyRevives],
        checkHt: false,
        confirmLabel: "✓ SUMMONED [SPACE]",
      });
    } else {
      const sumHts = filterHts(isSummonWindowHt);
      addPhase({
        kind: "summon",
        badge: isNs ? "NS" : "SS",
        title: `${isNs ? "Normal Summon" : "Special Summon"} ${handMonster}`,
        detail: isNs ? `Normal Summon ${handMonster} from Hand.` : `Special Summon ${handMonster} from Hand.`,
        cards: vf.inputs,
        checkHt: true,
        hts: sumHts,
        confirmLabel: "✓ SUMMONED [SPACE]",
      });
      const trigHts = filterHts(isMonsterEffHt);
      addPhase({
        kind: "trigger",
        badge: "TRIGGER",
        title: `Activate ${handMonster} on-summon effect`,
        detail: trigHts.length > 0 ? "Confirm if effect resolves, or press a handtrap if chained." : "Activate on-summon effect.",
        cards: vf.inputs,
        checkHt: true,
        hts: trigHts.length > 0 ? trigHts : allHts,
        confirmLabel: "✓ RESOLVED [SPACE]",
      });
      const resCards = [...adds, ...deckSummons, ...gyRevives];
      const resParts = [];
      if (adds.length > 0) resParts.push(`Add: ${adds.map((c) => c.name).join(" + ")}`);
      if (deckSummons.length > 0) resParts.push(`Deck SS: ${deckSummons.map((c) => c.name).join(" + ")}`);
      if (gyRevives.length > 0) resParts.push(`Revive GY: ${gyRevives.map((c) => c.name).join(" + ")}`);
      addPhase({
        kind: "resolve",
        badge: adds.length > 0 ? "ADD +H" : deckSummons.length > 0 ? "DECK SS" : "REVIVE",
        title: resParts.join(" → "),
        detail: `Resolve ${handMonster}: ${resParts.join(" → ")}.`,
        cards: resCards,
        checkHt: false,
        confirmLabel: "✓ DONE [SPACE]",
      });
    }
  }
  // Pattern 4: Spell Activation -> Search / Deck Summon (ROTA, Duel Evolution, Synchro Fellowship, Junk Signal -> Starjunk, Ketu)
  else if (spellCard && (adds.length > 0 || deckSummons.length > 0)) {
    const tribs = vf.inputs.filter((x) => x.zone === "TRIB" || x.zone === "FLD").map((x) => x.name);
    const costStr = tribs.length > 0 ? ` (Tribute ${tribs.join(" + ")})` : "";
    addPhase({
      kind: "activate",
      badge: vf.badge === "TRIBUTE" ? "TRIBUTE" : "ACTIVATE",
      title: `Activate ${spellCard}${costStr}`,
      detail: allHts.length > 0 ? "Confirm if opponent lets it resolve, or press a handtrap if chained." : `Activate ${spellCard}.`,
      cards: vf.inputs,
      checkHt: true,
      hts: allHts,
      confirmLabel: "✓ RESOLVED [SPACE]",
    });
    const resCards = [...deckSummons, ...adds, ...(vf.discards || [])];
    const resParts = [];
    if (deckSummons.length > 0) resParts.push(`Deck SS: ${deckSummons.map((c) => c.name).join(" + ")}`);
    if (adds.length > 0) resParts.push(`Add: ${adds.map((c) => c.name).join(" + ")}`);
    if ((vf.discards || []).length > 0) resParts.push(`Discard: ${vf.discards.map((c) => c.name).join(" + ")}`);
    addPhase({
      kind: "resolve",
      badge: deckSummons.length > 0 ? "DECK SS" : adds.length > 0 ? "ADD +H" : "RESOLVE",
      title: resParts.join(" → "),
      detail: `Resolve ${spellCard}: ${resParts.join(" → ")}.`,
      cards: resCards,
      checkHt: false,
      confirmLabel: "✓ DONE [SPACE]",
    });
  }
  // Pattern 5: Atomic 1-step play (Set trap, pure SS, pure Synchro boss with no trigger)
  else {
    addPhase({
      kind: "single",
      badge: vf.badge,
      title: vf.resolvedText,
      detail: unit.instruction || vf.resolvedText,
      cards: [...vf.inputs, ...vf.outputs],
      checkHt: allHts.length > 0,
      hts: allHts,
      confirmLabel: "✓ DONE [SPACE]",
    });
  }

  return phases;
}
