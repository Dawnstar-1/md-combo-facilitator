// Brew-Zero Yugipedia-Style Bidirectional Related-Card & 2-Hop Cross-Engine Bridge Graph
// Parses all 22,000+ official EDOPro Lua scripts (read-only) for:
//   - s.listed_names  (explicit CARD_* / ID mentions -> searches, mentioned-by, shared hubs like Eternal Soul / Dark Magician / Light and Darkness Ritual!)
//   - s.listed_series (explicit SET_* archetype links -> Sinful Spoils <-> Azamina <-> Endymion <-> Dark Magician!)
//   - Typed bridge predicates (sendsDeckToGy, revivesGy, onSpSummon, setsFromDeck, searchesDeck, quickHand, bouncesCard, ritual/fusion)
//   - Race & Level hints so 2-hop bridges like Magicians' Souls -> Diabellstar the Black Witch -> Deception -> Azamina Ilia Silvia
//     and Magicians' Souls -> Selene, Queen of the Master Magicians emerge purely from official Lua scripts!
//
// CLI:
//   node src/synergy-graph.mjs --build
//   node src/synergy-graph.mjs --query "Eternal Soul"
//   node src/synergy-graph.mjs --query "Mind Shuffle,Fydraulis Harmonia"
//   node src/synergy-graph.mjs --query "Dark Magician of Destruction"

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadBanlist, getCardLimit } from "./md-banlist.mjs";
import { T1_SPENDABLE_HT_IDS } from "./universal-deck-profiler.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DEFAULT_GRAPH_PATH = path.join(ROOT, "data", "synergy-graph.json");

const TYPE_MONSTER = 0x1;
const TYPE_SPELL   = 0x2;
const TYPE_TRAP    = 0x4;
const TYPE_NORMAL  = 0x10;
const TYPE_FUSION  = 0x40;
const TYPE_RITUAL  = 0x80;
const TYPE_SYNCHRO = 0x2000;
const TYPE_XYZ     = 0x800000;
const TYPE_LINK    = 0x4000000;
const TYPE_EXTRA_MASK = TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK;

const CONSTANT_FILES = [
  "C:\\ProjectIgnis\\script\\archetype_setcode_constants.lua",
  "C:\\ProjectIgnis\\script\\card_counter_constants.lua",
  "C:\\ProjectIgnis\\repositories\\delta-bagooska\\script\\archetype_setcode_constants.lua",
  "C:\\ProjectIgnis\\repositories\\delta-bagooska\\script\\card_counter_constants.lua",
];

const RACE_NAME_TO_BIT = {
  RACE_WARRIOR: "1",
  RACE_SPELLCASTER: "2",
  RACE_FAIRY: "4",
  RACE_FIEND: "8",
  RACE_ZOMBIE: "16",
  RACE_MACHINE: "32",
  RACE_AQUA: "64",
  RACE_PYRO: "128",
  RACE_ROCK: "256",
  RACE_WINGEDBEAST: "512",
  RACE_PLANT: "1024",
  RACE_INSECT: "2048",
  RACE_THUNDER: "4096",
  RACE_DRAGON: "8192",
  RACE_BEAST: "16384",
  RACE_BEASTWARRIOR: "32768",
  RACE_DINOSAUR: "65536",
  RACE_FISH: "131072",
  RACE_SEASERPENT: "262144",
  RACE_REPTILE: "524288",
  RACE_PSYCHIC: "1048576",
  RACE_CYBERSE: "16777216",
  RACE_ILLUSION: "33554432",
};

function parseLuaConstants() {
  const cardConst = new Map();
  const setConst = new Map();
  for (const fp of CONSTANT_FILES) {
    if (!fs.existsSync(fp)) continue;
    let txt = "";
    try { txt = fs.readFileSync(fp, "utf8"); } catch { continue; }
    for (const raw of txt.split(/\r?\n/)) {
      const line = raw.replace(/--.*$/, "").trim();
      const mc = /^(CARD_[A-Z0-9_]+)\s*=\s*(0x[0-9a-fA-F]+|\d+)/.exec(line);
      if (mc) {
        const val = mc[2].startsWith("0x") ? parseInt(mc[2], 16) : Number(mc[2]);
        if (val > 0) cardConst.set(mc[1], val);
        continue;
      }
      const ms = /^(SET_[A-Z0-9_]+)\s*=\s*(0x[0-9a-fA-F]+|\d+)/.exec(line);
      if (ms) {
        const val = ms[2].startsWith("0x") ? parseInt(ms[2], 16) : Number(ms[2]);
        if (val > 0) setConst.set(ms[1], val & 0xfff);
      }
    }
  }
  return { cardConst, setConst };
}

function buildNormalizedNameMap(ocgCards) {
  const map = new Map();
  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if (!c?.n) continue;
    const norm = c.n.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!map.has(norm) || !c.al) map.set(norm, Number(idStr));
  }
  return map;
}

function resolveCardConst(tok, selfId, cardConst, normNameMap, ocgCards) {
  if (tok === "id") return selfId;
  if (/^\d+$/.test(tok)) return Number(tok);
  if (cardConst.has(tok)) return cardConst.get(tok);
  if (tok.startsWith("CARD_")) {
    const guess = tok.slice(5).toLowerCase();
    if (normNameMap.has(guess)) {
      const resolved = normNameMap.get(guess);
      cardConst.set(tok, resolved);
      return resolved;
    }
  }
  return 0;
}

function extractRaceHints(luaSlice) {
  const out = [];
  for (const [rName, rBit] of Object.entries(RACE_NAME_TO_BIT)) {
    if (luaSlice.includes(rName)) out.push(rBit);
  }
  return out;
}

function extractMinLv(luaSlice) {
  const m = /IsLevelAbove\s*\(\s*(\d+)\s*\)/.exec(luaSlice);
  return m ? Number(m[1]) : 0;
}

export function buildSynergyGraph(ocgCards, ocgScripts, cachePath = DEFAULT_GRAPH_PATH) {
  const t0 = Date.now();
  const { cardConst, setConst } = parseLuaConstants();
  const normNameMap = buildNormalizedNameMap(ocgCards);
  const nodes = {};
  const setNames = {};
  for (const [k, v] of setConst.entries()) {
    if (!setNames[String(v)]) setNames[String(v)] = k.replace(/^SET_/, "").toLowerCase();
  }

  let scriptedCount = 0;
  let edgeCount = 0;

  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if (!c || c.al || !c.n) continue;
    const t = Number(c.t || 0);
    if ((t & (TYPE_MONSTER | TYPE_SPELL | TYPE_TRAP)) === 0) continue;
    const luaPath = ocgScripts?.[`c${idStr}.lua`];
    if (!luaPath || !fs.existsSync(luaPath)) continue;
    let lua = "";
    try { lua = fs.readFileSync(luaPath, "utf8"); } catch { continue; }
    scriptedCount++;

    const selfId = Number(idStr);
    const mentionsIds = [];
    const mentionsSeries = [];
    const ownSeries = [...new Set((c.sc || []).map((x) => Number(x) & 0xfff).filter((x) => x > 0))];

    const lnMatch = /s\.listed_names\s*=\s*\{([^}]*)\}/.exec(lua);
    if (lnMatch) {
      for (const rawTok of lnMatch[1].split(",")) {
        const tok = rawTok.replace(/--.*$/, "").trim();
        if (!tok) continue;
        const cid = resolveCardConst(tok, selfId, cardConst, normNameMap, ocgCards);
        if (cid > 0 && cid !== selfId && !mentionsIds.includes(cid)) mentionsIds.push(cid);
      }
    }

    const lsMatch = /s\.listed_series\s*=\s*\{([^}]*)\}/.exec(lua);
    if (lsMatch) {
      for (const rawTok of lsMatch[1].split(",")) {
        const tok = rawTok.replace(/--.*$/, "").trim();
        if (!tok) continue;
        let sc = 0;
        if (/^0x[0-9a-fA-F]+$/i.test(tok)) sc = parseInt(tok, 16) & 0xfff;
        else if (/^\d+$/.test(tok)) sc = Number(tok) & 0xfff;
        else if (setConst.has(tok)) sc = setConst.get(tok);
        if (sc > 0 && !mentionsSeries.includes(sc)) mentionsSeries.push(sc);
      }
    }

    edgeCount += mentionsIds.length + mentionsSeries.length;

    // Compact typed bridge capability flags
    const sendsDeckToGy = /CATEGORY_TOGRAVE/.test(lua) && /LOCATION_DECK/.test(lua);
    const searchesDeck = /CATEGORY_SEARCH|CATEGORY_TOHAND/.test(lua) && /LOCATION_DECK/.test(lua);
    const ssFromDeck = /CATEGORY_SPECIAL_SUMMON/.test(lua) && /LOCATION_DECK/.test(lua);
    const setsFromDeck = /Duel\.SSet/.test(lua) && /LOCATION_DECK/.test(lua);
    const revivesGy = /CATEGORY_SPECIAL_SUMMON/.test(lua) && /LOCATION_GRAVE/.test(lua);
    const onSpSummon = /EVENT_SPSUMMON_SUCCESS/.test(lua);
    const gyTrigger = /LOCATION_GRAVE/.test(lua) && /EVENT_TO_GRAVE|SetRange\([^)]*LOCATION_GRAVE/.test(lua);
    const quickHand = /EFFECT_TYPE_QUICK_O/.test(lua) && /LOCATION_HAND/.test(lua);
    const bouncesCard = /CATEGORY_TOHAND/.test(lua) && /LOCATION_MZONE|LOCATION_ONFIELD/.test(lua);
    const ritualRelated = (t & TYPE_RITUAL) !== 0 || /Ritual\./.test(lua);
    const fusionRelated = (t & TYPE_FUSION) !== 0 || /Fusion\./.test(lua);
    const hasNegate = /CATEGORY_NEGATE|CATEGORY_DISABLE/.test(lua);
    const hasDestroy = /CATEGORY_DESTROY/.test(lua);
    const hasDraw = /CATEGORY_DRAW/.test(lua);

    let flags = 0;
    if (sendsDeckToGy) flags |= 1;
    if (searchesDeck) flags |= 2;
    if (ssFromDeck) flags |= 4;
    if (setsFromDeck) flags |= 8;
    if (revivesGy) flags |= 16;
    if (onSpSummon) flags |= 32;
    if (gyTrigger) flags |= 64;
    if (quickHand) flags |= 128;
    if (bouncesCard) flags |= 256;
    if (ritualRelated) flags |= 512;
    if (fusionRelated) flags |= 1024;
    if (hasNegate) flags |= 2048;
    if (hasDestroy) flags |= 4096;
    if (hasDraw) flags |= 8192;

    const sendRaces = sendsDeckToGy ? extractRaceHints(lua) : [];
    const reviveRaces = revivesGy ? extractRaceHints(lua) : [];
    const minLv = (sendsDeckToGy || revivesGy || searchesDeck) ? extractMinLv(lua) : 0;

    // Only keep fields that carry actual info to keep JSON compact & fast
    const node = { f: flags };
    if (mentionsIds.length) node.m = mentionsIds;
    if (mentionsSeries.length) node.ms = mentionsSeries;
    if (ownSeries.length) node.s = ownSeries;
    if (sendRaces.length) node.sr = sendRaces;
    if (reviveRaces.length) node.rr = reviveRaces;
    if (minLv > 0) node.ml = minLv;
    nodes[idStr] = node;
  }

  const graph = {
    version: 1,
    builtAt: new Date().toISOString(),
    scriptedCount,
    edgeCount,
    buildMs: Date.now() - t0,
    setNames,
    nodes,
  };
  if (cachePath) {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(graph), "utf8");
  }
  return graph;
}

const _runtimeIndexCache = new WeakMap();
function getReverseIndex(graph) {
  if (_runtimeIndexCache.has(graph)) return _runtimeIndexCache.get(graph);
  const mentionedBy = new Map();
  const seriesMembers = new Map();
  const seriesSupporters = new Map();
  const raceSendPayoffs = new Map(); // raceBit -> array of ids (onSpSummon && (setsFromDeck|searchesDeck|ssFromDeck))
  const raceReviveExtra = new Map(); // raceBit -> array of extra deck ids (revivesGy)

  const pushMap = (map, key, val) => {
    let arr = map.get(key);
    if (!arr) { arr = []; map.set(key, arr); }
    arr.push(val);
  };

  for (const [idStr, n] of Object.entries(graph.nodes || {})) {
    const id = Number(idStr);
    if (n.m) for (const targetId of n.m) pushMap(mentionedBy, targetId, id);
    if (n.s) for (const sc of n.s) pushMap(seriesMembers, sc, id);
    if (n.ms) for (const sc of n.ms) pushMap(seriesSupporters, sc, id);
  }
  const idx = { mentionedBy, seriesMembers, seriesSupporters };
  _runtimeIndexCache.set(graph, idx);
  return idx;
}

export function loadSynergyGraph(ocgCards, ocgScripts, cachePath = DEFAULT_GRAPH_PATH) {
  if (fs.existsSync(cachePath)) {
    try {
      const g = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      if (g && g.version === 1 && g.nodes) return g;
    } catch {}
  }
  return buildSynergyGraph(ocgCards, ocgScripts, cachePath);
}

function cardRoleBonus(node, c) {
  const f = node?.f || 0;
  const t = Number(c?.t || 0);
  const lv = Number(c?.lv || 0) & 0xff;
  const isExtra = (t & TYPE_EXTRA_MASK) !== 0;
  let b = 0;
  if (f & 2) b += 24;   // searchesDeck
  if (f & 4) b += 22;   // ssFromDeck
  if (f & 8) b += 18;   // setsFromDeck
  if (f & 1) b += 14;   // sendsDeckToGy
  if (f & 16) b += 12;  // revivesGy
  if (f & 32) b += 10;  // onSpSummon
  if (f & 2048) b += 16;// hasNegate
  if (f & 128) b += 10; // quickHand
  if (f & 8192) b += 8; // hasDraw
  if (f & 64) b += 6;   // gyTrigger
  if (!isExtra && (t & TYPE_MONSTER) && lv >= 1 && lv <= 4) b += 8;
  if (!isExtra && (t & TYPE_NORMAL)) b -= 40;
  return b;
}

/**
 * Yugipedia-style Bidirectional Related-Card + 2-Hop Cross-Engine Bridge Discovery.
 */
export function queryRelatedAndBridges(seedCardIds, graph, ocgCards, banlist) {
  const rev = getReverseIndex(graph);
  const nodes = graph.nodes || {};
  const seedSet = new Set(seedCardIds.map(Number).filter(Boolean));
  const relatedScores = new Map(); // id -> { score, reasons: Set }
  const bridgeScores = new Map();  // id -> { score, reasons: Set }
  const discoveredChains = [];
  const bridgeSeriesIds = new Set();

  const addHit = (map, id, score, reason) => {
    if (!id || seedSet.has(id)) return;
    const c = ocgCards?.[String(id)];
    if (!c || c.al || !nodes[String(id)]) return;
    if ((Number(c.t || 0) & TYPE_NORMAL) !== 0) return;
    if (getCardLimit(id, banlist, ocgCards) <= 0) return;
    let rec = map.get(id);
    if (!rec) { rec = { id, score: 0, reasons: new Set() }; map.set(id, rec); }
    rec.score += score;
    if (reason && rec.reasons.size < 4) rec.reasons.add(reason);
  };

  // Skip ultra-generic mega-hubs (like Dark Magician = 46986414 has >80 mentions -> cap sibling fanout nicely)
  const mentionHubs = new Set();
  const seedSeries = new Set();
  const seedMentionsSeries = new Set();

  // --- TIER 1: Direct Yugipedia-Style Related Cards (with IDF umbrella-setcode dampening!) ---
  const seedRaces = new Set();
  const seedAttrs = new Set();
  for (const sid of seedSet) {
    const sc = ocgCards?.[String(sid)];
    if (!sc) continue;
    if (sc.ra && String(sc.ra) !== "0") seedRaces.add(String(sc.ra));
    if (sc.at) seedAttrs.add(Number(sc.at));
  }
  const hasSeedMechanic = (n) => {
    const f = n?.f || 0;
    for (const sid of seedSet) {
      const sf = nodes[String(sid)]?.f || 0;
      if ((sf & 512) && (f & 512)) return true; // both Ritual
      if ((sf & 1024) && (f & 1024)) return true; // both Fusion
    }
    return false;
  };
  const idfSeriesScore = (baseScore, memCount) => {
    if (memCount <= 35) return baseScore;
    return Math.max(12, Math.round(baseScore * (22 / Math.sqrt(memCount * 14))));
  };

  for (const sid of seedSet) {
    const sn = nodes[String(sid)];
    const sName = ocgCards?.[String(sid)]?.n || `#${sid}`;
    if (!sn) continue;

    // 1. Cards explicitly mentioned by seed (highest priority — exact Yugipedia links!)
    for (const mid of sn.m || []) {
      addHit(relatedScores, mid, 75, `listed-by:${sName}`);
      mentionHubs.add(mid);
    }
    // 2. Cards that explicitly mention seed
    for (const srcId of rev.mentionedBy.get(sid) || []) {
      addHit(relatedScores, srcId, 75, `lists:${sName}`);
    }
    // 3. Same own series (with IDF dampening on giant umbrella setcodes like Magician / Archfiend / Chaos / Number!)
    for (const sc of sn.s || []) {
      seedSeries.add(sc);
      const mems = rev.seriesMembers.get(sc) || [];
      const wMem = idfSeriesScore(48, mems.length);
      const isUmbrella = mems.length > 45;
      for (const memId of mems) {
        const mc = ocgCards?.[String(memId)];
        const mn = nodes[String(memId)];
        if (isUmbrella && mc && mn) {
          const raceOk = seedRaces.has(String(mc.ra || "0"));
          const attrOk = seedAttrs.has(Number(mc.at || 0));
          const explicitOk = (mn.m || []).some((x) => seedSet.has(x)) || (mn.ms || []).some((x) => seedSeries.has(x));
          const mechOk = hasSeedMechanic(mn);
          if (!raceOk && !attrOk && !explicitOk && !mechOk) continue;
        }
        addHit(relatedScores, memId, wMem, `series:${graph.setNames?.[String(sc)] || sc}`);
      }
      const sups = rev.seriesSupporters.get(sc) || [];
      const wSup = idfSeriesScore(45, mems.length);
      for (const supId of sups) {
        if (isUmbrella) {
          const scCard = ocgCards?.[String(supId)];
          const scNode = nodes[String(supId)];
          if (scCard && scNode && !seedRaces.has(String(scCard.ra || "0")) && !seedAttrs.has(Number(scCard.at || 0)) && !hasSeedMechanic(scNode)) continue;
        }
        addHit(relatedScores, supId, wSup, `supports-series:${graph.setNames?.[String(sc)] || sc}`);
      }
    }
    // 4. Series listed by seed
    for (const sc of sn.ms || []) {
      seedMentionsSeries.add(sc);
      const mems = rev.seriesMembers.get(sc) || [];
      const wMem = idfSeriesScore(52, mems.length);
      for (const memId of mems) {
        addHit(relatedScores, memId, wMem, `listed-series:${graph.setNames?.[String(sc)] || sc}`);
      }
    }
  }

  // 5. Shared Mention Hub Siblings (e.g. Mind Shuffle -> Light & Darkness Ritual -> Skull Archfiend, BLS, Griffoh!)
  for (const hubId of mentionHubs) {
    const hubName = ocgCards?.[String(hubId)]?.n || `#${hubId}`;
    const siblings = rev.mentionedBy.get(hubId) || [];
    const rankedSibs = siblings
      .filter((id) => !seedSet.has(id) && ocgCards?.[String(id)] && nodes[String(id)])
      .map((id) => ({ id, rb: cardRoleBonus(nodes[String(id)], ocgCards[String(id)]) }))
      .sort((a, b) => b.rb - a.rb)
      .slice(0, 28);
    for (const sib of rankedSibs) {
      addHit(relatedScores, sib.id, 55, `shares-hub:${hubName}`);
    }
  }

  // --- TIER 2: 2-Hop Cross-Engine Bridge Discovery ---
  // Collect working pool (Seed + top 35 Tier 1 related cards)
  const topRelatedIds = [...relatedScores.values()]
    .map((r) => ({ ...r, total: r.score + cardRoleBonus(nodes[String(r.id)], ocgCards[String(r.id)]) }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 35)
    .map((r) => r.id);
  const workingPool = [...new Set([...seedSet, ...topRelatedIds])];

  // Hop 2A: Send-to-GY -> Revive -> On-SpSummon Set/Search Bridge!
  // (e.g. Magicians' Souls [send Lv6+ Spellcaster] -> Diabellstar the Black Witch [Lv7 Spellcaster, onSpSummon+setsFromDeck]
  //       + Selene [Extra Deck Spellcaster reviver] -> Deception of the Sinful Spoils -> Azamina Ilia Silvia!)
  const senderRaces = new Map(); // raceBit -> { minLv, viaName }
  let hasRitual = false;
  let hasQuickHand = false;
  let hasBounce = false;

  for (const wid of workingPool) {
    const wn = nodes[String(wid)];
    const wc = ocgCards?.[String(wid)];
    if (!wn || !wc) continue;
    if (wn.f & 512) hasRitual = true;
    if (wn.f & 128) hasQuickHand = true;
    if (wn.f & 256) hasBounce = true;
    if ((wn.f & 1) && wn.sr && wn.sr.length > 0) {
      for (const r of wn.sr) {
        if (!senderRaces.has(r)) senderRaces.set(r, { minLv: wn.ml || 1, viaName: wc.n });
      }
    }
  }

  if (senderRaces.size > 0) {
    const candidatePayoffs = [];
    const candidateRevivers = [];
    for (const [idStr, n] of Object.entries(nodes)) {
      const id = Number(idStr);
      if (seedSet.has(id) || relatedScores.has(id)) continue;
      const c = ocgCards?.[idStr];
      if (!c || c.al || (Number(c.t || 0) & TYPE_NORMAL)) continue;
      if (getCardLimit(id, banlist, ocgCards) <= 0) continue;
      const t = Number(c.t || 0);
      const isExtra = (t & TYPE_EXTRA_MASK) !== 0;
      const lv = Number(c.lv || 0) & 0xff;
      const ra = String(c.ra || "0");

      // Main Deck payoff matching sender's race & level with on-SpSummon Set/Search/SS from Deck!
      if (!isExtra && (t & TYPE_MONSTER) && senderRaces.has(ra) && (n.f & 32) && (n.f & (8 | 2 | 4))) {
        const info = senderRaces.get(ra);
        if (lv >= Math.max(5, info.minLv)) {
          let pScore = 40 + cardRoleBonus(n, c);
          if (n.f & 8) pScore += 18; // setsFromDeck (e.g. Diabellstar!)
          if (n.ms && n.ms.length > 0) pScore += 12; // bridges straight into another archetype!
          candidatePayoffs.push({ id, name: c.n, score: pScore, viaName: info.viaName, race: ra });
        }
      }
      // Extra Deck reviver matching sender's race (e.g. Selene for Spellcasters!)
      if (isExtra && (n.f & 16) && n.rr) {
        const matchR = n.rr.find((r) => senderRaces.has(r));
        if (matchR) {
          const info = senderRaces.get(matchR);
          candidateRevivers.push({ id, name: c.n, score: 44 + cardRoleBonus(n, c), viaName: info.viaName });
        }
      }
    }

    candidateRevivers.sort((a, b) => b.score - a.score);
    for (const rv of candidateRevivers.slice(0, 6)) {
      addHit(bridgeScores, rv.id, rv.score, `revive-bridge-via:${rv.viaName}`);
    }

    candidatePayoffs.sort((a, b) => b.score - a.score);
    for (const pf of candidatePayoffs.slice(0, 8)) {
      addHit(bridgeScores, pf.id, pf.score, `gy-bridge-via:${pf.viaName}`);
      const pn = nodes[String(pf.id)];
      // Follow 1 MORE HOP along the bridged payoff's listed_series (Diabellstar -> Sinful Spoils -> Azamina!)
      for (const sc of pn?.ms || []) {
        if (seedSeries.has(sc)) continue;
        bridgeSeriesIds.add(sc);
        const sTag = graph.setNames?.[String(sc)] || String(sc);
        const members = (rev.seriesMembers.get(sc) || [])
          .filter((mid) => !seedSet.has(mid) && ocgCards?.[String(mid)] && nodes[String(mid)])
          .map((mid) => ({ id: mid, rb: cardRoleBonus(nodes[String(mid)], ocgCards[String(mid)]) }))
          .sort((a, b) => b.rb - a.rb)
          .slice(0, 5);
        for (const mem of members) {
          addHit(bridgeScores, mem.id, 36 + mem.rb, `chain:${pf.name}->${sTag}`);
          const mn = nodes[String(mem.id)];
          // Follow sub-series link (e.g. Deception of the Sinful Spoils -> SET_AZAMINA -> Azamina Ilia Silvia!)
          for (const sc2 of mn?.ms || []) {
            if (sc2 === sc || seedSeries.has(sc2)) continue;
            bridgeSeriesIds.add(sc2);
            const s2Tag = graph.setNames?.[String(sc2)] || String(sc2);
            const subMems = (rev.seriesMembers.get(sc2) || [])
              .filter((sid2) => !seedSet.has(sid2) && ocgCards?.[String(sid2)] && nodes[String(sid2)])
              .map((sid2) => ({ id: sid2, rb: cardRoleBonus(nodes[String(sid2)], ocgCards[String(sid2)]) }))
              .sort((a, b) => b.rb - a.rb)
              .slice(0, 4);
            for (const sm of subMems) {
              addHit(bridgeScores, sm.id, 34 + sm.rb, `chain:${ocgCards[String(mem.id)].n}->${s2Tag}`);
            }
            if (subMems.length > 0 && discoveredChains.length < 10) {
              discoveredChains.push(`${pf.viaName} -> ${pf.name} -> ${ocgCards[String(mem.id)].n} -> ${ocgCards[String(subMems[0].id)].n} (${s2Tag})`);
            }
          }
        }
        if (discoveredChains.length < 10 && members.length > 0) {
          discoveredChains.push(`${pf.viaName} -> ${pf.name} -> ${ocgCards[String(members[0].id)].n} (${sTag})`);
        }
      }
    }
  }

  // Hop 2B: Secondary Series directly touched by Tier-1 related cards
  for (const wid of topRelatedIds.slice(0, 12)) {
    const wn = nodes[String(wid)];
    const wc = ocgCards?.[String(wid)];
    if (!wn || !wc) continue;
    for (const sc of [...(wn.s || []), ...(wn.ms || [])]) {
      if (seedSeries.has(sc) || seedMentionsSeries.has(sc)) continue;
      bridgeSeriesIds.add(sc);
      const sTag = graph.setNames?.[String(sc)] || String(sc);
      const topMems = (rev.seriesMembers.get(sc) || [])
        .filter((mid) => !seedSet.has(mid) && !relatedScores.has(mid) && ocgCards?.[String(mid)] && nodes[String(mid)])
        .map((mid) => ({ id: mid, rb: cardRoleBonus(nodes[String(mid)], ocgCards[String(mid)]) }))
        .sort((a, b) => b.rb - a.rb)
        .slice(0, 3);
      for (const m of topMems) {
        addHit(bridgeScores, m.id, 26 + m.rb, `2hop-series:${wc.n}->${sTag}`);
      }
    }
  }

  // Hop 2C: Ritual / Turn-0 Hand-Quick Helpers
  if (hasRitual) {
    for (const rName of ["Preparation of Rites", "Pre-Preparation of Rites", "Illusion of Chaos", "Diviner of the Herald"]) {
      const hit = Object.entries(ocgCards || {}).find(([, c]) => (c?.n || "").toLowerCase() === rName.toLowerCase() && !c.al);
      if (hit) addHit(bridgeScores, Number(hit[0]), 48, "ritual-bridge");
    }
  }
  if (hasQuickHand && hasBounce) {
    // Reward versatile Turn-0 hand-triggers
    for (const hName of ["Fydraulis Harmonia", "Bystial Magnamhut", "Bystial Druiswurm"]) {
      const hit = Object.entries(ocgCards || {}).find(([, c]) => (c?.n || "").toLowerCase() === hName.toLowerCase() && !c.al);
      if (hit) addHit(bridgeScores, Number(hit[0]), 30, "hand-quick-bridge");
    }
  }

  const finalize = (map, isExtraFlag, limit) => {
    return [...map.values()]
      .filter((r) => {
        const c = ocgCards?.[String(r.id)];
        if (!c) return false;
        const isEx = (Number(c.t || 0) & TYPE_EXTRA_MASK) !== 0;
        return isEx === isExtraFlag;
      })
      .map((r) => {
        const c = ocgCards[String(r.id)];
        const n = nodes[String(r.id)];
        const lim = getCardLimit(r.id, banlist, ocgCards);
        const totalScore = r.score + cardRoleBonus(n, c);
        return {
          id: r.id,
          name: c.n,
          score: totalScore,
          limit: lim,
          suggestedCopies: isExtraFlag ? 1 : Math.min(lim, totalScore >= 95 ? 3 : (totalScore >= 65 ? 2 : 1)),
          isExtra: isExtraFlag,
          level: Number(c.lv || 0) & 0xff,
          reasons: [...r.reasons],
        };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  };

  return {
    relatedMain: finalize(relatedScores, false, 36),
    relatedExtra: finalize(relatedScores, true, 16),
    bridgeMain: finalize(bridgeScores, false, 24),
    bridgeExtra: finalize(bridgeScores, true, 14),
    bridgeSeriesIds: [...bridgeSeriesIds],
    discoveredChains: [...new Set(discoveredChains)].slice(0, 12),
  };
}

/**
 * Checks whether a candidate Extra Deck card is realistically summonable (or usable as an ED-send payoff!)
 * by the given Main Deck, preventing dead filler like CXyz, unsummonable Synchros, or wrong-Race Links.
 */
let _cachedSetConst = null;
export function getLuaSetConstMap() {
  if (!_cachedSetConst) {
    _cachedSetConst = parseLuaConstants().setConst;
  }
  return _cachedSetConst;
}

export function canDeckSummonExtraCard(edCardId, mainDeckItems, ocgCards, ocgScripts) {
  const c = ocgCards?.[String(edCardId)];
  if (!c) return false;
  const name = String(c.n || "");
  const low = name.toLowerCase();
  const t = Number(c.t || 0);
  const lv = Number(c.lv || 0) & 0xff;
  const scs = (c.sc || []).map((x) => Number(x));

  // Build quick Main Deck stats
  let tuners = 0;
  let hasFydraulis = false;
  let hasRum = false;
  let hasFusionEnabler = false;
  let hasFiendsmith = false;
  const lvCounts = new Map();
  const raceCounts = new Map();
  const attrCounts = new Map();
  const raceAttrCounts = new Map();
  const mainSetcodeCounts = new Map();
  let lowLvDragOrSpell = 0;
  let monsterTotal = 0;

  for (const item of mainDeckItems || []) {
    const mc = ocgCards?.[String(item.id)];
    if (!mc) continue;
    const cnt = item.count || 1;
    const mt = Number(mc.t || 0);
    const mlv = Number(mc.lv || 0) & 0xff;
    const mName = String(mc.n || "").toLowerCase();
    const mRa = String(mc.ra || "0");
    const mAt = Number(mc.at || 0);
    if (mName.includes("fydraulis harmonia")) hasFydraulis = true;
    if (mName.includes("rank-up-magic")) hasRum = true;
    if (mName.includes("fiendsmith")) {
      hasFiendsmith = true;
      hasFusionEnabler = true;
    }
    if (mt & TYPE_MONSTER) {
      monsterTotal += cnt;
      if ((mt & 0x1000) && !T1_SPENDABLE_HT_IDS.has(Number(item.id))) tuners += cnt;
      if (mlv > 0) lvCounts.set(mlv, (lvCounts.get(mlv) || 0) + cnt);
      raceCounts.set(mRa, (raceCounts.get(mRa) || 0) + cnt);
      if (mAt > 0) attrCounts.set(mAt, (attrCounts.get(mAt) || 0) + cnt);
      raceAttrCounts.set(`${mRa}:${mAt}`, (raceAttrCounts.get(`${mRa}:${mAt}`) || 0) + cnt);
      for (const sc of mc.sc || []) {
        const base = Number(sc) & 0xfff;
        if (base > 0) mainSetcodeCounts.set(base, (mainSetcodeCounts.get(base) || 0) + cnt);
      }
      if (mlv >= 1 && mlv <= 4 && (mRa === "2" || mRa === "8192")) lowLvDragOrSpell += cnt;
    }
    if (
      mName.includes("invocation") || mName.includes("super polymerization") || mName.includes("polymerization")
      || mName.includes("gaze of timaeus") || mName.includes("magicalized fusion") || mName.includes("hallowed azamina")
      || mName.includes("deception of the sinful spoils") || mName.includes("branded fusion") || mName.includes("witchcrafter celebration")
      || mName.includes("secrets of dark magic") || mName.includes("chimera fusion") || mName.includes("fiendsmith's sequence")
      || mName.includes("nightmare pain") || mName.includes("yubel")
    ) {
      hasFusionEnabler = true;
    }
  }

  // 1. CXyz / Chaos Number: require Rank-Up-Magic
  if (/^(cxyz|number c)\b/i.test(name) || scs.some((s) => (s & 0xfff) === 0x1073 || (s & 0xfff) === 0x1048)) {
    if (!hasRum) return false;
  }

  // 2. Always-valid generic utility Extra Deck cards
  if (low === "super starslayer ty-phon - sky crisis" || low === "s:p little knight" || low === "i:p masquerena" || low === "underworld goddess of the closed world" || low === "cross-sheep" || low === "accesscode talker" || low === "knightmare phoenix" || low === "knightmare unicorn" || low === "muckraker from the underworld" || low === "moon of the closed heaven") {
    return monsterTotal >= 6;
  }

  // 3. Special known legitimate cross-engine payoffs
  if (hasFydraulis && (low.includes("golden cloud beast - malong") || low.includes("enigmaster packbit"))) {
    return true;
  }
  if (low === "aerial eater") {
    const hasFiendSameAttr = [...raceAttrCounts.entries()].some(([k, cnt]) => k.startsWith("8:") && cnt >= 4);
    return hasFiendsmith || (hasFusionEnabler && hasFiendSameAttr);
  }
  if (low === "d/d/d wave high king caesar") {
    return hasFiendsmith || (lvCounts.get(6) || 0) >= 4;
  }
  if (hasFiendsmith && (low.includes("fiendsmith") || low === "moon of the closed heaven")) {
    return true;
  }

  const luaPath = ocgScripts?.[`c${edCardId}.lua`];
  const lua = luaPath && fs.existsSync(luaPath) ? fs.readFileSync(luaPath, "utf8") : "";

  // 3b. Strict Archetype Setcode Material Lock Check (blocks e.g. D/D/D Abyss King Gilgamesh requiring 2 "D/D" monsters!)
  if (lua) {
    const setConst = getLuaSetConstMap();
    const lines = lua.split(/\r?\n/);
    const procSlice = lines.slice(0, 50).join("\n") + "\n"
      + lines.filter((ln) => /Link\.AddProcedure|Xyz\.AddProcedure|Synchro\.AddProcedure|Fusion\.AddProc|matfilter|lfilter|mfilter|ffilter/i.test(ln)).join("\n");
    // Only treat IsSetCard inside the procedure / material filter block as a hard summon requirement
    const filterFnBlocks = [];
    const fnRe = /function\s+s\.(matfilter|lfilter|mfilter|ffilter|sfilter|xyzfilter)\b[\s\S]*?\nend/gi;
    let fm;
    while ((fm = fnRe.exec(lua)) !== null) filterFnBlocks.push(fm[0]);
    const procLineMatches = lines.filter((ln) => /(Link\.AddProcedure|Xyz\.AddProcedure|Synchro\.AddProcedure|Fusion\.AddProc).*IsSetCard/i.test(ln));
    const checkText = [...filterFnBlocks, ...procLineMatches].join("\n");
    const scRe = /IsSetCard\s*\(\s*(SET_[A-Z0-9_]+|0x[0-9a-fA-F]+)\s*(?:,\s*[^)]*)?\)/g;
    let sm;
    const reqSetcodes = new Set();
    while ((sm = scRe.exec(checkText)) !== null) {
      const tok = sm[1];
      const val = tok.startsWith("0x") ? (parseInt(tok, 16) & 0xfff) : (setConst.get(tok) || 0);
      if (val > 0) reqSetcodes.add(val);
    }
    // Check inline Link/Xyz/Fusion AddProcedure calls with a single-line anonymous function(c,...) return c:IsSetCard(...)
    const inlineRe = /(?:Link|Xyz|Synchro|Fusion)\.AddProc\w*\s*\([^\r\n;]*?IsSetCard\s*\(\s*(SET_[A-Z0-9_]+|0x[0-9a-fA-F]+)/g;
    while ((sm = inlineRe.exec(procSlice)) !== null) {
      const tok = sm[1];
      const val = tok.startsWith("0x") ? (parseInt(tok, 16) & 0xfff) : (setConst.get(tok) || 0);
      if (val > 0) reqSetcodes.add(val);
    }
    // Check Link.AddProcedure(c, aux.FilterBoolFunctionEx(Card.IsSetCard, SET_DD), 2, 2)
    const exRe = /FilterBoolFunction(?:Ex)?\s*\(\s*Card\.IsSetCard\s*,\s*(SET_[A-Z0-9_]+|0x[0-9a-fA-F]+)/g;
    while ((sm = exRe.exec(procSlice)) !== null) {
      const tok = sm[1];
      const val = tok.startsWith("0x") ? (parseInt(tok, 16) & 0xfff) : (setConst.get(tok) || 0);
      if (val > 0) reqSetcodes.add(val);
    }
    if (reqSetcodes.size > 0) {
      // Allow if deck satisfies ANY required setcode (handles OR-style material filters cleanly)
      let okAny = false;
      for (const reqSc of reqSetcodes) {
        if ((mainSetcodeCounts.get(reqSc) || 0) >= 4) { okAny = true; break; }
      }
      // Also allow 2+ if the ED card is a Link-1/Fusion using an archetype starter
      if (!okAny) return false;
    }
  }

  // Helper: extract ONLY procedure lines and helper functions they reference
  const extractProcHelperText = (luaText, procRegex) => {
    const procLines = luaText.split(/\r?\n/).filter((ln) => procRegex.test(ln));
    const chunks = [...procLines];
    const fnNames = new Set();
    for (const ln of procLines) {
      for (const m of ln.matchAll(/\bs\.([A-Za-z0-9_]+)\b/g)) fnNames.add(m[1]);
    }
    for (const fn of fnNames) {
      const fnRe = new RegExp(`function\\s+s\\.${fn}\\b[\\s\\S]*?\\nend`, "g");
      let fm;
      while ((fm = fnRe.exec(luaText)) !== null) chunks.push(fm[0]);
    }
    return chunks.join("\n");
  };
  const collectRequiredRaceCodes = (luaText, procRegex) => {
    const req = new Set();
    if (!luaText || !procRegex.test(luaText)) return req;
    const checkText = extractProcHelperText(luaText, procRegex);
    for (const [constName, codeStr] of Object.entries(RACE_NAME_TO_BIT)) {
      if (new RegExp(`\\b${constName}\\b`).test(checkText)) req.add(codeStr);
    }
    return req;
  };
  const satisfiesRaceUnion = (reqCodes) => {
    if (reqCodes.size === 0) return true;
    let total = 0;
    for (const codeStr of reqCodes) total += (raceCounts.get(codeStr) || 0);
    return total >= 4;
  };
  const ATTR_NAME_TO_BIT = {
    ATTRIBUTE_EARTH: 1,
    ATTRIBUTE_WATER: 2,
    ATTRIBUTE_FIRE: 4,
    ATTRIBUTE_WIND: 8,
    ATTRIBUTE_LIGHT: 16,
    ATTRIBUTE_DARK: 32,
  };

  // 4. Synchro
  if (t & TYPE_SYNCHRO) {
    if (tuners < 2) return false;
    if (lua && /Synchro\.AddProcedure\s*\(/.test(lua)) {
      const procText = extractProcHelperText(lua, /Synchro\.AddProcedure\s*\(/);
      const reqAttrs = [];
      for (const [attrName, bit] of Object.entries(ATTR_NAME_TO_BIT)) {
        if (new RegExp(`\\b${attrName}\\b`).test(procText)) reqAttrs.push(bit);
      }
      if (reqAttrs.length > 0) {
        let attrTotal = 0;
        for (const bit of reqAttrs) attrTotal += (attrCounts.get(bit) || 0);
        if (attrTotal < 4) return false;
      }
    }
    return true;
  }

  // 5. Xyz
  if (t & TYPE_XYZ) {
    if (lua && /Xyz\.AddProcedure\s*\(/.test(lua)) {
      const procText = extractProcHelperText(lua, /Xyz\.AddProcedure\s*\(/);
      // Alternate overlay onto any Xyz monster (e.g., Divine Arsenal AA-ZEUS - Sky Thunder), excluding archetype-locked rank-ups (e.g., D/D/D Marksman King Tell)
      if (/TYPE_XYZ/.test(procText) && !/IsSetCard/.test(procText)) {
        return [...lvCounts.values()].some((cnt) => cnt >= 4);
      }
      const reqRaces = collectRequiredRaceCodes(lua, /Xyz\.AddProcedure\s*\(/);
      if (!satisfiesRaceUnion(reqRaces)) return false;
    }
    return (lvCounts.get(lv) || 0) >= (lv >= 7 ? 3 : 4);
  }

  // 6. Link strict material checks
  if (t & TYPE_LINK) {
    if (low === "spirit with eyes of blue") return lowLvDragOrSpell >= 4;
    if (/Link\.AddProcedure\s*\(/.test(lua)) {
      const reqRaces = collectRequiredRaceCodes(lua, /Link\.AddProcedure\s*\(/);
      if (!satisfiesRaceUnion(reqRaces)) return false;
    }
    return monsterTotal >= 6;
  }

  // 7. Fusion
  if (t & TYPE_FUSION) {
    if (lua) {
      // Trap-fusion monsters (e.g. The Fang of Critias -> Destruction Dragon) require their specific named trap
      if (/s\.material_trap\s*=/.test(lua)) return false;
      const mainIdSet = new Set();
      let pendulumCount = 0;
      let toonCount = 0;
      for (const item of mainDeckItems || []) {
        const cid = Number(item.id);
        const co = ocgCards?.[String(cid)];
        if (cid > 0) mainIdSet.add(cid);
        const al = Number(co?.al || 0);
        if (al > 0) mainIdSet.add(al);
        if (co && (Number(co.t || 0) & 0x1000000) !== 0) pendulumCount += (item.count || 1);
        if (co && (Number(co.t || 0) & 0x400000) !== 0) toonCount += (item.count || 1);
      }
      const procLines = lua.split(/\r?\n/).filter((ln) => /Fusion\.AddProc(?:Mix|MixN|Code2|CodeRep)\s*\(/.test(ln));
      for (const ln of procLines) {
        const reqIds = [...new Set([...ln.matchAll(/\b(\d{6,9})\b/g)].map((m) => Number(m[1])).filter((n) => n >= 100000))];
        if (reqIds.length >= 1 && reqIds.some((rid) => !mainIdSet.has(rid))) {
          return false;
        }
        // Check explicit race requirements inside Fusion.AddProcMix (e.g. Blazing Bombardment Beast: Machine + Pyro)
        for (const rm of ln.matchAll(/FilterBoolFunction(?:Ex)?\s*\(\s*Card\.IsRace\s*,\s*(RACE_[A-Z0-9_]+)\s*\)/g)) {
          const code = RACE_NAME_TO_BIT[rm[1]];
          if (code && (raceCounts.get(code) || 0) < 2) return false;
        }
        // Check explicit Pendulum material requirement (e.g. Master Spirit Tech Force - Pendulum Ruler)
        if (/TYPE_PENDULUM/.test(ln) && pendulumCount < 4) return false;
      }
      if (/TYPE_TOON/.test(lua) && toonCount < 2) return false;
    }
    if (hasFusionEnabler) return true;
    if (/dark magician of destruction|phantom of yubel|fiendsmith's lacrima|chimeratech/i.test(name)) return true;
    if (/Fusion\.AddContactProc|aux\.AddFusionProc.*LOCATION_GRAVE|aux\.AddContactFusion|EFFECT_SPSUMMON_PROC/i.test(lua)) return true;
    if (hasFiendsmith && low.includes("fiendsmith")) return true;
    return false;
  }

  return true;
}

// CLI entrypoint
const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectCli) {
  const args = process.argv.slice(2);
  const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
  const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
  const banlist = loadBanlist({ ocgCards });

  const graph = args.includes("--build")
    ? buildSynergyGraph(ocgCards, ocgScripts, DEFAULT_GRAPH_PATH)
    : loadSynergyGraph(ocgCards, ocgScripts, DEFAULT_GRAPH_PATH);

  if (args.includes("--build")) {
    console.log(`Built ${path.relative(ROOT, DEFAULT_GRAPH_PATH)}: ${graph.scriptedCount} scripted cards | ${graph.edgeCount} listed edges | ${graph.buildMs}ms`);
  }

  const qIdx = args.indexOf("--query");
  if (qIdx >= 0 && args[qIdx + 1]) {
    const names = args[qIdx + 1].split(",").map((s) => s.trim()).filter(Boolean);
    const seedIds = [];
    for (const nm of names) {
      const hit = Object.entries(ocgCards).find(([, c]) => (c?.n || "").toLowerCase() === nm.toLowerCase() && !c.al)
        || Object.entries(ocgCards).find(([, c]) => (c?.n || "").toLowerCase().includes(nm.toLowerCase()) && !c.al);
      if (hit) seedIds.push(Number(hit[0]));
    }
    const res = queryRelatedAndBridges(seedIds, graph, ocgCards, banlist);
    console.log(`\n=== QUERY: [${seedIds.map((id) => ocgCards[String(id)]?.n).join(", ")}] ===`);
    console.log(`Tier 1 Related Main (${res.relatedMain.length}): ${res.relatedMain.slice(0, 12).map((x) => `${x.name}(${x.score})`).join(", ")}`);
    console.log(`Tier 1 Related Extra (${res.relatedExtra.length}): ${res.relatedExtra.slice(0, 8).map((x) => `${x.name}(${x.score})`).join(", ")}`);
    console.log(`Tier 2 Bridge Main (${res.bridgeMain.length}): ${res.bridgeMain.slice(0, 12).map((x) => `${x.name}[${x.reasons[0]}]`).join(", ")}`);
    console.log(`Tier 2 Bridge Extra (${res.bridgeExtra.length}): ${res.bridgeExtra.slice(0, 10).map((x) => `${x.name}[${x.reasons[0]}]`).join(", ")}`);
    if (res.discoveredChains.length) {
      console.log(`Discovered 2-Hop Bridge Chains:`);
      for (const ch of res.discoveredChains.slice(0, 6)) console.log(`  - ${ch}`);
    }
  }
}
