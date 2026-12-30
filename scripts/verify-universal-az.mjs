// Tier 2B: Universal AlphaZero Backbone (featureVersion = 3) Verification Suite
// Verifies end-to-end with zero side effects on protected files (uses os.tmpdir()):
//   1. az_trainer.exe init-universal creates valid G1 (224-dim) & G2 (264-dim) v3 dual-tower models
//   2. Live G1 & G2 rollouts across 2 distinct decks emit valid card-ID-free v3 samples
//   3. Multi-deck training via az_trainer.exe train reduces loss with zero NaNs
//   4. Zero-shot transfer: trained v3 models run cleanly on a 3rd completely unseen deck
//   5. Legacy v2 backward compatibility: protected v3-selene & v3-g2b models still run cleanly
//
// Usage:
//   node scripts/verify-universal-az.mjs

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildMergedSolverProfile } from "../src/universal-deck-profiler.mjs";
import { getMetaBoardPresets } from "../src/going-second-engine.mjs";
import { buildUniversalOpponentPool, buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";
import { G1WorkerPool, G2WorkerPool } from "../src/solver-pool.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const G1_EXE = path.join(ROOT, "native", "ocg_live_solver_v4_5.exe");
const G2_EXE = path.join(ROOT, "native", "ocg_going_second_v3_3.exe");
const TRAINER_EXE = path.join(ROOT, "native", "az_trainer.exe");
const V2_G1_MODEL = path.join(ROOT, "data", "models", "witchcrafter-endymion-az-v3-selene.best.json");
const V2_G2_MODEL = path.join(ROOT, "data", "models", "witchcrafter-endymion-az-v3-g2b.best.json");
const POOL_PATH = path.join(ROOT, "data", "universal-opponent-pool.json");

const ocgCardsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8"));
const ocgCards = ocgCardsRaw.cards || ocgCardsRaw;
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8"));
const oppPool = fs.existsSync(POOL_PATH)
  ? JSON.parse(fs.readFileSync(POOL_PATH, "utf8"))
  : buildUniversalOpponentPool(ocgCards, ocgScripts);

const SYSTEM_IDS = [
  14558127, 23434538, 10045474, 42141493, 94145021, 97268402,
  59438930, 84192580, 27204311, 73642296, 65681983, 24299458,
  25311006, 84121302, 54693926, 29301450, 40366667, 38814750, 49036338,
];

let passed = 0;
let failed = 0;
function check(label, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` (${detail})` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` (${detail})` : ""}`);
  }
}

function expandDeck(slug) {
  const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "decks", `${slug}.json`), "utf8"));
  const mainIds = [];
  for (const c of deck.mainDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) mainIds.push(Number(c.id));
  const extraIds = [];
  for (const c of deck.extraDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) extraIds.push(Number(c.id));
  const { deckProfile, uniProf } = buildMergedSolverProfile(mainIds, extraIds, ocgCards, ocgScripts);
  const allIds = [...new Set([...mainIds, ...extraIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])])];
  const cardsSubset = {};
  const scriptsSubset = {};
  for (const id of allIds) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }
  return { deck, mainIds, extraIds, deckProfile, uniProf, cardsSubset, scriptsSubset };
}

function simpleScenario() {
  const presets = Object.values(getMetaBoardPresets());
  const mp = presets.find((p) => p.id === "unchained") || presets[0];
  const mzone = (mp.mzone || []).slice(0, 2).map((m) => ({ code: m.code, def: !!m.def, overlays: [...(m.overlays || [])], equips: [...(m.equips || [])], atkOverride: m.atkOverride || 0 }));
  const szone = (mp.szone || []).slice(0, 1).map((s) => ({ code: s.code, faceDown: !!s.faceDown }));
  const gy = (mp.gy || []).slice(0, 1);
  const extra = [...(mp.extra || []), 29301450];
  const oppIds = new Set([...gy, ...extra, 70368879]);
  for (const m of mzone) { oppIds.add(m.code); for (const ov of m.overlays || []) oppIds.add(ov); }
  for (const s of szone) oppIds.add(s.code);
  const worlds = [0, 1, 2, 3].map((pat) => ({ mzone, szone, gy, extra, hand: [70368879], defenderPatience: pat }));
  return { label: mp.id, worldOppBoards: worlds, oppProfiles: buildOppProfilesMap([...oppIds], ocgCards, ocgScripts) };
}

function validateSamples(samples, expectedStateDim, label) {
  let ok = Array.isArray(samples) && samples.length > 0;
  let badReason = ok ? "" : `empty(${samples?.length || 0})`;
  for (const s of samples || []) {
    if (!Array.isArray(s.state) || s.state.length !== expectedStateDim) { ok = false; badReason = `stateLen=${s.state?.length}`; break; }
    if (!Array.isArray(s.actFeats) || !Array.isArray(s.actProbs) || s.actFeats.length === 0 || s.actFeats.length !== s.actProbs.length) {
      ok = false; badReason = `actMismatch`; break;
    }
    if (s.actFeats.some((af) => !Array.isArray(af) || af.length !== 32 || af.some((v) => !Number.isFinite(v)))) {
      ok = false; badReason = `badActFeat`; break;
    }
    const pSum = s.actProbs.reduce((a, b) => a + b, 0);
    if (!Number.isFinite(pSum) || pSum < 0.9 || pSum > 1.1) { ok = false; badReason = `pSum=${pSum.toFixed(3)}`; break; }
    if (!Number.isFinite(s.value) || s.state.some((v) => !Number.isFinite(v))) { ok = false; badReason = `nonFinite`; break; }
  }
  check(`${label} valid v3 samples`, ok, ok ? `n=${samples.length}, dim=${expectedStateDim}` : badReason);
  return ok;
}

function hasNoNaNWeights(modelObj) {
  for (const k of ["W1", "B1", "W2", "B2", "Wa", "Ba", "Wq", "Bq", "Wab", "Wv"]) {
    if (!Array.isArray(modelObj[k]) || modelObj[k].some((v) => !Number.isFinite(v))) return false;
  }
  return Number.isFinite(modelObj.Bv);
}

function parseLoss(outText) {
  const m = outText.match(/PolicyLoss=([0-9.]+)(?:\s*\(ep1=[0-9.]+\))?\s*\|\s*ValueMSE=([0-9.]+)\s*\|\s*Top1Acc=([0-9.]+)%/);
  return m ? { pol: Number(m[1]), val: Number(m[2]), acc: Number(m[3]) } : null;
}

async function main() {
  const t0 = Date.now();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "universal-az-verify-"));
  const g1Model = path.join(tmpDir, "uni-g1.json");
  const g2Model = path.join(tmpDir, "uni-g2.json");
  const g1Jsonl = path.join(tmpDir, "samples-g1.jsonl");
  const g2Jsonl = path.join(tmpDir, "samples-g2.jsonl");

  const g1Pool = new G1WorkerPool({ exePath: G1_EXE, rootDir: ROOT, threads: 4, workers: 2, fuwalosTax: 0.85 });
  const g2Pool = new G2WorkerPool({ exePath: G2_EXE, rootDir: ROOT, threads: 4, workers: 2 });

  try {
    console.log("=== TIER 2B: UNIVERSAL ALPHAZERO v3 VERIFICATION ===");
    check("Native binaries exist", fs.existsSync(G1_EXE) && fs.existsSync(G2_EXE) && fs.existsSync(TRAINER_EXE));

    // 1. Init Gen-0 universal v3 models
    execFileSync(TRAINER_EXE, ["init-universal", g1Model, "128", "g1"], { encoding: "utf8" });
    execFileSync(TRAINER_EXE, ["init-universal", g2Model, "128", "g2"], { encoding: "utf8" });
    const m1Init = JSON.parse(fs.readFileSync(g1Model, "utf8"));
    const m2Init = JSON.parse(fs.readFileSync(g2Model, "utf8"));
    check("Init v3 G1 schema", m1Init.featureVersion === 3 && m1Init.inputDim === 224 && m1Init.actionFeatDim === 32 && m1Init.actionEmbedDim === 64);
    check("Init v3 G2 schema", m2Init.featureVersion === 3 && m2Init.inputDim === 264 && m2Init.actionFeatDim === 32 && m2Init.actionEmbedDim === 64);

    // 2. Collect live v3 samples from 2 distinct decks
    const deckA = expandDeck("meta-dc-dec2026-unchained-fiendsmith");
    const deckB = expandDeck("blue-eyes-primite-ydk");
    const deckC = expandDeck("ryzeal-ydk"); // completely unseen holdout!
    check("Lua cardCapabilities populated", Object.keys(deckA.deckProfile.cardCapabilities || {}).length >= 25, `n=${Object.keys(deckA.deckProfile.cardCapabilities || {}).length}`);

    const scen = simpleScenario();
    const g1Snaps = await g1Pool.solveBatch([
      { reqBase: { mainDeck: deckA.mainIds, extraDeck: deckA.extraIds, azModelPath: g1Model, cardsSubset: deckA.cardsSubset, scriptsSubset: deckA.scriptsSubset, deckProfile: deckA.deckProfile }, handIds: deckA.mainIds.slice(0, 5), worldHandtraps: [[], [{ ht: "ash", step: 0 }], [], []], maxMs: 2200, seed: 1001, deckSeeds: [1, 2, 3, 4], exportSamples: true },
      { reqBase: { mainDeck: deckB.mainIds, extraDeck: deckB.extraIds, azModelPath: g1Model, cardsSubset: deckB.cardsSubset, scriptsSubset: deckB.scriptsSubset, deckProfile: deckB.deckProfile }, handIds: deckB.mainIds.slice(0, 5), worldHandtraps: [[], [{ ht: "ash", step: 0 }], [], []], maxMs: 2200, seed: 2002, deckSeeds: [5, 6, 7, 8], exportSamples: true },
    ]);
    const g2Snaps = await g2Pool.solveBatch([
      { reqBase: { mainDeck: deckA.mainIds, extraDeck: deckA.extraIds, deckProfile: deckA.deckProfile, azModelPath: g2Model }, handIds: deckA.mainIds.slice(0, 6), scenario: scen, maxMs: 2200, deckSeeds: [11, 12, 13, 14], exportSamples: true, seed: 1011 },
      { reqBase: { mainDeck: deckB.mainIds, extraDeck: deckB.extraIds, deckProfile: deckB.deckProfile, azModelPath: g2Model }, handIds: deckB.mainIds.slice(0, 6), scenario: scen, maxMs: 2200, deckSeeds: [21, 22, 23, 24], exportSamples: true, seed: 2022 },
    ]);

    const g1Samples = [...(g1Snaps[0]?.azSamples || []), ...(g1Snaps[1]?.azSamples || [])];
    const g2Samples = [...(g2Snaps[0]?.azSamples || []), ...(g2Snaps[1]?.azSamples || [])];
    validateSamples(g1Samples, 224, "G1 multi-deck (Unchained + Blue-Eyes)");
    validateSamples(g2Samples, 264, "G2 multi-deck (Unchained + Blue-Eyes)");

    // 3. Train both models across 2 rounds and verify loss decreases + zero NaNs
    fs.writeFileSync(g1Jsonl, g1Samples.map((s) => JSON.stringify(s)).join("\n") + "\n", "utf8");
    fs.writeFileSync(g2Jsonl, g2Samples.map((s) => JSON.stringify(s)).join("\n") + "\n", "utf8");

    const t1a = execFileSync(TRAINER_EXE, ["train", g1Model, g1Jsonl, "1", "0.003"], { encoding: "utf8" });
    const t1b = execFileSync(TRAINER_EXE, ["train", g1Model, g1Jsonl, "10", "0.003"], { encoding: "utf8" });
    const l1a = parseLoss(t1a), l1b = parseLoss(t1b);
    const m1Tr = JSON.parse(fs.readFileSync(g1Model, "utf8"));
    check("G1 v3 train reduces PolicyLoss & finite weights",
      Boolean(l1a && l1b && l1b.pol <= l1a.pol + 1e-3 && m1Tr.generation === 2 && hasNoNaNWeights(m1Tr)),
      l1a && l1b ? `pol ${l1a.pol}->${l1b.pol}, val ${l1a.val}->${l1b.val}, acc=${l1b.acc}%` : t1b.trim());

    const t2a = execFileSync(TRAINER_EXE, ["train", g2Model, g2Jsonl, "1", "0.003"], { encoding: "utf8" });
    const t2b = execFileSync(TRAINER_EXE, ["train", g2Model, g2Jsonl, "10", "0.003"], { encoding: "utf8" });
    const l2a = parseLoss(t2a), l2b = parseLoss(t2b);
    const m2Tr = JSON.parse(fs.readFileSync(g2Model, "utf8"));
    check("G2 v3 train reduces PolicyLoss & finite weights",
      Boolean(l2a && l2b && l2b.pol <= l2a.pol + 1e-3 && m2Tr.generation === 2 && hasNoNaNWeights(m2Tr)),
      l2a && l2b ? `pol ${l2a.pol}->${l2b.pol}, val ${l2a.val}->${l2b.val}, acc=${l2b.acc}%` : t2b.trim());

    // 4. Zero-shot transfer onto completely unseen 3rd deck (Ryzeal Zoodiac)
    const [zsG1] = await g1Pool.solveBatch([
      { reqBase: { mainDeck: deckC.mainIds, extraDeck: deckC.extraIds, azModelPath: g1Model, cardsSubset: deckC.cardsSubset, scriptsSubset: deckC.scriptsSubset, deckProfile: deckC.deckProfile }, handIds: deckC.mainIds.slice(0, 5), worldHandtraps: [[], [], [], []], maxMs: 2000, seed: 3003, deckSeeds: [31, 32, 33, 34], exportSamples: true },
    ]);
    const [zsG2] = await g2Pool.solveBatch([
      { reqBase: { mainDeck: deckC.mainIds, extraDeck: deckC.extraIds, deckProfile: deckC.deckProfile, azModelPath: g2Model }, handIds: deckC.mainIds.slice(0, 6), scenario: scen, maxMs: 2000, deckSeeds: [41, 42, 43, 44], exportSamples: true, seed: 3033 },
    ]);
    check("Zero-shot G1 unseen deck (ryzeal-ydk)", (zsG1?.rollouts || 0) > 0 && (zsG1?.options?.length || 0) > 0, `rollouts=${zsG1?.rollouts || 0}, samples=${zsG1?.azSamples?.length || 0}`);
    check("Zero-shot G2 unseen deck (ryzeal-ydk)", (zsG2?.rollouts || 0) > 0 && Number.isFinite(zsG2?.evScore), `rollouts=${zsG2?.rollouts || 0}, ev=${zsG2?.evScore}`);

    // 5. Legacy v2 model backward compatibility (read-only on protected models!)
    if (fs.existsSync(V2_G1_MODEL) && fs.existsSync(V2_G2_MODEL)) {
      const wc = expandDeck("witchcrafter-endymion");
      const [v2g1] = await g1Pool.solveBatch([
        { reqBase: { mainDeck: wc.mainIds, extraDeck: wc.extraIds, azModelPath: V2_G1_MODEL, cardsSubset: wc.cardsSubset, scriptsSubset: wc.scriptsSubset, deckProfile: wc.deckProfile }, handIds: wc.mainIds.slice(0, 5), worldHandtraps: [[], [], [], []], maxMs: 1800, seed: 4004, deckSeeds: [51, 52, 53, 54], exportSamples: false },
      ]);
      const [v2g2] = await g2Pool.solveBatch([
        { reqBase: { mainDeck: wc.mainIds, extraDeck: wc.extraIds, deckProfile: wc.deckProfile, azModelPath: V2_G2_MODEL }, handIds: wc.mainIds.slice(0, 6), scenario: scen, maxMs: 1800, deckSeeds: [61, 62, 63, 64], exportSamples: false, seed: 4044 },
      ]);
      check("Legacy v2 G1 compat (v3-selene)", (v2g1?.rollouts || 0) > 0 && (v2g1?.options?.length || 0) > 0, `rollouts=${v2g1?.rollouts || 0}`);
      check("Legacy v2 G2 compat (v3-g2b)", (v2g2?.rollouts || 0) > 0 && Number.isFinite(v2g2?.evScore), `rollouts=${v2g2?.rollouts || 0}, ev=${v2g2?.evScore}`);
    } else {
      console.log("  SKIP  Legacy v2 model files not present in this checkout");
    }
  } finally {
    g1Pool.close();
    g2Pool.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nUNIVERSAL AZ VERIFY: ${passed}/${passed + failed} PASSED (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
