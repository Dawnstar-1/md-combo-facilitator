// Universal Deck-Agnostic Lua + CDB Profiler
// Automatically derives complete Going-1st & Going-2nd neural/sandbox metadata for ANY Yu-Gi-Oh! deck
// directly from official EDOPro Lua scripts (c<id>.lua) + ocg-cards.json — ZERO archetype hardcoding!
//
// CLI check:
//   node src/universal-deck-profiler.mjs witchcrafter-endymion
//   node src/universal-deck-profiler.mjs ryzeal-ydk

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeDeckForOcg } from "./ocg-card-analyzer.mjs";
import { buildOppProfilesMap } from "./universal-interaction-decomposer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const TYPE_MONSTER   = 0x1;
const TYPE_SPELL     = 0x2;
const TYPE_TRAP      = 0x4;
const TYPE_FUSION    = 0x40;
const TYPE_RITUAL    = 0x80;
const TYPE_SYNCHRO   = 0x2000;
const TYPE_XYZ       = 0x800000;
const TYPE_LINK      = 0x4000000;
const TYPE_QUICKPLAY = 0x10000;
const TYPE_EXTRA_MASK = TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK;

export const T1_SPENDABLE_HT_IDS = new Set([
  14558127, // Ash Blossom & Joyous Spring
  94145021, // Droll & Lock Bird
  59438930, // Ghost Ogre & Snow Rabbit
  73642296, // Ghost Belle & Haunted Mansion
  52038441, // Ghost Mourner & Moonlit Chill
  27204311, // Nibiru, the Primal Being
  97268402, // Effect Veiler
  10045474, // Infinite Impermanence
  70088809, // Fydraulis Harmonia
  23434538, // Maxx "C"
  42141493, // Mulcharmy Fuwalos
  84192580, // Mulcharmy Purulia
  87126721, // Mulcharmy Meowls
  91800273, // Dimension Shifter
  34267821, // Artifact Lancea
  24508238, // D.D. Crow
  38814750, // PSY-Framegear Gamma
  40366667, // Dominus Impulse
  97045737, // Dominus Purge
]);

export const T1_DRAW_HT_IDS = new Set([
  23434538, // Maxx "C"
  42141493, // Mulcharmy Fuwalos
  84192580, // Mulcharmy Purulia
  87126721, // Mulcharmy Meowls
]);

const ANTI_HT_INSULATION_IDS = new Set([
  24224830, // Called by the Grave
  65681983, // Crossout Designator
]);

export const KNOWN_CHAIN_DODGER_IDS = new Set([
  24299458, // Forbidden Droplet
  14087893, // Book of Moon
  24224830, // Called by the Grave
  65681983, // Crossout Designator
  41165831, // Unchained Soul of Sharvara
  30271097, // The Fallen & The Virtuous
  24749710, // Mind Shuffle
]);

const KNOWN_BREAKER_IDS = new Set([
  98829635, // Forbidden Crown
  24299458, // Forbidden Droplet
  10045474, // Infinite Impermanence
  242146,   // Triple Tactics Talent
  53129443, // Dark Hole
  12580477, // Raigeki
  14532163, // Lightning Storm
  15693423, // Evenly Matched
  54693926, // Dark Ruler No More
  48130397, // Super Polymerization
  18144507, // Harpie's Feather Duster
  71095768, // Triple Tactics Thrust
  8267140,  // Cosmic Cyclone
  97268402, // Effect Veiler
  27204311, // Nibiru, the Primal Being
  70088809, // Fydraulis Harmonia
]);

function readLuaSource(id, ocgScripts) {
  const luaPath = ocgScripts[`c${id}.lua`];
  if (!luaPath || !fs.existsSync(luaPath)) return "";
  try { return fs.readFileSync(luaPath, "utf8"); } catch { return ""; }
}

/**
 * Inspect ANY deck's Main + Extra Deck via EDOPro Lua scripts + ocg-cards DB.
 * Returns universal, card-ID-driven classifications used by Stage A/B/C training and Stage D deck optimization.
 */
export function buildUniversalDeckProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts) {
  const ocgProfile = analyzeDeckForOcg(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
  const uniqMain = [...new Set(mainDeckIds.map(Number).filter(Boolean))];
  const uniqExtra = [...new Set(extraDeckIds.map(Number).filter(Boolean))];
  const uniqAll = [...new Set([...uniqMain, ...uniqExtra])];
  const oppMap = buildOppProfilesMap(uniqAll, ocgCards, ocgScripts);

  const bossFuelRules = {};
  const tributeDodgers = [];
  const chokepoints = [];
  const deckEdSummoners = [];
  const specialSummonEffects = [];
  const g2Breakers = [];
  const spendableT1Hts = [];
  const drawT1Hts = [];
  const drawPhaseQuickPlays = [];
  const chainDodgers = [];
  const settableComboCards = [];
  const cardCapabilities = {};

  for (const id of uniqAll) {
    const card = ocgCards[String(id)];
    if (!card) continue;
    const name = card.n || `#${id}`;
    const t = Number(card.t || 0);
    const isMonster = (t & TYPE_MONSTER) !== 0;
    const isSpell = (t & TYPE_SPELL) !== 0;
    const isTrap = (t & TYPE_TRAP) !== 0;
    const isExtra = (t & TYPE_EXTRA_MASK) !== 0;
    const lua = readLuaSource(id, ocgScripts);
    const p = oppMap[String(id)] || {};

    // 1. Boss / Disruption Fuel Rules (for accurate MP2/Endboard legality)
    const bp = ocgProfile.bossProfiles?.[name] || ocgProfile.settableDisruptions?.[name] || ocgProfile.gyDisruptions?.[name];
    if (bp || p.omniNegate || p.monsterNegate || p.spellTrapNegate || p.targetedRemoval || p.nonTargetedRemoval) {
      bossFuelRules[name] = {
        id,
        name,
        zone: bp?.zone || (isMonster ? "MZONE" : "SZONE"),
        intCount: bp?.intCount || 1,
        omniNegate: Boolean(p.omniNegate),
        monsterNegate: Boolean(p.monsterNegate),
        spellTrapNegate: Boolean(p.spellTrapNegate),
        targetedRemoval: Boolean(p.targetedRemoval),
        nonTargetedRemoval: Boolean(p.nonTargetedRemoval),
        quickTagOut: Boolean(p.quickTagOut),
        needsDiscard: Boolean(p.needsDiscard),
        needsSpellDiscard: Boolean(p.needsSpellDiscard),
        needsOverlay: Boolean(p.needsOverlay),
        needsAtkCost: Boolean(p.needsAtkCost),
        maxCharges: Number(p.maxCharges || 1),
      };
    }

    // 2. Tribute-dodging Main Deck Monsters (e.g. Cost.SelfTribute, TributeAndDiscardCost, Quick Duel.Release on field)
    if (isMonster && !isExtra && (/Cost\.SelfTribute|TributeAndDiscardCost|Duel\.Release\s*\([^)]*(?:REASON_COST|c\b)/i.test(lua) && /EFFECT_TYPE_QUICK_O/.test(lua))) {
      tributeDodgers.push({ id, name });
    }

    // 3. Handtraps (Turn-1 spendable + Mulcharmy/Maxx "C" draw HTs; exclude Going-1st insulation like Called by / Crossout)
    const isHandtrap = !isExtra && !isSpell && !ANTI_HT_INSULATION_IDS.has(id) && (T1_SPENDABLE_HT_IDS.has(id) || ocgProfile.handtraps?.includes(name));
    if (isHandtrap) {
      spendableT1Hts.push({ id, name, isDrawHt: T1_DRAW_HT_IDS.has(id) });
      if (T1_DRAW_HT_IDS.has(id)) drawT1Hts.push({ id, name });
    }

    // 4. Chokepoints & Search / Fusion / Ritual / ED Summoners
    const hasSearch = /CATEGORY_SEARCH|CATEGORY_TOHAND/.test(lua) && /LOCATION_DECK/.test(lua);
    const hasDraw = /CATEGORY_DRAW/.test(lua) && !T1_DRAW_HT_IDS.has(id);
    const hasSS = /CATEGORY_SPECIAL_SUMMON|Fusion\.SummonEffTG|Ritual\.Operation/.test(lua);
    const summonsFromDeckOrEd = hasSS && (/LOCATION_DECK/.test(lua) || /LOCATION_EXTRA/.test(lua) || /Fusion\.SummonEffTG/.test(lua));

    if (hasSS && !isHandtrap) specialSummonEffects.push({ id, name });
    if (summonsFromDeckOrEd && !isHandtrap) deckEdSummoners.push({ id, name });

    if (isExtra || ((hasSearch || summonsFromDeckOrEd || hasDraw || (t & TYPE_RITUAL)) && !isHandtrap && !isTrap)) {
      chokepoints.push({ id, name, isExtra });
    }

    // 5. Going-Second Breakers & High-Impact Turn-2 Board Clear / Negation Spells & Traps
    const targetsOppOrField = /LOCATION_ONFIELD|LOCATION_MZONE|LOCATION_SZONE/.test(lua)
      && (/CATEGORY_DISABLE|CATEGORY_NEGATE|CATEGORY_CONTROL|CATEGORY_DESTROY|CATEGORY_REMOVE|CATEGORY_TODECK/.test(lua));
    if (KNOWN_BREAKER_IDS.has(id) || ((isSpell || isTrap) && targetsOppOrField && !ocgProfile.handtraps?.includes(name))) {
      g2Breakers.push({ id, name });
    } else if (isMonster && (p.omniNegate || p.monsterNegate || p.targetedRemoval || p.nonTargetedRemoval) && !isHandtrap) {
      // Extra Deck or Main Deck monsters with offensive Turn-2 negate/removal
      if (isExtra || (t & TYPE_QUICKPLAY) || Number(card.lv || 0) >= 5) {
        g2Breakers.push({ id, name });
      }
    }
    // 6. Universal Draw-Phase Quick-Plays (dodge Droll & Lock Bird by activating in Draw Phase!)
    const isQuickPlaySpell = isSpell && (t & TYPE_QUICKPLAY) !== 0;
    const isMainPhaseLocked = /Duel\.IsMainPhase\s*\(/.test(lua);
    const hasDpValue = /CATEGORY_SEARCH|CATEGORY_DRAW|CATEGORY_SPECIAL_SUMMON/.test(lua) && /LOCATION_DECK|LOCATION_HAND/.test(lua);
    if (isQuickPlaySpell && hasDpValue && !isMainPhaseLocked) {
      drawPhaseQuickPlays.push({ id, name });
    }

    // 7. Universal CL2 Chain Dodgers (destroy/tribute/send/flip/banish/negate own card or opp HT to dodge targeting!)
    const hasQuickOrQp = isQuickPlaySpell || /EFFECT_TYPE_QUICK_O/.test(lua);
    const hasDodgeAction = /CATEGORY_DESTROY|CATEGORY_RELEASE|CATEGORY_TOGRAVE|CATEGORY_REMOVE|CATEGORY_POSITION|CATEGORY_TODECK|CATEGORY_NEGATE|CATEGORY_DISABLE/.test(lua)
      && (/LOCATION_HAND|LOCATION_MZONE|LOCATION_ONFIELD/.test(lua) || /Cost\.SelfTribute|Duel\.Release|Duel\.Destroy/.test(lua));
    if (KNOWN_CHAIN_DODGER_IDS.has(id) || (hasQuickOrQp && hasDodgeAction && !isHandtrap && !isExtra)) {
      chainDodgers.push({ id, name });
    }

    // 8. Universal Settable Combo Cards (e.g. Unchained Set-floaters like Abomination's Prison / Escape / Syncretism, or Set-turn traps)
    const isSetFloater = /POS_FACEDOWN|IsPreviousPosition/.test(lua) && /EVENT_DESTROYED/.test(lua);
    const isSetTurnTrap = isTrap && /EFFECT_TRAP_ACT_IN_SET_TURN/.test(lua);
    const isSettableCombo = (isSpell || isTrap) && (isSetFloater || isSetTurnTrap);
    if (isSettableCombo) {
      settableComboCards.push({ id, name });
    }

    // 9. Universal Lua Capability Bitmask (card-ID-free semantic flags for Universal AlphaZero v3)
    const isTributeDodger = isMonster && !isExtra && (/Cost\.SelfTribute|TributeAndDiscardCost|Duel\.Release\s*\([^)]*(?:REASON_COST|c\b)/i.test(lua) && /EFFECT_TYPE_QUICK_O/.test(lua));
    const isG2Breaker = Boolean(
      KNOWN_BREAKER_IDS.has(id)
      || ((isSpell || isTrap) && targetsOppOrField && !ocgProfile.handtraps?.includes(name))
      || (isMonster && (p.omniNegate || p.monsterNegate || p.targetedRemoval || p.nonTargetedRemoval) && !isHandtrap && (isExtra || (t & TYPE_QUICKPLAY) || Number(card.lv || 0) >= 5))
    );
    const isChainDodger = Boolean(KNOWN_CHAIN_DODGER_IDS.has(id) || (hasQuickOrQp && hasDodgeAction && !isHandtrap && !isExtra));
    const isGyActive = Boolean(
      ocgProfile.gyActiveNames?.includes(name)
      || (/LOCATION_GRAVE/.test(lua) && /EFFECT_TYPE_IGNITION|EFFECT_TYPE_TRIGGER|EFFECT_TYPE_QUICK/.test(lua))
    );
    let cap = 0;
    if (hasSearch) cap |= (1 << 0);
    if (hasDraw) cap |= (1 << 1);
    if (hasSS && !isHandtrap) cap |= (1 << 2);
    if (summonsFromDeckOrEd && !isHandtrap) cap |= (1 << 3);
    if (isGyActive) cap |= (1 << 4);
    if (bossFuelRules[name]) cap |= (1 << 5);
    if (isHandtrap) cap |= (1 << 6);
    if (isG2Breaker) cap |= (1 << 7);
    if (isChainDodger || isTributeDodger) cap |= (1 << 8);
    if (isSettableCombo) cap |= (1 << 9);
    if (/CATEGORY_DAMAGE/.test(lua) && !isHandtrap) cap |= (1 << 10);
    if (/CATEGORY_DESTROY|CATEGORY_HANDES/.test(lua) && /LOCATION_HAND|LOCATION_ONFIELD|LOCATION_MZONE/.test(lua) && !isHandtrap) cap |= (1 << 11);
    if (/Fusion\.SummonEffTG|Ritual\.Operation|CATEGORY_FUSION_SUMMON/.test(lua)) cap |= (1 << 12);
    if (isQuickPlaySpell && hasDpValue && !isMainPhaseLocked) cap |= (1 << 13);
    if (/CATEGORY_TOGRAVE/.test(lua) && /LOCATION_DECK/.test(lua) && !isHandtrap) cap |= (1 << 14);
    if (hasSS && /LOCATION_GRAVE|LOCATION_REMOVED/.test(lua) && !isHandtrap) cap |= (1 << 15);
    cardCapabilities[String(id)] = cap;
  }

  // Deduplicate lists cleanly
  const dedup = (arr) => {
    const seen = new Set();
    return arr.filter((x) => { if (seen.has(x.id)) return false; seen.add(x.id); return true; });
  };

  return {
    mainCount: mainDeckIds.length,
    extraCount: extraDeckIds.length,
    ocgProfile,
    bossFuelRules,
    tributeDodgers: dedup(tributeDodgers),
    chokepoints: dedup(chokepoints),
    deckEdSummoners: dedup(deckEdSummoners),
    specialSummonEffects: dedup(specialSummonEffects),
    g2Breakers: dedup(g2Breakers),
    spendableT1Hts: dedup(spendableT1Hts),
    drawT1Hts: dedup(drawT1Hts),
    drawPhaseQuickPlays: dedup(drawPhaseQuickPlays),
    chainDodgers: dedup(chainDodgers),
    settableComboCards: dedup(settableComboCards),
    cardCapabilities,
  };
}

/**
 * Convenience helper returning both the C#-ready merged `deckProfile` (for ocg_live_solver_v4.exe
 * and ocg_going_second_v3.exe) and the raw `uniProf` object.
 */
export function buildMergedSolverProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts) {
  const uniProf = buildUniversalDeckProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
  const deckProfile = {
    ...uniProf.ocgProfile,
    drawPhaseQuickPlays: [
      ...new Set([
        ...(uniProf.ocgProfile.drawPhaseQuickPlays || []),
        ...uniProf.drawPhaseQuickPlays.map((x) => x.name),
      ]),
    ],
    tributeDodgers: uniProf.tributeDodgers.map((x) => x.name),
    chokepoints: uniProf.chokepoints.map((x) => x.name),
    deckEdSummoners: uniProf.deckEdSummoners.map((x) => x.name),
    specialSummonEffects: uniProf.specialSummonEffects.map((x) => x.name),
    chainDodgers: uniProf.chainDodgers.map((x) => x.name),
    settableComboCards: uniProf.settableComboCards.map((x) => x.name),
    g2Breakers: uniProf.g2Breakers.map((x) => x.name),
    bossFuelRules: uniProf.bossFuelRules,
    cardCapabilities: uniProf.cardCapabilities,
  };
  return { deckProfile, uniProf };
}

// CLI inspection entrypoint
const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectCli) {
  const deckArg = process.argv[2] || "witchcrafter-endymion";
  const deckFile = fs.existsSync(deckArg)
    ? deckArg
    : path.join(ROOT, "data", "decks", deckArg.endsWith(".json") ? deckArg : `${deckArg}.json`);
  const deck = JSON.parse(fs.readFileSync(deckFile, "utf8"));
  const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
  const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
  const mainIds = [], extraIds = [];
  for (const c of deck.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) mainIds.push(c.id);
  for (const c of deck.extraDeck || []) for (let i = 0; i < (c.count || 1); i++) extraIds.push(c.id);

  const prof = buildUniversalDeckProfile(mainIds, extraIds, ocgCards, ocgScripts);
  console.log(`=== UNIVERSAL DECK PROFILE: ${deck.name} (${prof.mainCount} Main / ${prof.extraCount} Extra) ===`);
  console.log(`  Bosses/Disruptions (${Object.keys(prof.bossFuelRules).length}): ${Object.keys(prof.bossFuelRules).join(", ")}`);
  console.log(`  Tribute Dodgers (${prof.tributeDodgers.length}): ${prof.tributeDodgers.map((x) => x.name).join(", ") || "(none)"}`);
  console.log(`  Turn-1 Handtraps (${prof.spendableT1Hts.length}): ${prof.spendableT1Hts.map((x) => x.name).join(", ") || "(none)"}`);
  console.log(`  G2 Breakers (${prof.g2Breakers.length}): ${prof.g2Breakers.map((x) => x.name).join(", ") || "(none)"}`);
  console.log(`  DP Quick-Plays (${prof.drawPhaseQuickPlays.length}): ${prof.drawPhaseQuickPlays.map((x) => x.name).join(", ") || "(none)"}`);
  console.log(`  CL2 Chain Dodgers (${prof.chainDodgers.length}): ${prof.chainDodgers.map((x) => x.name).join(", ") || "(none)"}`);
  console.log(`  Deck/ED Summoners (${prof.deckEdSummoners.length}): ${prof.deckEdSummoners.map((x) => x.name).join(", ")}`);
  console.log(`  Chokepoints (${prof.chokepoints.length}): ${prof.chokepoints.slice(0, 14).map((x) => x.name).join(", ")}${prof.chokepoints.length > 14 ? " ..." : ""}`);
}
