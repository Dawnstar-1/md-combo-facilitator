// Interactive Sandbox & Turn-2 Interruption Verifier for Full-Tree Report Combos
// Usage:
//   node scripts/sandbox-verify.mjs --combo "Genni, the Maid of Endymion"
//   node scripts/sandbox-verify.mjs --combo "Genni, the Maid of Endymion" --export-lua
//   node scripts/sandbox-verify.mjs --list

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzeDeckForOcg } from "../src/ocg-card-analyzer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SOLVER_EXE = path.join(ROOT, "native", "ocg_live_solver.exe");
const PUZZLES_DIR = path.join(ROOT, "data", "puzzles");

const args = process.argv.slice(2);
function getFlag(name, def) {
  const idx = args.indexOf("--" + name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : def;
}
const hasFlag = (name) => args.includes("--" + name);

const DECK_ID = getFlag("deck", "witchcrafter-endymion");
const COMBO_QUERY = getFlag("combo", "");
const EXPORT_LUA = hasFlag("export-lua");
const LIST_ONLY = hasFlag("list");
const BATCH_MODE = hasFlag("batch");

const reportPath = path.join(ROOT, "data", "reports", `${DECK_ID}-full-tree.json`);
const deckPath = path.join(ROOT, "data", "decks", `${DECK_ID}.json`);
if (!fs.existsSync(reportPath)) {
  console.error(`Report not found: ${reportPath}`);
  process.exit(1);
}

const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
const deck = JSON.parse(fs.readFileSync(deckPath, "utf8"));
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};

const nameToId = new Map();
for (const [id, c] of Object.entries(ocgCards)) {
  if (c?.n) nameToId.set(c.n.toLowerCase(), Number(id));
}
for (const c of [...(deck.mainDeck || []), ...(deck.extraDeck || [])]) {
  nameToId.set(c.name.toLowerCase(), c.id);
}

const allEntries = [];
for (const [phase, bucket] of [
  ["1-Card", report.oneCard],
  ["1.5-Card", report.onePointFiveCard],
  ["2-Card", report.twoCard],
  ["Fuwalos", report.fuwalos],
  ["HT-Pivot", report.htPivots],
]) {
  for (const [k, v] of Object.entries(bucket || {})) {
    allEntries.push({ phase, key: k, data: v });
  }
}

if (BATCH_MODE) {
  const targets = allEntries.filter((e) => (e.data.bestInt || 0) > 0 && Array.isArray(e.data.replayResponsesBase64) && e.data.replayResponsesBase64.length > 0 && Array.isArray(e.data.handIds) && e.data.handIds.length > 0);
  console.log(`=== BATCH SANDBOX AUDIT: ${targets.length} combos with replay data ===`);
  const mainDeckIds = [];
  const extraDeckIds = [];
  for (const c of deck.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) mainDeckIds.push(c.id);
  for (const c of deck.extraDeck || []) for (let i = 0; i < (c.count || 1); i++) extraDeckIds.push(c.id);
  const deckProfile = analyzeDeckForOcg(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
  const SYSTEM_IDS = [12580477, 55144522, 53129443, 83764718, 19613556, 70095154, 32909498, 89631139, 14558127, 10045474, 27204311, 94145021, 23434538, 42141493, 84192580, 59438930, 26932788];
  const allIds = new Set([...mainDeckIds, ...extraDeckIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
  const cardsSubset = {};
  const scriptsSubset = {};
  for (const id of allIds) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }
  const proc = spawn(SOLVER_EXE, [ROOT, "--daemon"], { windowsHide: true });
  let buf = "", pending = null, runId = 0;
  proc.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const snap = JSON.parse(line);
        if (pending && snap.type === "snapshot" && snap.runId === pending.runId && snap.done) {
          const r = pending.resolve; pending = null; r(snap);
        }
      } catch {}
    }
  });
  const verifyOne = (e) => new Promise((resolve) => {
    runId++;
    pending = { runId, resolve };
    proc.stdin.write(JSON.stringify({
      cmd: "solve", runId, resetTT: true, mainDeck: mainDeckIds, extraDeck: extraDeckIds,
      hand: e.data.handIds, prefixResponsesBase64: e.data.replayResponsesBase64,
      committedMacroSteps: (e.data.steps || []).length, oppHandtraps: [],
      maxDepth: 4, threads: 2, maxMs: 1000, streamCheckpointsMs: [1000],
      cardsSubset, scriptsSubset, deckProfile,
    }) + "\n");
  });
  (async () => {
    const audit = [];
    let verified = 0, mismatched = 0;
    for (let i = 0; i < targets.length; i++) {
      const e = targets[i];
      const snap = await verifyOne(e);
      const best = (snap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
      const liveInt = best?.bestInt ?? 0;
      const ok = liveInt >= e.data.bestInt;
      if (ok) verified++; else mismatched++;
      audit.push({ phase: e.phase, key: e.key, reportedInt: e.data.bestInt, liveInt, ok, endHand: (snap.rootBoard?.hand || []).filter((n) => n !== "Javelin Beetle"), summary: best?.summary || e.data.summary });
      if (!ok || (i + 1) % 25 === 0 || i + 1 === targets.length) {
        console.log(`  [${i + 1}/${targets.length}] ${ok ? "OK" : "MISMATCH"} [${e.phase}] ${e.key}: reported=${e.data.bestInt} vs live=${liveInt}`);
      }
    }
    proc.kill();
    const outPath = path.join(ROOT, "data", "reports", `${DECK_ID}-sandbox-audit.json`);
    fs.writeFileSync(outPath, JSON.stringify({ total: targets.length, verified, mismatched, audit }, null, 2));
    console.log(`\nBATCH AUDIT DONE: ${verified}/${targets.length} verified OK, ${mismatched} mismatches.\nSaved to: ${outPath}`);
    process.exit(0);
  })();
} else if (LIST_ONLY || !COMBO_QUERY) {
  console.log(`Available combos in ${path.basename(reportPath)} (${allEntries.length} total):`);
  for (const e of allEntries.slice(0, 40)) {
    console.log(`  [${e.phase}] "${e.key}" => ${e.data.bestInt} INT | ${e.data.summary}`);
  }
  if (allEntries.length > 40) console.log(`  ... and ${allEntries.length - 40} more. Pass --combo "<name>" to verify one.`);
  process.exit(0);
}

const q = COMBO_QUERY.toLowerCase();
const match = allEntries.find((e) => e.key.toLowerCase() === q)
  || allEntries.find((e) => e.key.toLowerCase().includes(q));
if (!match) {
  console.error(`No combo matching "${COMBO_QUERY}" found in ${reportPath}`);
  process.exit(1);
}

const d = match.data;
console.log(`\n=== SANDBOX VERIFY: [${match.phase}] ${match.key} ===`);
console.log(`Reported: ${d.bestInt} INT | Score: ${d.bestScore} | Opp Draws: ${d.oppDraws || 0} | Meta Win%: ${d.metaWinPct || "?"}%`);
console.log(`Summary:  ${d.summary}`);
console.log(`\n--- COMBO STEPS (${(d.steps || []).length}) ---`);
(d.steps || []).forEach((s, i) => console.log(`  ${i + 1}. ${s}`));

console.log(`\n--- FINAL ENDBOARD STATE ---`);
console.log(`  MZone: ${(d.zones || []).join(", ") || "(empty)"}`);
console.log(`  SZone: ${(d.endSZone || []).join(", ") || "(empty)"}`);
console.log(`  Hand:  ${(d.endHand || []).join(", ") || "(empty — only Javelin Beetle blanks)"}`);
console.log(`  GY:    ${(d.endGY || []).join(", ") || "(empty)"}`);

function resolveCardId(label) {
  const clean = label.replace(/@.*$/, "").replace(/\s*\(.*\)$/, "").trim().toLowerCase();
  return nameToId.get(clean) || 0;
}

if (EXPORT_LUA) {
  fs.mkdirSync(PUZZLES_DIR, { recursive: true });
  const slug = match.key.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "").slice(0, 60);
  const luaPath = path.join(PUZZLES_DIR, `${slug}.lua`);
  const lines = [
    `-- Sandbox Interruption Test: [${match.phase}] ${match.key}`,
    `-- Copy this file into C:\\ProjectIgnis\\single\\ and open it in EDOPro Puzzle Mode!`,
    `Debug.SetAIName("Turn-2 Cyber Dragon / Fenrir Sandbox")`,
    `Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI, 5)`,
    `Debug.SetPlayerInfo(0, 8000, 0, 0)`,
    `Debug.SetPlayerInfo(1, 8000, 0, 0)`,
    ``,
    `-- Your Endboard (Player 0)`,
  ];
  let mSeq = 0;
  for (const z of d.zones || []) {
    const id = resolveCardId(z);
    if (!id) continue;
    const isEmz = /@EMZ-L/i.test(z) ? 5 : /@EMZ-R/i.test(z) ? 6 : mSeq++;
    lines.push(`Debug.AddCard(${id}, 0, 0, LOCATION_MZONE, ${isEmz}, POS_FACEUP_ATTACK) -- ${z}`);
  }
  let sSeq = 0;
  for (const s of d.endSZone || []) {
    const id = resolveCardId(s);
    if (!id) continue;
    lines.push(`Debug.AddCard(${id}, 0, 0, LOCATION_SZONE, ${sSeq++}, POS_FACEDOWN) -- ${s}`);
  }
  for (const h of d.endHand || []) {
    const id = resolveCardId(h);
    if (!id) continue;
    lines.push(`Debug.AddCard(${id}, 0, 0, LOCATION_HAND, 0, POS_FACEDOWN) -- ${h}`);
  }
  for (const g of d.endGY || []) {
    const id = resolveCardId(g);
    if (!id) continue;
    lines.push(`Debug.AddCard(${id}, 0, 0, LOCATION_GRAVE, 0, POS_FACEUP) -- ${g}`);
  }
  for (const ex of deck.extraDeck || []) {
    for (let i = 0; i < (ex.count || 1); i++) {
      lines.push(`Debug.AddCard(${ex.id}, 0, 0, LOCATION_EXTRA, 0, POS_FACEDOWN) -- ${ex.name}`);
    }
  }
  lines.push(
    ``,
    `-- Opponent Turn-2 Probe Hand (Cyber Dragon, Kashtira Fenrir, Pot of Greed, Raigeki, Monster Reborn)`,
    `Debug.AddCard(70095154, 1, 1, LOCATION_HAND, 0, POS_FACEDOWN) -- Cyber Dragon`,
    `Debug.AddCard(32909498, 1, 1, LOCATION_HAND, 0, POS_FACEDOWN) -- Kashtira Fenrir`,
    `Debug.AddCard(55144522, 1, 1, LOCATION_HAND, 0, POS_FACEDOWN) -- Pot of Greed`,
    `Debug.AddCard(12580477, 1, 1, LOCATION_HAND, 0, POS_FACEDOWN) -- Raigeki`,
    `Debug.AddCard(83764718, 1, 1, LOCATION_HAND, 0, POS_FACEDOWN) -- Monster Reborn`,
    `Debug.ReloadFieldEnd()`,
    `aux.BeginPuzzle()`,
    ``
  );
  fs.writeFileSync(luaPath, lines.join("\n"), "utf8");
  console.log(`\nExported EDOPro Sandbox Puzzle to:\n  ${luaPath}`);
  console.log(`(Copy into C:\\ProjectIgnis\\single\\ to play-test Turn 2 interactively in EDOPro!)`);
}

// Run live ocgcore.dll Turn-2 replay verification if replayResponsesBase64 is present
if (Array.isArray(d.replayResponsesBase64) && d.replayResponsesBase64.length > 0 && Array.isArray(d.handIds) && d.handIds.length > 0) {
  console.log(`\n--- RUNNING LIVE OCGCORE.DLL TURN-2 INTERRUPTION STRESS TEST ---`);
  const mainDeckIds = [];
  const extraDeckIds = [];
  for (const c of deck.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) mainDeckIds.push(c.id);
  for (const c of deck.extraDeck || []) for (let i = 0; i < (c.count || 1); i++) extraDeckIds.push(c.id);
  const deckProfile = analyzeDeckForOcg(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);
  const SYSTEM_IDS = [12580477, 55144522, 53129443, 83764718, 19613556, 70095154, 32909498, 89631139, 14558127, 10045474, 27204311, 94145021, 23434538, 42141493, 84192580, 59438930, 26932788];
  const allIds = new Set([...mainDeckIds, ...extraDeckIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
  const cardsSubset = {};
  const scriptsSubset = {};
  for (const id of allIds) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }

  const proc = spawn(SOLVER_EXE, [ROOT, "--daemon"], { windowsHide: true });
  let buf = "";
  proc.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const snap = JSON.parse(line);
        if (snap.type === "snapshot" && snap.done) {
          const best = (snap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
          console.log(`  Live Turn-2 Verified: ${best?.bestInt ?? 0} INT | ${best?.summary || "(none)"}`);
          console.log(`  Root Hand After Replay: ${(snap.rootBoard?.hand || []).filter((n) => n !== "Javelin Beetle").join(", ") || "(empty)"}`);
          console.log(`  Root MZone After Replay: ${(snap.rootBoard?.mzone || []).join(", ") || "(empty)"}`);
          console.log(`  Root SZone After Replay: ${(snap.rootBoard?.szone || []).join(", ") || "(empty)"}`);
          proc.kill();
        }
      } catch {}
    }
  });
  proc.stdin.write(JSON.stringify({
    cmd: "solve",
    runId: 1,
    resetTT: true,
    mainDeck: mainDeckIds,
    extraDeck: extraDeckIds,
    hand: d.handIds,
    prefixResponsesBase64: d.replayResponsesBase64,
    committedMacroSteps: (d.steps || []).length,
    oppHandtraps: [],
    maxDepth: 4,
    threads: 2,
    maxMs: 1500,
    streamCheckpointsMs: [1500],
    cardsSubset,
    scriptsSubset,
    deckProfile,
  }) + "\n");
} else {
  console.log(`\n(Tip: Re-run full-tree-explorer.mjs to populate replayResponsesBase64 for automatic Turn-2 replay.)`);
}
