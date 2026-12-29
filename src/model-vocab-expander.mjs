// Stage D2 Foundation: Exact Function-Preserving Neural Vocabulary Expander
// Safely expands ANY AlphaZero checkpoint (Going-1st 310-dim or Going-2nd 350-dim)
// to include brand-new Main/Extra Deck cards without losing trained weights or perturbing
// existing predictions on states where the new cards are absent.
//
// CLI self-test (read-only in-memory test against real checkpoints; zero disk writes):
//   node src/model-vocab-expander.mjs --test

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const TYPE_MONSTER = 0x1;
const TYPE_SPELL   = 0x2;
const TYPE_TRAP    = 0x4;
const TYPE_FUSION  = 0x40;
const TYPE_SYNCHRO = 0x2000;
const TYPE_XYZ     = 0x800000;
const TYPE_LINK    = 0x4000000;
const TYPE_EXTRA_MASK = TYPE_FUSION | TYPE_SYNCHRO | TYPE_XYZ | TYPE_LINK;

const KNOWN_BREAKER_NAMES = new Set([
  "forbidden crown", "forbidden droplet", "infinite impermanence", "triple tactics talent",
  "triple tactics thrust", "super polymerization", "lightning storm", "evenly matched",
  "dark ruler no more", "raigeki", "dark hole", "harpie's feather duster", "cosmic cyclone",
]);

function makeSeededRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function round5(v) {
  return Math.round(v * 100000) / 100000;
}

function normalizeNewCard(entry, ocgCards) {
  if (typeof entry === "string") {
    const low = entry.trim().toLowerCase();
    let hit = null;
    if (ocgCards) {
      hit = Object.entries(ocgCards).find(([, c]) => (c?.n || "").toLowerCase() === low && !c.al)
        || Object.entries(ocgCards).find(([, c]) => (c?.n || "").toLowerCase() === low);
    }
    const id = hit ? Number(hit[0]) : 0;
    const c = hit ? hit[1] : null;
    const t = Number(c?.t || 0);
    const name = c?.n || entry.trim();
    return {
      id,
      name,
      isMonster: (t & TYPE_MONSTER) !== 0,
      isSpell: (t & TYPE_SPELL) !== 0,
      isTrap: (t & TYPE_TRAP) !== 0,
      isExtra: (t & TYPE_EXTRA_MASK) !== 0,
      isBreaker: KNOWN_BREAKER_NAMES.has(name.toLowerCase()),
    };
  }
  const nm = String(entry.name || "").trim();
  return {
    id: Number(entry.id || 0),
    name: nm,
    isMonster: Boolean(entry.isMonster),
    isSpell: Boolean(entry.isSpell),
    isTrap: Boolean(entry.isTrap),
    isExtra: Boolean(entry.isExtra),
    isBreaker: Boolean(entry.isBreaker || KNOWN_BREAKER_NAMES.has(nm.toLowerCase())),
  };
}

function generateActionKeysForCard(card) {
  const n = card.name;
  if (card.isMonster && card.isExtra) {
    return [`SP:${n}`, `ACT:${n}@4`, `ACT:${n}@16`, `ACT:${n}@32`];
  }
  if (card.isMonster) {
    return [`NS:${n}`, `SP:${n}`, `ACT:${n}@2`, `ACT:${n}@4`, `ACT:${n}@16`, `ACT:${n}@32`];
  }
  return [`ACT:${n}@2`, `ACT:${n}@8`, `ACT:${n}@16`, `ACT:${n}@32`, `SET:${n}`];
}

/**
 * Expand an AlphaZero model JSON object to accommodate brand-new cards while preserving
 * exact forward-pass invariance on all pre-existing card/state slots.
 */
export function expandModelForNewCards(modelObj, newCards, opts = {}) {
  const ocgCards = opts.ocgCards || null;
  const seed = Number(opts.seed ?? 20261218);
  const initW1Noise = opts.exactZeroNewRows ? 0.0 : Number(opts.initW1Noise ?? 0.004);
  const initWpNoise = Number(opts.initWpNoise ?? 0.008);
  const breakerBias = Number(opts.breakerBias ?? 0.05);
  const rng = makeSeededRng(seed);

  const oldC = modelObj.cardVocab.length;
  const H = modelObj.hiddenDim;
  const oldD = modelObj.inputDim;
  const oldA = modelObj.actionVocab.length;
  const suffixDim = oldD - oldC * 6;
  if (suffixDim < 0) {
    throw new Error(`Invalid model dimensions: inputDim=${oldD} < cardVocab*6 (${oldC * 6})`);
  }

  const existingCards = new Set(modelObj.cardVocab.map((n) => String(n).toLowerCase()));
  const existingActs = new Set(modelObj.actionVocab.map((k) => String(k)));

  const toAdd = [];
  for (const raw of newCards || []) {
    const nc = normalizeNewCard(raw, ocgCards);
    if (!nc.name) continue;
    const low = nc.name.toLowerCase();
    if (existingCards.has(low)) continue;
    existingCards.add(low);
    toAdd.push(nc);
  }

  if (toAdd.length === 0) {
    return {
      model: {
        ...modelObj,
        cardVocab: [...modelObj.cardVocab],
        actionVocab: [...modelObj.actionVocab],
        W1: [...modelObj.W1],
        B1: [...modelObj.B1],
        W2: [...modelObj.W2],
        B2: [...modelObj.B2],
        Wp: [...modelObj.Wp],
        Bp: [...modelObj.Bp],
        Wv: [...modelObj.Wv],
      },
      addedCards: [],
      addedActions: [],
    };
  }

  const addedC = toAdd.length;
  const newCardVocab = [...modelObj.cardVocab, ...toAdd.map((c) => c.name)];
  const newD = oldD + addedC * 6;

  // Splice W1 ([inputDim * H], row-major):
  //   [0 .. oldC*6 - 1]                -> original card rows (copied verbatim)
  //   [oldC*6 .. (oldC+addedC)*6 - 1]  -> new card rows (exact 0 or tiny noise)
  //   [(oldC+addedC)*6 .. newD - 1]    -> global + opp suffix rows (shifted cleanly!)
  const newW1 = new Array(newD * H);
  const oldCardRows = oldC * 6;
  const newCardRows = (oldC + addedC) * 6;
  for (let i = 0; i < oldCardRows * H; i++) {
    newW1[i] = modelObj.W1[i];
  }
  for (let r = oldCardRows; r < newCardRows; r++) {
    const base = r * H;
    for (let h = 0; h < H; h++) {
      newW1[base + h] = initW1Noise === 0 ? 0 : round5((rng() * 2 - 1) * initW1Noise);
    }
  }
  for (let s = 0; s < suffixDim; s++) {
    const srcBase = (oldCardRows + s) * H;
    const dstBase = (newCardRows + s) * H;
    for (let h = 0; h < H; h++) {
      newW1[dstBase + h] = modelObj.W1[srcBase + h];
    }
  }

  // Expand actionVocab + Wp ([H * actionDim], row-major) + Bp ([actionDim])
  const newActionVocab = [...modelObj.actionVocab];
  const addedActions = [];
  const addedActionIsBreaker = [];
  for (const c of toAdd) {
    for (const key of generateActionKeysForCard(c)) {
      if (existingActs.has(key)) continue;
      existingActs.add(key);
      newActionVocab.push(key);
      addedActions.push(key);
      addedActionIsBreaker.push(Boolean(c.isBreaker && key.startsWith("ACT:")));
    }
  }
  const newA = newActionVocab.length;
  const newWp = new Array(H * newA);
  for (let h = 0; h < H; h++) {
    const srcBase = h * oldA;
    const dstBase = h * newA;
    for (let a = 0; a < oldA; a++) newWp[dstBase + a] = modelObj.Wp[srcBase + a];
    for (let a = oldA; a < newA; a++) newWp[dstBase + a] = round5((rng() * 2 - 1) * initWpNoise);
  }
  const newBp = new Array(newA);
  for (let a = 0; a < oldA; a++) newBp[a] = modelObj.Bp[a];
  for (let a = oldA; a < newA; a++) {
    newBp[a] = addedActionIsBreaker[a - oldA] ? breakerBias : 0;
  }

  return {
    model: {
      ...modelObj,
      inputDim: newD,
      actionDim: newA,
      cardVocab: newCardVocab,
      actionVocab: newActionVocab,
      W1: newW1,
      B1: [...modelObj.B1],
      W2: [...modelObj.W2],
      B2: [...modelObj.B2],
      Wp: newWp,
      Bp: newBp,
      Wv: [...modelObj.Wv],
      Bv: modelObj.Bv,
    },
    addedCards: toAdd.map((c) => c.name),
    addedActions,
  };
}

/**
 * Exact JS forward pass matching native/AzTrainer.cs & AzModel.Evaluate.
 */
export function forwardModel(modelObj, stateVec) {
  const D = modelObj.inputDim;
  const H = modelObj.hiddenDim;
  const A = modelObj.actionDim;
  const useRes = Boolean(modelObj.useResidual);

  if (stateVec.length !== D) {
    throw new Error(`State length ${stateVec.length} != model.inputDim ${D}`);
  }

  const h1 = new Float64Array(H);
  for (let j = 0; j < H; j++) {
    let sum = modelObj.B1[j];
    for (let i = 0; i < D; i++) {
      const xi = stateVec[i];
      if (xi !== 0) sum += xi * modelObj.W1[i * H + j];
    }
    h1[j] = sum > 0 ? sum : 0;
  }

  const h2 = new Float64Array(H);
  for (let j = 0; j < H; j++) {
    let sum = modelObj.B2[j] + (useRes ? h1[j] : 0);
    for (let i = 0; i < H; i++) {
      const hi = h1[i];
      if (hi !== 0) sum += hi * modelObj.W2[i * H + j];
    }
    h2[j] = sum > 0 ? sum : 0;
  }

  let vLogit = modelObj.Bv;
  for (let i = 0; i < H; i++) vLogit += h2[i] * modelObj.Wv[i];
  const clamped = Math.max(-10, Math.min(10, vLogit));
  const value = 1 / (1 + Math.exp(-clamped));

  const logits = new Float64Array(A);
  for (let a = 0; a < A; a++) {
    let ls = modelObj.Bp[a];
    for (let i = 0; i < H; i++) {
      const hi = h2[i];
      if (hi !== 0) ls += hi * modelObj.Wp[i * A + a];
    }
    logits[a] = ls;
  }

  return { value, logits };
}

/**
 * Verifies that expanding a model preserves exact output on all pre-existing cards/features
 * and all pre-existing actions when the newly added card slots are zero.
 */
export function verifyExpansionInvariance(origModel, expModel, seed = 1337) {
  const rng = makeSeededRng(seed);
  const oldC = origModel.cardVocab.length;
  const newC = expModel.cardVocab.length;
  const oldD = origModel.inputDim;
  const newD = expModel.inputDim;
  const suffixDim = oldD - oldC * 6;
  const oldA = origModel.actionVocab.length;

  const xOrig = new Float64Array(oldD);
  const xExp = new Float64Array(newD);

  // Populate random active card + global/opponent suffix features
  for (let i = 0; i < oldC * 6; i++) {
    if (rng() < 0.22) {
      const v = Math.round(rng() * 100) / 100;
      xOrig[i] = v;
      xExp[i] = v;
    }
  }
  for (let s = 0; s < suffixDim; s++) {
    const v = Math.round(rng() * 100) / 100;
    xOrig[oldC * 6 + s] = v;
    xExp[newC * 6 + s] = v;
  }

  const oRes = forwardModel(origModel, xOrig);
  const eRes = forwardModel(expModel, xExp);

  let maxLogitDiff = 0;
  for (let a = 0; a < oldA; a++) {
    const d = Math.abs(oRes.logits[a] - eRes.logits[a]);
    if (d > maxLogitDiff) maxLogitDiff = d;
  }
  const valDiff = Math.abs(oRes.value - eRes.value);
  return {
    ok: maxLogitDiff < 1e-4 && valDiff < 1e-4,
    maxLogitDiff,
    valDiff,
    origDim: oldD,
    expDim: newD,
    origActions: oldA,
    expActions: expModel.actionDim,
  };
}

// CLI self-test
const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectCli && process.argv.includes("--test")) {
  const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
  const testCards = ["Forbidden Droplet", "Super Polymerization", "Unchained Soul of Sharvara"];
  const models = [
    path.join(ROOT, "data", "models", "witchcrafter-endymion-az-v3-selene.best.json"),
    path.join(ROOT, "data", "models", "witchcrafter-endymion-az-v3-g2b.best.json"),
  ];
  let allOk = true;
  for (const mp of models) {
    if (!fs.existsSync(mp)) { console.log(`[SKIP] Missing ${mp}`); continue; }
    const orig = JSON.parse(fs.readFileSync(mp, "utf8"));
    const { model: exp, addedCards, addedActions } = expandModelForNewCards(orig, testCards, { ocgCards });
    const inv = verifyExpansionInvariance(orig, exp);
    console.log(`${path.basename(mp)}: D ${inv.origDim}->${inv.expDim}, A ${inv.origActions}->${inv.expActions}, addedCards=[${addedCards.join(", ")}] (+${addedActions.length} acts) | maxLogitDiff=${inv.maxLogitDiff.toExponential(2)} | valDiff=${inv.valDiff.toExponential(2)} | ${inv.ok ? "PASS" : "FAIL"}`);
    if (!inv.ok) allOk = false;
  }
  if (!allOk) process.exit(1);
  console.log("EXPANDER_TEST_OK");
}
