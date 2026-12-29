// Universal EDOPro Lua + CDB Card Analyzer
// Automatically classifies ANY Yu-Gi-Oh deck's cards (boss interruptions, Xyz/ATK scaling,
// GY/SZone disruptions, Turn-1 defensive negates, opp-turn-only blocks, handtraps, tokens)
// directly from official EDOPro Lua scripts (c<id>.lua) + ocg-cards.json — ZERO per-deck hardcoding!

import fs from "node:fs";
import path from "node:path";

const TYPE_MONSTER   = 0x1;
const TYPE_SPELL     = 0x2;
const TYPE_TRAP      = 0x4;
const TYPE_FUSION    = 0x40;
const TYPE_SYNCHRO   = 0x2000;
const TYPE_XYZ       = 0x800000;
const TYPE_LINK      = 0x4000000;
const TYPE_QUICKPLAY = 0x10000;
const TYPE_CONTINUOUS = 0x20000;
const TYPE_FIELD     = 0x80000;
const TYPE_COUNTER   = 0x100000;

const KNOWN_HANDTRAP_IDS = new Set([
  14558127, // Ash Blossom & Joyous Spring
  94145021, // Droll & Lock Bird
  59438930, // Ghost Ogre & Snow Rabbit
  73642296, // Ghost Belle & Haunted Mansion
  52038441, // Ghost Mourner & Moonlit Chill
  23434538, // Maxx "C"
  42141493, // Mulcharmy Fuwalos
  84192580, // Mulcharmy Purulia
  87126721, // Mulcharmy Meowls
  27204311, // Nibiru, the Primal Being
  97268402, // Effect Veiler
  10045474, // Infinite Impermanence
  91800273, // Dimension Shifter
  34267821, // Artifact Lancea
  97268402, // Effect Veiler
  24508238, // D.D. Crow
  38814750, // PSY-Framegear Gamma
  24299458, // Forbidden Droplet
  65681983, // Crossout Designator
  24224830, // Called by the Grave
  70088809, // Fydraulis Harmonia
  40366667, // Dominus Impulse
  97045737, // Dominus Purge
]);

// Cards whose Turn-1 activation in hand/MZone is purely reactive/non-combo
const KNOWN_NON_COMBO_SPELLS_TRAPS = new Set([
  10045474, // Infinite Impermanence
  24299458, // Forbidden Droplet
  65681983, // Crossout Designator
  24224830, // Called by the Grave
  40366667, // Dominus Impulse
  97045737, // Dominus Purge
  97526666, // Pot of Sloth
]);

// Known Draw-Phase Quick-Play combo starters that dodge Droll & Lock Bird
const KNOWN_DP_QUICKPLAYS = new Set([
  67723438, // Emergency Teleport
  31443476, // Quick Launch
  63166095, // Sky Striker Mobilize - Engage! (normal spell, ignored)
]);

// Special well-known dynamic scaling cards
const APOLLOUSA_ID = 4280258;

/**
 * Scan a Lua script for any referenced 7-9 digit passcodes (Tokens, named targets, etc.)
 * that exist in ocgCards so ocgcore.dll never crashes on missing tokens/related cards.
 */
export function discoverRelatedCardIds(deckIds, ocgCards, ocgScripts) {
  const related = new Set();
  const queue = [...new Set(deckIds.map(Number))];
  const visited = new Set(queue);

  for (let qi = 0; qi < queue.length && qi < 180; qi++) {
    const id = queue[qi];
    const card = ocgCards[String(id)];
    if (card && card.al && ocgCards[String(card.al)] && !visited.has(card.al)) {
      visited.add(card.al);
      related.add(card.al);
    }
    const luaPath = ocgScripts[`c${id}.lua`];
    if (!luaPath || !fs.existsSync(luaPath)) continue;
    let src = "";
    try { src = fs.readFileSync(luaPath, "utf8"); } catch { continue; }
    const re = /\b(\d{7,9})\b/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const refId = Number(m[1]);
      if (refId === id || visited.has(refId)) continue;
      if (ocgCards[String(refId)]) {
        visited.add(refId);
        related.add(refId);
        // Only recurse 1 hop on Tokens/archetype cards to keep slimDb tiny
        if (related.size < 60 && (ocgCards[String(refId)].t & 0x4000)) {
          queue.push(refId);
        }
      }
    }
  }
  return [...related];
}

/**
 * Parse individual Effect.CreateEffect blocks from an EDOPro Lua script.
 */
function parseEffectBlocks(luaSrc) {
  if (!luaSrc) return [];
  const parts = luaSrc.split(/Effect\.CreateEffect\s*\(/);
  const blocks = [];
  for (let i = 1; i < parts.length; i++) {
    // Cut cleanly at RegisterEffect so helper functions from other effects (e.g. e1's negtg) never bleed into e2!
    const regIdx = parts[i].indexOf("RegisterEffect");
    const lastRegIdx = parts[i].lastIndexOf("RegisterEffect");
    const cutIdx = (/:Clone\s*\(/.test(parts[i]) && lastRegIdx > regIdx) ? lastRegIdx : regIdx;
    const b = cutIdx > 0 ? parts[i].slice(0, cutIdx + 24) : parts[i].slice(0, 1400);
    blocks.push(b);
  }
  return blocks;
}

function analyzeCard(id, card, luaSrc) {
  const t = Number(card?.t || 0);
  const isMonster = (t & TYPE_MONSTER) !== 0;
  const isSpell = (t & TYPE_SPELL) !== 0;
  const isTrap = (t & TYPE_TRAP) !== 0;
  const isQuickPlay = (t & TYPE_QUICKPLAY) !== 0;
  const isContinuous = (t & TYPE_CONTINUOUS) !== 0;
  const isField = (t & TYPE_FIELD) !== 0;
  const isCounter = (t & TYPE_COUNTER) !== 0;
  const isExtra = (t & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK)) !== 0;
  const isXyz = (t & TYPE_XYZ) !== 0;
  const name = card?.n || `#${id}`;

  const result = {
    id,
    name,
    isMonster,
    isSpell,
    isTrap,
    isExtra,
    isHandtrap: KNOWN_HANDTRAP_IDS.has(id) || KNOWN_NON_COMBO_SPELLS_TRAPS.has(id),
    bossProfile: null,       // { intCount, score, scaleByOverlay, scaleByAtk800, zone, kind }
    oppTurnOnlyAct: false,
    defensiveChainNegate: false,
    settableDisruption: null, // { intCount, score, kind }
    gyDisruption: null,       // { intCount, score, kind }
    dpQuickPlay: KNOWN_DP_QUICKPLAYS.has(id),
  };

  if (!luaSrc) return result;

  // Special exact case: Apollousa, Bow of the Goddess (dynamic ATK/800 negates)
  if (id === APOLLOUSA_ID) {
    result.bossProfile = { intCount: 2, score: 4.2, scaleByOverlay: false, scaleByAtk800: true, zone: "MZONE", kind: "monster-negate" };
    result.oppTurnOnlyAct = true;
    result.defensiveChainNegate = true;
    return result;
  }

  const blocks = parseEffectBlocks(luaSrc);
  const fullSrc = luaSrc;

  let hasMZoneQuickNegate = false;
  let hasMZoneOmniNegate = false;
  let hasMZoneQuickDisrupt = false;
  let hasMZoneFloodgate = false;
  let hasMZoneOppTurnTag = false;
  let hasMZoneProactiveCombo = false;
  let hasHandProactiveCombo = false;
  let hasXyzMultiDetachQuick = false;
  let hasGyQuickDisrupt = false;
  let hasSpellTrapDisrupt = false;
  let hasSpellTrapNegate = false;
  let hasSpellTrapProactiveSearchOrSS = false;
  let hasHandQuickDisrupt = false;

  for (const b of blocks) {
    const isQuick = /EFFECT_TYPE_QUICK_O|EFFECT_TYPE_QUICK_F/.test(b);
    const isTrigger = /EFFECT_TYPE_TRIGGER_O|EFFECT_TYPE_TRIGGER_F|EFFECT_TYPE_FIELD\+EFFECT_TYPE_TRIGGER/.test(b);
    const isIgnit = /EFFECT_TYPE_IGNITION/.test(b);
    const isFieldEff = /EFFECT_TYPE_FIELD/.test(b) && !isQuick && !isTrigger;
    const isActivate = /EFFECT_TYPE_ACTIVATE/.test(b);

    const rangeMZone = /SetRange\s*\([^)]*LOCATION_MZONE/.test(b) || (isMonster && !/SetRange\s*\(/.test(b));
    const rangeSZone = /SetRange\s*\([^)]*(LOCATION_SZONE|LOCATION_FZONE)/.test(b);
    const rangeGY = /SetRange\s*\([^)]*LOCATION_GRAVE/.test(b);
    const rangeHand = /SetRange\s*\([^)]*LOCATION_HAND/.test(b);

    // Modern 2024-2026 EDOPro multi-choice scripts (e.g. Witchcrafter Celebration, Pupils, Lacrima of Light)
    // set e:SetCategory(...) dynamically inside s.efftg instead of initial_effect!
    const effSrc = /SetTarget\s*\(\s*s\.efftg\s*\)/.test(b) ? (b + "\n" + fullSrc) : b;
    const hasNegate = /CATEGORY_NEGATE|CATEGORY_DISABLE/.test(effSrc) || (/EVENT_CHAINING/.test(b) && /NegateActivation|NegateEffect|ChangeChainOperation/.test(fullSrc));
    const isSearchEffect = /CATEGORY_SEARCH/.test(b) && !/CATEGORY_DESTROY|CATEGORY_REMOVE|CATEGORY_NEGATE|CATEGORY_DISABLE/.test(effSrc);
    const hasRemoval = /CATEGORY_DESTROY|CATEGORY_REMOVE|CATEGORY_TODECK|CATEGORY_TOGRAVE|CATEGORY_CONTROL|CATEGORY_POSITION/.test(effSrc) ||
                       (/CATEGORY_TOHAND/.test(effSrc) && !isSearchEffect);
    const hasSS = /CATEGORY_SPECIAL_SUMMON|CATEGORY_FUSION_SUMMON/.test(effSrc);
    const hasSearchOrMill = /CATEGORY_SEARCH|CATEGORY_TOHAND|CATEGORY_DECKDES|CATEGORY_FUSION_SUMMON/.test(effSrc);
    const isHopt = /SetCountLimit\s*\(\s*1\b/.test(b);

    // 1. Monster on-field effects
    if (isMonster && rangeMZone) {
      if (isQuick && hasNegate) {
        hasMZoneQuickNegate = true;
        // Check if restricted to only one card type in the script
        const narrowNegate = /IsActiveType\s*\(\s*TYPE_(MONSTER|SPELL|TRAP)\s*\)/.test(fullSrc) &&
                             !/TYPE_MONSTER\s*\+\s*TYPE_SPELL|TYPE_SPELL\s*\|\s*TYPE_TRAP/.test(fullSrc);
        if (!narrowNegate && /CATEGORY_NEGATE|IsChainNegatable|ChangeChainOperation/.test(b + fullSrc)) {
          hasMZoneOmniNegate = true;
        }
        if (isXyz && /CheckRemoveOverlayCard|RemoveOverlayCard/.test(fullSrc) && !isHopt) {
          hasXyzMultiDetachQuick = true;
        }
      } else if (isQuick && (hasRemoval || hasSS)) {
        // Quick removal / Quick-Link / Quick-Synchro / Quick-Tag-Out (e.g. I:P, S:P, Detonator, Mirrorjade, Hearts Crypter, Spirit Dragon, Hieratic Seal)
        if (hasRemoval) hasMZoneQuickDisrupt = true;
        // Only treat Quick-SS as an opp-turn boss tag-out if it explicitly says opp turn OR is an Extra Deck / Lv5+ tag-out (NOT Lv1-4 Main Deck starters like Witchcrafter Schmietta/Pittore/Genni!)
        const isOppTurnRestricted = /IsTurnPlayer\s*\(\s*1\s*-\s*tp/.test(b) || /IsTurnPlayer\s*\(\s*1\s*-\s*tp/.test(fullSrc);
        if (hasSS && (isOppTurnRestricted || (isExtra && /LinkSummon|SynchroSummon|FusionSummon|XyzSummon|LOCATION_EXTRA/.test(fullSrc)))) {
          hasMZoneOppTurnTag = true;
        }
        // Main-Phase Quick-SS from Deck/GY/Hand without opp-turn restriction (e.g. Witchcrafter starters, Selene) is a PROACTIVE Turn-1 combo play!
        if (hasSS && !isOppTurnRestricted && !hasNegate) {
          hasMZoneProactiveCombo = true;
        }
        if (isXyz && /CheckRemoveOverlayCard|RemoveOverlayCard/.test(fullSrc) && !isHopt) {
          hasXyzMultiDetachQuick = true;
        }
      } else if (isTrigger && /EVENT_SPSUMMON_SUCCESS|EVENT_CHAINING|EVENT_SUMMON_SUCCESS/.test(b) && hasRemoval && !/EFFECT_TYPE_SINGLE/.test(b)) {
        // Reactive field trigger (e.g. Ryzeal Detonator / Centur-Ion / etc.)
        hasMZoneQuickDisrupt = true;
        if (isXyz && /CheckRemoveOverlayCard|RemoveOverlayCard/.test(fullSrc) && !isHopt) {
          hasXyzMultiDetachQuick = true;
        }
      }

      if (isFieldEff && /EFFECT_CANNOT_SPECIAL_SUMMON|EFFECT_CANNOT_ACTIVATE|EFFECT_TO_GRAVE_REDIRECT|EFFECT_DISABLE|EFFECT_SET_POSITION/.test(b)) {
        // Ignore self-locks like SetTargetRange(1,0) ("you cannot Special Summon except Xyz/Links/FIRE")!
        const isSelfLockOnly = /SetTargetRange\s*\(\s*1\s*,\s*0\s*\)/.test(b) || /EFFECT_FLAG_PLAYER_TARGET/.test(b) && !/SetTargetRange\s*\(\s*0\s*,\s*1\s*\)|SetTargetRange\s*\(\s*1\s*,\s*1\s*\)/.test(b);
        if (!isSelfLockOnly) {
          hasMZoneFloodgate = true;
        }
      }

      // Proactive Turn-1 combo Ignition effects (Search, SS from Deck/GY/Hand/Banish, Mill, Fusion, Extra Deck tag-out)
      if (isIgnit && (hasSS || hasSearchOrMill)) {
        hasMZoneProactiveCombo = true;
      }
      // Quick-Effects that search/SS/tag-out from Extra Deck on Turn 1 (e.g. Ryzeal Duo Drive, Blue-Eyes Spirit Dragon, Crimson Dragon)
      if (isQuick && (hasSearchOrMill || (hasSS && /LOCATION_EXTRA/.test(fullSrc) && !/IsTurnPlayer\s*\(\s*1\s*-\s*tp/.test(b))) && !hasNegate) {
        hasMZoneProactiveCombo = true;
      }
      // Xyz multi-detach Quick Negate/Disrupt without HOPT (e.g. Ryzeal Detonator, D/D/D Wave High King Caesar)
      if (isXyz && isQuick && (hasNegate || hasRemoval) && /RemoveOverlayCard|DetachCost|Cost\.Detach/.test(fullSrc) && !isHopt) {
        hasXyzMultiDetachQuick = true;
      }
    }

    // 2. GY Quick / Reactive Interruptions (e.g. Promethean Princess, Transaction Rollback)
    // Require proactive/chainable opp disruption (NOT passive EVENT_LEAVE_FIELD insulation like Witchcrafter Marka, and NOT GY search like Distortion!).
    if (rangeGY && (isQuick || (isTrigger && /EVENT_SPSUMMON_SUCCESS|EVENT_CHAINING/.test(b))) && (/CATEGORY_NEGATE|CATEGORY_DISABLE/.test(b) || (/CATEGORY_DESTROY|CATEGORY_REMOVE|CATEGORY_TODECK|CATEGORY_CONTROL/.test(b) && !/LOCATION_DECK|CATEGORY_SEARCH/.test(b)))) {
      hasGyQuickDisrupt = true;
    }

    // 3. Hand Quick Disruptions (Handtraps) vs Hand Proactive Search/SS (e.g. Illusion of Chaos, Diabellstar, Regulus)
    if (isMonster && !isExtra && rangeHand && isIgnit && (hasSearchOrMill || hasSS)) {
      hasHandProactiveCombo = true;
    }
    const targetsOppInScript =
      /,\s*0\s*,\s*LOCATION_(ONFIELD|MZONE|SZONE|GRAVE|HAND|EXTRA|REMOVED)/.test(fullSrc) ||
      /LOCATION_(ONFIELD|MZONE|SZONE|GRAVE|HAND)\s*,\s*LOCATION_(ONFIELD|MZONE|SZONE|GRAVE|HAND)/.test(fullSrc) ||
      /1\s*-\s*tp/.test(fullSrc) ||
      /EVENT_CHAINING/.test(b) ||
      /SetTargetRange\s*\(\s*[01]\s*,\s*1\s*\)/.test(fullSrc);
    const isRealHandDisrupt = hasNegate || /CATEGORY_DRAW/.test(b) || (hasRemoval && targetsOppInScript);
    if (isMonster && !isExtra && rangeHand && isQuick && isRealHandDisrupt && !isIgnit) {
      hasHandQuickDisrupt = true;
    }
    if (isMonster && !isExtra && isQuick && /:Clone\s*\(/.test(b) && /SetRange\s*\([^)]*LOCATION_HAND/.test(fullSrc)) {
      const fullHasDisrupt = /CATEGORY_NEGATE|CATEGORY_DISABLE|CATEGORY_REMOVE|CATEGORY_DESTROY|CATEGORY_TOGRAVE|CATEGORY_CONTROL/.test(fullSrc);
      if (fullHasDisrupt && targetsOppInScript) hasHandQuickDisrupt = true;
    }

    // 4. Spell / Trap Disruptions (Settable Traps, Quick-Plays, Continuous/Field Traps & Spells)
    if ((isTrap || isQuickPlay || isContinuous || isField) && (isActivate || isQuick || rangeSZone)) {
      if (hasNegate || isCounter) {
        hasSpellTrapNegate = true;
        hasSpellTrapDisrupt = true;
      } else if ((hasRemoval && (isTrap || targetsOppInScript)) || (isTrap && hasSS)) {
        hasSpellTrapDisrupt = true;
      }
      if (isActivate && (hasSearchOrMill || (isSpell && !isQuickPlay && hasSS))) {
        hasSpellTrapProactiveSearchOrSS = true;
      }
    }
  }

  // Classify Monster Boss Profile (MZONE)
  if (isMonster) {
    // Only score as an endboard interruption if Extra Deck OR Lv5+ Main Deck boss OR has explicit Quick negate/floodgate/disrupt
    const isBossCandidate = isExtra || Number(card?.lv || 0) >= 5 || hasMZoneQuickNegate || hasMZoneFloodgate || hasMZoneOppTurnTag;
    if (isBossCandidate) {
      if (hasMZoneOmniNegate) {
        result.bossProfile = {
          intCount: 1, score: 2.35, scaleByOverlay: hasXyzMultiDetachQuick, scaleByAtk800: false, zone: "MZONE", kind: "omni-negate"
        };
        result.defensiveChainNegate = true;
      } else if (hasMZoneQuickNegate) {
        result.bossProfile = {
          intCount: 1, score: 2.10, scaleByOverlay: hasXyzMultiDetachQuick, scaleByAtk800: false, zone: "MZONE", kind: "negate"
        };
        result.defensiveChainNegate = true;
      } else if (hasMZoneQuickDisrupt) {
        result.bossProfile = {
          intCount: 1, score: 1.90, scaleByOverlay: hasXyzMultiDetachQuick, scaleByAtk800: false, zone: "MZONE", kind: "quick-disrupt"
        };
      } else if (hasMZoneOppTurnTag) {
        result.bossProfile = {
          intCount: 1, score: 1.85, scaleByOverlay: false, scaleByAtk800: false, zone: "MZONE", kind: "opp-turn-tag"
        };
      } else if (hasMZoneFloodgate) {
        result.bossProfile = {
          intCount: 1, score: 2.00, scaleByOverlay: false, scaleByAtk800: false, zone: "MZONE", kind: "floodgate"
        };
      }

      // If it's a pure reactive boss on MZONE with NO Turn-1 proactive search/SS combo effect,
      // block firing its MZONE effect on Turn 1 idle so MCTS doesn't waste rollouts popping/negating its own board!
      // Exception: cards that tag out into Extra Deck on Turn 1 (like Blue-Eyes Spirit Dragon) remain usable!
      const canTagOutT1 = /LOCATION_EXTRA/.test(fullSrc) && /CATEGORY_SPECIAL_SUMMON/.test(fullSrc) && !/IsTurnPlayer\s*\(\s*1\s*-\s*tp/.test(fullSrc);
      if (result.bossProfile && !hasMZoneProactiveCombo && !hasHandProactiveCombo && !canTagOutT1 && !isXyz) {
        result.oppTurnOnlyAct = true;
      }
      // For Xyz bosses with multi-detach pop/negate (like Detonator / Caesar) that have NO search/SS ignition, also block idle self-pop!
      if (result.bossProfile && isXyz && !hasMZoneProactiveCombo && (hasMZoneQuickNegate || hasMZoneQuickDisrupt)) {
        result.oppTurnOnlyAct = true;
      }
    }
  }

  // Classify SZone / Settable Spell-Trap Disruptions
  if ((isTrap || isQuickPlay) && hasSpellTrapDisrupt) {
    result.settableDisruption = {
      intCount: 1,
      score: hasSpellTrapNegate ? 1.65 : 1.40,
      kind: hasSpellTrapNegate ? "trap-negate" : "trap-disrupt",
    };
    // Pure reactive traps (like Imperm, Dominus, Synchro Emergency, Ryzeal Plasma Hole) shouldn't be activated on Turn 1 idle
    if (isTrap && !hasSpellTrapProactiveSearchOrSS && !/Maliss/i.test(name)) {
      result.oppTurnOnlyAct = true;
    }
  } else if ((isContinuous || isField) && (hasSpellTrapNegate || (isTrap && hasSpellTrapDisrupt))) {
    // Only score face-up Continuous/Field Spells that actually NEGATE/DISABLE (like Ryzeal Cross),
    // OR Continuous Traps with disruption (like True Light / Nightmare Pain) — NOT combo Field Spells (Mausoleum, Lordly Lode, Maliss in Underground)!
    result.bossProfile = result.bossProfile || {
      intCount: 1,
      score: hasSpellTrapNegate ? 1.85 : 1.50,
      scaleByOverlay: false,
      scaleByAtk800: false,
      zone: "SZONE",
      kind: hasSpellTrapNegate ? "szone-negate" : "szone-disrupt",
    };
  }

  // Classify GY Interruptions (e.g. Promethean Princess, Assault Synchron)
  if (hasGyQuickDisrupt && !result.isHandtrap) {
    result.gyDisruption = { intCount: 1, score: 1.55, kind: "gy-disrupt" };
  }

  // Auto-detect unknown handtraps
  if (hasHandQuickDisrupt && !hasMZoneProactiveCombo && !isExtra) {
    result.isHandtrap = true;
  }

  return result;
}

/**
 * Analyze an entire deck (mainDeckIds + extraDeckIds) and produce a complete,
 * deck-agnostic OcgDeckProfile JSON object ready for OcgLiveSolver.exe.
 */
export function analyzeDeckForOcg(mainDeckIds, extraDeckIds, ocgCards, ocgScripts) {
  const uniqueIds = [...new Set([...mainDeckIds, ...extraDeckIds].map(Number))];
  const bossProfiles = {};       // name -> { intCount, score, scaleByOverlay, scaleByAtk800, zone, kind }
  const settableDisruptions = {}; // name -> { intCount, score, kind }
  const gyDisruptions = {};       // name -> { intCount, score, kind }
  const oppTurnOnlyActs = new Set();
  const defensiveChainNegates = new Set();
  const handtraps = new Set();
  const drawPhaseQuickPlays = new Set();
  const gyActiveNames = new Set();

  for (const id of uniqueIds) {
    const card = ocgCards[String(id)];
    if (!card) continue;
    const luaPath = ocgScripts[`c${id}.lua`];
    let luaSrc = "";
    if (luaPath && fs.existsSync(luaPath)) {
      try { luaSrc = fs.readFileSync(luaPath, "utf8"); } catch {}
    }
    const info = analyzeCard(id, card, luaSrc);
    if (info.bossProfile) bossProfiles[info.name] = info.bossProfile;
    if (info.settableDisruption) settableDisruptions[info.name] = info.settableDisruption;
    if (info.gyDisruption) gyDisruptions[info.name] = info.gyDisruption;
    if (info.oppTurnOnlyAct) oppTurnOnlyActs.add(info.name);
    if (info.defensiveChainNegate) defensiveChainNegates.add(info.name);
    if (info.isHandtrap) handtraps.add(info.name);
    if (info.dpQuickPlay) drawPhaseQuickPlays.add(info.name);
    if (/SetRange\([^)]*LOCATION_GRAVE|EVENT_TO_GRAVE/i.test(luaSrc)) gyActiveNames.add(info.name);
  }

  // Also discover any Tokens / referenced cards in Lua scripts
  const relatedIds = discoverRelatedCardIds(uniqueIds, ocgCards, ocgScripts);

  return {
    bossProfiles,
    settableDisruptions,
    gyDisruptions,
    oppTurnOnlyActs: [...oppTurnOnlyActs],
    defensiveChainNegates: [...defensiveChainNegates],
    handtraps: [...handtraps],
    drawPhaseQuickPlays: [...drawPhaseQuickPlays],
    gyActiveNames: [...gyActiveNames],
    relatedIds,
  };
}
