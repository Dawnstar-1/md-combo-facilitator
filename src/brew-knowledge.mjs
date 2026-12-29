// Unbiased DNA-Indexed Cross-Run Brew Knowledge Memory & Verified Bridge Bank
// Guides EXPLORATION ORDER ONLY (via DNA-scoped priors + UCB1 uncertainty bonus).
// NEVER modifies SYNERGY_EV or MATCH_EV scoring — evaluation stays 100% pure live MCTS!
//
// Automatically decays stale priors (0.35x) whenever the Master Duel banlist hash changes.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { getCardLimit } from "./md-banlist.mjs";
import { canDeckSummonExtraCard } from "./synergy-graph.mjs";
import { T1_SPENDABLE_HT_IDS } from "./universal-deck-profiler.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
export const DEFAULT_KB_PATH = path.join(ROOT, "data", "brew-knowledge.json");

const RACE_BITS = [
  [0x1n, "warrior"], [0x2n, "spellcaster"], [0x4n, "fairy"], [0x8n, "fiend"],
  [0x10n, "zombie"], [0x20n, "machine"], [0x40n, "aqua"], [0x80n, "pyro"],
  [0x100n, "rock"], [0x200n, "winged-beast"], [0x400n, "plant"], [0x800n, "insect"],
  [0x1000n, "thunder"], [0x2000n, "dragon"], [0x4000n, "beast"], [0x8000n, "beast-warrior"],
  [0x10000n, "dinosaur"], [0x20000n, "fish"], [0x40000n, "sea-serpent"], [0x80000n, "reptile"],
  [0x100000n, "psychic"], [0x800000n, "wyrm"], [0x1000000n, "cyberse"], [0x2000000n, "illusion"],
];
const ATTR_BITS = [
  [0x1, "earth"], [0x2, "water"], [0x4, "fire"], [0x8, "wind"],
  [0x10, "light"], [0x20, "dark"], [0x40, "divine"],
];

export function computeBanlistHash(banlist) {
  const byId = banlist?.limitsById || {};
  const keys = Object.keys(byId).sort();
  const payload = `${banlist?.name || "default"}|` + keys.map((k) => `${k}:${byId[k]}`).join(",");
  return crypto.createHash("sha1").update(payload).digest("hex").slice(0, 10);
}

export function extractDnaBuckets(coreDna) {
  const tags = new Set();
  if (!coreDna) return [];
  if (coreDna.isSpellcaster) tags.add("race:spellcaster");
  if (coreDna.isFiend) tags.add("race:fiend");
  if (coreDna.isDragon) tags.add("race:dragon");
  if (coreDna.isSpellHeavy) tags.add("mech:spell-heavy");
  if (coreDna.hasSelfDestroy) tags.add("mech:self-destroy");
  if (coreDna.usesDiscard) tags.add("mech:discard");
  if (coreDna.usesGy) tags.add("mech:gy");
  if (coreDna.hasTuner) tags.add("mech:tuner");

  // Support Map or plain object representations of races/attributes
  const raceEntries = coreDna.races instanceof Map
    ? [...coreDna.races.entries()]
    : Object.entries(coreDna.races || {});
  for (const [raStr, cnt] of raceEntries) {
    if (!cnt) continue;
    let ra = 0n;
    try { ra = BigInt(raStr); } catch { continue; }
    for (const [bit, label] of RACE_BITS) {
      if ((ra & bit) !== 0n) tags.add(`race:${label}`);
    }
  }
  const attrEntries = coreDna.attributes instanceof Map
    ? [...coreDna.attributes.entries()]
    : Object.entries(coreDna.attributes || {});
  for (const [atKey, cnt] of attrEntries) {
    if (!cnt) continue;
    const at = Number(atKey);
    for (const [bit, label] of ATTR_BITS) {
      if ((at & bit) !== 0) tags.add(`attr:${label}`);
    }
  }

  const raceLockList = coreDna.raceLocks || coreDna.locks?.raceLocks || [];
  const attrLockList = coreDna.attrLocks || coreDna.locks?.attrLocks || [];
  const extraLockList = coreDna.extraTypeLocks || coreDna.locks?.extraTypeLocks || [];
  for (const r of raceLockList) tags.add(`lock:race:${String(r).toLowerCase()}`);
  for (const a of attrLockList) tags.add(`lock:attr:${String(a).toLowerCase()}`);
  for (const e of extraLockList) tags.add(`lock:extra:${String(e).toLowerCase()}`);

  return [...tags].sort();
}

export function createEmptyKnowledge() {
  return {
    version: 1,
    enginePriors: {},    // { [dnaTag]: { [pkgId]: { trials, avgLift, avgDeltaEv, avgCoreUsed, banlistHash, lastUpdated } } }
    cardPriors: {},      // { [banlistHash]: { [cardId]: { trials, avgPlayRate, lastUpdated } } }
    verifiedBridges: {}, // { [bridgeId]: { id, label, dnaTags, triggerCards, packages, coreLift, coreUsedPct, mainCards, extraCards, trials, banlistHash, lastUpdated } }
    runs: [],
  };
}

export function loadBrewKnowledge(kbPath = DEFAULT_KB_PATH) {
  if (!kbPath || !fs.existsSync(kbPath)) return createEmptyKnowledge();
  try {
    const parsed = JSON.parse(fs.readFileSync(kbPath, "utf8"));
    return {
      version: 1,
      enginePriors: parsed.enginePriors || {},
      cardPriors: parsed.cardPriors || {},
      verifiedBridges: parsed.verifiedBridges || {},
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
    };
  } catch {
    return createEmptyKnowledge();
  }
}

export function saveBrewKnowledge(kb, kbPath = DEFAULT_KB_PATH) {
  if (!kb || !kbPath) return;
  fs.mkdirSync(path.dirname(kbPath), { recursive: true });
  const trimmed = {
    version: 1,
    enginePriors: kb.enginePriors || {},
    cardPriors: kb.cardPriors || {},
    verifiedBridges: kb.verifiedBridges || {},
    runs: (kb.runs || []).slice(-100),
  };
  fs.writeFileSync(kbPath, JSON.stringify(trimmed, null, 2), "utf8");
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

// Pure exploration ordering signal — NEVER added to SYNERGY_EV or MATCH_EV!
export function scoreExplorationPrior(pkgId, coreDna, banlistHash, kb) {
  const dnaTags = extractDnaBuckets(coreDna);
  if (!kb || dnaTags.length === 0) {
    return {
      priorBoost: 0,
      ucbBonus: +(14 * Math.sqrt(Math.log(2))).toFixed(2),
      totalExplorationScore: +(14 * Math.sqrt(Math.log(2))).toFixed(2),
      trials: 0,
      matchingDnaTags: [],
    };
  }

  let weightedSum = 0;
  let totalWeight = 0;
  let pkgTrials = 0;
  let totalDnaTrials = 0;
  const matchingDnaTags = [];

  for (const tag of dnaTags) {
    const bucket = kb.enginePriors?.[tag];
    if (!bucket) continue;
    for (const entry of Object.values(bucket)) {
      const decay = entry?.banlistHash === banlistHash ? 1.0 : 0.35;
      totalDnaTrials += (entry?.trials || 0) * decay;
    }
    const e = bucket[pkgId];
    if (!e || !e.trials) continue;
    const decay = e.banlistHash === banlistHash ? 1.0 : 0.35;
    const w = e.trials * decay;
    // Balanced signal from CoreLift + DeltaEV + CoreUsed centered at 50%
    const rawSignal = (Number(e.avgDeltaEv || 0) * 1.4)
      + (Number(e.avgLift || 0) * 0.45)
      + ((Number(e.avgCoreUsed || 50) - 50) * 0.08);
    weightedSum += rawSignal * w;
    totalWeight += w;
    pkgTrials += w;
    matchingDnaTags.push(tag);
  }

  const priorBoost = totalWeight > 0 ? clamp(weightedSum / totalWeight, -10, 15) : 0;
  const ucbBonus = 14 * Math.sqrt(Math.log(totalDnaTrials + 2) / (pkgTrials + 1));

  return {
    priorBoost: +priorBoost.toFixed(2),
    ucbBonus: +ucbBonus.toFixed(2),
    totalExplorationScore: +(priorBoost + ucbBonus).toFixed(2),
    trials: +pkgTrials.toFixed(2),
    matchingDnaTags,
  };
}

export function getMatchingVerifiedBridges(coreDna, seedCore, banlistHash, kb, banlist, ocgCards, ocgScripts) {
  if (!kb?.verifiedBridges) return [];
  const dnaSet = new Set(extractDnaBuckets(coreDna));
  const coreNames = new Set([
    ...(seedCore?.main || []).map((c) => c.name.toLowerCase()),
    ...(seedCore?.extra || []).map((c) => c.name.toLowerCase()),
  ]);
  const raceLocks = new Set((coreDna?.locks?.raceLocks || coreDna?.raceLocks || []).map((r) => String(r).toUpperCase().replace(/[^A-Z0-9]/g, "")).filter(Boolean));
  const extraTypeLocks = new Set((coreDna?.locks?.extraTypeLocks || coreDna?.extraTypeLocks || []).map((x) => String(x).toUpperCase()).filter(Boolean));
  const raBitToNorm = new Map(RACE_BITS.map(([bit, label]) => [bit, label.toUpperCase().replace(/[^A-Z0-9]/g, "")]));
  const getNormRace = (co) => {
    let ra = 0n;
    try { ra = BigInt(co?.ra || "0"); } catch { return ""; }
    for (const [bit, norm] of raBitToNorm.entries()) {
      if ((ra & bit) !== 0n) return norm;
    }
    return "";
  };
  const matchesExtraLock = (co) => {
    if (extraTypeLocks.size === 0) return true;
    const t = Number(co?.t || 0);
    if ((t & 0x40) !== 0) return extraTypeLocks.has("FUSION");
    if ((t & 0x2000) !== 0) return extraTypeLocks.has("SYNCHRO");
    if ((t & 0x800000) !== 0) return extraTypeLocks.has("XYZ");
    if ((t & 0x4000000) !== 0) return extraTypeLocks.has("LINK");
    return true;
  };

  const hits = [];
  for (const b of Object.values(kb.verifiedBridges)) {
    if (!b || !Array.isArray(b.mainCards) || b.mainCards.length === 0) continue;
    // Defensive guard: skip legacy poisoned caches that bundled generic handtraps as bridge cards
    if (b.mainCards.some((c) => T1_SPENDABLE_HT_IDS.has(Number(c.id)))) continue;
    const nonTrivialMatches = (b.dnaTags || []).filter((t) => (t.startsWith("race:") || t.startsWith("mech:")) && dnaSet.has(t)).length;
    const trigMatch = (b.triggerCards || []).filter((nm) => coreNames.has(String(nm).toLowerCase())).length;
    if (nonTrivialMatches < 2 && trigMatch === 0) continue;

    // Verify 100% banlist legality + core lock compatibility under CURRENT banlist
    let allLegal = true;
    const main = [];
    for (const c of b.mainCards) {
      const lim = getCardLimit(c.id, banlist, ocgCards);
      if (lim <= 0) { allLegal = false; break; }
      const co = ocgCards?.[String(c.id)];
      if (raceLocks.size > 0 && co && (Number(co.t || 0) & 0x1) !== 0) {
        const nr = getNormRace(co);
        if (nr && !raceLocks.has(nr)) { allLegal = false; break; }
      }
      main.push({ id: c.id, name: c.name, count: Math.min(c.count || 1, lim) });
    }
    if (!allLegal) continue;
    const probeMain = [...(seedCore?.main || []), ...main];
    const extra = [];
    let extraLockOk = true;
    for (const c of b.extraCards || []) {
      const lim = getCardLimit(c.id, banlist, ocgCards);
      if (lim <= 0) continue;
      const co = ocgCards?.[String(c.id)];
      if (!co) continue;
      if (!matchesExtraLock(co)) { extraLockOk = false; break; }
      if (raceLocks.size > 0 && (Number(co.t || 0) & 0x1) !== 0) {
        const nr = getNormRace(co);
        if (nr && !raceLocks.has(nr)) { extraLockOk = false; break; }
      }
      if (ocgScripts && !canDeckSummonExtraCard(c.id, probeMain, ocgCards, ocgScripts)) continue;
      extra.push({ id: c.id, name: c.name, count: Math.min(c.count || 1, lim) });
    }
    if (!extraLockOk) continue;
    const decay = b.banlistHash === banlistHash ? 1.0 : 0.4;
    const score = ((nonTrivialMatches * 10) + (trigMatch * 25) + Number(b.coreLift || 0)) * decay;
    hits.push({
      id: b.id,
      label: b.label || b.id,
      packages: b.packages || [],
      main,
      extra,
      score: +score.toFixed(2),
    });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits;
}

function updateEngineEntry(kb, dnaTag, pkgId, sample, banlistHash) {
  if (!kb.enginePriors[dnaTag]) kb.enginePriors[dnaTag] = {};
  const prev = kb.enginePriors[dnaTag][pkgId];
  const lift = Number(sample.coreLift || 0);
  const deltaEv = Number(sample.deltaEv || 0);
  const coreUsed = Number(sample.coreUsedPct ?? 50);
  if (!prev || prev.banlistHash !== banlistHash) {
    // Decay stale banlist priors sharply when blending first new-banlist trial
    const prevW = prev ? Math.min(1.0, prev.trials * 0.25) : 0;
    const newW = prevW + 1;
    kb.enginePriors[dnaTag][pkgId] = {
      trials: +newW.toFixed(2),
      avgLift: +(((prev ? prev.avgLift * prevW : 0) + lift) / newW).toFixed(2),
      avgDeltaEv: +(((prev ? prev.avgDeltaEv * prevW : 0) + deltaEv) / newW).toFixed(2),
      avgCoreUsed: +(((prev ? prev.avgCoreUsed * prevW : 0) + coreUsed) / newW).toFixed(1),
      banlistHash,
      lastUpdated: new Date().toISOString(),
    };
  } else {
    const n = prev.trials + 1;
    kb.enginePriors[dnaTag][pkgId] = {
      trials: +n.toFixed(2),
      avgLift: +(((prev.avgLift * prev.trials) + lift) / n).toFixed(2),
      avgDeltaEv: +(((prev.avgDeltaEv * prev.trials) + deltaEv) / n).toFixed(2),
      avgCoreUsed: +(((prev.avgCoreUsed * prev.trials) + coreUsed) / n).toFixed(1),
      banlistHash,
      lastUpdated: new Date().toISOString(),
    };
  }
}

export function recordBrewRunToKnowledge(kb, payload) {
  const {
    brewName, coreDna, seedCore, banlistHash,
    p1Rows = [], p2Events = [], finalDeck, finalRes,
  } = payload || {};
  if (!kb) return { updatedPriors: 0, bankedBridge: false };

  const dnaTags = extractDnaBuckets(coreDna);
  // Keep DNA tags specific (never record under empty bucket)
  if (dnaTags.length === 0) return { updatedPriors: 0, bankedBridge: false };

  let updatedPriors = 0;

  // 1. Record Phase 1 shell outcomes (delta relative to Phase 1 median Match/Synergy EV)
  const p1Scores = p1Rows.map((r) => Number(r?.res?.synergyEv || 0)).filter((x) => x > 0);
  const p1Median = p1Scores.length > 0 ? p1Scores.slice().sort((a, b) => a - b)[Math.floor(p1Scores.length / 2)] : 0;
  for (const row of p1Rows) {
    const pkgs = row?.shell?.packagesUsed || [];
    if (pkgs.length === 0 || !row?.res) continue;
    const deltaEv = Number(row.res.synergyEv || 0) - p1Median;
    for (const pkgId of pkgs) {
      for (const tag of dnaTags) {
        updateEngineEntry(kb, tag, pkgId, {
          coreLift: row.res.coreLift,
          deltaEv,
          coreUsedPct: row.res.coreUsedPct,
        }, banlistHash);
        updatedPriors++;
      }
    }
  }

  // 2. Record Phase 2 engine-level mutation outcomes
  for (const ev of p2Events) {
    if (!ev?.pkgId) continue;
    for (const tag of dnaTags) {
      updateEngineEntry(kb, tag, ev.pkgId, {
        coreLift: ev.coreLift ?? finalRes?.coreLift ?? 0,
        deltaEv: ev.delta ?? 0,
        coreUsedPct: ev.coreUsedPct ?? 50,
      }, banlistHash);
      updatedPriors++;
    }
  }

  // 3. Record per-card impact telemetry under current banlist hash
  if (finalRes?.cardTelemetry?.all) {
    if (!kb.cardPriors[banlistHash]) kb.cardPriors[banlistHash] = {};
    const cMap = kb.cardPriors[banlistHash];
    for (const row of finalRes.cardTelemetry.all) {
      if (!row?.name || (row.drawn || 0) < 1) continue;
      const key = row.name.toLowerCase();
      const prev = cMap[key];
      const n = (prev?.trials || 0) + 1;
      const pr = Number(row.playRate || 0);
      cMap[key] = {
        name: row.name,
        trials: n,
        avgPlayRate: +((((prev?.avgPlayRate || 0) * (n - 1)) + pr) / n).toFixed(3),
        lastUpdated: new Date().toISOString(),
      };
    }
  }

  // 4. Verified Live-Bridge Bank: save ONLY genuine package-scoped positive-lift combos (never HTs or dead bricks!)
  let bankedBridge = false;
  const usedPkgs = [...new Set(finalDeck?.packagesUsed || [])];
  if (
    finalRes
    && Number(finalRes.coreLift || 0) >= 5
    && Number(finalRes.coreUsedPct || 0) >= 60
    && Number(finalRes.coreReachPct ?? 100) >= 40
    && usedPkgs.length >= 1
  ) {
    const coreNameSet = new Set([
      ...(seedCore?.main || []).map((c) => c.name.toLowerCase()),
      ...(seedCore?.extra || []).map((c) => c.name.toLowerCase()),
    ]);
    const primaryScSet = new Set(coreDna?.primarySetcodes || []);
    const isForeignNonHtPkgCard = (c) => {
      if (!c?.pkg || !usedPkgs.includes(c.pkg)) return false;
      if (coreNameSet.has(String(c.name || "").toLowerCase())) return false;
      if (T1_SPENDABLE_HT_IDS.has(Number(c.id))) return false;
      if (primaryScSet.size > 0 && Array.isArray(c.sc) && c.sc.some((s) => primaryScSet.has(Number(s) & 0xfff))) return false;
      return true;
    };
    const pkgMain = (finalDeck?.mainDeck || []).filter(isForeignNonHtPkgCard).slice(0, 12).map((c) => ({ id: c.id, name: c.name, count: c.count }));
    const pkgExtra = (finalDeck?.extraDeck || []).filter(isForeignNonHtPkgCard).slice(0, 6).map((c) => ({ id: c.id, name: c.name, count: c.count }));

    let playRateOk = true;
    if (pkgMain.length > 0 && Array.isArray(finalRes.cardTelemetry?.all)) {
      const pkgNamesLow = new Set(pkgMain.map((c) => c.name.toLowerCase()));
      const drawnPkg = finalRes.cardTelemetry.all.filter((row) => row?.name && pkgNamesLow.has(row.name.toLowerCase()) && Number(row.drawn || 0) > 0);
      if (drawnPkg.length > 0) {
        const avgPr = drawnPkg.reduce((a, r) => a + Number(r.playRate || 0), 0) / drawnPkg.length;
        if (avgPr < 0.40) playRateOk = false;
      }
    }

    if (pkgMain.length > 0 && playRateOk) {
      const bridgeId = `${usedPkgs.slice().sort().join("+")}__${dnaTags.filter((t) => t.startsWith("race:") || t.startsWith("attr:")).slice(0, 2).join("_") || "core"}`;
      const prevB = kb.verifiedBridges[bridgeId];
      kb.verifiedBridges[bridgeId] = {
        id: bridgeId,
        label: `Proven Bridge (${usedPkgs.join("+")})`,
        dnaTags,
        triggerCards: [...(seedCore?.main || []).map((c) => c.name), ...(seedCore?.extra || []).map((c) => c.name)].slice(0, 8),
        packages: usedPkgs,
        coreLift: prevB ? +(((prevB.coreLift * prevB.trials) + Number(finalRes.coreLift)) / (prevB.trials + 1)).toFixed(2) : Number(finalRes.coreLift),
        coreUsedPct: prevB ? +(((prevB.coreUsedPct * prevB.trials) + Number(finalRes.coreUsedPct)) / (prevB.trials + 1)).toFixed(1) : Number(finalRes.coreUsedPct),
        mainCards: pkgMain,
        extraCards: pkgExtra,
        trials: (prevB?.trials || 0) + 1,
        banlistHash,
        lastUpdated: new Date().toISOString(),
      };
      bankedBridge = true;
    }
  }

  kb.runs.push({
    brewName: brewName || "brew",
    banlistHash,
    dnaTags,
    packagesUsed: usedPkgs,
    synergyEv: finalRes?.synergyEv ?? 0,
    matchEv: finalRes?.matchEv ?? 0,
    coreLift: finalRes?.coreLift ?? 0,
    coreUsedPct: finalRes?.coreUsedPct ?? 0,
    updatedAt: new Date().toISOString(),
  });

  return { updatedPriors, bankedBridge };
}
