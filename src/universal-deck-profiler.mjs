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
const TYPE_TUNER     = 0x1000;
const TYPE_SYNCHRO   = 0x2000;
const TYPE_QUICKPLAY = 0x10000;
const TYPE_XYZ       = 0x800000;
const TYPE_PENDULUM  = 0x1000000;
const TYPE_LINK      = 0x4000000;
const TYPE_EXTRA_MASK = TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK;

const LUA_RACE_BITS = {
  RACE_WARRIOR: 0x1,
  RACE_SPELLCASTER: 0x2,
  RACE_FAIRY: 0x4,
  RACE_FIEND: 0x8,
  RACE_ZOMBIE: 0x10,
  RACE_MACHINE: 0x20,
  RACE_AQUA: 0x40,
  RACE_PYRO: 0x80,
  RACE_ROCK: 0x100,
  RACE_WINGEDBEAST: 0x200,
  RACE_PLANT: 0x400,
  RACE_INSECT: 0x800,
  RACE_THUNDER: 0x1000,
  RACE_DRAGON: 0x2000,
  RACE_BEAST: 0x4000,
  RACE_BEASTWARRIOR: 0x8000,
  RACE_DINOSAUR: 0x10000,
  RACE_FISH: 0x20000,
  RACE_SEASERPENT: 0x40000,
  RACE_REPTILE: 0x80000,
  RACE_PSYCHIC: 0x100000,
  RACE_WYRM: 0x400000,
  RACE_CYBERSE: 0x1000000,
  RACE_ILLUSION: 0x2000000,
};

const LUA_ATTR_BITS = {
  ATTRIBUTE_EARTH: 0x1,
  ATTRIBUTE_WATER: 0x2,
  ATTRIBUTE_FIRE: 0x4,
  ATTRIBUTE_WIND: 0x8,
  ATTRIBUTE_LIGHT: 0x10,
  ATTRIBUTE_DARK: 0x20,
};

function setcodeMatches(scA, scB) {
  if (!scA || !scB) return false;
  if (scA === scB) return true;
  if (scA <= 0xfff && (scB & 0xfff) === scA) return true;
  return false;
}

let _luaConstantsCache = null;
function loadLuaSymbolicConstants(ocgScripts) {
  if (_luaConstantsCache) return _luaConstantsCache;
  const setMap = new Map();
  const cardMap = new Map();
  const candidateDirs = new Set();
  for (const p of Object.values(ocgScripts || {})) {
    if (!p || typeof p !== "string") continue;
    const d1 = path.dirname(p);
    const d2 = path.dirname(d1);
    candidateDirs.add(d1);
    candidateDirs.add(d2);
    if (candidateDirs.size >= 8) break;
  }
  const parseConstFile = (filePath, re, map, isHex) => {
    if (!fs.existsSync(filePath)) return;
    try {
      const txt = fs.readFileSync(filePath, "utf8");
      let m;
      while ((m = re.exec(txt)) !== null) {
        const val = isHex ? parseInt(m[2], 16) : Number(m[2]);
        if (val && !map.has(m[1])) map.set(m[1], val);
      }
    } catch {}
  };
  for (const dir of candidateDirs) {
    parseConstFile(path.join(dir, "archetype_setcode_constants.lua"), /\b(SET_[A-Z0-9_]+)\s*=\s*(0x[0-9a-fA-F]+)/g, setMap, true);
    parseConstFile(path.join(dir, "card_counter_constants.lua"), /\b(CARD_[A-Z0-9_]+)\s*=\s*(\d{5,9})/g, cardMap, false);
  }
  _luaConstantsCache = { setMap, cardMap };
  return _luaConstantsCache;
}

function buildDeckBridgeGraph(uniqMain, uniqExtra, ocgCards, ocgScripts, cardCapabilities, ocgProfile, bossFuelRules) {
  const { setMap, cardMap } = loadLuaSymbolicConstants(ocgScripts);
  const uniqAll = [...new Set([...uniqMain, ...uniqExtra])];
  const mainSet = new Set(uniqMain);
  const extraSet = new Set(uniqExtra);
  const htSet = new Set(ocgProfile.handtraps || []);
  const gyActSet = new Set(ocgProfile.gyActiveNames || []);
  const banActSet = new Set(ocgProfile.banishActiveNames || []);

  const meta = new Map();
  const intrinsic = new Map();

  for (const id of uniqAll) {
    const card = ocgCards[String(id)];
    if (!card) continue;
    const name = card.n || `#${id}`;
    const t = Number(card.t || 0);
    const isMonster = (t & TYPE_MONSTER) !== 0;
    const isExtra = (t & TYPE_EXTRA_MASK) !== 0;
    const isTuner = (t & TYPE_TUNER) !== 0;
    const isPend = (t & TYPE_PENDULUM) !== 0;
    const isLink = (t & TYPE_LINK) !== 0;
    const atk = Number(card.ak || 0);
    const ra = Number(card.ra || 0);
    const at = Number(card.at || 0);
    const alias = Number(card.al || 0);
    const scs = Array.isArray(card.sc) ? card.sc.map(Number).filter(Boolean) : [];
    const lua = readLuaSource(id, ocgScripts);
    const cap = Number(cardCapabilities[String(id)] || 0);

    const isHandtrap = !isExtra && ((cap & (1 << 6)) !== 0 || htSet.has(name));
    const hasDeckBanish = /CATEGORY_REMOVE/.test(lua) && /LOCATION_DECK/.test(lua) && !isHandtrap;
    let score = 0;
    if ((cap & (1 << 0)) !== 0) score += 0.38; // search
    if ((cap & (1 << 3)) !== 0) score += 0.42; // deck/ED SS
    if ((cap & (1 << 14)) !== 0) score += 0.32; // deck mill
    if (hasDeckBanish) score += 0.30; // deck banish (Gold Sarc / Underground / etc.)
    if ((cap & (1 << 15)) !== 0) score += 0.32; // GY/banished SS
    if ((cap & (1 << 2)) !== 0) score += 0.22; // any SS
    if ((cap & (1 << 4)) !== 0 || gyActSet.has(name)) score += 0.24; // GY active
    if ((cap & (1 << 11)) !== 0) score += 0.20; // self-destroy
    if ((cap & (1 << 12)) !== 0) score += 0.20; // Fusion/Ritual
    if ((cap & (1 << 1)) !== 0) score += 0.16; // draw
    if ((cap & (1 << 9)) !== 0) score += 0.18; // settable combo
    if ((cap & (1 << 5)) !== 0 || Boolean(bossFuelRules[name])) score += 0.22; // boss

    const isBanishActive = banActSet.has(name) || /EVENT_REMOVE/.test(lua);
    if (isBanishActive) score += 0.35;
    const onDestroyTrigger = /EVENT_DESTROYED/.test(lua) && /CATEGORY_SPECIAL_SUMMON|CATEGORY_SEARCH|CATEGORY_TOHAND|CATEGORY_TOGRAVE/.test(lua);
    if (onDestroyTrigger) score += 0.32;
    const pendScaleExtender = isPend && /LOCATION_PZONE/.test(lua) && /CATEGORY_SEARCH|CATEGORY_SPECIAL_SUMMON|CATEGORY_DESTROY|CATEGORY_TOHAND/.test(lua);
    if (pendScaleExtender) score += 0.22;
    if (isTuner) score += 0.12;

    if (isHandtrap) score = 0.08;
    else if (score === 0) score = 0.02;

    intrinsic.set(id, score);

    const mentionedCodes = new Set();
    let m;
    const codeCallRe = /(?:IsCode|IsOriginalCode|IsOriginalCodeRule)\s*\(([^)]+)\)/g;
    while ((m = codeCallRe.exec(lua)) !== null) {
      const nums = m[1].match(/\b\d{5,9}\b/g);
      if (nums) for (const n of nums) mentionedCodes.add(Number(n));
      const syms = m[1].match(/\bCARD_[A-Z0-9_]+\b/g);
      if (syms) for (const s of syms) if (cardMap.has(s)) mentionedCodes.add(cardMap.get(s));
    }
    const listRe = /(?:listed_names|AddCodeList)\s*[=(]\s*\{([^}]+)\}/g;
    while ((m = listRe.exec(lua)) !== null) {
      const nums = m[1].match(/\b\d{5,9}\b/g);
      if (nums) for (const n of nums) mentionedCodes.add(Number(n));
      const syms = m[1].match(/\bCARD_[A-Z0-9_]+\b/g);
      if (syms) for (const s of syms) if (cardMap.has(s)) mentionedCodes.add(cardMap.get(s));
    }
    const addCodeRe = /aux\.AddCodeList\s*\(([^)]+)\)/g;
    while ((m = addCodeRe.exec(lua)) !== null) {
      const nums = m[1].match(/\b\d{5,9}\b/g);
      if (nums) for (const n of nums) mentionedCodes.add(Number(n));
      const syms = m[1].match(/\bCARD_[A-Z0-9_]+\b/g);
      if (syms) for (const s of syms) if (cardMap.has(s)) mentionedCodes.add(cardMap.get(s));
    }
    mentionedCodes.delete(id);

    const mentionedSetcodes = new Set();
    const scCallRe = /(?:IsSetCard|IsOriginalSetCard|IsLinkSetCard)\s*\(([^)]+)\)/g;
    while ((m = scCallRe.exec(lua)) !== null) {
      const hexes = m[1].match(/0x[0-9a-fA-F]+/g);
      if (hexes) for (const h of hexes) mentionedSetcodes.add(parseInt(h, 16));
      const syms = m[1].match(/\bSET_[A-Z0-9_]+\b/g);
      if (syms) for (const s of syms) if (setMap.has(s)) mentionedSetcodes.add(setMap.get(s));
    }
    const scListRe = /listed_series\s*=\s*\{([^}]+)\}/g;
    while ((m = scListRe.exec(lua)) !== null) {
      const hexes = m[1].match(/0x[0-9a-fA-F]+/g);
      if (hexes) for (const h of hexes) mentionedSetcodes.add(parseInt(h, 16));
      const syms = m[1].match(/\bSET_[A-Z0-9_]+\b/g);
      if (syms) for (const s of syms) if (setMap.has(s)) mentionedSetcodes.add(setMap.get(s));
    }

    let mentionedRaceMask = 0;
    for (const [k, bit] of Object.entries(LUA_RACE_BITS)) {
      if (lua.includes(k)) mentionedRaceMask |= bit;
    }
    let mentionedAttrMask = 0;
    for (const [k, bit] of Object.entries(LUA_ATTR_BITS)) {
      if (lua.includes(k)) mentionedAttrMask |= bit;
    }

    const isBridgeAction =
      ((cap & ((1 << 0) | (1 << 3) | (1 << 14) | (1 << 15) | (1 << 12))) !== 0) ||
      hasDeckBanish ||
      (/LOCATION_DECK/.test(lua) && /TOEXTRA|SendtoExtraP/.test(lua)) ||
      isExtra;

    const mentionsPend = /TYPE_PENDULUM/.test(lua);
    const mentionsTuner = /TYPE_TUNER/.test(lua);
    const linkRating = isLink ? Number(card.lv || 0) : 0;

    meta.set(id, {
      id,
      name,
      t,
      isMonster,
      isExtra,
      isTuner,
      isPend,
      isLink,
      linkRating,
      atk,
      ra,
      at,
      alias,
      scs,
      isHandtrap,
      mentionedCodes,
      mentionedSetcodes,
      mentionedRaceMask,
      mentionedAttrMask,
      isBridgeAction,
      mentionsPend,
      mentionsTuner,
      lua,
    });
  }

  const outEdges = new Map();
  const directBridgeTargets = {};
  for (const id of uniqAll) outEdges.set(id, []);

  for (const idA of uniqAll) {
    const a = meta.get(idA);
    if (!a) continue;
    const directSet = new Set();
    const edges = outEdges.get(idA);

    for (const idB of uniqAll) {
      if (idA === idB) continue;
      const b = meta.get(idB);
      if (!b) continue;

      let bestW = 0;
      let isDirect = false;

      if (a.mentionedCodes.has(idB) || (b.alias && a.mentionedCodes.has(b.alias))) {
        bestW = 1.0;
        isDirect = true;
      } else if (a.isBridgeAction && a.mentionedSetcodes.size > 0 && b.scs.length > 0) {
        let scHit = false;
        for (const scA of a.mentionedSetcodes) {
          for (const scB of b.scs) {
            if (setcodeMatches(scA, scB)) { scHit = true; break; }
          }
          if (scHit) break;
        }
        if (scHit) { bestW = 0.75; isDirect = true; }
      }

      if (bestW < 0.45 && a.isBridgeAction) {
        const raceHit = (a.mentionedRaceMask & b.ra) !== 0;
        const attrHit = (a.mentionedAttrMask & b.at) !== 0;
        const pendHit = a.mentionsPend && b.isPend;
        const tunerHit = a.mentionsTuner && b.isTuner;
        if (raceHit || attrHit || pendHit || tunerHit) {
          bestW = 0.45;
        }
      }

      if (bestW > 0) {
        edges.push({ to: idB, w: bestW });
        if (isDirect) directSet.add(b.name);
      }

      // Main-to-Extra climb edge (M -> E)
      if (mainSet.has(idA) && a.isMonster && extraSet.has(idB) && b.isExtra) {
        let climb = false;
        if (b.mentionedSetcodes.size > 0 && a.scs.length > 0) {
          for (const scE of b.mentionedSetcodes) {
            for (const scM of a.scs) {
              if (setcodeMatches(scE, scM)) { climb = true; break; }
            }
            if (climb) break;
          }
        }
        if (!climb && ((b.mentionedRaceMask & a.ra) !== 0 || (b.mentionedAttrMask & a.at) !== 0 || (b.mentionsPend && a.isPend) || (b.mentionsTuner && a.isTuner))) {
          climb = true;
        }
        if (!climb && b.isLink && b.linkRating >= 1 && b.linkRating <= 2 && a.atk <= 1000 && a.atk >= 0) {
          climb = true;
        }
        if (climb) {
          edges.push({ to: idB, w: 0.40 });
        }
      }
    }

    if (directSet.size > 0) {
      directBridgeTargets[a.name] = [...directSet].slice(0, 16);
    }
  }

  // Note: edges added inside the loop where idA is Main and idB is Extra already went into outEdges.get(idA).
  // Deduplicate keeping max weight per target.
  const dedupOut = new Map();
  for (const id of uniqAll) {
    const m = new Map();
    for (const e of outEdges.get(id) || []) {
      const prev = m.get(e.to) || 0;
      if (e.w > prev) m.set(e.to, e.w);
    }
    dedupOut.set(id, [...m.entries()].map(([to, w]) => ({ to, w })));
  }

  const maxAndAvgTop3 = (u, valMap) => {
    const es = dedupOut.get(u) || [];
    if (es.length === 0) return { maxV: 0, avgTop3: 0 };
    const vals = es.map((e) => e.w * (valMap.get(e.to) || 0)).sort((x, y) => y - x);
    const top = vals.slice(0, 3);
    const avgTop3 = top.reduce((s, v) => s + v, 0) / top.length;
    return { maxV: vals[0], avgTop3 };
  };

  const hop1 = new Map();
  for (const id of uniqAll) {
    const m = meta.get(id);
    if (!m) continue;
    const base = intrinsic.get(id) || 0.02;
    const { maxV, avgTop3 } = maxAndAvgTop3(id, intrinsic);
    const outW = m.isBridgeAction ? 1.0 : 0.25;
    hop1.set(id, base + outW * (0.50 * maxV + 0.15 * avgTop3));
  }

  const cardBridgeScores = {};
  for (const id of uniqAll) {
    const m = meta.get(id);
    if (!m) continue;
    const base = intrinsic.get(id) || 0.02;
    const { maxV } = maxAndAvgTop3(id, hop1);
    const reachW = m.isBridgeAction ? 0.42 : 0.08;
    const h2 = 0.58 * base + reachW * maxV;
    const norm = Math.max(0.02, Math.min(0.99, h2 / (h2 + 0.75)));
    cardBridgeScores[m.name] = Number(norm.toFixed(4));
  }

  // Universal GY-Mediated Bridge Detection (zero card names!):
  // Identifies GY consumers (revivers, GY-to-hand recoverers, GY banishers) so mills like
  // Zenna -> Selene or Foolish -> Splash Mage / Firewall Dragon score non-GY-active targets accurately.
  const gyConsumers = [];
  const gyBanishers = [];
  for (const id of uniqAll) {
    const r = meta.get(id);
    if (!r || r.isHandtrap) continue;
    const inGy = /LOCATION_GRAVE/.test(r.lua);
    if (!inGy) continue;
    if (/CATEGORY_REMOVE|Duel\.Remove/.test(r.lua)) gyBanishers.push(r);
    const revivesOrRecovers = /CATEGORY_SPECIAL_SUMMON|Duel\.SpecialSummon|CATEGORY_TOHAND|Duel\.SendtoHand/.test(r.lua);
    if (!revivesOrRecovers) continue;
    const isTyped =
      r.mentionedSetcodes.size > 0 ||
      r.mentionedRaceMask !== 0 ||
      r.mentionedAttrMask !== 0 ||
      r.mentionsPend ||
      r.mentionsTuner ||
      r.mentionedCodes.size > 0;
    const isGenericMonster = !isTyped && /TYPE_MONSTER|IsMonster/.test(r.lua);
    if (isTyped || isGenericMonster) {
      gyConsumers.push({ r, isTyped, isGenericMonster });
    }
  }

  const hasGenericGyConsumer = gyConsumers.some((c) => c.isGenericMonster);
  const gyTargetScores = {};
  for (const id of uniqAll) {
    const x = meta.get(id);
    if (!x) continue;
    const cap = Number(cardCapabilities[String(id)] || 0);
    let gScore = 0;
    if (gyActSet.has(x.name) || (cap & (1 << 4)) !== 0) gScore += 0.48;
    if ((banActSet.has(x.name) || /EVENT_REMOVE/.test(x.lua)) && gyBanishers.length > 0) gScore += 0.48;

    let typedMatch = false;
    for (const c of gyConsumers) {
      if (!c.isTyped || c.r.id === x.id) continue;
      const r = c.r;
      const codeHit = r.mentionedCodes.has(x.id) || (x.alias && r.mentionedCodes.has(x.alias));
      let scHit = false;
      if (!codeHit && r.mentionedSetcodes.size > 0 && x.scs.length > 0) {
        for (const scR of r.mentionedSetcodes) {
          for (const scX of x.scs) {
            if (setcodeMatches(scR, scX)) { scHit = true; break; }
          }
          if (scHit) break;
        }
      }
      const raceHit = (r.mentionedRaceMask & x.ra) !== 0;
      const attrHit = (r.mentionedAttrMask & x.at) !== 0;
      const pendHit = r.mentionsPend && x.isPend;
      const tunerHit = r.mentionsTuner && x.isTuner;
      if (codeHit || scHit || raceHit || attrHit || pendHit || tunerHit) {
        typedMatch = true;
        break;
      }
    }

    if (typedMatch) {
      gScore += 0.35 + 0.30 * (cardBridgeScores[x.name] || 0.30) + (bossFuelRules[x.name] ? 0.22 : 0.0);
    } else if (hasGenericGyConsumer && x.isMonster) {
      gScore += 0.20 + 0.35 * (cardBridgeScores[x.name] || 0.30) + (bossFuelRules[x.name] ? 0.12 : 0.0);
    }

    if (x.isHandtrap && !gyActSet.has(x.name) && !banActSet.has(x.name)) {
      gScore = Math.min(gScore, 0.12);
    }
    if (gScore < 0.04) gScore = 0.04;
    if (gScore > 1.0) gScore = 1.0;
    gyTargetScores[x.name] = Number(gScore.toFixed(4));
  }

  // Universal Settable Revival Trap -> Boss Target Mapping (zero card names!)
  const settableReviverTargets = {};
  const mzoneBossSet = new Set(
    Object.entries(ocgProfile.bossProfiles || {})
      .filter(([, bp]) => bp && bp.zone === "MZONE")
      .map(([nm]) => nm)
  );
  const settableMap = ocgProfile.settableDisruptions || {};
  for (const idA of uniqAll) {
    const a = meta.get(idA);
    if (!a) continue;
    const sd = settableMap[a.name];
    if (!sd || sd.kind === "trap-negate") continue;
    const actIdx = a.lua.indexOf("EFFECT_TYPE_ACTIVATE");
    if (actIdx < 0) continue;
    const actBlock = a.lua.slice(Math.max(0, actIdx - 250), actIdx + 400);
    if (!/CATEGORY_SPECIAL_SUMMON/.test(actBlock)) continue;
    if (/IsPlayerCanSpecialSummonMonster/.test(a.lua)) continue;
    const fromGy = /LOCATION_GRAVE/.test(a.lua);
    const fromRem = /LOCATION_REMOVED/.test(a.lua);
    if (!fromGy && !fromRem) continue;
    const targetSet = new Set();
    for (const idB of uniqAll) {
      if (idB === idA) continue;
      const b = meta.get(idB);
      if (!b || !b.isMonster || !mzoneBossSet.has(b.name)) continue;
      const codeHit = a.mentionedCodes.has(idB) || (b.alias && a.mentionedCodes.has(b.alias));
      let scHit = false;
      if (!codeHit && a.mentionedSetcodes.size > 0 && b.scs.length > 0) {
        for (const scA of a.mentionedSetcodes) {
          for (const scB of b.scs) {
            if (setcodeMatches(scA, scB)) { scHit = true; break; }
          }
          if (scHit) break;
        }
      }
      const raceHit = (a.mentionedRaceMask & b.ra) !== 0;
      const attrHit = (a.mentionedAttrMask & b.at) !== 0;
      const pendHit = a.mentionsPend && b.isPend;
      const tunerHit = a.mentionsTuner && b.isTuner;
      if (codeHit || scHit || raceHit || attrHit || pendHit || tunerHit) {
        targetSet.add(b.name);
      }
    }
    if (targetSet.size > 0) {
      settableReviverTargets[a.name] = { fromGy, fromRem, targets: [...targetSet] };
    }
  }

  return { cardBridgeScores, directBridgeTargets, gyTargetScores, settableReviverTargets };
}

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
  const turnLockingEffects = [];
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

    // 10. Universal Full Turn-Locking Optional Effects (e.g. Allied Code Talker @Ignister)
    // Purely Lua-derived: detects EFFECT_CANNOT_SPECIAL_SUMMON + RESET_PHASE|PHASE_END with NO SetTarget(
    // (excludes partial locks like "only Cyberse" or "only Fiends" or "except from Extra Deck").
    if (/EFFECT_CANNOT_SPECIAL_SUMMON/.test(lua) && /RESET_PHASE\s*[|+]\s*PHASE_END/.test(lua) && /EFFECT_TYPE_TRIGGER_O|EFFECT_TYPE_IGNITION|EFFECT_TYPE_QUICK_O/.test(lua)) {
      const lockRe = /SetCode\s*\(\s*EFFECT_CANNOT_SPECIAL_SUMMON\s*\)/g;
      let lm;
      let isFullTurnLock = false;
      while ((lm = lockRe.exec(lua)) !== null) {
        const win = lua.slice(Math.max(0, lm.index - 40), lm.index + 260);
        if (!/SetTarget\s*\(/.test(win)) { isFullTurnLock = true; break; }
      }
      if (isFullTurnLock) turnLockingEffects.push({ id, name });
    }
  }

  const { cardBridgeScores, directBridgeTargets, gyTargetScores, settableReviverTargets } = buildDeckBridgeGraph(
    uniqMain, uniqExtra, ocgCards, ocgScripts, cardCapabilities, ocgProfile, bossFuelRules
  );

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
    turnLockingEffects: dedup(turnLockingEffects),
    cardCapabilities,
    cardBridgeScores,
    directBridgeTargets,
    gyTargetScores,
    settableReviverTargets,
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
    turnLockingEffects: uniProf.turnLockingEffects.map((x) => x.name),
    g2Breakers: uniProf.g2Breakers.map((x) => x.name),
    bossFuelRules: uniProf.bossFuelRules,
    cardCapabilities: uniProf.cardCapabilities,
    cardBridgeScores: uniProf.cardBridgeScores,
    directBridgeTargets: uniProf.directBridgeTargets,
    gyTargetScores: uniProf.gyTargetScores,
    settableReviverTargets: uniProf.settableReviverTargets,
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
  const bEntries = Object.entries(prof.cardBridgeScores || {}).sort((a, b) => b[1] - a[1]);
  console.log(`  Bridge Top-6: ${bEntries.slice(0, 6).map(([n, v]) => `${n} (${v.toFixed(3)})`).join(", ")}`);
  console.log(`  Bridge Bottom-4: ${bEntries.slice(-4).map(([n, v]) => `${n} (${v.toFixed(3)})`).join(", ")}`);
  console.log(`  Direct Bridge Sources: ${Object.keys(prof.directBridgeTargets || {}).length}`);
}
