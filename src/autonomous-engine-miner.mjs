// Autonomous 19,216-Card Engine Miner & Persistent Engine Index
// Mines self-contained mini-engines directly from official EDOPro Lua scripts, merges modern Master Duel
// meta engines + local/imported decklists, classifies every card's Functional Role (so starters are 3x
// and searchable traps are 1x!), extracts Mechanical I/O Signatures, filters out noise permanently,
// tracks non-archetypal techs separately, and persists engine viability across Brew-Zero runs.
//
// CLI:
//   node src/autonomous-engine-miner.mjs --build [--ingest-dir <path-to-ydks>]
//   node src/autonomous-engine-miner.mjs --stats

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadBanlist, getCardLimit } from "./md-banlist.mjs";
import { computeBanlistHash } from "./brew-knowledge.mjs";
import { loadSynergyGraph, getLuaSetConstMap, canDeckSummonExtraCard } from "./synergy-graph.mjs";
import { parseYdkText } from "./ydk-importer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
export const DEFAULT_INDEX_PATH = path.join(ROOT, "data", "engine-index.json");

const TYPE_MONSTER = 0x1;
const TYPE_SPELL   = 0x2;
const TYPE_TRAP    = 0x4;
const TYPE_NORMAL  = 0x10;
const TYPE_FLIP    = 0x200000;
const TYPE_FUSION  = 0x40;
const TYPE_RITUAL  = 0x80;
const TYPE_TUNER   = 0x1000;
const TYPE_SYNCHRO = 0x2000;
const TYPE_XYZ     = 0x800000;
const TYPE_LINK    = 0x4000000;
const TYPE_EXTRA_MASK = TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK;

export const RACE_CODE_TO_TAG = {
  "1": "warrior", "2": "spellcaster", "4": "fairy", "8": "fiend",
  "16": "zombie", "32": "machine", "64": "aqua", "128": "pyro",
  "256": "rock", "512": "winged-beast", "1024": "plant", "2048": "insect",
  "4096": "thunder", "8192": "dragon", "16384": "beast", "32768": "beast-warrior",
  "65536": "dinosaur", "131072": "fish", "262144": "sea-serpent", "524288": "reptile",
  "1048576": "psychic", "8388608": "wyrm", "16777216": "cyberse", "33554432": "illusion",
};
const LUA_RACE_NAME_TO_TAG = {
  RACE_WARRIOR: "warrior", RACE_SPELLCASTER: "spellcaster", RACE_FAIRY: "fairy", RACE_FIEND: "fiend",
  RACE_ZOMBIE: "zombie", RACE_MACHINE: "machine", RACE_AQUA: "aqua", RACE_PYRO: "pyro",
  RACE_ROCK: "rock", RACE_WINGEDBEAST: "winged-beast", RACE_PLANT: "plant", RACE_INSECT: "insect",
  RACE_THUNDER: "thunder", RACE_DRAGON: "dragon", RACE_BEAST: "beast", RACE_BEASTWARRIOR: "beast-warrior",
  RACE_DINOSAUR: "dinosaur", RACE_FISH: "fish", RACE_SEASERPENT: "sea-serpent", RACE_REPTILE: "reptile",
  RACE_PSYCHIC: "psychic", RACE_WYRM: "wyrm", RACE_CYBERSE: "cyberse", RACE_ILLUSION: "illusion",
};
const LUA_ATTR_NAME_TO_TAG = {
  ATTRIBUTE_EARTH: "earth", ATTRIBUTE_WATER: "water", ATTRIBUTE_FIRE: "fire",
  ATTRIBUTE_WIND: "wind", ATTRIBUTE_LIGHT: "light", ATTRIBUTE_DARK: "dark",
};
export const ATTR_CODE_TO_TAG = {
  1: "earth", 2: "water", 4: "fire", 8: "wind", 16: "light", 32: "dark",
};
const TYPE_QUICKPLAY = 0x10000;
const TYPE_PENDULUM  = 0x1000000;
const TYPE_TRAP_NORMAL = 0x4;

const GENERIC_ENGINE_SEARCHERS = new Set([
  "reinforcement of the army", "foolish burial", "preparation of rites",
  "pre-preparation of rites", "emergency teleport", "bonfire", "one for one",
  "small world", "piri reis map", "cynet mining", "fossil dig",
  "tour guide from the underworld", "armageddon knight", "diviner of the herald",
  "dark grepher", "mathematician", "fiendish rhino warrior", "fydraulis harmonia",
  "triple tactics thrust", "triple tactics talent", "super polymerization",
  "forbidden droplet", "pot of prosperity", "upstart goblin",
]);

const HANDTRAP_NAMES = new Set([
  "ash blossom & joyous spring", "maxx \"c\"", "mulcharmy fuwalos", "mulcharmy purulia",
  "mulcharmy meowls", "infinite impermanence", "effect veiler", "droll & lock bird",
  "ghost ogre & snow rabbit", "ghost belle & haunted mansion", "ghost mourner & moonlit chill",
  "nibiru, the primal being", "dimension shifter", "dominus impulse", "dominus purge",
  "crossout designator", "called by the grave", "fydraulis harmonia", "forbidden droplet",
  "dark ruler no more", "triple tactics talent", "triple tactics thrust", "super polymerization",
  "forbidden crown", "bystial magnamhut", "bystial druiswurm", "bystial baldrake",
  "bystial saronir",
]);

const GENERIC_SPELL_TRAP_NOISE = /^(mystical space typhoon|twin twisters|heavy storm|raigeki|dark hole|mirror force|sakuretsu|magic cylinder|solemn|torrential|book of moon|forbidden chalice|pot of|upstart)/i;

// Cache Lua reads during a single build pass
const _luaCache = new Map();
function readLuaCached(id, ocgScripts) {
  const key = String(id);
  if (_luaCache.has(key)) return _luaCache.get(key);
  const p = ocgScripts?.[`c${key}.lua`];
  let txt = "";
  if (p && fs.existsSync(p)) {
    try { txt = fs.readFileSync(p, "utf8"); } catch {}
  }
  _luaCache.set(key, txt);
  return txt;
}

function buildNameIndex(ocgCards) {
  const map = new Map();
  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if (!c?.n) continue;
    const low = c.n.toLowerCase();
    if (!map.has(low) || !c.al) map.set(low, Number(idStr));
  }
  return map;
}

function resolveName(name, nameIdx, ocgCards) {
  const low = String(name || "").trim().toLowerCase();
  if (!low) return 0;
  if (/^\d+$/.test(low) && ocgCards[low]) return Number(low);
  return nameIdx.get(low) || 0;
}

function extractRaceTags(text) {
  const out = [];
  for (const [k, v] of Object.entries(LUA_RACE_NAME_TO_TAG)) {
    if (text.includes(k)) out.push(v);
  }
  return out;
}

function classifyCardType(t) {
  if (t & TYPE_TRAP) return "Trap";
  if (t & TYPE_SPELL) return "Spell";
  if (t & TYPE_LINK) return "Link";
  if (t & TYPE_XYZ) return "XYZ";
  if (t & TYPE_SYNCHRO) return "Synchro";
  if (t & TYPE_FUSION) return "Fusion";
  return "Monster";
}

/**
 * Functional Lua Role Classifier (shared by autonomous-engine-miner & engine-catalog!).
 * Guarantees ROTA/Starters come FIRST at 3x, Extenders at 2-3x, and Searchable Traps cap at 1x!
 */
export function classifyCardRole(id, ocgCards, ocgScripts, metaOpts = {}) {
  const c = ocgCards?.[String(id)];
  if (!c || !c.n) return { role: "NOISE", roleScore: 0, suggestedCopies: 0, isNoise: true, isTechOnly: false, ioHints: {} };
  const name = String(c.n);
  const low = name.toLowerCase();
  const t = Number(c.t || 0);
  const lv = Number(c.lv || 0) & 0xff;
  const isExtra = (t & TYPE_EXTRA_MASK) !== 0;
  const isSpell = (t & TYPE_SPELL) !== 0;
  const isTrap = (t & TYPE_TRAP) !== 0;
  const isMon = (t & TYPE_MONSTER) !== 0;
  const isNormal = (t & TYPE_NORMAL) !== 0;
  const isRitual = (t & TYPE_RITUAL) !== 0;
  const isFlip = (t & TYPE_FLIP) !== 0;
  const hasSetcode = Array.isArray(c.sc) && c.sc.some((x) => (Number(x) & 0xfff) > 0);
  const listedByCount = Number(metaOpts.listedByCount || 0);
  const setcodeSize = Number(metaOpts.setcodeSize || (hasSetcode ? 4 : 0));

  const lua = readLuaCached(id, ocgScripts);
  if (!lua) return { role: "NOISE", roleScore: 0, suggestedCopies: 0, isNoise: true, isTechOnly: false, ioHints: {} };

  const rawBlocks = lua.split(/Effect\.CreateEffect\s*\(/).slice(1);
  const nonBattleBlocks = rawBlocks.filter((b) => !/EVENT_PRE_DAMAGE_CALCULATE|EVENT_BATTLE_START|EVENT_ATTACK_ANNOUNCE|EVENT_BATTLED|EVENT_BATTLE_DESTROYING/.test(b));
  const activeLua = rawBlocks.length > 0 ? nonBattleBlocks.join("\n") : lua;

  const searchesDeck = (/CATEGORY_SEARCH/.test(lua) || (/CATEGORY_TOHAND/.test(lua) && /\bLOCATION_DECK\b/.test(lua))) && /Duel\.SendtoHand|IsAbleToHand/.test(lua);
  const deckSummon = /CATEGORY_SPECIAL_SUMMON/.test(lua) && /\bLOCATION_DECK\b/.test(lua);
  const extraSummon = /CATEGORY_SPECIAL_SUMMON/.test(lua) && /\bLOCATION_EXTRA\b/.test(lua);
  const deckMill = /CATEGORY_TOGRAVE/.test(activeLua) && /\bLOCATION_DECK\b/.test(activeLua);
  const handOrGySs = /CATEGORY_SPECIAL_SUMMON/.test(lua) && /LOCATION_HAND|LOCATION_GRAVE/.test(lua);
  const inherentSelfSs = /EFFECT_SPSUMMON_PROC/.test(lua);
  const deckSet = (/CATEGORY_SET/.test(lua) || /Duel\.SSet|IsSSetable/.test(lua)) && /\bLOCATION_DECK\b/.test(lua);
  const setsSpellFromDeck = deckSet && (/IsSpell\s*\(|IsSpellTrap\s*\(|TYPE_SPELL/.test(lua));
  const setsSameTurnTrap = deckSet && /EFFECT_TRAP_ACT_IN_SET_TURN/.test(lua);
  const activatableDeckSet = setsSpellFromDeck || setsSameTurnTrap || (deckSet && (inherentSelfSs || handOrGySs));
  const selfPop = /CATEGORY_DESTROY/.test(lua) && /LOCATION_ONFIELD|LOCATION_MZONE|LOCATION_HAND/.test(lua);
  const quickAct = /EFFECT_TYPE_QUICK_O/.test(activeLua);
  const negates = /CATEGORY_NEGATE|CATEGORY_DISABLE/.test(lua);
  const destroys = /CATEGORY_DESTROY|CATEGORY_REMOVE|CATEGORY_TODECK/.test(lua);
  const draws = /CATEGORY_DRAW/.test(lua);
  const setFloater = /POS_FACEDOWN|IsPreviousPosition/.test(lua) && /EVENT_DESTROYED/.test(lua);
  const hasGyTrigger = /LOCATION_GRAVE/.test(lua) && (/EVENT_TO_GRAVE|EVENT_DESTROYED|SetRange\([^)]*LOCATION_GRAVE/.test(lua));
  const extraNs = /EFFECT_EXTRA_SUMMON_COUNT/.test(lua);
  const fusionEnabler = /Fusion\.CreateSummonEff|CATEGORY_FUSION_SUMMON/.test(lua);
  const ritualEnabler = /Ritual\.CreateProc|CATEGORY_RITUAL_SUMMON/.test(lua);
  const usesDiscard = /DiscardHand|REASON_DISCARD|CATEGORY_HANDES/.test(lua);
  const hasListed = /s\.listed_names|s\.listed_series/.test(lua);
  const raceHints = extractRaceTags(lua);

  // Inspect ONLY the self-SS condition body (+ helpers) so unconditional hand SS monsters
  // (e.g. Assault Synchron whose GY trigger mentions TYPE_SYNCHRO) are never falsely flagged.
  const getLuaFnBody = (src, fnName) => {
    const escaped = fnName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`function\\s+s\\.${escaped}\\s*\\([^)]*\\)([\\s\\S]*?)^end\\b`, "m").exec(src);
    return m ? m[1] : "";
  };
  let needsExtraBoardToSs = false;
  if (isMon && !isExtra && nonBattleBlocks.length > 0) {
    for (const blk of nonBattleBlocks) {
      const isSelfSsBlk = /EFFECT_SPSUMMON_PROC/.test(blk)
        || (/SetRange\s*\([^)]*LOCATION_HAND/.test(blk) && /CATEGORY_SPECIAL_SUMMON/.test(blk));
      if (!isSelfSsBlk) continue;
      let condBody = "";
      const namedMatch = /SetCondition\s*\(\s*s\.([A-Za-z0-9_]+)\s*\)/.exec(blk);
      if (namedMatch) {
        condBody = getLuaFnBody(lua, namedMatch[1]);
        const helpers = [...condBody.matchAll(/\bs\.([A-Za-z0-9_]+)\b/g)].map((m) => m[1]);
        for (const h of new Set(helpers)) condBody += "\n" + getLuaFnBody(lua, h);
      } else {
        const inlineMatch = /SetCondition\s*\(\s*function\s*\([^)]*\)([\s\S]*?)\bend\s*\)/.exec(blk);
        if (inlineMatch) condBody = inlineMatch[1];
      }
      if (condBody && (
        /CheckRemoveOverlayCard/.test(condBody)
        || /IsSummonLocation\s*\(\s*LOCATION_EXTRA\s*\)/.test(condBody)
        || (/LOCATION_MZONE/.test(condBody) && /TYPE_XYZ|TYPE_LINK|TYPE_SYNCHRO|TYPE_FUSION/.test(condBody))
      )) {
        needsExtraBoardToSs = true;
        break;
      }
    }
  }
  const isNomi = isMon && !isExtra && /EnableReviveLimit\s*\(/.test(lua);
  const hasNsTrigger = isMon && !isExtra && /EVENT_SUMMON_SUCCESS/.test(lua);
  const hasHandOrGyDeckAccess = isMon && !isExtra && nonBattleBlocks.some((b) =>
    /LOCATION_HAND|EVENT_TO_GRAVE|EVENT_REMOVE|EVENT_TO_HAND/.test(b)
    && (
      /CATEGORY_SEARCH/.test(b)
      || (/CATEGORY_TOHAND/.test(b) && /\bLOCATION_DECK\b/.test(b))
      || (/CATEGORY_SPECIAL_SUMMON/.test(b) && /\bLOCATION_DECK\b/.test(b))
      || ((/CATEGORY_SET/.test(b) || /CATEGORY_TOGRAVE/.test(b)) && /\bLOCATION_DECK\b/.test(b) && activatableDeckSet)
    )
  );
  const hasEmptyBoardMzoneIgnition = isMon && !isExtra && nonBattleBlocks.some((b) =>
    /EFFECT_TYPE_IGNITION/.test(b)
    && /SetRange\s*\([^)]*LOCATION_MZONE/.test(b)
    && /\bLOCATION_DECK\b/.test(b)
    && !/LOCATION_GRAVE/.test(b)
  );
  const isBoardDependentExtender = isMon && !isExtra && needsExtraBoardToSs && !hasNsTrigger && !hasHandOrGyDeckAccess && !hasEmptyBoardMzoneIgnition;

  const ioHints = {
    searchesDeck, deckSummon, extraSummon, deckMill, handOrGySs, inherentSelfSs, deckSet, activatableDeckSet, needsExtraBoardToSs, isBoardDependentExtender, selfPop, quickAct,
    negates, destroys, draws, setFloater, hasGyTrigger, extraNs, fusionEnabler,
    ritualEnabler, usesDiscard, raceHints,
  };

  // Noise Filter (permanently discard useless cards from engine mining!)
  if (isNormal && listedByCount === 0) {
    return { role: "NOISE", roleScore: 0, suggestedCopies: 0, isNoise: true, isTechOnly: false, ioHints };
  }
  if (isRitual && !hasSetcode && listedByCount === 0 && !ritualEnabler) {
    return { role: "NOISE", roleScore: 0, suggestedCopies: 0, isNoise: true, isTechOnly: false, ioHints };
  }
  const banishesFromDeckQuick = /CATEGORY_REMOVE/.test(lua) && /LOCATION_DECK/.test(lua) && /Duel\.Remove/.test(lua);
  const searchesNormalTrapQuick = /IsNormalTrap\s*\(\s*\)/.test(lua) && /LOCATION_DECK/.test(lua);
  const hasRealSpellTrapMechanic = searchesDeck || deckSummon || deckSet || deckMill || banishesFromDeckQuick || searchesNormalTrapQuick || fusionEnabler || ritualEnabler || extraNs || hasGyTrigger;
  if ((isSpell || isTrap) && !hasSetcode && !hasListed && !GENERIC_ENGINE_SEARCHERS.has(low) && !hasRealSpellTrapMechanic) {
    return { role: "NOISE", roleScore: 0, suggestedCopies: 0, isNoise: true, isTechOnly: false, ioHints };
  }
  if (isMon && !isExtra && !searchesDeck && !deckSummon && !deckSet && !deckMill && !handOrGySs && !inherentSelfSs && !selfPop && !quickAct && !negates && !hasGyTrigger && !extraNs && !fusionEnabler && !ritualEnabler) {
    return { role: "NOISE", roleScore: 0, suggestedCopies: 0, isNoise: true, isTechOnly: false, ioHints };
  }
  if (isFlip && !searchesDeck && !deckSummon && !hasSetcode) {
    return { role: "NOISE", roleScore: 0, suggestedCopies: 0, isNoise: true, isTechOnly: false, ioHints };
  }

  // Non-archetypal tangible tech cards (never treated as standalone engines!)
  const isTechOnly = !isExtra && (!hasSetcode || setcodeSize < 3) && !GENERIC_SPELL_TRAP_NOISE.test(low)
    && (GENERIC_ENGINE_SEARCHERS.has(low) || HANDTRAP_NAMES.has(low) || searchesDeck || deckMill || deckSummon || selfPop || extraNs || quickAct);

  if (isExtra) {
    let sc = 25;
    if (searchesDeck || deckSummon) sc += 55;
    if (deckMill) sc += 40;
    if (negates) sc += 32;
    if (destroys && quickAct) sc += 28;
    if (handOrGySs) sc += 18;
    if (t & TYPE_LINK) sc += 10;
    const isLinkOrFusionStarter = ((t & (TYPE_LINK | TYPE_FUSION)) !== 0) && (lv <= 2 || (t & TYPE_FUSION) !== 0) && (searchesDeck || deckSummon || deckMill);
    return { role: isLinkOrFusionStarter ? "ROTA_STARTER" : "EXTENDER_PLAYMAKER", roleScore: sc, suggestedCopies: isLinkOrFusionStarter ? 2 : 1, isNoise: false, isTechOnly: false, ioHints };
  }

  // TRAPS & reactive Continuous Spells without Deck Search => ALWAYS 1x searchable payoff initially!
  if (isTrap) {
    let sc = 36;
    if (negates) sc += 8;
    if (destroys) sc += 5;
    if (setFloater) sc += 6;
    if (searchesDeck || deckSummon) sc += 10;
    return { role: "SEARCHABLE_TRAP_PAYOFF", roleScore: sc, suggestedCopies: 1, isNoise: false, isTechOnly, ioHints };
  }

  // SPELLS: Scope ROTA/Deck-SS/Deck-Banish checks strictly to EFFECT_TYPE_ACTIVATE (or non-GY Ignition)
  // blocks so passive EVENT_DESTROYED floaters (Wailing) stay 1x GY_UTILITY, on-activation Deck-banish
  // Spells (Maliss in Underground, Gold Sarcophagus) become 3x ROTA_STARTER, and self-wipe / total-lock
  // gimmick Spells (Rage with Eyes of Blue) drop to 1x WEAK_FILLER!
  if (isSpell) {
    const actBlocks = nonBattleBlocks.filter((b) => /EFFECT_TYPE_ACTIVATE/.test(b));
    const actLua = actBlocks.join("\n");
    const ignitionBlocks = nonBattleBlocks.filter((b) => /EFFECT_TYPE_IGNITION/.test(b) && !/SetRange\s*\([^)]*LOCATION_GRAVE/.test(b));
    const ignitionLua = ignitionBlocks.join("\n");
    const isSelfWipeOrTotalLockSpell = (
      /LOCATION_HAND\|LOCATION_ONFIELD\|LOCATION_GRAVE/.test(lua) && /POS_FACEDOWN/.test(lua) && /Duel\.Remove/.test(lua)
    ) || (
      /EFFECT_CANNOT_SUMMON/.test(lua) && /EFFECT_CANNOT_SPECIAL_SUMMON/.test(lua) && /return\s+not\s+c:IsCode\s*\(/.test(lua)
    );
    if (isSelfWipeOrTotalLockSpell) {
      return { role: "WEAK_FILLER", roleScore: 14, suggestedCopies: 1, isNoise: false, isTechOnly: false, ioHints };
    }
    const actSearchesDeck = (/CATEGORY_SEARCH/.test(actLua) || (/CATEGORY_TOHAND/.test(actLua) && /\bLOCATION_DECK\b/.test(lua))) && /Duel\.SendtoHand|IsAbleToHand/.test(lua);
    const isGyAttachQp = (t & 0x10000) !== 0 && /LOCATION_GRAVE/.test(lua)
      && !/SetOperationInfo\s*\([^)]*CATEGORY_SPECIAL_SUMMON[^)]*\bLOCATION_DECK\b/.test(lua);
    const actDeckSummon = /CATEGORY_SPECIAL_SUMMON/.test(actLua) && /\bLOCATION_DECK\b/.test(lua) && !isGyAttachQp;
    const actDeckBanish = /CATEGORY_REMOVE/.test(actLua) && /\bLOCATION_DECK\b/.test(lua) && /Duel\.Remove/.test(lua);
    const ignDeckAccess = (/CATEGORY_SEARCH|CATEGORY_SPECIAL_SUMMON|CATEGORY_REMOVE/.test(ignitionLua) || /CATEGORY_TOHAND/.test(ignitionLua)) && /\bLOCATION_DECK\b/.test(lua);
    if (actSearchesDeck || actDeckSummon || actDeckBanish) {
      let sc = 122 + (actDeckSummon ? 12 : 0) + (actDeckBanish ? 10 : 0) + (setFloater ? 16 : 0) + (draws ? 8 : 0);
      return { role: "ROTA_STARTER", roleScore: sc, suggestedCopies: 3, isNoise: false, isTechOnly, ioHints };
    }
    if (ignDeckAccess || fusionEnabler || ritualEnabler || deckMill || extraNs) {
      return { role: "EXTENDER_PLAYMAKER", roleScore: 76 + (ignDeckAccess ? 12 : 0) + (deckMill ? 10 : 0) + (extraNs ? 12 : 0), suggestedCopies: 2, isNoise: false, isTechOnly, ioHints };
    }
    if (handOrGySs || draws || negates || setFloater) {
      return { role: "GY_UTILITY", roleScore: 52 + (setFloater ? 8 : 0), suggestedCopies: 1, isNoise: false, isTechOnly, ioHints };
    }
    return { role: "SEARCHABLE_TRAP_PAYOFF", roleScore: 34 + (setFloater ? 6 : 0), suggestedCopies: 1, isNoise: false, isTechOnly, ioHints };
  }

  // MONSTERS: Starter / Deck-SS / Searcher => 3x! Extender => 2-3x! GY Utility => 1-2x! High-Lv Brick => 1x!
  // Target-reactive-only monsters (e.g. Priestess with Eyes of Blue, Maiden with Eyes of Blue) require being targeted
  // to access the Deck — never classify them as 3x ROTA_STARTER!
  // Truncate each block at RegisterEffect so helper functions appended to the last block never bleed across effects.
  const effectHeaders = nonBattleBlocks.map((b) => {
    const ri = b.indexOf("RegisterEffect");
    return ri >= 0 ? b.slice(0, ri) : b;
  });
  const isTargetReactiveOnly = /EVENT_BECOME_TARGET/.test(lua)
    && !effectHeaders.some((hdr) => !/EVENT_BECOME_TARGET/.test(hdr)
      && /CATEGORY_SEARCH|CATEGORY_TOHAND|CATEGORY_SPECIAL_SUMMON|CATEGORY_SET/.test(hdr)
      && (/LOCATION_DECK/.test(hdr) || /CATEGORY_SEARCH/.test(hdr)));
  if (isTargetReactiveOnly) {
    return { role: "GY_UTILITY", roleScore: 46, suggestedCopies: 1, isNoise: false, isTechOnly, ioHints };
  }
  // Board-dependent extenders (e.g. Star Ryzeal detaching overlay, Node Ryzeal needing Xyz, Wizard @Ignister needing ED Cyberse)
  // with no empty-board starter effect cap at 1x EXTENDER_PLAYMAKER — never 3x ROTA_STARTER!
  if (isBoardDependentExtender) {
    const sc = (searchesDeck || deckSummon || activatableDeckSet) ? 84 : 72;
    return { role: "EXTENDER_PLAYMAKER", roleScore: sc, suggestedCopies: 1, isNoise: false, isTechOnly, ioHints };
  }
  const hasNonBattleCoreAction = searchesDeck || deckSummon || activatableDeckSet || deckMill || selfPop;
  if (isNomi && !hasHandOrGyDeckAccess && !hasNonBattleCoreAction) {
    const sc = (hasGyTrigger || negates || destroys) ? 56 : 48;
    return { role: "GY_UTILITY", roleScore: sc, suggestedCopies: 1, isNoise: false, isTechOnly, ioHints };
  }
  // Proactive hand starters (inherent EFFECT_SPSUMMON_PROC, Ignition self-SS from hand, or hand Deck-search/SS)
  // bypass high-level brick caps (e.g., Kamura, Diabellstar, Bystial Lubellion) while reactive triggers stay 1x (e.g., Abominable).
  const nomiCap = isNomi && !hasHandOrGyDeckAccess;
  const proactiveHandStarter = /SetRange\s*\([^)]*LOCATION_HAND/.test(lua)
    && (searchesDeck || deckSummon || activatableDeckSet || inherentSelfSs
      || (/EFFECT_TYPE_IGNITION/.test(lua) && /CATEGORY_SPECIAL_SUMMON/.test(lua)));
  if (searchesDeck || deckSummon || activatableDeckSet || extraNs) {
    let sc = 108 + (searchesDeck ? 14 : 0) + (deckSummon ? 16 : 0) + (activatableDeckSet ? 14 : 0) + (extraNs ? 12 : 0) + (quickAct ? 8 : 0) + (selfPop ? 10 : 0);
    if (lv >= 1 && lv <= 4) sc += 10;
    if (lv >= 7 && !proactiveHandStarter) sc -= 12;
    const copies = nomiCap ? 1 : ((lv <= 6 || proactiveHandStarter) ? 3 : (lv === 7 ? 2 : 1));
    return { role: "ROTA_STARTER", roleScore: sc, suggestedCopies: copies, isNoise: false, isTechOnly, ioHints };
  }
  if (handOrGySs || inherentSelfSs || selfPop || deckMill || fusionEnabler || ritualEnabler) {
    let sc = 78 + (handOrGySs ? 10 : 0) + (inherentSelfSs ? 10 : 0) + (selfPop ? 12 : 0) + (deckMill ? 12 : 0) + (quickAct ? 10 : 0) + (hasGyTrigger ? 8 : 0);
    if (lv >= 1 && lv <= 4) sc += 8;
    if (lv >= 8 && !proactiveHandStarter) sc -= 18;
    const copies = nomiCap ? 1 : ((lv <= 6 || proactiveHandStarter) ? (quickAct || selfPop || proactiveHandStarter ? 3 : 2) : 1);
    return { role: "EXTENDER_PLAYMAKER", roleScore: sc, suggestedCopies: copies, isNoise: false, isTechOnly, ioHints };
  }
  // Slow/trap-only Deck-Setters (cannot activate what they set this turn) -> 1x GY_UTILITY (2x only if quick/GY trigger)!
  if (deckSet && !activatableDeckSet) {
    const isReactive = quickAct || hasGyTrigger;
    return { role: isReactive ? "EXTENDER_PLAYMAKER" : "GY_UTILITY", roleScore: isReactive ? 66 : 48, suggestedCopies: isReactive ? 2 : 1, isNoise: false, isTechOnly, ioHints };
  }
  if (hasGyTrigger || negates || destroys) {
    const sc = 48 + (quickAct ? 10 : 0) + (lv <= 4 ? 6 : -6);
    return { role: "GY_UTILITY", roleScore: sc, suggestedCopies: lv <= 6 ? 2 : 1, isNoise: false, isTechOnly, ioHints };
  }
  return { role: "WEAK_FILLER", roleScore: 12, suggestedCopies: 1, isNoise: false, isTechOnly, ioHints };
}

function extractAttrTags(text) {
  const out = [];
  for (const [k, v] of Object.entries(LUA_ATTR_NAME_TO_TAG)) {
    if (text.includes(k)) out.push(v);
  }
  return out;
}

/**
 * Pure general Lua Producer -> Consumer Mechanic Extractor (zero per-card hardcoding!).
 * Extracts exact filters, zone-moves, reasons, triggers, & Extra Deck material hubs.
 */
export function extractCardMechanics(id, ocgCards, ocgScripts) {
  const c = ocgCards?.[String(id)];
  if (!c || !c.n) return null;
  const t = Number(c.t || 0);
  const lv = Number(c.lv || 0) & 0xff;
  const atk = Number(c.ak ?? c.atk ?? -1);
  const def = Number(c.df ?? c.def ?? -1);
  const isMon = (t & TYPE_MONSTER) !== 0;
  const isSpell = (t & TYPE_SPELL) !== 0;
  const isTrap = (t & TYPE_TRAP) !== 0;
  const isExtra = (t & TYPE_EXTRA_MASK) !== 0;
  const isNormal = isMon && (t & TYPE_NORMAL) !== 0;
  const isNormalTrap = isTrap && ((t & 0x60000) === 0); // not Continuous(0x20000) and not Counter(0x100000)
  const isQuickPlay = isSpell && (t & TYPE_QUICKPLAY) !== 0;
  const isPendulum = (t & TYPE_PENDULUM) !== 0;
  const isLink = (t & TYPE_LINK) !== 0;
  const isTuner = (t & TYPE_TUNER) !== 0;
  const race = isMon ? (RACE_CODE_TO_TAG[String(c.ra || "0")] || "") : "";
  const attr = isMon ? (ATTR_CODE_TO_TAG[Number(c.at || 0)] || "") : "";
  const lua = readLuaCached(id, ocgScripts);
  if (!lua) return null;

  const raceHints = extractRaceTags(lua);
  const attrHints = extractAttrTags(lua);
  const searchesDeck = (/CATEGORY_SEARCH/.test(lua) || (/CATEGORY_TOHAND/.test(lua) && /LOCATION_DECK/.test(lua))) && /Duel\.SendtoHand|IsAbleToHand/.test(lua);
  const deckSs = /CATEGORY_SPECIAL_SUMMON/.test(lua) && /LOCATION_DECK/.test(lua);
  const deckMill = /CATEGORY_TOGRAVE/.test(lua) && /LOCATION_DECK/.test(lua);
  const queriesLv2 = /IsLevel\s*\(\s*2\s*\)|IsRank\s*\(\s*2\s*\)|IsLink\s*\(\s*2\s*\)|IsLevelOrRank\s*\(\s*2\s*\)|IsLevelBelow\s*\(\s*2\s*\)/.test(lua);
  const queriesNormalMon = /IsType\s*\(\s*TYPE_NORMAL\s*\)/.test(lua);
  const searchesNormalTrap = /IsNormalTrap\s*\(\s*\)/.test(lua) && /LOCATION_DECK/.test(lua) && /Duel\.SSet|Duel\.SendtoHand|IsSSetable/.test(lua);
  const defMatch = /IsDefenseBelow\s*\(\s*(\d+)\s*\)/.exec(lua);
  const atkMatch = /IsAttackBelow\s*\(\s*(\d+)\s*\)/.exec(lua);
  const searchesDefMax = (searchesDeck && defMatch) ? Number(defMatch[1]) : 0;
  const searchesAtkMax = (searchesDeck && atkMatch) ? Number(atkMatch[1]) : 0;
  const searchesAtkCompare = searchesDeck && /IsAttackAbove\s*\(\s*0\s*\)/.test(lua) && /GetAttack/.test(lua);
  const banishesFromDeck = /CATEGORY_REMOVE/.test(lua) && /LOCATION_DECK/.test(lua) && /Duel\.Remove/.test(lua) && !/Duel\.IsExistingMatchingCard.*LOCATION_GRAVE/.test(lua.slice(0, 400));
  const banishesFromExtraRaces = (/LOCATION_EXTRA/.test(lua) && /Remove|IsAbleToRemove/.test(lua)) ? raceHints : [];
  const discardsForEffect = (/Duel\.DiscardHand/.test(lua) && /REASON_EFFECT/.test(lua)) || (/CATEGORY_HANDES/.test(lua) && /REASON_EFFECT/.test(lua));
  const destroysOwnCard = /CATEGORY_DESTROY/.test(lua) && /LOCATION_ONFIELD|LOCATION_MZONE|LOCATION_HAND/.test(lua);
  const playsQpFromHandBothTurns = /EFFECT_QP_ACT_IN_NTPHAND/.test(lua);
  const triggersOnDiscardByEffect = (/EVENT_TO_GRAVE|EVENT_DISCARD/.test(lua) && /REASON_EFFECT/.test(lua) && (/REASON_DISCARD|IsPreviousLocation\s*\([^)]*LOCATION_HAND/.test(lua)))
    || (/EVENT_TO_GRAVE/.test(lua) && /EFFECT_TYPE_SINGLE/.test(lua) && /EFFECT_TYPE_TRIGGER_O|EFFECT_TYPE_TRIGGER_F/.test(lua) && !/IsPreviousLocation\s*\([^)]*LOCATION_ONFIELD|IsPreviousLocation\s*\([^)]*LOCATION_MZONE/.test(lua) && !isMon);
  const triggersOnBanished = /EVENT_REMOVE/.test(lua);
  const triggersOnBanishedFromExtra = /EVENT_REMOVE/.test(lua) && /LOCATION_EXTRA/.test(lua);
  const triggersOnFieldToGy = /EVENT_TO_GRAVE/.test(lua) && /IsPreviousLocation\s*\([^)]*LOCATION_ONFIELD|IsPreviousLocation\s*\([^)]*LOCATION_MZONE/.test(lua);
  const triggersOnSpellActivation = (/EVENT_CHAINING|EVENT_CHAIN_SOLVED/.test(lua)) && (/IsActiveType\s*\([^)]*TYPE_SPELL|IsSpellTrap|IsHasType\s*\([^)]*EFFECT_TYPE_ACTIVATE/.test(lua));
  const triggersOnSelfDestroyed = /EVENT_DESTROYED/.test(lua);
  const extraNs = /EFFECT_EXTRA_SUMMON_COUNT/.test(lua);

  // Generic Extra-Deck Material Hubs (e.g. Rusty Bardiche: "2+ DARK", Artemis: "1 Lv<=4 Spellcaster", Gigantic Spright: "Lv2")
  const edMatHubs = [];
  if (isExtra) {
    const procHead = lua.slice(0, 1400);
    if (/Link\.AddProcedure/.test(procHead) && /ATTRIBUTE_DARK/.test(procHead)) edMatHubs.push("attr:dark");
    if (/Link\.AddProcedure/.test(procHead) && /ATTRIBUTE_LIGHT/.test(procHead)) edMatHubs.push("attr:light");
    if (/Link\.AddProcedure/.test(procHead) && /RACE_FIEND/.test(procHead)) edMatHubs.push("race:fiend");
    if (/Link\.AddProcedure/.test(procHead) && /RACE_SPELLCASTER/.test(procHead)) edMatHubs.push("race:spellcaster");
    if (/Link\.AddProcedure/.test(procHead) && /RACE_CYBERSE/.test(procHead)) edMatHubs.push("race:cyberse");
    if (isLink && lv === 1 && /RACE_SPELLCASTER/.test(procHead) && /IsLevelBelow\s*\(\s*4/.test(procHead)) edMatHubs.push("link1:spellcaster:lv<=4");
    if (isLink && lv === 1 && /IsAttackBelow\s*\(\s*1000/.test(procHead)) edMatHubs.push("link1:atk<=1000");
    if (isLink && lv === 1 && /RACE_CYBERSE/.test(procHead)) edMatHubs.push("link1:cyberse");
    if ((t & TYPE_XYZ) && lv === 2) edMatHubs.push("lv:2");
    if ((t & TYPE_XYZ) && lv === 4 && /RACE_BEASTWARRIOR/.test(procHead)) edMatHubs.push("race:beast-warrior");
  }

  return {
    id: Number(id), name: c.n, race, attr, level: lv, atk, def,
    isMon, isSpell, isTrap, isExtra, isNormal, isNormalTrap, isQuickPlay, isPendulum, isLink, isTuner,
    // Producers
    searchesDeck,
    searchesRaces: searchesDeck ? raceHints : [],
    searchesAttrs: searchesDeck ? attrHints : [],
    searchesLevels: (searchesDeck && queriesLv2) ? [2] : [],
    searchesNormalMon: searchesDeck && queriesNormalMon,
    searchesNormalTrap,
    searchesDefMax,
    searchesAtkMax,
    searchesAtkCompare,
    deckSs,
    deckSsRaces: deckSs ? raceHints : [],
    deckSsAttrs: deckSs ? attrHints : [],
    deckSsLevels: (deckSs && queriesLv2) ? [2] : [],
    banishesFromDeck,
    banishesFromExtraRaces,
    discardsForEffect,
    destroysOwnCard,
    millsRaces: deckMill ? raceHints : [],
    millsAttrs: deckMill ? attrHints : [],
    extraNsRaces: extraNs ? raceHints : [],
    playsQpFromHandBothTurns,
    edMatHubs,
    // Consumers / Triggers
    triggersOnDiscardByEffect,
    triggersOnBanished,
    triggersOnBanishedFromExtra,
    triggersOnFieldToGy,
    triggersOnSpellActivation,
    triggersOnSelfDestroyed,
    queriesLv2,
    queriesNormalMon,
  };
}

export function extractEngineIoSignature(mainItems, extraItems, ocgCards, ocgScripts) {
  const races = new Set();
  const attrs = new Set();
  const levels = new Set();
  const locksRace = new Set();
  const locksAttr = new Set();
  const locksExtraType = new Set();
  const extraNsRaces = new Set();
  const canMillGenericRaces = new Set();
  const canSearchGenericRaces = new Set();
  const canSearchAttrs = new Set();
  const deckSsRaces = new Set();
  const edMatHubs = new Set();
  let canPopOwnCard = false;
  let hasFusionEnabler = false;
  let hasRitualEnabler = false;
  let hasTuner = false;
  let usesDiscard = false;
  let discardsForEffect = false;
  let triggersOnDiscardByEffect = false;
  let triggersOnBanished = false;
  let triggersOnSpellActivation = false;
  let playsQpFromHandBothTurns = false;
  let queriesLv2 = false;
  let queriesNormalMon = false;
  let setsNormalTrapFromDeck = false;
  let usesGy = false;
  let hasStandaloneDisrupt = false;
  let starterCount = 0;
  let brickCount = 0;
  let qpSpellCount = 0;
  let needsNs = true;

  let mainCount = 0;
  for (const it of mainItems || []) {
    const c = ocgCards?.[String(it.id)];
    if (!c) continue;
    const cnt = it.count || 1;
    mainCount += cnt;
    const t = Number(c.t || 0);
    const lv = Number(c.lv || 0) & 0xff;
    if (t & TYPE_MONSTER) {
      const rTag = RACE_CODE_TO_TAG[String(c.ra || "0")];
      if (rTag) races.add(rTag);
      const aTag = ATTR_CODE_TO_TAG[Number(c.at || 0)];
      if (aTag) attrs.add(aTag);
      if (lv > 0) levels.add(lv);
      if (t & TYPE_TUNER) hasTuner = true;
    }
    if ((t & TYPE_SPELL) && (t & TYPE_QUICKPLAY)) qpSpellCount += cnt;
    const roleInfo = classifyCardRole(it.id, ocgCards, ocgScripts);
    const mech = extractCardMechanics(it.id, ocgCards, ocgScripts);
    if (roleInfo.role === "ROTA_STARTER") starterCount += cnt;
    if ((t & TYPE_MONSTER) && lv >= 7 && !roleInfo.ioHints.handOrGySs) brickCount += cnt;
    if (roleInfo.ioHints.handOrGySs || ((t & TYPE_SPELL) && roleInfo.role === "ROTA_STARTER")) needsNs = false;
    if (roleInfo.ioHints.selfPop) canPopOwnCard = true;
    if (roleInfo.ioHints.fusionEnabler) hasFusionEnabler = true;
    if (roleInfo.ioHints.ritualEnabler) hasRitualEnabler = true;
    if (roleInfo.ioHints.usesDiscard) usesDiscard = true;
    if (roleInfo.ioHints.hasGyTrigger) usesGy = true;
    if (roleInfo.ioHints.negates || (roleInfo.ioHints.quickAct && roleInfo.ioHints.destroys)) hasStandaloneDisrupt = true;
    if (mech) {
      for (const r of mech.extraNsRaces) extraNsRaces.add(r);
      for (const r of mech.millsRaces) canMillGenericRaces.add(r);
      for (const r of mech.searchesRaces) canSearchGenericRaces.add(r);
      for (const a of mech.searchesAttrs) canSearchAttrs.add(a);
      for (const r of mech.deckSsRaces) deckSsRaces.add(r);
      if (mech.discardsForEffect) discardsForEffect = true;
      if (mech.triggersOnDiscardByEffect) triggersOnDiscardByEffect = true;
      if (mech.triggersOnBanished) triggersOnBanished = true;
      if (mech.triggersOnSpellActivation) triggersOnSpellActivation = true;
      if (mech.playsQpFromHandBothTurns) playsQpFromHandBothTurns = true;
      if (mech.queriesLv2) queriesLv2 = true;
      if (mech.queriesNormalMon) queriesNormalMon = true;
      if (mech.searchesNormalTrap) setsNormalTrapFromDeck = true;
    }

    const lua = readLuaCached(it.id, ocgScripts);
    if (/EFFECT_CANNOT_SPECIAL_SUMMON/.test(lua)) {
      if (/IsRace\([^)]*RACE_FIEND/i.test(lua)) locksRace.add("fiend");
      if (/IsRace\([^)]*RACE_SPELLCASTER/i.test(lua)) locksRace.add("spellcaster");
      if (/IsRace\([^)]*RACE_DRAGON/i.test(lua)) locksRace.add("dragon");
      if (/IsRace\([^)]*RACE_CYBERSE/i.test(lua)) locksRace.add("cyberse");
      if (/IsAttribute\([^)]*ATTRIBUTE_DARK/i.test(lua)) locksAttr.add("dark");
      if (/IsAttribute\([^)]*ATTRIBUTE_LIGHT/i.test(lua)) locksAttr.add("light");
      if (/IsType\([^)]*TYPE_FUSION/i.test(lua) && /LOCATION_EXTRA/i.test(lua)) locksExtraType.add("fusion");
      if (/IsType\([^)]*TYPE_SYNCHRO/i.test(lua) && /LOCATION_EXTRA/i.test(lua)) locksExtraType.add("synchro");
      if (/IsType\([^)]*TYPE_XYZ/i.test(lua) && /LOCATION_EXTRA/i.test(lua)) locksExtraType.add("xyz");
      if (/IsType\([^)]*TYPE_LINK/i.test(lua) && /LOCATION_EXTRA/i.test(lua)) locksExtraType.add("link");
    }
  }

  let extraCount = 0;
  for (const it of extraItems || []) {
    extraCount += (it.count || 1);
    const roleInfo = classifyCardRole(it.id, ocgCards, ocgScripts);
    const mech = extractCardMechanics(it.id, ocgCards, ocgScripts);
    if (roleInfo.ioHints.negates || (roleInfo.ioHints.quickAct && roleInfo.ioHints.destroys)) hasStandaloneDisrupt = true;
    if (roleInfo.ioHints.selfPop) canPopOwnCard = true;
    if (roleInfo.ioHints.fusionEnabler) hasFusionEnabler = true;
    if (roleInfo.ioHints.hasGyTrigger) usesGy = true;
    if (mech) {
      for (const r of mech.millsRaces) canMillGenericRaces.add(r);
      for (const r of mech.searchesRaces) canSearchGenericRaces.add(r);
      for (const a of mech.searchesAttrs) canSearchAttrs.add(a);
      for (const r of mech.deckSsRaces) deckSsRaces.add(r);
      for (const h of mech.edMatHubs) edMatHubs.add(h);
      if (mech.queriesLv2) queriesLv2 = true;
      if (mech.queriesNormalMon) queriesNormalMon = true;
    }
  }

  const quickPlayRatio = mainCount > 0 ? +(qpSpellCount / mainCount).toFixed(2) : 0;
  const starterDensity = mainCount > 0 ? (starterCount / mainCount) : 0;
  let engineQuality = 18
    + Math.round(starterDensity * 42)
    + (hasStandaloneDisrupt ? 18 : 0)
    + (canMillGenericRaces.size > 0 ? 18 : 0)
    + (canSearchGenericRaces.size > 0 ? 12 : 0)
    + (extraNsRaces.size > 0 ? 14 : 0)
    + (canPopOwnCard ? 10 : 0)
    + (usesGy ? 6 : 0)
    + (hasFusionEnabler || hasRitualEnabler ? 6 : 0)
    + (!needsNs ? 10 : 0)
    + (playsQpFromHandBothTurns ? 10 : 0)
    + (queriesLv2 || queriesNormalMon ? 8 : 0)
    - (brickCount * 6)
    - Math.max(0, mainCount - 8) * 3;
  engineQuality = Math.max(0, Math.min(100, engineQuality));

  return {
    races: [...races],
    attrs: [...attrs],
    levels: [...levels].sort((a, b) => a - b),
    needsNs,
    extraNsRaces: [...extraNsRaces],
    locksRace: [...locksRace],
    locksAttr: [...locksAttr],
    locksExtraType: [...locksExtraType],
    canPopOwnCard,
    canMillGenericRaces: [...canMillGenericRaces],
    canSearchGenericRaces: [...canSearchGenericRaces],
    canSearchAttrs: [...canSearchAttrs],
    deckSsRaces: [...deckSsRaces],
    edMatHubs: [...edMatHubs],
    hasFusionEnabler,
    hasRitualEnabler,
    hasTuner,
    usesDiscard,
    discardsForEffect,
    triggersOnDiscardByEffect,
    triggersOnBanished,
    triggersOnSpellActivation,
    playsQpFromHandBothTurns,
    quickPlayRatio,
    queriesLv2,
    queriesNormalMon,
    setsNormalTrapFromDeck,
    usesGy,
    hasStandaloneDisrupt,
    starterCount,
    brickCount,
    mainCount,
    extraCount,
    engineQuality,
  };
}

// Curated modern Dec 2026 Master Duel Meta Seed Index (human engines to accelerate initial sweep!)
const META_SEED_ENGINES = [
  {
    id: "fiendsmith",
    label: "Fiendsmith",
    tags: ["fiend", "light", "gy", "link", "xyz", "discard", "destroy", "mill"],
    main: [
      { name: "Fiendsmith Engraver", count: 2 },
      { name: "Fiendsmith's Sanct", count: 1 },
      { name: "Lacrima the Crimson Tears", count: 1 },
    ],
    extra: [
      { name: "Fiendsmith's Requiem", count: 1 },
      { name: "Fiendsmith's Sequence", count: 1 },
      { name: "Fiendsmith's Lacrima", count: 1 },
      { name: "Aerial Eater", count: 1 },
      { name: "Moon of the Closed Heaven", count: 1 },
      { name: "D/D/D Wave High King Caesar", count: 1 },
    ],
    protectedExtra: ["Fiendsmith's Requiem", "Fiendsmith's Sequence", "Moon of the Closed Heaven"],
  },
  {
    id: "yubel",
    label: "Yubel",
    tags: ["fiend", "dark", "destroy", "fusion", "gy", "link"],
    main: [
      { name: "Nightmare Throne", count: 3 },
      { name: "Spirit of Yubel", count: 2 },
      { name: "Samsara D Lotus", count: 2 },
      { name: "Gruesome Grave Squirmer", count: 1 },
      { name: "Nightmare Pain", count: 1 },
    ],
    extra: [{ name: "Phantom of Yubel", count: 1 }],
    protectedExtra: ["Phantom of Yubel"],
  },
  {
    id: "sacred-beast",
    label: "Sacred Beast (Beckoning)",
    tags: ["fiend", "dark", "spell", "body", "gy", "extra-ns", "link"],
    main: [
      { name: "Dark Beckoning Beast", count: 3 },
      { name: "Opening of the Spirit Gates", count: 2 },
      { name: "Chaos Summoning Beast", count: 1 },
    ],
    extra: [{ name: "Salamangreat Almiraj", count: 1 }],
    protectedExtra: [],
  },
  {
    id: "tour-guide-ba",
    label: "Tour Guide / Cherubini",
    tags: ["fiend", "dark", "mill", "link", "gy", "lv3"],
    main: [
      { name: "Tour Guide From the Underworld", count: 2 },
      { name: "Fiendish Rhino Warrior", count: 1 },
      { name: "Sangan", count: 1 },
    ],
    extra: [{ name: "Cherubini, Ebon Angel of the Burning Abyss", count: 1 }],
    protectedExtra: ["Cherubini, Ebon Angel of the Burning Abyss"],
  },
  {
    id: "azamina-diabellstar",
    label: "Azamina / Diabellstar",
    tags: ["spell", "spellcaster", "dark", "illusion", "fusion", "gy", "discard", "omni"],
    main: [
      { name: "Diabellstar the Black Witch", count: 2 },
      { name: "WANTED: Seeker of Sinful Spoils", count: 1 },
      { name: "Deception of the Sinful Spoils", count: 2 },
      { name: "The Hallowed Azamina", count: 1 },
    ],
    extra: [
      { name: "Azamina Ilia Silvia", count: 1 },
      { name: "Azamina Mu Rcielago", count: 1 },
      { name: "Selene, Queen of the Master Magicians", count: 1 },
    ],
    protectedExtra: ["Azamina Mu Rcielago"],
  },
  {
    id: "white-forest",
    label: "White Forest",
    tags: ["spellcaster", "light", "spell", "synchro", "gy", "discard"],
    main: [
      { name: "Astellar of the White Forest", count: 3 },
      { name: "Elzette of the White Forest", count: 2 },
      { name: "Tales of the White Forest", count: 2 },
      { name: "Silvy of the White Forest", count: 1 },
    ],
    extra: [{ name: "Rciela, Sinister Soul of the White Forest", count: 1 }],
    protectedExtra: [],
  },
  {
    id: "dm-souls-bridge",
    label: "DM Destruction / Souls",
    tags: ["spellcaster", "spell", "dark", "fusion", "gy", "discard", "ritual"],
    main: [
      { name: "Magicians' Souls", count: 3 },
      { name: "Illusion of Chaos", count: 2 },
      { name: "Dark Magician, the Pharaoh's Servant", count: 1 },
      { name: "The Gaze of Timaeus", count: 1 },
    ],
    extra: [
      { name: "Dark Magician of Destruction", count: 1 },
      { name: "Red-Eyes Dark Dragoon", count: 1 },
      { name: "Selene, Queen of the Master Magicians", count: 1 },
      { name: "Artemis, the Magistus Moon Maiden", count: 1 },
    ],
    protectedExtra: ["Dark Magician of Destruction", "Artemis, the Magistus Moon Maiden"],
  },
  {
    id: "chaos-ritual",
    label: "Light & Darkness Chaos Ritual",
    tags: ["ritual", "light", "dark", "gy", "discard", "fiend", "spellcaster", "warrior"],
    main: [
      { name: "Skull Archfiend of Chaos", count: 2 },
      { name: "Black Luster Soldier - Soldier of Light and Darkness", count: 1 },
      { name: "Mind Shuffle", count: 2 },
      { name: "Light and Darkness Ritual", count: 1 },
      { name: "Preparation of Rites", count: 2 },
    ],
    extra: [],
  },
  {
    id: "mitsurugi",
    label: "Mitsurugi",
    tags: ["ritual", "reptile", "dark", "gy", "destroy"],
    main: [
      { name: "Mitsurugi Ritual", count: 2 },
      { name: "Mitsurugi no Mikoto, Saji", count: 2 },
      { name: "Ame no Habakiri no Mitsurugi", count: 2 },
      { name: "Ame no Murakumo no Mitsurugi", count: 1 },
    ],
    extra: [],
  },
  {
    id: "dracotail",
    label: "Dracotail",
    tags: ["fusion", "dragon", "spellcaster", "gy"],
    main: [
      { name: "Dracotail Mululu", count: 2 },
      { name: "Dracotail Faimena", count: 2 },
      { name: "Rahu Dracotail", count: 2 },
      { name: "Dracotail Flame", count: 1 },
    ],
    extra: [{ name: "Dracotail Arthalion", count: 1 }],
  },
  {
    id: "yummy",
    label: "Yummy",
    tags: ["synchro", "link", "beast", "light", "body"],
    main: [
      { name: "Cupsy☆Yummy", count: 3 },
      { name: "Lollipo☆Yummy", count: 2 },
      { name: "Cooky☆Yummy", count: 1 },
      { name: "Yummy☆Surprise", count: 1 },
    ],
    extra: [{ name: "Yummy★Snatchy", count: 1 }, { name: "Cooky★Yummy Way", count: 1 }],
  },
  {
    id: "memento",
    label: "Memento",
    tags: ["destroy", "gy", "fusion", "dark"],
    main: [
      { name: "Mementotlan Angwitch", count: 3 },
      { name: "Mementotlan Bone Party", count: 2 },
      { name: "Mementotlan Tatsunootoshigo", count: 1 },
    ],
    extra: [{ name: "Mementotlan Twin Dragon", count: 1 }],
  },
  {
    id: "chimera",
    label: "Chimera / Illusion",
    tags: ["fiend", "illusion", "beast", "fusion", "gy"],
    main: [
      { name: "Gazelle the King of Mythical Claws", count: 3 },
      { name: "Big-Winged Berfomet", count: 2 },
      { name: "Chimera Fusion", count: 2 },
    ],
    extra: [{ name: "Chimera the King of Phantom Beasts", count: 1 }],
  },
  {
    id: "live-twin",
    label: "Live☆Twin",
    tags: ["fiend", "light", "dark", "link", "body"],
    main: [
      { name: "Live☆Twin Ki-sikil", count: 3 },
      { name: "Live☆Twin Lil-la", count: 2 },
      { name: "Secret Password", count: 2 },
    ],
    extra: [{ name: "Evil★Twin Ki-sikil", count: 1 }, { name: "Evil★Twin Lil-la", count: 1 }],
  },
  {
    id: "centur-ion",
    label: "Centur-Ion",
    tags: ["synchro", "spell", "body"],
    main: [
      { name: "Stand Up Centur-Ion!", count: 3 },
      { name: "Centur-Ion Primera", count: 2 },
      { name: "Centur-Ion Trudea", count: 2 },
    ],
    extra: [{ name: "Centur-Ion Auxila", count: 1 }],
  },
  {
    id: "primite",
    label: "Primite",
    tags: ["spell", "dragon", "omni"],
    main: [
      { name: "Primite Lordly Lode", count: 3 },
      { name: "Primite Dragon Ether Beryl", count: 3 },
      { name: "Primite Drillbeam", count: 1 },
    ],
    extra: [],
  },
  {
    id: "ryzeal",
    label: "Ryzeal",
    tags: ["xyz", "rank4", "body", "destroy"],
    main: [
      { name: "Ext Ryzeal", count: 3 },
      { name: "Ice Ryzeal", count: 2 },
      { name: "Sword Ryzeal", count: 2 },
    ],
    extra: [{ name: "Ryzeal Detonator", count: 1 }, { name: "Ryzeal Duo Drive", count: 1 }],
  },
  {
    id: "maliss",
    label: "Maliss",
    tags: ["cyberse", "dark", "link", "banish"],
    main: [
      { name: "Maliss <P> Dormouse", count: 2 },
      { name: "Maliss <P> White Rabbit", count: 2 },
      { name: "Maliss <P> Chessy Cat", count: 1 },
      { name: "Maliss in Underground", count: 2 },
    ],
    extra: [{ name: "Maliss <Q> Red Ransom", count: 1 }],
  },
  {
    id: "spright",
    label: "Spright",
    tags: ["thunder", "dark", "fire", "lv2", "xyz", "link", "body"],
    main: [
      { name: "Spright Blue", count: 3 },
      { name: "Spright Jet", count: 2 },
      { name: "Spright Starter", count: 3 },
      { name: "Spright Carrot", count: 1 },
    ],
    extra: [
      { name: "Gigantic Spright", count: 1 },
      { name: "Spright Elf", count: 1 },
    ],
    protectedExtra: ["Gigantic Spright", "Spright Elf"],
  },
  {
    id: "zoodiac",
    label: "Zoodiac",
    tags: ["beast-warrior", "earth", "xyz", "destroy"],
    main: [
      { name: "Zoodiac Thoroughblade", count: 3 },
      { name: "Zoodiac Ratpier", count: 1 },
      { name: "Zoodiac Whiptail", count: 2 },
      { name: "Fire Formation - Tenki", count: 3 },
    ],
    extra: [
      { name: "Zoodiac Broadbull", count: 1 },
      { name: "Zoodiac Drident", count: 1 },
      { name: "Zoodiac Boarbow", count: 1 },
      { name: "Zoodiac Chakanine", count: 1 },
    ],
    protectedExtra: ["Zoodiac Broadbull"],
  },
  {
    id: "ignister-cyberse",
    label: "@Ignister (Backup/Wizard)",
    tags: ["cyberse", "dark", "link", "synchro", "body"],
    main: [
      { name: "Backup @Ignister", count: 3 },
      { name: "Wizard @Ignister", count: 1 },
    ],
    extra: [{ name: "Allied Code Talker @Ignister", count: 1 }],
  },
  {
    id: "phantom-knights",
    label: "Phantom Knights (Bardiche)",
    tags: ["warrior", "dark", "gy", "link", "trap"],
    main: [
      { name: "The Phantom Knights of Silent Boots", count: 2 },
      { name: "The Phantom Knights of Ancient Cloak", count: 1 },
      { name: "Phantom Knights' Fog Blade", count: 2 },
    ],
    extra: [{ name: "The Phantom Knights of Rusty Bardiche", count: 1 }],
    protectedExtra: ["The Phantom Knights of Rusty Bardiche"],
  },
  {
    id: "dark-world",
    label: "Dark World",
    tags: ["fiend", "dark", "discard", "gy"],
    main: [
      { name: "Snoww, Unlight of Dark World", count: 2 },
      { name: "Broww, Huntsman of Dark World", count: 2 },
      { name: "Sillva, Warlord of Dark World", count: 1 },
      { name: "Grapha, Dragon Lord of Dark World", count: 1 },
    ],
    extra: [],
  },
  {
    id: "fabled",
    label: "Fabled",
    tags: ["fiend", "beast", "light", "discard", "tuner", "gy"],
    main: [
      { name: "Fabled Lurrie", count: 2 },
      { name: "Fabled Grimro", count: 2 },
      { name: "The Fabled Cerburrel", count: 2 },
    ],
    extra: [],
  },
  {
    id: "magistus",
    label: "Magistus (Spenta/Lacrima)",
    tags: ["spellcaster", "spell", "fusion", "link"],
    main: [
      { name: "Spenta, the Magistus Sealer", count: 3 },
      { name: "Zoroa, the Magistus of Flame", count: 1 },
      { name: "Verre Magic - Lacrima of Light", count: 1 },
    ],
    extra: [
      { name: "Artemis, the Magistus Moon Maiden", count: 1 },
      { name: "Zoroa, the Magistus Conflagrant Calamity", count: 1 },
    ],
  },
  {
    id: "branded",
    label: "Branded",
    tags: ["dragon", "dark", "fusion", "gy"],
    main: [
      { name: "Aluber the Jester of Despia", count: 2 },
      { name: "Branded Fusion", count: 1 },
      { name: "Fallen of Albaz", count: 1 },
      { name: "Branded Opening", count: 2 },
    ],
    extra: [
      { name: "Mirrorjade the Iceblade Dragon", count: 1 },
      { name: "Albion the Branded Dragon", count: 1 },
    ],
  },
  {
    id: "orcust",
    label: "Orcust",
    tags: ["machine", "dark", "gy", "link"],
    main: [
      { name: "Girsu, the Orcust Mekk-Knight", count: 2 },
      { name: "Orcust Harp Horror", count: 2 },
      { name: "Orcust Knightmare", count: 1 },
      { name: "Orcust Crescendo", count: 1 },
    ],
    extra: [{ name: "Galatea, the Orcust Automaton", count: 1 }, { name: "Dingirsu, the Orcust of the Evening Star", count: 1 }],
  },
  {
    id: "resonator",
    label: "Resonator / Red Dragon",
    tags: ["fiend", "dark", "synchro", "tuner"],
    main: [
      { name: "Soul Resonator", count: 3 },
      { name: "Bone Archfiend", count: 2 },
      { name: "Crimson Gaia", count: 2 },
    ],
    extra: [{ name: "Red Rising Dragon", count: 1 }],
  },
  {
    id: "sky-striker",
    label: "Sky Striker",
    tags: ["spell", "spell-heavy", "link", "body"],
    main: [
      { name: "Sky Striker Mobilize - Engage!", count: 3 },
      { name: "Sky Striker Mecha - Hornet Drones", count: 1 },
      { name: "Sky Striker Mecha - Widow Anchor", count: 2 },
    ],
    extra: [{ name: "Sky Striker Ace - Kagari", count: 1 }],
  },
  {
    id: "runick",
    label: "Runick",
    tags: ["spell", "spell-heavy", "fusion", "body"],
    main: [
      { name: "Runick Fountain", count: 1 },
      { name: "Runick Tip", count: 3 },
      { name: "Runick Flashing Fire", count: 2 },
      { name: "Runick Destruction", count: 1 },
    ],
    extra: [{ name: "Hugin the Runick Wings", count: 1 }],
  },
  {
    id: "labrynth",
    label: "Labrynth",
    tags: ["fiend", "dark", "trap", "destroy", "gy"],
    main: [
      { name: "Lady Labrynth of the Silver Castle", count: 1 },
      { name: "Arias the Labrynth Butler", count: 2 },
      { name: "Big Welcome Labrynth", count: 2 },
    ],
    extra: [],
  },
  {
    id: "unchained",
    label: "Unchained",
    tags: ["fiend", "dark", "destroy", "link", "gy"],
    main: [
      { name: "Abomination's Prison", count: 3 },
      { name: "Unchained Soul of Sharvara", count: 2 },
      { name: "Unchained Twins - Aruha", count: 2 },
      { name: "Escape of the Unchained", count: 1 },
    ],
    extra: [
      { name: "Unchained Soul Lord of Yama", count: 2 },
      { name: "Unchained Soul of Rage", count: 1 },
    ],
    protectedExtra: ["Unchained Soul Lord of Yama"],
  },
  {
    id: "horus",
    label: "Horus",
    tags: ["spell", "gy", "discard", "xyz", "rank8"],
    main: [
      { name: "Imsety, Glory of Horus", count: 3 },
      { name: "King's Sarcophagus", count: 2 },
      { name: "Hapi, Guidance of Horus", count: 1 },
    ],
    extra: [
      { name: "Number 38: Hope Harbinger Dragon Titanic Galaxy", count: 1 },
      { name: "The Zombie Vampire", count: 1 },
    ],
  },
  {
    id: "millennium",
    label: "Millennium",
    tags: ["spell", "xyz", "link", "rank8", "body"],
    main: [
      { name: "Sengenjin Wakes from a Millennium", count: 3 },
      { name: "Golem that Guards the Millennium Treasures", count: 1 },
      { name: "Wedju Temple", count: 2 },
    ],
    extra: [{ name: "The Zombie Vampire", count: 1 }],
  },
  {
    id: "toy-box",
    label: "Toy Box",
    tags: ["spell", "light", "destroy", "discard", "synchro", "xyz"],
    main: [
      { name: "Toy Box", count: 3 },
      { name: "Toy Soldier", count: 2 },
      { name: "Toy Tank", count: 1 },
    ],
    extra: [],
  },
  {
    id: "kashtira",
    label: "Kashtira",
    tags: ["body", "free-ss", "xyz"],
    main: [
      { name: "Kashtira Fenrir", count: 1 },
      { name: "Kashtira Unicorn", count: 2 },
      { name: "Pressured Planet Wraitsoth", count: 1 },
    ],
    extra: [],
  },
  {
    id: "magicians-souls",
    label: "Magicians' Souls / Illusion",
    tags: ["spellcaster", "spell", "dark", "discard", "gy", "fusion"],
    main: [
      { name: "Magicians' Souls", count: 3 },
      { name: "Illusion of Chaos", count: 2 },
      { name: "Preparation of Rites", count: 1 },
    ],
    extra: [
      { name: "Selene, Queen of the Master Magicians", count: 1 },
      { name: "Artemis, the Magistus Moon Maiden", count: 1 },
    ],
  },
  {
    id: "endymion-dm",
    label: "DM Destruction / Gaze",
    tags: ["spellcaster", "spell", "dark", "fusion", "gy"],
    main: [
      { name: "Dark Magician, the Pharaoh's Servant", count: 1 },
      { name: "The Gaze of Timaeus", count: 1 },
      { name: "Magicalized Fusion", count: 1 },
    ],
    extra: [
      { name: "Dark Magician of Destruction", count: 1 },
      { name: "Red-Eyes Dark Dragoon", count: 1 },
    ],
  },
  {
    id: "diabellstar",
    label: "Diabellstar / Sinful Spoils",
    tags: ["spell", "dark", "spellcaster", "discard", "gy", "destroy"],
    main: [
      { name: "Diabellstar the Black Witch", count: 2 },
      { name: "WANTED: Seeker of Sinful Spoils", count: 1 },
      { name: "Original Sinful Spoils - Snake-Eye", count: 1 },
    ],
    extra: [],
  },
  {
    id: "invoked",
    label: "Invoked",
    tags: ["spellcaster", "spell", "light", "fusion"],
    main: [
      { name: "Aleister the Invoker", count: 3 },
      { name: "Magical Meltdown", count: 2 },
      { name: "Invocation", count: 2 },
    ],
    extra: [
      { name: "Invoked Mechaba", count: 1 },
      { name: "Artemis, the Magistus Moon Maiden", count: 1 },
    ],
  },
  {
    id: "adventure",
    label: "Adventure Token",
    tags: ["spell", "omni", "body", "discard"],
    main: [
      { name: "Water Enchantress of the Temple", count: 2 },
      { name: "Rite of Aramesir", count: 2 },
      { name: "Fateful Adventure", count: 1 },
      { name: "Wandering Gryphon Rider", count: 1 },
    ],
    extra: [],
  },
  {
    id: "spellbook",
    label: "Spellbook",
    tags: ["spellcaster", "spell", "draw", "gy"],
    main: [
      { name: "Spellbook Magician of Prophecy", count: 2 },
      { name: "Spellbook of Secrets", count: 2 },
      { name: "Spellbook of Knowledge", count: 2 },
    ],
    extra: [],
  },
  {
    id: "bystial-dragon",
    label: "Bystial (Dragon/Chaos)",
    tags: ["dragon", "chaos", "synchro"],
    main: [
      { name: "Bystial Magnamhut", count: 1 },
      { name: "Bystial Druiswurm", count: 1 },
      { name: "Bystial Saronir", count: 1 },
    ],
    extra: [{ name: "Chaos Angel", count: 1 }],
  },
];

function prettySetName(raw) {
  return String(raw || "unknown")
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

function buildEngineTags(io, extraTags = []) {
  const s = new Set(extraTags);
  for (const r of io.races || []) s.add(r);
  for (const a of io.attrs || []) s.add(a);
  if (io.canPopOwnCard) s.add("destroy");
  if (io.usesGy) s.add("gy");
  if (io.usesDiscard) s.add("discard");
  if (io.hasFusionEnabler) s.add("fusion");
  if (io.hasRitualEnabler) s.add("ritual");
  if (io.hasTuner) s.add("tuner");
  if (io.extraNsRaces?.length) s.add("extra-ns");
  if (io.canMillGenericRaces?.length) s.add("mill");
  if (!io.needsNs) s.add("free-ss");
  return [...s];
}

function makeItemObj(id, count, ocgCards) {
  const c = ocgCards?.[String(id)];
  if (!c) return null;
  const t = Number(c.t || 0);
  return { id: Number(id), name: c.n, count: Math.max(1, count), cardType: classifyCardType(t), level: Number(c.lv || 0) & 0xff };
}

function inferPrimarySetcode(mainItems, ocgCards) {
  const cnts = new Map();
  for (const it of mainItems || []) {
    const c = ocgCards?.[String(it.id)];
    if (!c) continue;
    for (const sc of c.sc || []) {
      const base = Number(sc) & 0xfff;
      if (base > 0) cnts.set(base, (cnts.get(base) || 0) + (it.count || 1));
    }
  }
  const best = [...cnts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : 0;
}

export function buildEngineIndex(ocgCards, ocgScripts, banlist, opts = {}) {
  const t0 = Date.now();
  const outPath = opts.outPath || DEFAULT_INDEX_PATH;
  const ingestDir = opts.ingestDir || "";
  const banlistHash = computeBanlistHash(banlist);
  const nameIdx = buildNameIndex(ocgCards);
  const setConst = getLuaSetConstMap();
  const setNames = new Map();
  for (const [k, v] of setConst.entries()) {
    if (!setNames.has(v)) setNames.set(v, prettySetName(k.replace(/^SET_/, "")));
  }

  // Load synergy graph to know which cards are explicitly listed/referenced (keeps Dark Magician / Blue-Eyes!)
  const graph = loadSynergyGraph(ocgCards, ocgScripts);
  const listedByCount = new Map();
  for (const node of Object.values(graph.nodes || {})) {
    for (const nid of node.m || []) listedByCount.set(nid, (listedByCount.get(nid) || 0) + 1);
  }

  // Count legal scripted cards per base setcode
  const setcodeMembers = new Map(); // sc -> [{ id, c }]
  const discardedCardIds = [];
  const techOnlyCards = {};
  let totalScripted = 0;

  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if (!c || c.al || !c.n) continue;
    const id = Number(idStr);
    const t = Number(c.t || 0);
    if ((t & (TYPE_MONSTER | TYPE_SPELL | TYPE_TRAP)) === 0) continue;
    if (!ocgScripts?.[`c${idStr}.lua`]) continue;
    totalScripted++;
    for (const sc of c.sc || []) {
      const base = Number(sc) & 0xfff;
      if (base > 0) {
        if (!setcodeMembers.has(base)) setcodeMembers.set(base, []);
        setcodeMembers.get(base).push(id);
      }
    }
  }

  // Classify every scripted card once (Noise Filter + Tech-Only Classifier + Role Hints)
  const roleCache = new Map();
  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if (!c || c.al || !c.n) continue;
    const id = Number(idStr);
    const t = Number(c.t || 0);
    if ((t & (TYPE_MONSTER | TYPE_SPELL | TYPE_TRAP)) === 0) continue;
    if (!ocgScripts?.[`c${idStr}.lua`]) continue;
    const scSizes = (c.sc || []).map((s) => (setcodeMembers.get(Number(s) & 0xfff) || []).length);
    const maxScSize = scSizes.length ? Math.max(...scSizes) : 0;
    const r = classifyCardRole(id, ocgCards, ocgScripts, {
      listedByCount: listedByCount.get(id) || 0,
      setcodeSize: maxScSize,
    });
    roleCache.set(id, r);
    if (r.isNoise) discardedCardIds.push(id);
    else if (r.isTechOnly && getCardLimit(id, banlist, ocgCards) > 0) {
      const raTag = RACE_CODE_TO_TAG[String(c.ra || "0")] || "";
      techOnlyCards[String(id)] = {
        id,
        name: c.n,
        cardType: classifyCardType(t),
        level: Number(c.lv || 0) & 0xff,
        race: raTag,
        millsRaces: r.ioHints.deckMill ? r.ioHints.raceHints : [],
        searchesRaces: r.ioHints.searchesDeck ? r.ioHints.raceHints : [],
        selfPop: Boolean(r.ioHints.selfPop),
        extraNs: Boolean(r.ioHints.extraNs),
        isHandtrap: HANDTRAP_NAMES.has(c.n.toLowerCase()),
        roleScore: r.roleScore,
      };
    }
  }

  // Preserve previous viability metrics if rebuilding existing index
  const prevById = new Map();
  if (fs.existsSync(outPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(outPath, "utf8"));
      for (const e of prev.engines || []) prevById.set(e.id, e);
    } catch {}
  }

  const engines = [];
  const coveredIds = new Set();
  const coveredSetcodes = new Set();

  const pushEngine = (engObj) => {
    if (!engObj || coveredIds.has(engObj.id)) return;
    const prev = prevById.get(engObj.id);
    coveredIds.add(engObj.id);
    engines.push({
      ...engObj,
      status: prev?.status || "untested",
      trials: prev?.trials || 0,
      bestLift: prev?.bestLift ?? 0,
      avgDeltaEv: prev?.avgDeltaEv ?? 0,
      bestSynergyEv: prev?.bestSynergyEv ?? 0,
      dnaOutcomes: prev?.dnaOutcomes || {},
      banlistHash: prev?.banlistHash || banlistHash,
    });
  };

  // Source A: Modern Meta Seeds (fast curated sweep!)
  let metaSeedCount = 0;
  for (const seed of META_SEED_ENGINES) {
    const main = [];
    for (const m of seed.main) {
      const id = resolveName(m.name, nameIdx, ocgCards);
      if (!id || !ocgScripts?.[`c${id}.lua`]) continue;
      const lim = getCardLimit(id, banlist, ocgCards);
      if (lim <= 0) continue;
      main.push(makeItemObj(id, Math.min(m.count, lim), ocgCards));
    }
    const extra = [];
    for (const e of seed.extra || []) {
      const id = resolveName(e.name, nameIdx, ocgCards);
      if (!id || !ocgScripts?.[`c${id}.lua`]) continue;
      const lim = getCardLimit(id, banlist, ocgCards);
      if (lim <= 0) continue;
      extra.push(makeItemObj(id, Math.min(e.count, lim), ocgCards));
    }
    if (main.length === 0) continue;
    const io = extractEngineIoSignature(main, extra, ocgCards, ocgScripts);
    const sc = inferPrimarySetcode(main, ocgCards);
    if (sc > 0) coveredSetcodes.add(sc);
    pushEngine({
      id: seed.id,
      label: seed.label,
      source: "meta-seed",
      setcode: sc,
      main,
      extra,
      protectedExtra: seed.protectedExtra || [],
      tags: buildEngineTags(io, seed.tags),
      io,
      engineQuality: Math.min(100, io.engineQuality + 12),
    });
    metaSeedCount++;
  }

  // Source B: Local Decklist Mining (data/decks/*.json + optional --ingest-dir *.ydk!)
  const scanDeckFiles = [];
  const decksDir = path.join(ROOT, "data", "decks");
  if (fs.existsSync(decksDir)) {
    for (const f of fs.readdirSync(decksDir)) {
      if (f.endsWith(".json")) scanDeckFiles.push({ path: path.join(decksDir, f), type: "json" });
    }
  }
  if (ingestDir && fs.existsSync(ingestDir)) {
    for (const f of fs.readdirSync(ingestDir)) {
      if (f.endsWith(".ydk")) scanDeckFiles.push({ path: path.join(ingestDir, f), type: "ydk" });
    }
  }
  let decklistMinedCount = 0;
  for (const df of scanDeckFiles) {
    let mainList = [], extraList = [];
    try {
      if (df.type === "json") {
        const d = JSON.parse(fs.readFileSync(df.path, "utf8"));
        mainList = d.mainDeck || [];
        extraList = d.extraDeck || [];
      } else {
        const p = parseYdkText(fs.readFileSync(df.path, "utf8"));
        mainList = p.main.map((id) => ({ id, count: 1 }));
        extraList = p.extra.map((id) => ({ id, count: 1 }));
      }
    } catch { continue; }
    // Group non-staple Main Deck cards by setcode
    const bySc = new Map();
    for (const it of mainList) {
      const c = ocgCards?.[String(it.id)];
      if (!c || HANDTRAP_NAMES.has(String(c.n || "").toLowerCase())) continue;
      for (const sc of c.sc || []) {
        const base = Number(sc) & 0xfff;
        if (base <= 0 || coveredSetcodes.has(base)) continue;
        if (!bySc.has(base)) bySc.set(base, []);
        bySc.get(base).push(it);
      }
    }
    for (const [sc, list] of bySc.entries()) {
      const uniq = new Map();
      for (const it of list) uniq.set(it.id, (uniq.get(it.id) || 0) + (it.count || 1));
      if (uniq.size < 3) continue;
      const scored = [...uniq.entries()].map(([id, cnt]) => ({
        id,
        cnt: Math.min(cnt, getCardLimit(id, banlist, ocgCards)),
        role: roleCache.get(id) || classifyCardRole(id, ocgCards, ocgScripts),
      })).filter((x) => x.cnt > 0 && !x.role.isNoise).sort((a, b) => b.role.roleScore - a.role.roleScore);
      const main = scored.slice(0, 6).map((x) => makeItemObj(x.id, Math.min(x.cnt, x.role.role === "SEARCHABLE_TRAP_PAYOFF" ? 1 : 3), ocgCards)).filter(Boolean);
      if (main.length < 3) continue;
      const extra = [];
      for (const e of extraList) {
        const c = ocgCards?.[String(e.id)];
        if (!c || !(c.sc || []).some((s) => (Number(s) & 0xfff) === sc)) continue;
        if (!canDeckSummonExtraCard(e.id, main, ocgCards, ocgScripts)) continue;
        const lim = getCardLimit(e.id, banlist, ocgCards);
        if (lim <= 0 || extra.length >= 3) continue;
        extra.push(makeItemObj(e.id, 1, ocgCards));
      }
      const io = extractEngineIoSignature(main, extra, ocgCards, ocgScripts);
      if (io.engineQuality < 32) continue;
      coveredSetcodes.add(sc);
      const label = setNames.get(sc) || `DeckEngine 0x${sc.toString(16)}`;
      pushEngine({
        id: `deck-sc-${sc.toString(16)}`,
        label,
        source: "decklist-mined",
        setcode: sc,
        main,
        extra,
        protectedExtra: [],
        tags: buildEngineTags(io),
        io,
        engineQuality: io.engineQuality,
      });
      decklistMinedCount++;
    }
  }

  // Source C: AUTONOMOUS 19,216-CARD MINI-ENGINE MINER (discovers engines no human hand-coded!)
  const autoCandidates = [];
  for (const [sc, members] of setcodeMembers.entries()) {
    if (coveredSetcodes.has(sc) || members.length < 3 || members.length > 90) continue;
    const legalMain = [];
    const legalExtra = [];
    for (const id of members) {
      const c = ocgCards?.[String(id)];
      if (!c) continue;
      const lim = getCardLimit(id, banlist, ocgCards);
      if (lim <= 0) continue;
      const r = roleCache.get(id);
      if (!r || r.isNoise) continue;
      const isExtra = (Number(c.t || 0) & TYPE_EXTRA_MASK) !== 0;
      if (isExtra) legalExtra.push({ id, lim, r });
      else legalMain.push({ id, lim, r });
    }
    if (legalMain.length < 3) continue;
    const starters = legalMain.filter((x) => x.r.role === "ROTA_STARTER").sort((a, b) => b.r.roleScore - a.r.roleScore);
    if (starters.length === 0) continue; // Every real mini-engine must have at least 1 starter/ROTA!
    const extenders = legalMain.filter((x) => x.r.role === "EXTENDER_PLAYMAKER" || x.r.role === "GY_UTILITY").sort((a, b) => b.r.roleScore - a.r.roleScore);
    const traps = legalMain.filter((x) => x.r.role === "SEARCHABLE_TRAP_PAYOFF").sort((a, b) => b.r.roleScore - a.r.roleScore);

    const main = [];
    const usedM = new Set();
    for (const s of starters.slice(0, 2)) {
      const item = makeItemObj(s.id, Math.min(s.lim, s.r.suggestedCopies), ocgCards);
      if (item) { main.push(item); usedM.add(s.id); }
    }
    for (const ex of extenders.slice(0, 2)) {
      if (usedM.has(ex.id)) continue;
      const item = makeItemObj(ex.id, Math.min(ex.lim, Math.min(2, ex.r.suggestedCopies)), ocgCards);
      if (item) { main.push(item); usedM.add(ex.id); }
    }
    if (traps.length > 0 && main.length < 5) {
      const tr = traps[0];
      if (!usedM.has(tr.id)) {
        const item = makeItemObj(tr.id, 1, ocgCards);
        if (item) { main.push(item); usedM.add(tr.id); }
      }
    }
    if (main.length < 2) continue;

    // Pick up to 3 summonable Extra Deck payoffs/bridges for this mined mini-engine
    const extra = [];
    legalExtra.sort((a, b) => b.r.roleScore - a.r.roleScore);
    for (const le of legalExtra) {
      if (extra.length >= 3) break;
      if (!canDeckSummonExtraCard(le.id, main, ocgCards, ocgScripts)) continue;
      const item = makeItemObj(le.id, 1, ocgCards);
      if (item) extra.push(item);
    }

    const io = extractEngineIoSignature(main, extra, ocgCards, ocgScripts);
    if (io.engineQuality < 32) continue;
    const label = setNames.get(sc) || `AutoEngine 0x${sc.toString(16)}`;
    autoCandidates.push({
      id: `auto-sc-${sc.toString(16)}`,
      label,
      source: "auto-mined",
      setcode: sc,
      main,
      extra,
      protectedExtra: extra.filter((e) => (ocgCards[String(e.id)]?.t & TYPE_LINK) && (ocgCards[String(e.id)]?.lv & 0xff) <= 2).map((e) => e.name),
      tags: buildEngineTags(io),
      io,
      engineQuality: io.engineQuality,
    });
  }
  autoCandidates.sort((a, b) => b.engineQuality - a.engineQuality);
  let autoMinedCount = 0;
  // Keep ALL legal non-noise auto-mined engines (no arbitrary 220 cap!)
  for (const ac of autoCandidates) {
    pushEngine(ac);
    autoMinedCount++;
  }

  // Synthesize General 1-Hop & 2-Hop Producer -> Consumer Mechanic Bridges (ZERO hardcoded card pairs!)
  const mechPool = [];
  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if (!c || c.al || !c.n) continue;
    const id = Number(idStr);
    const r = roleCache.get(id);
    if (!r || r.isNoise) continue;
    if (getCardLimit(id, banlist, ocgCards) <= 0) continue;
    const m = extractCardMechanics(id, ocgCards, ocgScripts);
    if (m) mechPool.push(m);
  }
  const bridges = [];
  const seenBridge = new Set();
  const addBridge = (b) => {
    if (seenBridge.has(b.id)) return;
    seenBridge.add(b.id);
    bridges.push(b);
  };

  // Helper: prefer generic (no setcode!) bridge cards first when ranking!
  const isGenericCard = (m) => {
    const c = ocgCards?.[String(m.id)];
    return !c?.sc || c.sc.every((s) => (Number(s) & 0xfff) === 0);
  };
  const sortGenericFirst = (arr) => arr.slice().sort((a, b) => (isGenericCard(b) ? 1 : 0) - (isGenericCard(a) ? 1 : 0) || a.id - b.id);

  // Bridge Type 1: Banish-From-Deck -> Banish-Trigger Searcher (NO arbitrary card-ID cutoff — prefer clean generic Spells!)
  const isCleanSingleCard = (m) => {
    const c = ocgCards?.[String(m.id)];
    const hasNoSc = !c?.sc || c.sc.every((s) => (Number(s) & 0xfff) === 0);
    return hasNoSc ? 2 : 0;
  };
  const deckBanishers = mechPool
    .filter((m) => m.isSpell && m.banishesFromDeck && !HANDTRAP_NAMES.has(m.name.toLowerCase()))
    .sort((a, b) => isCleanSingleCard(b) - isCleanSingleCard(a) || a.name.length - b.name.length)
    .slice(0, 30);
  const banishSearchers = mechPool
    .filter((m) => m.isMon && !m.isExtra && m.triggersOnBanished && m.searchesDeck && m.searchesRaces.length > 0 && m.searchesAttrs.length > 0)
    .sort((a, b) => isCleanSingleCard(b) - isCleanSingleCard(a) || b.level - a.level)
    .slice(0, 20);
  for (const bSpell of deckBanishers) {
    for (const target of banishSearchers) {
      addBridge({
        id: `br-banish-${bSpell.id}-${target.id}`,
        kind: "banish-from-deck-search",
        label: `${bSpell.name} -> ${target.name}`,
        trigger: { matchRaces: target.searchesRaces, matchAttrs: target.searchesAttrs },
        main: [
          makeItemObj(bSpell.id, Math.min(2, getCardLimit(bSpell.id, banlist, ocgCards)), ocgCards),
          makeItemObj(target.id, 1, ocgCards),
        ].filter(Boolean),
        extra: [],
      });
    }
  }

  // Bridge Type 2: Deck-SS -> Field-to-GY Searcher + Matching Link-1 (e.g. Dark Magical Curtain -> Witch of the Black Forest -> Artemis!)
  const fieldGySearchers = sortGenericFirst(mechPool.filter((m) => m.isMon && !m.isExtra && m.triggersOnFieldToGy && m.searchesDeck && (m.searchesDefMax > 0 || m.searchesAtkMax > 0) && m.level <= 4)).slice(0, 20);
  const link1Hubs = mechPool.filter((m) => m.isExtra && m.isLink && m.level === 1 && m.edMatHubs.length > 0);
  for (const srch of fieldGySearchers) {
    const ssEnablers = sortGenericFirst(mechPool.filter((m) => m.isSpell && m.deckSs && (srch.race && m.deckSsRaces.includes(srch.race)) && (!m.deckSsAttrs.length || !srch.attr || m.deckSsAttrs.includes(srch.attr)))).slice(0, 5);
    const matchingLink1 = link1Hubs.find((lk) =>
      (srch.race === "spellcaster" && lk.edMatHubs.includes("link1:spellcaster:lv<=4"))
      || (srch.atk >= 0 && srch.atk <= 1000 && lk.edMatHubs.includes("link1:atk<=1000"))
      || (srch.race === "cyberse" && lk.edMatHubs.includes("link1:cyberse"))
    );
    for (const en of ssEnablers) {
      addBridge({
        id: `br-gysearch-${en.id}-${srch.id}`,
        kind: "deck-ss-gy-search",
        label: `${en.name} -> ${srch.name}${matchingLink1 ? ` -> ${matchingLink1.name}` : ""}`,
        trigger: { maxDef: srch.searchesDefMax || 0, maxAtk: srch.searchesAtkMax || 0 },
        main: [
          makeItemObj(en.id, Math.min(2, getCardLimit(en.id, banlist, ocgCards)), ocgCards),
          makeItemObj(srch.id, 1, ocgCards),
        ].filter(Boolean),
        extra: matchingLink1 ? [makeItemObj(matchingLink1.id, 1, ocgCards)].filter(Boolean) : [],
      });
    }
    if (ssEnablers.length === 0) {
      addBridge({
        id: `br-gysearch-${srch.id}`,
        kind: "gy-stat-search",
        label: `${srch.name}${matchingLink1 ? ` -> ${matchingLink1.name}` : ""}`,
        trigger: { maxDef: srch.searchesDefMax || 0, maxAtk: srch.searchesAtkMax || 0 },
        main: [makeItemObj(srch.id, 1, ocgCards)].filter(Boolean),
        extra: matchingLink1 ? [makeItemObj(matchingLink1.id, 1, ocgCards)].filter(Boolean) : [],
      });
    }
  }

  // Bridge Type 3: ALL Generic Normal-Trap Deck-Setters (Trap Holic, Trap Trick, etc.)
  for (const nt of sortGenericFirst(mechPool.filter((m) => m.searchesNormalTrap))) {
    addBridge({
      id: `br-normaltrap-${nt.id}`,
      kind: "normal-trap-toolbox",
      label: nt.name,
      trigger: { needsNormalTrap: true },
      main: [makeItemObj(nt.id, Math.min(2, getCardLimit(nt.id, banlist, ocgCards)), ocgCards)].filter(Boolean),
      extra: [],
    });
  }

  // Bridge Type 4: ALL High-ATK Reveal Searchers (Subspace Battle, etc.)
  for (const sb of sortGenericFirst(mechPool.filter((m) => m.searchesAtkCompare))) {
    addBridge({
      id: `br-highatk-${sb.id}`,
      kind: "high-atk-reveal-search",
      label: sb.name,
      trigger: { needsHighAtk3000: true },
      main: [makeItemObj(sb.id, Math.min(2, getCardLimit(sb.id, banlist, ocgCards)), ocgCards)].filter(Boolean),
      extra: [],
    });
  }

  // Bridge Type 5: Effect-Discard / Any-Send-to-GY Payoff Bridges (Vingolf's Blessing, Fabled Lurrie, Dark World, etc.)
  for (const edp of sortGenericFirst(mechPool.filter((m) => !m.isExtra && m.triggersOnDiscardByEffect && (m.isSpell || m.level <= 5))).slice(0, 60)) {
    addBridge({
      id: `br-discard-${edp.id}`,
      kind: "discard-for-effect-payoff",
      label: edp.name,
      trigger: { needsDiscardForEffect: true, matchRaces: edp.deckSsRaces || [] },
      main: [makeItemObj(edp.id, Math.min(2, getCardLimit(edp.id, banlist, ocgCards)), ocgCards)].filter(Boolean),
      extra: [],
    });
  }

  // Bridge Type 6: Extra-Deck-Banish Producer <-> Consumer (auto-activates as soon as Helping Robo Lua arrives!)
  const edBanishConsumers = mechPool.filter((m) => m.triggersOnBanishedFromExtra);
  for (const cons of edBanishConsumers) {
    const prods = mechPool.filter((p) => p.banishesFromExtraRaces.length > 0 && (!cons.race || p.banishesFromExtraRaces.includes(cons.race))).slice(0, 4);
    for (const prod of prods) {
      addBridge({
        id: `br-edbanish-${prod.id}-${cons.id}`,
        kind: "ed-banish-bridge",
        label: `${prod.name} -> ${cons.name}`,
        trigger: { matchRaces: prod.banishesFromExtraRaces },
        main: [makeItemObj(prod.id, 1, ocgCards)].filter(Boolean),
        extra: [makeItemObj(cons.id, 1, ocgCards)].filter(Boolean),
      });
    }
  }

  const index = {
    version: 2,
    builtAt: new Date().toISOString(),
    banlistHash,
    buildMs: Date.now() - t0,
    stats: {
      totalScripted,
      discardedCount: discardedCardIds.length,
      techOnlyCount: Object.keys(techOnlyCards).length,
      metaSeedCount,
      decklistMinedCount,
      autoMinedCount,
      bridgeCount: bridges.length,
      totalEngines: engines.length,
    },
    engines,
    bridges,
    techOnlyCards,
    discardedCardIds,
  };

  saveEngineIndex(index, outPath);
  return index;
}

export function loadEngineIndex(indexPath = DEFAULT_INDEX_PATH, ocgCards = null, ocgScripts = null, banlist = null) {
  if (fs.existsSync(indexPath)) {
    try {
      return JSON.parse(fs.readFileSync(indexPath, "utf8"));
    } catch {}
  }
  if (ocgCards && ocgScripts && banlist) {
    return buildEngineIndex(ocgCards, ocgScripts, banlist, { outPath: indexPath });
  }
  return { version: 1, engines: [], techOnlyCards: {}, discardedCardIds: [], stats: {} };
}

export function saveEngineIndex(index, indexPath = DEFAULT_INDEX_PATH) {
  fs.mkdirSync(path.dirname(indexPath), { recursive: true });
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2), "utf8");
}

export function updateEngineViability(index, pkgId, dnaTags, sample, banlistHash) {
  if (!index || !Array.isArray(index.engines) || !pkgId) return false;
  const eng = index.engines.find((e) => e.id === pkgId);
  if (!eng) return false;
  const lift = Number(sample?.coreLift || 0);
  const deltaEv = Number(sample?.deltaEv || 0);
  const synEv = Number(sample?.synergyEv || 0);

  if (eng.banlistHash && eng.banlistHash !== banlistHash) {
    // Decay old-banlist stats gently when new banlist hits
    eng.trials = +(eng.trials * 0.35).toFixed(2);
    eng.status = "untested";
    eng.banlistHash = banlistHash;
  }

  const prevN = eng.trials || 0;
  const n = prevN + 1;
  eng.avgDeltaEv = +((((eng.avgDeltaEv || 0) * prevN) + deltaEv) / n).toFixed(2);
  eng.trials = +n.toFixed(2);
  eng.bestLift = Math.max(eng.bestLift ?? -999, lift);
  eng.bestSynergyEv = Math.max(eng.bestSynergyEv ?? 0, synEv);
  eng.dnaOutcomes = eng.dnaOutcomes || {};
  for (const tag of dnaTags || []) {
    const prev = eng.dnaOutcomes[tag] || { trials: 0, avgDeltaEv: 0, bestLift: -999 };
    const tn = prev.trials + 1;
    eng.dnaOutcomes[tag] = {
      trials: tn,
      avgDeltaEv: +(((prev.avgDeltaEv * prev.trials) + deltaEv) / tn).toFixed(2),
      bestLift: Math.max(prev.bestLift, lift),
    };
  }
  if (lift >= 5 && deltaEv >= 0) eng.status = "viable";
  else if (lift >= 1 && eng.status === "untested") eng.status = "promising";
  else if (eng.trials >= 3 && eng.bestLift < -3 && eng.avgDeltaEv < -3 && eng.source === "auto-mined") eng.status = "pruned";
  return true;
}

// CLI entrypoint
const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectCli) {
  const args = process.argv.slice(2);
  const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
  const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
  const banlist = loadBanlist({ ocgCards });

  const ingIdx = args.indexOf("--ingest-dir");
  const ingestDir = ingIdx >= 0 && args[ingIdx + 1] ? args[ingIdx + 1] : "";

  if (args.includes("--build") || !fs.existsSync(DEFAULT_INDEX_PATH)) {
    const idx = buildEngineIndex(ocgCards, ocgScripts, banlist, { ingestDir });
    console.log(`=== AUTONOMOUS ENGINE INDEX BUILT (${idx.buildMs}ms) -> ${path.relative(ROOT, DEFAULT_INDEX_PATH)} ===`);
    console.log(`  Scripted Cards:  ${idx.stats.totalScripted}`);
    console.log(`  Discarded Noise: ${idx.stats.discardedCount}`);
    console.log(`  Tech-Only Cards: ${idx.stats.techOnlyCount}`);
    console.log(`  Engines Total:   ${idx.stats.totalEngines} (meta-seed=${idx.stats.metaSeedCount}, decklist-mined=${idx.stats.decklistMinedCount}, auto-mined=${idx.stats.autoMinedCount})`);
    const topAuto = idx.engines.filter((e) => e.source === "auto-mined").slice(0, 15);
    console.log(`  Top 15 Autonomous Mined Engines:`);
    for (const a of topAuto) {
      console.log(`    - ${a.label.padEnd(28)} q=${String(a.engineQuality).padStart(2)} | ${a.main.map((m) => `${m.count}x ${m.name}`).join(", ")}`);
    }
  } else if (args.includes("--stats")) {
    const idx = loadEngineIndex(DEFAULT_INDEX_PATH);
    console.log(JSON.stringify(idx.stats, null, 2));
  }
}
