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
 * Lazily load TOKEN_* passcode constants from ProjectIgnis card_counter_constants.lua.
 */
let _tokenConstCache = null;
function getTokenConstMap() {
  if (_tokenConstCache !== null) return _tokenConstCache;
  const map = new Map();
  const constPath = "C:\\ProjectIgnis\\script\\card_counter_constants.lua";
  if (fs.existsSync(constPath)) {
    try {
      const src = fs.readFileSync(constPath, "utf8");
      const re = /^(TOKEN_[A-Z0-9_]+)\s*=\s*(\d+)/gm;
      let m;
      while ((m = re.exec(src)) !== null) {
        map.set(m[1], Number(m[2]));
      }
    } catch {}
  }
  _tokenConstCache = map;
  return map;
}

/**
 * Scan a Lua script for any referenced 7-9 digit passcodes (Tokens, named targets, etc.),
 * relative id+k/id-k expressions, TOKEN_* constants, and adjacent TYPE_TOKEN entries
 * that exist in ocgCards so ocgcore.dll never crashes on missing tokens/related cards.
 */
export function discoverRelatedCardIds(deckIds, ocgCards, ocgScripts) {
  const related = new Set();
  const queue = [...new Set(deckIds.map(Number))];
  const visited = new Set(queue);
  const tokenConstMap = getTokenConstMap();

  for (let qi = 0; qi < queue.length && qi < 180; qi++) {
    const id = queue[qi];
    const addRef = (refId) => {
      if (!refId || refId === id || visited.has(refId)) return;
      const entry = ocgCards[String(refId)];
      if (!entry) return;
      visited.add(refId);
      related.add(refId);
      // Only recurse 1 hop on Tokens/archetype cards to keep slimDb tiny
      if (related.size < 60 && (entry.t & 0x4000)) {
        queue.push(refId);
      }
    };

    const card = ocgCards[String(id)];
    if (card && card.al) addRef(card.al);
    const luaPath = ocgScripts[`c${id}.lua`];
    if (!luaPath || !fs.existsSync(luaPath)) continue;
    let src = "";
    try { src = fs.readFileSync(luaPath, "utf8"); } catch { continue; }

    // 1. Literal 7-9 digit passcodes
    const re = /\b(\d{7,9})\b/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      addRef(Number(m[1]));
    }

    // 2. Relative ID expressions (e.g. id+1 in Fiendsmith's Sanct)
    const relRe = /\bid\s*([+-])\s*(\d{1,2})\b/g;
    while ((m = relRe.exec(src)) !== null) {
      addRef(id + (m[1] === "+" ? 1 : -1) * Number(m[2]));
    }

    // 3. TOKEN_* named constants from card_counter_constants.lua
    const tokRe = /\b(TOKEN_[A-Z0-9_]+)\b/g;
    while ((m = tokRe.exec(src)) !== null) {
      const refId = tokenConstMap.get(m[1]);
      if (refId) addRef(refId);
    }

    // 4. Safety net for token-creating cards: probe id+1..id+4 for TYPE_TOKEN (0x4000)
    if (/CATEGORY_TOKEN|CreateToken/.test(src)) {
      for (let off = 1; off <= 4; off++) {
        const cand = id + off;
        const entry = ocgCards[String(cand)];
        if (entry && (Number(entry.t || 0) & 0x4000) !== 0) {
          addRef(cand);
        }
      }
    }
  }
  return [...related];
}

/**
 * Extract Lua function bodies referenced by SetCondition/SetTarget/SetOperation in an effect block.
 */
function getEffectHandlerBodies(fullSrc, block) {
  const parts = { condBody: "", tgtBody: "", opBody: "" };
  const specs = [
    ["Condition", "condBody"],
    ["Target", "tgtBody"],
    ["Operation", "opBody"],
  ];
  for (const [kind, field] of specs) {
    const chunks = [];
    const refRe = new RegExp(`Set${kind}\\s*\\(\\s*s\\.([a-zA-Z0-9_]+)\\s*\\)`, "g");
    let m;
    while ((m = refRe.exec(block)) !== null) {
      const fnName = m[1];
      const fnStartRe = new RegExp(`function\\s+s\\.${fnName}\\s*\\(`);
      const fm = fnStartRe.exec(fullSrc);
      if (fm) {
        const startIdx = fm.index;
        const nextFnIdx = fullSrc.indexOf("\nfunction ", startIdx + 1);
        const endIdx = nextFnIdx > startIdx ? Math.min(nextFnIdx, startIdx + 1000) : startIdx + 1000;
        chunks.push(fullSrc.slice(startIdx, endIdx));
      }
    }
    const inlineRe = new RegExp(`Set${kind}\\s*\\(\\s*(function\\s*\\([\\s\\S]*?end)\\s*\\)`);
    const im = inlineRe.exec(block);
    if (im) chunks.push(im[1]);
    parts[field] = chunks.join("\n");
  }
  return { ...parts, allBody: [parts.condBody, parts.tgtBody, parts.opBody].filter(Boolean).join("\n") };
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
  const isLink = (t & TYPE_LINK) !== 0;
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
  let hasMZoneTrapOnlyNegate = false;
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
  let hasPZoneNegate = false;
  const hasCoLinkScaling = isLink && /GetMutualLinkedGroup/.test(fullSrc);

  for (const b of blocks) {
    const isQuick = /EFFECT_TYPE_QUICK_O|EFFECT_TYPE_QUICK_F/.test(b);
    const isTrigger = /EFFECT_TYPE_TRIGGER_O|EFFECT_TYPE_TRIGGER_F|EFFECT_TYPE_FIELD\+EFFECT_TYPE_TRIGGER/.test(b);
    const isIgnit = /EFFECT_TYPE_IGNITION/.test(b);
    const isFieldEff = /EFFECT_TYPE_FIELD/.test(b) && !isQuick && !isTrigger;
    const isActivate = /EFFECT_TYPE_ACTIVATE/.test(b);

    const rangeMZone = /SetRange\s*\([^)]*LOCATION_MZONE/.test(b) || (isMonster && !/SetRange\s*\(/.test(b));
    const rangeSZone = /SetRange\s*\([^)]*(LOCATION_SZONE|LOCATION_FZONE)/.test(b);
    const rangePZone = /SetRange\s*\([^)]*LOCATION_PZONE/.test(b);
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
    const { condBody, tgtBody, opBody, allBody } = getEffectHandlerBodies(fullSrc, b);
    const isOppOnlyBounce =
      /CATEGORY_TOHAND/.test(effSrc) &&
      !/CATEGORY_SEARCH/.test(effSrc) &&
      /,\s*0\s*,\s*LOCATION_(MZONE|ONFIELD|SZONE)/.test(tgtBody || "") &&
      !/,\s*LOCATION_(DECK|GRAVE|REMOVED|EXTRA)\s*,/.test(tgtBody || "");
    const hasSearchOrMill =
      /CATEGORY_SEARCH|CATEGORY_DECKDES|CATEGORY_FUSION_SUMMON/.test(effSrc) ||
      (/CATEGORY_TOHAND/.test(effSrc) && !isOppOnlyBounce);
    const isHopt = /SetCountLimit\s*\(\s*1\b/.test(b);

    const isBattlePhaseOnly = /IsBattlePhase\s*\(|PHASE_BATTLE|EVENT_ATTACK_ANNOUNCE|EVENT_BE_BATTLE_TARGET/.test(b + "\n" + condBody);

    // 1. Monster on-field effects
    if (isMonster && rangeMZone) {
      if (isQuick && hasNegate && !isBattlePhaseOnly) {
        const condAndBlock = b + "\n" + condBody;
        const isTrapOnlyNegate =
          /(IsTrapEffect\s*\(|IsActiveType\s*\(\s*TYPE_TRAP\s*\)|IsHasType\s*\(\s*TYPE_TRAP\s*\))/.test(condAndBlock) &&
          !/(IsMonsterEffect\s*\(|IsSpellEffect\s*\(|IsSpellTrapEffect\s*\(|TYPE_MONSTER|TYPE_SPELL)/.test(condAndBlock);
        if (isTrapOnlyNegate) {
          hasMZoneTrapOnlyNegate = true;
        } else {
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
        }
      } else if (isQuick && (hasRemoval || hasSS)) {
        // Quick removal / Quick-Link / Quick-Synchro / Quick-Tag-Out (e.g. I:P, S:P, Detonator, Mirrorjade, Hearts Crypter, Spirit Dragon, Hieratic Seal)
        if (hasRemoval) hasMZoneQuickDisrupt = true;
        // Only treat Quick-SS as an opp-turn boss tag-out if it explicitly says opp turn OR is an Extra Deck tag-out (NOT Lv1-4 Main Deck starters or Exceed the Pendulum!)
        const isOppTurnRestricted = /IsTurnPlayer\s*\(\s*1\s*-\s*tp/.test(b + "\n" + condBody);
        const hasExtraTagOut = /LinkSummon|SynchroSummon|FusionSummon|XyzSummon/.test(allBody || fullSrc) || /LOCATION_EXTRA/.test(tgtBody + "\n" + opBody);
        if (hasSS && (isOppTurnRestricted || (isExtra && hasExtraTagOut))) {
          hasMZoneOppTurnTag = true;
        }
        // Main-Phase Quick-SS from Deck/GY/Hand without opp-turn restriction (e.g. Witchcrafter starters, Selene) is a PROACTIVE Turn-1 combo play!
        if (hasSS && !isOppTurnRestricted && !hasNegate) {
          hasMZoneProactiveCombo = true;
        }
        if (isXyz && /CheckRemoveOverlayCard|RemoveOverlayCard/.test(fullSrc) && !isHopt) {
          hasXyzMultiDetachQuick = true;
        }
      } else if (isTrigger && /EVENT_SPSUMMON_SUCCESS|EVENT_CHAINING|EVENT_SUMMON_SUCCESS/.test(b) && !/EFFECT_TYPE_SINGLE/.test(b)) {
        if (hasRemoval) {
          // Reactive field trigger (e.g. Ryzeal Detonator / Centur-Ion / etc.), excluding self-only Pendulum triggers like Beyond the Pendulum
          const isSelfPendulumOnly = /IsPendulumSummoned/.test(condBody + "\n" + fullSrc) && /IsSummonPlayer\s*\(\s*tp\s*\)/.test(fullSrc) && !/1\s*-\s*tp/.test(condBody);
          if (!isSelfPendulumOnly) {
            hasMZoneQuickDisrupt = true;
            if (isXyz && /CheckRemoveOverlayCard|RemoveOverlayCard/.test(fullSrc) && !isHopt) {
              hasXyzMultiDetachQuick = true;
            }
          }
        } else if (hasSS && /1\s*-\s*tp/.test(condBody) && (isExtra || /LOCATION_EXTRA/.test(tgtBody + "\n" + opBody))) {
          // Opponent-triggered Extra/Deck tag-out (e.g. Granguignol the Dusk Dragon)
          hasMZoneOppTurnTag = true;
        }
      }

      if (isFieldEff && /EFFECT_CANNOT_SPECIAL_SUMMON|EFFECT_CANNOT_ACTIVATE|EFFECT_TO_GRAVE_REDIRECT|EFFECT_DISABLE|EFFECT_SET_POSITION/.test(b)
          && !/Duel\.RegisterEffect|SetReset\s*\(/.test(b)
          && !/EVENT_ATTACK_ANNOUNCE|EVENT_BE_BATTLE_TARGET|PHASE_DAMAGE|PHASE_BATTLE/.test(b)) {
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
      // Proactive Turn-1 on-summon Single Trigger effects (e.g. Beyond the Pendulum, starters/extenders)
      if (isTrigger && /EFFECT_TYPE_SINGLE/.test(b) && /EVENT_SPSUMMON_SUCCESS|EVENT_SUMMON_SUCCESS|EVENT_FLIP_SUMMON_SUCCESS/.test(b) && (hasSearchOrMill || hasSS || /CATEGORY_SET/.test(effSrc))) {
        hasMZoneProactiveCombo = true;
      }
      // Quick-Effects that search/SS/tag-out from Extra Deck on Turn 1 (e.g. Ryzeal Duo Drive, Blue-Eyes Spirit Dragon, Crimson Dragon)
      if (isQuick && (hasSearchOrMill || (hasSS && /LOCATION_EXTRA/.test(fullSrc) && !/IsTurnPlayer\s*\(\s*1\s*-\s*tp/.test(b))) && !hasNegate) {
        hasMZoneProactiveCombo = true;
      }
      // Xyz multi-detach Quick Negate/Disrupt without HOPT (e.g. Ryzeal Detonator, D/D/D Wave High King Caesar)
      if (isXyz && isQuick && !isBattlePhaseOnly && (hasNegate || hasRemoval) && /RemoveOverlayCard|DetachCost|Cost\.Detach/.test(fullSrc) && !isHopt) {
        hasXyzMultiDetachQuick = true;
      }
    }

    // 2. GY Quick / Reactive Interruptions (e.g. Promethean Princess, Transaction Rollback)
    // Require proactive/chainable opp disruption (NOT passive EVENT_LEAVE_FIELD insulation like Witchcrafter Marka, and NOT GY search like Distortion!).
    if (rangeGY && (isQuick || (isTrigger && /EVENT_SPSUMMON_SUCCESS|EVENT_CHAINING/.test(b))) && (/CATEGORY_NEGATE|CATEGORY_DISABLE/.test(b) || (/CATEGORY_DESTROY|CATEGORY_REMOVE|CATEGORY_TODECK|CATEGORY_CONTROL/.test(b) && !/LOCATION_DECK|CATEGORY_SEARCH/.test(b)))) {
      hasGyQuickDisrupt = true;
    }

    // 3. Hand Quick Disruptions (Handtraps) vs Hand Proactive Search/SS (e.g. Illusion of Chaos, Diabellstar, Regulus, March Hare)
    if (isMonster && !isExtra && rangeHand && isIgnit && (hasSearchOrMill || hasSS)) {
      hasHandProactiveCombo = true;
    }
    const blockNoConfirm = (b + "\n" + allBody).replace(/ConfirmCards\s*\(\s*1\s*-\s*tp/g, "ConfirmCards(OPP_REVEAL");
    const targetsOppInBlock =
      /,\s*0\s*,\s*LOCATION_(ONFIELD|MZONE|SZONE|GRAVE|HAND|EXTRA|REMOVED)/.test(blockNoConfirm) ||
      /LOCATION_(ONFIELD|MZONE|SZONE|GRAVE|HAND)\s*,\s*LOCATION_(ONFIELD|MZONE|SZONE|GRAVE|HAND)/.test(blockNoConfirm) ||
      /1\s*-\s*tp/.test(blockNoConfirm) ||
      /EVENT_CHAINING/.test(b) ||
      /SetTargetRange\s*\(\s*[01]\s*,\s*1\s*\)/.test(blockNoConfirm);
    const isSelfHandQuickSS =
      isMonster && !isExtra && rangeHand && isQuick && hasSS && !hasNegate && !/CATEGORY_DRAW/.test(b) &&
      !/,\s*0\s*,\s*LOCATION_(ONFIELD|MZONE|SZONE|GRAVE|HAND|EXTRA|REMOVED)/.test(blockNoConfirm) &&
      !/1\s*-\s*tp/.test(condBody || "");
    if (isSelfHandQuickSS) {
      hasHandProactiveCombo = true;
    }
    const fullSrcNoConfirm = fullSrc.replace(/ConfirmCards\s*\(\s*1\s*-\s*tp/g, "ConfirmCards(OPP_REVEAL");
    const targetsOppInScript =
      /,\s*0\s*,\s*LOCATION_(ONFIELD|MZONE|SZONE|GRAVE|HAND|EXTRA|REMOVED)/.test(fullSrc) ||
      /LOCATION_(ONFIELD|MZONE|SZONE|GRAVE|HAND)\s*,\s*LOCATION_(ONFIELD|MZONE|SZONE|GRAVE|HAND)/.test(fullSrc) ||
      /1\s*-\s*tp/.test(fullSrcNoConfirm) ||
      /EVENT_CHAINING/.test(b) ||
      /SetTargetRange\s*\(\s*[01]\s*,\s*1\s*\)/.test(fullSrc);
    const isRealHandDisrupt = hasNegate || /CATEGORY_DRAW/.test(b) || (hasRemoval && targetsOppInBlock && !isSelfHandQuickSS);
    if (isMonster && !isExtra && rangeHand && isQuick && isRealHandDisrupt && !isIgnit) {
      hasHandQuickDisrupt = true;
    }
    if (isMonster && !isExtra && isQuick && /:Clone\s*\(/.test(b) && /SetRange\s*\([^)]*LOCATION_HAND/.test(fullSrc)) {
      const fullHasDisrupt = /CATEGORY_NEGATE|CATEGORY_DISABLE|CATEGORY_REMOVE|CATEGORY_DESTROY|CATEGORY_TOGRAVE|CATEGORY_CONTROL/.test(fullSrc);
      if (fullHasDisrupt && targetsOppInBlock && !isSelfHandQuickSS) hasHandQuickDisrupt = true;
    }

    // 4. Spell / Trap Disruptions (Settable Traps, Quick-Plays, Continuous/Field Traps & Spells)
    if ((isTrap || isQuickPlay || isContinuous || isField) && (isActivate || isQuick || rangeSZone)) {
      const isPureQuickPlaySearch = isQuickPlay && !isTrap && /CATEGORY_SEARCH/.test(effSrc) && !/CATEGORY_DESTROY|CATEGORY_REMOVE|CATEGORY_TODECK|CATEGORY_CONTROL|CATEGORY_POSITION|CATEGORY_NEGATE|CATEGORY_DISABLE/.test(effSrc);
      if (hasNegate || isCounter) {
        hasSpellTrapNegate = true;
        hasSpellTrapDisrupt = true;
      } else if (!isPureQuickPlaySearch && ((hasRemoval && (isTrap || targetsOppInScript)) || (isTrap && hasSS))) {
        hasSpellTrapDisrupt = true;
      }
      if ((isActivate && (hasSearchOrMill || (isSpell && !isQuickPlay && hasSS))) ||
          (isContinuous && isTrap && rangeSZone && (isQuick || isIgnit) && /CATEGORY_SET|CATEGORY_SEARCH/.test(effSrc))) {
        hasSpellTrapProactiveSearchOrSS = true;
      }
    }

    // 5. Pendulum Zone Quick / Continuous Negates (e.g. Horoscope Sorcerer, the Stargazer Magician)
    if (rangePZone && (isQuick || (isFieldEff && /EVENT_CHAIN_SOLVING|EVENT_CHAINING/.test(b))) && (hasNegate || /NegateEffect|NegateActivation/.test(opBody || fullSrc)) && /1\s*-\s*tp/.test(condBody + "\n" + fullSrc)) {
      hasPZoneNegate = true;
    }
  }

  // Classify Monster Boss Profile (MZONE)
  if (isMonster) {
    // Only score as an endboard interruption if Extra Deck OR Lv5+ Main Deck boss OR has explicit Quick negate/floodgate/disrupt
    const isBossCandidate = isExtra || Number(card?.lv || 0) >= 5 || hasMZoneQuickNegate || hasMZoneFloodgate || hasMZoneOppTurnTag;
    if (isBossCandidate) {
      if (hasMZoneOmniNegate) {
        result.bossProfile = {
          intCount: 1, score: 2.35, scaleByOverlay: hasXyzMultiDetachQuick, scaleByAtk800: false, scaleByCoLink: hasCoLinkScaling, zone: "MZONE", kind: "omni-negate"
        };
        result.defensiveChainNegate = true;
      } else if (hasMZoneQuickNegate) {
        result.bossProfile = {
          intCount: 1, score: 2.10, scaleByOverlay: hasXyzMultiDetachQuick, scaleByAtk800: false, scaleByCoLink: hasCoLinkScaling, zone: "MZONE", kind: "negate"
        };
        result.defensiveChainNegate = true;
      } else if (hasMZoneQuickDisrupt) {
        result.bossProfile = {
          intCount: 1, score: 1.90, scaleByOverlay: hasXyzMultiDetachQuick, scaleByAtk800: false, scaleByCoLink: hasCoLinkScaling, zone: "MZONE", kind: "quick-disrupt"
        };
      } else if (hasMZoneOppTurnTag) {
        result.bossProfile = {
          intCount: 1, score: 1.85, scaleByOverlay: false, scaleByAtk800: false, scaleByCoLink: false, zone: "MZONE", kind: "opp-turn-tag"
        };
      } else if (hasMZoneFloodgate) {
        result.bossProfile = {
          intCount: 1, score: 2.00, scaleByOverlay: false, scaleByAtk800: false, scaleByCoLink: false, zone: "MZONE", kind: "floodgate"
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

  if (hasMZoneTrapOnlyNegate) {
    result.defensiveChainNegate = true;
  }

  // Pendulum-Zone negate monsters (e.g. Horoscope Sorcerer): score ONLY when face-up in SZONE/PZONE; keep MZONE combo active!
  if (!result.bossProfile && hasPZoneNegate) {
    result.bossProfile = {
      intCount: 1,
      score: 1.75,
      scaleByOverlay: false,
      scaleByAtk800: false,
      scaleByCoLink: false,
      zone: "SZONE",
      kind: "pzone-negate",
    };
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
  if (hasHandQuickDisrupt && !hasMZoneProactiveCombo && !hasHandProactiveCombo && !isExtra) {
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
  const banishActiveNames = new Set();
  const endPhaseActiveNames = new Set();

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
    if (/EVENT_REMOVE|LOCATION_REMOVED/i.test(luaSrc)) banishActiveNames.add(info.name);
    if (/EVENT_PHASE/.test(luaSrc) && /PHASE_END/.test(luaSrc) && /CATEGORY_(TOHAND|SEARCH|SPECIAL_SUMMON|SET|LEAVE_GRAVE)|SSet|MoveToField/.test(luaSrc)) {
      endPhaseActiveNames.add(info.name);
    }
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
    banishActiveNames: [...banishActiveNames],
    endPhaseActiveNames: [...endPhaseActiveNames],
    relatedIds,
  };
}
