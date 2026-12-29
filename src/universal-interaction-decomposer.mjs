// Universal EDOPro Lua + CDB Opponent Interaction Decomposer & Procedural Pool Builder
// Automatically decomposes ANY Yu-Gi-Oh card (past, present, or future) directly from its
// official EDOPro Lua script + database metadata into card-ID-agnostic interaction primitives.
// ZERO hard-coded opponent card lists required!

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const TYPE_MONSTER    = 0x1;
const TYPE_SPELL      = 0x2;
const TYPE_TRAP       = 0x4;
const TYPE_TOKEN      = 0x4000;
const TYPE_FUSION     = 0x40;
const TYPE_RITUAL     = 0x80;
const TYPE_SYNCHRO    = 0x2000;
const TYPE_XYZ        = 0x800000;
const TYPE_LINK       = 0x4000000;
const TYPE_QUICKPLAY  = 0x10000;
const TYPE_CONTINUOUS = 0x20000;
const TYPE_EQUIP      = 0x40000;
const TYPE_FIELD      = 0x80000;
const TYPE_COUNTER    = 0x100000;

function parseEffectBlocks(luaSrc) {
  if (!luaSrc) return [];
  const parts = luaSrc.split(/Effect\.CreateEffect\s*\(/);
  const blocks = [];
  for (let i = 1; i < parts.length; i++) {
    const regIdx = parts[i].indexOf("RegisterEffect");
    const b = regIdx > 0 ? parts[i].slice(0, regIdx + 28) : parts[i].slice(0, 1500);
    blocks.push(b);
  }
  return blocks;
}

// Extract helper function bodies referenced by a block (e.g., SetCondition(s.negcon) -> function s.negcon)
function extractReferencedFuncs(block, fullSrc) {
  const names = new Set();
  const re = /Set(?:Condition|Cost|Target|Operation|Value)\s*\(\s*([A-Za-z0-9_]+\.[A-Za-z0-9_]+)\s*\)/g;
  let m;
  while ((m = re.exec(block)) !== null) names.add(m[1]);
  let combined = block + "\n";
  for (const fn of names) {
    const escaped = fn.replace(/\./g, "\\.");
    const idx = fullSrc.search(new RegExp(`function\\s+${escaped}\\s*\\(`));
    if (idx >= 0) {
      const nextFn = fullSrc.indexOf("\nfunction ", idx + 12);
      const end = nextFn > idx ? Math.min(nextFn, idx + 1800) : Math.min(fullSrc.length, idx + 1800);
      combined += fullSrc.slice(idx, end) + "\n";
    }
  }
  return combined;
}

/**
 * Decompose ANY Yu-Gi-Oh card from its CDB metadata + official EDOPro Lua script
 * into card-ID-agnostic interaction primitives.
 */
export function decomposeCardInteraction(id, card, luaSrc) {
  const t = Number(card?.t || 0);
  const atk = Number(card?.ak || 0);
  const def = Number(card?.df || 0);
  const lv = Number(card?.lv || 0) & 0xff;
  const name = card?.n || `#${id}`;

  const isMonster = (t & TYPE_MONSTER) !== 0;
  const isSpell = (t & TYPE_SPELL) !== 0;
  const isTrap = (t & TYPE_TRAP) !== 0;
  const isQuickPlay = (t & TYPE_QUICKPLAY) !== 0;
  const isContinuous = (t & TYPE_CONTINUOUS) !== 0;
  const isField = (t & TYPE_FIELD) !== 0;
  const isCounter = (t & TYPE_COUNTER) !== 0;
  const isXyz = (t & TYPE_XYZ) !== 0;
  const isLink = (t & TYPE_LINK) !== 0;
  const isExtra = (t & (TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK)) !== 0;

  const p = {
    id: Number(id),
    name,
    type: t,
    atk,
    def,
    level: lv,
    isMonster,
    isSpell,
    isTrap,
    isExtra,
    isXyz,
    isLink,
    isQuickPlay,
    isContinuous,
    isField,
    isCounter,
    // 1. Live disruption categories
    omniNegate: false,
    monsterNegate: false,
    spellTrapNegate: false,
    targetedRemoval: false,
    nonTargetedRemoval: false,
    gyDisruption: false,
    quickTagOut: false,
    floatingTrigger: false,
    // 2. Floodgates & continuous restrictions
    gyLock: false,
    ssLock: false,
    spellLock: false,
    monsterEffLock: false,
    searchLock: false,
    // 3. Protections
    targetImmune: false,
    destroyImmune: false,
    unaffected: false,
    // 4. Conditional resource / fuel requirements
    needsDiscard: false,
    needsSpellDiscard: false,
    needsOverlay: false,
    needsAtkCost: false,
    needsTribute: false,
    // 5. Threat scoring & Board-Forge eligibility
    threatWeight: 0,
    maxCharges: 0,
    isSelfContainedOppCard: false,
    bucket: "none",
  };

  if (!luaSrc || (t & TYPE_TOKEN) !== 0) return p;

  const blocks = parseEffectBlocks(luaSrc);
  const fullSrc = luaSrc;

  // Global protection checks on card itself
  if (/EFFECT_CANNOT_BE_EFFECT_TARGET/.test(fullSrc) && /EFFECT_TYPE_SINGLE/.test(fullSrc)) p.targetImmune = true;
  if (/EFFECT_INDESTRUCTABLE_EFFECT|EFFECT_INDESTRUCTABLE_BATTLE/.test(fullSrc) && /EFFECT_TYPE_SINGLE/.test(fullSrc)) p.destroyImmune = true;
  if (/EFFECT_IMMUNE_EFFECT/.test(fullSrc) && /EFFECT_TYPE_SINGLE/.test(fullSrc)) p.unaffected = true;

  // Check if any effect has strict archetype-only SetCard dependencies (used ONLY for standalone Board-Forge filtering)
  let hasStrictArchetypeGate = false;
  let hasSelfContainedDisrupt = false;
  let hasMultiDetach = false;
  let hasAtkDropNegate = false;

  for (const b of blocks) {
    const ctx = extractReferencedFuncs(b, fullSrc);
    const isQuick = /EFFECT_TYPE_QUICK_O|EFFECT_TYPE_QUICK_F/.test(b);
    const isAct = /EFFECT_TYPE_ACTIVATE/.test(b);
    const isFieldCont = /EFFECT_TYPE_FIELD/.test(b) && !isQuick && !/EFFECT_TYPE_TRIGGER/.test(b);
    const isTrigger = /EFFECT_TYPE_TRIGGER_O|EFFECT_TYPE_TRIGGER_F/.test(b);
    const isSingle = /EFFECT_TYPE_SINGLE/.test(b);
    const isFieldTrig = /EFFECT_TYPE_FIELD/.test(b) && isTrigger;
    const inMZone = /SetRange\s*\([^)]*LOCATION_MZONE/.test(b) || (isMonster && !/SetRange\s*\(/.test(b));
    const inSZone = /SetRange\s*\([^)]*LOCATION_SZONE|SetRange\s*\([^)]*LOCATION_FZONE/.test(b) || isAct;
    const inGy = /SetRange\s*\([^)]*LOCATION_GRAVE/.test(b);
    // CRITICAL: EFFECT_TYPE_SINGLE + EVENT_SPSUMMON_SUCCESS is THIS card's own Turn-1 summon trigger (NEVER opp-turn reactive!).
    // Only Quick Effects, Trap/Quick-Play activations, or EFFECT_TYPE_FIELD triggers react on opponent's turn!
    const isOppReactive = isQuick || (isAct && (isTrap || isQuickPlay)) || (isFieldTrig && !isSingle && /EVENT_SPSUMMON_SUCCESS|EVENT_SUMMON_SUCCESS|EVENT_CHAINING/.test(b));

    // Check archetype lock on this effect
    const blockArchetypeLocked = /IsSetCard\s*\(|IsListed|IsCode\s*\(/.test(ctx) &&
      (/CheckReleaseGroup|IsExistingMatchingCard|IsExistingTarget|GetHandler\(\):IsCode/.test(ctx));

    // Floating / Leave-field trigger
    if (isTrigger && /EVENT_LEAVE_FIELD|EVENT_DESTROYED|EVENT_TO_GRAVE|EVENT_BATTLE_DESTROYED|EVENT_REMOVE/.test(b)) {
      if (/CATEGORY_SPECIAL_SUMMON|CATEGORY_TOHAND|CATEGORY_DESTROY|CATEGORY_REMOVE|CATEGORY_SEARCH/.test(b)) {
        p.floatingTrigger = true;
      }
    }

    // Floodgates & Continuous Locks (field-wide, continuous chain-negate like Bagooska, or lingering quick floodgates like Abyss Dweller!)
    const isFloodgateZone = isFieldCont || (isQuick && /SetReset\s*\([^)]*RESET_PHASE/.test(ctx)) || (isContinuous && isAct) || (/EFFECT_TYPE_CONTINUOUS/.test(b) && /EVENT_CHAIN_SOLVING/.test(b));
    if (isFloodgateZone) {
      if (/EFFECT_TO_GRAVE_REDIRECT/.test(ctx) && /LOCATION_REMOVED/.test(ctx)) p.gyLock = true;
      if (/EFFECT_CANNOT_ACTIVATE/.test(ctx) && /LOCATION_GRAVE/.test(ctx)) p.gyLock = true;
      if (/EFFECT_CANNOT_TO_GRAVE/.test(ctx)) p.gyLock = true;

      if (/EFFECT_CANNOT_SPECIAL_SUMMON|EFFECT_SET_SUMMON_COUNT_LIMIT|EFFECT_SPSUMMON_COUNT_LIMIT|EFFECT_CANNOT_MSET/.test(ctx)) {
        if (!/SetTargetRange\s*\(\s*1\s*,\s*0\s*\)/.test(ctx)) p.ssLock = true;
      }
      if (/EFFECT_CANNOT_ACTIVATE/.test(ctx) && /IsActiveType\s*\([^)]*TYPE_SPELL|IsHasType\s*\([^)]*TYPE_SPELL|IsSpellEffect\s*\(\)/.test(ctx)) p.spellLock = true;
      if (/EFFECT_CANNOT_SSET/.test(ctx) || (/EFFECT_CANNOT_ACTIVATE/.test(ctx) && /LOCATION_HAND/.test(ctx) && /TYPE_SPELL|IsSpellEffect/.test(ctx))) p.spellLock = true;

      if ((/EFFECT_DISABLE\b/.test(ctx) && /EFFECT_TYPE_FIELD/.test(ctx) && /LOCATION_MZONE/.test(ctx)) ||
          (/EFFECT_CANNOT_ACTIVATE/.test(ctx) && /IsActiveType\s*\([^)]*TYPE_MONSTER|IsMonsterEffect\s*\(\)/.test(ctx) && /EFFECT_TYPE_FIELD/.test(ctx)) ||
          (/EVENT_CHAIN_SOLVING/.test(b) && /NegateEffect/.test(ctx))) {
        if (!/SetTargetRange\s*\(\s*1\s*,\s*0\s*\)/.test(ctx)) p.monsterEffLock = true;
      }
      if (/EFFECT_CANNOT_TO_HAND|EFFECT_CANNOT_SEARCH/.test(ctx) && !/SetTargetRange\s*\(\s*1\s*,\s*0\s*\)/.test(ctx)) p.searchLock = true;
    }

    // Reactive / Quick / Trap Disruptions
    if (isOppReactive && (inMZone || inSZone || inGy)) {
      const hasNegate = /CATEGORY_NEGATE|CATEGORY_DISABLE\b|NegateActivation|NegateEffect|Duel\.NegateSummon/.test(ctx);
      // Exclude self-searches (CATEGORY_SEARCH+CATEGORY_TOHAND) and self-recycles unless the effect actually targets/affects OPPONENT's cards!
      const hasHardRemoveCat = /CATEGORY_DESTROY|CATEGORY_REMOVE|CATEGORY_CONTROL|CATEGORY_POSITION/.test(b);
      const hasBounceOrSendCat = /CATEGORY_TOHAND|CATEGORY_TODECK|CATEGORY_TOGRAVE/.test(b) && !/CATEGORY_SEARCH/.test(b);
      const hasRemove = hasHardRemoveCat || hasBounceOrSendCat;

      const hasQuickSS = /CATEGORY_SPECIAL_SUMMON/.test(b) && (/IsMainPhase|Duel\.IsTurnPlayer|LinkSummon|SynchroSummon|FusionSummon|XyzSummon/.test(ctx));
      const targetsOppField =
        /IsExistingTarget\s*\([^)]*,\s*tp\s*,\s*0\s*,\s*LOCATION_(?:ONFIELD|MZONE|SZONE|GRAVE)/.test(ctx) ||
        /IsExistingTarget\s*\([^)]*,\s*tp\s*,\s*LOCATION_(?:ONFIELD|MZONE|SZONE)\s*,\s*LOCATION_(?:ONFIELD|MZONE|SZONE)/.test(ctx) ||
        /IsExistingTarget\s*\([^)]*1\s*-\s*tp/.test(ctx);
      const affectsOppCards =
        targetsOppField ||
        /IsExistingMatchingCard\s*\([^)]*,\s*tp\s*,\s*0\s*,\s*LOCATION_(?:ONFIELD|MZONE|SZONE|GRAVE|HAND)/.test(ctx) ||
        /IsExistingMatchingCard\s*\([^)]*,\s*tp\s*,\s*LOCATION_(?:ONFIELD|MZONE|SZONE)\s*,\s*LOCATION_(?:ONFIELD|MZONE|SZONE)/.test(ctx) ||
        /GetMatchingGroup\s*\([^)]*,\s*tp\s*,\s*0\s*,\s*LOCATION_(?:ONFIELD|MZONE|SZONE|GRAVE|HAND)/.test(ctx) ||
        /GetMatchingGroup\s*\([^)]*,\s*tp\s*,\s*LOCATION_(?:ONFIELD|MZONE|SZONE)\s*,\s*LOCATION_(?:ONFIELD|MZONE|SZONE)/.test(ctx) ||
        /GetFieldGroup\s*\([^)]*1\s*-\s*tp/.test(ctx) ||
        /Duel\.Destroy\s*\(\s*(?:eg|rc|re:GetHandler)/.test(ctx) ||
        /Duel\.Remove\s*\(\s*(?:eg|rc|re:GetHandler)/.test(ctx) ||
        /Duel\.Sendto(?:Grave|Deck|Hand)\s*\(\s*(?:eg|rc|re:GetHandler)/.test(ctx) ||
        /SetOperationInfo\s*\([^)]*1\s*-\s*tp/.test(ctx) ||
        /SelectMatchingCard\s*\([^)]*,\s*tp\s*,\s*(?:0|LOCATION_(?:ONFIELD|MZONE|SZONE))\s*,\s*LOCATION_(?:ONFIELD|MZONE|SZONE|GRAVE)/.test(ctx);

      if (hasNegate) {
        const isDisableFieldCard = /CATEGORY_DISABLE\b/.test(b) && !/CATEGORY_NEGATE/.test(b);
        if (isDisableFieldCard) {
          // Face-up card disable (e.g. Imperm, Madame Verre, Chixiao, Desirae, Mandate): check what it disables!
          const monTargetOnly = (/IsNegatableMonster|LOCATION_MZONE/.test(ctx)) && !/LOCATION_ONFIELD|LOCATION_SZONE|IsNegatable\s*\(\)/.test(ctx);
          const stTargetOnly = (/IsNegatableSpellTrap|LOCATION_SZONE/.test(ctx)) && !/LOCATION_ONFIELD|LOCATION_MZONE|IsNegatable\s*\(\)/.test(ctx);
          if (monTargetOnly) p.monsterNegate = true;
          else if (stTargetOnly) p.spellTrapNegate = true;
          else p.omniNegate = true;
        } else {
          const monOnly = (/IsActiveType\s*\([^)]*TYPE_MONSTER\s*\)|IsMonster\s*\(\)|IsMonsterEffect\s*\(\)/.test(ctx)) &&
                          !/TYPE_SPELL|TYPE_TRAP|IsSpellEffect|IsTrapEffect|IsSpellTrapEffect|IsHasType\s*\(\s*EFFECT_TYPE_ACTIVATE/.test(ctx);
          const stOnly = (/IsActiveType\s*\([^)]*TYPE_SPELL|IsActiveType\s*\([^)]*TYPE_TRAP|IsSpellEffect|IsTrapEffect|IsSpellTrapEffect|IsHasType\s*\(\s*EFFECT_TYPE_ACTIVATE/.test(ctx)) &&
                         !/TYPE_MONSTER|IsMonsterEffect/.test(ctx);
          if (monOnly) p.monsterNegate = true;
          else if (stOnly) p.spellTrapNegate = true;
          else p.omniNegate = true;
        }

        if (!blockArchetypeLocked) hasSelfContainedDisrupt = true;
        if (/UpdateAttack\s*\([^)]*-\s*800/.test(ctx)) { p.needsAtkCost = true; hasAtkDropNegate = true; }
      }

      if (hasRemove && affectsOppCards) {
        if (inGy && !inMZone && !inSZone) {
          p.gyDisruption = true;
        } else if (targetsOppField || /EFFECT_FLAG_CARD_TARGET/.test(b)) {
          p.targetedRemoval = true;
        } else {
          p.nonTargetedRemoval = true;
        }
        if (!blockArchetypeLocked) hasSelfContainedDisrupt = true;
      }

      if (hasQuickSS && inMZone && !hasNegate) {
        p.quickTagOut = true;
      }

      // Cost / Conditional fuel detection (supports both legacy and modern EDOPro Cost.* helpers!)
      if (/DiscardHand|Cost\.Discard|DiscardCost|SendtoGrave.*LOCATION_HAND|IsDiscardable/.test(ctx)) {
        p.needsDiscard = true;
        if (/TYPE_SPELL|IsSpell|Witchcrafter\.DiscardCost/.test(ctx)) p.needsSpellDiscard = true;
      }
      if (/CheckRemoveOverlayCard|RemoveOverlayCard|DetachOverlayCard|Cost\.Detach/.test(ctx)) {
        p.needsOverlay = true;
        if (!/SetCountLimit\s*\(\s*1\b/.test(b)) hasMultiDetach = true;
      }
      if (/CheckReleaseGroup|Duel\.Release|Cost\.Tribute/.test(ctx)) p.needsTribute = true;
      if (blockArchetypeLocked) hasStrictArchetypeGate = true;
    }
  }

  // Compute universal threatWeight & maxCharges purely from decomposed flags (ZERO card IDs!)
  let w = 0;
  let charges = 0;
  if (p.omniNegate) { w += 4.2; charges += 1; }
  if (p.monsterNegate) { w += 3.0; charges += hasAtkDropNegate ? Math.max(1, Math.floor(atk / 800)) : 1; }
  if (p.spellTrapNegate) { w += 2.8; charges += 1; }
  if (p.nonTargetedRemoval) { w += 3.0; charges += hasMultiDetach ? 2 : 1; }
  if (p.targetedRemoval) { w += 2.4; charges += hasMultiDetach ? 2 : 1; }
  if (p.gyDisruption) { w += 1.8; charges += 1; }
  if (p.quickTagOut) { w += 1.6; charges += 1; }
  if (p.gyLock || p.ssLock || p.spellLock || p.monsterEffLock || p.searchLock) w += 3.5;
  if (p.unaffected) w += 2.0;
  else if (p.targetImmune || p.destroyImmune) w += 0.8;
  if (p.floatingTrigger) w += 0.6;
  if (isMonster && atk >= 2800) w += 0.5;

  p.threatWeight = Math.round(w * 100) / 100;
  p.maxCharges = Math.min(4, Math.max(charges, (p.gyLock || p.ssLock || p.spellLock || p.monsterEffLock) ? 1 : 0));

  // Primary Board-Forge bucket assignment (purely from interaction primitives)
  const hasFloodgate = p.gyLock || p.ssLock || p.spellLock || p.monsterEffLock || p.searchLock;
  if (hasFloodgate && (isMonster || isContinuous || isField)) p.bucket = "floodgate";
  else if (isTrap && (p.omniNegate || p.monsterNegate || p.spellTrapNegate || p.targetedRemoval || p.nonTargetedRemoval)) p.bucket = "set_trap";
  else if (isQuickPlay && (p.omniNegate || p.monsterNegate || p.targetedRemoval || p.nonTargetedRemoval)) p.bucket = "set_trap";
  else if (p.omniNegate && isMonster) p.bucket = "omni";
  else if (p.spellTrapNegate && isMonster) p.bucket = "st_neg";
  else if (p.monsterNegate && isMonster) p.bucket = "mon_neg";
  else if (p.nonTargetedRemoval && isMonster) p.bucket = "nontarget_rem";
  else if (p.targetedRemoval && isMonster) p.bucket = "target_rem";
  else if (p.gyDisruption) p.bucket = "gy_disrupt";
  else if (p.quickTagOut && isMonster) p.bucket = "tag_out";

  // Standalone Board-Forge eligibility: must be a real, playable non-anime card (id >= 10000 && id < 100000000)
  // without strict archetype-only gates, ?-ATK (atk < 0), or mandatory Equip-card gates so it ALWAYS fires live when spawned standalone!
  const isOfficialCard = p.id >= 10000 && p.id < 100000000 && (t & TYPE_TOKEN) === 0 && !/Token$/i.test(name);
  const needsSpecialSpawnSetup = (isMonster && atk < 0) || /GetEquipGroup\s*\(\)|GetEquipTarget\s*\(\)|GetCounter\s*\(/.test(fullSrc);
  const canStandaloneFloodgate = hasFloodgate && (isMonster || isContinuous || isField) && !hasStrictArchetypeGate && !needsSpecialSpawnSetup;
  p.isSelfContainedOppCard = isOfficialCard && p.bucket !== "none" && !needsSpecialSpawnSetup && (hasSelfContainedDisrupt || canStandaloneFloodgate) && !hasStrictArchetypeGate;

  return p;
}

/**
 * Scan ALL scripted cards in ocg-cards.json + ocg-scripts.json and build a cached
 * Universal Opponent Pool split 80% Train / 20% Held-Out Unseen Arena (deterministic hash!).
 */
export function buildUniversalOpponentPool(ocgCards, ocgScripts, savePath = null) {
  const trainBuckets = { omni: [], mon_neg: [], st_neg: [], target_rem: [], nontarget_rem: [], floodgate: [], set_trap: [], gy_disrupt: [], tag_out: [] };
  const unseenBuckets = { omni: [], mon_neg: [], st_neg: [], target_rem: [], nontarget_rem: [], floodgate: [], set_trap: [], gy_disrupt: [], tag_out: [] };
  let scanned = 0, classified = 0;

  for (const [idStr, card] of Object.entries(ocgCards)) {
    const id = Number(idStr);
    if (!Number.isFinite(id) || id < 10000 || id >= 100000000) continue;
    if (card.al && card.al !== 0) continue; // skip alt-art aliases
    const luaPath = ocgScripts[`c${id}.lua`];
    if (!luaPath || !fs.existsSync(luaPath)) continue;
    let src = "";
    try { src = fs.readFileSync(luaPath, "utf8"); } catch { continue; }
    scanned++;

    const prof = decomposeCardInteraction(id, card, src);
    if (!prof.isSelfContainedOppCard) continue;
    if (!trainBuckets[prof.bucket]) continue;

    // Exclude ultra-jank 0-ATK normal/ritual/pendulum monsters with weak weights unless they're genuine floodgates/traps
    if (prof.isMonster && prof.threatWeight < 2.2) continue;
    if (prof.bucket === "set_trap" && prof.threatWeight < 2.4) continue;
    if (prof.bucket === "gy_disrupt" && prof.threatWeight < 1.8) continue;

    classified++;
    // Deterministic 80% Train / 20% Held-Out Unseen Arena split by card ID hash
    const h = ((id * 2654435761) >>> 0) % 10;
    const target = h < 2 ? unseenBuckets[prof.bucket] : trainBuckets[prof.bucket];
    target.push({
      id: prof.id,
      name: prof.name,
      atk: prof.atk,
      def: prof.def,
      isXyz: prof.isXyz,
      isContinuous: prof.isContinuous,
      isField: prof.isField,
      isTrap: prof.isTrap,
      isQuickPlay: prof.isQuickPlay,
      needsDiscard: prof.needsDiscard,
      needsSpellDiscard: prof.needsSpellDiscard,
      needsOverlay: prof.needsOverlay,
      needsAtkCost: prof.needsAtkCost,
      threatWeight: prof.threatWeight,
      bucket: prof.bucket,
      flags: {
        omniNegate: prof.omniNegate,
        monsterNegate: prof.monsterNegate,
        spellTrapNegate: prof.spellTrapNegate,
        targetedRemoval: prof.targetedRemoval,
        nonTargetedRemoval: prof.nonTargetedRemoval,
        gyDisruption: prof.gyDisruption,
        quickTagOut: prof.quickTagOut,
        floatingTrigger: prof.floatingTrigger,
        gyLock: prof.gyLock,
        ssLock: prof.ssLock,
        spellLock: prof.spellLock,
        monsterEffLock: prof.monsterEffLock,
        searchLock: prof.searchLock,
        targetImmune: prof.targetImmune,
        destroyImmune: prof.destroyImmune,
        unaffected: prof.unaffected,
      },
    });
  }

  // Sort each bucket by threatWeight desc so high-impact playable staples are well-represented
  for (const b of Object.keys(trainBuckets)) {
    trainBuckets[b].sort((a, b2) => b2.threatWeight - a.threatWeight || b2.atk - a.atk);
    unseenBuckets[b].sort((a, b2) => b2.threatWeight - a.threatWeight || b2.atk - a.atk);
  }

  const pool = {
    generatedAt: new Date().toISOString(),
    scannedScripts: scanned,
    totalSelfContained: classified,
    trainBuckets,
    unseenBuckets,
  };

  if (savePath) {
    fs.mkdirSync(path.dirname(savePath), { recursive: true });
    fs.writeFileSync(savePath, JSON.stringify(pool), "utf8");
  }
  return pool;
}

/**
 * Decompose an arbitrary list of opponent card IDs on demand (e.g., mid-duel scan or live board)
 * into a compact map { [id]: compactProfile } ready to send straight to ocg_going_second.exe!
 */
export function buildOppProfilesMap(cardIds, ocgCards, ocgScripts) {
  const map = {};
  for (const rawId of new Set(cardIds.map(Number).filter(Boolean))) {
    const card = ocgCards[String(rawId)];
    if (!card) continue;
    const luaPath = ocgScripts[`c${rawId}.lua`];
    let src = "";
    if (luaPath && fs.existsSync(luaPath)) {
      try { src = fs.readFileSync(luaPath, "utf8"); } catch {}
    }
    const p = decomposeCardInteraction(rawId, card, src);
    map[String(rawId)] = {
      name: p.name,
      omniNegate: p.omniNegate,
      monsterNegate: p.monsterNegate,
      spellTrapNegate: p.spellTrapNegate,
      targetedRemoval: p.targetedRemoval,
      nonTargetedRemoval: p.nonTargetedRemoval,
      gyDisruption: p.gyDisruption,
      quickTagOut: p.quickTagOut,
      floatingTrigger: p.floatingTrigger,
      gyLock: p.gyLock,
      ssLock: p.ssLock,
      spellLock: p.spellLock,
      monsterEffLock: p.monsterEffLock,
      searchLock: p.searchLock,
      targetImmune: p.targetImmune,
      destroyImmune: p.destroyImmune,
      unaffected: p.unaffected,
      needsDiscard: p.needsDiscard,
      needsSpellDiscard: p.needsSpellDiscard,
      needsOverlay: p.needsOverlay,
      needsAtkCost: p.needsAtkCost,
      threatWeight: p.threatWeight,
      maxCharges: p.maxCharges,
    };
  }
  return map;
}

// CLI mode: run full 24,566-card scan & verify sample decomposition across diverse archetypes
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
  const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
  const outPath = path.join(ROOT, "data", "universal-opponent-pool.json");
  const t0 = Date.now();
  const pool = buildUniversalOpponentPool(ocgCards, ocgScripts, outPath);
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`Scanned ${pool.scannedScripts} Lua scripts in ${dt}s -> ${pool.totalSelfContained} self-contained opponent cards -> ${outPath}`);
  for (const b of Object.keys(pool.trainBuckets)) {
    const tr = pool.trainBuckets[b], un = pool.unseenBuckets[b];
    const ex = tr.slice(0, 3).map((c) => c.name).join(", ");
    console.log(`  [${b.padEnd(13)}] train=${String(tr.length).padStart(4)} unseen=${String(un.length).padStart(3)} | top: ${ex}`);
  }
  console.log("\n--- Spot-Check Diverse Cards (Zero Hardcoding) ---");
  const spotNames = [
    "Baronne de Fleur", "Red-Eyes Dark Dragoon", "Apollousa, Bow of the Goddess",
    "Ryzeal Detonator", "S:P Little Knight", "Mirrorjade the Iceblade Dragon",
    "Abyss Dweller", "El Shaddoll Winda", "Skill Drain", "Anti-Spell Fragrance",
    "Number 41: Bagooska the Terribly Tired Tapir", "Naturia Beast",
    "Witchcrafter Madame Verre", "Kashtira Arise-Heart", "Solemn Judgment",
    "Promethean Princess, Bestower of Flames", "Radiant Typhoon Varuroon, the Marine Eidolon",
    "Radiant Typhoon Mandate", "Soul Resonator", "Aluber the Jester of Despia"
  ];
  for (const nm of spotNames) {
    const hit = Object.entries(ocgCards).find(([id, c]) => (c.n || "").toLowerCase() === nm.toLowerCase() && !c.al);
    if (!hit) { console.log(`  MISS: ${nm}`); continue; }
    const [id, card] = hit;
    const lp = ocgScripts[`c${id}.lua`];
    const src = lp && fs.existsSync(lp) ? fs.readFileSync(lp, "utf8") : "";
    const p = decomposeCardInteraction(id, card, src);
    const tags = ["omniNegate","monsterNegate","spellTrapNegate","targetedRemoval","nonTargetedRemoval","gyDisruption","quickTagOut","floatingTrigger","gyLock","ssLock","spellLock","monsterEffLock","searchLock","targetImmune","destroyImmune","unaffected","needsDiscard","needsSpellDiscard","needsOverlay","needsAtkCost"].filter((k) => p[k]);
    console.log(`  ${nm.padEnd(44)} bkt=${p.bucket.padEnd(13)} w=${String(p.threatWeight).padStart(4)} sc=${p.isSelfContainedOppCard?"Y":"N"} | ${tags.join(", ")}`);
  }
}
