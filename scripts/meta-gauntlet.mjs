// Witchcrafter-Zero Modern Meta Gauntlet (Dec 2026 Master Duel Meta Tier 1-3 Benchmark)
// Tests any trained Going-Second model across 8 live Tier 1-3 endboards using real ocgcore.dll
// and all 4 defender interruption timings: [0=Early, 1=Smart-Chokepoint, 2=Patient, 3=Tricky-Mixed].
//
// Usage:
//   node scripts/meta-gauntlet.mjs --model-tag v3-g2b --hands 3 --ms 8000
//   node scripts/meta-gauntlet.mjs --model-tag v3-g2b --matchup sacred-beast --hands 4 --ms 10000
//   node scripts/meta-gauntlet.mjs --model-tag v3-g2b --hands 3 --ms 8000 --drop-card "Forbidden Crown"

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildMergedSolverProfile } from "../src/universal-deck-profiler.mjs";
import { buildOppProfilesMap } from "../src/universal-interaction-decomposer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SOLVER_EXE = fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_3.exe"))
  ? path.join(ROOT, "native", "ocg_going_second_v3_3.exe")
  : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_2.exe"))
    ? path.join(ROOT, "native", "ocg_going_second_v3_2.exe")
    : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3_1.exe"))
      ? path.join(ROOT, "native", "ocg_going_second_v3_1.exe")
      : fs.existsSync(path.join(ROOT, "native", "ocg_going_second_v3.exe"))
        ? path.join(ROOT, "native", "ocg_going_second_v3.exe")
        : path.join(ROOT, "native", "ocg_going_second_v2.exe");

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const DECK_ID = getFlag("deck", "witchcrafter-endymion");
const MODEL_TAG = getFlag("model-tag", "v3-g2b");
const HANDS_PER_BOARD = Math.max(1, Number(getFlag("hands", "3")));
const MS_PER_GAME = Math.max(2000, Number(getFlag("ms", "8000")));
const MATCHUP_FILTER = getFlag("matchup", "all").toLowerCase();
const SEED = Number(getFlag("seed", "20261218"));
const THREADS = Math.max(1, Number(getFlag("threads", String(Math.min(6, Math.max(4, os.cpus().length))))));
const DROP_CARD = getFlag("drop-card", "").trim().toLowerCase();
const PURE_6_CARD = hasFlag("pure-6"); // If set, skip T1 HT trade and deal full 6-card Going-Second hands

const deckPath = path.join(ROOT, "data", "decks", `${DECK_ID}.json`);
const modelPath = path.join(ROOT, "data", "models", `${DECK_ID}-az-${MODEL_TAG}.best.json`);
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
const deck = JSON.parse(fs.readFileSync(deckPath, "utf8"));

const mainDeckIds = [], extraDeckIds = [];
const nameToId = new Map();
for (const c of deck.mainDeck) {
  if (DROP_CARD && c.name.toLowerCase() === DROP_CARD) continue;
  nameToId.set(c.name.toLowerCase(), c.id);
  for (let i = 0; i < (c.count || 1); i++) mainDeckIds.push(c.id);
}
for (const c of deck.extraDeck) {
  nameToId.set(c.name.toLowerCase(), c.id);
  for (let i = 0; i < (c.count || 1); i++) extraDeckIds.push(c.id);
}
const { deckProfile } = buildMergedSolverProfile(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);

function findId(nm) {
  const low = nm.toLowerCase();
  for (const [id, c] of Object.entries(ocgCards)) if ((c?.n || "").toLowerCase() === low && !c.al) return Number(id);
  for (const [id, c] of Object.entries(ocgCards)) if ((c?.n || "").toLowerCase() === low) return Number(id);
  return 0;
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

// Dec 2026 Master Duel Meta Tier 1-3 Authentic Endboards (auto-decomposed via ocgcore Lua scripts!)
function buildModernMetaSuite() {
  const id = findId;
  const ASH = 14558127;
  const IMPERM = 10045474;
  const SP = 29301450;
  const SPELL_FUEL = 70368879;

  return [
    {
      id: "branded-chaos",
      tier: "Tier 1/2 (#1)",
      name: "Branded Chaos Ritual",
      desc: "Mirrorjade + Magician of Dark Chaos - Black Chaos + Granguignol + Set Fallen & Virtuous + Set Branded in Red + Rindbrumm GY + Ash",
      board: {
        mzone: [
          { code: id("Mirrorjade the Iceblade Dragon"), def: false, overlays: [] },
          { code: id("Magician of Dark Chaos - Black Chaos"), def: false, overlays: [] },
          { code: id("Granguignol the Dusk Dragon"), def: false, overlays: [] },
        ].filter((m) => m.code),
        szone: [
          { code: id("The Fallen & The Virtuous"), faceDown: true },
          { code: id("Branded in Red"), faceDown: true },
        ].filter((s) => s.code),
        gy: [id("Fallen of Albaz"), id("Aluber the Jester of Despia"), id("Rindbrumm the Striking Dragon")].filter(Boolean),
        extra: [id("Albion the Branded Dragon"), id("Guardian Chimera"), id("Titaniklad the Ash Dragon"), id("Despian Quaeritis")].filter(Boolean),
        hand: [ASH],
      },
    },
    {
      id: "sacred-beast",
      tier: "Tier 2",
      name: "Sacred Beast",
      desc: "Varudras (2-mat Omni+Pop) + Thunder Dragon Colossus (Search Lock) + Chaotic Phantasmal Sacred Beasts + Set Thunderclap + Ash",
      board: {
        mzone: [
          { code: id("Varudras, the Final Bringer of the End Times"), def: false, overlays: [id("Raviel, Lord of Phantasms"), id("Hamon, Lord of Striking Thunder")].filter(Boolean) },
          { code: id("Thunder Dragon Colossus"), def: true, overlays: [] },
          { code: id("The Chaotic Phantasmal Sacred Beasts"), def: false, overlays: [] },
        ].filter((m) => m.code),
        szone: [
          { code: id("Sacred Beasts Thunderclap"), faceDown: true },
        ].filter((s) => s.code),
        gy: [id("Raviel, Lord of Phantasms"), id("Hamon, Lord of Striking Thunder"), id("Uria, Lord of Searing Flames")].filter(Boolean),
        extra: [SP],
        hand: [ASH],
      },
    },
    {
      id: "yummy",
      tier: "Tier 2",
      name: "Yummy",
      desc: "Herald of the Arc Light (Omni+GY Banish) + Baronne de Fleur + Spright Elf + Cooky★Yummy Way + Set Yummy☆Surprise + Set Imperm + Ash",
      board: {
        mzone: [
          { code: id("Herald of the Arc Light"), def: true, overlays: [] },
          { code: id("Baronne de Fleur"), def: false, overlays: [] },
          { code: id("Spright Elf"), def: false, overlays: [] },
          { code: id("Cooky★Yummy Way"), def: false, overlays: [] },
        ].filter((m) => m.code),
        szone: [
          { code: id("Yummy☆Surprise"), faceDown: true },
          { code: IMPERM, faceDown: true },
        ].filter((s) => s.code),
        gy: [id("Cupsy★Yummy Way"), id("Lollipo★Yummy Way")].filter(Boolean),
        extra: [SP, id("Yummy★Snatchy")].filter(Boolean),
        hand: [ASH],
      },
    },
    {
      id: "blitzclique",
      tier: "Tier 3",
      name: "Blitzclique",
      desc: "Thunder Dragon Colossus (Search Lock) + Juraishin + Baronne de Fleur + S:P + Set Blitzclique Return Stroke + Ash",
      board: {
        mzone: [
          { code: id("Thunder Dragon Colossus"), def: true, overlays: [] },
          { code: id("Juraishin, the Cursed Thunder God"), def: false, overlays: [] },
          { code: id("Baronne de Fleur"), def: false, overlays: [] },
          { code: SP, def: false, overlays: [] },
        ].filter((m) => m.code),
        szone: [
          { code: id("Blitzclique Return Stroke"), faceDown: true },
        ].filter((s) => s.code),
        gy: [id("Blitzclique Alternator")].filter(Boolean),
        extra: [],
        hand: [ASH],
      },
    },
    {
      id: "unchained",
      tier: "Tier 3",
      name: "Unchained",
      desc: "Unchained Soul of Rage + D/D/D Wave High King Caesar (2-mat) + Set Escape + Set Chamber + Yama GY + Ash",
      board: {
        mzone: [
          { code: id("Unchained Soul of Rage"), def: false, overlays: [] },
          { code: id("D/D/D Wave High King Caesar"), def: false, overlays: [id("Unchained Soul of Sharvara") || 60764609, id("Unchained Soul of Shyama") || 28803166].filter(Boolean) },
        ].filter((m) => m.code),
        szone: [
          { code: id("Escape of the Unchained"), faceDown: true },
          { code: id("Abominable Chamber of the Unchained"), faceDown: true },
        ].filter((s) => s.code),
        gy: [id("Unchained Soul Lord of Yama")].filter(Boolean),
        extra: [SP, id("Unchained Soul of Anguish")].filter(Boolean),
        hand: [ASH],
      },
    },
    {
      id: "dracotail",
      tier: "Tier 3",
      name: "Dracotail",
      desc: "Dracotail Arthalion + Dracotail Gulamel + Set Dracotail Flame + Set Horn + Set Sting + GY trio + Ash",
      board: {
        mzone: [
          { code: id("Dracotail Arthalion"), def: false, overlays: [] },
          { code: id("Dracotail Gulamel"), def: false, overlays: [] },
        ].filter((m) => m.code),
        szone: [
          { code: id("Dracotail Flame"), faceDown: true },
          { code: id("Dracotail Horn"), faceDown: true },
          { code: id("Dracotail Sting"), faceDown: true },
        ].filter((s) => s.code),
        gy: [id("Dracotail Lukias"), id("Dracotail Urgula"), id("Dracotail Faimena")].filter(Boolean),
        extra: [],
        hand: [ASH],
      },
    },
    {
      id: "rikka",
      tier: "Tier 3",
      name: "Rikka",
      desc: "Hyperyton (2-mat Spell+Mon) + Benghalancer + Teardrop (2-mat) + Rikka Konkon + Set Rikka Sheet + Rikka Princess GY + Ash",
      board: {
        mzone: [
          { code: id("Sacred Tree Beast, Hyperyton"), def: false, overlays: [SPELL_FUEL, id("Rikka Princess")].filter(Boolean) },
          { code: id("Benghalancer the Resurgent"), def: false, overlays: [] },
          { code: id("Teardrop the Rikka Queen"), def: false, overlays: [id("Rikka Princess"), id("Rikka Petal") || id("Rikka Princess")].filter(Boolean) },
        ].filter((m) => m.code),
        szone: [
          { code: id("Rikka Konkon"), faceDown: false },
          { code: id("Rikka Sheet"), faceDown: true },
        ].filter((s) => s.code),
        gy: [id("Rikka Princess")].filter(Boolean),
        extra: [],
        hand: [ASH],
      },
    },
    {
      id: "mitsurugi",
      tier: "Popular (3.7%)",
      name: "Mitsurugi Chaos Ritual",
      desc: "Ame no Murakumo + Futsu no Mitama + S:P Little Knight + Set Mitsurugi Great Purification + Ash + Discard Fuel",
      board: {
        mzone: [
          { code: id("Ame no Murakumo no Mitsurugi"), def: false, overlays: [] },
          { code: id("Futsu no Mitama no Mitsurugi"), def: true, overlays: [] },
          { code: SP, def: false, overlays: [] },
        ].filter((m) => m.code),
        szone: [
          { code: id("Mitsurugi Great Purification"), faceDown: true },
        ].filter((s) => s.code),
        gy: [id("Skull Archfiend of Chaos")].filter(Boolean),
        extra: [],
        hand: [ASH, SPELL_FUEL],
      },
    },
  ];
}

// Realistic 6-card Opening Hand generator (draws real hands from your actual deck with >= 2 playable non-HT engine cards so we test real games, not pure 5-HT bricks)
const NON_ENGINE_HTS = new Set([14558127, 94145021, 59438930, 73642296, 27204311, 97268402, 70088809, 23434538, 42141493, 84192580]);
function dealRealisticHand(rng) {
  for (let tries = 0; tries < 25; tries++) {
    const pool = [...mainDeckIds];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const h6 = pool.slice(0, 6);
    if (PURE_6_CARD) return h6;
    // Against a FULL Turn-1 meta endboard, realistic hands have 0-1 HTs (if you opened 2+ HTs they wouldn't have full combo!)
    const htCnt = h6.slice(0, 5).filter((c) => NON_ENGINE_HTS.has(c)).length;
    if (htCnt <= 1) return h6;
  }
  return mainDeckIds.slice(0, 6);
}

async function main() {
  if (!fs.existsSync(modelPath)) {
    console.error(`Model not found: ${modelPath}`);
    process.exit(1);
  }
  const allSuite = buildModernMetaSuite();
  const suite = MATCHUP_FILTER === "all"
    ? allSuite
    : allSuite.filter((m) => m.id.includes(MATCHUP_FILTER) || m.name.toLowerCase().includes(MATCHUP_FILTER));
  if (suite.length === 0) {
    console.error(`No matchup matched "${MATCHUP_FILTER}". Available: ${allSuite.map((m) => m.id).join(", ")}`);
    process.exit(1);
  }

  console.log(`=== WITCHCRAFTER-ZERO MODERN META GAUNTLET (Dec 2026 Tier 1-3) ===`);
  console.log(`Model: ${path.basename(modelPath)} | Deck: ${deck.name} (${mainDeckIds.length} Main${DROP_CARD ? `, dropped "${DROP_CARD}"` : ""})`);
  console.log(`Matchups: ${suite.length} | Hands/Matchup: ${HANDS_PER_BOARD} | Budget: ${MS_PER_GAME}ms/hand | 4 Defender Timings [Early, Smart, Patient, Tricky]`);

  const proc = spawn(SOLVER_EXE, [ROOT, "--daemon"], { windowsHide: true });
  let buf = "", pending = null, readyRes;
  const readyP = new Promise((r) => { readyRes = r; });
  proc.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const o = JSON.parse(line);
        if (o.type === "ready" && readyRes) { readyRes(); readyRes = null; }
        else if (pending && o.type === "g2_snapshot" && o.done) {
          const fn = pending; pending = null; fn(o);
        }
      } catch {}
    }
  });
  await readyP;

  const rng = makeRng(SEED);
  // Pre-deal identical hands per slot across matchups if desired, or fresh seeded hands per matchup
  const summaryRows = [];
  let totCrownHands = 0, totCrownAct = 0, totCrownSet = 0;
  let totTimings = [0, 0, 0, 0], totTimingCnt = 0;

  let runId = 0;
  for (const m of suite) {
    const allOppIds = new Set([...(m.board.gy || []), ...(m.board.extra || []), ...(m.board.hand || [])]);
    for (const mon of m.board.mzone) {
      allOppIds.add(mon.code);
      for (const ov of mon.overlays || []) allOppIds.add(ov);
      for (const eq of mon.equips || []) allOppIds.add(eq);
    }
    for (const st of m.board.szone) allOppIds.add(st.code);
    const oppProfiles = buildOppProfilesMap([...allOppIds], ocgCards, ocgScripts);
    const worlds = [0, 1, 2, 3].map((pat) => ({ ...m.board, defenderPatience: pat }));

    let sumEv = 0, sumOtk = 0, sumClr = 0, sumMp2 = 0;
    const timingSums = [0, 0, 0, 0];
    let bestGame = null;
    const firedSet = new Set();

    console.log(`\n--- [${m.tier}] ${m.name} (${m.desc}) ---`);
    for (let h = 0; h < HANDS_PER_BOARD; h++) {
      runId++;
      const handIds = dealRealisticHand(rng);
      const handNames = handIds.map((cid) => ocgCards[String(cid)]?.n || `#${cid}`);
      const hasCrown = handNames.some((n) => n === "Forbidden Crown");

      const snap = await new Promise((resolve) => {
        pending = resolve;
        proc.stdin.write(JSON.stringify({
          runId, mainDeck: mainDeckIds, extraDeck: extraDeckIds, hand: handIds,
          worldOppBoards: worlds, oppProfiles, deckProfile,
          deckSeeds: [101 + runId * 17, 202 + runId * 19, 303 + runId * 23, 404 + runId * 29],
          maxMs: MS_PER_GAME, threads: THREADS, azCPuct: 1.65, exportAzSamples: false, azModelPath: modelPath,
        }) + "\n");
      });

      const b = snap.best || {};
      const ws = snap.worldScores || [0, 0, 0, 0];
      sumEv += Number(snap.evScore || 0);
      sumOtk += Number(snap.otkRate || 0);
      sumClr += Number(snap.clearRate || 0);
      sumMp2 += Number(snap.avgMp2Int || 0);
      for (let t = 0; t < 4; t++) {
        timingSums[t] += Number(ws[t] || 0);
        totTimings[t] += Number(ws[t] || 0);
      }
      totTimingCnt++;
      for (const f of b.baitedOppCards || []) firedSet.add(f);

      if (hasCrown) {
        totCrownHands++;
        const stps = b.steps || [];
        if (stps.some((s) => s.includes("Activate Forbidden Crown"))) totCrownAct++;
        else if (stps.some((s) => s.includes("Set Forbidden Crown"))) totCrownSet++;
      }

      if (!bestGame || Number(snap.evScore || 0) > Number(bestGame.snap.evScore || 0)) {
        bestGame = { handNames, snap, b };
      }

      console.log(`  Hand ${h + 1}: [${handNames.join(", ")}]`);
      console.log(`    => ${snap.verdict} | EV=${snap.evScore} (Early=${ws[0]}, Smart=${ws[1]}, Patient=${ws[2]}, Tricky=${ws[3]}) | OTK=${Math.round((snap.otkRate || 0) * 100)}% | Clr=${Math.round((snap.clearRate || 0) * 100)}% | MP2=${snap.avgMp2Int} (${snap.rollouts}r)`);
      console.log(`    => Fired: ${(b.baitedOppCards || []).join(", ") || "(none)"} | End: ${b.endboardSummary || "(none)"} (OppRem=${b.oppRemainingCards}, OppLP=${b.oppLP})`);
    }

    const n = HANDS_PER_BOARD;
    const row = {
      name: m.name,
      tier: m.tier,
      avgEv: +(sumEv / n).toFixed(2),
      otkPct: Math.round((sumOtk / n) * 100),
      clrPct: Math.round((sumClr / n) * 100),
      avgMp2: +(sumMp2 / n).toFixed(2),
      early: +(timingSums[0] / n).toFixed(1),
      smart: +(timingSums[1] / n).toFixed(1),
      patient: +(timingSums[2] / n).toFixed(1),
      tricky: +(timingSums[3] / n).toFixed(1),
      fired: [...firedSet].join(", ") || "(none)",
      bestLine: (bestGame?.b?.steps || []).join(" -> "),
    };
    summaryRows.push(row);
    console.log(`  ★ Best Line vs ${m.name}: ${row.bestLine}`);
  }

  console.log(`\n==================== SUMMARY TABLE (${MODEL_TAG}) ====================`);
  console.log("Matchup                   | Tier        | Avg EV | OTK% | Clr% | MP2 | Early / Smart / Pat / Tricky | Disruptions Fired");
  for (const r of summaryRows) {
    console.log(
      `${r.name.padEnd(25)} | ${r.tier.padEnd(11)} | ${String(r.avgEv).padStart(6)} | ${String(r.otkPct + "%").padStart(4)} | ${String(r.clrPct + "%").padStart(4)} | ${String(r.avgMp2).padStart(3)} | ${String(r.early).padStart(5)} / ${String(r.smart).padStart(5)} / ${String(r.patient).padStart(4)} / ${String(r.tricky).padStart(6)} | ${r.fired}`
    );
  }
  const ovEv = +(summaryRows.reduce((a, r) => a + r.avgEv, 0) / summaryRows.length).toFixed(2);
  const ovOtk = Math.round(summaryRows.reduce((a, r) => a + r.otkPct, 0) / summaryRows.length);
  const ovClr = Math.round(summaryRows.reduce((a, r) => a + r.clrPct, 0) / summaryRows.length);
  const ovMp2 = +(summaryRows.reduce((a, r) => a + r.avgMp2, 0) / summaryRows.length).toFixed(2);
  console.log(`------------------------------------------------------------------------`);
  console.log(`OVERALL (${suite.length} matchups x ${HANDS_PER_BOARD} hands): Avg EV=${ovEv} | OTK=${ovOtk}% | Clear=${ovClr}% | Avg MP2=${ovMp2}`);
  console.log(`BY TIMING: Early=${(totTimings[0] / totTimingCnt).toFixed(2)} | Smart=${(totTimings[1] / totTimingCnt).toFixed(2)} | Patient=${(totTimings[2] / totTimingCnt).toFixed(2)} | Tricky=${(totTimings[3] / totTimingCnt).toFixed(2)}`);
  if (totCrownHands > 0) {
    console.log(`FORBIDDEN CROWN TELEMETRY (${totCrownHands} hands drawn): Activated=${totCrownAct} | Set for MP2=${totCrownSet} | Unused=${totCrownHands - totCrownAct - totCrownSet}`);
  }

  try { proc.stdin.write(JSON.stringify({ cmd: "quit" }) + "\n"); } catch {}
  proc.kill();
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
