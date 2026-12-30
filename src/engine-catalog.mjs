// Brew-Zero Modular Engine & Archetype Synergy Catalog
// Automatically inspects an immutable seed core (4-10+ cards), extracts DNA (setcodes, Race, Attribute,
// Levels, Lua locks), discovers legal same-archetype cards across ocg-cards.json, scores 14 atomic
// Main+Extra modular engine packages, and assembles legal banlist-compliant candidate shells!
//
// CLI self-test:
//   node src/engine-catalog.mjs --core "Witchcrafter Schmietta:3,Witchcrafter Creation:3,Witchcrafter Vice-Madame:1"

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseYdkText } from "./ydk-importer.mjs";
import { loadBanlist, getCardLimit, validateDeckLegality } from "./md-banlist.mjs";
import { loadSynergyGraph, queryRelatedAndBridges, canDeckSummonExtraCard, getLuaSetConstMap } from "./synergy-graph.mjs";
import { scoreExplorationPrior, getMatchingVerifiedBridges } from "./brew-knowledge.mjs";
import { synthesizeGoalPackages } from "./goal-package-synthesizer.mjs";
import { isActiveEngineStarter, checkTargetClosure, extractDeckQueries } from "./deck-invariants.mjs";
import { T1_SPENDABLE_HT_IDS } from "./universal-deck-profiler.mjs";
import {
  classifyCardRole,
  extractCardMechanics,
  loadEngineIndex,
  DEFAULT_INDEX_PATH,
  RACE_CODE_TO_TAG,
  ATTR_CODE_TO_TAG,
} from "./autonomous-engine-miner.mjs";

let _cachedMdmArchive = null;
export function loadMdmArchive() {
  if (_cachedMdmArchive) return _cachedMdmArchive;
  const p = path.join(ROOT, "data", "mdm-engines-archive.json");
  if (fs.existsSync(p)) {
    try { _cachedMdmArchive = JSON.parse(fs.readFileSync(p, "utf8")); return _cachedMdmArchive; } catch {}
  }
  _cachedMdmArchive = { engines: [], hybridPairings: {} };
  return _cachedMdmArchive;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const TYPE_MONSTER = 0x1;
const TYPE_SPELL   = 0x2;
const TYPE_TRAP    = 0x4;
const TYPE_NORMAL  = 0x10;
const TYPE_FUSION  = 0x40;
const TYPE_TUNER   = 0x1000;
const TYPE_SYNCHRO = 0x2000;
const TYPE_XYZ     = 0x800000;
const TYPE_LINK    = 0x4000000;
const TYPE_EXTRA_MASK = TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK;

const RACE_SPELLCASTER = 0x2;
const RACE_FIEND       = 0x8;
const RACE_DRAGON      = 0x2000;
const ATTR_LIGHT       = 0x10;
const ATTR_DARK        = 0x20;

function readLua(id, ocgScripts) {
  const p = ocgScripts?.[`c${id}.lua`];
  if (!p || !fs.existsSync(p)) return "";
  try { return fs.readFileSync(p, "utf8"); } catch { return ""; }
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

function makeDeckItem(id, count, ocgCards, ocgScripts, extraProps = {}) {
  const c = ocgCards[String(id)];
  if (!c) return null;
  const t = Number(c.t || 0);
  return {
    id: Number(id),
    name: c.n,
    count: Math.max(1, count),
    cardType: classifyCardType(t),
    level: Number(c.lv || 0),
    artFile: `${id}.jpg`,
    hasLua: Boolean(ocgScripts?.[`c${id}.lua`]),
    ...extraProps,
  };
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
  if (nameIdx.has(low)) return nameIdx.get(low);
  return 0;
}

function parseRaBigInt(ra) {
  try { return BigInt(ra || "0"); } catch { return 0n; }
}

export function parseSeedCore(coreArg, coreYdkPath, ocgCards, ocgScripts, banlist) {
  const nameIdx = buildNameIndex(ocgCards);
  const rawEntries = [];
  const warnings = [];

  if (coreYdkPath && fs.existsSync(coreYdkPath)) {
    const parsed = parseYdkText(fs.readFileSync(coreYdkPath, "utf8"));
    const cnt = new Map();
    for (const id of [...parsed.main, ...parsed.extra]) cnt.set(id, (cnt.get(id) || 0) + 1);
    for (const [id, n] of cnt.entries()) rawEntries.push({ id, minCount: n, maxCount: n, initialCount: n, flexible: false });
  } else {
    for (const tok of String(coreArg || "").split(",").map((s) => s.trim()).filter(Boolean)) {
      // Supported syntax:
      //   "Card"       -> min=1, max=banlistLimit, initial=min(2/1, limit), flexible=true (Brew-Zero tunes ratio!)
      //   "Card:0+"    -> min=0, max=banlistLimit, initial=1, flexible=true (optional strong hint)
      //   "Card:1+"    -> min=1, max=banlistLimit, initial=1, flexible=true
      //   "Card:2+"    -> min=2, max=banlistLimit, initial=2, flexible=true
      //   "Card:2="    -> min=2, max=2, initial=2, flexible=false (exact pin)
      //   "Card:3"     -> min=3, max=3, initial=3, flexible=false (exact pin)
      //   "Card:1"     -> min=1, max=banlistLimit, initial=1, flexible=true (unless ED or forced '=')
      const m = /^(.+?)(?::(\d+)([+=])?)?$/.exec(tok);
      if (!m) continue;
      const nm = m[1].trim();
      const id = resolveName(nm, nameIdx, ocgCards);
      if (!id) { warnings.push(`Unresolved seed card: "${nm}"`); continue; }
      const c = ocgCards[String(id)];
      const isExtra = (Number(c?.t || 0) & TYPE_EXTRA_MASK) !== 0;
      const lim = getCardLimit(id, banlist, ocgCards);
      if (lim <= 0) {
        warnings.push(`Seed card forbidden by banlist (${banlist?.name || "active"}): ${c?.n || nm}`);
        continue;
      }

      const numStr = m[2];
      const mod = m[3] || "";
      let minCount, maxCount, initialCount, flexible;

      if (numStr === undefined) {
        // Bare card name: include >=1, let Brew-Zero choose optimal ratio!
        minCount = 1;
        maxCount = lim;
        initialCount = isExtra ? 1 : Math.min(2, lim);
        flexible = lim > minCount;
      } else {
        const n = Math.max(0, Math.min(3, Number(numStr)));
        if (mod === "=") {
          const pinned = Math.max(1, Math.min(n, lim));
          minCount = pinned;
          maxCount = pinned;
          initialCount = pinned;
          flexible = false;
        } else if (mod === "+" || (n === 1 && !isExtra)) {
          minCount = Math.min(n, lim);
          maxCount = lim;
          initialCount = Math.max(1, minCount);
          flexible = maxCount > minCount;
        } else {
          const pinned = Math.max(1, Math.min(n, lim));
          minCount = pinned;
          maxCount = pinned;
          initialCount = pinned;
          flexible = false;
        }
      }
      rawEntries.push({ id, minCount, maxCount, initialCount, flexible });
    }
  }

  const main = [];
  const extra = [];
  const lockedMap = new Map();
  const maxLockMap = new Map();
  const flexibleCards = [];
  const seen = new Set();

  for (const e of rawEntries) {
    const c = ocgCards[String(e.id)];
    if (!c) continue;
    const lim = getCardLimit(e.id, banlist, ocgCards);
    if (lim <= 0) {
      warnings.push(`Seed card forbidden by banlist (${banlist?.name || "active"}): ${c.n}`);
      continue;
    }
    const minC = Math.min(e.minCount, lim);
    const maxC = Math.max(minC, Math.min(e.maxCount, lim));
    const initC = Math.max(minC === 0 ? 1 : minC, Math.min(e.initialCount, maxC));
    if (!ocgScripts?.[`c${e.id}.lua`]) warnings.push(`Missing Lua script for ${c.n} (${e.id})`);

    const key = c.n.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const isExtra = (Number(c.t || 0) & TYPE_EXTRA_MASK) !== 0;
    const item = makeDeckItem(e.id, initC, ocgCards, ocgScripts, {
      minCount: minC,
      maxCount: maxC,
      flexible: Boolean(e.flexible && maxC > minC),
      locked: true,
    });
    if (isExtra) extra.push(item);
    else main.push(item);
    lockedMap.set(key, minC);
    maxLockMap.set(key, maxC);
    if (item.flexible) flexibleCards.push({ id: e.id, name: c.n, isExtra, minCount: minC, maxCount: maxC });
  }

  return { main, extra, lockedMap, maxLockMap, flexibleCards, warnings };
}

let _cachedSetcodeCounts = null;
function getSetcodeMemberCounts(ocgCards) {
  if (_cachedSetcodeCounts) return _cachedSetcodeCounts;
  const counts = new Map();
  for (const c of Object.values(ocgCards || {})) {
    if (!c || c.al || !c.n) continue;
    for (const sc of c.sc || []) {
      const base = Number(sc) & 0xfff;
      if (base > 0) counts.set(base, (counts.get(base) || 0) + 1);
    }
  }
  _cachedSetcodeCounts = counts;
  return counts;
}

function extractSummonLocksFromLua(lua) {
  const raceLocks = new Set();
  const attrLocks = new Set();
  const extraTypeLocks = new Set();
  if (!lua || !/EFFECT_CANNOT_SPECIAL_SUMMON/.test(lua)) {
    return { raceLocks, attrLocks, extraTypeLocks };
  }
  const fnBodies = new Map();
  const fnRe = /function\s+s\.([A-Za-z0-9_]+)\s*\([^)]*\)([\s\S]*?)^end\b/gm;
  let fm;
  while ((fm = fnRe.exec(lua)) !== null) fnBodies.set(fm[1], fm[2]);

  const idxRe = /EFFECT_CANNOT_SPECIAL_SUMMON/g;
  let match;
  while ((match = idxRe.exec(lua)) !== null) {
    const start = Math.max(0, match.index - 80);
    const regIdx = lua.indexOf("RegisterEffect", match.index);
    const end = regIdx > match.index ? Math.min(regIdx + 20, match.index + 520) : Math.min(lua.length, match.index + 480);
    const slice = lua.slice(start, end);
    // Skip opponent-only locks: SetTargetRange(0,1) without self-target (1,0 or 1,1)
    if (/SetTargetRange\s*\(\s*0\s*,\s*1\s*\)/.test(slice) && !/SetTargetRange\s*\(\s*1\s*,/.test(slice)) continue;
    // Skip pure player-count/no-SS locks targeting nobody with a filter
    let targetBody = "";
    const inlineMatch = /SetTarget\s*\(\s*function\s*\([^)]*\)([\s\S]*?)end\s*\)/.exec(slice);
    if (inlineMatch) {
      targetBody = inlineMatch[1];
    } else {
      const namedMatch = /SetTarget\s*\(\s*s\.([A-Za-z0-9_]+)\s*\)/.exec(slice);
      if (namedMatch && fnBodies.has(namedMatch[1])) {
        targetBody = fnBodies.get(namedMatch[1]);
      }
    }
    if (!targetBody) continue;
    for (const m of targetBody.matchAll(/(?:IsRace|IsOriginalRace)\s*\([^)]*RACE_([A-Z0-9_]+)/gi)) {
      if (m[1]) raceLocks.add(m[1].toUpperCase().replace(/_/g, ""));
    }
    if (/(?:IsAttribute|IsOriginalAttribute)\s*\([^)]*ATTRIBUTE_DARK/i.test(targetBody)) attrLocks.add("DARK");
    if (/(?:IsAttribute|IsOriginalAttribute)\s*\([^)]*ATTRIBUTE_LIGHT/i.test(targetBody)) attrLocks.add("LIGHT");
    if (/(?:IsAttribute|IsOriginalAttribute)\s*\([^)]*ATTRIBUTE_FIRE/i.test(targetBody)) attrLocks.add("FIRE");
    if (/(?:IsAttribute|IsOriginalAttribute)\s*\([^)]*ATTRIBUTE_WATER/i.test(targetBody)) attrLocks.add("WATER");
    if (/(?:IsAttribute|IsOriginalAttribute)\s*\([^)]*ATTRIBUTE_WIND/i.test(targetBody)) attrLocks.add("WIND");
    if (/(?:IsAttribute|IsOriginalAttribute)\s*\([^)]*ATTRIBUTE_EARTH/i.test(targetBody)) attrLocks.add("EARTH");
    if (/(?:IsType|IsOriginalType)\s*\([^)]*TYPE_FUSION/i.test(targetBody) && /IsLocation\s*\(\s*LOCATION_EXTRA\s*\)/i.test(targetBody)) extraTypeLocks.add("FUSION");
    if (/(?:IsType|IsOriginalType)\s*\([^)]*TYPE_SYNCHRO/i.test(targetBody) && /IsLocation\s*\(\s*LOCATION_EXTRA\s*\)/i.test(targetBody)) extraTypeLocks.add("SYNCHRO");
    if (/(?:IsType|IsOriginalType)\s*\([^)]*TYPE_XYZ/i.test(targetBody) && /IsLocation\s*\(\s*LOCATION_EXTRA\s*\)/i.test(targetBody)) extraTypeLocks.add("XYZ");
    if (/(?:IsType|IsOriginalType)\s*\([^)]*TYPE_LINK/i.test(targetBody) && /IsLocation\s*\(\s*LOCATION_EXTRA\s*\)/i.test(targetBody)) extraTypeLocks.add("LINK");
  }
  return { raceLocks, attrLocks, extraTypeLocks };
}

export function analyzeSeedCoreDna(seedCore, ocgCards, ocgScripts) {
  const setcodes = new Map(); // base12 -> count
  const mainSetcodes = new Map();
  const extraSetcodes = new Map();
  const monsterSetcodes = new Set();
  const races = new Map();
  const attributes = new Map();
  const levels = new Map();
  let hasTuner = false;
  let spellCount = 0;
  let mainTotal = 0;
  let hasSelfDestroy = false;
  let usesGy = false;
  let usesDiscard = false;
  let hasNormalMonsters = false;
  let hasNormalTraps = false;
  let hasPendulums = false;
  let hasHighAtk3000 = 0;
  let hasLowDef1500 = 0;
  let hasLowAtk1500 = 0;
  let discardsForEffect = false;
  let triggersOnSpellActivation = false;
  let spellStarterCount = 0;
  let freeSsStarterCount = 0;
  let nsDependentStarterCount = 0;
  const banishesFromExtraRaces = new Set();
  const raceLocks = new Set();
  const attrLocks = new Set();
  const extraTypeLocks = new Set();
  const extraTypeLockCounts = new Map();
  const raceTagsSet = new Set();
  const attrTagsSet = new Set();
  const coreNamesLower = [];

  for (const item of [...seedCore.main, ...seedCore.extra]) {
    const c = ocgCards[String(item.id)];
    if (!c) continue;
    coreNamesLower.push(String(c.n || "").toLowerCase());
    const t = Number(c.t || 0);
    const isExtra = (t & TYPE_EXTRA_MASK) !== 0;
    const isMon = (t & TYPE_MONSTER) !== 0;
    if (!isExtra) {
      mainTotal += item.count;
      if (t & TYPE_SPELL) spellCount += item.count;
      if (isMon && (t & TYPE_NORMAL)) hasNormalMonsters = true;
      if ((t & TYPE_TRAP) && ((t & 0x60000) === 0)) hasNormalTraps = true;
      if (t & 0x1000000) hasPendulums = true;
      if (isMon && Number(c.ak ?? c.atk ?? -1) >= 3000) hasHighAtk3000 += item.count;
      if (isMon && Number(c.df ?? c.def ?? 9999) >= 0 && Number(c.df ?? c.def ?? 9999) <= 1500) hasLowDef1500 += item.count;
      if (isMon && Number(c.ak ?? c.atk ?? 9999) >= 0 && Number(c.ak ?? c.atk ?? 9999) <= 1500) hasLowAtk1500 += item.count;
    }
    for (const sc of c.sc || []) {
      const base = Number(sc) & 0xfff;
      if (base > 0) {
        setcodes.set(base, (setcodes.get(base) || 0) + item.count);
        if (isExtra) extraSetcodes.set(base, (extraSetcodes.get(base) || 0) + item.count);
        else mainSetcodes.set(base, (mainSetcodes.get(base) || 0) + item.count);
        if (isMon) monsterSetcodes.add(base);
      }
    }
    if (isMon) {
      const ra = parseRaBigInt(c.ra);
      if (ra > 0n) {
        races.set(ra.toString(), (races.get(ra.toString()) || 0) + item.count);
        const rt = RACE_CODE_TO_TAG[ra.toString()];
        if (rt && !isExtra) raceTagsSet.add(rt);
      }
      const at = Number(c.at || 0);
      if (at > 0) {
        attributes.set(at, (attributes.get(at) || 0) + item.count);
        const atag = ATTR_CODE_TO_TAG[at];
        if (atag && !isExtra) attrTagsSet.add(atag);
      }
      const lv = Number(c.lv || 0) & 0xff;
      if (lv > 0 && !isExtra) levels.set(lv, (levels.get(lv) || 0) + item.count);
      if (t & TYPE_TUNER) hasTuner = true;
    }

    const mech = extractCardMechanics(item.id, ocgCards, ocgScripts);
    const rInfo = classifyCardRole(item.id, ocgCards, ocgScripts);
    if (mech) {
      if (mech.discardsForEffect) discardsForEffect = true;
      if (mech.triggersOnSpellActivation) triggersOnSpellActivation = true;
      for (const r of mech.banishesFromExtraRaces) banishesFromExtraRaces.add(r);
      if (!isExtra && rInfo.role === "ROTA_STARTER") {
        if (t & TYPE_SPELL) spellStarterCount += item.count;
        else if (rInfo.ioHints.handOrGySs) freeSsStarterCount += item.count;
        else nsDependentStarterCount += item.count;
      }
    }

    const lua = readLua(item.id, ocgScripts);
    if (/CATEGORY_DESTROY/.test(lua) && /LOCATION_ONFIELD|LOCATION_MZONE|LOCATION_HAND/.test(lua)) hasSelfDestroy = true;
    if (/LOCATION_GRAVE/.test(lua)) usesGy = true;
    if (/DiscardHand|REASON_DISCARD|CATEGORY_HANDES/.test(lua)) usesDiscard = true;
    const cardLocks = extractSummonLocksFromLua(lua);
    for (const r of cardLocks.raceLocks) raceLocks.add(r);
    for (const a of cardLocks.attrLocks) attrLocks.add(a);
    for (const x of cardLocks.extraTypeLocks) {
      extraTypeLocks.add(x);
      if (!isExtra) extraTypeLockCounts.set(x, (extraTypeLockCounts.get(x) || 0) + (item.count || 1));
    }
  }

  const isSpellcaster = (races.get(String(RACE_SPELLCASTER)) || 0) > 0;
  const isFiend = (races.get(String(RACE_FIEND)) || 0) > 0;
  const isDragon = (races.get(String(RACE_DRAGON)) || 0) > 0;
  const isLight = (attributes.get(ATTR_LIGHT) || 0) > 0;
  const isDark = (attributes.get(ATTR_DARK) || 0) > 0;

  const scMemberCounts = getSetcodeMemberCounts(ocgCards);
  let primarySetcodes = [...mainSetcodes.entries()].sort((a, b) => b[1] - a[1]).map(([sc]) => sc);
  const hasSpecificSc = primarySetcodes.some((sc) => (scMemberCounts.get(sc) || 0) <= 60);
  if (hasSpecificSc) {
    // Suppress mega-umbrella setcodes (e.g. 0x46 "Fusion": 168 full / 110 official-only) that appear only on Spells/Traps, not core Monsters
    primarySetcodes = primarySetcodes.filter((sc) => !((scMemberCounts.get(sc) || 0) > 60 && !monsterSetcodes.has(sc)));
  }
  const edOnlySetcodes = [...extraSetcodes.entries()].filter(([sc]) => !mainSetcodes.has(sc)).sort((a, b) => b[1] - a[1]).map(([sc]) => sc);
  const totalStarters = spellStarterCount + freeSsStarterCount + nsDependentStarterCount;
  const coreNeedsNs = totalStarters > 0 ? (nsDependentStarterCount / totalStarters) >= 0.55 : false;
  const spamsDark = (attributes.get(ATTR_DARK) || 0) >= 3;

  return {
    setcodes: [...primarySetcodes, ...edOnlySetcodes],
    primarySetcodes,
    edOnlySetcodes,
    races: Object.fromEntries(races),
    raceTags: [...raceTagsSet],
    attributes: Object.fromEntries(attributes),
    attrTags: [...attrTagsSet],
    levels: Object.fromEntries(levels),
    coreNamesLower,
    hasTuner,
    isSpellHeavy: mainTotal > 0 && spellCount / mainTotal >= 0.30,
    isSpellcaster,
    isFiend,
    isDragon,
    isLight,
    isDark,
    spamsDark,
    coreNeedsNs,
    hasNormalMonsters,
    hasNormalTraps,
    hasPendulums,
    hasHighAtk3000,
    hasLowDef1500,
    hasLowAtk1500,
    discardsForEffect,
    triggersOnSpellActivation,
    banishesFromExtraRaces: [...banishesFromExtraRaces],
    hasSelfDestroy,
    usesGy,
    usesDiscard,
    locks: {
      raceLocks: [...raceLocks],
      attrLocks: [...attrLocks],
      extraTypeLocks: [...extraTypeLocks],
      extraTypeLockCounts: Object.fromEntries(extraTypeLockCounts),
    },
  };
}

export function discoverArchetypeCards(coreDna, seedCore, ocgCards, ocgScripts, banlist) {
  const primarySet = new Set(coreDna.primarySetcodes || []);
  const edOnlySet = new Set(coreDna.edOnlySetcodes || []);
  // Search primary Main-Deck setcodes first (fall back to ED setcodes ONLY when Main Deck has none!)
  const scSet = primarySet.size > 0 ? primarySet : new Set(coreDna.setcodes || []);
  if (scSet.size === 0) return { mainCandidates: [], extraCandidates: [] };
  const seedNames = new Set([...seedCore.main, ...seedCore.extra].map((c) => c.name.toLowerCase()));
  const mainCands = [];
  const extraCands = [];

  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if (!c || c.al || !c.n) continue;
    const id = Number(idStr);
    const t = Number(c.t || 0);
    if ((t & (TYPE_MONSTER | TYPE_SPELL | TYPE_TRAP)) === 0) continue;
    if ((t & TYPE_NORMAL) !== 0) continue;
    if (!ocgScripts?.[`c${id}.lua`]) continue;
    const cardScs = (c.sc || []).map((sc) => Number(sc) & 0xfff);
    const isPrimary = cardScs.some((sc) => scSet.has(sc));
    if (!isPrimary) continue;
    const lim = getCardLimit(id, banlist, ocgCards);
    if (lim <= 0) continue;
    if (seedNames.has(c.n.toLowerCase())) continue;

    const rInfo = classifyCardRole(id, ocgCards, ocgScripts, { setcodeSize: 6 });
    if (rInfo.isNoise) continue;
    const isExtra = (t & TYPE_EXTRA_MASK) !== 0;
    const lv = Number(c.lv || 0) & 0xff;
    let roleScore = rInfo.roleScore + 45;
    if (primarySet.size > 0 && cardScs.every((sc) => !primarySet.has(sc)) && cardScs.some((sc) => edOnlySet.has(sc))) roleScore -= 90;

    const suggestedCopies = isExtra
      ? Math.min(lim, rInfo.suggestedCopies)
      : Math.min(lim, rInfo.role === "SEARCHABLE_TRAP_PAYOFF" ? 1 : rInfo.suggestedCopies);
    const entry = {
      id, name: c.n, score: roleScore, limit: lim, suggestedCopies,
      role: rInfo.role, isExtra, cardType: classifyCardType(t), level: lv,
    };
    if (isExtra) extraCands.push(entry);
    else mainCands.push(entry);
  }

  mainCands.sort((a, b) => b.score - a.score);
  extraCands.sort((a, b) => b.score - a.score);
  return { mainCandidates: mainCands.slice(0, 28), extraCandidates: extraCands.slice(0, 14) };
}

const RAW_PACKAGES = [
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
    id: "fiendsmith",
    label: "Fiendsmith",
    tags: ["fiend", "light", "gy", "link", "xyz", "discard", "destroy"],
    main: [
      { name: "Fiendsmith Engraver", count: 2 },
      { name: "Fiendsmith's Sanct", count: 1 },
      { name: "Lacrima the Crimson Tears", count: 1 },
    ],
    extra: [
      { name: "Fiendsmith's Requiem", count: 1 },
      { name: "Fiendsmith's Sequence", count: 1 },
      { name: "Fiendsmith's Lacrima", count: 1 },
      { name: "Moon of the Closed Heaven", count: 1 },
      { name: "D/D/D Wave High King Caesar", count: 1 },
    ],
  },
  {
    id: "buio-mutiny",
    label: "Buio / Mutiny in the Sky",
    tags: ["fiend", "light", "dark", "fusion", "gy", "destroy"],
    main: [
      { name: "Buio the Dawn's Light", count: 2 },
      { name: "Mutiny in the Sky", count: 1 },
    ],
    extra: [
      { name: "Luce the Dusk's Dark", count: 1 },
    ],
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
    id: "bystial",
    label: "Bystial",
    tags: ["dragon", "dark", "light", "gy", "synchro"],
    main: [
      { name: "Bystial Magnamhut", count: 1 },
      { name: "Bystial Druiswurm", count: 1 },
      { name: "Bystial Baldrake", count: 1 },
      { name: "Bystial Saronir", count: 1 },
    ],
    extra: [
      { name: "Chaos Angel", count: 1 },
    ],
  },
  {
    id: "unchained",
    label: "Unchained",
    tags: ["fiend", "dark", "destroy", "link", "gy"],
    main: [
      { name: "Unchained Twins - Aruha", count: 2 },
      { name: "Unchained Soul of Sharvara", count: 2 },
      { name: "Abomination's Prison", count: 2 },
      { name: "Escape of the Unchained", count: 1 },
    ],
    extra: [
      { name: "Unchained Soul Lord of Yama", count: 1 },
      { name: "Unchained Soul of Rage", count: 1 },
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
    extra: [
      { name: "The Zombie Vampire", count: 1 },
    ],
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
    id: "kashtira",
    label: "Kashtira",
    tags: ["body", "xyz", "free-ss", "board-breaker"],
    main: [
      { name: "Kashtira Unicorn", count: 2 },
      { name: "Kashtira Fenrir", count: 1 },
      { name: "Kashtira Birth", count: 1 },
    ],
    extra: [],
  },
  {
    id: "primite",
    label: "Primite",
    tags: ["spell", "dragon", "trap", "control"],
    main: [
      { name: "Primite Lordly Lode", count: 2 },
      { name: "Primite Drillbeam", count: 1 },
      { name: "Primite Imperial Dragon", count: 1 },
    ],
    extra: [],
  },
  {
    id: "adventure",
    label: "Adventure Token",
    tags: ["spell", "omni", "body", "discard"],
    main: [
      { name: "Rite of Aramesir", count: 1 },
      { name: "Water Enchantress of the Temple", count: 1 },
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
];

export function getModularEnginePackages(ocgCards, ocgScripts, banlist, opts = {}) {
  const idx = opts.engineIndex || loadEngineIndex(DEFAULT_INDEX_PATH, ocgCards, ocgScripts, banlist);
  const retestPruned = Boolean(opts.retestPruned);
  const resolved = [];
  for (const eng of idx.engines || []) {
    if (!retestPruned && eng.status === "pruned") continue;
    const main = [];
    for (const m of eng.main || []) {
      if (!m?.id || !ocgScripts?.[`c${m.id}.lua`]) continue;
      const lim = getCardLimit(m.id, banlist, ocgCards);
      if (lim <= 0) continue;
      const item = makeDeckItem(m.id, Math.min(m.count || 1, lim), ocgCards, ocgScripts, { pkg: eng.id });
      if (item) main.push(item);
    }
    const extra = [];
    for (const e of eng.extra || []) {
      if (!e?.id || !ocgScripts?.[`c${e.id}.lua`]) continue;
      const lim = getCardLimit(e.id, banlist, ocgCards);
      if (lim <= 0) continue;
      const item = makeDeckItem(e.id, Math.min(e.count || 1, lim), ocgCards, ocgScripts, { pkg: eng.id });
      if (item) extra.push(item);
    }
    if (main.length === 0) continue;
    resolved.push({
      id: eng.id,
      label: eng.label,
      source: eng.source || "meta-seed",
      setcode: eng.setcode || 0,
      tags: eng.tags || [],
      io: eng.io || {},
      engineQuality: Number(eng.engineQuality || 40),
      status: eng.status || "untested",
      trials: Number(eng.trials || 0),
      protectedExtra: eng.protectedExtra || [],
      main,
      extra,
    });
  }
  const seenIds = new Set(resolved.map((r) => r.id));
  let nameIdx = null;
  for (const raw of RAW_PACKAGES) {
    if (!raw?.id || seenIds.has(raw.id)) continue;
    if (!nameIdx) nameIdx = buildNameIndex(ocgCards);
    const main = [];
    for (const m of raw.main || []) {
      const id = resolveName(m.name, nameIdx, ocgCards);
      if (!id || !ocgScripts?.[`c${id}.lua`]) continue;
      const lim = getCardLimit(id, banlist, ocgCards);
      if (lim <= 0) continue;
      const item = makeDeckItem(id, Math.min(m.count || 1, lim), ocgCards, ocgScripts, { pkg: raw.id });
      if (item) main.push(item);
    }
    const extra = [];
    for (const e of raw.extra || []) {
      const id = resolveName(e.name, nameIdx, ocgCards);
      if (!id || !ocgScripts?.[`c${id}.lua`]) continue;
      const lim = getCardLimit(id, banlist, ocgCards);
      if (lim <= 0) continue;
      const item = makeDeckItem(id, Math.min(e.count || 1, lim), ocgCards, ocgScripts, { pkg: raw.id });
      if (item) extra.push(item);
    }
    if (main.length === 0) continue;
    resolved.push({
      id: raw.id,
      label: raw.label,
      source: "raw-package",
      setcode: raw.setcode || 0,
      tags: raw.tags || [],
      io: {},
      engineQuality: 65,
      status: "untested",
      trials: 0,
      protectedExtra: raw.protectedExtra || [],
      main,
      extra,
    });
    seenIds.add(raw.id);
  }
  return resolved;
}

export function getTangibleTechCandidates(coreDna, seedCore, deckObj, ocgCards, ocgScripts, banlist, opts = {}) {
  const idx = opts.engineIndex || loadEngineIndex(DEFAULT_INDEX_PATH, ocgCards, ocgScripts, banlist);
  const coreRaces = new Set();
  const raceEntries = Object.entries(coreDna?.races || {});
  const raceMap = { "1": "warrior", "2": "spellcaster", "4": "fairy", "8": "fiend", "16": "zombie", "32": "machine", "8192": "dragon", "16777216": "cyberse", "33554432": "illusion" };
  for (const [k, v] of raceEntries) if (v > 0 && raceMap[k]) coreRaces.add(raceMap[k]);
  const existing = new Set((deckObj?.mainDeck || []).map((c) => c.name.toLowerCase()));
  const out = [];
  for (const tc of Object.values(idx.techOnlyCards || {})) {
    if (!tc?.id || !tc.name || existing.has(tc.name.toLowerCase())) continue;
    const lim = getCardLimit(tc.id, banlist, ocgCards);
    if (lim <= 0) continue;
    let score = 0;
    const matchReasons = [];
    if (tc.isHandtrap) { score += 45; matchReasons.push("staple-ht"); }
    if ((tc.millsRaces || []).some((r) => coreRaces.has(r))) { score += 40; matchReasons.push("mills-core-race"); }
    if ((tc.searchesRaces || []).some((r) => coreRaces.has(r))) { score += 35; matchReasons.push("searches-core-race"); }
    if (coreDna?.hasSelfDestroy && tc.selfPop) { score += 25; matchReasons.push("self-destroy-synergy"); }
    if (tc.extraNs && tc.race && coreRaces.has(tc.race)) { score += 30; matchReasons.push("extra-ns-core-race"); }
    if (score >= 30) out.push({ ...tc, limit: lim, score, matchReasons });
  }
  out.sort((a, b) => (b.score - a.score) || ((b.roleScore || 0) - (a.roleScore || 0)));
  return out.slice(0, 24);
}

export function getProtectedExtraNames(deckObj, packages) {
  const prot = new Set();
  const mainSet = new Set((deckObj?.mainDeck || []).map((c) => c.name.toLowerCase()));
  const installedIds = new Set(deckObj?.packagesUsed || []);
  for (const pkg of packages || []) {
    const hits = (pkg.main || []).filter((m) => mainSet.has(m.name.toLowerCase())).length;
    const isInstalled = hits >= Math.min(2, (pkg.main || []).length) && (pkg.main || []).length > 0 || installedIds.has(pkg.id);
    if (!isInstalled) continue;
    installedIds.add(pkg.id);
    for (const nm of pkg.protectedExtra || []) prot.add(nm.toLowerCase());
    for (const pe of pkg.extra || []) {
      if (pe?.name) prot.add(pe.name.toLowerCase());
    }
  }
  for (const ed of deckObj?.extraDeck || []) {
    if (ed?.pkg && installedIds.has(ed.pkg) && ed?.name) {
      prot.add(ed.name.toLowerCase());
    }
  }
  return prot;
}

const LUA_RACE_NAME_TO_BIGINT = {
  RACE_WARRIOR: 1n, RACE_SPELLCASTER: 2n, RACE_FAIRY: 4n, RACE_FIEND: 8n,
  RACE_ZOMBIE: 16n, RACE_MACHINE: 32n, RACE_AQUA: 64n, RACE_PYRO: 128n,
  RACE_ROCK: 256n, RACE_WINGEDBEAST: 512n, RACE_PLANT: 1024n, RACE_INSECT: 2048n,
  RACE_THUNDER: 4096n, RACE_DRAGON: 8192n, RACE_BEAST: 16384n, RACE_BEASTWARRIOR: 32768n,
  RACE_DINOSAUR: 65536n, RACE_FISH: 131072n, RACE_SEASERPENT: 262144n, RACE_REPTILE: 524288n,
  RACE_PSYCHIC: 1048576n, RACE_WYRM: 8388608n, RACE_CYBERSE: 16777216n, RACE_ILLUSION: 33554432n,
};
const LUA_ATTR_NAME_TO_INT = {
  ATTRIBUTE_EARTH: 1, ATTRIBUTE_WATER: 2, ATTRIBUTE_FIRE: 4,
  ATTRIBUTE_WIND: 8, ATTRIBUTE_LIGHT: 16, ATTRIBUTE_DARK: 32,
};

let _cachedGenericSearchers = null;
function getGenericSearcherCatalog(ocgCards, ocgScripts) {
  if (_cachedGenericSearchers) return _cachedGenericSearchers;
  const raceSearchers = [];
  const xyzRevealSearchers = [];
  const rank4XyzRaceSearchers = [];

  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if (!c || c.al || !c.n) continue;
    const id = Number(idStr);
    if (id >= 100000000) continue;
    const t = Number(c.t || 0);
    const sp = ocgScripts?.[`c${id}.lua`];
    if (!sp || /\\(?:rush|anime|unofficial|goat|proc|skill)\\/i.test(sp)) continue;
    const lua = readLua(id, ocgScripts);
    if (!lua) continue;

    // Pattern C (Extra Deck): Generic Rank-4 Xyz monster that searches a specific Race from Deck
    if ((t & TYPE_XYZ) !== 0 && (Number(c.lv || 0) & 0xff) === 4 && /CATEGORY_SEARCH/.test(lua) && /\bLOCATION_DECK\b/.test(lua)) {
      const fnBodyMatch = /function\s+s\.(?:thfilter|thtgfilter|filter|srchfilter)\s*\([^)]*\)([\s\S]*?)^end\b/m.exec(lua);
      const filt = fnBodyMatch ? fnBodyMatch[1] : "";
      if (filt && !/IsSetCard/.test(filt) && /IsRace\s*\(/.test(filt) && !/IsSetCard/.test(lua.slice(0, 600))) {
        const raceMask = [...filt.matchAll(/\b(RACE_[A-Z0-9_]+)\b/g)].reduce((acc, m) => acc | (LUA_RACE_NAME_TO_BIGINT[m[1]] || 0n), 0n);
        if (raceMask > 0n) {
          rank4XyzRaceSearchers.push({ id, name: c.n, raceMask });
        }
      }
      continue;
    }

    if ((t & TYPE_SPELL) === 0) continue;
    // Pattern B: Extra-Deck Xyz reveal searcher (e.g. Seventh Tachyon)
    if (/LOCATION_EXTRA/.test(lua) && /TYPE_XYZ/.test(lua) && /ConfirmCards/.test(lua) && /CATEGORY_SEARCH/.test(lua) && /GetRank/.test(lua)) {
      xyzRevealSearchers.push({ id, name: c.n });
      continue;
    }

    // Pattern A: Normal/Quick-Play Spell direct generic Race (+ optional Attr/Level) ROTA
    // Must be immediately activatable from hand (exclude Fusion spells whose search is a GY side-effect,
    // and exclude aux.exccon spells that cannot activate the turn they are sent to the GY!).
    if ((t & 0x40000) !== 0 || (t & 0xA0000) !== 0) continue; // exclude Equip/Field/Continuous
    if (!/CATEGORY_SEARCH/.test(lua) || !/\bLOCATION_DECK\b/.test(lua) || !/Duel\.SendtoHand/.test(lua)) continue;
    if (/IsSetCard/.test(lua)) continue;
    if (/Fusion\.CreateSummonEff|CATEGORY_FUSION_SUMMON|\baux\.exccon\b/.test(lua)) continue;
    const actIdx = lua.indexOf("EFFECT_TYPE_ACTIVATE");
    if (actIdx >= 0) {
      const regAfter = lua.indexOf("RegisterEffect", actIdx);
      const actSlice = lua.slice(Math.max(0, actIdx - 220), regAfter > actIdx ? regAfter : actIdx + 300);
      if (!/CATEGORY_SEARCH|CATEGORY_TOHAND/.test(actSlice)) continue;
    } else {
      continue;
    }
    // Extract search filter body (prefer named thfilter/filter)
    const fMatch = /function\s+s\.(?:thfilter|srchfilter|filter)\s*\([^)]*\)([\s\S]*?)^end\b/m.exec(lua);
    if (!fMatch) continue;
    const fBody = fMatch[1].replace(/--[^\n]*/g, "");
    if (/IsSetCard|IsCode|ListsCode|IsType\s*\([^)]*(?:TYPE_SPELL|TYPE_TRAP|TYPE_RITUAL|TYPE_NORMAL|TYPE_FLIP|TYPE_TOON|TYPE_SPIRIT|TYPE_GEMINI|TYPE_UNION)/.test(fBody)) continue;
    if (/CATEGORY_SPECIAL_SUMMON|CATEGORY_TOGRAVE|CATEGORY_DESTROY/.test(lua)) continue;
    // Skip complex/multi-condition spells with top-level disjunction or high cost (e.g. Tribute/Banish face-down)
    if (/\bor\b/.test(fBody.replace(/\([^()]*\)/g, ""))) continue;
    let raceMask = 0n;
    for (const m of fBody.matchAll(/\b(RACE_[A-Z0-9_]+)\b/g)) raceMask |= LUA_RACE_NAME_TO_BIGINT[m[1]] || 0n;
    if (raceMask === 0n) continue;
    let attrMask = 0;
    for (const m of fBody.matchAll(/\b(ATTRIBUTE_[A-Z]+)\b/g)) attrMask |= LUA_ATTR_NAME_TO_INT[m[1]] || 0;
    const lvBelow = /IsLevelBelow\s*\(\s*(\d+)\s*\)/.exec(fBody);
    const lvExact = /IsLevel\s*\(\s*(\d+)\s*\)/.exec(fBody);
    const lvAbove = /IsLevelAbove\s*\(\s*(\d+)\s*\)/.exec(fBody);
    const minLv = lvAbove ? Number(lvAbove[1]) : 1;
    const maxLv = lvBelow ? Number(lvBelow[1]) : (lvExact ? Number(lvExact[1]) : 12);
    const exactLv = lvExact ? Number(lvExact[1]) : 0;
    raceSearchers.push({ id, name: c.n, raceMask, attrMask, minLv, maxLv, exactLv });
  }

  _cachedGenericSearchers = { raceSearchers, xyzRevealSearchers, rank4XyzRaceSearchers };
  return _cachedGenericSearchers;
}

export function discoverGenericCoreSearchers(coreDna, seedCore, archMainCandidates, ocgCards, ocgScripts, banlist) {
  const cat = getGenericSearcherCatalog(ocgCards, ocgScripts);
  const seedNames = new Set([...(seedCore?.main || []), ...(seedCore?.extra || [])].map((c) => c.name.toLowerCase()));
  const archNames = new Set((archMainCandidates || []).map((c) => c.name.toLowerCase()));
  const primarySet = new Set(coreDna?.primarySetcodes || []);

  // Collect proactive core + primary-archetype Main Deck monsters to measure searcher hits
  const targetMonsters = [];
  const seenIds = new Set();
  for (const m of seedCore?.main || []) {
    const co = ocgCards?.[String(m.id)];
    if (!co || (Number(co.t || 0) & TYPE_MONSTER) === 0 || seenIds.has(Number(m.id))) continue;
    seenIds.add(Number(m.id));
    targetMonsters.push({ id: Number(m.id), c: co, isSeed: true });
  }
  for (const a of (archMainCandidates || []).slice(0, 12)) {
    const co = ocgCards?.[String(a.id)];
    if (!co || (Number(co.t || 0) & TYPE_MONSTER) === 0 || seenIds.has(Number(a.id))) continue;
    const scs = (co.sc || []).map((s) => Number(s) & 0xfff);
    if (primarySet.size > 0 && !scs.some((s) => primarySet.has(s))) continue;
    seenIds.add(Number(a.id));
    targetMonsters.push({ id: Number(a.id), c: co, isSeed: false });
  }

  const coreStarterCopies = (seedCore?.main || []).reduce((acc, m) => acc + Math.min(3, getCardLimit(m.id, banlist, ocgCards)), 0);
  const isSmallOrHitCore = coreStarterCopies <= 6;

  // Pattern A: Direct Race (+ Attr/Lv) ROTAs (Bonfire, ROTA, Fossil Dig, Cynet Mining, etc.)
  const genericSearchers = [];
  for (const gs of cat.raceSearchers) {
    if (seedNames.has(gs.name.toLowerCase()) || archNames.has(gs.name.toLowerCase())) continue;
    const lim = getCardLimit(gs.id, banlist, ocgCards);
    if (lim <= 0) continue;
    let seedMatches = 0;
    let totalMatches = 0;
    for (const tm of targetMonsters) {
      const ra = parseRaBigInt(tm.c.ra);
      const at = Number(tm.c.at || 0);
      const lv = Number(tm.c.lv || 0) & 0xff;
      if ((ra & gs.raceMask) === 0n) continue;
      if (gs.attrMask > 0 && (at & gs.attrMask) === 0) continue;
      if (gs.exactLv > 0 ? lv !== gs.exactLv : (lv < gs.minLv || lv > gs.maxLv)) continue;
      totalMatches++;
      if (tm.isSeed) seedMatches++;
    }
    const minNeed = isSmallOrHitCore ? 1 : 2;
    if (totalMatches >= minNeed && (seedMatches >= 1 || totalMatches >= 3)) {
      genericSearchers.push({
        id: gs.id,
        name: gs.name,
        score: 135 + seedMatches * 14 + totalMatches * 8,
        role: "ROTA_STARTER",
        limit: lim,
        suggestedCopies: lim,
        cardType: "Spell",
        level: 0,
        isGenericSearcher: true,
      });
    }
  }
  genericSearchers.sort((a, b) => b.score - a.score);

  // Pattern B: Extra-Deck Xyz Reveal Searchers (Seventh Tachyon + matching Number 101-107 reveal target)
  const genericSearcherBundles = [];
  const wantsXyzReveal = (coreDna?.locks?.extraTypeLocks || []).includes("XYZ")
    || ((seedCore?.extra || []).some((e) => (Number(ocgCards?.[String(e.id)]?.t || 0) & 0x800000) !== 0) && targetMonsters.filter((m) => m.isSeed).length >= 2);
  if (wantsXyzReveal && cat.xyzRevealSearchers.length > 0) {
    const lvCounts = new Map();
    for (const tm of targetMonsters) {
      const lv = Number(tm.c.lv || 0) & 0xff;
      if (lv >= 3 && lv <= 8) lvCounts.set(lv, (lvCounts.get(lv) || 0) + (tm.isSeed ? 2 : 1));
    }
    const domLv = [...lvCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
    if (domLv > 0) {
      const lvTargets = targetMonsters.filter((m) => (Number(m.c.lv || 0) & 0xff) === domLv);
      let bestReveal = null;
      let bestScore = 0;
      for (const [idStr, c] of Object.entries(ocgCards || {})) {
        if (!c || c.al || !c.n) continue;
        const id = Number(idStr);
        if (id >= 100000000 || (Number(c.t || 0) & 0x800000) === 0) continue;
        if ((Number(c.lv || 0) & 0xff) !== domLv) continue;
        if (!/^Number 10[1-7]:/i.test(c.n)) continue;
        if (getCardLimit(id, banlist, ocgCards) <= 0) continue;
        if (!ocgScripts?.[`c${id}.lua`]) continue;
        const xRa = parseRaBigInt(c.ra);
        const xAt = Number(c.at || 0);
        let hits = 0;
        let seedHits = 0;
        for (const tm of lvTargets) {
          const mRa = parseRaBigInt(tm.c.ra);
          const mAt = Number(tm.c.at || 0);
          if ((xRa > 0n && xRa === mRa) || (xAt > 0 && xAt === mAt)) {
            hits++;
            if (tm.isSeed) seedHits++;
          }
        }
        const sc = seedHits * 20 + hits * 5;
        if (sc > bestScore) { bestScore = sc; bestReveal = { id, name: c.n }; }
      }
      if (bestReveal) {
        for (const xr of cat.xyzRevealSearchers.slice(0, 1)) {
          if (seedNames.has(xr.name.toLowerCase())) continue;
          const lim = getCardLimit(xr.id, banlist, ocgCards);
          if (lim <= 0) continue;
          genericSearcherBundles.push({
            id: `gen-search-${xr.id}`,
            label: `${xr.name} (+${bestReveal.name})`,
            main: [makeDeckItem(xr.id, lim, ocgCards, ocgScripts)],
            extra: [makeDeckItem(bestReveal.id, 1, ocgCards, ocgScripts)],
          });
        }
      }
    }
  }

  return { genericSearchers: genericSearchers.slice(0, 4), genericSearcherBundles };
}

export function discoverRelatedAndBridgeCards(coreDna, seedCore, ocgCards, ocgScripts, banlist) {
  const graph = loadSynergyGraph(ocgCards, ocgScripts);
  const seedIds = [...seedCore.main, ...seedCore.extra].map((c) => c.id);
  const gRes = queryRelatedAndBridges(seedIds, graph, ocgCards, banlist);
  const archRes = discoverArchetypeCards(coreDna, seedCore, ocgCards, ocgScripts, banlist);
  const primarySet = new Set(coreDna.primarySetcodes || []);
  const edOnlySet = new Set(coreDna.edOnlySetcodes || []);
  const seedNames = new Set([...seedCore.main, ...seedCore.extra].map((c) => c.name.toLowerCase()));

  // Build valid target probe pool for script-level target closure filtering
  // (blocks Absorb Fusion -> SET_GEM_KNIGHT, Fusion Sage -> CARD_POLYMERIZATION, etc.!)
  const validProbeIds = new Set([
    ...(seedCore.main || []).map((c) => Number(c.id)),
    ...(archRes.mainCandidates || []).map((c) => Number(c.id)),
  ]);

  // Merge Yugipedia-style Tier-1 related cards + primary archetype cards, then RANK BY FUNCTIONAL LUA ROLE!
  const seen = new Set();
  const mergedMain = [];
  for (const raw of [...archRes.mainCandidates, ...gRes.relatedMain]) {
    const k = String(raw?.name || "").toLowerCase();
    if (!k || seen.has(k) || seedNames.has(k)) continue;
    seen.add(k);
    const c = ocgCards?.[String(raw.id)];
    const lim = getCardLimit(raw.id, banlist, ocgCards);
    if (!c || lim <= 0) continue;
    const cardScs = (c.sc || []).map((sc) => Number(sc) & 0xfff);
    // Exclude cards belonging exclusively to ED-only splashed setcodes (e.g. D/D from splashed Caesar)
    if (primarySet.size > 0 && cardScs.length > 0 && cardScs.every((sc) => !primarySet.has(sc)) && cardScs.some((sc) => edOnlySet.has(sc))) continue;
    // Exclude foreign-archetype reactive monsters (e.g. Meklord Emperor Wisel [0x13, 0x17] sneaking into Synchron via broad 0x17!).
    const rInfo = classifyCardRole(raw.id, ocgCards, ocgScripts, { setcodeSize: 6 });
    if (rInfo.isNoise) continue;
    // Script-level target closure: if card has strict Deck-search/set queries, require >= 1 match in validProbeIds!
    const deckQueries = extractDeckQueries(raw.id, ocgCards, ocgScripts);
    const strictQueries = deckQueries.filter((q) => q.strictTargetRequired);
    if (strictQueries.length > 0) {
      const hasAnyLiveTarget = strictQueries.some((q) => {
        for (const pid of validProbeIds) {
          if (q.matchesCard(pid)) return true;
        }
        return false;
      });
      if (!hasAnyLiveTarget) continue;
    }
    const hasForeignSc = primarySet.size > 0 && cardScs.some((sc) => !primarySet.has(sc));
    if (hasForeignSc && !isActiveEngineStarter(raw.id, ocgCards, ocgScripts)) {
      const luaTxt = readLua(raw.id, ocgScripts);
      const listsPrimaryName = [...seedCore.main, ...seedCore.extra].some((sc) => new RegExp(`\\b${sc.id}\\b`).test(luaTxt));
      const listsPrimarySc = [...primarySet].some((sc) => new RegExp(`0x${sc.toString(16)}\\b`, "i").test(luaTxt));
      let listsPrimaryConst = false;
      const setMap = getLuaSetConstMap();
      for (const m of luaTxt.matchAll(/\b(SET_[A-Z0-9_]+)\b/g)) {
        const val = setMap.get(m[1]);
        if (val && primarySet.has(Number(val) & 0xfff)) { listsPrimaryConst = true; break; }
      }
      if (!listsPrimaryName && !listsPrimarySc && !listsPrimaryConst) {
        continue;
      }
    }
    let roleScore = rInfo.roleScore;
    if (cardScs.some((sc) => primarySet.has(sc))) roleScore += 45;
    else if (primarySet.size > 0 && cardScs.some((sc) => edOnlySet.has(sc))) roleScore -= 90;
    mergedMain.push({
      id: raw.id,
      name: c.n,
      score: roleScore,
      role: rInfo.role,
      limit: lim,
      suggestedCopies: Math.min(lim, rInfo.role === "SEARCHABLE_TRAP_PAYOFF" ? 1 : rInfo.suggestedCopies),
      cardType: classifyCardType(Number(c.t || 0)),
      level: Number(c.lv || 0) & 0xff,
    });
  }
  mergedMain.sort((a, b) => b.score - a.score);
  const { genericSearchers, genericSearcherBundles } = discoverGenericCoreSearchers(coreDna, seedCore, mergedMain, ocgCards, ocgScripts, banlist);
  const finalMain = [...mergedMain];
  for (const gs of genericSearchers) {
    if (!finalMain.some((m) => Number(m.id) === Number(gs.id))) finalMain.push(gs);
  }
  finalMain.sort((a, b) => b.score - a.score);
  const slicedMain = finalMain.slice(0, 40);

  // Filter Extra Deck candidates through STRICT canDeckSummonExtraCard (blocks D/D/D Gilgamesh!)
  const probeMain = [...(seedCore.main || []), ...slicedMain.slice(0, 12)];
  const seenE = new Set();
  const finalExtra = [];
  for (const raw of [...archRes.extraCandidates, ...gRes.relatedExtra]) {
    const k = String(raw?.name || "").toLowerCase();
    if (!k || seenE.has(k) || seedNames.has(k)) continue;
    seenE.add(k);
    const c = ocgCards?.[String(raw.id)];
    const lim = getCardLimit(raw.id, banlist, ocgCards);
    if (!c || lim <= 0) continue;
    const cardScs = (c.sc || []).map((sc) => Number(sc) & 0xfff);
    if (primarySet.size > 0 && !cardScs.some((sc) => primarySet.has(sc)) && cardScs.some((sc) => edOnlySet.has(sc))) continue;
    if (!canDeckSummonExtraCard(raw.id, probeMain, ocgCards, ocgScripts)) continue;
    const rInfo = classifyCardRole(raw.id, ocgCards, ocgScripts, { setcodeSize: 6 });
    finalExtra.push({
      id: raw.id,
      name: c.n,
      score: rInfo.roleScore + (cardScs.some((sc) => primarySet.has(sc)) ? 35 : 0),
      role: rInfo.role,
      limit: lim,
      suggestedCopies: Math.min(lim, cardScs.some((sc) => primarySet.has(sc)) ? rInfo.suggestedCopies : 1),
      cardType: classifyCardType(Number(c.t || 0)),
      level: Number(c.lv || 0) & 0xff,
    });
  }
  finalExtra.sort((a, b) => b.score - a.score);

  return {
    mainCandidates: slicedMain,
    extraCandidates: finalExtra.slice(0, 16),
    bridgeMain: gRes.bridgeMain,
    bridgeExtra: gRes.bridgeExtra,
    bridgeSeriesIds: gRes.bridgeSeriesIds,
    discoveredChains: gRes.discoveredChains,
    genericSearchers,
    genericSearcherBundles,
    graph,
  };
}

export function getMatchingMechanicBridges(coreDna, seedCore, ocgCards, ocgScripts, banlist, opts = {}) {
  const idx = opts.engineIndex || loadEngineIndex(DEFAULT_INDEX_PATH, ocgCards, ocgScripts, banlist);
  const bridges = idx.bridges || [];
  const coreRaces = new Set(coreDna.raceTags || []);
  const coreAttrs = new Set(coreDna.attrTags || []);
  const seedNames = new Set([...(seedCore?.main || []), ...(seedCore?.extra || [])].map((c) => c.name.toLowerCase()));
  const out = [];

  for (const br of bridges) {
    if (!br || !Array.isArray(br.main) || br.main.length === 0) continue;
    // Skip if every main card is already in the seed core
    if (br.main.every((m) => seedNames.has(String(m.name || "").toLowerCase()))) continue;
    // Ensure all cards are legal right now
    if (br.main.some((m) => getCardLimit(m.id, banlist, ocgCards) <= 0)) continue;

    const trig = br.trigger || {};
    let score = 0;
    const reasons = [];

    if (br.kind === "banish-from-deck-search") {
      const rHit = (trig.matchRaces || []).some((r) => coreRaces.has(r));
      const aHit = (trig.matchAttrs || []).some((a) => coreAttrs.has(a));
      if (rHit && aHit) { score += 90; reasons.push("banish-search-race+attr"); }
      else if (rHit) { score += 35; reasons.push("banish-search-race"); }
    } else if (br.kind === "deck-ss-gy-search" || br.kind === "gy-stat-search") {
      const defOk = trig.maxDef > 0 && coreDna.hasLowDef1500 > 0;
      const atkOk = trig.maxAtk > 0 && coreDna.hasLowAtk1500 > 0;
      if (defOk || atkOk) {
        score += (br.kind === "deck-ss-gy-search" ? 85 : 58) + ((br.extra || []).length > 0 ? 18 : 0);
        reasons.push(defOk ? `searches-def<=${trig.maxDef}` : `searches-atk<=${trig.maxAtk}`);
      }
    } else if (br.kind === "normal-trap-toolbox") {
      if (coreDna.hasNormalTraps) { score += 88; reasons.push("sets-core-normal-trap"); }
    } else if (br.kind === "high-atk-reveal-search") {
      if (coreDna.hasHighAtk3000 > 0) {
        score += 82 + (coreDna.hasPendulums ? 22 : 0);
        reasons.push(coreDna.hasPendulums ? "atk>=3000+pendulum-bypass" : "atk>=3000-reveal");
      }
    } else if (br.kind === "discard-for-effect-payoff") {
      if (coreDna.discardsForEffect) { score += 86; reasons.push("triggers-on-effect-discard"); }
    } else if (br.kind === "ed-banish-bridge") {
      if ((trig.matchRaces || []).some((r) => (coreDna.banishesFromExtraRaces || []).includes(r))) {
        score += 92;
        reasons.push("ed-banish-producer-consumer");
      }
    }

    if (score >= 55) {
      out.push({ ...br, score, reasons });
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

export function scorePackageCompatibility(pkg, coreDna, seedCore, graphRes = null, mdmArchive = null) {
  const tags = pkg.tags || [];
  const io = pkg.io || {};
  const locks = coreDna.locks || { raceLocks: [], attrLocks: [], extraTypeLocks: [] };

  // Never propose the seed core's own primary archetype as an "external" engine!
  const primarySet = new Set(coreDna.primarySetcodes || []);
  if (pkg.setcode > 0 && primarySet.has(pkg.setcode)) return -999;

  // Hard lock clash filtering (both directions across ALL races!)
  const coreRaces = new Set(coreDna.raceTags || []);
  const coreAttrs = new Set(coreDna.attrTags || []);
  const pkgRaces = new Set([...(io.races || []), ...tags.filter((t) => Object.values(RACE_CODE_TO_TAG).includes(t))]);
  const pkgAttrs = new Set([...(io.attrs || []), ...tags.filter((t) => Object.values(ATTR_CODE_TO_TAG).includes(t))]);
  const coreLevels = new Set(Object.keys(coreDna.levels || {}).map(Number));

  for (const rl of locks.raceLocks || []) {
    const low = rl.toLowerCase();
    if (!pkgRaces.has(low) && !tags.includes(low)) return -999;
  }
  for (const rl of io.locksRace || []) {
    if (coreRaces.size > 0 && !coreRaces.has(rl.toLowerCase())) return -999;
  }

  // Avoid duplicating cards that already make up the immutable core
  const seedNames = new Set([...seedCore.main, ...seedCore.extra].map((c) => c.name.toLowerCase()));
  const dupCount = [...pkg.main, ...pkg.extra].filter((c) => seedNames.has(c.name.toLowerCase())).length;
  if (dupCount >= Math.max(2, pkg.main.length - 1)) return -999;

  let score = 5;
  // ALL 25 Races & ALL 6 Attributes DNA alignment!
  let sharedRace = false;
  for (const r of coreRaces) {
    if (pkgRaces.has(r)) { score += 24; sharedRace = true; break; }
  }
  for (const a of coreAttrs) {
    if (pkgAttrs.has(a)) { score += 10; break; }
  }
  if (coreDna.isSpellHeavy && tags.includes("spell")) score += 18;

  // AXIS 1: Exact Filter Search / Deck-SS / Level-2 / Normal-Monster / Normal-Trap Matches!
  // Cap stacked generic same-race bonuses so rare-mechanic bridges (Primite, Spright, Dark World, Runick) always outrank generic piles!
  const searchRaceHit = (io.canSearchGenericRaces || []).some((r) => coreRaces.has(r));
  const searchAttrHit = (io.canSearchAttrs || []).some((a) => coreAttrs.has(a));
  const deckSsRaceHit = (io.deckSsRaces || []).some((r) => coreRaces.has(r));
  const millRaceHit = (io.canMillGenericRaces || []).some((r) => coreRaces.has(r));
  const extraNsHit = (io.extraNsRaces || []).some((r) => coreRaces.has(r));
  let raceAxisScore = 0;
  if (sharedRace) { score -= 24; raceAxisScore += 24; }
  if (searchRaceHit) raceAxisScore += 34 + (searchAttrHit ? 14 : 0);
  if (deckSsRaceHit) raceAxisScore += 28;
  if (millRaceHit) raceAxisScore += 36;
  if (extraNsHit) raceAxisScore += 34;
  score += Math.min(65, raceAxisScore);
  // Direct Race+Attribute tutor bridge (e.g. Backup @Ignister searching DARK Cyberse -> Maliss!)
  if (searchRaceHit && searchAttrHit) score += 30;
  if (io.queriesLv2 && (coreDna.levels?.["2"] || 0) >= 3) score += 115;
  if (io.queriesNormalMon && coreDna.hasNormalMonsters) score += 145;
  if (io.setsNormalTrapFromDeck && coreDna.hasNormalTraps) score += 38;

  // AXIS 2: Exact Reason & Zone-Move Matches (REASON_EFFECT discard, Self-Destroy!)
  if (coreDna.discardsForEffect && io.triggersOnDiscardByEffect) score += 130;
  if (coreDna.hasSelfDestroy && (io.canPopOwnCard || tags.includes("destroy"))) score += 32;
  if (coreDna.usesGy && (io.usesGy || tags.includes("gy"))) score += 10;
  if (coreDna.usesDiscard && (io.usesDiscard || tags.includes("discard"))) score += 10;

  // AXIS 3: Spell-Activation Trigger <-> Hand Quick-Play Density (Magical Musket <-> Runick!)
  if (coreDna.triggersOnSpellActivation && (io.playsQpFromHandBothTurns || (io.quickPlayRatio || 0) >= 0.45)) score += 145;

  // AXIS 4: Normal Summon Economy (free-NS cores REWARD 1-card NS engines like Zoodiac!)
  if (!coreDna.coreNeedsNs && io.needsNs) score += 24;
  else if (coreDna.coreNeedsNs && io.needsNs && !(io.extraNsRaces || []).length) score -= 14;

  // AXIS 5: Extra Deck Material Hub Match (Orcust DARK spam -> Rusty Bardiche / PK, Beast-Warrior -> Broadbull!)
  if (coreDna.spamsDark && (io.edMatHubs || []).includes("attr:dark")) score += 90;
  if (coreRaces.has("beast-warrior") && (io.edMatHubs || []).includes("race:beast-warrior")) score += 42;
  if ((io.levels || []).some((lv) => lv >= 1 && lv <= 6 && coreLevels.has(lv))) score += 14;
  if (pkg.id === "fiendsmith") score += 22;
  if ((locks.extraTypeLocks || []).length > 0 && (pkg.extra || []).length > 0) {
    const edMaskByLock = { FUSION: 0x40, SYNCHRO: 0x2000, XYZ: 0x800000, LINK: 0x4000000 };
    const allowedLocks = locks.extraTypeLocks.map((l) => String(l).toUpperCase());
    const matchesAnyLock = allowedLocks.some((l) => {
      const bit = edMaskByLock[l] || 0;
      const tagLow = l.toLowerCase();
      return tags.includes(tagLow) || (bit > 0 && (pkg.extra || []).some((pe) => (Number(pe.type || 0) & bit) !== 0));
    });
    score += matchesAnyLock ? 10 : -22;
  }
  if (pkg.engineQuality) score += Math.round((pkg.engineQuality - 50) * 0.22);
  if (pkg.status === "viable") score += 10;
  if (!sharedRace && !searchRaceHit && !millRaceHit && !io.queriesLv2 && !io.queriesNormalMon && !(coreDna.triggersOnSpellActivation && (io.playsQpFromHandBothTurns || (io.quickPlayRatio || 0) >= 0.45)) && !(coreDna.discardsForEffect && io.triggersOnDiscardByEffect) && !(coreDna.spamsDark && (io.edMatHubs || []).includes("attr:dark")) && pkg.id === "bystial-dragon") {
    score -= 25;
  }

  // AXIS 6: Real Master Duel Meta Hybrid Archive Co-Occurrence Prior!
  const arch = mdmArchive || loadMdmArchive();
  const hp = arch?.hybridPairings || {};
  const joinedCoreNames = (coreDna.coreNamesLower || []).join(" | ");
  for (const [coreKey, partnerIds] of Object.entries(hp)) {
    const kw = coreKey.replace(/-/g, " ");
    if (joinedCoreNames.includes(kw) && Array.isArray(partnerIds) && partnerIds.includes(pkg.id)) {
      score += 20;
      break;
    }
  }

  // Boost from Yugipedia-style 2-hop Lua graph bridge hits!
  if (graphRes) {
    const relSet = new Set([...(graphRes.mainCandidates || []), ...(graphRes.extraCandidates || [])].map((c) => c.name.toLowerCase()));
    const brgSet = new Set([...(graphRes.bridgeMain || []), ...(graphRes.bridgeExtra || [])].map((c) => c.name.toLowerCase()));
    const chainText = (graphRes.discoveredChains || []).join(" | ").toLowerCase();
    for (const pc of [...pkg.main, ...pkg.extra]) {
      const low = pc.name.toLowerCase();
      if (relSet.has(low)) score += 18;
      if (brgSet.has(low)) score += 24;
      if (chainText.includes(low)) score += 14;
    }
  }
  return score;
}

export function getSynergisticExtraDeckPool(coreDna, ocgCards, ocgScripts, banlist, seedCore = null) {
  const nameIdx = buildNameIndex(ocgCards);
  const seedNames = new Set([...(seedCore?.main || []), ...(seedCore?.extra || [])].map((c) => c.name.toLowerCase()));
  const hasFydraulis = seedNames.has("fydraulis harmonia");
  const lv4Count = Number(coreDna.levels?.["4"] || coreDna.levels?.[4] || 0);
  const raceLocks = new Set((coreDna.locks?.raceLocks || []).map((r) => String(r).toUpperCase().replace(/[^A-Z0-9]/g, "")));
  const extraTypeLocks = new Set((coreDna.locks?.extraTypeLocks || []).map((x) => String(x).toUpperCase()));
  const candidates = [
    { name: "S:P Little Knight", base: 54 },
    { name: "I:P Masquerena", base: 42 },
    { name: "Underworld Goddess of the Closed World", base: 38 },
    { name: "Super Starslayer TY-PHON - Sky Crisis", base: 36 },
    { name: "Cross-Sheep", base: 34 },
    { name: "Knightmare Phoenix", base: 26 },
    { name: "Knightmare Unicorn", base: 32 },
    { name: "Accesscode Talker", base: 32 },
    { name: "Relinquished Anima", base: 22 },
    ...(hasFydraulis ? [
      { name: "Golden Cloud Beast - Malong", base: 52 },
      { name: "Enigmaster Packbit", base: 48 },
    ] : []),
    { name: "Artemis, the Magistus Moon Maiden", base: coreDna.isSpellcaster ? 46 : 12 },
    { name: "Selene, Queen of the Master Magicians", base: coreDna.isSpellcaster && coreDna.isSpellHeavy ? 48 : 10 },
    { name: "Muckraker From the Underworld", base: coreDna.isFiend ? 38 : 26 },
    { name: "Unchained Soul Lord of Yama", base: coreDna.isFiend ? 44 : 8 },
    { name: "Unchained Soul of Rage", base: coreDna.isFiend ? 42 : 8 },
    { name: "D/D/D Wave High King Caesar", base: coreDna.isFiend ? 44 : 18 },
    { name: "Number 60: Dugares the Timeless", base: lv4Count >= 2 ? 34 : 26 },
    { name: "Evilswarm Exciton Knight", base: lv4Count >= 2 ? 42 : 28 },
    { name: "Number 41: Bagooska the Terribly Tired Tapir", base: lv4Count >= 2 || extraTypeLocks.has("XYZ") ? 44 : 18 },
    { name: "Time Thief Redoer", base: lv4Count >= 2 || extraTypeLocks.has("XYZ") ? 40 : 14 },
    { name: "Tornado Dragon", base: lv4Count >= 2 || extraTypeLocks.has("XYZ") ? 38 : 14 },
    { name: "Abyss Dweller", base: lv4Count >= 2 || extraTypeLocks.has("XYZ") ? 42 : 14 },
    { name: "Guardian Chimera", base: extraTypeLocks.has("FUSION") ? 46 : 18 },
    { name: "Garura, Wings of Resonant Life", base: extraTypeLocks.has("FUSION") ? 42 : 18 },
    { name: "Mudragon of the Swamp", base: extraTypeLocks.has("FUSION") ? 40 : 16 },
    { name: "Chaos Angel", base: (coreDna.isLight || coreDna.isDark) ? 28 : 12 },
    { name: "Baronne de Fleur", base: coreDna.hasTuner ? 46 : 10 },
    ...(coreDna.hasTuner ? [
      { name: "Herald of the Arc Light", base: 40 },
      { name: "T.G. Hyper Librarian", base: 42 },
      { name: "Stardust Charge Warrior", base: 38 },
      { name: "Blackwing - Nothung the Starlight", base: 36 },
      { name: "Accel Synchro Stardust Dragon", base: 44 },
      { name: "Crystal Wing Synchro Dragon", base: 40 },
      { name: "Crimson Dragon", base: 46 },
      { name: "Bystial Dis Pater", base: 44 },
    ] : []),
    ...((coreDna.raceTags || []).includes("cyberse") || coreDna.isCyberse ? [
      { name: "Link Decoder", base: 50 },
      { name: "Linguriboh", base: 46 },
      { name: "Cyberse Wicckid", base: 46 },
      { name: "G Golem Crystal Heart", base: 44 },
      { name: "Transcode Talker", base: 46 },
      { name: "Firewall Dragon", base: 44 },
      { name: "Allied Code Talker @Ignister", base: 44 },
    ] : []),
    ...((coreDna.raceTags || []).includes("dragon") ? [
      { name: "Hieratic Seal of the Heavenly Spheres", base: 48 },
      { name: "Lightstorm Dragon", base: 44 },
      { name: "Ancient Fairy Dragon", base: 38 },
      { name: "Stardust Sifr Divine Dragon", base: 44 },
      { name: "Cosmic Blazar Dragon", base: 44 },
    ] : []),
    { name: "A Bao A Qu, the Lightless Shadow", base: coreDna.isFiend ? 46 : 28 },
    { name: "Goblin's Crazy Beast", base: coreDna.isFiend ? 26 : 16 },
    { name: "Knightmare Gryphon", base: coreDna.isFiend ? 34 : 24 },
    { name: "The Duke of Demise", base: coreDna.isFiend ? 32 : 16 },
    { name: "Promethean Princess, Bestower of Flames", base: (coreDna.attributes?.FIRE || coreDna.isFire) ? 44 : 16 },
    { name: "Number 38: Hope Harbinger Dragon Titanic Galaxy", base: 22 },
    { name: "The Zombie Vampire", base: 22 },
  ];
  // Dynamically add Lua-derived generic Rank-4 Xyz race searchers (e.g. Infernal Flame Banshee, King of the Feral Imps, Gallant Granite)
  if (lv4Count >= 2 || extraTypeLocks.has("XYZ")) {
    const cat = getGenericSearcherCatalog(ocgCards, ocgScripts);
    const coreRaceMask = (coreDna.raceTags || []).reduce((acc, rTag) => {
      const found = Object.entries(RACE_CODE_TO_TAG).find(([, v]) => v === rTag);
      return found ? (acc | BigInt(found[0])) : acc;
    }, 0n);
    if (coreRaceMask > 0n) {
      for (const rx of cat.rank4XyzRaceSearchers) {
        if ((rx.raceMask & coreRaceMask) !== 0n && !candidates.some((c) => c.name === rx.name)) {
          candidates.push({ name: rx.name, base: 44 });
        }
      }
    }
  }
  const out = [];
  for (const c of candidates) {
    const id = resolveName(c.name, nameIdx, ocgCards);
    if (!id || !ocgScripts?.[`c${id}.lua`]) continue;
    if (getCardLimit(id, banlist, ocgCards) <= 0) continue;
    let score = c.base;
    if (raceLocks.size > 0) {
      const cardObj = ocgCards[String(id)];
      const raKey = parseRaBigInt(cardObj?.ra).toString();
      const rawTag = RACE_CODE_TO_TAG[raKey] || "";
      const normRace = rawTag.toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (normRace && raceLocks.has(normRace)) {
        score += 16;
      } else if (c.name !== "S:P Little Knight") {
        score -= 18;
      }
    }
    if (extraTypeLocks.size > 0) {
      const ct = Number(ocgCards[String(id)]?.t || 0);
      const cardEdType = (ct & 0x2000) ? "SYNCHRO"
        : (ct & 0x40) ? "FUSION"
        : (ct & 0x800000) ? "XYZ"
        : (ct & 0x4000000) ? "LINK" : "";
      if (cardEdType) {
        if (extraTypeLocks.has(cardEdType)) score += 18;
        else score -= 22;
      }
    }
    out.push({ ...makeDeckItem(id, 1, ocgCards, ocgScripts), score });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

export function getDefaultStaplePool(ocgCards, ocgScripts, banlist) {
  const nameIdx = buildNameIndex(ocgCards);
  const raw = [
    { name: "Ash Blossom & Joyous Spring", count: 3, prio: 100 },
    { name: "Maxx \"C\"", count: 1, prio: 99 },
    { name: "Infinite Impermanence", count: 3, prio: 95 },
    { name: "Crossout Designator", count: 1, prio: 90 },
    { name: "Mulcharmy Fuwalos", count: 3, prio: 88 },
    { name: "Droll & Lock Bird", count: 3, prio: 85 },
    { name: "Effect Veiler", count: 3, prio: 82 },
    { name: "Ghost Ogre & Snow Rabbit", count: 3, prio: 80 },
    { name: "Triple Tactics Talent", count: 2, prio: 78 },
    { name: "Forbidden Droplet", count: 3, prio: 76 },
    { name: "Nibiru, the Primal Being", count: 2, prio: 74 },
    { name: "Ghost Belle & Haunted Mansion", count: 2, prio: 72 },
    { name: "Triple Tactics Thrust", count: 1, prio: 70 },
  ];
  const out = [];
  for (const s of raw) {
    const id = resolveName(s.name, nameIdx, ocgCards);
    if (!id || !ocgScripts?.[`c${id}.lua`]) continue;
    const lim = getCardLimit(id, banlist, ocgCards);
    if (lim <= 0) continue;
    out.push({ ...makeDeckItem(id, Math.min(s.count, lim), ocgCards, ocgScripts), limit: lim, prio: s.prio });
  }
  return out;
}

function addItemsRespectingLimit(targetList, items, banlist, ocgCards, maxTotal = 60) {
  for (const it of items) {
    if (!it) continue;
    let total = targetList.reduce((a, c) => a + (c.count || 1), 0);
    if (total >= maxTotal) break;
    const lim = getCardLimit(it.id, banlist, ocgCards);
    if (lim <= 0) continue;
    const low = it.name.toLowerCase();
    const ex = targetList.find((c) => c.name.toLowerCase() === low);
    const cur = ex ? (ex.count || 1) : 0;
    const add = Math.min(it.count || 1, lim - cur, maxTotal - total);
    if (add <= 0) continue;
    if (ex) ex.count = cur + add;
    else targetList.push({ ...it, count: add });
  }
}

function ensureExtraItemsMinCount(targetList, items, banlist, ocgCards, maxTotal = 15) {
  for (const it of items) {
    if (!it) continue;
    let total = targetList.reduce((a, c) => a + (c.count || 1), 0);
    if (total >= maxTotal) break;
    const lim = getCardLimit(it.id, banlist, ocgCards);
    if (lim <= 0) continue;
    const low = it.name.toLowerCase();
    const ex = targetList.find((c) => c.name.toLowerCase() === low);
    const cur = ex ? (ex.count || 1) : 0;
    const need = Math.min(it.count || 1, lim);
    const add = Math.min(Math.max(0, need - cur), maxTotal - total);
    if (add <= 0) continue; // Idempotent: fixes 1x Caesar + 1x Caesar = 2x Caesar!
    if (ex) ex.count = cur + add;
    else targetList.push({ ...it, count: add });
  }
}

function finalizeShell(name, id, mainDeck, extraDeck, packagesUsed, banlist, ocgCards, shellMeta = {}) {
  const deck = {
    id,
    name,
    source: "brew-zero",
    island: shellMeta.island || "compact-engine",
    goalPackagesUsed: [...(shellMeta.goalPackagesUsed || [])],
    packagesUsed,
    mainCount: mainDeck.reduce((a, c) => a + (c.count || 1), 0),
    extraCount: extraDeck.reduce((a, c) => a + (c.count || 1), 0),
    mainDeck,
    extraDeck,
    updatedAt: new Date().toISOString(),
  };
  const legality = validateDeckLegality(deck, banlist, ocgCards);
  return { deck, legality };
}

/**
 * Atomic multi-card compression macro-operator.
 * Iteratively trims copies from rankedMainVictims down toward targetSize (>= 40),
 * skipping locked core cards, preferring non-starters before unlocked starters,
 * and verifying checkTargetClosure() on every single cut so engine tutors never break.
 */
export function buildCompressedDeck(deckObj, targetSize, rankedMainVictims, lockedMap, ocgCards, ocgScripts) {
  const target = Math.max(40, Math.min(60, Number(targetSize || 40)));
  const startCount = (deckObj?.mainDeck || []).reduce((a, c) => a + (c.count || 1), 0);
  const trial = {
    ...deckObj,
    packagesUsed: [...(deckObj?.packagesUsed || [])],
    goalPackagesUsed: [...(deckObj?.goalPackagesUsed || [])],
    mainDeck: (deckObj?.mainDeck || []).map((c) => ({ ...c })),
    extraDeck: (deckObj?.extraDeck || []).map((c) => ({ ...c })),
  };
  if (startCount <= target) {
    return { deck: trial, cutNames: [], startCount, endCount: startCount };
  }
  const lock = lockedMap instanceof Map ? lockedMap : new Map();
  const victimNames = [];
  const seen = new Set();
  for (const v of rankedMainVictims || []) {
    const nm = typeof v === "string" ? v : v?.name;
    if (!nm) continue;
    const low = nm.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    victimNames.push(nm);
  }
  // Append any remaining unlocked Main Deck cards at the tail as fallback
  for (const c of trial.mainDeck) {
    const low = String(c.name || "").toLowerCase();
    if (!low || seen.has(low)) continue;
    seen.add(low);
    victimNames.push(c.name);
  }

  const cutNames = [];
  const isStarterName = (nm) => {
    const entry = trial.mainDeck.find((c) => c.name.toLowerCase() === nm.toLowerCase());
    return entry ? isActiveEngineStarter(entry.id, ocgCards, ocgScripts) : false;
  };
  const passes = [
    (nm) => !isStarterName(nm), // Pass 1: non-starters only (trims bloated flex/continuous/excess HTs first)
    () => true,                 // Pass 2: allow unlocked excess starters only if still > target
  ];

  let curCount = startCount;
  for (const allowPred of passes) {
    let progressed = true;
    while (curCount > target && progressed) {
      progressed = false;
      for (const nm of victimNames) {
        if (curCount <= target) break;
        if (!allowPred(nm)) continue;
        const low = nm.toLowerCase();
        const minKeep = lock.get(low) || 0;
        const entry = trial.mainDeck.find((c) => c.name.toLowerCase() === low);
        if (!entry || Number(entry.count ?? 1) <= minKeep) continue;
        const nextTrial = {
          ...trial,
          mainDeck: trial.mainDeck
            .map((c) => (c === entry ? { ...c, count: Number(c.count ?? 1) - 1 } : c))
            .filter((c) => Number(c.count ?? 1) > 0),
        };
        if (!checkTargetClosure(deckObj, nextTrial, ocgCards, ocgScripts).valid) continue;
        trial.mainDeck = nextTrial.mainDeck;
        curCount -= 1;
        cutNames.push(entry.name);
        progressed = true;
      }
    }
  }
  trial.mainCount = trial.mainDeck.reduce((a, c) => a + Number(c.count ?? 1), 0);
  trial.extraCount = trial.extraDeck.reduce((a, c) => a + Number(c.count ?? 1), 0);
  return { deck: trial, cutNames, startCount, endCount: curCount };
}

export function assembleCandidateShells(seedCore, coreDna, archCards, packages, edPool, staplePool, banlist, ocgCards, ocgScripts, opts = {}) {
  const maxShells = Math.max(1, Number(opts.maxShells || 8));
  const minSize = Math.max(40, Number(opts.minSize || 40));
  const maxSize = Math.min(60, Math.max(minSize, Number(opts.maxSize || 60)));
  const synergyMode = String(opts.synergyMode || "strict").toLowerCase();
  const knowledge = opts.knowledge || null;
  const banlistHash = opts.banlistHash || "";

  const rankedPkgs = packages
    .map((pkg) => {
      const compat = scorePackageCompatibility(pkg, coreDna, seedCore, archCards);
      const exp = knowledge ? scoreExplorationPrior(pkg.id, coreDna, banlistHash, knowledge) : { priorBoost: 0, ucbBonus: 0, totalExplorationScore: 0, trials: 0 };
      return { pkg, compat, priorBoost: exp.priorBoost, ucbBonus: exp.ucbBonus, trials: exp.trials, exploitScore: +(compat + exp.priorBoost).toFixed(2) };
    })
    .filter((x) => x.compat > -100)
    .sort((a, b) => b.exploitScore - a.exploitScore);

  const addSummonableExtra = (targetExtra, items, mainDeckItems) => {
    for (const it of items) {
      if (!it) continue;
      if (targetExtra.reduce((a, c) => a + (c.count || 1), 0) >= 15) break;
      if (!canDeckSummonExtraCard(it.id, mainDeckItems, ocgCards, ocgScripts)) continue;
      ensureExtraItemsMinCount(targetExtra, [it], banlist, ocgCards, 15);
    }
  };
  const synchroLvBand = (id) => {
    const co = ocgCards[String(id)];
    if (!co || (Number(co.t || 0) & TYPE_SYNCHRO) === 0) return -1;
    const lv = Number(co.lv || 0) & 0xff;
    if (lv <= 4) return 0;
    if (lv <= 6) return 1;
    if (lv <= 8) return 2;
    return 3;
  };
  const addSummonableExtraBalanced = (targetExtra, items, mainDeckItems, maxPerBand = 3) => {
    const countBand = (band) => targetExtra.reduce((acc, c) => acc + (synchroLvBand(c.id) === band ? (c.count || 1) : 0), 0);
    // Pass 1: enforce balanced Synchro level-band diversity so Lv 3-6 climbers appear alongside Lv 7-12 bosses
    for (const it of items) {
      if (!it) continue;
      if (targetExtra.reduce((a, c) => a + (c.count || 1), 0) >= 15) break;
      if (!canDeckSummonExtraCard(it.id, mainDeckItems, ocgCards, ocgScripts)) continue;
      const b = synchroLvBand(it.id);
      if (b >= 0 && countBand(b) >= maxPerBand) continue;
      ensureExtraItemsMinCount(targetExtra, [it], banlist, ocgCards, 15);
    }
  };

  const buildOne = (shellLabel, shellId, pkgList, targetMain, shellOpts = {}) => {
    const island = shellOpts.island || "compact-engine";
    const goalPkgs = Array.isArray(shellOpts.goalPkgs) ? shellOpts.goalPkgs.filter(Boolean) : [];
    const maxCopiesForArchEd = Math.max(1, Number(shellOpts.maxCopiesForArchEd ?? (island === "high-ceiling-pile" ? 1 : 2)));

    const main = seedCore.main.map((c) => ({ ...c }));
    const extra = seedCore.extra.map((c) => ({ ...c }));
    const isCompact = targetMain <= 42;
    const stapleReserve = Math.max(10, Math.round(targetMain * 0.27));
    const engineMax = Math.max(main.reduce((a, c) => a + c.count, 0), targetMain - stapleReserve);

    // 1. Add atomic modular engine package(s) (idempotent ED prevents 2x Caesar!, stamp pkg + check ED summonability!)
    for (const pkg of pkgList) {
      const stampedMain = (pkg.main || []).map((c) => ({ ...c, pkg: pkg.id }));
      addItemsRespectingLimit(main, stampedMain, banlist, ocgCards, targetMain);
      const stampedExtra = (pkg.extra || [])
        .filter((pe) => canDeckSummonExtraCard(pe.id, main, ocgCards, ocgScripts))
        .map((c) => ({ ...c, pkg: pkg.id }));
      ensureExtraItemsMinCount(extra, stampedExtra, banlist, ocgCards, 15);
    }

    // 1a. Add Lua-derived generic searcher bundle (e.g. Seventh Tachyon + matching Number 101-107 reveal target)
    if ((archCards.genericSearcherBundles || []).length > 0) {
      const topB = archCards.genericSearcherBundles[0];
      addItemsRespectingLimit(main, topB.main, banlist, ocgCards, targetMain);
      ensureExtraItemsMinCount(extra, topB.extra, banlist, ocgCards, 15);
    }

    // 1b. Add Goal-Synthesized Atomic Packages (FTK Burn Suites, 3-Hop Zero-NS Bridges, Floodgates, Dominus)
    //     BEFORE role-ordered fill & generic ED pool so critical FTK/Lock ED pieces are never crowded out!
    for (const gp of goalPkgs) {
      const gpMain = (gp.main || []).map((m) => makeDeckItem(m.id, m.count || 1, ocgCards, ocgScripts));
      const gpExtra = (gp.extra || []).map((e) => makeDeckItem(e.id, e.count || 1, ocgCards, ocgScripts));
      addItemsRespectingLimit(main, gpMain, banlist, ocgCards, targetMain);
      ensureExtraItemsMinCount(extra, gpExtra, banlist, ocgCards, 15);
    }

    // 2. ROLE-ORDERED CORE ASSEMBLY (non-forcing initial suggestion; all cards remain unlocked!)
    //    Active Engine Starters & pure Spell ROTAs first -> 1x searchable traps -> extenders/GY util;
    //    Passive float-only Continuous Spells capped at 1x in compact (<= 42c) shells to prevent bloat!
    const allRel = (archCards.mainCandidates || []);
    const isPureSpellStarter = (c) => {
      const t = Number(ocgCards[String(c.id)]?.t || 0);
      return (t & TYPE_SPELL) !== 0 && (t & 0x20000) === 0;
    };
    const isNonSearchUtilitySpell = (c) => {
      const t = Number(ocgCards[String(c.id)]?.t || 0);
      if ((t & TYPE_SPELL) === 0) return false;
      const lua = readLua(c.id, ocgScripts);
      if (/CATEGORY_SEARCH/.test(lua)) return false;
      const isContOrField = (t & 0xA0000) !== 0; // TYPE_CONTINUOUS | TYPE_FIELD
      const isQp = (t & 0x10000) !== 0; // TYPE_QUICKPLAY
      if (isContOrField) return true;
      if (isQp) {
        // Keep true Deck-SS Quick-Plays (e.g. Emergency Teleport, Quick Launch) uncapped;
        // cap GY-revive/utility Quick-Plays (e.g. Ryzeal Plugin, which only attaches from Deck) at 1x initially.
        const isTrueDeckSsQp = /SetOperationInfo\s*\([^)]*CATEGORY_SPECIAL_SUMMON[^)]*\bLOCATION_DECK\b/.test(lua)
          || (/CATEGORY_SPECIAL_SUMMON/.test(lua) && /SelectMatchingCard\s*\([^)]*\bLOCATION_DECK\b/.test(lua) && !/LOCATION_GRAVE/.test(lua));
        return !isTrueDeckSsQp;
      }
      return false;
    };
    const starterRank = (c) => (isActiveEngineStarter(c.id, ocgCards, ocgScripts) ? 1 : 0);
    const capCopies = (c, base) => Math.min(isCompact && isNonSearchUtilitySpell(c) ? 1 : base, c.limit || 3);

    const starters = allRel
      .filter((c) => c.role === "ROTA_STARTER" || (isActiveEngineStarter(c.id, ocgCards, ocgScripts) && (c.suggestedCopies || 1) >= 2))
      .sort((a, b) => (starterRank(b) - starterRank(a)) || (isPureSpellStarter(b) ? 1 : 0) - (isPureSpellStarter(a) ? 1 : 0) || (b.score - a.score))
      .slice(0, 6);
    const starterIdSet = new Set(starters.map((c) => Number(c.id)));
    const extenders = allRel.filter((c) => !starterIdSet.has(Number(c.id)) && c.role === "EXTENDER_PLAYMAKER").slice(0, 6);
    const oneOfExtenders = extenders.filter((c) => (c.suggestedCopies || 1) === 1 && c.score >= 80).slice(0, 1);
    const oneOfExtIds = new Set(oneOfExtenders.map((c) => Number(c.id)));
    const multiExtenders = extenders.filter((c) => !oneOfExtIds.has(Number(c.id)));
    const gyUtils = allRel.filter((c) => !starterIdSet.has(Number(c.id)) && c.role === "GY_UTILITY").slice(0, 3);
    const traps = allRel.filter((c) => !starterIdSet.has(Number(c.id)) && c.role === "SEARCHABLE_TRAP_PAYOFF").slice(0, 3);
    const hasDeckTrapSetter = [...(seedCore.main || []), ...allRel].some((c) => {
      const lua = readLua(c.id, ocgScripts);
      return (/CATEGORY_SET/.test(lua) && /LOCATION_DECK/.test(lua))
        || /IsSSetable\s*\(/.test(lua)
        || (/Duel\.SSet\s*\(/.test(lua) && /LOCATION_DECK/.test(lua));
    });
    const reservedTraps = hasDeckTrapSetter ? traps.slice(0, 3) : [];
    const remainingTraps = hasDeckTrapSetter ? traps.slice(3) : traps;
    // Auto-scale flexible :1+ core PROACTIVE 1-card starters (Junk Meister, Synchro Fellowship,
    // Ice/Ext/Sword Ryzeal, Aluber, Branded Fusion, Reincarnation, Maliss in Underground, Aruha, Diabellstar, Lubellion)
    // up to 3x in initial shells, while keeping passive floaters (Wailing), non-search Field Spells (Starlight Junktion),
    // field-only setups (Sarama, Rakea) & non-Deck extenders (Assault Synchron) at minCount!
    const isProactiveCoreStarter = (id) => {
      const c = ocgCards?.[String(id)];
      if (!c) return false;
      const t = Number(c.t || 0);
      const lua = readLua(id, ocgScripts);
      if (!lua) return false;
      const isMon = (t & TYPE_MONSTER) !== 0;
      const isSpell = (t & TYPE_SPELL) !== 0;
      const isFieldOrCont = (t & 0xA0000) !== 0;
      if (isSpell) {
        const isSelfWipeOrTotalLock = (/LOCATION_HAND\|LOCATION_ONFIELD\|LOCATION_GRAVE/.test(lua) && /POS_FACEDOWN/.test(lua) && /Duel\.Remove/.test(lua))
          || (/EFFECT_CANNOT_SUMMON/.test(lua) && /EFFECT_CANNOT_SPECIAL_SUMMON/.test(lua) && /return\s+not\s+c:IsCode\s*\(/.test(lua));
        if (isSelfWipeOrTotalLock) return false;
        const actLua = lua.split(/Effect\.CreateEffect\s*\(/).slice(1).filter((b) => /EFFECT_TYPE_ACTIVATE/.test(b)).join("\n");
        const actSearchOrBanish = (
          /CATEGORY_SEARCH|CATEGORY_TOHAND/.test(actLua)
          || (/CATEGORY_REMOVE/.test(actLua) && /Duel\.Remove/.test(lua))
        ) && /\bLOCATION_DECK\b/.test(lua);
        if (actSearchOrBanish) return true;
        if (/(?:CATEGORY_FUSION_SUMMON|Fusion\.CreateSummonEff|CATEGORY_RITUAL_SUMMON|Ritual\.CreateProc)/.test(lua) && /\bLOCATION_DECK\b/.test(lua)) return true;
        if (!isFieldOrCont && /CATEGORY_SPECIAL_SUMMON/.test(actLua) && /\bLOCATION_DECK\b/.test(lua)) return true;
        return false;
      }
      const hasDeckSearch = /CATEGORY_SEARCH|CATEGORY_TOHAND/.test(lua) && /\bLOCATION_DECK\b/.test(lua);
      const hasDeckSs = /CATEGORY_SPECIAL_SUMMON/.test(lua) && /\bLOCATION_DECK\b/.test(lua);
      const hasFieldDestr = /CATEGORY_DESTROY/.test(lua) && /LOCATION_ONFIELD|LOCATION_MZONE/.test(lua);
      if ((hasDeckSearch || (isMon && hasDeckSs)) && !hasFieldDestr && !isFieldOrCont) return true;
      // Draw-2 on-field Ignition + Banish self-SS monsters (e.g. Maliss <P> Chessy Cat)
      if (isMon && (Number(c.lv || 0) & 0xff) <= 4
        && /EFFECT_TYPE_IGNITION/.test(lua) && /SetRange\s*\([^)]*LOCATION_MZONE/.test(lua)
        && /CATEGORY_DRAW/.test(lua) && /Duel\.Draw\s*\([^,]+,\s*2\b/.test(lua)
        && /EVENT_REMOVE/.test(lua)) return true;
      if (isMon && /SetRange\s*\([^)]*LOCATION_HAND/.test(lua)
        && (/EFFECT_SPSUMMON_PROC/.test(lua) || (/EFFECT_TYPE_IGNITION/.test(lua) && /CATEGORY_SPECIAL_SUMMON/.test(lua)))
        && (hasDeckSearch || hasDeckSs)) return true;
      return false;
    };
    // Reserve explicit named Main Deck targets required by seed-core Deck searchers/senders
    // (e.g. Spirit with Eyes of Blue -> Mausoleum of White) so a core searcher never ships with 0 targets!
    const requiredSeedTargets = [];
    const reqSeen = new Set();
    for (const sc of [...(seedCore.main || []), ...(seedCore.extra || [])]) {
      const qs = extractDeckQueries(sc.id, ocgCards, ocgScripts);
      for (const q of qs || []) {
        for (const tid of q.codes || []) {
          if (reqSeen.has(tid)) continue;
          const tco = ocgCards?.[String(tid)];
          if (!tco || tco.al || (Number(tco.t || 0) & TYPE_EXTRA_MASK) !== 0) continue;
          if (getCardLimit(tid, banlist, ocgCards) <= 0) continue;
          reqSeen.add(tid);
          requiredSeedTargets.push(makeDeckItem(tid, 1, ocgCards, ocgScripts));
        }
      }
    }
    const flexCoreStarterBoosts = (seedCore.main || [])
      .filter((c) => c.flexible && Number(c.maxCount || 0) > Number(c.count || 0) && isProactiveCoreStarter(c.id))
      .map((c) => {
        const target = Math.min(3, Number(c.maxCount || 3), getCardLimit(c.id, banlist, ocgCards));
        const delta = target - Number(c.count || 1);
        return delta > 0 ? makeDeckItem(c.id, delta, ocgCards, ocgScripts) : null;
      })
      .filter(Boolean);
    const roleOrderedMain = [
      ...flexCoreStarterBoosts,
      ...starters.slice(0, 2).map((c) => makeDeckItem(c.id, capCopies(c, c.suggestedCopies || 3), ocgCards, ocgScripts)),
      ...requiredSeedTargets,
      ...reservedTraps.map((c) => makeDeckItem(c.id, 1, ocgCards, ocgScripts)),
      ...oneOfExtenders.map((c) => makeDeckItem(c.id, 1, ocgCards, ocgScripts)),
      ...starters.slice(2).map((c) => makeDeckItem(c.id, capCopies(c, c.suggestedCopies || 3), ocgCards, ocgScripts)),
      ...multiExtenders.map((c) => makeDeckItem(c.id, capCopies(c, isCompact ? Math.min(2, c.suggestedCopies || 2) : (c.suggestedCopies || 2)), ocgCards, ocgScripts)),
      ...gyUtils.map((c) => makeDeckItem(c.id, capCopies(c, Math.min(c.suggestedCopies || 1, 2)), ocgCards, ocgScripts)),
      ...remainingTraps.map((c) => makeDeckItem(c.id, 1, ocgCards, ocgScripts)),
    ];

    const seedExtraNames = new Set((seedCore.extra || []).map((c) => c.name.toLowerCase()));
    const relExtraItems = (archCards.extraCandidates || []).slice(0, 8).map((c, idx) => {
      const isKeyArchEd = seedExtraNames.has(String(c.name || "").toLowerCase()) || idx < 2;
      const copies = (maxCopiesForArchEd >= 2 && isKeyArchEd)
        ? Math.min(maxCopiesForArchEd, c.limit || 3)
        : Math.min(c.suggestedCopies || 1, c.limit || 3);
      return makeDeckItem(c.id, copies, ocgCards, ocgScripts);
    });

    addItemsRespectingLimit(main, roleOrderedMain, banlist, ocgCards, Math.max(main.reduce((a, c) => a + c.count, 0), engineMax));

    // 3. Add Tier-2 2-hop bridge cards if building a larger inter-bridged shell (targetMain >= 46)
    if (targetMain >= 46 && (archCards.bridgeMain || []).length > 0) {
      const brgItems = archCards.bridgeMain.slice(0, 6).map((c) => makeDeckItem(c.id, Math.min(2, c.suggestedCopies || 1), ocgCards, ocgScripts));
      addItemsRespectingLimit(main, brgItems, banlist, ocgCards, Math.max(main.reduce((a, c) => a + c.count, 0), engineMax));
    }

    // 4. Fill remaining Main Deck slots to targetMain with Master-Duel-legal staples (proportional ~27%!)
    addItemsRespectingLimit(main, staplePool, banlist, ocgCards, targetMain);

    // 5. If still short of minSize, pull additional related cards (respecting suggestedCopies as TARGET count, not additive delta!), bridge cards, or top package
    const deltaItems = (list, targetFn) => list
      .map((c) => {
        const existing = main.find((m) => m.id === Number(c.id))?.count || 0;
        const target = Math.min(c.limit || 3, targetFn(c));
        const delta = target - existing;
        return delta > 0 ? makeDeckItem(c.id, delta, ocgCards, ocgScripts) : null;
      })
      .filter(Boolean);
    if (main.reduce((a, c) => a + c.count, 0) < minSize) {
      const moreArch = deltaItems(archCards.mainCandidates || [], (c) => {
        if (isCompact && isNonSearchUtilitySpell(c)) return 1;
        return capCopies(c, c.suggestedCopies || 1);
      });
      addItemsRespectingLimit(main, moreArch, banlist, ocgCards, minSize);
    }
    if (main.reduce((a, c) => a + c.count, 0) < minSize) {
      // Legal-minimum safety net: pull bridge cards first, then non-board-dependent archetype cards (prefer suggestedCopies >= 2 before overriding 1-ofs!)
      const bridgeFill = deltaItems(archCards.bridgeMain || [], (c) => Math.min(2, c.suggestedCopies || 1));
      addItemsRespectingLimit(main, bridgeFill, banlist, ocgCards, minSize);
      const nonBoardDepFill = deltaItems(
        (archCards.mainCandidates || []).filter((c) => !isNonSearchUtilitySpell(c) && (c.suggestedCopies || 1) >= 2),
        (c) => c.limit || 3,
      );
      addItemsRespectingLimit(main, nonBoardDepFill, banlist, ocgCards, minSize);
      const lastResortFill = deltaItems(
        (archCards.mainCandidates || []).filter((c) => !isNonSearchUtilitySpell(c)),
        (c) => c.limit || 3,
      );
      addItemsRespectingLimit(main, lastResortFill, banlist, ocgCards, minSize);
    }
    if (main.reduce((a, c) => a + c.count, 0) < minSize && rankedPkgs.length > 0 && island !== "pure-counter") {
      addItemsRespectingLimit(main, rankedPkgs[0].pkg.main, banlist, ocgCards, minSize);
      addItemsRespectingLimit(extra, rankedPkgs[0].pkg.extra, banlist, ocgCards, 15);
    }

    // 6. Populate Extra Deck ONLY with cards summonable (or Fydraulis-sendable!) by the assembled Main Deck!
    if (coreDna.hasTuner) {
      addSummonableExtraBalanced(extra, relExtraItems, main, 3);
    } else {
      addSummonableExtra(extra, relExtraItems, main);
    }
    if (maxCopiesForArchEd >= 2 && (seedCore.extra || []).length > 0) {
      const primSc = new Set(coreDna.primarySetcodes || []);
      const extraSeedDup = seedCore.extra
        .filter((c) => {
          const isPrimarySc = primSc.size === 0 || (ocgCards[String(c.id)]?.sc || []).some((sc) => primSc.has(Number(sc) & 0xfff));
          const isEdStarter = classifyCardRole(c.id, ocgCards, ocgScripts).role === "ROTA_STARTER";
          return isPrimarySc || isEdStarter;
        })
        .slice(0, 2)
        .map((c) => makeDeckItem(c.id, Math.min(maxCopiesForArchEd, getCardLimit(c.id, banlist, ocgCards)), ocgCards, ocgScripts));
      ensureExtraItemsMinCount(extra, extraSeedDup, banlist, ocgCards, 15);
    }
    if (targetMain >= 46 && (archCards.bridgeExtra || []).length > 0) {
      const brgEd = archCards.bridgeExtra.slice(0, 5).map((c) => makeDeckItem(c.id, 1, ocgCards, ocgScripts));
      addSummonableExtra(extra, brgEd, main);
    }
    const goalLockedAttrMask = goalPkgs.reduce((acc, g) => acc | Number(g.lockedAttrMask || 0), 0);
    if (goalLockedAttrMask !== 0) {
      addSummonableExtra(extra, edPool.filter((e) => (Number(ocgCards[String(e.id)]?.at || 0) & goalLockedAttrMask) === 0), main);
    }
    if (coreDna.hasTuner) {
      addSummonableExtraBalanced(extra, edPool, main, 3);
      addSummonableExtra(extra, [...relExtraItems, ...edPool], main);
    } else {
      addSummonableExtra(extra, edPool, main);
    }

    return finalizeShell(shellLabel, shellId, main, extra, pkgList.map((p) => p.id), banlist, ocgCards, {
      island,
      goalPackagesUsed: goalPkgs.map((g) => g.id),
    });
  };

  const shells = [];

  // ISLAND A (pure-counter, 40c): Pure Core + Primary-Archetype Starters/Traps + Staples
  const pureShell = buildOne(`Core + Pure (${minSize}c)`, "shell-pure", [], minSize, {
    island: "pure-counter",
    maxCopiesForArchEd: 2,
  });
  shells.push(pureShell);

  // Synthesize Goal Packages ONCE from the pure core shell (zero hardcoded card names!)
  let goalPackages = [];
  try {
    goalPackages = synthesizeGoalPackages(pureShell.deck, coreDna, ocgCards, ocgScripts, banlist);
  } catch {}
  const ftkPkg = goalPackages.find((g) => g.kind === "ftk") || null;
  const bridgePkg = goalPackages.find((g) => g.kind === "bridge") || null;
  const floodgatePkg = goalPackages.find((g) => g.kind === "floodgate") || null;
  const counterPkg = goalPackages.find((g) => g.kind === "turn0-counter" && g.id.startsWith("counter-") && !g.id.startsWith("counter-prot-") && !g.id.startsWith("counter-meta-"))
    || goalPackages.find((g) => g.kind === "turn0-counter")
    || null;

  // ISLAND A variant: Pure + Attribute-Compatible Turn-0 Counter (e.g., Dominus Impulse/Purge or Gamma+Driver)
  if (counterPkg && maxShells >= 3 && shells.length < maxShells) {
    const s = buildOne(`Core + Pure + ${counterPkg.label} (${minSize}c)`, "shell-pure-counter", [], minSize, {
      island: "pure-counter",
      goalPkgs: [counterPkg],
      maxCopiesForArchEd: 2,
    });
    if (s.legality.legal) shells.push(s);
  }

  // ISLAND C (ftk-lock, 40c): Autonomous FTK Burn Suite / 3-Hop Zero-NS Bridge / ED Floodgate Lock
  if (ftkPkg && maxShells >= 3 && shells.length < maxShells) {
    const goalList = bridgePkg ? [ftkPkg, bridgePkg] : [ftkPkg];
    const lbl = bridgePkg
      ? `Core + ${ftkPkg.label} + ${bridgePkg.label} (FTK ${minSize}c)`
      : `Core + ${ftkPkg.label} (FTK ${minSize}c)`;
    const s = buildOne(lbl, "shell-ftk-lock", [], minSize, {
      island: "ftk-lock",
      goalPkgs: goalList,
      maxCopiesForArchEd: 2,
    });
    if (s.legality.legal) shells.push(s);
  } else if ((bridgePkg || floodgatePkg) && maxShells >= 4 && shells.length < maxShells) {
    const pickGoal = bridgePkg || floodgatePkg;
    const s = buildOne(`Core + ${pickGoal.label} (Lock/Bridge ${minSize}c)`, "shell-ftk-lock", [], minSize, {
      island: "ftk-lock",
      goalPkgs: [pickGoal],
      maxCopiesForArchEd: 2,
    });
    if (s.legality.legal) shells.push(s);
  }
  if (ftkPkg && floodgatePkg && maxShells >= 8 && shells.length < maxShells) {
    const s = buildOne(`Core + ${floodgatePkg.label} (Lock ${minSize}c)`, "shell-lock-fg", [], minSize, {
      island: "ftk-lock",
      goalPkgs: [floodgatePkg],
      maxCopiesForArchEd: 2,
    });
    if (s.legality.legal) shells.push(s);
  }

  // ISLAND B (compact-engine, strictly 40-42c!): Curated + AUTO-Mined + UCB1 Exploration Quota
  const reserveHybrids = (maxSize >= 48 && rankedPkgs.length >= 2 && synergyMode !== "arch-first")
    ? (maxSize >= 56 && rankedPkgs.length >= 3 && maxShells >= 10 ? 2 : 1)
    : 0;
  const pkgTarget = Math.min(maxSize, Math.max(minSize, 42));
  const reservedSoFar = shells.length;
  const pkgBudget = Math.max(0, maxShells - reservedSoFar - reserveHybrids);
  const autoQuota = maxShells >= 6 && pkgBudget >= 2 ? Math.min(2, Math.max(1, Math.floor(pkgBudget * 0.25))) : 0;
  const exploreQuota = (knowledge && maxShells >= 6 && pkgBudget >= 3) ? Math.max(1, Math.round(pkgBudget * 0.25)) : 0;
  const exploitBudget = Math.max(0, pkgBudget - autoQuota - exploreQuota);

  const usedPkgIds = new Set();
  // Guarantee at least 1 top curated meta-seed engine (e.g. Fiendsmith, Primite) competes solo at 42c!
  let curatedAdded = 0;
  if (pkgBudget >= 1) {
    const topCurated = rankedPkgs.find((x) => x.pkg.source === "meta-seed") || rankedPkgs.find((x) => x.pkg.source !== "auto-mined");
    if (topCurated) {
      const tag = topCurated.priorBoost !== 0 ? `compat=${topCurated.compat},p=${topCurated.priorBoost >= 0 ? "+" : ""}${topCurated.priorBoost}` : `compat=${topCurated.compat}`;
      const s = buildOne(`Core + ${topCurated.pkg.label} (${tag})`, `shell-${topCurated.pkg.id}`, [topCurated.pkg], pkgTarget, { island: "compact-engine" });
      if (s.legality.legal) { shells.push(s); usedPkgIds.add(topCurated.pkg.id); curatedAdded = 1; }
    }
  }
  const effectiveExploitTarget = reservedSoFar + Math.max(curatedAdded, exploitBudget);
  for (const row of rankedPkgs) {
    if (shells.length >= effectiveExploitTarget) break;
    if (usedPkgIds.has(row.pkg.id)) continue;
    const tag = row.priorBoost !== 0 ? `compat=${row.compat},p=${row.priorBoost >= 0 ? "+" : ""}${row.priorBoost}` : `compat=${row.compat}`;
    const srcTag = row.pkg.source === "auto-mined" ? "AUTO," : "";
    const s = buildOne(`Core + ${row.pkg.label} (${srcTag}${tag})`, `shell-${row.pkg.id}`, [row.pkg], pkgTarget, { island: "compact-engine" });
    if (s.legality.legal) { shells.push(s); usedPkgIds.add(row.pkg.id); }
  }
  // Guarantee at least `autoQuota` autonomously mined (non-human-coded!) engines get tested!
  if (autoQuota > 0) {
    const autoPool = rankedPkgs
      .filter((x) => x.pkg.source === "auto-mined" && !usedPkgIds.has(x.pkg.id))
      .sort((a, b) => (b.compat + b.ucbBonus) - (a.compat + a.ucbBonus));
    let autoAdded = 0;
    for (const row of autoPool) {
      if (autoAdded >= autoQuota || shells.length >= maxShells - reserveHybrids) break;
      const s = buildOne(`Core + ${row.pkg.label} (AUTO,compat=${row.compat})`, `shell-${row.pkg.id}`, [row.pkg], pkgTarget, { island: "compact-engine" });
      if (s.legality.legal) { shells.push(s); usedPkgIds.add(row.pkg.id); autoAdded++; }
    }
  }
  if (exploreQuota > 0) {
    const explorePool = rankedPkgs
      .filter((x) => !usedPkgIds.has(x.pkg.id))
      .sort((a, b) => (a.trials - b.trials) || (b.ucbBonus - a.ucbBonus) || (b.compat - a.compat));
    for (const row of explorePool) {
      if (shells.length >= maxShells - reserveHybrids) break;
      const s = buildOne(`Core + ${row.pkg.label} (explore,compat=${row.compat})`, `shell-${row.pkg.id}`, [row.pkg], pkgTarget, { island: "compact-engine" });
      if (s.legality.legal) { shells.push(s); usedPkgIds.add(row.pkg.id); }
    }
  }
  // If knowledge has a DNA-matched legal Verified Bridge, include it when room exists
  if (knowledge && shells.length < maxShells - reserveHybrids) {
    const bridges = getMatchingVerifiedBridges(coreDna, seedCore, banlistHash, knowledge, banlist, ocgCards, ocgScripts);
    for (const br of bridges.slice(0, 1)) {
      if (shells.length >= maxShells - reserveHybrids) break;
      const bridgePkgObj = { id: br.id, label: br.label, main: br.main, extra: br.extra };
      const s = buildOne(`Core + ${br.label} [KB-BRIDGE]`, `shell-kb-${br.id}`, [bridgePkgObj], pkgTarget, { island: "compact-engine" });
      if (s.legality.legal) shells.push(s);
    }
  }
  // Fill any remaining single-package budget if exploit/explore had legality skips
  for (const row of rankedPkgs) {
    if (shells.length >= maxShells - reserveHybrids) break;
    if (usedPkgIds.has(row.pkg.id)) continue;
    const s = buildOne(`Core + ${row.pkg.label} (compat=${row.compat})`, `shell-${row.pkg.id}`, [row.pkg], pkgTarget, { island: "compact-engine" });
    if (s.legality.legal) { shells.push(s); usedPkgIds.add(row.pkg.id); }
  }

  // ISLAND D (high-ceiling-pile, 48-58c): Hybrid inter-bridged multi-engine piles
  if (shells.length < maxShells && maxSize >= 48 && rankedPkgs.length >= 2 && synergyMode !== "arch-first") {
    const p1 = rankedPkgs[0].pkg;
    const p2 = rankedPkgs[1].pkg;
    const s = buildOne(`Core + ${p1.label} + ${p2.label}`, `shell-${p1.id}-${p2.id}`, [p1, p2], Math.min(maxSize, 50), { island: "high-ceiling-pile" });
    if (s.legality.legal) shells.push(s);
  }
  if (shells.length < maxShells && maxSize >= 56 && rankedPkgs.length >= 3 && synergyMode !== "arch-first") {
    const p1 = rankedPkgs[0].pkg;
    const p2 = rankedPkgs[1].pkg;
    const p3 = rankedPkgs[2].pkg;
    const s = buildOne(`Core + 3-Engine Bridge (${p1.id}+${p2.id}+${p3.id})`, `shell-3bridge`, [p1, p2, p3], Math.min(maxSize, 58), { island: "high-ceiling-pile" });
    if (s.legality.legal) shells.push(s);
  }

  return { shells: shells.slice(0, maxShells), rankedPackages: rankedPkgs, goalPackages };
}

// ============================================================================
// Shared Size-Invariant Hash-Key CRN Shuffler (used by BOTH optimize-decklist & brew-deck!)
// Removing or adding 1-10 cards leaves ALL other cards in the exact same draw order!
// ============================================================================
function makeLocalSeededRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function hashCopyKey(seed, cardId, copyIdx) {
  let h = (Math.imul(seed >>> 0, 0x9e3779b1) ^ Math.imul(cardId >>> 0, 0x85ebca77) ^ Math.imul(copyIdx >>> 0, 0xc2b2ae3d)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function drawShuffledInvariant(mainDeckIds, count, seed) {
  const seen = new Map();
  const tagged = [];
  for (const id of mainDeckIds || []) {
    const cid = Number(id);
    const copyIdx = (seen.get(cid) || 0) + 1;
    seen.set(cid, copyIdx);
    tagged.push({ id: cid, copyIdx, key: hashCopyKey(seed, cid, copyIdx) });
  }
  tagged.sort((a, b) => (a.key - b.key) || (a.id - b.id) || (a.copyIdx - b.copyIdx));
  const ids = tagged.map((x) => x.id);
  return { hand: ids.slice(0, count), rest: ids.slice(count), rng: makeLocalSeededRng((seed ^ 0x9e3779b9) >>> 0) };
}

// ============================================================================
// Shared Engine-Level Mutation Engine (Cut Engine | Engine -> Non-Engine | Swap Engine A -> B | Add Engine)
// Used in parallel by scripts/optimize-decklist.mjs & scripts/brew-deck.mjs!
// ============================================================================
function cloneDeckObj(d) {
  return {
    ...d,
    packagesUsed: [...(d.packagesUsed || [])],
    mainDeck: (d.mainDeck || []).map((c) => ({ ...c })),
    extraDeck: (d.extraDeck || []).map((c) => ({ ...c })),
  };
}

function removeCardCopiesRespectingLock(list, cardName, maxRemove, lockedMap) {
  const low = cardName.toLowerCase();
  const idx = list.findIndex((c) => c.name.toLowerCase() === low);
  if (idx < 0) return 0;
  const minKeep = lockedMap.get(low) || 0;
  const cur = list[idx].count || 1;
  const canRemove = Math.max(0, Math.min(cur - minKeep, maxRemove));
  if (canRemove <= 0) return 0;
  const next = cur - canRemove;
  if (next <= 0) list.splice(idx, 1);
  else list[idx].count = next;
  return canRemove;
}

export function detectInstalledPackages(deckObj, packages, lockedMap = new Map()) {
  const mainMap = new Map();
  const extraMap = new Map();
  for (const c of deckObj.mainDeck || []) mainMap.set(c.name.toLowerCase(), c.count || 1);
  for (const c of deckObj.extraDeck || []) extraMap.set(c.name.toLowerCase(), c.count || 1);

  const installed = [];
  for (const pkg of packages || []) {
    const matchedMain = [];
    const matchedExtra = [];
    let distinctMainHit = 0;
    let removableMainTotal = 0;

    for (const pm of pkg.main || []) {
      const low = pm.name.toLowerCase();
      const have = mainMap.get(low) || 0;
      if (have > 0) {
        distinctMainHit++;
        const minKeep = lockedMap.get(low) || 0;
        const removable = Math.max(0, Math.min(have, pm.count || 1, have - minKeep));
        if (removable > 0) {
          matchedMain.push({ name: pm.name, count: removable });
          removableMainTotal += removable;
        }
      }
    }
    for (const pe of pkg.extra || []) {
      const low = pe.name.toLowerCase();
      const have = extraMap.get(low) || 0;
      if (have > 0) {
        const minKeep = lockedMap.get(low) || 0;
        const removable = Math.max(0, Math.min(have, pe.count || 1, have - minKeep));
        if (removable > 0) matchedExtra.push({ name: pe.name, count: removable });
      }
    }

    const threshold = Math.min(2, Math.max(1, Math.ceil((pkg.main || []).length * 0.5)));
    if (distinctMainHit >= threshold && removableMainTotal >= 2) {
      installed.push({
        pkg,
        matchedCount: distinctMainHit,
        removableMain: matchedMain,
        removableExtra: matchedExtra,
        removableMainTotal,
      });
    }
  }
  installed.sort((a, b) => (b.removableMainTotal - a.removableMainTotal) || (b.matchedCount - a.matchedCount));
  return installed;
}

export function proposeEngineLevelMutations(deckObj, opts = {}) {
  const {
    packages = [],
    coreDna = null,
    seedCore = { main: [], extra: [] },
    archCards = null,
    edPool = [],
    staplePool = [],
    banlist = null,
    ocgCards = {},
    ocgScripts = {},
    minSize = 40,
    maxSize = 60,
    lockedMap = new Map(),
    deadExtraNames = [],
    knowledge = null,
    banlistHash = "",
    rng = Math.random,
  } = opts;

  const installed = detectInstalledPackages(deckObj, packages, lockedMap);
  const installedIds = new Set(installed.map((x) => x.pkg.id));
  const usedIds = new Set([...installedIds, ...(deckObj.packagesUsed || [])]);

  const effectiveDna = coreDna || analyzeSeedCoreDna(seedCore, ocgCards, ocgScripts);
  const untriedRanked = packages
    .filter((pkg) => !usedIds.has(pkg.id))
    .map((pkg) => {
      const compat = scorePackageCompatibility(pkg, effectiveDna, seedCore, archCards);
      const exp = knowledge ? scoreExplorationPrior(pkg.id, effectiveDna, banlistHash, knowledge) : { ucbBonus: 0, priorBoost: 0 };
      return { pkg, compat, rankScore: compat + exp.priorBoost + exp.ucbBonus };
    })
    .filter((x) => x.compat > -100)
    .sort((a, b) => b.rankScore - a.rankScore);

  const mainLen = (deckObj.mainDeck || []).reduce((a, c) => a + (c.count || 1), 0);
  const extraLen = (deckObj.extraDeck || []).reduce((a, c) => a + (c.count || 1), 0);

  const backfillExtra = (d) => {
    for (const e of edPool) {
      if (d.extraDeck.reduce((a, c) => a + (c.count || 1), 0) >= 15) break;
      if (d.extraDeck.some((c) => c.name.toLowerCase() === e.name.toLowerCase())) continue;
      if (!canDeckSummonExtraCard(e.id, d.mainDeck, ocgCards, ocgScripts)) continue;
      addItemsRespectingLimit(d.extraDeck, [e], banlist, ocgCards, 15);
    }
  };
  const removeEngineFromDeck = (d, inst) => {
    let removedM = 0;
    for (const rm of inst.removableMain) removedM += removeCardCopiesRespectingLock(d.mainDeck, rm.name, rm.count, lockedMap);
    for (const re of inst.removableExtra) removeCardCopiesRespectingLock(d.extraDeck, re.name, re.count, lockedMap);
    d.packagesUsed = (d.packagesUsed || []).filter((id) => id !== inst.pkg.id);
    return removedM;
  };
  const addPkgWithEdMakeRoom = (d, pkg, targetMainCap) => {
    const stampedMain = (pkg.main || []).map((c) => ({ ...c, pkg: pkg.id }));
    addItemsRespectingLimit(d.mainDeck, stampedMain, banlist, ocgCards, targetMainCap);
    const protectedEd = getProtectedExtraNames(d, packages);
    for (const pe of pkg.extra || []) {
      const lim = getCardLimit(pe.id, banlist, ocgCards);
      if (lim <= 0) continue;
      if (!canDeckSummonExtraCard(pe.id, d.mainDeck, ocgCards, ocgScripts)) continue;
      if (d.extraDeck.some((c) => c.name.toLowerCase() === pe.name.toLowerCase())) continue;
      if (d.extraDeck.reduce((a, c) => a + (c.count || 1), 0) >= 15) {
        // Free an unlocked, non-bridge-protected Extra Deck slot (preferring telemetry deadExtra!)
        const deadHit = deadExtraNames
          .map((nm) => d.extraDeck.find((c) => c.name.toLowerCase() === nm.toLowerCase() && !protectedEd.has(c.name.toLowerCase()) && (c.count || 1) > (lockedMap.get(c.name.toLowerCase()) || 0)))
          .find(Boolean);
        const fallback = d.extraDeck.find((c) => !protectedEd.has(c.name.toLowerCase()) && (c.count || 1) > (lockedMap.get(c.name.toLowerCase()) || 0) && !pkg.extra.some((x) => x.name.toLowerCase() === c.name.toLowerCase()));
        const victim = deadHit || fallback;
        if (!victim) continue;
        removeCardCopiesRespectingLock(d.extraDeck, victim.name, 1, lockedMap);
      }
      ensureExtraItemsMinCount(d.extraDeck, [{ ...pe, pkg: pkg.id }], banlist, ocgCards, 15);
    }
    if (!d.packagesUsed.includes(pkg.id)) d.packagesUsed.push(pkg.id);
  };
  const baseViolations = new Set(validateDeckLegality(deckObj, banlist, ocgCards).violations || []);
  const verifySafe = (d) => {
    d.mainCount = d.mainDeck.reduce((a, c) => a + (c.count || 1), 0);
    d.extraCount = d.extraDeck.reduce((a, c) => a + (c.count || 1), 0);
    if (d.mainCount < minSize || d.mainCount > maxSize) return false;
    if (d.extraCount > 15) return false;
    const v = validateDeckLegality(d, banlist, ocgCards);
    if (!v.legal && v.violations.some((msg) => !baseViolations.has(msg))) return false;
    for (const [k, minKeep] of lockedMap.entries()) {
      const have = (d.mainDeck.find((c) => c.name.toLowerCase() === k)?.count || 0)
        + (d.extraDeck.find((c) => c.name.toLowerCase() === k)?.count || 0);
      if (have < minKeep) return false;
    }
    return true;
  };

  const out = [];

  if (installed.length > 0) {
    const inst = installed[Math.floor(rng() * Math.min(2, installed.length))];

    // (A) Cut secondary engine cleanly (only backfill from staples strictly up to minSize if deck drops below minSize!)
    {
      const dCut = cloneDeckObj(deckObj);
      const rmM = removeEngineFromDeck(dCut, inst);
      if (rmM > 0) {
        const curM = dCut.mainDeck.reduce((a, c) => a + (c.count || 1), 0);
        let addedFill = 0;
        if (curM < minSize) {
          addItemsRespectingLimit(dCut.mainDeck, staplePool, banlist, ocgCards, minSize);
          addedFill = dCut.mainDeck.reduce((a, c) => a + (c.count || 1), 0) - curM;
        }
        backfillExtra(dCut);
        if (verifySafe(dCut)) {
          const desc = addedFill > 0
            ? `Cut Engine -${inst.pkg.label} (-${rmM}M/+${addedFill} Fill -> ${dCut.mainCount}c)`
            : `Cut Engine -${inst.pkg.label} (-${rmM}M/-${inst.removableExtra.length}E)`;
          out.push({ kind: "cut-engine", pkgId: inst.pkg.id, desc, deck: dCut });
        }
      }
    }

    // (B) Replace secondary engine -> Compact minSize (40c) Non-Engine w/ HT Ceiling (~32%) + Turn-0 Counter Pivot!
    if (mainLen <= minSize + 4) {
      const dRep = cloneDeckObj(deckObj);
      const rmM = removeEngineFromDeck(dRep, inst);
      if (rmM > 0) {
        const curM = dRep.mainDeck.reduce((a, c) => a + (c.count || 1), 0);
        const targetM = minSize;
        const htCap = Math.max(12, Math.round(minSize * 0.32));
        const isHtCard = (c) => T1_SPENDABLE_HT_IDS.has(Number(c.id)) || /^(dominus (impulse|purge)|infinite impermanence)$/i.test(String(c.name || ""));
        const curHtCount = () => dRep.mainDeck.reduce((a, c) => a + (isHtCard(c) ? (c.count || 1) : 0), 0);
        // 1. Unlock newly-compatible Turn-0 Counter (e.g. Dominus Impulse after dropping Fiendsmith!)
        try {
          const gPkgs = synthesizeGoalPackages(dRep, effectiveDna, ocgCards, ocgScripts, banlist);
          const t0c = gPkgs.find((g) => g.kind === "turn0-counter" && g.id.startsWith("counter-") && !g.id.startsWith("counter-prot-") && !g.id.startsWith("counter-meta-"));
          if (t0c) {
            const roomHt = Math.max(0, htCap - curHtCount());
            const t0Items = (t0c.main || []).map((m) => makeDeckItem(m.id, Math.min(2, m.count || 1, Math.max(1, roomHt)), ocgCards, ocgScripts));
            addItemsRespectingLimit(dRep.mainDeck, t0Items, banlist, ocgCards, targetM);
          }
        } catch {}
        // 2. Add staples strictly up to htCap and targetM (40c)
        for (const sp of staplePool || []) {
          if (dRep.mainDeck.reduce((a, c) => a + (c.count || 1), 0) >= targetM) break;
          if (isHtCard(sp)) {
            const roomHt = htCap - curHtCount();
            if (roomHt <= 0) continue;
            addItemsRespectingLimit(dRep.mainDeck, [{ ...sp, count: Math.min(sp.count || 1, roomHt) }], banlist, ocgCards, targetM);
          } else {
            addItemsRespectingLimit(dRep.mainDeck, [sp], banlist, ocgCards, targetM);
          }
        }
        // 3. Backfill remaining slots up to minSize with archetype extenders/1-ofs before excess staples
        if (dRep.mainDeck.reduce((a, c) => a + (c.count || 1), 0) < targetM && (archCards?.mainCandidates || []).length > 0) {
          const archFill = archCards.mainCandidates
            .map((c) => makeDeckItem(c.id, Math.min(c.suggestedCopies || 1, c.limit || 3), ocgCards, ocgScripts));
          addItemsRespectingLimit(dRep.mainDeck, archFill, banlist, ocgCards, targetM);
        }
        if (dRep.mainDeck.reduce((a, c) => a + (c.count || 1), 0) < targetM) {
          addItemsRespectingLimit(dRep.mainDeck, staplePool, banlist, ocgCards, targetM);
        }
        backfillExtra(dRep);
        const afterM = dRep.mainDeck.reduce((a, c) => a + (c.count || 1), 0);
        const addedM = afterM - curM;
        if ((addedM > 0 || afterM < mainLen) && verifySafe(dRep)) {
          out.push({ kind: "engine-to-staples", pkgId: inst.pkg.id, desc: `Engine->Non-Engine: -${inst.pkg.label} -> +${addedM} Fill (${afterM}c)`, deck: dRep });
        }
      }
    }

    // (C) Swap secondary engine A -> compatible untried engine B
    if (untriedRanked.length > 0) {
      const pickB = untriedRanked[Math.floor(rng() * Math.min(3, untriedRanked.length))].pkg;
      const dSwap = cloneDeckObj(deckObj);
      const rmM = removeEngineFromDeck(dSwap, inst);
      if (rmM > 0) {
        addPkgWithEdMakeRoom(dSwap, pickB, maxSize);
        if (dSwap.mainDeck.reduce((a, c) => a + (c.count || 1), 0) < minSize) {
          addItemsRespectingLimit(dSwap.mainDeck, staplePool, banlist, ocgCards, minSize);
        }
        backfillExtra(dSwap);
        if (verifySafe(dSwap)) {
          out.push({ kind: "swap-engine", pkgId: pickB.id, desc: `Swap Engine -${inst.pkg.label} -> +${pickB.label}`, deck: dSwap });
        }
      }
    }
  }

  // (D) Add compatible untried engine (if room up to maxSize)
  if (untriedRanked.length > 0) {
    const pickAdd = untriedRanked[Math.floor(rng() * Math.min(3, untriedRanked.length))].pkg;
    const pkgMainCnt = (pickAdd.main || []).reduce((a, c) => a + (c.count || 1), 0);
    if (mainLen + pkgMainCnt <= maxSize) {
      const dAdd = cloneDeckObj(deckObj);
      addPkgWithEdMakeRoom(dAdd, pickAdd, maxSize);
      if (extraLen < 15) backfillExtra(dAdd);
      if (verifySafe(dAdd)) {
        out.push({ kind: "add-engine", pkgId: pickAdd.id, desc: `Add Engine +${pickAdd.label} (+${pkgMainCnt}M/+${(pickAdd.extra || []).length}E)`, deck: dAdd });
      }
    }
  }

  return out;
}

// CLI self-test
const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectCli) {
  const args = process.argv.slice(2);
  const cIdx = args.indexOf("--core");
  const coreStr = cIdx >= 0 && args[cIdx + 1] ? args[cIdx + 1] : "Witchcrafter Schmietta:3,Witchcrafter Creation:3,Witchcrafter Vice-Madame:1";
  const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
  const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
  const banlist = loadBanlist({ ocgCards });

  const seedCore = parseSeedCore(coreStr, "", ocgCards, ocgScripts, banlist);
  const dna = analyzeSeedCoreDna(seedCore, ocgCards, ocgScripts);
  const arch = discoverArchetypeCards(dna, seedCore, ocgCards, ocgScripts, banlist);
  const pkgs = getModularEnginePackages(ocgCards, ocgScripts, banlist);
  const edPool = getSynergisticExtraDeckPool(dna, ocgCards, ocgScripts, banlist);
  const staples = getDefaultStaplePool(ocgCards, ocgScripts, banlist);
  const { shells, rankedPackages } = assembleCandidateShells(seedCore, dna, arch, pkgs, edPool, staples, banlist, ocgCards, ocgScripts, { maxShells: 6, minSize: 40, maxSize: 50 });

  console.log(`=== BREW-ZERO ENGINE CATALOG SELF-TEST ===`);
  console.log(`Seed Core: Main=${seedCore.main.map((c) => `${c.count}x ${c.name}`).join(", ")} | Extra=${seedCore.extra.map((c) => `${c.count}x ${c.name}`).join(", ")}`);
  for (const w of seedCore.warnings) console.log(`  WARN: ${w}`);
  console.log(`Core DNA: setcodes=[${dna.setcodes.map((x) => "0x" + x.toString(16)).join(", ")}] | spellcaster=${dna.isSpellcaster} fiend=${dna.isFiend} dragon=${dna.isDragon} spellHeavy=${dna.isSpellHeavy} selfDestroy=${dna.hasSelfDestroy} discard=${dna.usesDiscard}`);
  console.log(`Archetype Discovered: ${arch.mainCandidates.length} Main, ${arch.extraCandidates.length} Extra (Top: ${arch.mainCandidates.slice(0, 6).map((c) => c.name).join(", ")})`);
  console.log(`Top Compatible Packages: ${rankedPackages.slice(0, 6).map((x) => `${x.pkg.id}(${x.compat})`).join(", ")}`);
  console.log(`Generated ${shells.length} Legal Shells:`);
  for (const s of shells) {
    console.log(`  - ${s.deck.name} [${s.deck.mainCount}M/${s.deck.extraCount}E] legal=${s.legality.legal}${s.legality.violations.length ? " (" + s.legality.violations.join("; ") + ")" : ""}`);
  }
}
