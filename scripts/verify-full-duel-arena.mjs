// Step 5B Tier 2C: Full-Duel Reactive Arena Verification
// Tests real 2-player multi-turn ocgcore.dll duels, counterfactual ACT-vs-PASS sample export (288-dim / 32-dim),
// az_trainer.exe init-universal react + train, and live reactMode="az" inference.
//
// Usage: node scripts/verify-full-duel-arena.mjs

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildMergedSolverProfile } from "../src/universal-deck-profiler.mjs";
import { buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ARENA_EXE = path.join(ROOT, "native", "ocg_full_duel_arena_v1.exe");
const TRAINER_EXE = path.join(ROOT, "native", "az_trainer.exe");
const G1_MODEL = path.join(ROOT, "data", "models", "universal-az-g1.best.json");
const G2_MODEL = path.join(ROOT, "data", "models", "universal-az-g2.best.json");

const SYSTEM_IDS = [
  14558127, 23434538, 10045474, 42141493, 94145021, 97268402,
  59438930, 84192580, 27204311, 73642296, 65681983, 24299458,
  29301450, 40366667, 38814750, 49036338,
];

let passed = 0, failed = 0;
function check(label, ok, detail = "") {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` (${detail})` : ""}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` (${detail})` : ""}`); }
}

const ocgCardsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8"));
const ocgCards = ocgCardsRaw.cards || ocgCardsRaw;
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8"));

function loadDeckBundle(slug) {
  const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "decks", `${slug}.json`), "utf8"));
  const mainDeck = [], extraDeck = [];
  for (const c of deck.mainDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) mainDeck.push(Number(c.id));
  for (const c of deck.extraDeck || []) for (let i = 0; i < Number(c.count ?? 1); i++) extraDeck.push(Number(c.id));
  const { deckProfile } = buildMergedSolverProfile(mainDeck, extraDeck, ocgCards, ocgScripts);
  return { slug, mainDeck, extraDeck, deckProfile };
}

function buildSharedAssets(bundles) {
  const allIds = new Set(SYSTEM_IDS);
  for (const b of bundles) {
    for (const id of b.mainDeck) allIds.add(id);
    for (const id of b.extraDeck) allIds.add(id);
    for (const id of b.deckProfile.relatedIds || []) allIds.add(Number(id));
  }
  const cardsSubset = {}, scriptsSubset = {};
  for (const id of allIds) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }
  const oppProfiles = buildOppProfilesMap([...allIds], ocgCards, ocgScripts);
  return { cardsSubset, scriptsSubset, oppProfiles };
}

function runArenaBatch(reqs) {
  return new Promise((resolve, reject) => {
    const child = spawn(ARENA_EXE, [ROOT, "--daemon"], { cwd: ROOT, windowsHide: true });
    let buf = "";
    const results = new Array(reqs.length);
    let idx = 0;
    const sendNext = () => {
      if (idx >= reqs.length) {
        try { child.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n"); } catch {}
        return;
      }
      child.stdin.write(JSON.stringify({ ...reqs[idx], cmd: "duel", runId: idx }) + "\n");
      idx++;
    };
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error("Arena daemon timeout")); }, 120000);
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        if (obj.type === "ready") { sendNext(); }
        else if (obj.type === "duel_result") {
          results[obj.runId] = obj;
          if (results.filter(Boolean).length === reqs.length) {
            clearTimeout(timer);
            try { child.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n"); } catch {}
            resolve(results);
          } else { sendNext(); }
        } else if (obj.type === "error") {
          clearTimeout(timer);
          try { child.kill(); } catch {}
          reject(new Error(`Arena error: ${obj.error}`));
        }
      }
    });
    child.stderr.on("data", () => {});
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

async function main() {
  const t0 = Date.now();
  console.log("=== TIER 2C: FULL-DUEL REACTIVE ARENA VERIFICATION ===");
  check("Native arena exe exists", fs.existsSync(ARENA_EXE), path.basename(ARENA_EXE));
  check("Native trainer exe exists", fs.existsSync(TRAINER_EXE), path.basename(TRAINER_EXE));

  const maliss = loadDeckBundle("maliss-ydk");
  const ryzeal = loadDeckBundle("ryzeal-ydk");
  const branded = loadDeckBundle("branded-despia-ydk");
  const blueEyes = loadDeckBundle("blue-eyes-primite-ydk");
  const unchained = loadDeckBundle("meta-dc-dec2026-unchained-fiendsmith");
  const pendulum = loadDeckBundle("supreme-king-pendulum-ydk");
  const assets = buildSharedAssets([maliss, ryzeal, branded, blueEyes, unchained, pendulum]);

  const matchups = [
    [maliss, ryzeal, 20270501],
    [branded, blueEyes, 20270502],
    [unchained, pendulum, 20270503],
  ];
  const reqs = matchups.map(([p0, p1, seed]) => ({
    ...assets,
    seed,
    maxTurns: 4,
    exportReactSamples: true,
    counterfactualBudget: 3,
    p0: { mainDeck: p0.mainDeck, extraDeck: p0.extraDeck, deckProfile: p0.deckProfile, g1ModelPath: G1_MODEL, g2ModelPath: G2_MODEL, reactMode: "counterfactual" },
    p1: { mainDeck: p1.mainDeck, extraDeck: p1.extraDeck, deckProfile: p1.deckProfile, g1ModelPath: G1_MODEL, g2ModelPath: G2_MODEL, reactMode: "counterfactual" },
  }));

  const results = await runArenaBatch(reqs);
  const allSamples = [];
  let anyTurn2OrChain = false;
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const lbl = `${matchups[i][0].slug} vs ${matchups[i][1].slug}`;
    const valid = r && r.turns >= 2 && Number.isFinite(r.duelScore) && Number.isFinite(r.p0LP) && Number.isFinite(r.p1LP);
    check(`Duel ${i + 1} valid (${lbl})`, valid, `turns=${r?.turns} winner=${r?.winner} LP=${r?.p0LP}/${r?.p1LP} score=${r?.duelScore} p1HT=${r?.p1HandtrapsFired} p0INT=${r?.p0InterruptsFired} cf=${(r?.reactSamples || []).length} (${r?.durationMs}ms)`);
    if (r.turns >= 2 || r.p1HandtrapsFired > 0 || r.p0InterruptsFired > 0) anyTurn2OrChain = true;
    for (const s of r.reactSamples || []) allSamples.push(s);
  }
  check("Multi-turn or reactive chains exercised", anyTurn2OrChain);
  check("Counterfactual react samples exported (>= 1)", allSamples.length >= 1, `n=${allSamples.length}`);
  if (allSamples.length > 0) {
    const s0 = allSamples[0];
    check("Sample schema 288-dim state / 32-dim action", s0.state?.length === 288 && s0.actFeats?.[0]?.length === 32 && s0.actProbs?.length === s0.actFeats?.length, `state=${s0.state?.length} act=${s0.actFeats?.[0]?.length} K=${s0.actProbs?.length}`);
  }

  // Init + Train temporary universal-az-react model and run 1 live AZ-piloted duel
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "az-react-verify-"));
  const tmpModel = path.join(tmpDir, "universal-az-react.json");
  const tmpSamples = path.join(tmpDir, "react-samples.jsonl");
  try {
    fs.writeFileSync(tmpSamples, allSamples.map((s) => JSON.stringify(s)).join("\n") + "\n");
    const initOut = execFileSync(TRAINER_EXE, ["init-universal", tmpModel, "128", "react"], { encoding: "utf8" });
    check("az_trainer init-universal react", /inputDim=288/.test(initOut) && fs.existsSync(tmpModel), initOut.trim().slice(0, 90));

    if (allSamples.length >= 1) {
      const trainOut = execFileSync(TRAINER_EXE, ["train", tmpModel, tmpSamples, "6", "0.002"], { encoding: "utf8" });
      check("az_trainer trains react model cleanly", /PolicyLoss=/.test(trainOut) && !/NaN|Infinity/i.test(trainOut), trainOut.trim().split("\n").pop());
      const trainedModel = JSON.parse(fs.readFileSync(tmpModel, "utf8"));
      const finite = trainedModel.W1.every(Number.isFinite) && trainedModel.Wa.every(Number.isFinite);
      check("Trained react model weights are finite", finite);
    }

    const [azRes] = await runArenaBatch([{
      ...assets,
      seed: 20270599,
      maxTurns: 4,
      exportReactSamples: false,
      p0: { mainDeck: maliss.mainDeck, extraDeck: maliss.extraDeck, deckProfile: maliss.deckProfile, g1ModelPath: G1_MODEL, g2ModelPath: G2_MODEL, reactModelPath: tmpModel, reactMode: "az" },
      p1: { mainDeck: ryzeal.mainDeck, extraDeck: ryzeal.extraDeck, deckProfile: ryzeal.deckProfile, g1ModelPath: G1_MODEL, g2ModelPath: G2_MODEL, reactModelPath: tmpModel, reactMode: "az" },
    }]);
    check("Live duel with reactMode='az' completes cleanly", azRes && azRes.turns >= 2 && Number.isFinite(azRes.duelScore), `turns=${azRes?.turns} winner=${azRes?.winner} score=${azRes?.duelScore}`);

    const [rollRes] = await runArenaBatch([{
      ...assets,
      seed: 20270599,
      maxTurns: 4,
      activeRollouts: 8,
      exportReactSamples: false,
      p0: { mainDeck: maliss.mainDeck, extraDeck: maliss.extraDeck, deckProfile: maliss.deckProfile, g1ModelPath: G1_MODEL, g2ModelPath: G2_MODEL, reactModelPath: tmpModel, reactMode: "az", activeRollouts: 8 },
      p1: { mainDeck: ryzeal.mainDeck, extraDeck: ryzeal.extraDeck, deckProfile: ryzeal.deckProfile, g1ModelPath: G1_MODEL, g2ModelPath: G2_MODEL, reactModelPath: tmpModel, reactMode: "az", activeRollouts: 8 },
    }]);
    check("Live duel with activeRollouts=8 completes cleanly", rollRes && rollRes.turns >= 2 && Number.isFinite(rollRes.duelScore), `turns=${rollRes?.turns} winner=${rollRes?.winner} score=${rollRes?.duelScore} T1INT=${rollRes?.p0T1BoardInt} (${rollRes?.durationMs}ms)`);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }

  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n=== FULL-DUEL ARENA VERIFY: ${passed} passed, ${failed} failed (${dt}s) ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => { console.error("FATAL:", err); process.exit(1); });
