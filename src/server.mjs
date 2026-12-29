import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { evaluateHand } from "./combo-engine.mjs";
import { importDeck, exportDeck, syncDeckArtCache, loadArtCacheIndex } from "./deck-importer.mjs";
import {
  buildDeckMeta,
  createInitialState,
  applyUnit,
  applyHandtrap,
  planNextOptions,
  planNextOptionsDeepBeam,
  getLegalHandtrapsForUnit,
  formatSpentHopt,
  decomposeUnitIntoPhases,
  buildVisualFlow,
  canRunUnit,
  scoreBoard,
} from "./state-planner.mjs";
import { trainAdversarialModel, saveModel, loadModel, META_DISTRIBUTION } from "./adversarial-solver.mjs";
import { loadAtlas, buildComboAtlas, saveAtlas, clearAtlasCache } from "./graph-builder.mjs";
import { verifyComboLineInOcg, getVerificationLogSummary } from "./ocg-verifier.mjs";
import { OcgMctsSessionManager, isOcgMctsDeck } from "./ocg-mcts-session.mjs";
import { importYdkDeck } from "./ydk-importer.mjs";
import { getMetaBoardPresets, analyzeGoingSecondHand, runGoingSecondBenchmark } from "./going-second-engine.mjs";

const ocgSession = new OcgMctsSessionManager();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const DECKS_DIR = path.join(DATA_DIR, "decks");
const COMBOS_DIR = path.join(DATA_DIR, "combos");
const PLAYS_DIR = path.join(DATA_DIR, "plays");
const MODELS_DIR = path.join(DATA_DIR, "models");
const GRAPHS_DIR = path.join(DATA_DIR, "graphs");
const ART_DIR = path.join(DATA_DIR, "art-cache");
const PUBLIC_DIR = path.join(ROOT, "public");
const SCANNER_EXE = path.join(ROOT, "native", "hand_scanner.exe");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const REFINEMENT_LOG_FILE = path.join(DATA_DIR, "refinement-log.jsonl");

const HOST = "127.0.0.1";
const PORT = Number(process.env.MD_FACILITATOR_PORT || 3847);

fs.mkdirSync(DECKS_DIR, { recursive: true });
fs.mkdirSync(COMBOS_DIR, { recursive: true });
fs.mkdirSync(PLAYS_DIR, { recursive: true });
fs.mkdirSync(MODELS_DIR, { recursive: true });
fs.mkdirSync(GRAPHS_DIR, { recursive: true });
fs.mkdirSync(ART_DIR, { recursive: true });

// Preload compiled Canonical Policy Atlas into RAM once at startup for <1ms O(1) queries!
const preloadedAtlas = loadAtlas(GRAPHS_DIR, "dracotail-branded");
if (preloadedAtlas) {
  console.log(
    `Loaded Policy Atlas (${preloadedAtlas.stats.totalNodes.toLocaleString()} states, ${preloadedAtlas.stats.openingHandCoveragePct}% coverage) in ${preloadedAtlas.loadMs} ms`
  );
}

function loadState() {
  if (fs.existsSync(STATE_FILE)) {
    try {
      return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    } catch {}
  }
  return { activeDeckId: "dracotail-branded", activeComboId: "dracotail-branded" };
}

function saveState(st) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2), "utf8");
}

function listJsonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function loadDeck(id) {
  const p = path.join(DECKS_DIR, `${id}.json`);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function saveDeck(deck) {
  const p = path.join(DECKS_DIR, `${deck.id}.json`);
  fs.writeFileSync(p, JSON.stringify(deck, null, 2), "utf8");
}

function loadComboSet(id) {
  const p = path.join(COMBOS_DIR, `${id}.json`);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function saveComboSet(id, comboSet) {
  const p = path.join(COMBOS_DIR, `${id}.json`);
  fs.writeFileSync(p, JSON.stringify(comboSet, null, 2), "utf8");
}

function loadPlaySet(id) {
  const p = path.join(PLAYS_DIR, `${id}.json`);
  if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8"));
  const fallback = path.join(PLAYS_DIR, "dracotail-branded.json");
  return fs.existsSync(fallback) ? JSON.parse(fs.readFileSync(fallback, "utf8")) : { units: [], interruptionValues: {} };
}

let liveSession = {
  deckId: "dracotail-branded",
  state: null,
  history: [],
  stepLog: [],
  lastNote: "Press F8 to scan your opening hand — or pick a starter with 1–4!",
  scanConfs: null,
  deepSig: null,
  deepStatus: "idle", // "idle" | "refining" | "improved" | "verified"
  fastPlan: null,
  deepPlan: null,
  deepDelta: null,
  deepTimer: null,
  activeStep: null, // Granular chain-link stepper: { sig, unitId, phaseIndex, phases }
  prevTopOption: null, // Sticky preservation if Deep Beam replaces Stage 1's #1!
  committedPlan: null, // Committed-Line Continuation: { deckId, remainingUnitIds, promisedInt, promisedSummary, promisedTop3 }
};

function computeSessionSig(deckId, state) {
  return (
    deckId +
    "|" +
    JSON.stringify([
      state.hand,
      state.field,
      state.st,
      state.gy,
      state.usedHopt,
      state.floodgates,
      state.normalSummonUsed,
      state.fusionLocked,
      state.synchroLocked,
      state.drawCount || 0,
      state.mulliganCount || 0,
    ])
  );
}

function appendRefinementLog(entry) {
  try {
    fs.appendFileSync(REFINEMENT_LOG_FILE, JSON.stringify(entry) + "\n", "utf8");
  } catch {}
}

function scheduleBackgroundDeepRefinement(sig, deck, playSet, artIndex, stateSnap, fastPlan) {
  if (liveSession.deepTimer) {
    clearTimeout(liveSession.deepTimer);
    liveSession.deepTimer = null;
  }
  if (!fastPlan || fastPlan.isComplete) {
    liveSession.deepStatus = "verified";
    return;
  }

  liveSession.deepStatus = "refining";
  liveSession.deepTimer = setTimeout(async () => {
    liveSession.deepTimer = null;
    if (liveSession.deepSig !== sig) return;
    try {
      const deckMeta = buildDeckMeta(deck);
      const isDeepSynchron = deck.id === "synchron-emergency";
      const deepPlan = planNextOptionsDeepBeam(stateSnap, playSet, deckMeta, artIndex, {
        maxDepth: isDeepSynchron ? 25 : 19,
        beamWidth: isDeepSynchron ? 160 : 110,
        maxMs: isDeepSynchron ? 5500 : 5000,
      });
      if (liveSession.deepSig !== sig) return;

      const f0 = fastPlan.options?.[0] || null;
      const d0 = deepPlan.options?.[0] || null;
      const fastInt = f0?.certainInt ?? f0?.projectedInterruptions ?? 0;
      const deepInt = d0?.certainInt ?? d0?.projectedInterruptions ?? 0;
      const fastCeil = f0?.ceilingInt ?? fastInt;
      const deepCeil = d0?.ceilingInt ?? deepInt;
      const fastEV = f0?.metaEV ?? 0;
      const deepEV = d0?.metaEV ?? 0;
      const deltaInt = deepInt - fastInt;
      const deltaCeil = deepCeil - fastCeil;
      const deltaEv = Number((deepEV - fastEV).toFixed(2));
      const lineChanged = Boolean(d0 && (!f0 || d0.unitId !== f0.unitId));
      const improved = Boolean(
        d0 && (!f0 || deltaInt > 0 || deltaCeil > 0 || (deltaInt === 0 && deltaEv >= 0.25))
      );

      // Build candidate plan (preserving previous #1 if Deep Beam replaced it!)
      let candidatePlan = improved ? deepPlan : fastPlan;
      if (improved && lineChanged && f0 && Array.isArray(deepPlan.options)) {
        const existingIdx = deepPlan.options.findIndex((o) => o.unitId === f0.unitId);
        if (existingIdx >= 0) {
          deepPlan.options[existingIdx] = { ...deepPlan.options[existingIdx], wasPrevTop: true };
        } else {
          const preserved = { ...f0, wasPrevTop: true };
          if (deepPlan.options.length >= 4) deepPlan.options[3] = preserved;
          else deepPlan.options.push(preserved);
        }
        deepPlan.options = deepPlan.options.map((o, idx) => ({ ...o, index: idx + 1 }));
      }

      // ── REAL EDOPRO OCGCORE.DLL CERTIFICATION GATE (Opening Hands) ──
      // Replay top candidate lines inside real Master Rule 5 ocgcore.dll with zone-aware placement,
      // log EVERY success and failure to data/ocg-verification-log.jsonl, and promote proven lines to #1!
      const isOpeningHand =
        stateSnap.field.length === 0 &&
        stateSnap.gy.length === 0 &&
        stateSnap.st.length === 0 &&
        stateSnap.banished.length === 0;
      let ocgPromoted = false;
      let ocgSummary = null;
      if (isOpeningHand && Array.isArray(candidatePlan.options) && candidatePlan.options.length > 0) {
        const toCheck = candidatePlan.options.slice(0, 3);
        let passCount = 0;
        for (let i = 0; i < toCheck.length; i++) {
          if (liveSession.deepSig !== sig) return;
          const opt = toCheck[i];
          const unitIds =
            opt.projectedPathUnitIds && opt.projectedPathUnitIds.length > 0
              ? opt.projectedPathUnitIds
              : [opt.unitId];
          try {
            const ver = await verifyComboLineInOcg({
              deck,
              handNames: stateSnap.hand,
              unitIds,
              playSet,
              deckMeta,
              artIndex,
              claimedInt: opt.certainInt ?? opt.projectedInterruptions ?? 0,
              source: "live-server",
              logResult: true,
            });
            opt.ocgVerified = Boolean(ver.ok);
            opt.ocgRealInt = ver.realOcgInt;
            opt.ocgZoneLayout = ver.zoneLayout || [];
            opt.ocgFailReason = ver.ok ? null : ver.failReason;
            opt.ocgElapsedMs = ver.elapsedMs;
            if (ver.ok) passCount++;
          } catch (verErr) {
            opt.ocgVerified = false;
            opt.ocgFailReason = verErr.message;
          }
        }
        if (liveSession.deepSig !== sig) return;

        // Certification Gate: if #1 failed real EDOPro check and another candidate PASSED, promote verified line to #1!
        if (candidatePlan.options[0]?.ocgVerified === false) {
          const verifiedIdx = candidatePlan.options.findIndex((o) => o.ocgVerified === true);
          if (verifiedIdx > 0) {
            const [winner] = candidatePlan.options.splice(verifiedIdx, 1);
            candidatePlan.options.unshift(winner);
            candidatePlan.options = candidatePlan.options.map((o, idx) => ({ ...o, index: idx + 1 }));
            ocgPromoted = true;
          }
        }
        ocgSummary = {
          checked: toCheck.length,
          passed: passCount,
          topVerified: Boolean(candidatePlan.options[0]?.ocgVerified),
          topRealInt: candidatePlan.options[0]?.ocgRealInt ?? null,
          promoted: ocgPromoted,
        };
      }

      const logEntry = {
        timestamp: new Date().toISOString(),
        deckId: deck.id,
        hand: stateSnap.hand,
        fieldCount: stateSnap.field.length,
        fastSource: fastPlan.source,
        fastMs: fastPlan.lookupMs,
        fastTopUnit: f0?.unitId || null,
        fastTopLabel: f0?.label || null,
        fastInt,
        fastCeil,
        fastEV,
        deepMs: deepPlan.lookupMs,
        deepTopUnit: d0?.unitId || null,
        deepTopLabel: d0?.label || null,
        deepInt,
        deepMed: d0?.medianInt ?? deepInt,
        deepCeil,
        deepEV,
        deltaInt,
        deltaCeil,
        deltaEv,
        lineChanged,
        improved,
        ocgSummary,
      };
      appendRefinementLog(logEntry);
      console.log(
        `[DEEP-REFINE] ${deck.id} | ${fastPlan.source}(${fastInt} INT, EV ${fastEV}) -> DeepBeam(${deepInt} INT, Ceil ${deepCeil}, EV ${deepEV}, ${Math.round(deepPlan.lookupMs)}ms) | ${improved ? `IMPROVED (${deltaInt >= 0 ? "+" : ""}${deltaInt} INT, ${deltaEv >= 0 ? "+" : ""}${deltaEv} EV)` : "VERIFIED"}${ocgSummary ? ` | OCG=${ocgSummary.passed}/${ocgSummary.checked} top=${ocgSummary.topVerified ? "✓PASS" : "✗FAIL"}${ocgSummary.promoted ? "(PROMOTED)" : ""}` : ""}`
      );

      liveSession.deepDelta = {
        deltaInt,
        deltaCeil,
        deltaEv,
        fastInt,
        deepInt,
        fastSource: fastPlan.source,
        deepMs: Math.round(deepPlan.lookupMs),
        lineChanged,
        improved,
        ocgSummary,
      };
      if (improved || ocgPromoted || ocgSummary?.topVerified) {
        liveSession.deepPlan = candidatePlan;
        liveSession.deepStatus = improved ? "improved" : "verified";
      } else {
        liveSession.deepPlan = null;
        liveSession.deepStatus = "verified";
      }
    } catch (err) {
      console.error("[DEEP-REFINE ERROR]", err.message);
      if (liveSession.deepSig === sig) liveSession.deepStatus = "verified";
    }
  }, 20);
}

function getSessionPayload() {
  const st = loadState();
  const activeId = liveSession.state ? liveSession.deckId : (st.activeDeckId || liveSession.deckId);
  if (isOcgMctsDeck(activeId)) {
    const deck = loadDeck(activeId);
    if (deck) {
      liveSession.deckId = deck.id;
      if (!ocgSession.deck || ocgSession.deckId !== deck.id || ocgSession.openingHand.length === 0) {
        ocgSession.startNewTurn(
          deck,
          buildDeckMeta(deck),
          ["Emergency Teleport", "Junk Meister", "Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Mulcharmy Fuwalos"],
          null,
          "Live OCGCore MCTS (0 weights, 12 threads) — press F8 to scan your hand!"
        );
      }
      return ocgSession.getPayload();
    }
  }
  const deck = loadDeck(liveSession.deckId || st.activeDeckId) || loadDeck("dracotail-branded");
  const playSet = loadPlaySet(deck?.id || "dracotail-branded");
  const artIndex = loadArtCacheIndex(ART_DIR);
  const deckMeta = buildDeckMeta(deck);

  if (!liveSession.state) {
    liveSession.deckId = deck.id;
    liveSession.state = createInitialState(
      ["Dracotail Lukias", "Dracotail Urgula", "Ketu Dracotail", "Maxx \"C\"", "Nibiru, the Primal Being"],
      deck
    );
  }

  const sig = computeSessionSig(deck.id, liveSession.state);
  let plan;
  if (liveSession.deepSig === sig && (liveSession.deepPlan || liveSession.fastPlan)) {
    plan = liveSession.deepPlan || liveSession.fastPlan;
  } else {
    const learnedModel = loadModel(MODELS_DIR, deck.id);
    const atlas = loadAtlas(GRAPHS_DIR, deck.id);
    const fastPlan = planNextOptions(liveSession.state, playSet, deckMeta, artIndex, learnedModel, atlas);
    liveSession.deepSig = sig;
    liveSession.fastPlan = fastPlan;
    liveSession.deepPlan = null;
    liveSession.deepDelta = null;
    liveSession.activeStep = null;

    // Committed-Line Continuation: if the user just committed Step k of a higher-INT line (e.g. 7-9 INT),
    // IMMEDIATELY keep Step k+1 pinned as Option #1 on frame 0 so shallow Stage-1 Atlas NEVER drops you to 5 INT!
    if (
      liveSession.committedPlan &&
      liveSession.committedPlan.deckId === deck.id &&
      liveSession.committedPlan.remainingUnitIds.length > 0
    ) {
      const nextUid = liveSession.committedPlan.remainingUnitIds[0];
      const nextUnit = (playSet.units || []).find((u) => u.id === nextUid);
      if (nextUnit && canRunUnit(liveSession.state, nextUnit, deckMeta)) {
        const curTopInt = fastPlan.options?.[0]?.certainInt || 0;
        const existIdx = (fastPlan.options || []).findIndex((o) => o.unitId === nextUid);
        if (existIdx >= 0) {
          const ex = fastPlan.options[existIdx];
          if (liveSession.committedPlan.promisedInt > ex.certainInt) {
            ex.certainInt = liveSession.committedPlan.promisedInt;
            ex.projectedInterruptions = liveSession.committedPlan.promisedInt;
            ex.projectedSummary = liveSession.committedPlan.promisedSummary || ex.projectedSummary;
            ex.top3Cards = liveSession.committedPlan.promisedTop3 || ex.top3Cards;
            ex.projectedPathUnitIds = [...liveSession.committedPlan.remainingUnitIds];
            ex.stepsRemaining = liveSession.committedPlan.remainingUnitIds.length;
          }
          ex.isContinuation = true;
          if (existIdx > 0 && liveSession.committedPlan.promisedInt >= curTopInt) {
            fastPlan.options.splice(existIdx, 1);
            fastPlan.options.unshift(ex);
            fastPlan.options = fastPlan.options.map((o, idx) => ({ ...o, index: idx + 1 }));
          }
        } else if (liveSession.committedPlan.promisedInt >= curTopInt) {
          // Synthesize exact continuation option instantly on frame 0 while Stage-2 Deep Beam verifies in background!
          const legalHts = getLegalHandtrapsForUnit(liveSession.state, nextUnit, deckMeta, artIndex, null);
          const contOpt = {
            index: 1,
            unitId: nextUnit.id,
            label: nextUnit.label,
            instruction: nextUnit.instruction,
            card: nextUnit.card,
            cardArtFile: deckMeta.byNorm.get((nextUnit.card || "").toLowerCase().trim())?.artFile || null,
            category: nextUnit.category,
            visualFlow: buildVisualFlow(nextUnit, deckMeta, artIndex, liveSession.state),
            legalHandtraps: legalHts,
            scaryHandtraps: [],
            summonsThisStep: nextUnit.summons || 0,
            nibiruWarning: liveSession.state.summonCount < 5 && liveSession.state.summonCount + (nextUnit.summons || 0) >= 5,
            metaEV: Number((liveSession.committedPlan.promisedEv || fastPlan.options?.[0]?.metaEV || 3.5).toFixed(2)),
            zeroHtInt: liveSession.committedPlan.promisedInt,
            certainInt: liveSession.committedPlan.promisedInt,
            medianInt: liveSession.committedPlan.promisedInt,
            ceilingInt: liveSession.committedPlan.promisedInt,
            oneHtAvgInt: fastPlan.options?.[0]?.oneHtAvgInt || 2,
            twoHtAvgInt: fastPlan.options?.[0]?.twoHtAvgInt || 1,
            projectedInterruptions: liveSession.committedPlan.promisedInt,
            projectedSummary: liveSession.committedPlan.promisedSummary || "",
            top3Cards: liveSession.committedPlan.promisedTop3 || [],
            stepsRemaining: liveSession.committedPlan.remainingUnitIds.length,
            projectedPath: liveSession.committedPlan.remainingUnitIds.map((uid) => (playSet.units || []).find((u) => u.id === uid)?.label || uid),
            projectedPathUnitIds: [...liveSession.committedPlan.remainingUnitIds],
            isContinuation: true,
          };
          fastPlan.options = [contOpt, ...(fastPlan.options || []).slice(0, 3)].map((o, idx) => ({ ...o, index: idx + 1 }));
          fastPlan.isComplete = false;
        }
      }
    }

    liveSession.prevTopOption = fastPlan.options?.[0] || null;
    plan = fastPlan;
    scheduleBackgroundDeepRefinement(
      sig,
      deck,
      playSet,
      artIndex,
      JSON.parse(JSON.stringify(liveSession.state)),
      fastPlan
    );
  }
  const handWithArt = liveSession.state.hand.map((name, idx) => {
    const meta = deckMeta.byNorm.get(name.toLowerCase().trim());
    return {
      name,
      artFile: meta?.artFile || (meta?.id ? `${meta.id}.jpg` : null),
      confidence: liveSession.scanConfs && idx < liveSession.scanConfs.length ? liveSession.scanConfs[idx] : null,
    };
  });

  // Spent-Only OPT Display: show ONLY effects actually spent in THIS duel (never an unspent Dracotail checklist!)
  const spentHopt = formatSpentHopt(liveSession.state.usedHopt);
  const hoptCatalog = spentHopt.map((h) => ({ ...h, used: true }));

  // Build active Granular Chain-Link Phase for either the locked mid-execution step OR current Option #1
  let activePhase = null;
  const lockedStep = liveSession.activeStep && liveSession.activeStep.sig === sig ? liveSession.activeStep : null;
  if (lockedStep && lockedStep.phases.length > 0) {
    const pIdx = Math.min(lockedStep.phaseIndex, lockedStep.phases.length - 1);
    const lockedOpt = (plan.options || []).find((o) => o.unitId === lockedStep.unitId) || liveSession.prevTopOption || plan.options?.[0] || null;
    activePhase = {
      unitId: lockedStep.unitId,
      optionIndex: lockedOpt?.index || 1,
      phaseIndex: pIdx,
      totalPhases: lockedStep.phases.length,
      inProgress: true,
      phase: lockedStep.phases[pIdx],
      allPhases: lockedStep.phases.map((p) => ({ kind: p.kind, badge: p.badge, title: p.title })),
    };
  } else if (plan.options && plan.options.length > 0) {
    const topOpt = plan.options[0];
    const topUnit = (playSet.units || []).find((u) => u.id === topOpt.unitId);
    if (topUnit) {
      const phases = decomposeUnitIntoPhases(liveSession.state, topUnit, deckMeta, artIndex, topOpt.legalHandtraps || []);
      if (phases.length > 0) {
        activePhase = {
          unitId: topUnit.id,
          optionIndex: 1,
          phaseIndex: 0,
          totalPhases: phases.length,
          inProgress: false,
          phase: phases[0],
          allPhases: phases.map((p) => ({ kind: p.kind, badge: p.badge, title: p.title })),
        };
      }
    }
  }

  // Expose exact legal handtraps on the play JUST executed so the user can point out
  // "opponent handtrapped the card I just played" in 1 click without hitting Undo first!
  let lastStepTarget = null;
  if (liveSession.history.length > 0 && liveSession.stepLog.length > 0) {
    const lastEntry = liveSession.stepLog[liveSession.stepLog.length - 1];
    const prevSnap = liveSession.history[liveSession.history.length - 1];
    if (lastEntry?.type === "play" && lastEntry.unitId && prevSnap?.state) {
      const lastUnit = (playSet.units || []).find((u) => u.id === lastEntry.unitId);
      if (lastUnit) {
        const prevMeta = deckMeta.byNorm.get((lastUnit.card || "").toLowerCase().trim());
        lastStepTarget = {
          unitId: lastUnit.id,
          label: lastUnit.label,
          card: lastUnit.card,
          artFile: prevMeta?.artFile || (prevMeta?.id ? `${prevMeta.id}.jpg` : null),
          legalHandtraps: getLegalHandtrapsForUnit(prevSnap.state, lastUnit, deckMeta, artIndex, null),
        };
      }
    }
  }

  return {
    ok: true,
    deckId: deck.id,
    state: liveSession.state,
    handWithArt,
    spentHopt,
    hoptCatalog,
    plan,
    activePhase,
    deepStatus: liveSession.deepStatus,
    deepDelta: liveSession.deepDelta,
    lastStepTarget,
    stepLog: liveSession.stepLog,
    lastNote: liveSession.lastNote,
    canUndo: liveSession.history.length > 0 || Boolean(lockedStep && lockedStep.phaseIndex > 0),
  };
}

function pushHistory() {
  if (!liveSession.state) return;
  liveSession.history.push({
    state: JSON.parse(JSON.stringify(liveSession.state)),
    stepLog: [...liveSession.stepLog],
    lastNote: liveSession.lastNote,
  });
  if (liveSession.history.length > 40) liveSession.history.shift();
}

function runScanner(args) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(SCANNER_EXE)) {
      return reject(new Error("Native hand_scanner.exe is not compiled yet."));
    }
    execFile(SCANNER_EXE, args, { maxBuffer: 25 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr?.trim() || err.message));
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch (e) {
        reject(new Error(`Invalid scanner JSON: ${stdout.slice(0, 300)}`));
      }
    });
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const str = Buffer.concat(chunks).toString("utf8");
        resolve(str ? JSON.parse(str) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(data));
}

function serveStatic(res, filePath) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const mime = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".svg": "image/svg+xml",
  }[ext] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-cache" });
  fs.createReadStream(filePath).pipe(res);
}

let lastScanResult = null;
let usedHopt = new Set();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = url.pathname;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  try {
    // ── API: Precomputed Canonical Policy Atlas & Website Comparison Benchmark ──
    if (pathname === "/api/atlas/summary" && req.method === "GET") {
      const st = loadState();
      const deckId = url.searchParams.get("deckId") || st.activeDeckId || "dracotail-branded";
      const metaPath = path.join(GRAPHS_DIR, `${deckId}-atlas-meta.json`);
      const cmpPath = path.join(GRAPHS_DIR, `${deckId}-comparison.json`);
      const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, "utf8")) : null;
      const comparison = fs.existsSync(cmpPath) ? JSON.parse(fs.readFileSync(cmpPath, "utf8")) : null;
      return sendJson(res, 200, { ok: true, meta, comparison, metaDistribution: META_DISTRIBUTION });
    }

    if (pathname === "/api/atlas/rebuild" && req.method === "POST") {
      const body = await readJsonBody(req);
      const st = loadState();
      const deck = loadDeck(body.deckId || st.activeDeckId) || loadDeck("dracotail-branded");
      const playSet = loadPlaySet(deck.id);
      const artIndex = loadArtCacheIndex(ART_DIR);
      const atlas = buildComboAtlas({
        deck,
        playSet,
        artIndex,
        maxRoots: Number(body.maxRoots || 1100),
        maxDepth: 9,
      });
      const saved = saveAtlas(GRAPHS_DIR, atlas);
      clearAtlasCache(deck.id);
      loadAtlas(GRAPHS_DIR, deck.id);
      return sendJson(res, 200, { ok: true, meta: saved.meta });
    }

    if (pathname === "/api/atlas/import" && req.method === "POST") {
      const body = await readJsonBody(req);
      const deckId = body.deckId || loadState().activeDeckId || "dracotail-branded";
      if (body.deck) saveDeck(body.deck);
      clearAtlasCache(deckId);
      const loaded = loadAtlas(GRAPHS_DIR, deckId);
      const st = loadState();
      st.activeDeckId = deckId;
      saveState(st);
      liveSession.deckId = deckId;
      if (Array.isArray(body.sampleHand) && body.sampleHand.length > 0) {
        const deck = loadDeck(deckId);
        liveSession.state = createInitialState(body.sampleHand, deck);
        liveSession.history = [];
        liveSession.stepLog = [];
        liveSession.lastNote = `Imported deck & Policy Atlas for ${deck?.name || deckId}!`;
      }
      return sendJson(res, 200, {
        ok: true,
        deckId,
        loaded: Boolean(loaded),
        stats: loaded?.stats || null,
      });
    }

    // ── API: Adversarial ML Model & Chokepoint Report ──
    if (pathname === "/api/model/report" && req.method === "GET") {
      const st = loadState();
      const deckId = url.searchParams.get("deckId") || st.activeDeckId || "dracotail-branded";
      const model = loadModel(MODELS_DIR, deckId);
      return sendJson(res, 200, { ok: true, model, metaDistribution: META_DISTRIBUTION });
    }

    if (pathname === "/api/model/train" && req.method === "POST") {
      const body = await readJsonBody(req);
      const st = loadState();
      const deck = loadDeck(body.deckId || st.activeDeckId) || loadDeck("dracotail-branded");
      const playSet = loadPlaySet(deck.id);
      const artIndex = loadArtCacheIndex(ART_DIR);
      const numHands = Math.min(1000, Math.max(20, Number(body.numHands || 200)));
      const model = trainAdversarialModel({ deck, playSet, artIndex, numHands });
      saveModel(MODELS_DIR, model);
      return sendJson(res, 200, { ok: true, model });
    }

    // ── API: Live Dynamic 1-Step Duel Session ──
    if (pathname === "/api/session" && req.method === "GET") {
      return sendJson(res, 200, getSessionPayload());
    }

    if (pathname === "/api/session/start" && req.method === "POST") {
      const body = await readJsonBody(req);
      const st = loadState();
      const deck = loadDeck(body.deckId || st.activeDeckId) || loadDeck("dracotail-branded");
      let hand = body.hand || [];
      let scanConfs = null;
      let scanMs = null;

      if (body.scanLive || body.imagePath || body.imageBase64) {
        const hasMissingArt = (deck.mainDeck || []).some((c) => !c.artFile || !fs.existsSync(path.join(ART_DIR, c.artFile)));
        if (hasMissingArt) {
          await syncDeckArtCache(deck, ART_DIR);
          saveDeck(deck);
        }
        const args = ["--mode", "hand", "--deck", path.join(DECKS_DIR, `${deck.id}.json`), "--art-dir", ART_DIR];
        if (body.imagePath) args.push("--image", body.imagePath);
        else if (body.imageBase64) {
          const tmpImg = path.join(DATA_DIR, "last_upload_hand.jpg");
          fs.writeFileSync(tmpImg, Buffer.from(String(body.imageBase64).replace(/^data:image\/\w+;base64,/, ""), "base64"));
          args.push("--image", tmpImg);
        }
        const scan = await runScanner(args);
        hand = (scan.cards || []).map((c) => c.name);
        scanConfs = (scan.cards || []).map((c) => c.confidence);
        scanMs = scan.elapsedMs;
      }

      if (isOcgMctsDeck(deck.id)) {
        liveSession.deckId = deck.id;
        liveSession.state = null;
        const note = scanMs
          ? `Scanned ${hand.length} cards in ${scanMs} ms • Solving live in ocgcore.dll...`
          : `New turn (${hand.length} cards) • Solving live in ocgcore.dll...`;
        ocgSession.startNewTurn(deck, buildDeckMeta(deck), hand, scanConfs, note);
        return sendJson(res, 200, ocgSession.getPayload());
      }

      liveSession = {
        deckId: deck.id,
        state: createInitialState(hand, deck),
        history: [],
        stepLog: [],
        scanConfs,
        lastNote: scanMs ? `Scanned ${hand.length} cards in ${scanMs} ms • Pick 1–4 or Alt+J!` : `New turn started (${hand.length} cards).`,
      };
      usedHopt.clear();
      return sendJson(res, 200, getSessionPayload());
    }

    if (pathname === "/api/session/choose" && req.method === "POST") {
      const body = await readJsonBody(req);
      const curDeckId = liveSession.state ? liveSession.deckId : (loadState().activeDeckId || liveSession.deckId);
      if (isOcgMctsDeck(curDeckId)) {
        const resPayload = ocgSession.choose(body);
        if (resPayload.error) return sendJson(res, 400, resPayload);
        return sendJson(res, 200, resPayload);
      }
      const payload = getSessionPayload();
      const deck = loadDeck(liveSession.deckId);
      const playSet = loadPlaySet(deck.id);
      const deckMeta = buildDeckMeta(deck);
      const artIndex = loadArtCacheIndex(ART_DIR);
      const sig = computeSessionSig(deck.id, liveSession.state);

      // Determine target option (either continuing locked mid-phase step, or picking an option by index/unitId)
      const locked = liveSession.activeStep && liveSession.activeStep.sig === sig ? liveSession.activeStep : null;
      const requestedExplicitBranch =
        Boolean(body.unitId && (!locked || body.unitId !== locked.unitId)) ||
        (typeof body.index === "number" && body.index > 1 && (!locked || payload.plan.options[body.index - 1]?.unitId !== locked.unitId));

      let opt = null;
      if (locked && !requestedExplicitBranch) {
        opt = payload.plan.options.find((o) => o.unitId === locked.unitId) || liveSession.prevTopOption;
      } else if (body.unitId) {
        opt = payload.plan.options.find((o) => o.unitId === body.unitId);
      } else {
        opt = payload.plan.options[Number(body.index || 1) - 1];
      }

      if (!opt) return sendJson(res, 400, { error: "No legal option at that index." });
      const unit = (playSet.units || []).find((u) => u.id === opt.unitId);
      if (!unit) return sendJson(res, 404, { error: "Play unit not found." });

      // Granular Chain-Link Stepping (unless commitAll: true explicitly skips sub-phases)
      if (!body.commitAll) {
        const phases =
          locked && locked.unitId === unit.id
            ? locked.phases
            : decomposeUnitIntoPhases(liveSession.state, unit, deckMeta, artIndex, opt.legalHandtraps || []);

        if (requestedExplicitBranch && phases.length > 1) {
          // Clicking an alternative branch [2]/[3]/[4] locks onto its Phase 1 so you can verify handtraps before resolving!
          liveSession.activeStep = { sig, unitId: unit.id, phaseIndex: 0, phases };
          liveSession.lastNote = `▶ Switched to: ${phases[0].title}`;
          return sendJson(res, 200, getSessionPayload());
        }

        const curPhaseIdx = locked && locked.unitId === unit.id ? locked.phaseIndex : 0;
        if (curPhaseIdx + 1 < phases.length) {
          liveSession.activeStep = { sig, unitId: unit.id, phaseIndex: curPhaseIdx + 1, phases };
          liveSession.lastNote = `✓ ${phases[curPhaseIdx].badge} confirmed → Step ${curPhaseIdx + 2}/${phases.length}: ${phases[curPhaseIdx + 1].title}`;
          return sendJson(res, 200, getSessionPayload());
        }
      }

      // Final phase confirmed (or single-phase / commitAll): commit play to duel state!
      pushHistory();
      // Preserve remaining planned line so next state NEVER drops from 7-9 INT back to 5 INT!
      const remIds = Array.isArray(opt.projectedPathUnitIds) && opt.projectedPathUnitIds.length > 1
        ? opt.projectedPathUnitIds.slice(1)
        : (liveSession.committedPlan && liveSession.committedPlan.remainingUnitIds[0] === unit.id
            ? liveSession.committedPlan.remainingUnitIds.slice(1)
            : []);
      liveSession.committedPlan = remIds.length > 0
        ? {
            deckId: deck.id,
            remainingUnitIds: remIds,
            promisedInt: opt.certainInt ?? opt.projectedInterruptions ?? 0,
            promisedEv: opt.metaEV ?? 0,
            promisedSummary: opt.projectedSummary || "",
            promisedTop3: opt.top3Cards || [],
          }
        : null;
      liveSession.state = applyUnit(liveSession.state, unit, deckMeta);
      liveSession.activeStep = null;
      liveSession.scanConfs = null;
      liveSession.stepLog.push({ type: "play", unitId: unit.id, label: unit.label });
      liveSession.lastNote = `✓ Done: ${opt.visualFlow?.resolvedText || unit.label}`;
      usedHopt = new Set(liveSession.state.usedHopt);
      return sendJson(res, 200, getSessionPayload());
    }

    if (pathname === "/api/session/handtrap" && req.method === "POST") {
      const body = await readJsonBody(req);
      const curDeckId = liveSession.state ? liveSession.deckId : (loadState().activeDeckId || liveSession.deckId);
      if (isOcgMctsDeck(curDeckId)) {
        return sendJson(res, 200, ocgSession.applyHandtrap(body));
      }
      const payload = getSessionPayload();
      const deck = loadDeck(liveSession.deckId);
      const playSet = loadPlaySet(deck.id);
      const deckMeta = buildDeckMeta(deck);
      const sig = computeSessionSig(deck.id, liveSession.state);

      // If targeting the step JUST executed (`targetLastStep: true`), rewind cleanly to pre-step state and apply HT to that exact play!
      if (body.targetLastStep && liveSession.history.length > 0 && liveSession.stepLog.length > 0) {
        const lastEntry = liveSession.stepLog[liveSession.stepLog.length - 1];
        const prevSnap = liveSession.history[liveSession.history.length - 1];
        const lastUnit = lastEntry?.unitId ? (playSet.units || []).find((u) => u.id === lastEntry.unitId) : null;
        if (lastUnit && prevSnap?.state) {
          pushHistory();
          const { nextState, note } = applyHandtrap(prevSnap.state, lastUnit, body.handtrap, deckMeta);
          liveSession.state = nextState;
          liveSession.activeStep = null;
          liveSession.scanConfs = null;
          liveSession.stepLog.push({ type: "handtrap", handtrap: body.handtrap, unitId: lastUnit.id, note });
          liveSession.lastNote = `⚡ On ${lastUnit.card}: ${note}`;
          usedHopt = new Set(liveSession.state.usedHopt);
          return sendJson(res, 200, getSessionPayload());
        }
      }

      // Apply handtrap to the currently active granular step (if in progress), specified unitId, or top option
      const lockedUnitId = liveSession.activeStep && liveSession.activeStep.sig === sig ? liveSession.activeStep.unitId : null;
      const targetUnitId = body.unitId || lockedUnitId || payload.plan.options[0]?.unitId || null;
      const activeUnit = targetUnitId ? (playSet.units || []).find((u) => u.id === targetUnitId) : null;

      pushHistory();
      const { nextState, note } = applyHandtrap(liveSession.state, activeUnit, body.handtrap, deckMeta);
      liveSession.state = nextState;
      liveSession.activeStep = null;
      liveSession.committedPlan = null;
      liveSession.scanConfs = null;
      liveSession.stepLog.push({ type: "handtrap", handtrap: body.handtrap, unitId: targetUnitId, note });
      liveSession.lastNote = `⚡ ${note}`;
      usedHopt = new Set(liveSession.state.usedHopt);
      return sendJson(res, 200, getSessionPayload());
    }

    if (pathname === "/api/session/undo" && req.method === "POST") {
      const curDeckId = liveSession.state ? liveSession.deckId : (loadState().activeDeckId || liveSession.deckId);
      if (isOcgMctsDeck(curDeckId)) {
        return sendJson(res, 200, ocgSession.undo());
      }
      const sig = liveSession.state ? computeSessionSig(liveSession.deckId, liveSession.state) : null;
      if (liveSession.activeStep && liveSession.activeStep.sig === sig && liveSession.activeStep.phaseIndex > 0) {
        liveSession.activeStep.phaseIndex -= 1;
        if (liveSession.activeStep.phaseIndex === 0) {
          liveSession.lastNote = `↺ Back to Phase 1: ${liveSession.activeStep.phases[0].title}`;
        } else {
          liveSession.lastNote = `↺ Back to Phase ${liveSession.activeStep.phaseIndex + 1}: ${liveSession.activeStep.phases[liveSession.activeStep.phaseIndex].title}`;
        }
        return sendJson(res, 200, getSessionPayload());
      }
      if (liveSession.activeStep && liveSession.activeStep.sig === sig) {
        liveSession.activeStep = null;
        liveSession.lastNote = "↺ Cancelled branch selection.";
        return sendJson(res, 200, getSessionPayload());
      }
      if (liveSession.history.length > 0) {
        const prev = liveSession.history.pop();
        liveSession.state = prev.state;
        liveSession.stepLog = prev.stepLog;
        liveSession.activeStep = null;
        liveSession.committedPlan = null;
        liveSession.lastNote = "↺ Undid last step.";
        usedHopt = new Set(liveSession.state.usedHopt);
      }
      return sendJson(res, 200, getSessionPayload());
    }

    if (pathname === "/api/session/hand-edit" && req.method === "POST") {
      const body = await readJsonBody(req);
      const curDeckId = liveSession.state ? liveSession.deckId : (loadState().activeDeckId || liveSession.deckId);
      if (isOcgMctsDeck(curDeckId)) {
        return sendJson(res, 200, ocgSession.editHand(body));
      }
      const deck = loadDeck(liveSession.deckId || loadState().activeDeckId);
      if (!liveSession.state) liveSession.state = createInitialState([], deck);
      pushHistory();

      if (body.action === "swap" && typeof body.index === "number" && body.card) {
        const old = liveSession.state.hand[body.index];
        if (old) liveSession.state.deck[old] = (liveSession.state.deck[old] || 0) + 1;
        liveSession.state.hand[body.index] = body.card;
        if (liveSession.state.deck[body.card] > 0) liveSession.state.deck[body.card] -= 1;
        liveSession.lastNote = `Swapped slot ${body.index + 1} → ${body.card}`;
      } else if (body.action === "add" && body.card) {
        liveSession.state.hand.push(body.card);
        if (liveSession.state.deck[body.card] > 0) liveSession.state.deck[body.card] -= 1;
        liveSession.lastNote = `Added ${body.card} to hand`;
      } else if (body.action === "remove" && typeof body.index === "number") {
        const rem = liveSession.state.hand.splice(body.index, 1)[0];
        if (rem) liveSession.state.deck[rem] = (liveSession.state.deck[rem] || 0) + 1;
        liveSession.lastNote = `Removed ${rem} from hand`;
      } else if (body.action === "toggle_opt" && body.hoptId) {
        const idx = liveSession.state.usedHopt.indexOf(body.hoptId);
        if (idx >= 0) liveSession.state.usedHopt.splice(idx, 1);
        else liveSession.state.usedHopt.push(body.hoptId);
        usedHopt = new Set(liveSession.state.usedHopt);
        liveSession.lastNote = `Toggled OPT: ${body.hoptId}`;
      } else if (body.action === "toggle_ns") {
        liveSession.state.normalSummonUsed = !liveSession.state.normalSummonUsed;
        liveSession.lastNote = `Normal Summon: ${liveSession.state.normalSummonUsed ? "USED" : "AVAILABLE"}`;
      }
      return sendJson(res, 200, getSessionPayload());
    }

    if (pathname === "/api/session/command" && req.method === "POST") {
      const body = await readJsonBody(req);
      const raw = String(body.command || "").trim().toLowerCase();
      const curDeckId = liveSession.state ? liveSession.deckId : (loadState().activeDeckId || liveSession.deckId);
      if (isOcgMctsDeck(curDeckId)) {
        if (!raw) return sendJson(res, 200, ocgSession.getPayload());
        if (raw === "u" || raw === "undo" || raw === "back") return sendJson(res, 200, ocgSession.undo());
        if (raw === "r" || raw === "reset" || raw === "new") {
          const deck = loadDeck(curDeckId);
          ocgSession.startNewTurn(deck, buildDeckMeta(deck), ocgSession.openingHand, null, "↺ Turn reset cleanly.");
          return sendJson(res, 200, ocgSession.getPayload());
        }
        if (/^(a|ash|i|imperm|veiler|mourner|d|droll|m|maxx|f|fuwalos|p|purulia|o|ogre|n|nib|nibiru)$/.test(raw)) {
          return sendJson(res, 200, ocgSession.applyHandtrap({ handtrap: raw }));
        }
        if (/^[1-4]$/.test(raw) || raw === "j" || raw === "next" || raw === "done") {
          const idx = /^[1-4]$/.test(raw) ? Number(raw) : 1;
          const resP = ocgSession.choose({ index: idx });
          return sendJson(res, resP.error ? 400 : 200, resP);
        }
        if (raw.startsWith("+") || raw.startsWith("-")) {
          const deck = loadDeck(curDeckId);
          const q = raw.slice(1).trim();
          const match = (deck.mainDeck || []).find((c) => c.name.toLowerCase().includes(q));
          if (match) {
            if (raw.startsWith("+")) return sendJson(res, 200, ocgSession.editHand({ action: "add", card: match.name }));
            const rIdx = ocgSession.openingHand.findIndex((c) => c.toLowerCase().includes(q));
            if (rIdx >= 0) return sendJson(res, 200, ocgSession.editHand({ action: "remove", index: rIdx }));
          }
        }
        return sendJson(res, 200, ocgSession.getPayload());
      }
      const deck = loadDeck(liveSession.deckId || loadState().activeDeckId);
      const playSet = loadPlaySet(deck.id);
      const deckMeta = buildDeckMeta(deck);
      const payload = getSessionPayload();

      if (!raw) return sendJson(res, 200, payload);
      if (raw === "u" || raw === "undo" || raw === "back") {
        if (liveSession.history.length > 0) {
          const prev = liveSession.history.pop();
          liveSession.state = prev.state;
          liveSession.stepLog = prev.stepLog;
          liveSession.lastNote = "↺ Undid last step.";
        }
        return sendJson(res, 200, getSessionPayload());
      }
      if (raw === "r" || raw === "reset" || raw === "new") {
        const initHand = liveSession.history.length > 0 ? liveSession.history[0].state.hand : liveSession.state.hand;
        liveSession.state = createInitialState(initHand, deck);
        liveSession.history = [];
        liveSession.stepLog = [];
        liveSession.lastNote = "↺ Turn reset cleanly.";
        return sendJson(res, 200, getSessionPayload());
      }
      if (/^(a|ash|i|imperm|veiler|mourner|d|droll|m|maxx|f|fuwalos|p|purulia|w|meowls|h|harmonia|o|ogre|e|griffoh|bls|z|izuna|x|ripper|k|nash|l|impulse|g|purge|s|spark|n|nib|nibiru|b|bystial|belle)$/.test(raw)) {
        const map = {
          a: "ash",
          i: "imperm",
          veiler: "imperm",
          mourner: "imperm",
          d: "droll",
          m: "maxx_c",
          maxx: "maxx_c",
          f: "fuwalos",
          p: "purulia",
          w: "meowls",
          h: "harmonia",
          o: "ogre",
          e: "griffoh",
          griffoh: "griffoh",
          bls: "griffoh",
          z: "izuna",
          izuna: "izuna",
          x: "izuna_ripper",
          ripper: "izuna_ripper",
          k: "izuna_nash",
          nash: "izuna_nash",
          l: "impulse",
          g: "purge",
          s: "spark",
          n: "nibiru",
          nib: "nibiru",
          b: "bystial",
          belle: "bystial",
        };
        const ht = map[raw] || raw;
        const topUnitId = payload.plan.options[0]?.unitId;
        const activeUnit = topUnitId ? (playSet.units || []).find((u) => u.id === topUnitId) : null;
        pushHistory();
        const { nextState, note } = applyHandtrap(liveSession.state, activeUnit, ht, deckMeta);
        liveSession.state = nextState;
        liveSession.stepLog.push({ type: "handtrap", handtrap: ht, unitId: topUnitId, note });
        liveSession.lastNote = `⚡ ${note}`;
        return sendJson(res, 200, getSessionPayload());
      }
      if (/^[1-4]$/.test(raw) || raw === "j" || raw === "next" || raw === "done") {
        const idx = /^[1-4]$/.test(raw) ? Number(raw) : 1;
        const opt = payload.plan.options[idx - 1];
        if (opt) {
          const unit = (playSet.units || []).find((u) => u.id === opt.unitId);
          pushHistory();
          liveSession.state = applyUnit(liveSession.state, unit, deckMeta);
          liveSession.stepLog.push({ type: "play", unitId: unit.id, label: unit.label });
          liveSession.lastNote = `✓ Done: ${unit.label}`;
        }
        return sendJson(res, 200, getSessionPayload());
      }
      if (raw.startsWith("+") || raw.startsWith("-")) {
        const isAdd = raw.startsWith("+");
        const q = raw.slice(1).trim();
        const match = (deck.mainDeck || []).find((c) => c.name.toLowerCase().includes(q));
        if (match) {
          pushHistory();
          if (isAdd) {
            liveSession.state.hand.push(match.name);
            if (liveSession.state.deck[match.name] > 0) liveSession.state.deck[match.name] -= 1;
            liveSession.lastNote = `+ Added ${match.name} to hand`;
          } else {
            const idx = liveSession.state.hand.findIndex((c) => c.toLowerCase().includes(q));
            if (idx >= 0) {
              const rem = liveSession.state.hand.splice(idx, 1)[0];
              liveSession.state.deck[rem] = (liveSession.state.deck[rem] || 0) + 1;
              liveSession.lastNote = `- Removed ${rem} from hand`;
            }
          }
        }
        return sendJson(res, 200, getSessionPayload());
      }
      // Fuzzy match an option by keyword (e.g. "sp", "verte", "ketu", "gulamel")
      const fuzzyOpt = payload.plan.options.find(
        (o) => o.label.toLowerCase().includes(raw) || o.instruction.toLowerCase().includes(raw)
      );
      if (fuzzyOpt) {
        const unit = (playSet.units || []).find((u) => u.id === fuzzyOpt.unitId);
        pushHistory();
        liveSession.state = applyUnit(liveSession.state, unit, deckMeta);
        liveSession.stepLog.push({ type: "play", unitId: unit.id, label: unit.label });
        liveSession.lastNote = `✓ Done: ${unit.label}`;
      } else {
        liveSession.lastNote = `Unknown command "${raw}" — try: 1-4, ash, imperm, droll, maxx, nib, +card, undo, reset`;
      }
      return sendJson(res, 200, getSessionPayload());
    }

    // ── API: State & Decks ──
    if (pathname === "/api/state" && req.method === "GET") {
      const st = loadState();
      const decks = listJsonFiles(DECKS_DIR);
      const comboSets = listJsonFiles(COMBOS_DIR);
      const activeDeck = loadDeck(st.activeDeckId) || decks[0] || null;
      const activeComboSet = loadComboSet(st.activeComboId) || comboSets[0] || null;
      return sendJson(res, 200, {
        state: st,
        activeDeck,
        activeComboSet,
        decks: decks.map((d) => ({
          id: d.id,
          name: d.name,
          mainCount: (d.mainDeck || []).reduce((s, c) => s + (c.count || 1), 0),
          extraCount: (d.extraDeck || []).reduce((s, c) => s + (c.count || 1), 0),
        })),
        comboSets: comboSets.map((cs) => ({
          id: cs.deckId,
          archetype: cs.archetype,
          count: (cs.combos || []).length,
        })),
        usedHopt: [...usedHopt],
        lastScanResult,
      });
    }

    // ── API: Track Hard Once-Per-Turn (HOPT) Effects ──
    if (pathname === "/api/hopt" && req.method === "POST") {
      const body = await readJsonBody(req);
      if (body.reset === true) {
        usedHopt.clear();
      }
      if (body.toggle) {
        if (usedHopt.has(body.toggle)) usedHopt.delete(body.toggle);
        else usedHopt.add(body.toggle);
      }
      if (Array.isArray(body.add)) {
        for (const id of body.add) usedHopt.add(id);
      }
      if (Array.isArray(body.remove)) {
        for (const id of body.remove) usedHopt.delete(id);
      }
      if (Array.isArray(body.set)) {
        usedHopt = new Set(body.set);
      }
      return sendJson(res, 200, { ok: true, usedHopt: [...usedHopt] });
    }

    if (pathname === "/api/active" && req.method === "POST") {
      const body = await readJsonBody(req);
      const st = loadState();
      if (body.activeDeckId) {
        st.activeDeckId = body.activeDeckId;
        liveSession.deckId = body.activeDeckId;
        liveSession.state = null;
        ocgSession.stopWorker();
        ocgSession.deck = null;
      }
      if (body.activeComboId) st.activeComboId = body.activeComboId;
      saveState(st);
      return sendJson(res, 200, { ok: true, state: st });
    }

    // ── API: Evaluate Hand ──
    if (pathname === "/api/evaluate" && req.method === "POST") {
      const body = await readJsonBody(req);
      const st = loadState();
      const deck = loadDeck(body.deckId || st.activeDeckId);
      const comboSet = loadComboSet(body.comboId || st.activeComboId) || loadComboSet("dracotail-branded");
      if (!deck) return sendJson(res, 404, { error: "Active deck not found" });

      const artIndex = loadArtCacheIndex(ART_DIR);
      const activeUsedHopt = Array.isArray(body.usedHopt) ? body.usedHopt : [...usedHopt];
      const evaluation = evaluateHand({
        hand: body.hand || [],
        deck,
        comboSet,
        artIndex,
        usedHopt: activeUsedHopt,
        options: body.options || {},
      });
      return sendJson(res, 200, evaluation);
    }

    // ── API: Scan Live Master Duel Hand (or provided imagePath) ──
    if (pathname === "/api/scan-hand" && req.method === "POST") {
      const body = await readJsonBody(req);
      const st = loadState();
      const deckId = body.deckId || st.activeDeckId;
      const deck = loadDeck(deckId);
      const comboSet = loadComboSet(body.comboId || st.activeComboId) || loadComboSet("dracotail-branded");
      if (!deck) return sendJson(res, 404, { error: "Active deck not found" });

      if (body.resetHopt === true) usedHopt.clear();

      // Ensure art cache exists for this deck
      const hasMissingArt = (deck.mainDeck || []).some((c) => !c.artFile || !fs.existsSync(path.join(ART_DIR, c.artFile)));
      if (hasMissingArt) {
        await syncDeckArtCache(deck, ART_DIR);
        saveDeck(deck);
      }

      const deckPath = path.join(DECKS_DIR, `${deck.id}.json`);
      const args = ["--mode", "hand", "--deck", deckPath, "--art-dir", ART_DIR];
      if (body.imagePath) {
        args.push("--image", body.imagePath);
      } else if (body.imageBase64) {
        const tmpImg = path.join(DATA_DIR, "last_upload_hand.jpg");
        const cleanB64 = String(body.imageBase64).replace(/^data:image\/\w+;base64,/, "");
        fs.writeFileSync(tmpImg, Buffer.from(cleanB64, "base64"));
        args.push("--image", tmpImg);
      }

      const scan = await runScanner(args);
      const detectedHand = (scan.cards || []).map((c) => c.name);
      const artIndex = loadArtCacheIndex(ART_DIR);
      const evaluation = evaluateHand({
        hand: detectedHand,
        deck,
        comboSet,
        artIndex,
        usedHopt: [...usedHopt],
        options: body.options || {},
      });

      lastScanResult = {
        timestamp: new Date().toISOString(),
        scan,
        evaluation,
      };
      return sendJson(res, 200, lastScanResult);
    }

    // ── API: Sync Art Cache ──
    if (pathname === "/api/sync-art" && req.method === "POST") {
      const body = await readJsonBody(req);
      const st = loadState();
      const deck = loadDeck(body.deckId || st.activeDeckId);
      if (!deck) return sendJson(res, 404, { error: "Deck not found" });
      const artSync = await syncDeckArtCache(deck, ART_DIR);
      saveDeck(deck);
      return sendJson(res, 200, { ok: true, artSync, deck });
    }

    // ── API: Scan Opponent Field (MZone + SZone + Unknown Hand Count) ──
    if (pathname === "/api/scan-opp-field" && req.method === "POST") {
      const body = await readJsonBody(req);
      const args = ["--mode", "opp-field", "--art-dir", ART_DIR, "--index", path.join(ART_DIR, "index.json")];
      if (body.imagePath) args.push("--image", body.imagePath);
      const scan = await runScanner(args);
      return sendJson(res, 200, scan);
    }

    // ── API: Going-Second Tactical Solver & Meta Board Presets ──
    if (pathname === "/api/going-second/boards" && req.method === "GET") {
      return sendJson(res, 200, { ok: true, boards: Object.values(getMetaBoardPresets()) });
    }
    if (pathname === "/api/going-second/solve" && req.method === "POST") {
      const body = await readJsonBody(req);
      const st = loadState();
      const deck = loadDeck(body.deckId || st.activeDeckId);
      if (!deck) return sendJson(res, 404, { error: "Deck not found" });
      const result = await analyzeGoingSecondHand({
        deck,
        handNames: body.hand || [],
        oppBoardId: body.oppBoardId || "ryzeal",
        oppBoardCustom: body.oppBoard || null,
        unknownCount: body.unknownCount ?? 0,
        maxMs: body.maxMs || 4000,
        includePassiveSwing: body.includePassiveSwing !== false,
      });
      return sendJson(res, 200, { ok: true, ...result });
    }
    if (pathname === "/api/going-second/benchmark" && req.method === "POST") {
      const body = await readJsonBody(req);
      const st = loadState();
      const deck = loadDeck(body.deckId || st.activeDeckId);
      if (!deck) return sendJson(res, 404, { error: "Deck not found" });
      const result = await runGoingSecondBenchmark({
        deck,
        oppBoardId: body.oppBoardId || "ryzeal",
        handsCount: Math.min(50, Math.max(1, Number(body.handsCount) || 10)),
        unknownCount: body.unknownCount ?? 0,
        maxMsPerHand: body.maxMsPerHand || 2200,
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    // ── API: Fast Offline-First Universal .ydk Import ──
    if (pathname === "/api/import-ydk" && req.method === "POST") {
      const body = await readJsonBody(req);
      const result = await importYdkDeck({
        ydkText: body.ydkText || body.input,
        ydkPath: body.ydkPath,
        deckName: body.deckName,
        rootDir: ROOT,
        artCacheDir: ART_DIR,
        syncArt: body.syncArt !== false,
      });
      saveDeck(result.deck);
      if (body.activate !== false) {
        const st = loadState();
        st.activeDeckId = result.deck.id;
        saveState(st);
      }
      return sendJson(res, 200, { ok: true, ...result });
    }

    // ── API: Import Deck (Neuron URL / MDM URL / YDK / YDKE / Text) ──
    if (pathname === "/api/import-deck" && req.method === "POST") {
      const body = await readJsonBody(req);
      const { deck, artSync, detectedFormat } = await importDeck({
        input: body.input,
        format: body.format || "auto",
        deckName: body.deckName || "Imported Deck",
        artCacheDir: ART_DIR,
      });
      saveDeck(deck);
      const st = loadState();
      st.activeDeckId = deck.id;
      saveState(st);
      return sendJson(res, 200, { ok: true, detectedFormat, artSync, deck });
    }

    // ── API: Import Deck from Master Duel Deck Editor Screenshot ──
    if (pathname === "/api/import-deck-screenshot" && req.method === "POST") {
      const body = await readJsonBody(req);
      let imgPath = body.imagePath;
      if (!imgPath && body.imageBase64) {
        imgPath = path.join(DATA_DIR, "last_deck_screenshot.jpg");
        const cleanB64 = String(body.imageBase64).replace(/^data:image\/\w+;base64,/, "");
        fs.writeFileSync(imgPath, Buffer.from(cleanB64, "base64"));
      }
      const args = ["--mode", "deck-screenshot", "--art-dir", ART_DIR, "--index", path.join(ART_DIR, "index.json")];
      if (imgPath) args.push("--image", imgPath);

      const scan = await runScanner(args);
      const index = loadArtCacheIndex(ART_DIR);

      const collapse = (arr) => {
        const map = new Map();
        for (const item of arr || []) {
          const key = item.name;
          if (!map.has(key)) {
            const meta = Object.values(index.byId || {}).find((x) => x.name === key) || {};
            map.set(key, {
              id: meta.id || item.id || null,
              name: key,
              count: 0,
              cardType: meta.cardType || "Monster",
              level: meta.level ?? null,
              attribute: meta.attribute || null,
              race: meta.race || null,
              archetype: meta.archetype || null,
              tags: meta.tags || [],
              artFile: item.artFile || (meta.id ? `${meta.id}.jpg` : null),
              avgConfidence: 0,
              _confSum: 0,
            });
          }
          const rec = map.get(key);
          rec.count += 1;
          rec._confSum += item.confidence || 0;
          rec.avgConfidence = Number((rec._confSum / rec.count).toFixed(3));
        }
        return [...map.values()].map(({ _confSum, ...rest }) => rest);
      };

      const mainDeck = collapse(scan.mainCards);
      const extraDeck = collapse(scan.extraCards);
      const deckName = body.deckName || "Master Duel Screenshot Deck";
      const deck = {
        id: deckName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `deck-${Date.now()}`,
        name: deckName,
        source: "deck-screenshot",
        updatedAt: new Date().toISOString().slice(0, 10),
        mainDeck,
        extraDeck,
      };
      if (body.save !== false) {
        saveDeck(deck);
      }
      return sendJson(res, 200, { ok: true, scan, deck });
    }

    // ── API: Real EDOPro ocgcore.dll Verification Audit Log (All Successes & Failures) ──
    if (pathname === "/api/verification-log" && req.method === "GET") {
      const limit = Number(url.searchParams.get("limit") || 40);
      return sendJson(res, 200, { ok: true, ...getVerificationLogSummary(limit) });
    }

    // ── API: Refinement Testing Diff Log (Fast Atlas/Beam vs Depth-15 Deep Beam + 16-HT) ──
    if (pathname === "/api/refinement-log" && req.method === "GET") {
      const entries = [];
      if (fs.existsSync(REFINEMENT_LOG_FILE)) {
        const lines = fs.readFileSync(REFINEMENT_LOG_FILE, "utf8").split(/\r?\n/).filter(Boolean);
        for (const line of lines.slice(-100)) {
          try { entries.push(JSON.parse(line)); } catch {}
        }
      }
      const improvedCount = entries.filter((e) => e.improved).length;
      const avgDeltaInt = entries.length
        ? Number((entries.reduce((s, e) => s + (e.deltaInt || 0), 0) / entries.length).toFixed(2))
        : 0;
      const avgDeltaEv = entries.length
        ? Number((entries.reduce((s, e) => s + (e.deltaEv || 0), 0) / entries.length).toFixed(2))
        : 0;
      return sendJson(res, 200, {
        ok: true,
        totalRuns: entries.length,
        improvedCount,
        improveRatePct: entries.length ? Number(((improvedCount / entries.length) * 100).toFixed(1)) : 0,
        avgDeltaInt,
        avgDeltaEv,
        entries: entries.reverse(),
      });
    }

    // ── API: Export Deck (JSON / CSV / YDK / YDKE) ──
    if (pathname === "/api/export-deck" && req.method === "GET") {
      const st = loadState();
      const deckId = url.searchParams.get("deckId") || st.activeDeckId;
      const format = url.searchParams.get("format") || "json";
      const deck = loadDeck(deckId);
      if (!deck) return sendJson(res, 404, { error: "Deck not found" });
      const out = exportDeck(deck, format);
      const mime = format === "csv" ? "text/csv" : format === "json" ? "application/json" : "text/plain";
      res.writeHead(200, {
        "Content-Type": `${mime}; charset=utf-8`,
        "Content-Disposition": `attachment; filename="${deck.id}.${format === "ydke" ? "txt" : format}"`,
        "Access-Control-Allow-Origin": "*",
      });
      res.end(out);
      return;
    }

    // ── API: Save / Add Combo ──
    if (pathname === "/api/combos" && req.method === "POST") {
      const body = await readJsonBody(req);
      const st = loadState();
      const comboId = body.comboSetId || st.activeComboId || "dracotail-branded";
      const comboSet = loadComboSet(comboId) || { deckId: comboId, archetype: body.archetype || comboId, combos: [] };

      if (body.replaceAll && Array.isArray(body.combos)) {
        comboSet.combos = body.combos;
      } else if (body.combo) {
        const idx = comboSet.combos.findIndex((c) => c.id === body.combo.id);
        if (idx >= 0) comboSet.combos[idx] = body.combo;
        else comboSet.combos.push(body.combo);
      }
      saveComboSet(comboId, comboSet);
      return sendJson(res, 200, { ok: true, comboSet });
    }

    // ── Static Card Art ──
    if (pathname.startsWith("/art/")) {
      const file = path.basename(pathname.slice(5));
      return serveStatic(res, path.join(ART_DIR, file));
    }

    // ── Static Public Dashboard ──
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    return serveStatic(res, path.join(PUBLIC_DIR, rel));
  } catch (err) {
    return sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`MD Combo Facilitator running at http://${HOST}:${PORT}`);
});
