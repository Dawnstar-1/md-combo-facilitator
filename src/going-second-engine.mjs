// Going-Second Tactical Board-Breaker & Meta Matchup Statistics Engine
// Powers real ocgcore.dll Turn-2 MP1 -> Battle Phase (OTK) -> MP2 Rebuild analysis + Bait/Unknown-Hand stats!

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { analyzeDeckForOcg } from "./ocg-card-analyzer.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SOLVER_EXE = path.join(ROOT, "native", "ocg_going_second.exe");
const TMP_DIR = path.join(os.tmpdir(), "md-combo-going-second");
fs.mkdirSync(TMP_DIR, { recursive: true });

let _ocgCards = null;
let _ocgScripts = null;
function ensureOcgDb() {
  if (!_ocgCards) {
    _ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
    _ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};
  }
}

function findCardId(name) {
  ensureOcgDb();
  const low = name.toLowerCase();
  for (const [id, c] of Object.entries(_ocgCards)) {
    if ((c?.n || "").toLowerCase() === low && c.al === 0) return Number(id);
  }
  for (const [id, c] of Object.entries(_ocgCards)) {
    if ((c?.n || "").toLowerCase() === low) return Number(id);
  }
  return 0;
}

// Tournament-accurate Meta Endboard Presets (Dec 2026 Master Duel Meta Tier 1-3 + Classics, built dynamically from EDOPro passcodes)
export function getMetaBoardPresets() {
  ensureOcgDb();
  const id = (n) => findCardId(n);
  const SP = 29301450;
  const IMPERM = 10045474;
  const SPELL_FUEL = 70368879;
  return {
    "branded-chaos": {
      id: "branded-chaos",
      name: "Branded Chaos Ritual (Tier 1/2 #1)",
      description: "Mirrorjade + Magician of Dark Chaos - Black Chaos + Granguignol + Set Fallen & Virtuous + Set Branded in Red + Rindbrumm GY",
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
    },
    "sacred-beast": {
      id: "sacred-beast",
      name: "Sacred Beast (Tier 2)",
      description: "Varudras (2 mat) + Thunder Dragon Colossus (Search Lock) + Chaotic Phantasmal Sacred Beasts + Set Thunderclap",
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
    },
    yummy: {
      id: "yummy",
      name: "Yummy (Tier 2)",
      description: "Herald of the Arc Light (Omni+GY Banish) + Baronne de Fleur + Spright Elf + Cooky★Yummy Way + Set Yummy☆Surprise + Set Imperm",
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
    },
    blitzclique: {
      id: "blitzclique",
      name: "Blitzclique (Tier 3)",
      description: "Thunder Dragon Colossus + Juraishin + Baronne de Fleur + S:P + Set Blitzclique Return Stroke",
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
    },
    unchained: {
      id: "unchained",
      name: "Unchained (Tier 3)",
      description: "Unchained Soul of Rage + D/D/D Wave High King Caesar (2 mat) + Set Escape + Set Chamber + Yama GY",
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
    },
    dracotail: {
      id: "dracotail",
      name: "Dracotail (Tier 3)",
      description: "Dracotail Arthalion + Dracotail Gulamel + Set Flame + Set Horn + Set Sting",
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
    },
    rikka: {
      id: "rikka",
      name: "Rikka (Tier 3)",
      description: "Hyperyton (2 mat) + Benghalancer + Teardrop (2 mat) + Rikka Konkon + Set Rikka Sheet + Princess GY",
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
    },
    mitsurugi: {
      id: "mitsurugi",
      name: "Mitsurugi Chaos Ritual (Popular)",
      description: "Ame no Murakumo + Futsu no Mitama + S:P Little Knight + Set Mitsurugi Great Purification",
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
    },
    ryzeal: {
      id: "ryzeal",
      name: "Ryzeal Standard Board",
      description: "Ryzeal Detonator (3 mat) + Abyss Dweller (2 mat) + Ryzeal Cross + Imperm (Set)",
      mzone: [
        { code: id("Ryzeal Detonator"), def: false, overlays: [id("Ice Ryzeal"), id("Ext Ryzeal"), id("Sword Ryzeal")].filter(Boolean) },
        { code: id("Abyss Dweller"), def: true, overlays: [id("Node Ryzeal"), id("Palm Ryzeal")].filter(Boolean) },
      ].filter((m) => m.code),
      szone: [
        { code: id("Ryzeal Cross"), faceDown: false },
        { code: IMPERM, faceDown: true },
      ].filter((s) => s.code),
      gy: [id("Ice Ryzeal"), id("Sword Ryzeal")].filter(Boolean),
      extra: [],
    },
    maliss: {
      id: "maliss",
      name: "Maliss Link Board",
      description: "Maliss <Q> Hearts Crypter + Apollousa (2400) + S:P Little Knight + Imperm (Set)",
      mzone: [
        { code: id("Maliss <Q> Hearts Crypter"), def: false, overlays: [] },
        { code: id("Apollousa, Bow of the Goddess"), def: false, overlays: [], atkOverride: 2400 },
        { code: SP, def: false, overlays: [] },
      ].filter((m) => m.code),
      szone: [
        { code: IMPERM, faceDown: true },
      ].filter((s) => s.code),
      gy: [id("Maliss <P> Dormouse"), id("Maliss <P> White Rabbit")].filter(Boolean),
      extra: [],
    },
    fiendsmith: {
      id: "fiendsmith",
      name: "Fiendsmith / K9 Control Board",
      description: "Fiendsmith's Desirae (+ Sequence) + D/D/D Wave High King Caesar (2 mat) + S:P Little Knight + Imperm (Set)",
      mzone: [
        { code: id("Fiendsmith's Desirae"), def: false, overlays: [], equips: [id("Fiendsmith's Sequence")].filter(Boolean) },
        { code: id("D/D/D Wave High King Caesar"), def: false, overlays: [id("Fiendsmith Engraver"), id("Lacrima the Crimson Tears")].filter(Boolean) },
        { code: SP, def: false, overlays: [] },
      ].filter((m) => m.code),
      szone: [
        { code: IMPERM, faceDown: true },
      ].filter((s) => s.code),
      gy: [id("Fiendsmith's Sequence"), id("Fiendsmith's Requiem")].filter(Boolean),
      extra: [],
    },
  };
}

const UNKNOWN_HT_POOL = [
  14558127, // Ash Blossom & Joyous Spring
  97268402, // Effect Veiler
  94145021, // Droll & Lock Bird
  27204311, // Nibiru, the Primal Being
  59438930, // Ghost Ogre & Snow Rabbit
];

function buildSlimSubset(allIds) {
  ensureOcgDb();
  const cardsSubset = {};
  const scriptsSubset = {};
  for (const id of new Set([...allIds, 89631139, 27204312])) {
    const k = String(id);
    if (_ocgCards[k]) cardsSubset[k] = _ocgCards[k];
    const sk = `c${id}.lua`;
    if (_ocgScripts[sk]) scriptsSubset[sk] = _ocgScripts[sk];
  }
  return { cardsSubset, scriptsSubset };
}

async function runGoingSecondExe(payload) {
  const reqFile = path.join(TMP_DIR, `gs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.json`);
  fs.writeFileSync(reqFile, JSON.stringify(payload), "utf8");
  try {
    const { stdout } = await execFileAsync(SOLVER_EXE, [ROOT, reqFile], { maxBuffer: 20 * 1024 * 1024, timeout: 45000 });
    return JSON.parse(stdout.trim());
  } finally {
    try { fs.unlinkSync(reqFile); } catch {}
  }
}

export async function analyzeGoingSecondHand({ deck, handNames, oppBoardId = "ryzeal", oppBoardCustom = null, unknownCount = 0, maxMs = 3500, includePassiveSwing = true }) {
  ensureOcgDb();
  const presets = getMetaBoardPresets();
  const oppBoard = oppBoardCustom || presets[oppBoardId] || presets.ryzeal;

  const mainDeck = [];
  const nameToId = new Map();
  for (const c of deck.mainDeck || []) {
    nameToId.set(c.name.toLowerCase(), c.id);
    for (let i = 0; i < (c.count || 1); i++) mainDeck.push(c.id);
  }
  const extraDeck = [];
  for (const c of deck.extraDeck || []) {
    nameToId.set(c.name.toLowerCase(), c.id);
    for (let i = 0; i < (c.count || 1); i++) extraDeck.push(c.id);
  }
  const hand = handNames.map((n) => nameToId.get(String(n).toLowerCase()) || findCardId(n)).filter(Boolean);

  // Sample hidden handtraps for unknownCount
  const oppHand = [];
  for (let i = 0; i < Math.min(4, Math.max(0, Number(unknownCount) || 0)); i++) {
    oppHand.push(UNKNOWN_HT_POOL[i % UNKNOWN_HT_POOL.length]);
  }
  const boardPayload = { ...oppBoard, hand: oppHand };

  const deckProfile = analyzeDeckForOcg(mainDeck, extraDeck, _ocgCards, _ocgScripts);
  const oppIds = [
    ...(boardPayload.mzone || []).flatMap((m) => [m.code, ...(m.overlays || [])]),
    ...(boardPayload.szone || []).map((s) => s.code),
    ...(boardPayload.gy || []),
    ...(boardPayload.extra || []),
    ...(boardPayload.hand || []),
  ];
  const { cardsSubset, scriptsSubset } = buildSlimSubset([...mainDeck, ...extraDeck, ...(deckProfile.relatedIds || []), ...oppIds]);

  const req = {
    mainDeck,
    extraDeck,
    hand,
    oppBoard: boardPayload,
    deckProfile,
    cardsSubset,
    scriptsSubset,
    maxMs,
    threads: Math.min(8, os.cpus().length),
    passiveDefender: false,
  };

  const liveRes = await runGoingSecondExe(req);
  let passiveRes = null;
  if (includePassiveSwing && liveRes.verdict !== "TECHNICAL_OTK") {
    passiveRes = await runGoingSecondExe({ ...req, maxMs: Math.min(1800, maxMs), passiveDefender: true });
  }

  return {
    deckId: deck.id,
    hand: handNames,
    oppBoard: { id: oppBoard.id || "custom", name: oppBoard.name || "Custom Board", description: oppBoard.description || "" },
    unknownCount: oppHand.length,
    verdict: liveRes.verdict,
    lastErr: liveRes.lastErr || "",
    rollouts: liveRes.rollouts,
    elapsedMs: liveRes.elapsedMs,
    best: liveRes.best,
    openers: liveRes.openers,
    ifUninterrupted: passiveRes ? {
      verdict: passiveRes.verdict,
      isOtk: passiveRes.best?.IsOtk || false,
      boardCleared: passiveRes.best?.BoardCleared || false,
      mp2Int: passiveRes.best?.Mp2Int || 0,
      damageDealt: passiveRes.best?.DamageDealt || 0,
      bestOpener: passiveRes.best?.FirstLabel || "",
    } : null,
  };
}

export async function runGoingSecondBenchmark({ deck, oppBoardId = "ryzeal", handsCount = 12, unknownCount = 0, maxMsPerHand = 2200 }) {
  const flatMain = [];
  for (const c of deck.mainDeck || []) for (let i = 0; i < (c.count || 1); i++) flatMain.push(c.name);

  let otkCount = 0, clearRebuildCount = 0, clearedOnlyCount = 0, partialCount = 0;
  let totalDmg = 0, totalMp2Int = 0;
  const openerWins = new Map();
  const samples = [];

  for (let i = 0; i < handsCount; i++) {
    // Fisher-Yates draw 6-card going-second hand
    const pool = [...flatMain];
    for (let j = pool.length - 1; j > 0; j--) {
      const k = Math.floor(Math.random() * (j + 1));
      [pool[j], pool[k]] = [pool[k], pool[j]];
    }
    const handNames = pool.slice(0, 6);
    const res = await analyzeGoingSecondHand({
      deck, handNames, oppBoardId, unknownCount, maxMs: maxMsPerHand, includePassiveSwing: false,
    });
    const b = res.best;
    if (res.verdict === "TECHNICAL_OTK") otkCount++;
    else if (res.verdict === "CLEAR_AND_REBUILD") clearRebuildCount++;
    else if (res.verdict === "BOARD_CLEARED") clearedOnlyCount++;
    else if (res.verdict === "PARTIAL_CLEAR_REBUILD") partialCount++;

    totalDmg += (b?.DamageDealt || 0);
    totalMp2Int += (b?.Mp2Int || 0);
    if (b?.FirstLabel && (b.IsOtk || b.BoardCleared || b.Mp2Int >= 2)) {
      openerWins.set(b.FirstLabel, (openerWins.get(b.FirstLabel) || 0) + 1);
    }
    samples.push({
      hand: handNames,
      verdict: res.verdict,
      damage: b?.DamageDealt || 0,
      oppRem: b?.OppRemainingCards ?? -1,
      mp2Int: b?.Mp2Int || 0,
      lead: b?.FirstLabel || "(none)",
      baited: b?.BaitedOppCards || [],
    });
  }

  const topOpeners = [...openerWins.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} (${v}x)`);
  return {
    deckId: deck.id,
    oppBoardId,
    handsTested: handsCount,
    unknownCount,
    otkPct: Math.round((otkCount * 1000) / handsCount) / 10,
    clearAndRebuildPct: Math.round(((otkCount + clearRebuildCount + clearedOnlyCount) * 1000) / handsCount) / 10,
    playablePct: Math.round(((otkCount + clearRebuildCount + clearedOnlyCount + partialCount) * 1000) / handsCount) / 10,
    avgDamage: Math.round(totalDmg / handsCount),
    avgMp2Int: Math.round((totalMp2Int * 10) / handsCount) / 10,
    topOpeners,
    samples,
  };
}
