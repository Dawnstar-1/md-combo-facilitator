// Witchcrafter-Zero One-Command Universal Pipeline Orchestrator
// Runs any .ydk or deck JSON end-to-end:
//   0. Import .ydk + Universal Lua Deck Profile
//   A. Going-1st Pure (Uncontested max-ceiling training)
//   B. Going-1st vs Realistic Blind Meta Handtraps (warm-started from Stage A Champion)
//  C1. Going-2nd Progressive Ramp Tier 1 (Crippled & Half-Boards, expanded D -> D+40 from Stage B Champion)
//  C2. Going-2nd Progressive Ramp Tier 2 (2-Boss & Floodgates)
//  C3. Going-2nd Progressive Ramp Tier 3 (Full Dec 2026 Tier 1-3 Modern Meta Endboards)
//   D. Unified Decklist Optimizer (50% Going-1st + 50% Going-2nd CRN Hill-Climbing)
//
// Usage:
//   node scripts/train-deck.mjs --ydk my-deck.ydk --tag auto
//   node scripts/train-deck.mjs --deck witchcrafter-endymion --tag v4 --dry-run
//   node scripts/train-deck.mjs --deck ryzeal-ydk --from-stage A --to-stage D --resume

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { importYdkDeck } from "../src/ydk-importer.mjs";
import { buildUniversalDeckProfile } from "../src/universal-deck-profiler.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const MODELS_DIR = path.join(ROOT, "data", "models");
fs.mkdirSync(MODELS_DIR, { recursive: true });

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const YDK_ARG = getFlag("ydk", "").trim();
const DECK_NAME_ARG = getFlag("name", "").trim();
const NO_ART = hasFlag("no-art");
let DECK_ID = getFlag("deck", "witchcrafter-endymion").replace(/\.json$/i, "");
const TAG_PREFIX = getFlag("tag", "pipe").trim();
const FROM_STAGE = getFlag("from-stage", "A").toUpperCase();
const TO_STAGE = getFlag("to-stage", "D").toUpperCase();
const RESUME = hasFlag("resume");
const DRY_RUN = hasFlag("dry-run");
const FAST = hasFlag("fast");
const DISCOVER_TECH = hasFlag("discover-tech");
const TECH_POOL = getFlag("tech-pool", "").trim();
const THREADS = Math.max(1, Number(getFlag("threads", String(Math.min(8, Math.max(4, os.cpus().length))))));

const STAGES_ORDER = ["A", "B", "C1", "C2", "C3", "D"];

function stageIndex(s) {
  const idx = STAGES_ORDER.indexOf(s);
  if (idx < 0) throw new Error(`Invalid stage "${s}". Valid: ${STAGES_ORDER.join(", ")}`);
  return idx;
}

function runNodeScript(relScript, scriptArgs, dryRun) {
  const cmdStr = `node ${relScript} ${scriptArgs.map((a) => (String(a).includes(" ") ? `"${a}"` : a)).join(" ")}`;
  console.log(`  > ${cmdStr}`);
  if (dryRun) return 0;
  const res = spawnSync(process.execPath, [path.join(ROOT, relScript), ...scriptArgs], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (res.status === 42 || res.signal === "SIGINT" || res.signal === "SIGTERM") {
    console.log(`\n⏸️  [PIPELINE PAUSED] User stopped Stage early. Re-run with --resume to continue cleanly from this stage.`);
    process.exit(42);
  }
  if (res.status !== 0) {
    throw new Error(`Command failed (exit=${res.status}): ${cmdStr}`);
  }
  return 0;
}

function copyModelPair(srcBest, dstModel, dstBest, dryRun) {
  console.log(`  [FORK] ${path.relative(ROOT, srcBest)} -> ${path.relative(ROOT, dstModel)} + .best.json`);
  if (dryRun) return;
  if (!fs.existsSync(srcBest)) throw new Error(`Expected champion checkpoint missing: ${srcBest}`);
  fs.copyFileSync(srcBest, dstModel);
  fs.copyFileSync(srcBest, dstBest);
}

async function main() {
  // Stage 0: Import .ydk if provided + build Universal Lua Deck Profile
  if (YDK_ARG) {
    const ydkAbs = path.resolve(ROOT, YDK_ARG);
    if (!fs.existsSync(ydkAbs)) throw new Error(`YDK file not found: ${ydkAbs}`);
    const baseName = DECK_NAME_ARG || path.basename(ydkAbs, path.extname(ydkAbs));
    console.log(`=== STAGE 0: IMPORTING YDK (${baseName}) ===`);
    if (!DRY_RUN) {
      const imp = await importYdkDeck({
        ydkPath: ydkAbs,
        deckName: baseName,
        rootDir: ROOT,
        artCacheDir: path.join(ROOT, "art_cache"),
        syncArt: !NO_ART,
      });
      DECK_ID = imp.deck.id;
      const outDeckPath = path.join(ROOT, "data", "decks", `${DECK_ID}.json`);
      fs.writeFileSync(outDeckPath, JSON.stringify(imp.deck, null, 2), "utf8");
      console.log(`  Imported ${imp.deck.name} -> ${path.relative(ROOT, outDeckPath)}`);
    } else {
      DECK_ID = baseName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    }
  }

  const deckJsonPath = path.join(ROOT, "data", "decks", `${DECK_ID}.json`);
  if (!fs.existsSync(deckJsonPath)) throw new Error(`Deck JSON not found: ${deckJsonPath}`);
  const deckObj = JSON.parse(fs.readFileSync(deckJsonPath, "utf8"));
  const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
  const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};

  const mainIds = [], extraIds = [];
  for (const c of deckObj.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) mainIds.push(c.id);
  for (const c of deckObj.extraDeck || []) for (let i = 0; i < (c.count || 1); i++) extraIds.push(c.id);
  const uniProf = buildUniversalDeckProfile(mainIds, extraIds, ocgCards, ocgScripts);

  const tagA = `${TAG_PREFIX}-a-pure`;
  const tagB = `${TAG_PREFIX}-b-ht`;
  const tagC = `${TAG_PREFIX}-c-g2`;
  const statePath = path.join(MODELS_DIR, `${DECK_ID}-pipeline-${TAG_PREFIX}.state.json`);

  let state = { deckId: DECK_ID, tagPrefix: TAG_PREFIX, completedStages: [], updatedAt: new Date().toISOString() };
  if (RESUME && fs.existsSync(statePath)) {
    try { state = JSON.parse(fs.readFileSync(statePath, "utf8")); } catch {}
  }
  const saveState = (stage) => {
    if (DRY_RUN) return;
    if (!state.completedStages.includes(stage)) state.completedStages.push(stage);
    state.updatedAt = new Date().toISOString();
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
  };

  const fromIdx = stageIndex(FROM_STAGE);
  const toIdx = stageIndex(TO_STAGE);
  if (fromIdx > toIdx) throw new Error(`--from-stage (${FROM_STAGE}) cannot come after --to-stage (${TO_STAGE})`);

  console.log(`\n=== WITCHCRAFTER-ZERO UNIVERSAL PIPELINE: ${deckObj.name} [${TAG_PREFIX}] ===`);
  console.log(`Profile: ${uniProf.mainCount} Main / ${uniProf.extraCount} Extra | Bosses=${Object.keys(uniProf.bossFuelRules).length} | HTs=${uniProf.spendableT1Hts.length} | G2 Breakers=${uniProf.g2Breakers.length} | Tribute Dodgers=${uniProf.tributeDodgers.length}`);
  console.log(`Stages: ${STAGES_ORDER.slice(fromIdx, toIdx + 1).join(" -> ")} | Threads=${THREADS}${FAST ? " [FAST PRESET]" : ""}${DRY_RUN ? " [DRY-RUN]" : ""}`);

  const stageAModelBest = path.join(MODELS_DIR, `${DECK_ID}-az-${tagA}.best.json`);
  const stageBModel = path.join(MODELS_DIR, `${DECK_ID}-az-${tagB}.json`);
  const stageBModelBest = path.join(MODELS_DIR, `${DECK_ID}-az-${tagB}.best.json`);
  const stageCModel = path.join(MODELS_DIR, `${DECK_ID}-az-${tagC}.json`);
  const stageCModelBest = path.join(MODELS_DIR, `${DECK_ID}-az-${tagC}.best.json`);
  const outOptDeck = path.join("data", "decks", `${DECK_ID}-optimized.json`);

  for (let si = fromIdx; si <= toIdx; si++) {
    const st = STAGES_ORDER[si];
    if (RESUME && state.completedStages.includes(st)) {
      console.log(`\n[SKIP] Stage ${st} already completed in ${path.basename(statePath)}.`);
      continue;
    }

    if (st === "A") {
      console.log(`\n--- STAGE A: GOING-1ST PURE (Uncontested Max-Ceiling) ---`);
      runNodeScript("scripts/alphazero-train.mjs", [
        "--deck", DECK_ID, "--model-tag", tagA, "--curriculum", "pure",
        "--worlds", "4", "--arena-worlds", "4",
        "--gens", FAST ? "2" : "30", "--hands-per-gen", FAST ? "4" : "14",
        "--ms", FAST ? "3000" : "60000", "--epochs", "1", "--lr", "0.0005",
        "--arena-every", FAST ? "1" : "3", "--arena-ms", FAST ? "2000" : "15000",
        "--adv-every", "999", "--early-stop-stale", "0", "--threads", String(THREADS),
      ], DRY_RUN);
      saveState("A");
    } else if (st === "B") {
      console.log(`\n--- STAGE B: GOING-1ST VS REALISTIC BLIND META HANDTRAPS ---`);
      if (!fs.existsSync(stageBModel) && (fs.existsSync(stageAModelBest) || DRY_RUN)) {
        copyModelPair(stageAModelBest, stageBModel, stageBModelBest, DRY_RUN);
      }
      runNodeScript("scripts/alphazero-train.mjs", [
        "--deck", DECK_ID, "--model-tag", tagB, "--curriculum", "ht",
        "--worlds", "4", "--arena-worlds", "4",
        "--gens", FAST ? "2" : "30", "--hands-per-gen", FAST ? "4" : "16",
        "--ms", FAST ? "3000" : "60000", "--epochs", "1", "--lr", "0.0004",
        "--arena-every", FAST ? "1" : "3", "--arena-ms", FAST ? "2000" : "15000",
        "--adv-every", "999", "--early-stop-stale", "0", "--threads", String(THREADS),
      ], DRY_RUN);
      saveState("B");
    } else if (st === "C1") {
      console.log(`\n--- STAGE C1: GOING-2ND RAMP TIER 1 (Crippled & 1-Boss Half-Boards) ---`);
      runNodeScript("scripts/alphazero-going-second.mjs", [
        "--deck", DECK_ID, "--model-tag", tagC,
        "--init-from", path.relative(ROOT, stageBModelBest),
        "--curriculum", "c1", "--worlds", "4",
        "--gens", FAST ? "2" : "12", "--hands-per-gen", FAST ? "4" : "14",
        "--ms", FAST ? "2000" : "20000", "--arena-every", FAST ? "1" : "2",
        "--arena-boards", FAST ? "6" : "16", "--arena-ms", FAST ? "2000" : "10000",
        "--epochs", "1", "--lr", "0.0004", "--threads", String(THREADS),
      ], DRY_RUN);
      saveState("C1");
    } else if (st === "C2") {
      console.log(`\n--- STAGE C2: GOING-2ND RAMP TIER 2 (2-Boss & Floodgates) ---`);
      if (!DRY_RUN && fs.existsSync(stageCModelBest)) {
        fs.copyFileSync(stageCModelBest, stageCModel);
      }
      runNodeScript("scripts/alphazero-going-second.mjs", [
        "--deck", DECK_ID, "--model-tag", tagC,
        "--init-from", path.relative(ROOT, stageCModelBest),
        "--curriculum", "c2", "--worlds", "4",
        "--gens", FAST ? "2" : "16", "--hands-per-gen", FAST ? "4" : "16",
        "--ms", FAST ? "2000" : "25000", "--arena-every", FAST ? "1" : "2",
        "--arena-boards", FAST ? "6" : "16", "--arena-ms", FAST ? "2000" : "10000",
        "--epochs", "1", "--lr", "0.0004", "--threads", String(THREADS),
      ], DRY_RUN);
      saveState("C2");
    } else if (st === "C3") {
      console.log(`\n--- STAGE C3: GOING-2ND RAMP TIER 3 (Full Dec 2026 Tier 1-3 Meta) ---`);
      if (!DRY_RUN && fs.existsSync(stageCModelBest)) {
        fs.copyFileSync(stageCModelBest, stageCModel);
      }
      runNodeScript("scripts/alphazero-going-second.mjs", [
        "--deck", DECK_ID, "--model-tag", tagC,
        "--init-from", path.relative(ROOT, stageCModelBest),
        "--curriculum", "c3", "--worlds", "4",
        "--gens", FAST ? "2" : "30", "--hands-per-gen", FAST ? "4" : "16",
        "--ms", FAST ? "2000" : "35000", "--arena-every", FAST ? "1" : "2",
        "--arena-boards", FAST ? "6" : "16", "--arena-ms", FAST ? "2000" : "12000",
        "--epochs", "1", "--lr", "0.00035", "--threads", String(THREADS),
      ], DRY_RUN);
      saveState("C3");
    } else if (st === "D") {
      console.log(`\n--- STAGE D: UNIFIED GOING-1ST + GOING-2ND DECKLIST OPTIMIZER${DISCOVER_TECH ? " (+D2 TECH DISCOVERY)" : ""} ---`);
      const dArgs = [
        "--deck", DECK_ID,
        "--g1-model", path.relative(ROOT, stageBModelBest),
        "--g2-model", path.relative(ROOT, stageCModelBest),
        "--optimize",
        "--rounds", FAST ? "1" : "6",
        "--hands", FAST ? "3" : "10",
        "--ms", FAST ? "2000" : "6000",
        "--threads", String(THREADS),
        "--out", outOptDeck,
      ];
      if (DISCOVER_TECH) dArgs.push("--discover-tech");
      if (TECH_POOL) dArgs.push("--tech-pool", TECH_POOL);
      runNodeScript("scripts/optimize-decklist.mjs", dArgs, DRY_RUN);
      saveState("D");
    }
  }

  console.log(`\n=== UNIVERSAL PIPELINE COMPLETE (${DECK_ID} [${TAG_PREFIX}]) ===`);
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
