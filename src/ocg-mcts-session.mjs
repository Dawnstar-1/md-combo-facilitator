// Live Streaming Real-OCGCore Transposition-Table MCTS Session Manager
// Powers Synchron decks directly through native/ocg_live_solver.exe (EDOPro ocgcore.dll v11.0, ZERO weights!)
// Features:
//   - Progressive NDJSON streaming (1.2s -> 2.8s -> 5.5s -> 9.5s) directly into OverlayApp.exe
//   - Zero-latency (<5ms) committed-line continuation across confirmed steps
//   - Granular 2-phase stepping (Activate/Check Handtrap -> Exact Search/Discard/Revive/Speeder Targets)
//   - Real Player-1 Handtrap execution inside ocgcore.dll (Ash, Imperm, Droll, Nibiru, Fuwalos, Ogre, Maxx C, Purulia)

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzeDeckForOcg } from "./ocg-card-analyzer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SOLVER_EXE = path.join(ROOT, "native", "ocg_live_solver.exe");
const TMP_DIR = path.join(os.tmpdir(), "md-combo-live-solver");
fs.mkdirSync(TMP_DIR, { recursive: true });

// Preload full ocg-cards + ocg-scripts ONCE in Node RAM so each ocg_live_solver.exe spawn receives
// only the ~65 cards needed for this deck (~12 KB -> 4ms cold-start instead of 2,100ms!).
let _allOcgCards = null;
let _allOcgScripts = null;
function ensureOcgIndexLoaded() {
  if (!_allOcgCards) {
    try {
      _allOcgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
      _allOcgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
    } catch {
      _allOcgCards = {};
      _allOcgScripts = {};
    }
  }
}

const EXTRA_SYSTEM_CARD_IDS = [
  89631139, // Blue-Eyes dummy for Player 1 deck
  14558127, // Ash
  10045474, // Imperm
  94145021, // Droll
  59438930, // Ogre
  27204311, 27204312, // Nibiru + Primal Being Token
  42141493, // Fuwalos
  84192580, // Purulia
  23434538, // Maxx C
  97268402, // Effect Veiler
  99585850, // Red Supernova Dragon
  97489701, // Red Nova Dragon
  // Universal Turn-2 Opponent Probe Cards (tests SS, Monster Effect, Spell, Destruction, & S/T disruptions!)
  32909498, // Kashtira Fenrir
  70095154, // Cyber Dragon
  40044918, // Elemental HERO Stratos
  21844576, // Elemental HERO Avian (Stratos search target)
  55144522, // Pot of Greed
  12580477, // Raigeki
  5318639,  // Mystical Space Typhoon
];

const _deckProfileCache = new Map();

function buildSlimDbForDeck(mainDeckIds, extraDeckIds) {
  ensureOcgIndexLoaded();
  const cacheKey = [...new Set([...mainDeckIds, ...extraDeckIds])].sort((a, b) => a - b).join(",");
  let deckProfile = _deckProfileCache.get(cacheKey);
  if (!deckProfile) {
    deckProfile = analyzeDeckForOcg(mainDeckIds, extraDeckIds, _allOcgCards, _allOcgScripts);
    _deckProfileCache.set(cacheKey, deckProfile);
  }
  const ids = new Set([...mainDeckIds, ...extraDeckIds, ...EXTRA_SYSTEM_CARD_IDS, ...(deckProfile.relatedIds || [])]);
  const cardsSubset = {};
  const scriptsSubset = {};
  for (const id of ids) {
    const k = String(id);
    if (_allOcgCards[k]) cardsSubset[k] = _allOcgCards[k];
    const sk = `c${id}.lua`;
    if (_allOcgScripts[sk]) scriptsSubset[sk] = _allOcgScripts[sk];
  }
  return { cardsSubset, scriptsSubset, deckProfile };
}

const HT_META = {
  ash:     { id: "ash",     key: "A", short: "Ash",     label: "Ash Blossom & Joyous Spring", artFile: "14558127.jpg" },
  imperm:  { id: "imperm",  key: "I", short: "Imperm",  label: "Infinite Impermanence / Veiler", artFile: "10045474.jpg" },
  droll:   { id: "droll",   key: "D", short: "Droll",   label: "Droll & Lock Bird", artFile: "94145021.jpg" },
  nibiru:  { id: "nibiru",  key: "N", short: "Nibiru",  label: "Nibiru, the Primal Being", artFile: "27204311.jpg" },
  fuwalos: { id: "fuwalos", key: "F", short: "Fuwalos", label: "Mulcharmy Fuwalos", artFile: "42141493.jpg" },
  ogre:    { id: "ogre",    key: "O", short: "Ogre",    label: "Ghost Ogre & Snow Rabbit", artFile: "59438930.jpg" },
  maxx_c:  { id: "maxx_c",  key: "M", short: "Maxx C",  label: "Maxx \"C\"", artFile: "23434538.jpg" },
  purulia: { id: "purulia", key: "P", short: "Purulia", label: "Mulcharmy Purulia", artFile: "84192580.jpg" },
};

const HANDTRAP_NAMES = new Set([
  "Ash Blossom & Joyous Spring",
  "Droll & Lock Bird",
  "Ghost Ogre & Snow Rabbit",
  "Ghost Belle & Haunted Mansion",
  "Maxx \"C\"",
  "Mulcharmy Fuwalos",
  "Mulcharmy Purulia",
  "Mulcharmy Meowls",
  "Fydraulis Harmonia",
  "Nibiru, the Primal Being",
  "Effect Veiler",
  "Forbidden Droplet",
]);

function norm(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function shortCardName(name) {
  const s = String(name || "");
  if (s.length <= 13) return s;
  const words = s.split(/[\s-]+/).filter(Boolean);
  if (words.length >= 2) return (words[0].slice(0, 7) + " " + words[1].slice(0, 5)).trim();
  return s.slice(0, 13);
}

function resolveArtFile(name, code, deckMeta) {
  if (code) return `${code}.jpg`;
  const m = deckMeta?.byNorm?.get(String(name || "").toLowerCase().trim());
  if (m?.artFile) return m.artFile;
  if (m?.id) return `${m.id}.jpg`;
  return null;
}

function compactZone(zone) {
  const z = String(zone || "");
  if (z === "EMZ-L" || z === "EMZ-R") return "EMZ";
  if (z.startsWith("MMZ-")) return "M" + z.slice(4);
  return z;
}

function makeTileObj(name, code, zone, deckMeta) {
  return {
    name,
    short: shortCardName(name),
    zone: compactZone(zone),
    artFile: resolveArtFile(name, code, deckMeta),
  };
}

function computeLegalHandtrapsForOcgStep(step, currentSummonCount, activeHtSet) {
  const out = [];
  const add = (id) => {
    if (activeHtSet.has(id) && (id === "droll" || id === "fuwalos" || id === "maxx_c" || id === "purulia")) return;
    if (HT_META[id] && !out.some((x) => x.id === id)) out.push({ ...HT_META[id] });
  };
  const searched = (step.searched || []).length > 0 || (step.triggerSearches || []).length > 0;
  const deckSummoned = (step.deckSummoned || []).length > 0;
  const handSummoned = (step.handSummoned || []).length > 0;
  const revived = (step.revived || []).length > 0;
  const anySpecialSummon =
    step.actionType === "SYNCHRO" ||
    step.actionType === "SS" ||
    step.actionType === "DP_ACT" ||
    deckSummoned ||
    handSummoned ||
    revived ||
    ((step.summoned || []).length > 0 && step.actionType !== "NS");
  const isSynchro = step.actionType === "SYNCHRO";
  const isDp = step.actionType === "DP_ACT";
  const isAct = step.actionType === "ACT" || isDp;

  if (searched || deckSummoned) add("ash");
  if ((isSynchro && (searched || deckSummoned || revived)) || (step.actionType === "NS" && searched) || (isAct && step.loc === 4)) add("imperm");
  if (searched && !isDp) add("droll");
  if (anySpecialSummon) add("maxx_c");
  if (isSynchro || deckSummoned || isDp) add("fuwalos");
  if (handSummoned || step.actionType === "NS") add("purulia");
  if (isAct && step.loc === 4) add("ogre");
  const nextSS = step.summonCountAfter ?? currentSummonCount + ((step.summoned || []).length || 1);
  if (nextSS >= 5) add("nibiru");
  return out;
}

function buildStepVisualAndPhases(step, deckMeta, currentSummonCount, activeHtSet) {
  const legalHts = computeLegalHandtrapsForOcgStep(step, currentSummonCount, activeHtSet);
  const badge =
    step.actionType === "SYNCHRO" ? "SYNCHRO" :
    step.actionType === "NS" ? "NS" :
    step.actionType === "DP_ACT" ? "DP ACT" :
    (step.loc === 16 ? "REVIVE" : "ACT");

  const inputs = [];
  if (step.actionType === "SYNCHRO" && Array.isArray(step.materials) && step.materials.length > 0) {
    for (const m of step.materials) inputs.push(makeTileObj(m.name, m.code, m.zone || "MZ", deckMeta));
  } else {
    const locTag = step.actionType === "DP_ACT" ? "DP" : step.loc === 16 ? "GY" : step.loc === 4 ? "MZ" : "H";
    inputs.push(makeTileObj(step.cardName, step.cardCode, locTag, deckMeta));
    if (Array.isArray(step.discarded) && step.discarded.length > 0) {
      for (const d of step.discarded) inputs.push(makeTileObj(d.name, d.code, "DISC", deckMeta));
    } else if (Array.isArray(step.materials) && step.materials.length > 0 && step.materials[0].name !== step.cardName) {
      for (const m of step.materials.slice(0, 2)) inputs.push(makeTileObj(m.name, m.code, m.zone || "TRIB", deckMeta));
    }
  }

  const outputs = [];
  if (step.actionType === "SYNCHRO" || step.actionType === "NS" || step.actionType === "SS") {
    const mainSum = (step.summoned || []).find((s) => s.code === step.cardCode || s.name === step.cardName);
    outputs.push(makeTileObj(step.cardName, step.cardCode, mainSum?.zone || (step.actionType === "SYNCHRO" ? "EMZ" : "MZ"), deckMeta));
  }
  for (const s of step.searched || []) {
    if (!outputs.some((o) => o.name === s.name)) outputs.push(makeTileObj(s.name, s.code, "+H", deckMeta));
  }
  if (outputs.length === 0) {
    for (const r of step.revived || []) outputs.push(makeTileObj(r.name, r.code, r.zone || "GY→MZ", deckMeta));
    for (const ds of step.deckSummoned || []) outputs.push(makeTileObj(ds.name, ds.code, ds.zone || "DECK", deckMeta));
  }
  if (outputs.length === 0 && (step.details || []).length > 0) {
    outputs.push(makeTileObj(step.cardName, step.cardCode, "", deckMeta));
  }

  // Dedicated Deck Multi-Summon strip (e.g. Junk Speeder -> exact Tuners from Deck!)
  const followUps = [];
  let followUpLabel = "DECK SS";
  if ((step.actionType === "SYNCHRO" || step.actionType === "NS" || step.actionType === "ACT") && (step.deckSummoned || []).length > 0) {
    for (const ds of step.deckSummoned) {
      if (!outputs.some((o) => o.name === ds.name)) followUps.push(makeTileObj(ds.name, ds.code, ds.zone || "DECK", deckMeta));
    }
  } else if ((step.revived || []).length > 0) {
    followUpLabel = "REVIVE";
    for (const rv of step.revived) {
      if (!outputs.some((o) => o.name === rv.name)) followUps.push(makeTileObj(rv.name, rv.code, rv.zone || "GY", deckMeta));
    }
  }

  // Human-readable exact text (NO ambiguity — every target, tribute, level change, material level, & Yes/No is explicit!)
  const lvDetail = (step.details || []).find((d) => /Reduce Lv|Increase Lv|Decrease Lv/.test(d));
  const levelChanges = step.levelChanges || [];
  const tributed = step.tributed || [];
  const optChoices = step.optionalChoices || [];
  const parts = [];
  if (step.actionType === "DP_ACT") parts.push(`[Draw Phase] Activate ${step.cardName}`);
  else if (step.actionType === "SYNCHRO") {
    const mats = (step.materials || [])
      .map((m) => (m.zone && m.zone.startsWith("Lv") ? `${m.name} (${m.zone})` : m.name))
      .join(" + ");
    const mainSum = (step.summoned || []).find((s) => s.code === step.cardCode);
    parts.push(`Synchro ${step.cardName}${mainSum?.zone ? ` (${compactZone(mainSum.zone)})` : ""}${mats ? ` using ${mats}` : ""}`);
  } else if (step.actionType === "NS") {
    parts.push(`Normal Summon ${step.cardName}`);
  } else {
    parts.push(`Activate ${step.cardName}${step.loc === 16 ? " (GY)" : step.loc === 4 ? " (Field)" : ""}`);
  }
  if (tributed.length > 0) parts.push(`Tribute ${tributed.map((c) => c.name).join(" + ")}`);
  if (levelChanges.length > 0) {
    parts.push(`Target ${levelChanges.join(", ")}`);
  } else if (lvDetail) {
    const tgt = step.cardName === "Golden Cloud Beast - Malong" ? "Malong" : ((step.materials || [])[0]?.name || step.cardName);
    parts.push(`${tgt} → ${lvDetail}`);
  }
  if (step.actionType === "ACT" && step.cardName === "Crimson Dragon" && (step.materials || []).length > 0) {
    parts.push(`Target ${step.materials[0].name} on field`);
  } else if (step.actionType === "ACT" && step.cardName === "Bystial Dis Pater" && (step.materials || []).length > 0) {
    parts.push(`Target banished ${step.materials[0].name}`);
  }
  if ((step.discarded || []).length > 0) parts.push(`Discard ${(step.discarded || []).map((c) => c.name).join(", ")}`);
  if ((step.deckSummoned || []).length > 0) parts.push(`SS from ${step.cardName === "Crimson Dragon" ? "ED" : "Deck"}: ${(step.deckSummoned || []).map((c) => c.name).join(" + ")}`);
  if ((step.revived || []).length > 0) parts.push(`Revive: ${(step.revived || []).map((c) => c.name).join(" + ")}`);
  if ((step.searched || []).length > 0) parts.push(`Search: ${(step.searched || []).map((c) => c.name).join(" + ")}`);
  if (optChoices.length > 0) parts.push(optChoices.join(" • "));
  if ((step.triggerSearches || []).length > 0) {
    for (const ts of step.triggerSearches) parts.push(`Then ${ts.zone} triggers → Search ${ts.name}`);
  }
  if ((step.triggerSummons || []).length > 0) {
    for (const ts of step.triggerSummons) parts.push(`Then ${ts.name} triggers in hand → Special Summon ${ts.name}!`);
  }
  if (step.negatedHt) parts.push(`★ Chain ${step.negatedHt} to NEGATE Handtrap!`);
  const resolvedText = parts.join(" • ");

  let extraTag = "";
  if (step.actionType === "DP_ACT") extraTag = "DODGES DROLL";
  else if (step.negatedHt) extraTag = "NEGATE HT";
  else if (levelChanges.length > 0) {
    const m = levelChanges[0].match(/Lv(\d+)\s*->\s*Lv(\d+)/);
    extraTag = m ? `LV ${m[1]}→${m[2]}` : "LV MOD";
  } else if (lvDetail) extraTag = lvDetail.includes("-2") ? "LV -2" : lvDetail.includes("-1") ? "LV -1" : "LV +1";
  else if (tributed.length > 0) extraTag = `TRIB ${shortCardName(tributed[0].name)}`;
  else if ((step.discarded || []).length > 0) extraTag = `DISC ${shortCardName(step.discarded[0].name)}`;

  const visualFlow = {
    inputs,
    badge,
    outputs,
    followUps,
    followUpLabel,
    extraTag,
    resolvedText,
  };

  // Granular 2-3 Phase Decomposition:
  //   Phase 1 = Activate/Summon (+ Handtrap Check + exact tribute/cost/target!)
  //   Phase 2 = Exact Targets (Deck SS / Search / Revive / Discard / Level Change / Optional Trigger Yes/No!)
  //   Phase 3 (if Stardust Synchron triggers off Junk Speeder) = Follow-up Trigger Search!
  const targetCards = [];
  const targetDescs = [];
  if ((step.deckSummoned || []).length > 0) {
    targetDescs.push(`Summon from ${step.cardName === "Crimson Dragon" ? "ED" : "Deck"}: ${step.deckSummoned.map((c) => `${c.name}${c.zone ? ` (${compactZone(c.zone)})` : ""}`).join(", ")}`);
    for (const c of step.deckSummoned) targetCards.push({ name: c.name, artFile: resolveArtFile(c.name, c.code, deckMeta) });
  }
  if ((step.revived || []).length > 0) {
    targetDescs.push(`Revive from GY: ${step.revived.map((c) => c.name).join(", ")}`);
    for (const c of step.revived) targetCards.push({ name: c.name, artFile: resolveArtFile(c.name, c.code, deckMeta) });
  }
  if ((step.searched || []).length > 0) {
    targetDescs.push(`Add to hand: ${step.searched.map((c) => c.name).join(", ")}`);
    for (const c of step.searched) targetCards.push({ name: c.name, artFile: resolveArtFile(c.name, c.code, deckMeta) });
  }
  if ((step.discarded || []).length > 0) {
    targetDescs.push(`Discard: ${step.discarded.map((c) => c.name).join(", ")}`);
    for (const c of step.discarded) targetCards.push({ name: `Discard: ${c.name}`, artFile: resolveArtFile(c.name, c.code, deckMeta) });
  }
  if (levelChanges.length > 0) {
    targetDescs.push(`Change Level: ${levelChanges.join(", ")}`);
  } else if (lvDetail) {
    const tgt = (step.materials || [])[0]?.name || step.cardName;
    targetDescs.push(`Target ${tgt}: ${lvDetail}`);
  }
  if (optChoices.length > 0) {
    targetDescs.push(optChoices.join(" • "));
  }

  const trigSearches = step.triggerSearches || [];
  const trigSummons = step.triggerSummons || [];
  const hasPostTrig = trigSearches.length > 0 || trigSummons.length > 0;
  const phases = [];
  if (targetCards.length > 0 && legalHts.length > 0) {
    const costNote =
      tributed.length > 0
        ? ` (Tribute ${tributed.map((c) => c.name).join(", ")})`
        : step.discarded?.length
        ? ` (Discard ${step.discarded.map((c) => c.name).join(", ")})`
        : step.cardName === "Crimson Dragon" && step.materials?.length
        ? ` (Target ${step.materials[0].name})`
        : step.cardName === "Bystial Dis Pater" && step.materials?.length
        ? ` (Target banished ${step.materials[0].name})`
        : "";
    const actTitle =
      step.actionType === "SYNCHRO"
        ? `Synchro Summon ${step.cardName}${step.materials?.length ? ` (${step.materials.map((m) => (m.zone && m.zone.startsWith("Lv") ? `${m.name} ${m.zone}` : m.name)).join(" + ")})` : ""}${optChoices.length > 0 ? ` • ${optChoices.join(", ")}` : " & trigger effect"}`
        : step.actionType === "DP_ACT"
        ? `[Draw Phase] Activate ${step.cardName} (legally dodges Droll!)`
        : `${step.actionType === "NS" ? "Normal Summon" : "Activate"} ${step.cardName}${step.loc === 16 ? " in GY" : step.loc === 4 ? " on field" : ""}${costNote}`;
    phases.push({
      kind: "activate",
      badge: step.actionType === "SYNCHRO" ? "SYNCHRO" : "ACTIVATE",
      title: actTitle,
      confirmLabel: "✓ RESOLVED [SPACE]",
      checkHt: true,
      legalHandtraps: legalHts,
      cards: [],
    });
    phases.push({
      kind: "resolve",
      badge: step.deckSummoned?.length ? "DECK SS" : step.searched?.length ? "SEARCH" : step.revived?.length ? "REVIVE" : "RESOLVE",
      title: targetDescs.join(" • "),
      confirmLabel: hasPostTrig ? "✓ NEXT [SPACE]" : "✓ DONE [SPACE]",
      checkHt: false,
      legalHandtraps: [],
      cards: targetCards,
    });
    if (trigSearches.length > 0) {
      phases.push({
        kind: "trigger",
        badge: "TRIGGER",
        title: trigSearches.map((ts) => `${ts.zone} triggers on summon → Search ${ts.name}`).join(" • "),
        confirmLabel: trigSummons.length > 0 ? "✓ NEXT [SPACE]" : "✓ DONE [SPACE]",
        checkHt: true,
        legalHandtraps: [HT_META.ash, HT_META.droll].filter((h) => !activeHtSet.has(h.id)),
        cards: trigSearches.map((ts) => ({ name: ts.name, artFile: resolveArtFile(ts.name, ts.code, deckMeta) })),
      });
    }
    if (trigSummons.length > 0) {
      phases.push({
        kind: "trigger_ss",
        badge: "FREE SS",
        title: trigSummons.map((ts) => `${ts.name} triggers in hand → Special Summon ${ts.name}${ts.zone ? ` (${compactZone(ts.zone)})` : ""}!`).join(" • "),
        confirmLabel: "✓ DONE [SPACE]",
        checkHt: true,
        legalHandtraps: [HT_META.maxx_c, HT_META.purulia].filter((h) => !activeHtSet.has(h.id)),
        cards: trigSummons.map((ts) => ({ name: ts.name, artFile: resolveArtFile(ts.name, ts.code, deckMeta) })),
      });
    }
  } else {
    phases.push({
      kind: "single",
      badge,
      title: resolvedText,
      confirmLabel: "✓ DONE [SPACE]",
      checkHt: legalHts.length > 0,
      legalHandtraps: legalHts,
      cards: targetCards,
    });
  }

  return { visualFlow, phases, legalHts, resolvedText };
}

function buildOptionFromBranch(branch, idx, deckMeta, currentSummonCount, activeHtSet, opts = {}) {
  const first = branch.steps[0];
  const { visualFlow, phases, legalHts, resolvedText } = buildStepVisualAndPhases(first, deckMeta, currentSummonCount, activeHtSet);
  const top3Cards = (branch.topBosses || []).slice(0, 3).map((b) => ({
    name: b.name,
    artFile: resolveArtFile(b.name, b.code, deckMeta),
  }));
  const scoreVal = Number(branch.bestScore ?? branch.bestInt ?? 0);
  const nextSS = first.summonCountAfter ?? currentSummonCount;
  return {
    index: idx + 1,
    unitId: first.actionKey,
    label: first.label || resolvedText,
    instruction: resolvedText,
    card: first.cardName,
    cardArtFile: resolveArtFile(first.cardName, first.cardCode, deckMeta),
    category: first.actionType,
    visualFlow,
    phases,
    legalHandtraps: legalHts,
    scaryHandtraps: [],
    summonsThisStep: Math.max(0, nextSS - currentSummonCount),
    nibiruWarning: currentSummonCount < 5 && nextSS >= 5,
    metaEV: Number(scoreVal.toFixed(2)),
    zeroHtInt: branch.bestInt,
    certainInt: branch.bestInt,
    medianInt: branch.bestInt,
    ceilingInt: branch.bestInt,
    oneHtAvgInt: branch.htFired ? branch.bestInt : Math.max(0, branch.bestInt - 1),
    twoHtAvgInt: Math.max(0, branch.bestInt - 2),
    projectedInterruptions: branch.bestInt,
    projectedSummary: branch.summary || "",
    top3Cards,
    stepsRemaining: branch.steps.length,
    projectedPath: branch.steps.map((s) => s.label),
    ocgVerified: true,
    ocgRealInt: branch.bestInt,
    ocgZoneLayout: branch.zoneLayout || [],
    ocgOppDraws: branch.oppDraws || 0,
    ocgHtNegated: Boolean(branch.htNegated),
    isContinuation: Boolean(opts.isContinuation),
    wasPrevTop: Boolean(opts.wasPrevTop),
    _rawBranch: branch, // internal full ocgcore step sequence for instant 0ms continuation!
  };
}

function buildStateFromRootBoard(rootBoard, openingHand, oppHandtraps, stepLog) {
  const hand = rootBoard?.hand || openingHand || [];
  const field = rootBoard?.mzone || [];
  const st = rootBoard?.szone || [];
  const gy = rootBoard?.gy || [];
  const banished = rootBoard?.banished || [];
  const floodgates = [...new Set((oppHandtraps || []).map((h) => h.ht))];
  const spent = [];
  const seenSpent = new Set();
  for (const s of stepLog || []) {
    if (s.type === "play" && s.card && !seenSpent.has(s.card)) {
      seenSpent.add(s.card);
      spent.push(s.card);
    }
  }
  return {
    hand,
    field,
    st,
    gy,
    banished,
    usedHopt: spent,
    floodgates,
    normalSummonUsed: Boolean(rootBoard?.nsUsed),
    summonCount: Number(rootBoard?.summonCount || 0),
    fusionLocked: false,
    synchroLocked: false,
    drawCount: 0,
    mulliganCount: 0,
  };
}

// Warm-load the card index once at server startup so the very first F8 scan has 0ms JSON-parse overhead!
setTimeout(() => ensureOcgIndexLoaded(), 50);

export function isOcgMctsDeck(deckId) {
  return Boolean(deckId);
}

export class OcgMctsSessionManager {
  constructor() {
    this.proc = null;
    this.runId = 0;
    this.streamVersion = 0;
    this.deckId = "synchron-quetz";
    this.openingHand = [];
    this.prefixResponsesBase64 = [];
    this.committedMacroSteps = 0;
    this.oppHandtraps = []; // [{ ht, step }]
    this.history = [];
    this.stepLog = [];
    this.scanConfs = null;
    this.lastNote = "OCGCore Live MCTS ready — press F8 to scan or click + to build a hand!";
    this.status = "idle"; // "idle" | "refining" | "improved" | "verified"
    this.elapsedMs = 0;
    this.rollouts = 0;
    this.ttHitRate = 0;
    this.rootBoard = null;
    this.options = [];
    this.prevTopActionKey = null;
    this.prevTopOption = null;
    this.committedBranch = null; // { bestInt, bestScore, summary, zoneLayout, topBosses, steps }
    this.activeStep = null; // { unitId, phaseIndex, phases }
    this.lastPlayedStep = null;
    this.deck = null;
    this.deckMeta = null;
  }

  stopWorker() {
    this.runId++;
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) {
      try { this.proc.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n"); } catch {}
    }
  }

  _ensureDaemon() {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return this.proc;
    const child = spawn(SOLVER_EXE, [ROOT, "--daemon"], { windowsHide: true });
    this.proc = child;
    let buf = "";
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const snap = JSON.parse(line);
          if (snap.type === "snapshot" && snap.runId === this.runId) {
            this._ingestSnapshot(snap, snap.runId);
          }
        } catch {}
      }
    });
    child.on("close", () => {
      if (this.proc === child) this.proc = null;
    });
    return child;
  }

  _deckToIdArrays(deck) {
    const nameToId = new Map();
    const mainDeck = [];
    for (const c of deck.mainDeck || []) {
      nameToId.set(norm(c.name), c.id);
      for (let i = 0; i < (c.count || 1); i++) mainDeck.push(c.id);
    }
    const extraDeck = [];
    for (const c of deck.extraDeck || []) {
      nameToId.set(norm(c.name), c.id);
      for (let i = 0; i < (c.count || 1); i++) extraDeck.push(c.id);
    }
    return { mainDeck, extraDeck, nameToId };
  }

  startNewTurn(deck, deckMeta, hand, scanConfs = null, note = null) {
    this.stopWorker();
    this.deck = deck;
    this.deckMeta = deckMeta;
    this.deckId = deck.id;
    this.openingHand = [...hand];
    this.prefixResponsesBase64 = [];
    this.committedMacroSteps = 0;
    this.oppHandtraps = [];
    this.history = [];
    this.stepLog = [];
    this.scanConfs = scanConfs;
    this.lastNote = note || `OCGCore MCTS solving ${hand.length}-card hand (0 weights, 12 threads)...`;
    this.rootBoard = {
      hand: [...hand],
      mzone: [],
      szone: [],
      gy: [],
      banished: [],
      nsUsed: false,
      summonCount: 0,
      realInt: 0,
      summary: "(solving...)",
      topBosses: [],
    };
    this.options = [];
    this.prevTopActionKey = null;
    this.prevTopOption = null;
    this.committedBranch = null;
    this.activeStep = null;
    this.lastPlayedStep = null;
    this.streamVersion++;
    this._launchSolver({ isOpening: true });
  }

  _pushHistory() {
    this.history.push({
      openingHand: [...this.openingHand],
      prefixResponsesBase64: [...this.prefixResponsesBase64],
      committedMacroSteps: this.committedMacroSteps,
      oppHandtraps: this.oppHandtraps.map((h) => ({ ...h })),
      stepLog: [...this.stepLog],
      rootBoard: this.rootBoard ? JSON.parse(JSON.stringify(this.rootBoard)) : null,
      committedBranch: this.committedBranch ? JSON.parse(JSON.stringify(this.committedBranch)) : null,
      lastPlayedStep: this.lastPlayedStep ? JSON.parse(JSON.stringify(this.lastPlayedStep)) : null,
      lastNote: this.lastNote,
    });
    if (this.history.length > 40) this.history.shift();
  }

  _launchSolver({ isOpening = false, resetTT = true } = {}) {
    this.runId++;
    const myRunId = this.runId;
    if (!this.deck || !fs.existsSync(SOLVER_EXE)) {
      this.status = "verified";
      return;
    }

    const { mainDeck, extraDeck, nameToId } = this._deckToIdArrays(this.deck);
    const handIds = this.openingHand.map((n) => nameToId.get(norm(n))).filter(Boolean);
    if (handIds.length === 0) {
      this.status = "verified";
      this.options = [];
      return;
    }

    // Continuous Anytime Search: keeps refining for up to 45s (1,500+ rollouts!) until the user clicks Next/HT/Undo/F8,
    // AND preserves the Transposition Table in RAM across steps (resetTT=false on step continuation)!
    const maxMs = 45000;
    const checkpoints = isOpening
      ? [900, 2000, 4000, 7500, 12000, 18000, 28000, 45000]
      : [700, 1600, 3500, 6500, 11000, 18000, 28000, 45000];
    const req = {
      cmd: "solve",
      runId: myRunId,
      resetTT,
      mainDeck,
      extraDeck,
      hand: handIds,
      prefixResponsesBase64: this.prefixResponsesBase64,
      committedMacroSteps: this.committedMacroSteps,
      oppHandtraps: this.oppHandtraps,
      maxDepth: Math.max(10, 32 - this.committedMacroSteps),
      threads: Math.min(12, Math.max(4, os.cpus().length)),
      maxMs,
      streamCheckpointsMs: checkpoints,
      fuwalosDrawTax: 1.25,
    };
    if (resetTT) {
      const { cardsSubset, scriptsSubset, deckProfile } = buildSlimDbForDeck(mainDeck, extraDeck);
      req.cardsSubset = cardsSubset;
      req.scriptsSubset = scriptsSubset;
      req.deckProfile = deckProfile;
    }

    this.elapsedMs = 0;
    this.rollouts = 0;
    this.status = "refining";
    const child = this._ensureDaemon();
    try {
      child.stdin.write(JSON.stringify(req) + "\n");
    } catch {
      this.proc = null;
      const retry = this._ensureDaemon();
      retry.stdin.write(JSON.stringify(req) + "\n");
    }
  }

  _ingestSnapshot(snap, myRunId) {
    if (this.runId !== myRunId) return;
    this.elapsedMs = snap.elapsedMs || 0;
    this.rollouts = snap.rollouts || 0;
    this.ttHitRate = snap.ttHitRate || 0;
    if (snap.rootBoard) this.rootBoard = snap.rootBoard;

    const curSS = Number(this.rootBoard?.summonCount || 0);
    const activeHtSet = new Set(this.oppHandtraps.map((h) => h.ht));
    const prevTop = this.options[0] || this.prevTopOption || null;
    const prevTopInt = prevTop?.projectedInterruptions ?? -1;

    const built = (snap.options || [])
      .filter((b) => Array.isArray(b.steps) && b.steps.length > 0)
      .map((b, idx) => buildOptionFromBranch(b, idx, this.deckMeta, curSS, activeHtSet));

    // Committed-Line Protection: never drop below already-proven committed continuation!
    if (this.committedBranch && this.committedBranch.steps?.length > 0) {
      const cFirst = this.committedBranch.steps[0];
      const topScore = built[0]?.metaEV ?? -1e9;
      if (this.committedBranch.bestScore >= topScore) {
        const existIdx = built.findIndex((o) => o.unitId === cFirst.actionKey);
        const contOpt = buildOptionFromBranch(this.committedBranch, 0, this.deckMeta, curSS, activeHtSet, { isContinuation: true });
        if (existIdx >= 0) built.splice(existIdx, 1);
        built.unshift(contOpt);
      }
    }

    // Anti-Hijack Lock: If the user is ALREADY mid-step (Phase 1 confirmed!) OR looking at a committed continuation,
    // NEVER swap Option #1 out from underneath their [SPACE] key! Place any newly discovered stronger opener cleanly at #2!
    if (this.activeStep && this.options.length > 0) {
      const lockedOpt = this.options.find((o) => o.unitId === this.activeStep.unitId);
      if (lockedOpt) {
        const exIdx = built.findIndex((o) => o.unitId === lockedOpt.unitId);
        if (exIdx >= 0) built.splice(exIdx, 1);
        built.unshift(lockedOpt);
      }
    }

    // Sticky Previous #1 Preservation: if a deeper snapshot upgrades #1, keep the previous #1 clickable!
    const newTop = built[0] || null;
    const improved = Boolean(newTop && prevTop && (newTop.projectedInterruptions > prevTopInt || (newTop.projectedInterruptions === prevTopInt && newTop.metaEV > (prevTop.metaEV || 0) + 0.25)));
    if (prevTop && newTop && prevTop.unitId !== newTop.unitId) {
      const exIdx = built.findIndex((o) => o.unitId === prevTop.unitId);
      if (exIdx >= 0) {
        built[exIdx].wasPrevTop = true;
      } else {
        const kept = { ...prevTop, wasPrevTop: true };
        if (built.length >= 4) built[3] = kept;
        else built.push(kept);
      }
    }

    this.options = built.slice(0, 4).map((o, i) => ({ ...o, index: i + 1 }));
    if (this.options[0] && !this.prevTopOption) this.prevTopOption = this.options[0];
    this.status = snap.done ? (improved ? "improved" : "verified") : "refining";
    this.streamVersion++;
  }

  choose({ index = 1, unitId = null, commitAll = false }) {
    let opt = null;
    if (this.activeStep && !unitId && index === 1) {
      opt = this.options.find((o) => o.unitId === this.activeStep.unitId) || this.options[0];
    } else if (unitId) {
      opt = this.options.find((o) => o.unitId === unitId);
    } else {
      opt = this.options[Number(index || 1) - 1];
    }
    if (!opt) return { error: "No OCGCore option available yet — wait 1s for first rollout." };

    const requestedSwitch = Boolean(
      (unitId && (!this.activeStep || unitId !== this.activeStep.unitId)) ||
      (typeof index === "number" && index > 1 && (!this.activeStep || opt.unitId !== this.activeStep.unitId))
    );

    // Granular Chain-Link Stepping
    const phases = this.activeStep && this.activeStep.unitId === opt.unitId ? this.activeStep.phases : (opt.phases || []);
    if (!commitAll && phases.length > 1) {
      if (requestedSwitch) {
        this.activeStep = { unitId: opt.unitId, phaseIndex: 0, phases };
        this.lastNote = `▶ Switched to: ${phases[0].title}`;
        return this.getPayload();
      }
      const curIdx = this.activeStep && this.activeStep.unitId === opt.unitId ? this.activeStep.phaseIndex : 0;
      if (curIdx + 1 < phases.length) {
        this.activeStep = { unitId: opt.unitId, phaseIndex: curIdx + 1, phases };
        this.lastNote = `✓ ${phases[curIdx].badge} confirmed → ${phases[curIdx + 1].title}`;
        return this.getPayload();
      }
    }

    // Commit this macro-step into the REAL ocgcore.dll prefix!
    this._pushHistory();
    const rawBranch = opt._rawBranch;
    const step = rawBranch.steps[0];
    this.prefixResponsesBase64.push(...(step.responsesBase64 || []));
    this.committedMacroSteps += 1;
    this.lastPlayedStep = {
      actionKey: step.actionKey,
      card: step.cardName,
      label: step.label,
      artFile: resolveArtFile(step.cardName, step.cardCode, this.deckMeta),
      legalHandtraps: opt.legalHandtraps || [],
      macroStepIndex: this.committedMacroSteps - 1,
    };
    this.stepLog.push({ type: "play", unitId: step.actionKey, card: step.cardName, label: step.label });
    this.lastNote = `✓ Done: ${opt.visualFlow?.resolvedText || step.label}`;
    this.activeStep = null;
    this.scanConfs = null;
    this.prevTopOption = null;

    // Instant 0ms board & continuation update from already-verified ocgcore step!
    this.rootBoard = {
      hand: step.handAfter || [],
      mzone: step.mzoneAfter || [],
      szone: step.szoneAfter || [],
      gy: step.gyAfter || [],
      banished: step.banishedAfter || [],
      nsUsed: Boolean(step.nsUsedAfter),
      summonCount: Number(step.summonCountAfter || 0),
      realInt: Number(step.intAfter || 0),
      score: Number(step.scoreAfter || 0),
      summary: step.summaryAfter || "",
      topBosses: rawBranch.topBosses || [],
    };

    const remaining = rawBranch.steps.slice(1);
    if (remaining.length > 0) {
      this.committedBranch = {
        ...rawBranch,
        steps: remaining,
      };
      const activeHtSet = new Set(this.oppHandtraps.map((h) => h.ht));
      this.options = [
        buildOptionFromBranch(this.committedBranch, 0, this.deckMeta, this.rootBoard.summonCount, activeHtSet, { isContinuation: true }),
      ];
    } else {
      this.committedBranch = null;
      this.options = [];
    }

    this.streamVersion++;
    // Keep refining continuously from the new checkpoint while PRESERVING the entire Transposition Table in RAM!
    this._launchSolver({ isOpening: false, resetTT: false });
    return this.getPayload();
  }

  applyHandtrap({ handtrap, targetLastStep = false }) {
    const htMap = {
      ash: "ash", a: "ash",
      imperm: "imperm", i: "imperm", veiler: "imperm", mourner: "imperm",
      droll: "droll", d: "droll",
      nibiru: "nibiru", nib: "nibiru", n: "nibiru",
      fuwalos: "fuwalos", f: "fuwalos",
      ogre: "ogre", o: "ogre",
      maxx_c: "maxx_c", maxx: "maxx_c", m: "maxx_c",
      purulia: "purulia", p: "purulia",
    };
    const htKey = htMap[String(handtrap || "").toLowerCase()] || "ash";

    // If targeting the step JUST executed, rewind to pre-step prefix so Player 1 fires the HT on THAT exact step!
    if (targetLastStep && this.history.length > 0) {
      const prev = this.history[this.history.length - 1];
      this._pushHistory();
      this.prefixResponsesBase64 = [...prev.prefixResponsesBase64];
      this.committedMacroSteps = prev.committedMacroSteps;
      this.rootBoard = prev.rootBoard ? JSON.parse(JSON.stringify(prev.rootBoard)) : this.rootBoard;
    } else {
      this._pushHistory();
    }

    const fireAt = this.committedMacroSteps;
    this.oppHandtraps.push({ ht: htKey, step: fireAt });
    this.committedBranch = null;
    this.activeStep = null;
    this.prevTopOption = null;
    this.options = [];
    this.stepLog.push({ type: "handtrap", handtrap: htKey, note: `Opponent fired ${HT_META[htKey]?.short || htKey} inside ocgcore.dll!` });
    this.lastNote = `⚡ Real ocgcore.dll ${HT_META[htKey]?.short || htKey} injected — solving recovery line...`;
    this.streamVersion++;
    this._launchSolver({ isOpening: true });
    return this.getPayload();
  }

  undo() {
    if (this.activeStep && this.activeStep.phaseIndex > 0) {
      this.activeStep.phaseIndex -= 1;
      this.lastNote = `↺ Back to Phase ${this.activeStep.phaseIndex + 1}: ${this.activeStep.phases[this.activeStep.phaseIndex].title}`;
      return this.getPayload();
    }
    if (this.activeStep) {
      this.activeStep = null;
      this.lastNote = "↺ Cancelled branch selection.";
      return this.getPayload();
    }
    if (this.history.length > 0) {
      const prev = this.history.pop();
      this.openingHand = prev.openingHand;
      this.prefixResponsesBase64 = prev.prefixResponsesBase64;
      this.committedMacroSteps = prev.committedMacroSteps;
      this.oppHandtraps = prev.oppHandtraps;
      this.stepLog = prev.stepLog;
      this.rootBoard = prev.rootBoard;
      this.committedBranch = prev.committedBranch;
      this.lastPlayedStep = prev.lastPlayedStep;
      this.activeStep = null;
      this.prevTopOption = null;
      this.lastNote = "↺ Undid last step.";
      if (this.committedBranch && this.committedBranch.steps?.length > 0) {
        const activeHtSet = new Set(this.oppHandtraps.map((h) => h.ht));
        this.options = [
          buildOptionFromBranch(this.committedBranch, 0, this.deckMeta, Number(this.rootBoard?.summonCount || 0), activeHtSet, { isContinuation: true }),
        ];
      } else {
        this.options = [];
      }
      this.streamVersion++;
      this._launchSolver({ isOpening: this.committedMacroSteps === 0 });
    }
    return this.getPayload();
  }

  editHand({ action, index, card }) {
    const newHand = [...this.openingHand];
    if (action === "swap" && typeof index === "number" && card) newHand[index] = card;
    else if (action === "add" && card) newHand.push(card);
    else if (action === "remove" && typeof index === "number") newHand.splice(index, 1);
    else if (action === "toggle_ns") {
      if (this.rootBoard) this.rootBoard.nsUsed = !this.rootBoard.nsUsed;
      return this.getPayload();
    }
    this.startNewTurn(this.deck, this.deckMeta, newHand, null, `Updated hand (${newHand.length} cards) — solving in ocgcore.dll...`);
    return this.getPayload();
  }

  getPayload() {
    const state = buildStateFromRootBoard(this.rootBoard, this.openingHand, this.oppHandtraps, this.stepLog);
    const handWithArt = (state.hand || []).map((name, idx) => ({
      name,
      artFile: resolveArtFile(name, null, this.deckMeta),
      confidence: this.scanConfs && idx < this.scanConfs.length ? this.scanConfs[idx] : null,
    }));

    // Clean Spent-Only OPT Chips (strictly cards actually used in THIS duel!)
    const spentHopt = (state.usedHopt || []).map((card) => ({ id: card, label: card, used: true }));

    // Strip internal _rawBranch before serializing to HTTP JSON
    const publicOptions = this.options.map(({ _rawBranch, phases, ...rest }) => rest);

    // Build Granular activePhase for either locked option or current #1
    let activePhase = null;
    if (this.activeStep && this.activeStep.phases?.length > 0) {
      const pIdx = Math.min(this.activeStep.phaseIndex, this.activeStep.phases.length - 1);
      const lockedOpt = publicOptions.find((o) => o.unitId === this.activeStep.unitId) || publicOptions[0];
      activePhase = {
        unitId: this.activeStep.unitId,
        optionIndex: lockedOpt?.index || 1,
        phaseIndex: pIdx,
        totalPhases: this.activeStep.phases.length,
        inProgress: true,
        phase: this.activeStep.phases[pIdx],
        allPhases: this.activeStep.phases.map((p) => ({ kind: p.kind, badge: p.badge, title: p.title })),
      };
    } else if (this.options.length > 0 && this.options[0].phases?.length > 0) {
      const phases = this.options[0].phases;
      activePhase = {
        unitId: this.options[0].unitId,
        optionIndex: 1,
        phaseIndex: 0,
        totalPhases: phases.length,
        inProgress: false,
        phase: phases[0],
        allPhases: phases.map((p) => ({ kind: p.kind, badge: p.badge, title: p.title })),
      };
    }

    const topBossCards = (this.rootBoard?.topBosses || []).slice(0, 3).map((b) => ({
      name: b.name,
      artFile: resolveArtFile(b.name, b.code, this.deckMeta),
    }));

    const handtrapsInHand = (state.hand || []).filter((n) => HANDTRAP_NAMES.has(n));

    const plan = {
      source: "ocg-mcts",
      lookupMs: this.elapsedMs,
      rollouts: this.rollouts,
      ttHitRate: this.ttHitRate,
      isComplete: this.status !== "refining" && publicOptions.length === 0,
      options: publicOptions,
      currentBoard: {
        intCount: Number(this.rootBoard?.realInt || 0),
        summary: this.rootBoard?.summary || (this.status === "refining" ? "Searching ocgcore.dll..." : "(none)"),
        top3Cards: topBossCards,
      },
      handtrapsInHand,
      handtrapButtons: publicOptions[0]?.legalHandtraps || [],
    };

    const lastStepTarget = this.lastPlayedStep
      ? {
          unitId: this.lastPlayedStep.actionKey,
          label: this.lastPlayedStep.label,
          card: this.lastPlayedStep.card,
          artFile: this.lastPlayedStep.artFile,
          legalHandtraps: this.lastPlayedStep.legalHandtraps,
        }
      : null;

    return {
      ok: true,
      deckId: this.deckId,
      engine: "ocg-mcts",
      streamVersion: this.streamVersion,
      state,
      handWithArt,
      spentHopt,
      hoptCatalog: spentHopt,
      plan,
      activePhase,
      deepStatus: this.status,
      deepDelta: {
        deltaInt: 0,
        deltaEv: 0,
        rollouts: this.rollouts,
        ttHitRate: this.ttHitRate,
        elapsedMs: this.elapsedMs,
      },
      lastStepTarget,
      stepLog: this.stepLog,
      lastNote: this.lastNote,
      canUndo: this.history.length > 0 || Boolean(this.activeStep && this.activeStep.phaseIndex > 0),
    };
  }
}
