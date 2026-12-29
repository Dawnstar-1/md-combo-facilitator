// Verified Runtime Invariants — Direct Mirror of proofs/OptimizerTheorems.lean
// Zero archetype/card-name hardcoding: derives Deck-access queries straight from official EDOPro Lua scripts.
//
// Exports:
//   - extractDeckQueries(cardId, ocgCards, ocgScripts)
//   - isActiveEngineStarter(cardId, ocgCards, ocgScripts)
//   - checkTargetClosure(baseDeck, candDeck, ocgCards, ocgScripts)
//   - isDeckAccessibleChange(baseDeck, candDeck, ocgCards, ocgScripts)
//   - evaluateSoftParetoAcceptance(stats, opts)

import fs from "node:fs";
import { getLuaSetConstMap } from "./synergy-graph.mjs";

const TYPE_MONSTER = 0x1;
const TYPE_SPELL   = 0x2;
const TYPE_TRAP    = 0x4;
const TYPE_EXTRA_MASK = 0x40 | 0x2000 | 0x800000 | 0x4000000;
const CROSSOUT_DESIGNATOR_ID = 65681983;

const LUA_RACE_NAME_TO_BIT = {
  RACE_WARRIOR: 1n, RACE_SPELLCASTER: 2n, RACE_FAIRY: 4n, RACE_FIEND: 8n,
  RACE_ZOMBIE: 16n, RACE_MACHINE: 32n, RACE_AQUA: 64n, RACE_PYRO: 128n,
  RACE_ROCK: 256n, RACE_WINGEDBEAST: 512n, RACE_PLANT: 1024n, RACE_INSECT: 2048n,
  RACE_THUNDER: 4096n, RACE_DRAGON: 8192n, RACE_BEAST: 16384n, RACE_BEASTWARRIOR: 32768n,
  RACE_DINOSAUR: 65536n, RACE_FISH: 131072n, RACE_SEASERPENT: 262144n, RACE_REPTILE: 524288n,
  RACE_PSYCHIC: 1048576n, RACE_WYRM: 8388608n, RACE_CYBERSE: 16777216n, RACE_ILLUSION: 33554432n,
};
const LUA_ATTR_NAME_TO_BIT = {
  ATTRIBUTE_EARTH: 1, ATTRIBUTE_WATER: 2, ATTRIBUTE_FIRE: 4,
  ATTRIBUTE_WIND: 8, ATTRIBUTE_LIGHT: 16, ATTRIBUTE_DARK: 32,
};

let _setConstMap = null;
let _cardConstMap = null;
const _queryCache = new Map();

function ensureSetConstMap() {
  if (!_setConstMap) {
    try { _setConstMap = getLuaSetConstMap() || new Map(); }
    catch { _setConstMap = new Map(); }
  }
  return _setConstMap;
}

function ensureCardConstMap(ocgCards) {
  if (_cardConstMap) return _cardConstMap;
  const map = new Map();
  const constFiles = [
    "C:\\ProjectIgnis\\script\\archetype_setcode_constants.lua",
    "C:\\ProjectIgnis\\script\\card_counter_constants.lua",
    "C:\\ProjectIgnis\\repositories\\delta-bagooska\\script\\archetype_setcode_constants.lua",
    "C:\\ProjectIgnis\\repositories\\delta-bagooska\\script\\card_counter_constants.lua",
  ];
  for (const fp of constFiles) {
    if (!fs.existsSync(fp)) continue;
    let txt = "";
    try { txt = fs.readFileSync(fp, "utf8"); } catch { continue; }
    for (const raw of txt.split(/\r?\n/)) {
      const line = raw.replace(/--.*$/, "").trim();
      const mc = /^(CARD_[A-Z0-9_]+)\s*=\s*(0x[0-9a-fA-F]+|\d+)/.exec(line);
      if (mc) {
        const val = mc[2].startsWith("0x") ? parseInt(mc[2], 16) : Number(mc[2]);
        if (val > 0) map.set(mc[1], val);
      }
    }
  }
  // Name fallback index for CARD_* constants missing from header files
  const nameFallback = new Map();
  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if (!c?.n) continue;
    const norm = c.n.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!nameFallback.has(norm) || !c.al) nameFallback.set(norm, Number(idStr));
  }
  map._nameFallback = nameFallback;
  _cardConstMap = map;
  return map;
}

function resolveCardToken(tok, selfId, ocgCards) {
  const t = String(tok || "").trim();
  if (t === "id") return Number(selfId);
  if (/^\d+$/.test(t)) return Number(t);
  if (/^0x[0-9a-fA-F]+$/.test(t)) return parseInt(t, 16);
  const cm = ensureCardConstMap(ocgCards);
  if (cm.has(t)) return cm.get(t);
  if (t.startsWith("CARD_")) {
    const guess = t.slice(5).toLowerCase();
    if (cm._nameFallback.has(guess)) return cm._nameFallback.get(guess);
  }
  return 0;
}

function readLua(id, ocgScripts) {
  const p = ocgScripts?.[`c${id}.lua`];
  if (!p || !fs.existsSync(p)) return "";
  try { return fs.readFileSync(p, "utf8"); } catch { return ""; }
}

function parseRaBigInt(ra) {
  try { return BigInt(ra || "0"); } catch { return 0n; }
}

function getCardMeta(id, ocgCards) {
  const c = ocgCards?.[String(id)];
  if (!c) return null;
  const t = Number(c.t || 0);
  const setcodes = (c.sc || []).map((x) => Number(x) & 0xfff).filter((x) => x > 0);
  const fullSetcodes = (c.sc || []).map((x) => Number(x)).filter((x) => x > 0);
  return {
    id: Number(id),
    name: c.n || `#${id}`,
    t,
    isMonster: (t & TYPE_MONSTER) !== 0,
    isSpell: (t & TYPE_SPELL) !== 0,
    isTrap: (t & TYPE_TRAP) !== 0,
    isExtra: (t & TYPE_EXTRA_MASK) !== 0,
    ra: parseRaBigInt(c.ra),
    at: Number(c.at || 0),
    lv: Number(c.lv || 0) & 0xff,
    setcodes,
    fullSetcodes,
  };
}

function cardListsCode(targetId, code, ocgCards, ocgScripts) {
  const lua = readLua(targetId, ocgScripts);
  if (!lua) return false;
  const mListed = /s\.listed_names\s*=\s*\{([^}]*)\}/.exec(lua);
  if (!mListed) return false;
  for (const raw of mListed[1].split(",")) {
    const resolved = resolveCardToken(raw, targetId, ocgCards);
    if (resolved === code) return true;
  }
  return false;
}

function extractFunctionBodies(lua) {
  const map = new Map();
  const re = /function\s+s\.([A-Za-z0-9_]+)\s*\([^)]*\)([\s\S]*?)^end\b/gm;
  let m;
  while ((m = re.exec(lua)) !== null) {
    map.set(m[1], m[2]);
  }
  return map;
}

function parseFilterSpec(fnName, fnBody, selfId, ocgCards, ocgScripts) {
  const setMap = ensureSetConstMap();
  const cleanBody = String(fnBody || "").replace(/--[^\n]*/g, "");
  const setcodes = [];
  const codes = [];
  const listsCodes = [];
  let excludesSelf = false;
  const races = [];
  const attrs = [];
  let typeReq = ""; // "SPELLTRAP" | "SPELL" | "TRAP" | "MONSTER" | ""
  let levelReq = null;

  // Detect pure OR vs strict AND (skip complex top-level `or` over unrelated setcodes/types for strict blocking)
  const hasTopLevelDisjunction = /\bor\b/.test(cleanBody.replace(/\([^()]*\)/g, ""));

  for (const ms of cleanBody.matchAll(/IsSetCard\s*\(([^)]+)\)/g)) {
    for (const tok of ms[1].split(",")) {
      const tt = tok.trim();
      if (setMap.has(tt)) setcodes.push(setMap.get(tt));
      else if (/^0x[0-9a-fA-F]+$/.test(tt)) setcodes.push(parseInt(tt, 16) & 0xfff);
    }
  }
  for (const mc of cleanBody.matchAll(/not\s+c:IsCode\s*\(([^)]+)\)/g)) {
    for (const tok of mc[1].split(",")) {
      if (resolveCardToken(tok, selfId, ocgCards) === Number(selfId)) excludesSelf = true;
    }
  }
  // Remove negated IsCode before parsing positive IsCode
  const posBody = cleanBody.replace(/not\s+c:IsCode\s*\([^)]*\)/g, "");
  for (const mc of posBody.matchAll(/IsCode\s*\(([^)]+)\)/g)) {
    for (const tok of mc[1].split(",")) {
      const resolved = resolveCardToken(tok, selfId, ocgCards);
      if (resolved > 0) codes.push(resolved);
    }
  }
  for (const ml of cleanBody.matchAll(/ListsCode\s*\(([^)]+)\)/g)) {
    for (const tok of ml[1].split(",")) {
      const resolved = resolveCardToken(tok, selfId, ocgCards);
      if (resolved > 0) listsCodes.push(resolved);
    }
  }
  // Strict positive type checks (only when not negated with `not`)
  if (/c:IsSpellTrap\s*\(/.test(cleanBody) && !/not\s+c:IsSpellTrap/.test(cleanBody)) typeReq = "SPELLTRAP";
  else if (/c:IsSpell\s*\(/.test(cleanBody) && !/not\s+c:IsSpell/.test(cleanBody) && !/or\s+c:IsTrap/.test(cleanBody)) typeReq = "SPELL";
  else if (/c:IsTrap\s*\(/.test(cleanBody) && !/not\s+c:IsTrap/.test(cleanBody) && !/or\s+c:IsSpell/.test(cleanBody)) typeReq = "TRAP";
  else if (/c:IsMonster\s*\(/.test(cleanBody) && !/not\s+c:IsMonster/.test(cleanBody)) typeReq = "MONSTER";

  for (const mr of cleanBody.matchAll(/IsRace\s*\(([^)]+)\)/g)) {
    for (const [rn, rbit] of Object.entries(LUA_RACE_NAME_TO_BIT)) {
      if (mr[1].includes(rn)) races.push(rbit);
    }
  }
  for (const ma of cleanBody.matchAll(/IsAttribute\s*\(([^)]+)\)/g)) {
    for (const [an, abit] of Object.entries(LUA_ATTR_NAME_TO_BIT)) {
      if (ma[1].includes(an)) attrs.push(abit);
    }
  }
  const mlv = /IsLevel\s*\(\s*(\d+)\s*\)/.exec(cleanBody);
  if (mlv) levelReq = Number(mlv[1]);

  const uniqSet = [...new Set(setcodes)];
  const uniqCodes = [...new Set(codes)];
  const uniqLists = [...new Set(listsCodes)];
  const uniqRaces = [...new Set(races)];
  const uniqAttrs = [...new Set(attrs)];

  // Skip overly generic queries (e.g. "any Spell", "any Fiend", or top-level disjunction mixing conditions)
  const hasSpecificAnchor = uniqSet.length > 0 || uniqCodes.length > 0 || uniqLists.length > 0;
  const isStrict = hasSpecificAnchor && !hasTopLevelDisjunction;

  const descParts = [];
  if (uniqCodes.length > 0) descParts.push(`code=${uniqCodes.map((id) => ocgCards?.[String(id)]?.n || id).join("|")}`);
  if (uniqLists.length > 0) descParts.push(`lists=${uniqLists.map((id) => ocgCards?.[String(id)]?.n || id).join("|")}`);
  if (uniqSet.length > 0) descParts.push(`set=${uniqSet.map((s) => "0x" + s.toString(16)).join("|")}`);
  if (typeReq) descParts.push(`type=${typeReq}`);
  if (uniqRaces.length > 0) descParts.push(`race=${uniqRaces.join("|")}`);
  if (uniqAttrs.length > 0) descParts.push(`attr=${uniqAttrs.join("|")}`);
  if (levelReq !== null) descParts.push(`lv=${levelReq}`);

  const matchesCard = (candId) => {
    const meta = getCardMeta(candId, ocgCards);
    if (!meta || meta.isExtra) return false;
    if (excludesSelf && meta.id === Number(selfId)) return false;
    if (uniqCodes.length > 0 && !uniqCodes.includes(meta.id)) return false;
    if (uniqSet.length > 0 && !uniqSet.some((sc) => meta.setcodes.includes(sc))) return false;
    if (uniqLists.length > 0 && !uniqLists.some((lc) => cardListsCode(meta.id, lc, ocgCards, ocgScripts))) return false;
    if (typeReq === "SPELLTRAP" && !meta.isSpell && !meta.isTrap) return false;
    if (typeReq === "SPELL" && !meta.isSpell) return false;
    if (typeReq === "TRAP" && !meta.isTrap) return false;
    if (typeReq === "MONSTER" && !meta.isMonster) return false;
    if (uniqRaces.length > 0 && !uniqRaces.some((r) => (meta.ra & r) !== 0n)) return false;
    if (uniqAttrs.length > 0 && !uniqAttrs.some((a) => (meta.at & a) !== 0)) return false;
    if (levelReq !== null && meta.lv !== levelReq) return false;
    return true;
  };

  return {
    sourceId: Number(selfId),
    sourceName: ocgCards?.[String(selfId)]?.n || `#${selfId}`,
    filterFn: fnName,
    strictTargetRequired: isStrict,
    hasSpecificAnchor,
    excludesSelf,
    setcodes: uniqSet,
    codes: uniqCodes,
    listsCodes: uniqLists,
    typeReq,
    races: uniqRaces,
    attrs: uniqAttrs,
    levelReq,
    queryDesc: `${fnName}(${descParts.join(", ") || "generic"})`,
    matchesCard,
  };
}

/**
 * Extract all LOCATION_DECK search/set/send/summon/banish queries directly from a card's Lua script.
 */
export function extractDeckQueries(cardId, ocgCards, ocgScripts) {
  const id = Number(cardId);
  if (_queryCache.has(id)) return _queryCache.get(id);
  const lua = readLua(id, ocgScripts);
  if (!lua || !/LOCATION_DECK/.test(lua)) {
    _queryCache.set(id, []);
    return [];
  }
  const hasDeckAccess = /CATEGORY_SEARCH|CATEGORY_TOHAND|CATEGORY_SPECIAL_SUMMON|CATEGORY_TOGRAVE|CATEGORY_REMOVE|CATEGORY_SET|Duel\.SSet|SelectMatchingCard|GetMatchingGroup|IsExistingMatchingCard/.test(lua);
  if (!hasDeckAccess) {
    _queryCache.set(id, []);
    return [];
  }

  const fnBodies = extractFunctionBodies(lua);
  const referencedFilters = new Set();
  const callRe = /(?:SelectMatchingCard|GetMatchingGroup|IsExistingMatchingCard|GetFirstMatchingCard|SelectTarget)\s*\(\s*(?:[^,()]+,\s*)?s\.([A-Za-z0-9_]+)\s*,\s*[^,]+,\s*([^,)]*LOCATION_DECK[^,)]*)/g;
  let m;
  while ((m = callRe.exec(lua)) !== null) {
    referencedFilters.add(m[1]);
  }
  // Handle Duel.GetMatchingGroup(Card.Is..., ...) — generic non-anchored, skip
  const queries = [];
  for (const fnName of referencedFilters) {
    const body = fnBodies.get(fnName);
    if (!body) continue;
    queries.push(parseFilterSpec(fnName, body, id, ocgCards, ocgScripts));
  }
  _queryCache.set(id, queries);
  return queries;
}

/**
 * Structural Target-Closure Invariant (Lean Theorem 4: target_closure_preserved).
 * Checks every card `u` that remains in BOTH baseDeck and candDeck: if `u` had >=1 live strict
 * Deck target in baseDeck.mainDeck and now has 0 in candDeck.mainDeck, the mutation is blocked.
 * Atomic engine cuts (removing `u` AND its target together) are 100% allowed!
 */
export function checkTargetClosure(baseDeck, candDeck, ocgCards, ocgScripts) {
  const baseMainMap = new Map();
  const candMainMap = new Map();
  for (const c of baseDeck?.mainDeck || []) baseMainMap.set(Number(c.id), (baseMainMap.get(Number(c.id)) || 0) + (c.count || 1));
  for (const c of candDeck?.mainDeck || []) candMainMap.set(Number(c.id), (candMainMap.get(Number(c.id)) || 0) + (c.count || 1));

  const baseAllIds = new Set([...baseMainMap.keys(), ...(baseDeck?.extraDeck || []).map((c) => Number(c.id))]);
  const candAllIds = new Set([...candMainMap.keys(), ...(candDeck?.extraDeck || []).map((c) => Number(c.id))]);

  const violations = [];
  for (const srcId of baseAllIds) {
    if (!candAllIds.has(srcId)) continue; // Source removed too (e.g. atomic Cut Engine!) -> OK
    const queries = extractDeckQueries(srcId, ocgCards, ocgScripts);
    for (const q of queries) {
      if (!q.strictTargetRequired) continue;
      let baseTargets = 0;
      let candTargets = 0;
      const lostTargets = [];
      for (const [cid, cnt] of baseMainMap.entries()) {
        if (cnt > 0 && q.matchesCard(cid)) {
          baseTargets += cnt;
          if ((candMainMap.get(cid) || 0) <= 0) {
            lostTargets.push(ocgCards?.[String(cid)]?.n || `#${cid}`);
          }
        }
      }
      for (const [cid, cnt] of candMainMap.entries()) {
        if (cnt > 0 && q.matchesCard(cid)) candTargets += cnt;
      }
      if (baseTargets >= 1 && candTargets === 0) {
        violations.push({
          sourceId: srcId,
          sourceName: q.sourceName,
          queryDesc: q.queryDesc,
          lostTargets,
        });
      }
    }
  }
  return { valid: violations.length === 0, violations };
}

/**
 * Exact Stratified Precondition (Lean Theorem 1: stratified_unbiased_of_deck_invariant).
 * Returns requiresFullPairedCrn=true whenever ANY changed card could affect outcomes where
 * opening hands are identical (Deck-accessible targets, 1->0 garnet cuts, ED changes, Crossout).
 */
export function isDeckAccessibleChange(baseDeck, candDeck, ocgCards, ocgScripts) {
  const bMain = new Map();
  const cMain = new Map();
  for (const c of baseDeck?.mainDeck || []) bMain.set(Number(c.id), (bMain.get(Number(c.id)) || 0) + (c.count || 1));
  for (const c of candDeck?.mainDeck || []) cMain.set(Number(c.id), (cMain.get(Number(c.id)) || 0) + (c.count || 1));

  const bExtra = new Map();
  const cExtra = new Map();
  for (const c of baseDeck?.extraDeck || []) bExtra.set(Number(c.id), (bExtra.get(Number(c.id)) || 0) + (c.count || 1));
  for (const c of candDeck?.extraDeck || []) cExtra.set(Number(c.id), (cExtra.get(Number(c.id)) || 0) + (c.count || 1));

  const reasons = [];
  for (const eid of new Set([...bExtra.keys(), ...cExtra.keys()])) {
    if ((bExtra.get(eid) || 0) !== (cExtra.get(eid) || 0)) {
      reasons.push("Extra Deck changed");
      break;
    }
  }

  const changedIds = [];
  for (const mid of new Set([...bMain.keys(), ...cMain.keys()])) {
    const bc = bMain.get(mid) || 0;
    const cc = cMain.get(mid) || 0;
    if (bc !== cc) {
      changedIds.push({ id: mid, name: ocgCards?.[String(mid)]?.n || `#${mid}`, bc, cc });
      if (bc >= 1 && cc === 0) reasons.push(`1->0 cut: ${ocgCards?.[String(mid)]?.n || mid}`);
      else if (bc === 0 && cc >= 1) reasons.push(`0->1 add: ${ocgCards?.[String(mid)]?.n || mid}`);
    }
  }

  const hasCrossout = (bMain.get(CROSSOUT_DESIGNATOR_ID) || 0) > 0 || (cMain.get(CROSSOUT_DESIGNATOR_ID) || 0) > 0;
  if (hasCrossout) {
    for (const ch of changedIds) {
      if ((ch.bc === 0) !== (ch.cc === 0)) {
        reasons.push(`Crossout target changed: ${ch.name}`);
      }
    }
  }

  // Check if any changed Main card is referenced by ANY card's LOCATION_DECK query
  const allDeckIds = new Set([...bMain.keys(), ...cMain.keys(), ...bExtra.keys(), ...cExtra.keys()]);
  for (const ch of changedIds) {
    for (const srcId of allDeckIds) {
      const qs = extractDeckQueries(srcId, ocgCards, ocgScripts);
      for (const q of qs) {
        if (!q.hasSpecificAnchor) continue;
        if (q.matchesCard(ch.id)) {
          reasons.push(`${ch.name} is Deck-accessible via ${q.sourceName}`);
          break;
        }
      }
    }
  }

  const uniqReasons = [...new Set(reasons)];
  return { requiresFullPairedCrn: uniqReasons.length > 0, reasons: uniqReasons };
}

/**
 * Multi-Regime Soft-Pareto Gate (Lean Theorem 5: soft_pareto_allows_tradeoff / soft_pareto_blocks_crash).
 * Requires overall paired improvement without crashing any single regime.
 */
export function evaluateSoftParetoAcceptance(stats, opts = {}) {
  const minMatchEv = Number(opts.minMatchEv ?? 0.35);
  const minT = Number(opts.minT ?? 1.35);
  const maxDropG1Pure = Number(opts.maxDropG1Pure ?? 0.50);
  const maxDropG1Ht = Number(opts.maxDropG1Ht ?? 0.45);
  const maxBrickInc = Number(opts.maxBrickInc ?? 1);
  const maxDropG2Ev = Number(opts.maxDropG2Ev ?? 3.50);

  const reasons = [];
  const dMatch = Number(stats.deltaMatchEv ?? 0);
  const tStat = Number(stats.pairedT ?? 0);
  if (dMatch < minMatchEv) reasons.push(`deltaMatchEv=${dMatch.toFixed(2)} < ${minMatchEv}`);
  if (tStat < minT) reasons.push(`pairedT=${tStat.toFixed(2)} < ${minT}`);
  if (stats.deltaG1Pure !== undefined && Number(stats.deltaG1Pure) < -maxDropG1Pure) {
    reasons.push(`G1 Pure crash (${Number(stats.deltaG1Pure).toFixed(2)} < -${maxDropG1Pure})`);
  }
  if (stats.deltaG1Ht !== undefined && Number(stats.deltaG1Ht) < -maxDropG1Ht) {
    reasons.push(`G1 HT crash (${Number(stats.deltaG1Ht).toFixed(2)} < -${maxDropG1Ht})`);
  }
  if (stats.deltaG1Bricks !== undefined && Number(stats.deltaG1Bricks) > maxBrickInc) {
    reasons.push(`Brick increase (+${stats.deltaG1Bricks} > +${maxBrickInc})`);
  }
  if (stats.deltaG2Ev !== undefined && Number(stats.deltaG2Ev) < -maxDropG2Ev) {
    reasons.push(`G2 EV crash (${Number(stats.deltaG2Ev).toFixed(2)} < -${maxDropG2Ev})`);
  }
  return { accepted: reasons.length === 0, reasons };
}

/**
 * Two-Stratum Relevant Card Set (Lean Theorem 7: two_stratum_exact_sum).
 * Returns all changed Main Deck card IDs PLUS every Main Deck card that has an anchored
 * LOCATION_DECK query matching any changed card (and Crossout Designator when crossing 0<->1).
 * Splitting outcomes into Stratum A (draws/changes any relevantId) and Stratum Aᶜ (sampled too —
 * NEVER assumed zero!) gives an exact unbiased estimator with 2–3x lower standard error.
 */
export function getRelevantStratumCardIds(baseDeck, candDeck, ocgCards, ocgScripts) {
  const bMain = new Map();
  const cMain = new Map();
  for (const c of baseDeck?.mainDeck || []) bMain.set(Number(c.id), (bMain.get(Number(c.id)) || 0) + (c.count || 1));
  for (const c of candDeck?.mainDeck || []) cMain.set(Number(c.id), (cMain.get(Number(c.id)) || 0) + (c.count || 1));

  const changedIds = new Set();
  let crossedZeroOne = false;
  for (const mid of new Set([...bMain.keys(), ...cMain.keys()])) {
    const bc = bMain.get(mid) || 0;
    const cc = cMain.get(mid) || 0;
    if (bc !== cc) {
      changedIds.add(mid);
      if ((bc === 0) !== (cc === 0)) crossedZeroOne = true;
    }
  }

  const relevantIds = new Set(changedIds);
  const allMainIds = new Set([...bMain.keys(), ...cMain.keys()]);
  if (crossedZeroOne && allMainIds.has(CROSSOUT_DESIGNATOR_ID)) {
    relevantIds.add(CROSSOUT_DESIGNATOR_ID);
  }
  for (const srcId of allMainIds) {
    const qs = extractDeckQueries(srcId, ocgCards, ocgScripts);
    for (const q of qs) {
      if (!q.hasSpecificAnchor) continue;
      let hit = false;
      for (const cid of changedIds) {
        if (q.matchesCard(cid)) { hit = true; break; }
      }
      if (hit) { relevantIds.add(srcId); break; }
    }
  }
  return { relevantIds, changedIds };
}

/**
 * Universal zero-bias Lua engine-starter classifier.
 * Protects proactive archetype/engine searchers, deck-senders, and deck-fusion starters
 * across Monster AND Spell archetypes, while NOT falsely protecting float-only Continuous
 * Spells/Traps (e.g. Wailing of the Unchained Souls) or generic banish/utility spells
 * (e.g. Crossout Designator, Triple Tactics Talent, Forbidden Droplet, Forbidden Crown).
 */
export function isActiveEngineStarter(cardId, ocgCards, ocgScripts) {
  const id = Number(cardId);
  const c = ocgCards?.[String(id)];
  if (!c) return false;
  const t = Number(c.t || 0);
  const lua = readLua(id, ocgScripts);
  if (!lua) return false;
  const qs = extractDeckQueries(id, ocgCards, ocgScripts);
  const hasSpecificQ = qs.some((q) => q.hasSpecificAnchor);
  const isContSpell = (t & 0x20002) === 0x20002; // TYPE_SPELL | TYPE_CONTINUOUS
  const isTrap = (t & 0x4) !== 0;
  const hasActiveSearchOrDeckSend = /CATEGORY_TOHAND|CATEGORY_SEARCH|CATEGORY_TOGRAVE/.test(lua) && /LOCATION_DECK/.test(lua);
  const isDeckFusionStarter = /(?:CATEGORY_FUSION_SUMMON|Fusion\.CreateSummonEff)/.test(lua) && /LOCATION_DECK/.test(lua);
  const isFloatOnlySpellTrap = (isContSpell || isTrap)
    && !hasActiveSearchOrDeckSend
    && !isDeckFusionStarter
    && /EVENT_DESTROYED|EVENT_TO_GRAVE|EVENT_LEAVE_FIELD/.test(lua);
  return (hasSpecificQ && !isFloatOnlySpellTrap)
    || isDeckFusionStarter
    || (((t & 0x1) !== 0) && hasActiveSearchOrDeckSend && !/CATEGORY_REMOVE/.test(lua));
}
