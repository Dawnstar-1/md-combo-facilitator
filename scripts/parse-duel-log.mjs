// Master Duel OCR Duel Log Cleaner & Plaintext/JSON Replay Extractor
// Fuzzy-deduplicates overlapping OCR frames from capture-duel-log.ps1 and matches every card name
// against the official OCG card database to produce a clean, zero-duplicate replay log!
//
// Usage:
//   node scripts/parse-duel-log.mjs data/replays/game1_full_20261209_071950

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const targetDir = process.argv[2] ? path.resolve(process.argv[2]) : "";
if (!targetDir || !fs.existsSync(path.join(targetDir, "duel_log.txt"))) {
  console.error("Usage: node scripts/parse-duel-log.mjs <replayFolderWithDuelLogTxt>");
  process.exit(1);
}

const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "decks", "witchcrafter-endymion.json"), "utf8"));
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};

// Build canonical card name lookup (prioritizing active deck cards first, then all OCG cards)
const deckNames = new Set([
  ...(deck.mainDeck || []).map((c) => c.name),
  ...(deck.extraDeck || []).map((c) => c.name),
]);
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const normToCanonical = new Map();
for (const c of Object.values(ocgCards)) {
  if (c?.n) normToCanonical.set(norm(c.n), c.n);
}
for (const n of deckNames) normToCanonical.set(norm(n), n);

// Quick Levenshtein for OCR typo repair against deck card names
function levenshtein(a, b) {
  if (Math.abs(a.length - b.length) > 4) return 99;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let j = 1; j <= b.length; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const tmp = dp[i];
      dp[i] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[i], dp[i - 1]);
      prev = tmp;
    }
  }
  return dp[a.length];
}

const deckNormList = [...deckNames].map((n) => ({ name: n, n: norm(n) }));
function resolveCardName(line) {
  const nl = norm(line);
  if (nl.length < 4) return null;
  if (normToCanonical.has(nl)) return normToCanonical.get(nl);
  for (const d of deckNormList) {
    if (levenshtein(nl, d.n) <= Math.min(3, Math.floor(d.n.length * 0.15))) return d.name;
  }
  return null;
}

const ACTION_VERBS = new Map([
  ["activate", "Activate"],
  ["applyeffect", "Apply Effect"],
  ["normalsummon", "Normal Summon"],
  ["specialsummon", "Special Summon"],
  ["fusionsummon", "Fusion Summon"],
  ["linksummon", "Link Summon"],
  ["xyzsummon", "Xyz Summon"],
  ["synchrosummon", "Synchro Summon"],
  ["set", "Set"],
  ["add", "Add"],
  ["send", "Send"],
  ["discard", "Discard"],
  ["tribute", "Tribute"],
  ["banish", "Banish"],
  ["destroy", "Destroy"],
  ["negate", "Negate"],
  ["return", "Return"],
  ["target", "Target"],
  ["draw", "Draw"],
  ["cost", "Cost"],
]);

const rawLines = fs.readFileSync(path.join(targetDir, "duel_log.txt"), "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

// Extract structured event stream: (Turn / Phase / Card + Action)
const rawEvents = [];
let curTurn = 0;
let curPhase = "";
let pendingCard = null;
let inCost = false;

for (let i = 0; i < rawLines.length; i++) {
  const line = rawLines[i];
  const nl = norm(line);

  const tm = /^turn\s*(\d+)/i.exec(line);
  if (tm) {
    curTurn = Number(tm[1]);
    rawEvents.push({ type: "TURN", turn: curTurn, text: `=== TURN ${curTurn} ===` });
    pendingCard = null; inCost = false;
    continue;
  }
  if (/^(draw|standby|main\s*1|main1|mainl|battle|main\s*2|main2|end)\s*phase$/i.test(line)) {
    curPhase = line.replace(/mainl/i, "Main 1");
    rawEvents.push({ type: "PHASE", turn: curTurn, text: `[${curPhase}]` });
    pendingCard = null; inCost = false;
    continue;
  }
  if (nl === "cost") { inCost = true; continue; }
  if (/effect\s*resolution/i.test(line)) { inCost = false; pendingCard = null; continue; }

  const card = resolveCardName(line);
  if (card) {
    pendingCard = card;
    continue;
  }
  if (ACTION_VERBS.has(nl) && pendingCard) {
    const verb = ACTION_VERBS.get(nl);
    if (verb !== "Cost") {
      rawEvents.push({
        type: "ACTION",
        turn: curTurn,
        phase: curPhase,
        card: pendingCard,
        action: verb,
        isCost: inCost,
        inDeck: deckNames.has(pendingCard),
        text: `${inCost ? "  (Cost) " : ""}${verb} ${pendingCard}`,
      });
      pendingCard = null;
      if (inCost) inCost = false;
    }
  }
}

// Strong sliding-window deduplication: in overlapping scroll frames, the same (card, action)
// reappears 4-10 times within a 12-event window (sometimes with/without "(Cost)" or slight OCR jitter).
const finalEvents = [];
for (const ev of rawEvents) {
  const key = ev.type === "ACTION" ? `${ev.action}|${ev.card}` : ev.text;
  // Check if this exact (action, card) or phase/turn already appeared in the last 10 clean events
  let seenRecently = false;
  for (let j = Math.max(0, finalEvents.length - 10); j < finalEvents.length; j++) {
    const pe = finalEvents[j];
    const pKey = pe.type === "ACTION" ? `${pe.action}|${pe.card}` : pe.text;
    if (pKey === key) { seenRecently = true; break; }
  }
  if (seenRecently) continue;
  // Drop obvious OCR artifact where "Draw <Card>" happens on a card just Added
  if (ev.type === "ACTION" && ev.action === "Draw") continue;
  finalEvents.push(ev);
}

const cleanTxt = finalEvents.map((e) => e.text).join("\n") + "\n";
const outTxt = path.join(targetDir, "duel_clean.txt");
const outJson = path.join(targetDir, "duel_clean.json");
fs.writeFileSync(outTxt, cleanTxt, "utf8");
fs.writeFileSync(outJson, JSON.stringify({ source: targetDir, eventCount: finalEvents.length, events: finalEvents }, null, 2), "utf8");

console.log(`Parsed ${rawLines.length} raw OCR lines -> ${finalEvents.length} clean chronological events!`);
console.log(`  Plaintext: ${outTxt}`);
console.log(`  JSON:      ${outJson}`);
console.log(`\n=== CLEAN DUEL LOG (${finalEvents.length} events) ===`);
finalEvents.forEach((e, n) => console.log(`  ${String(n + 1).padStart(3, " ")}. ${e.text}`));
