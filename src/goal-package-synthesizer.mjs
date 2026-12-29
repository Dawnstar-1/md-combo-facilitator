// Phase 2: Functional Goal & Combo-Package Synthesizer (ZERO hardcoded archetype->card lookup tables!)
// Mines complete, atomic multi-card packages straight from official EDOPro Lua scripts + ocg-cards.json:
//   1. mineBurnFtkPackages()             — Extra Deck Burn / Soft-OPT / Revive-Loop FTK packages (gated >= 5500 est. burn)
//   2. mineMultiHopStarterBridges()      — 2-to-3-hop Zero-NS Starter Bridges (Lua SS/Search/ListsCode BFS)
//   3. mineFloodgateAndCounterPackages() — Race-lock-safe ED Floodgates + Attribute-compatible Dominus / Gamma+Driver / Watcher
//   4. synthesizeGoalPackages()          — Unified, sorted, deduplicated output for brew-deck.mjs & optimize-decklist.mjs

import fs from "node:fs";
import { extractDeckQueries, isActiveEngineStarter } from "./deck-invariants.mjs";
import { canDeckSummonExtraCard, getLuaSetConstMap } from "./synergy-graph.mjs";
import { getCardLimit } from "./md-banlist.mjs";
import { RACE_CODE_TO_TAG } from "./autonomous-engine-miner.mjs";
import { T1_SPENDABLE_HT_IDS } from "./universal-deck-profiler.mjs";

const TYPE_MONSTER = 0x1;
const TYPE_SPELL   = 0x2;
const TYPE_TRAP    = 0x4;
const TYPE_FUSION  = 0x40;
const TYPE_SYNCHRO = 0x2000;
const TYPE_XYZ     = 0x800000;
const TYPE_LINK    = 0x4000000;
const TYPE_EXTRA_MASK = TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK;

const ATTR_BITS = {
  EARTH: 1, WATER: 2, FIRE: 4, WIND: 8, LIGHT: 16, DARK: 32,
};
const RACE_NAME_TO_BIT = {
  WARRIOR: 1n, SPELLCASTER: 2n, FAIRY: 4n, FIEND: 8n,
  ZOMBIE: 16n, MACHINE: 32n, AQUA: 64n, PYRO: 128n,
  ROCK: 256n, WINGEDBEAST: 512n, PLANT: 1024n, INSECT: 2048n,
  THUNDER: 4096n, DRAGON: 8192n, BEAST: 16384n, BEASTWARRIOR: 32768n,
  DINOSAUR: 65536n, FISH: 131072n, SEASERPENT: 262144n, REPTILE: 524288n,
  PSYCHIC: 1048576n, WYRM: 8388608n, CYBERSE: 16777216n, ILLUSION: 33554432n,
};

const _luaCache = new Map();
let _constCaches = null;
let _globalScan = null;

function readLuaCached(cardId, ocgScripts) {
  const id = Number(cardId);
  if (_luaCache.has(id)) return _luaCache.get(id);
  const fp = ocgScripts?.[`c${id}.lua`];
  let txt = "";
  if (fp && fs.existsSync(fp)) {
    try { txt = fs.readFileSync(fp, "utf8"); } catch {}
  }
  _luaCache.set(id, txt);
  return txt;
}

function getConstCaches() {
  if (_constCaches) return _constCaches;
  let setMap = new Map();
  try { setMap = getLuaSetConstMap() || new Map(); } catch {}
  const cardMap = new Map();
  const files = [
    "C:\\ProjectIgnis\\script\\archetype_setcode_constants.lua",
    "C:\\ProjectIgnis\\script\\card_counter_constants.lua",
    "C:\\ProjectIgnis\\repositories\\delta-bagooska\\script\\archetype_setcode_constants.lua",
    "C:\\ProjectIgnis\\repositories\\delta-bagooska\\script\\card_counter_constants.lua",
  ];
  for (const fp of files) {
    if (!fs.existsSync(fp)) continue;
    let txt = "";
    try { txt = fs.readFileSync(fp, "utf8"); } catch { continue; }
    for (const raw of txt.split(/\r?\n/)) {
      const line = raw.replace(/--.*$/, "").trim();
      const mc = /^(CARD_[A-Z0-9_]+)\s*=\s*(0x[0-9a-fA-F]+|\d+)/.exec(line);
      if (mc) {
        const val = mc[2].startsWith("0x") ? parseInt(mc[2], 16) : Number(mc[2]);
        if (val > 0) cardMap.set(mc[1], val);
      }
      const ms = /^(SET_[A-Z0-9_]+)\s*=\s*(0x[0-9a-fA-F]+|\d+)/.exec(line);
      if (ms && !setMap.has(ms[1])) {
        const val = ms[2].startsWith("0x") ? parseInt(ms[2], 16) : Number(ms[2]);
        if (val > 0) setMap.set(ms[1], val);
      }
    }
  }
  _constCaches = { setMap, cardMap };
  return _constCaches;
}

function parseRaBigInt(ra) {
  try { return BigInt(ra || "0"); } catch { return 0n; }
}

function normRaceTag(cardObj) {
  const key = parseRaBigInt(cardObj?.ra).toString();
  return (RACE_CODE_TO_TAG[key] || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function parseSetcodeSet(cardObj) {
  const out = new Set();
  for (const s of (cardObj?.sc || [])) out.add(Number(s) & 0xfff);
  return out;
}

function extractRaceLocksSet(coreDna, deckObj = null, ocgCards = null) {
  const raw = (coreDna?.locks?.raceLocks || []).map((r) => String(r).toUpperCase().replace(/[^A-Z0-9]/g, "")).filter(Boolean);
  if (raw.length === 0 || !deckObj || !ocgCards) return new Set(raw);
  // Only enforce a race lock globally when the deck's OWN non-pkg monsters actually commit to that race (>= 50% share it).
  // Prevents temporary single-card soft locks (e.g. Assault Synchron's Dragon lock while in GY) from banning Warriors/Machines/Fairies!
  const coreMonsters = [...(deckObj.mainDeck || []), ...(deckObj.extraDeck || [])]
    .filter((c) => !c.pkg && !T1_SPENDABLE_HT_IDS.has(Number(c.id)))
    .filter((c) => (Number(ocgCards?.[String(c.id)]?.t || 0) & TYPE_MONSTER) !== 0);
  if (coreMonsters.length === 0) return new Set(raw);
  const hard = new Set();
  for (const r of raw) {
    const matches = coreMonsters.filter((c) => normRaceTag(ocgCards?.[String(c.id)]) === r).length;
    if (matches / coreMonsters.length >= 0.50) hard.add(r);
  }
  return hard;
}

function respectsRaceLock(cardObj, raceLocks) {
  if (!raceLocks || raceLocks.size === 0) return true;
  const rc = normRaceTag(cardObj);
  return !rc || raceLocks.has(rc);
}

function extractExtraTypeLocksSet(coreDna, deckObj = null, ocgCards = null) {
  const raw = (coreDna?.locks?.extraTypeLocks || []).map((x) => String(x).toUpperCase()).filter(Boolean);
  if (raw.length === 0 || !deckObj || !ocgCards) return new Set(raw);
  const typeMask = { FUSION: TYPE_FUSION, SYNCHRO: TYPE_SYNCHRO, XYZ: TYPE_XYZ, LINK: TYPE_LINK };
  const coreMainCards = (deckObj.mainDeck || []).filter((c) => !c.pkg && !T1_SPENDABLE_HT_IDS.has(Number(c.id)));
  const totalCopies = Math.max(1, coreMainCards.reduce((a, c) => a + (c.count || 1), 0));
  const counts = coreDna?.locks?.extraTypeLockCounts || {};
  const hard = new Set();
  for (const lk of raw) {
    const bit = typeMask[lk] || 0;
    const hasEdOfType = bit > 0 && (deckObj.extraDeck || []).some((e) => !e.pkg && (Number(ocgCards?.[String(e.id)]?.t || 0) & bit) !== 0);
    const lockCopies = Number(counts[lk] || 0);
    // Enforce globally when ED commits to it OR >= 25% of core main copies impose it (prevents single optional Crystron Smiger lock from blocking Gustav Max!)
    if (hasEdOfType || !counts[lk] || (lockCopies / totalCopies) >= 0.25) {
      hard.add(lk);
    }
  }
  return hard;
}

function respectsExtraTypeLock(cardType, extraTypeLocks) {
  if (!extraTypeLocks || extraTypeLocks.size === 0) return true;
  const t = Number(cardType || 0);
  if ((t & TYPE_FUSION) !== 0) return extraTypeLocks.has("FUSION");
  if ((t & TYPE_SYNCHRO) !== 0) return extraTypeLocks.has("SYNCHRO");
  if ((t & TYPE_XYZ) !== 0) return extraTypeLocks.has("XYZ");
  if ((t & TYPE_LINK) !== 0) return extraTypeLocks.has("LINK");
  return true;
}

function parseAttrMaskFromLua(lua) {
  let mask = 0;
  for (const m of lua.matchAll(/ATTRIBUTE_(LIGHT|DARK|WATER|FIRE|WIND|EARTH)/g)) {
    mask |= ATTR_BITS[m[1]] || 0;
  }
  return mask;
}

function parseListedNames(lua, cardMap) {
  const out = new Set();
  const m = /s\.listed_names\s*=\s*\{([^}]+)\}/.exec(lua);
  if (!m) return out;
  for (const tok of m[1].split(",").map((s) => s.trim()).filter(Boolean)) {
    if (/^\d+$/.test(tok)) out.add(Number(tok));
    else if (cardMap.has(tok)) out.add(cardMap.get(tok));
  }
  return out;
}

function parseListedSeries(lua, setMap) {
  const out = new Set();
  const m = /s\.listed_series\s*=\s*\{([^}]+)\}/.exec(lua);
  if (!m) return out;
  for (const tok of m[1].split(",").map((s) => s.trim()).filter(Boolean)) {
    if (/^0x[0-9a-fA-F]+$/i.test(tok)) out.add(parseInt(tok, 16) & 0xfff);
    else if (setMap.has(tok)) out.add(setMap.get(tok) & 0xfff);
  }
  return out;
}

function ensureGlobalScan(ocgCards, ocgScripts) {
  if (_globalScan) return _globalScan;
  const { setMap, cardMap } = getConstCaches();
  const burnExtras = [];
  const reviveOnDestroyExtras = [];
  const floodgateExtras = [];
  const handTrapsAttrLocked = [];
  const emptyBoardSpellProtectors = [];
  const discardMetaCounters = [];
  const deckSsSpells = [];        // Spells that SS from Deck w/o consuming NS (e.g. Emergency Teleport, Dark Magical Curtain)
  const listsCodeSearchers = [];  // Main cards that search/SS cards listing a specific CARD_* constant
  const listsCodeCardsByConst = new Map(); // constCode -> [cardId...]
  const seriesSearchers = [];     // Main cards that search/SS a specific setcode
  const aliasById = new Map();
  const nameById = new Map();
  const lv12ListedBy = new Map(); // baseCardId -> [lv12ExtraId...]

  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if (!c?.n) continue;
    const id = Number(idStr);
    // Strict official modern OCG/TCG/MD pool: exclude Rush Duel, Anime, Manga, VG, GOAT & Pre-Release
    if (id >= 100000000 || /\((?:Anime|Manga|VG|GOAT|Go Rush|Pre-Release|Speed Duel)\)/i.test(c.n)) continue;
    const t = Number(c.t || 0);
    nameById.set(id, c.n);
    if (c.al) aliasById.set(id, Number(c.al));
    const scriptPath = ocgScripts?.[`c${id}.lua`];
    if (!scriptPath || /\\(?:rush|anime|unofficial|goat|proc|skill)\\/i.test(scriptPath)) continue;
    const lua = readLuaCached(id, ocgScripts);
    if (!lua) continue;

    const isExtra = (t & TYPE_EXTRA_MASK) !== 0;
    const isSpell = (t & TYPE_SPELL) !== 0;
    const isTrap = (t & TYPE_TRAP) !== 0;
    const isMonster = (t & TYPE_MONSTER) !== 0;
    const lv = Number(c.lv || 0);
    const listedNames = parseListedNames(lua, cardMap);
    const listedSeries = parseListedSeries(lua, setMap);

    // 1. Extra Deck Burn, Revive-on-Destroy & Floodgate scanning
    if (isExtra) {
      const hasDmg = /CATEGORY_DAMAGE|Duel\.Damage/.test(lua);
      if (hasDmg) {
        const isSoftOpt = !/SetCountLimit\s*\(\s*1\s*,\s*(?:id|\{\s*id)/.test(lua);
        const hasCounterDep = /GetCounter|RemoveCounter|AddCounter/.test(lua);
        const hasEmptyHandCond = /GetFieldGroupCount\s*\([^,]+,\s*LOCATION_HAND\s*,\s*0\s*\)\s*==\s*0/.test(lua);
        const hasAtkScale = !hasCounterDep && !hasEmptyHandCond
          && /CATEGORY_DAMAGE/.test(lua)
          && /(?:CheckReleaseGroupCost|SelectReleaseGroupCost|Duel\.Release|CATEGORY_DESTROY)/.test(lua)
          && /(?:GetTextAttack|GetBaseAttack)\s*\(\s*\)|(?:SetLabel|Duel\.Damage)\s*\([^\n]*GetAttack\s*\(\s*\)/.test(lua);
        const hasLvScale = !hasCounterDep && !hasEmptyHandCond
          && /(?:GetLevel|GetOriginalLevel)/.test(lua)
          && /\*\s*(?:100|200|300|400|500)/.test(lua);
        const hasMultiPop = /(?:ct|GetOperatedGroup\(\)|#g|GetCount\(\))\s*\*\s*(\d+)/.exec(lua);
        const isSelfDestructBurn = /CATEGORY_DESTROY/.test(lua) && /CATEGORY_DAMAGE/.test(lua);

        // Fixed burn amount (check SetOperationInfo first, then Duel.Damage literal)
        let fixedBurn = 0;
        const mInfo = /SetOperationInfo\s*\(\s*0\s*,\s*CATEGORY_DAMAGE[^;\n]*?,\s*(\d+)\s*\)/.exec(lua);
        if (mInfo) fixedBurn = Number(mInfo[1]);
        else {
          const mLit = /Duel\.Damage\s*\([^,]+,\s*(\d+)\s*,/.exec(lua);
          if (mLit) fixedBurn = Number(mLit[1]);
        }

        // Check tribute setcode restriction (e.g. Catapult Warrior -> SET_JUNK)
        const reqSetcodes = [];
        const relMatch = /Duel\.(?:CheckReleaseGroupCost|SelectReleaseGroupCost)\s*\([^\n]+/g;
        let rm;
        while ((rm = relMatch.exec(lua)) !== null) {
          for (const sm of rm[0].matchAll(/\b(SET_[A-Z0-9_]+)\b/g)) {
            if (setMap.has(sm[1])) reqSetcodes.push(setMap.get(sm[1]) & 0xfff);
          }
        }
        // Only classify as real Turn-1 burner (skip counter-gated, empty-hand, and tiny chip burns)
        let estBurn = 0;
        let burnKind = "fixed";
        if (hasAtkScale) { estBurn = 2600; burnKind = "atk-tribute"; }
        else if (hasLvScale) { estBurn = 2200; burnKind = "lv-scale"; }
        else if (hasMultiPop && isSelfDestructBurn && !hasCounterDep && !hasEmptyHandCond) {
          const mult = Number(hasMultiPop[1]);
          estBurn = Math.min(2500, mult * 3);
          burnKind = "multi-pop";
        } else if (fixedBurn >= 800 && !hasCounterDep && !hasEmptyHandCond) {
          estBurn = Math.min(3000, fixedBurn);
          burnKind = "fixed";
        }
        // Exclude battle-only damage or opponent-attack triggers or Link-zone-only triggers
        const isBattleOnly = /EVENT_BATTLE_DESTROYING|EVENT_PRE_DAMAGE_CALCULATE/.test(lua) && !/EFFECT_TYPE_IGNITION|EFFECT_TYPE_QUICK_O|EVENT_SPSUMMON_SUCCESS/.test(lua);
        const canBurnTurn1 = /EFFECT_TYPE_IGNITION|EFFECT_TYPE_QUICK_O|EVENT_SPSUMMON_SUCCESS/.test(lua) && !isBattleOnly;
        const requiresOppMonster = /GetMatchingGroup\([^)]*0\s*,\s*LOCATION_(?:MZONE|ONFIELD)|(?:IsExistingTarget|IsExistingMatchingCard)\([^)]*,\s*0\s*,\s*LOCATION_(?:MZONE|ONFIELD)|chkc:IsControler\s*\(\s*1-tp\s*\)/.test(lua)
          && !/LOCATION_MZONE\s*,\s*LOCATION_MZONE/.test(lua);
        if (estBurn >= 800 && canBurnTurn1 && !requiresOppMonster) {
          burnExtras.push({
            id, name: c.n, type: t, lv,
            estBurn, burnKind, isSoftOpt,
            popsOwnBoard: isSelfDestructBurn && (burnKind === "multi-pop" || burnKind === "lv-scale"),
            reqSetcodes: [...new Set(reqSetcodes)],
            listedNames: [...listedNames],
          });
        }
      }

      // Multi-revive on destroy (e.g. Satellite Warrior uses GetMatchingGroup + math.min(ft, 3))
      if (/CATEGORY_SPECIAL_SUMMON/.test(lua) && /LOCATION_GRAVE/.test(lua) && /EVENT_DESTROYED/.test(lua)
        && (/(?:SelectMatchingCard|SelectTarget)\s*\([^,]+,[^,]+,[^,]+,[^,]+,[^,]+,1,\s*([2-9])/.test(lua)
          || /math\.min\s*\(\s*ft\s*,\s*([2-9])\s*\)/.test(lua)
          || /CATEGORY_SPECIAL_SUMMON[^;\n]*,\s*[2-9]\s*,/.test(lua))) {
        reviveOnDestroyExtras.push({ id, name: c.n, type: t, lv, listedSeries: [...listedSeries] });
      }
      // Also record Lv12 Synchros/Fusions listing a lower-level ED boss (e.g. Red Nova Dragon - Burning Soul -> RDA)
      if (lv >= 11 && listedNames.size > 0) {
        for (const baseId of listedNames) {
          if (!lv12ListedBy.has(baseId)) lv12ListedBy.set(baseId, []);
          lv12ListedBy.get(baseId).push({ id, name: c.n, type: t, lv });
        }
      }

      // Opponent-affecting Extra Deck floodgates (ignore self-only locks SetTargetRange(1,0) and battle-only locks)
      const hasLockCode = /EFFECT_CANNOT_SPECIAL_SUMMON|EFFECT_CANNOT_ACTIVATE|EFFECT_CANNOT_TO_HAND|EFFECT_CANNOT_SEARCH|EFFECT_TO_GRAVE_REDIRECT/.test(lua);
      if (hasLockCode) {
        const oppRange = /SetTargetRange\s*\(\s*(?:0\s*,\s*1|1\s*,\s*1|[A-Z_|]+LOCATION_[A-Z_|]+\s*,\s*[A-Z_|]*LOCATION_[A-Z_|]+|0\s*,\s*LOCATION_[A-Z_|]+)\s*\)/.test(lua);
        const onlySelfRange = /SetTargetRange\s*\(\s*1\s*,\s*0\s*\)/.test(lua) && !oppRange;
        const isBattleOnlyLock = /IsBattlePhase|Duel\.GetAttacker/.test(lua) && !/EFFECT_TO_GRAVE_REDIRECT/.test(lua);
        const hasSelfActLock = /CheckCustomActivityCount|GetActivityCount/.test(lua);
        if (oppRange && !onlySelfRange && !isBattleOnlyLock && !hasSelfActLock) {
          const isMacroFlood = /EFFECT_TO_GRAVE_REDIRECT/.test(lua);
          const isActFlood = /EFFECT_CANNOT_ACTIVATE/.test(lua);
          const isSsFlood = /EFFECT_CANNOT_SPECIAL_SUMMON/.test(lua);
          const isSearchFlood = /EFFECT_CANNOT_TO_HAND|EFFECT_CANNOT_SEARCH/.test(lua);
          const weight = (isMacroFlood ? 52 : 0) + (isSearchFlood ? 44 : 0) + (isActFlood ? 42 : 0) + (isSsFlood ? 34 : 0);
          floodgateExtras.push({ id, name: c.n, type: t, lv, weight });
        }
      }
      continue;
    }

    // 2. Main Deck Attribute-Locked Turn-0 Trap Counters (Dominus Impulse / Dominus Purge)
    if (isTrap && /EFFECT_TRAP_ACT_IN_HAND/.test(lua) && /CATEGORY_NEGATE|CATEGORY_DISABLE|CATEGORY_DESTROY/.test(lua) && /EFFECT_CANNOT_ACTIVATE/.test(lua)) {
      const mRestr = /SetValue\s*\([\s\S]{0,180}?(ATTRIBUTE_[A-Z|ATTRIBUTE_]+)/.exec(lua);
      if (mRestr) {
        const lockedAttrMask = parseAttrMaskFromLua(mRestr[1]);
        if (lockedAttrMask > 0) {
          handTrapsAttrLocked.push({ id, name: c.n, lockedAttrMask });
        }
      }
    }

    // 3. Empty-board Spell starter protector (PSY-Framegear Gamma pattern; prioritize Monster negate over Trap/Spell negate!)
    if (isMonster && /GetFieldGroupCount\s*\(\s*tp\s*,\s*LOCATION_MZONE\s*,\s*0\s*\)\s*==\s*0/.test(lua) && /CATEGORY_NEGATE/.test(lua) && listedNames.size > 0) {
      const negatesMonster = /IsMonsterEffect|IsActiveType\s*\(\s*TYPE_MONSTER\s*\)/.test(lua);
      emptyBoardSpellProtectors.push({ id, name: c.n, partnerIds: [...listedNames], prio: negatesMonster ? 100 : 20 });
    }

    // 4. Anti-discard / draw-tax hand counter (Gravekeeper's Watcher pattern)
    if (isMonster && /CATEGORY_NEGATE/.test(lua) && /CATEGORY_HANDES|EFFECT_FLAG_PLAYER_TARGET/.test(lua) && /LOCATION_HAND/.test(lua) && /SendtoGraveAsCost/.test(lua) && /IsPreviousLocation|CheckEvent|GetOperationInfo/.test(lua) && /CATEGORY_HANDES/.test(lua)) {
      discardMetaCounters.push({ id, name: c.n });
    }

    // 5. Zero-NS Bridge Graph Nodes (Quick-Play/Normal Spells preferred over Equips!)
    if (isSpell && (t & 0x40000) === 0 && (t & 0x80000) === 0 && /CATEGORY_SPECIAL_SUMMON/.test(lua) && /LOCATION_DECK/.test(lua) && !/EFFECT_CANNOT_SPECIAL_SUMMON/.test(lua.slice(0, 600))) {
      const raceMatch = /IsRace\s*\(\s*(RACE_[A-Z|RACE_]+)\s*\)/.exec(lua);
      const lvBelowMatch = /IsLevelBelow\s*\(\s*(\d+)\s*\)/.exec(lua);
      if (raceMatch) {
        let raceMask = 0n;
        for (const rm of raceMatch[1].matchAll(/RACE_([A-Z]+)/g)) raceMask |= RACE_NAME_TO_BIT[rm[1]] || 0n;
        const maxLv = lvBelowMatch ? Number(lvBelowMatch[1]) : 12;
        if (raceMask > 0n && maxLv <= 6) {
          const isQuickPlay = (t & 0x10000) !== 0;
          deckSsSpells.push({ id, name: c.n, raceMask, maxLv, prio: isQuickPlay ? 100 : 60 });
        }
      }
    }

    if ((isMonster || isSpell) && listedNames.size > 0) {
      const listsConstArr = [...listedNames];
      for (const lc of listsConstArr) {
        if (!listsCodeCardsByConst.has(lc)) listsCodeCardsByConst.set(lc, []);
        listsCodeCardsByConst.get(lc).push(id);
      }
      if (/ListsCode\s*\(\s*(CARD_[A-Z0-9_]+|\d+)\s*\)/.test(lua) && /CATEGORY_TOHAND|CATEGORY_SEARCH|CATEGORY_SPECIAL_SUMMON/.test(lua) && /LOCATION_DECK/.test(lua)) {
        const targetConsts = [];
        for (const m of lua.matchAll(/ListsCode\s*\(\s*(CARD_[A-Z0-9_]+|\d+)\s*\)/g)) {
          const val = /^\d+$/.test(m[1]) ? Number(m[1]) : (cardMap.get(m[1]) || 0);
          if (val > 0) targetConsts.push(val);
        }
        if (targetConsts.length > 0) {
          listsCodeSearchers.push({ id, name: c.n, type: t, targetConsts: [...new Set(targetConsts)], listedSeries: [...listedSeries] });
        }
      }
    }

    if ((isMonster || isSpell) && listedSeries.size > 0 && /CATEGORY_TOHAND|CATEGORY_SEARCH/.test(lua) && /LOCATION_DECK/.test(lua)) {
      const isFreeSs = isMonster && /LOCATION_HAND/.test(lua) && /CATEGORY_SPECIAL_SUMMON/.test(lua);
      seriesSearchers.push({ id, name: c.n, type: t, isFreeSs, listedSeries: [...listedSeries], listedNames: [...listedNames] });
    }
  }

  emptyBoardSpellProtectors.sort((a, b) => (b.prio - a.prio));
  deckSsSpells.sort((a, b) => (b.prio - a.prio) || (a.id - b.id));
  _globalScan = {
    setMap, cardMap, burnExtras, reviveOnDestroyExtras, floodgateExtras,
    handTrapsAttrLocked, emptyBoardSpellProtectors, discardMetaCounters,
    deckSsSpells, listsCodeSearchers, listsCodeCardsByConst, seriesSearchers,
    aliasById, nameById, lv12ListedBy,
  };
  return _globalScan;
}

function getCoreAndPkgAttributes(deckObj, ocgCards, coreDna = null) {
  let coreAttrMask = 0;
  let pkgAttrMask = 0;
  const pkgAttrById = new Map();
  const primarySc = new Set(coreDna?.primarySetcodes || []);
  for (const c of [...(deckObj?.mainDeck || []), ...(deckObj?.extraDeck || [])]) {
    const co = ocgCards?.[String(c.id)];
    const t = Number(co?.t || 0);
    if ((t & TYPE_MONSTER) === 0) continue;
    // Exclude generic non-archetypal Turn-1 handtraps (Ash=FIRE, Maxx C=EARTH, Fuwalos=WIND, Veiler/Ogre=LIGHT)
    // so Dominus compatibility measures the deck's actual ENGINE monsters!
    if (T1_SPENDABLE_HT_IDS.has(Number(c.id))) continue;
    // Exclude generic non-primary-archetype Extra Deck staples (e.g. Underworld Goddess, Exciton Knight)
    // so a 15th-slot generic ED filler never falsely blocks Dominus Impulse / Purge!
    if ((t & TYPE_EXTRA_MASK) !== 0 && !c.pkg && primarySc.size > 0) {
      const scs = (co?.sc || []).map((sc) => Number(sc) & 0xfff);
      if (!scs.some((sc) => primarySc.has(sc))) continue;
    }
    const at = Number(co?.at || 0);
    if (c.pkg) {
      pkgAttrMask |= at;
      pkgAttrById.set(c.pkg, (pkgAttrById.get(c.pkg) || 0) | at);
    } else {
      coreAttrMask |= at;
    }
  }
  return { coreAttrMask, pkgAttrMask, pkgAttrById };
}

/**
 * Miner 1: Atomic Extra Deck Burn / FTK Packages (strictly gated >= 5500 estimated Turn-1 burn).
 */
export function mineBurnFtkPackages(deckObj, coreDna, ocgCards, ocgScripts, banlist) {
  const scan = ensureGlobalScan(ocgCards, ocgScripts);
  const raceLocks = extractRaceLocksSet(coreDna, deckObj, ocgCards);
  const extraTypeLocks = extractExtraTypeLocksSet(coreDna, deckObj, ocgCards);
  const deckSetcodes = new Set();
  for (const c of [...(deckObj?.mainDeck || []), ...(deckObj?.extraDeck || [])]) {
    for (const sc of parseSetcodeSet(ocgCards?.[String(c.id)])) deckSetcodes.add(sc);
  }
  const existingEdIds = new Set((deckObj?.extraDeck || []).map((c) => Number(c.id)));
  const maxLv = Math.max(0, ...Object.keys(coreDna?.levels || {}).map(Number));
  const hasTuner = Boolean(coreDna?.hasTuner);
  const lv10Count = Number(coreDna?.levels?.["10"] || coreDna?.levels?.[10] || 0);
  const hasSynchroAccess = hasTuner || (deckObj?.extraDeck || []).some((c) => (Number(ocgCards?.[String(c.id)]?.t || 0) & TYPE_SYNCHRO) !== 0);

  const viable = [];
  for (const be of scan.burnExtras) {
    const lim = getCardLimit(be.id, banlist, ocgCards);
    if (lim <= 0) continue;
    if (!respectsExtraTypeLock(be.type, extraTypeLocks)) continue;
    const co = ocgCards?.[String(be.id)];
    if (!respectsRaceLock(co, raceLocks)) continue;
    if (!canDeckSummonExtraCard(be.id, deckObj.mainDeck, ocgCards, ocgScripts)) continue;
    // Tribute-setcode requirement check (e.g. Catapult Warrior requires SET_JUNK monsters in deck/ED)
    if (be.reqSetcodes.length > 0 && !be.reqSetcodes.some((sc) => deckSetcodes.has(sc))) continue;
    // Extra bonus when the card directly matches the deck's own setcodes or Extra Deck summon mechanic (zero hardcoding!)
    const matchesCoreSet = (be.reqSetcodes.length > 0 && be.reqSetcodes.some((sc) => deckSetcodes.has(sc)))
      || (be.listedNames.length > 0 && be.listedNames.some((nid) => (deckObj?.mainDeck || []).some((m) => Number(m.id) === nid) || existingEdIds.has(nid)));
    // Keep Synchro FTK suites pure: exclude off-archetype Link burn monsters (e.g. Link-4 Pyro Phoenix in Synchron)
    if (hasSynchroAccess && (be.type & TYPE_LINK) !== 0 && !matchesCoreSet) continue;
    // Soft-OPT high fixed burners on Xyz/Fusion (e.g., Gustav Max -> 3x 2000 = 6000)
    const isXyz10 = (be.type & TYPE_XYZ) !== 0 && be.lv >= 10;
    if (isXyz10 && lv10Count < 2 && !existingEdIds.has(be.id)) continue;
    const copies = (be.burnKind === "fixed" && be.isSoftOpt && be.estBurn >= 1500 && ((be.type & (TYPE_XYZ | TYPE_FUSION | TYPE_LINK)) !== 0))
      ? Math.min(3, lim)
      : 1;
    const matchesEdType = (deckObj?.extraDeck || []).some((e) => {
      const et = Number(ocgCards?.[String(e.id)]?.t || 0);
      return ((et & TYPE_SYNCHRO) !== 0 && (be.type & TYPE_SYNCHRO) !== 0)
        || ((et & TYPE_XYZ) !== 0 && (be.type & TYPE_XYZ) !== 0)
        || ((et & TYPE_FUSION) !== 0 && (be.type & TYPE_FUSION) !== 0);
    });
    const isSelfIgnitionBurn = /EFFECT_TYPE_IGNITION/.test(readLuaCached(be.id, ocgScripts));
    const synergyBonus = (matchesCoreSet ? 600 : 0) + (matchesEdType ? 250 : 0) + (isSelfIgnitionBurn ? 200 : 0) + (be.isSoftOpt ? 150 : 0);
    viable.push({ ...be, copies, totalEst: be.estBurn * copies, rankScore: be.estBurn * copies + synergyBonus });
  }

  // Sort by Turn-1 burn contribution + general deck-synergy/summon-type tie-break
  const kindRank = (k) => (k === "atk-tribute" ? 4 : k === "lv-scale" ? 3 : k === "multi-pop" ? 2 : 1);
  viable.sort((a, b) => (b.rankScore - a.rankScore) || (b.totalEst - a.totalEst) || (kindRank(b.burnKind) - kindRank(a.burnKind)));
  if (viable.length === 0) return [];

  const chosen = [];
  let slots = 0;
  let estBurn = 0;
  const maxSlots = 6;
  // Prioritize synergistic FTK core combo (soft-OPT atk-tribute + lv-scale + multi-pop) before remaining high-burn fillers
  const hasAnySoftAtk = viable.some((v) => v.isSoftOpt && v.burnKind === "atk-tribute");
  const hasAnyMultiPop = viable.some((v) => v.popsOwnBoard && v.burnKind === "multi-pop");
  if (hasAnySoftAtk && hasAnyMultiPop) {
    const softPick = viable.find((v) => v.isSoftOpt && v.burnKind === "atk-tribute");
    const lvPick = viable.find((v) => v.burnKind === "lv-scale");
    const popPick = viable.find((v) => v.popsOwnBoard && v.burnKind === "multi-pop");
    if (softPick && !chosen.some((x) => x.id === softPick.id)) { chosen.push(softPick); slots += softPick.copies; estBurn += softPick.totalEst; }
    if (lvPick && !chosen.some((x) => x.id === lvPick.id) && slots + lvPick.copies <= maxSlots) { chosen.push(lvPick); slots += lvPick.copies; estBurn += lvPick.totalEst; }
    if (popPick && !chosen.some((x) => x.id === popPick.id) && slots + popPick.copies <= maxSlots) { chosen.push(popPick); slots += popPick.copies; estBurn += popPick.totalEst; }
  }
  for (const v of viable) {
    if (chosen.some((x) => x.id === v.id)) continue;
    if (chosen.length >= 4 || slots + v.copies > maxSlots) continue;
    chosen.push(v);
    slots += v.copies;
    estBurn += v.totalEst;
  }

  // Check Revive-on-Destroy Reset Loop bonus (e.g. Scarlight pops Satellite Warrior -> revives Catapult Warrior for 2nd 2600 burn!)
  const hasPopBurner = chosen.some((x) => x.popsOwnBoard);
  const hasSoftOptBurner = chosen.some((x) => x.isSoftOpt && x.burnKind === "atk-tribute");
  if (hasPopBurner && hasSoftOptBurner && hasSynchroAccess && slots < maxSlots) {
    const revCands = scan.reviveOnDestroyExtras.filter((r) =>
      getCardLimit(r.id, banlist, ocgCards) > 0
      && respectsExtraTypeLock(r.type, extraTypeLocks)
      && respectsRaceLock(ocgCards?.[String(r.id)], raceLocks)
      && canDeckSummonExtraCard(r.id, deckObj.mainDeck, ocgCards, ocgScripts)
      && (r.listedSeries.length === 0 || r.listedSeries.some((sc) => deckSetcodes.has(sc)))
    );
    revCands.sort((a, b) => {
      const aMatch = a.listedSeries.filter((sc) => deckSetcodes.has(sc)).length;
      const bMatch = b.listedSeries.filter((sc) => deckSetcodes.has(sc)).length;
      return (bMatch - aMatch) || ((b.type & TYPE_SYNCHRO) - (a.type & TYPE_SYNCHRO));
    });
    const rev = revCands[0];
    if (rev && !chosen.some((x) => x.id === rev.id)) {
      chosen.push({ id: rev.id, name: rev.name, copies: 1, estBurn: 0, burnKind: "revive-reset" });
      slots++;
      estBurn += 2600;
    }
  }

  // Check Lv12 listed fuel partner (e.g. Red Nova Dragon - Burning Soul lists Scarlight/RDA -> 2400 DSF tribute!)
  if (hasSynchroAccess && chosen.some((x) => x.burnKind === "lv-scale") && slots < maxSlots) {
    for (const cItem of [...chosen]) {
      const baseId = scan.aliasById.get(cItem.id) || cItem.id;
      const partners = scan.lv12ListedBy.get(baseId) || [];
      const pMatch = partners.find((p) =>
        getCardLimit(p.id, banlist, ocgCards) > 0
        && !chosen.some((x) => x.id === p.id)
        && respectsExtraTypeLock(p.type, extraTypeLocks)
        && respectsRaceLock(ocgCards?.[String(p.id)], raceLocks)
      );
      if (pMatch) {
        chosen.push({ id: pMatch.id, name: pMatch.name, copies: 1, estBurn: 0, burnKind: "lv12-fuel" });
        slots++;
        estBurn += 600;
        break;
      }
    }
  }

  // Strict viability gate: do NOT emit weak chip-burn noise for normal midrange decks (Unchained, Witchcrafter, etc.)
  if (estBurn < 5500) return [];
  // Skip if all chosen cards are already in Extra Deck at target copies
  const missingAny = chosen.some((x) => {
    const cur = (deckObj?.extraDeck || []).find((e) => Number(e.id) === x.id)?.count || 0;
    return cur < x.copies;
  });
  if (!missingAny) return [];

  return [{
    id: `ftk-${chosen[0].id}`,
    kind: "ftk",
    label: `Burn FTK Suite (${chosen.map((x) => `${x.copies}x ${x.name}`).slice(0, 4).join(" + ")})`,
    estimatedBurn: estBurn,
    main: [],
    extra: chosen.map((x) => ({ id: x.id, name: x.name, count: x.copies })),
    priority: 1,
    rationale: `Lua-mined Extra Deck burn suite with ~${estBurn} est. Turn-1 burn across ${slots} ED slots.`,
  }];
}

/**
 * Miner 2: 2-to-3-Hop Zero-Normal-Summon Starter Bridges (strictly from Lua Deck-SS + ListsCode + Setcode BFS).
 */
export function mineMultiHopStarterBridges(deckObj, coreDna, ocgCards, ocgScripts, banlist) {
  const scan = ensureGlobalScan(ocgCards, ocgScripts);
  const primarySet = new Set(coreDna?.primarySetcodes || []);
  if (primarySet.size === 0) return [];

  const existingMainIds = new Set((deckObj?.mainDeck || []).map((c) => Number(c.id)));
  const out = [];
  const seenKeys = new Set();

  // Hop-2/3 chains starting from a Deck-SS Spell (e.g., Emergency Teleport -> Psi-Reflector -> Assault Zone -> Assault Sonic Warrior -> SET_SYNCHRON)
  for (const sp of scan.deckSsSpells) {
    const spLim = getCardLimit(sp.id, banlist, ocgCards);
    if (spLim <= 0) continue;

    // Find Hop-1 monsters summonable by this Spell that also act as ListsCode searchers
    const hop1List = scan.listsCodeSearchers.filter((lc) => {
      if ((lc.type & TYPE_MONSTER) === 0) return false;
      const co = ocgCards?.[String(lc.id)];
      const ra = parseRaBigInt(co?.ra);
      const lv = Number(co?.lv || 0);
      return (ra & sp.raceMask) !== 0n && lv > 0 && lv <= sp.maxLv && getCardLimit(lc.id, banlist, ocgCards) > 0;
    });

    for (const h1 of hop1List.slice(0, 6)) {
      // Hop-2: any ListsCode searcher referencing one of h1's targetConsts
      const hop2List = scan.listsCodeSearchers.filter((lc) =>
        lc.id !== h1.id
        && lc.targetConsts.some((tc) => h1.targetConsts.includes(tc))
        && getCardLimit(lc.id, banlist, ocgCards) > 0
      );

      for (const h2 of hop2List.slice(0, 6)) {
        // Direct 2-hop hit into deck's primarySetcode!
        if (h2.listedSeries.some((sc) => primarySet.has(sc))) {
          const cards = [
            { id: sp.id, name: sp.name, count: Math.min(2, spLim) },
            { id: h1.id, name: h1.name, count: 1 },
            { id: h2.id, name: h2.name, count: 1 },
          ];
          const key = cards.map((x) => x.id).sort().join(",");
          if (!seenKeys.has(key) && cards.some((x) => !existingMainIds.has(x.id))) {
            seenKeys.add(key);
            out.push({
              id: `bridge-${sp.id}-${h2.id}`,
              kind: "bridge",
              label: `Zero-NS Bridge (${sp.name} → ${h1.name} → ${h2.name})`,
              hops: 2,
              main: cards,
              extra: [],
              priority: 2,
              rationale: `2-hop Zero-NS Lua chain bridging into primary setcode.`,
            });
          }
          continue;
        }

        // Hop-3: prefer Spell intermediate (e.g., Duel Evolution - Assault Zone) over extra Monster bricks
        const h2IsSpell = (h2.type & TYPE_SPELL) !== 0;
        const h3 = scan.seriesSearchers.find((ss) =>
          ss.id !== h1.id && ss.id !== h2.id
          && ss.listedSeries.some((sc) => primarySet.has(sc))
          && h2.targetConsts.some((tc) => (scan.listsCodeCardsByConst.get(tc) || []).includes(ss.id))
          && getCardLimit(ss.id, banlist, ocgCards) > 0
        );
        if (h3 && (h2IsSpell || out.length < 2)) {
          const cards = [
            { id: sp.id, name: sp.name, count: Math.min(2, spLim) },
            { id: h1.id, name: h1.name, count: 1 },
            { id: h2.id, name: h2.name, count: Math.min(2, getCardLimit(h2.id, banlist, ocgCards)) },
            { id: h3.id, name: h3.name, count: 1 },
          ];
          const key = cards.map((x) => x.id).sort().join(",");
          if (!seenKeys.has(key) && cards.some((x) => !existingMainIds.has(x.id))) {
            seenKeys.add(key);
            out.push({
              id: `bridge-${sp.id}-${h1.id}-${h3.id}`,
              kind: "bridge",
              label: `Zero-NS 3-Hop (${sp.name} → ${h1.name} → ${h2.name} → ${h3.name})`,
              hops: 3,
              spellHop: h2IsSpell,
              main: cards,
              extra: [],
              priority: 2,
              rationale: `3-hop Zero-NS Lua chain bridging into primary setcode.`,
            });
          }
        }
      }
    }
    if (out.length >= 6) break;
  }

  out.sort((a, b) => (b.spellHop ? 1 : 0) - (a.spellHop ? 1 : 0) || (a.hops - b.hops));
  return out.slice(0, 6);
}

/**
 * Miner 3: Race-lock-safe ED Floodgates + Attribute-Compatible Dominus Counters + Gamma+Driver + Watcher.
 */
export function mineFloodgateAndCounterPackages(deckObj, coreDna, ocgCards, ocgScripts, banlist, installedPackages = []) {
  const scan = ensureGlobalScan(ocgCards, ocgScripts);
  const raceLocks = extractRaceLocksSet(coreDna, deckObj, ocgCards);
  const extraTypeLocks = extractExtraTypeLocksSet(coreDna, deckObj, ocgCards);
  const existingMainIds = new Set((deckObj?.mainDeck || []).map((c) => Number(c.id)));
  const existingEdIds = new Set((deckObj?.extraDeck || []).map((c) => Number(c.id)));
  const out = [];

  // 3a. Extra Deck Floodgates (respects strict race locks, e.g., Fiend lock keeps Knightmare Gryphon!)
  const fgCands = [];
  for (const fg of scan.floodgateExtras) {
    if (existingEdIds.has(fg.id)) continue;
    if (getCardLimit(fg.id, banlist, ocgCards) <= 0) continue;
    if (!respectsExtraTypeLock(fg.type, extraTypeLocks)) continue;
    const co = ocgCards?.[String(fg.id)];
    if (!respectsRaceLock(co, raceLocks)) continue;
    if (!canDeckSummonExtraCard(fg.id, deckObj.mainDeck, ocgCards, ocgScripts)) continue;
    fgCands.push(fg);
  }
  fgCands.sort((a, b) => b.weight - a.weight);
  for (const fg of fgCands.slice(0, 5)) {
    out.push({
      id: `floodgate-${fg.id}`,
      kind: "floodgate",
      label: `ED Floodgate (+1x ${fg.name})`,
      main: [],
      extra: [{ id: fg.id, name: fg.name, count: 1 }],
      priority: 2,
      rationale: `Summonable opponent-affecting lock card (respects deck race locks).`,
    });
  }

  // 3b. Attribute-Compatible Turn-0 Hand Traps (Dominus Impulse / Dominus Purge)
  const { coreAttrMask, pkgAttrById } = getCoreAndPkgAttributes(deckObj, ocgCards, coreDna);
  for (const ht of scan.handTrapsAttrLocked) {
    const lim = getCardLimit(ht.id, banlist, ocgCards);
    if (lim <= 0) continue;
    const cur = (deckObj?.mainDeck || []).find((c) => Number(c.id) === ht.id)?.count || 0;
    if (cur >= Math.min(2, lim)) continue;
    const coreConflicts = (coreAttrMask & ht.lockedAttrMask) !== 0;
    if (coreConflicts) continue; // Never suggest a Dominus trap that locks out the deck's OWN core!

    const conflictingPkgs = [];
    for (const [pkgId, mask] of pkgAttrById.entries()) {
      if ((mask & ht.lockedAttrMask) !== 0) conflictingPkgs.push(pkgId);
    }
    if (conflictingPkgs.length === 0) {
      out.push({
        id: `counter-${ht.id}`,
        kind: "turn0-counter",
        label: `Turn-0 Counter (+${Math.min(2, lim) - cur}x ${ht.name})`,
        lockedAttrMask: ht.lockedAttrMask,
        main: [{ id: ht.id, name: ht.name, count: Math.min(2, lim) }],
        extra: [],
        priority: 2,
        rationale: `100% attribute-compatible hand-activated Trap negate.`,
      });
    } else if (conflictingPkgs.length === 1) {
      const remPkgId = conflictingPkgs[0];
      out.push({
        id: `counter-swap-${remPkgId}-${ht.id}`,
        kind: "counter-swap",
        removePkgId: remPkgId,
        label: `Pivot -${remPkgId} -> +${Math.min(2, lim)}x ${ht.name}`,
        lockedAttrMask: ht.lockedAttrMask,
        main: [{ id: ht.id, name: ht.name, count: Math.min(2, lim) }],
        extra: [],
        priority: 2,
        rationale: `Core has zero attribute conflict; removing splashed '${remPkgId}' unlocks ${ht.name}.`,
      });
    }
  }

  // 3c. Empty-Board Spell Starter Protection (PSY-Framegear Gamma + Driver)
  let spellStarterCopies = 0;
  for (const mc of (deckObj?.mainDeck || [])) {
    const co = ocgCards?.[String(mc.id)];
    if ((Number(co?.t || 0) & TYPE_SPELL) === 0) continue;
    if (isActiveEngineStarter(mc.id, ocgCards, ocgScripts)) spellStarterCopies += (mc.count || 1);
  }
  if (spellStarterCopies >= 3) {
    for (const prot of scan.emptyBoardSpellProtectors) {
      const pLim = getCardLimit(prot.id, banlist, ocgCards);
      if (pLim <= 0 || existingMainIds.has(prot.id)) continue;
      const partnerId = prot.partnerIds.find((pid) => ocgCards?.[String(pid)] && getCardLimit(pid, banlist, ocgCards) > 0);
      if (!partnerId) continue;
      out.push({
        id: `counter-prot-${prot.id}`,
        kind: "turn0-counter",
        label: `Spell-Starter Shield (${prot.name} + ${ocgCards[String(partnerId)].n})`,
        main: [
          { id: prot.id, name: prot.name, count: Math.min(1, pLim) },
          { id: partnerId, name: ocgCards[String(partnerId)].n, count: 1 },
        ],
        extra: [],
        priority: 2,
        rationale: `Deck runs ${spellStarterCopies} copies of empty-board Spell starters.`,
      });
      break;
    }
  }

  // 3d. Optional Anti-Discard Meta Counter (Gravekeeper's Watcher)
  for (const dm of scan.discardMetaCounters.slice(0, 1)) {
    const lim = getCardLimit(dm.id, banlist, ocgCards);
    if (lim <= 0 || existingMainIds.has(dm.id)) continue;
    out.push({
      id: `counter-meta-${dm.id}`,
      kind: "turn0-counter",
      label: `Anti-Discard Tech (+${Math.min(2, lim)}x ${dm.name})`,
      main: [{ id: dm.id, name: dm.name, count: Math.min(2, lim) }],
      extra: [],
      priority: 3,
      rationale: `Hand-activated negation against discard-for-effect meta cards.`,
    });
  }

  return out;
}

/**
 * Unified entry point returning all goal-synthesized atomic packages for a deck.
 */
export function synthesizeGoalPackages(deckObj, coreDna, ocgCards, ocgScripts, banlist, opts = {}) {
  const ftk = mineBurnFtkPackages(deckObj, coreDna, ocgCards, ocgScripts, banlist);
  const bridges = mineMultiHopStarterBridges(deckObj, coreDna, ocgCards, ocgScripts, banlist);
  const counters = mineFloodgateAndCounterPackages(deckObj, coreDna, ocgCards, ocgScripts, banlist, opts.installedPackages || []);
  const all = [...ftk, ...bridges, ...counters];
  all.sort((a, b) => (a.priority - b.priority));
  return all;
}
