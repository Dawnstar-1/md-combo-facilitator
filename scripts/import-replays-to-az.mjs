// Human Replay Imitation-Learning Importer for Witchcrafter-Zero
// Converts parsed Master Duel Duel Logs (data/replays/*/duel_clean.json) into
// AlphaZero (state, policy, value) training samples and gently seeds the model!
//
// Usage:
//   node scripts/import-replays-to-az.mjs --deck witchcrafter-endymion

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DECK_ID = process.argv.includes("--deck") ? process.argv[process.argv.indexOf("--deck") + 1] : "witchcrafter-endymion";
const MODEL_TAG = process.argv.includes("--model-tag") ? process.argv[process.argv.indexOf("--model-tag") + 1].trim() : "";
const tagSuffix = MODEL_TAG ? `-${MODEL_TAG}` : "";

const deckPath = path.join(ROOT, "data", "decks", `${DECK_ID}.json`);
const modelPath = path.join(ROOT, "data", "models", `${DECK_ID}-az${tagSuffix}.json`);
const bestModelPath = path.join(ROOT, "data", "models", `${DECK_ID}-az${tagSuffix}.best.json`);
const replayPath = path.join(ROOT, "data", "models", `${DECK_ID}-replay${tagSuffix}.jsonl`);
const humanOutPath = path.join(ROOT, "data", "models", `${DECK_ID}-human-imitation${tagSuffix}.jsonl`);
const trainerExe = path.join(ROOT, "native", "az_trainer.exe");
const replaysDir = path.join(ROOT, "data", "replays");

if (!fs.existsSync(modelPath)) {
  console.error(`Model not found: ${modelPath}`);
  process.exit(1);
}

const deckData = fs.existsSync(deckPath) ? JSON.parse(fs.readFileSync(deckPath, "utf8")) : { extraDeck: [] };
const initialExtra = (deckData.extraDeck || []).flatMap((c) => Array(c.count || 1).fill(c.name));
const model = JSON.parse(fs.readFileSync(modelPath, "utf8"));
const featureVersion = model.featureVersion || (model.inputDim >= ((model.cardVocab || []).length * 6 + 16) ? 2 : 1);
const cardIdx = new Map();
(model.cardVocab || []).forEach((n, i) => cardIdx.set(n.toLowerCase(), i));
const actionSet = new Set(model.actionVocab || []);
const C = (model.cardVocab || []).length;
const inputDim = model.inputDim || (featureVersion >= 2 ? (C * 6 + 16) : (C * 4 + 8));

function mapActionKey(ev, mzone, gy) {
  const name = ev.card;
  if (ev.action === "Normal Summon") return `NS:${name}`;
  if (ev.action === "Set") return `SET:${name}`;
  if (["Special Summon", "Fusion Summon", "Link Summon", "Xyz Summon", "Synchro Summon"].includes(ev.action)) {
    return `SP:${name}`;
  }
  if (ev.action === "Activate" || ev.action === "Apply Effect") {
    if (mzone.has(name) && actionSet.has(`ACT:${name}@4`)) return `ACT:${name}@4`;
    if (gy.has(name) && actionSet.has(`ACT:${name}@16`)) return `ACT:${name}@16`;
    if (actionSet.has(`ACT:${name}@2`)) return `ACT:${name}@2`;
    if (actionSet.has(`ACT:${name}@8`)) return `ACT:${name}@8`;
    if (actionSet.has(`ACT:${name}@4`)) return `ACT:${name}@4`;
    if (actionSet.has(`ACT:${name}@16`)) return `ACT:${name}@16`;
  }
  return null;
}

function encodeApproxState(hand, mzone, szone, gy, banished, extra, meta) {
  const x = new Array(inputDim).fill(0);
  if (featureVersion >= 2 && inputDim >= C * 6 + 16) {
    for (const n of hand) { const i = cardIdx.get(n.toLowerCase()); if (i !== undefined) x[i * 6 + 0] += 0.34; }
    for (const n of mzone) { const i = cardIdx.get(n.toLowerCase()); if (i !== undefined) x[i * 6 + 1] += 0.5; }
    for (const n of szone) { const i = cardIdx.get(n.toLowerCase()); if (i !== undefined) x[i * 6 + 2] += 0.5; }
    for (const n of gy) { const i = cardIdx.get(n.toLowerCase()); if (i !== undefined) x[i * 6 + 3] += 0.34; }
    for (const n of banished) { const i = cardIdx.get(n.toLowerCase()); if (i !== undefined) x[i * 6 + 4] += 0.34; }
    for (const n of extra) { const i = cardIdx.get(n.toLowerCase()); if (i !== undefined) x[i * 6 + 5] += 0.5; }
    const g = C * 6;
    x[g + 0] = Math.min(1.5, meta.summonCount / 10);
    x[g + 1] = meta.nsUsed ? 1 : 0;
    x[g + 2] = meta.hasFuwalos ? 1 : 0;
    x[g + 3] = meta.htFired ? 1 : 0;
    x[g + 4] = Math.min(1.5, meta.draws / 4);
    x[g + 5] = Math.min(1.5, meta.step / 36);
    x[g + 6] = Math.min(1.5, hand.length / 7);
    x[g + 7] = Math.min(1.5, mzone.size / 6);
    x[g + 8] = meta.hts.ash ? 1 : 0;
    x[g + 9] = meta.hts.imperm ? 1 : 0;
    x[g + 10] = meta.hts.droll ? 1 : 0;
    x[g + 11] = meta.hts.nibiru ? 1 : 0;
    x[g + 12] = meta.hts.ogre ? 1 : 0;
    x[g + 13] = meta.hts.maxx_c ? 1 : 0;
    x[g + 14] = meta.hts.purulia ? 1 : 0;
    x[g + 15] = 0;
    return x.map((v) => Math.round(v * 1000) / 1000);
  }
  for (const n of hand) { const i = cardIdx.get(n.toLowerCase()); if (i !== undefined) x[i * 4 + 0] += 0.34; }
  for (const n of mzone) { const i = cardIdx.get(n.toLowerCase()); if (i !== undefined) x[i * 4 + 1] += 0.5; }
  for (const n of szone) { const i = cardIdx.get(n.toLowerCase()); if (i !== undefined) x[i * 4 + 2] += 0.5; }
  for (const n of gy) { const i = cardIdx.get(n.toLowerCase()); if (i !== undefined) x[i * 4 + 3] += 0.34; }
  const g = C * 4;
  if (g + 8 <= inputDim) {
    x[g + 0] = Math.min(1.5, meta.summonCount / 10);
    x[g + 1] = meta.nsUsed ? 1 : 0;
    x[g + 2] = meta.hasFuwalos ? 1 : 0;
    x[g + 3] = meta.htFired ? 1 : 0;
    x[g + 4] = Math.min(1.5, meta.draws / 4);
    x[g + 5] = Math.min(1.5, meta.step / 28);
    x[g + 6] = Math.min(1.5, hand.length / 7);
    x[g + 7] = Math.min(1.5, mzone.size / 6);
  }
  return x.map((v) => Math.round(v * 1000) / 1000);
}

const folders = fs.readdirSync(replaysDir)
  .map((f) => path.join(replaysDir, f))
  .filter((p) => fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, "duel_clean.json")));

const samples = [];
let gamesUsed = 0;

const COMPETING_ED = [
  "W:P Fancy Ball",
  "Predaplant Verte Anaconda",
  "S:P Little Knight",
  "I:P Masquerena",
  "Artemis, the Magistus Moon Maiden",
  "Dark Magician of Destruction",
  "Cross-Sheep",
  "Cyberse Contract Witch",
  "Selene, Queen of the Master Magicians",
  "Number 60: Dugares the Timeless",
  "Charmer Quartet in Bloom",
];

function buildContrastivePolicy(actKey, hand, mzone, szone, gy, extra) {
  const competitors = new Set();
  // Competing Extra Deck options still available in ED
  const extraSet = new Set(extra);
  for (const ed of COMPETING_ED) {
    const k = `SP:${ed}`;
    if (k !== actKey && extraSet.has(ed) && actionSet.has(k)) competitors.add(k);
  }
  // Competing field/hand actions currently in state
  for (const c of mzone) {
    const k = `ACT:${c}@4`;
    if (k !== actKey && actionSet.has(k)) competitors.add(k);
  }
  for (const c of hand) {
    for (const k of [`NS:${c}`, `ACT:${c}@2`, `SET:${c}`]) {
      if (k !== actKey && actionSet.has(k)) { competitors.add(k); break; }
    }
  }
  for (const c of szone) {
    const k = `ACT:${c}@8`;
    if (k !== actKey && actionSet.has(k)) competitors.add(k);
  }
  if (actKey !== "STOP" && actionSet.has("STOP")) competitors.add("STOP");

  const compList = [...competitors].slice(0, 8);
  const isEdKey = /^SP:(Selene|Cross-Sheep|Cyberse Contract Witch|Number 60|Charmer Quartet)/.test(actKey) ||
                  actKey === "ACT:Selene, Queen of the Master Magicians@4";
  const mainP = compList.length > 0 ? (isEdKey ? 0.88 : 0.84) : 1.0;
  const policy = { [actKey]: mainP };
  if (compList.length > 0) {
    const rem = (1.0 - mainP) / compList.length;
    for (const k of compList) policy[k] = Math.round(rem * 10000) / 10000;
  }
  return policy;
}

for (const dir of folders) {
  const data = JSON.parse(fs.readFileSync(path.join(dir, "duel_clean.json"), "utf8"));
  const events = data.events || [];
  // Use your Turn 1 (or first Main Phase turn if Turn 1 was opponent's)
  const myTurn1 = events.filter((e) => e.turn <= 1);
  const myEvents = myTurn1.filter((e) => e.type === "ACTION" && e.inDeck);
  if (myEvents.length < 3) continue;
  gamesUsed++;

  const hand = [];
  const mzone = new Set();
  const szone = new Set();
  const gy = new Set();
  const banished = new Set();
  const extra = [...initialExtra];
  // Zero-peeking HT flags: only flipped ON chronologically when the opponent fires each HT
  const meta = {
    summonCount: 0,
    nsUsed: false,
    hasFuwalos: false,
    htFired: false,
    hts: { ash: false, imperm: false, droll: false, nibiru: false, ogre: false, maxx_c: false, purulia: false },
    draws: 0,
    step: 0,
  };

  // Pre-seed known cards played from hand in this turn
  const seenAdded = new Set();
  for (const e of myEvents) {
    if (e.action === "Add") seenAdded.add(e.card);
    else if (!seenAdded.has(e.card) && ["Activate", "Normal Summon", "Set"].includes(e.action) && !hand.includes(e.card)) {
      if (hand.length < 6) hand.push(e.card);
    }
  }

  let gameSamples = 0;
  for (const e of myTurn1) {
    if (e.type !== "ACTION") continue;
    // Update opponent HT visibility strictly when it fires (zero peeking!)
    if (!e.inDeck) {
      const cn = e.card || "";
      if (/Fuwalos/i.test(cn)) { meta.hasFuwalos = true; meta.htFired = true; }
      if (/Ash Blossom/i.test(cn)) { meta.hts.ash = true; meta.htFired = true; }
      if (/Impermanence/i.test(cn)) { meta.hts.imperm = true; meta.htFired = true; }
      if (/Droll/i.test(cn)) { meta.hts.droll = true; meta.htFired = true; }
      if (/Nibiru/i.test(cn)) { meta.hts.nibiru = true; meta.htFired = true; }
      if (/Ghost Ogre/i.test(cn)) { meta.hts.ogre = true; meta.htFired = true; }
      if (/Maxx/i.test(cn)) { meta.hts.maxx_c = true; meta.htFired = true; }
      if (/Purulia|Fydraulis/i.test(cn)) { meta.hts.purulia = true; meta.htFired = true; }
      continue;
    }
    if (e.isCost) {
      if (e.action === "Tribute" || e.action === "Send" || e.action === "Discard") {
        mzone.delete(e.card);
        const hi = hand.indexOf(e.card);
        if (hi >= 0) hand.splice(hi, 1);
        gy.add(e.card);
      }
      continue;
    }

    const actKey = mapActionKey(e, mzone, gy);
    if (actKey && actionSet.has(actKey)) {
      const st = encodeApproxState(hand, mzone, szone, gy, banished, extra, meta);
      const policy = buildContrastivePolicy(actKey, hand, mzone, szone, gy, extra);
      const isKeyClimb = /^SP:(Selene|Cross-Sheep|Cyberse Contract Witch|Number 60|Charmer Quartet)/.test(actKey) ||
                         actKey === "ACT:Selene, Queen of the Master Magicians@4";
      samples.push({
        state: st,
        chosen: actKey,
        policy,
        value: Math.min(0.52, 0.34 + Math.min(0.18, myEvents.length * 0.003)),
        weight: isKeyClimb ? 2.5 : 1.5,
        source: path.basename(dir),
      });
      gameSamples++;
      meta.step++;
    }

    // Update lightweight state tracker
    if (e.action === "Add") hand.push(e.card);
    else if (e.action === "Normal Summon") {
      meta.nsUsed = true; meta.summonCount++;
      const hi = hand.indexOf(e.card); if (hi >= 0) hand.splice(hi, 1);
      mzone.add(e.card);
    } else if (["Special Summon", "Fusion Summon", "Link Summon", "Xyz Summon", "Synchro Summon"].includes(e.action)) {
      meta.summonCount++;
      const hi = hand.indexOf(e.card); if (hi >= 0) hand.splice(hi, 1);
      const ei = extra.indexOf(e.card); if (ei >= 0) extra.splice(ei, 1);
      mzone.add(e.card);
    } else if (e.action === "Set") {
      const hi = hand.indexOf(e.card); if (hi >= 0) hand.splice(hi, 1);
      szone.add(e.card);
    } else if (e.action === "Banish") {
      mzone.delete(e.card);
      gy.delete(e.card);
      const hi = hand.indexOf(e.card); if (hi >= 0) hand.splice(hi, 1);
      banished.add(e.card);
    } else if (e.action === "Send" || e.action === "Discard" || e.action === "Tribute") {
      mzone.delete(e.card);
      const hi = hand.indexOf(e.card); if (hi >= 0) hand.splice(hi, 1);
      gy.add(e.card);
    }
  }
  console.log(`  Imported ${path.basename(dir)}: ${gameSamples} human decision steps (HT=${meta.htFired ? "yes" : "no"})`);
}

if (samples.length === 0) {
  console.log("No human training samples extracted.");
  process.exit(0);
}

// Weight human samples gently (3x repeat into buffer so they stand out among 15k self-play samples without dominating!)
const humanLines = samples.map((s) => JSON.stringify(s));
fs.writeFileSync(humanOutPath, humanLines.join("\n") + "\n", "utf8");

let existing = [];
if (fs.existsSync(replayPath)) {
  existing = fs.readFileSync(replayPath, "utf8").split("\n").filter(Boolean);
}
const weightedHuman = [...humanLines, ...humanLines, ...humanLines];
const merged = [...existing, ...weightedHuman].slice(-15000);
fs.writeFileSync(replayPath, merged.join("\n") + "\n", "utf8");

console.log(`\nImported ${samples.length} unique human steps across ${gamesUsed} replays (added ${weightedHuman.length} weighted samples to buffer -> ${merged.length} total).`);
console.log("Running 1 gentle imitation-learning epoch (lr=0.0006) on Witchcrafter-Zero...");
const out = execFileSync(trainerExe, ["train", modelPath, replayPath, "1", "0.0006"]).toString("utf8").trim();
console.log("  >> " + out);
fs.copyFileSync(modelPath, bestModelPath);
console.log(`Updated model & champion checkpoint (${path.basename(bestModelPath)}). Ready for overnight AlphaZero self-play!`);
