// Deep Endboard Resource-Chain & Turn-2 Sandbox Disruption Auditor
// Verifies every reported interruption in Hall-of-Fame (data/models/<deck>-hall-of-fame.json)
// or Full-Tree (data/reports/<deck>-full-tree.json) combos against true Yu-Gi-Oh fuel & chain rules:
//   - Spell Fuel & Discard Fuel ledger (Verre / Haine / Pharaoh's Servant / Dragoon / Gaze of Timaeus / Selene)
//   - Vice-Madame non-Fusion Spellcaster/Spell trigger chain (excluding Fusions: Pupils / Dragoon / Vice-Madame!)
//   - Extra Deck Quick-Link target pool (prevents I:P Masquerena + W:P Fancy Ball double-counting S:P Little Knight)
//   - Counter Trap & Selene checks (Distortion Set Lv5+ WC, Marka/Distortion GY = 0 INT)
//   - Live ocgcore.dll Turn-2 probe replay when replayResponsesBase64 & handIds are available
//
// Usage:
//   node scripts/audit-endboard.mjs --source hof --all-top 5
//   node scripts/audit-endboard.mjs --source tree --index 0 --export-lua

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzeDeckForOcg } from "../src/ocg-card-analyzer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SOLVER_EXE = fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_v3.exe"))
  ? path.join(ROOT, "native", "ocg_live_solver_v3.exe")
  : (fs.existsSync(path.join(ROOT, "native", "ocg_live_solver_new.exe"))
    ? path.join(ROOT, "native", "ocg_live_solver_new.exe")
    : path.join(ROOT, "native", "ocg_live_solver.exe"));
const PUZZLES_DIR = path.join(ROOT, "data", "puzzles");

const args = process.argv.slice(2);
function getFlag(name, def) {
  const idx = args.indexOf("--" + name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : def;
}
const hasFlag = (name) => args.includes("--" + name);

const DECK_ID = getFlag("deck", "witchcrafter-endymion");
const MODEL_TAG = getFlag("model-tag", "").trim();
const tagSuffix = MODEL_TAG ? `-${MODEL_TAG}` : "";
const SOURCE = getFlag("source", "hof").toLowerCase();
const INDEX_RAW = getFlag("index", "");
const ALL_TOP = Math.max(1, Number(getFlag("all-top", "5")));
const EXPORT_LUA = hasFlag("export-lua");

const deckPath = path.join(ROOT, "data", "decks", `${DECK_ID}.json`);
const hofPath = path.join(ROOT, "data", "models", `${DECK_ID}-hall-of-fame${tagSuffix}.json`);
const treePath = path.join(ROOT, "data", "reports", `${DECK_ID}-full-tree.json`);

const deck = JSON.parse(fs.readFileSync(deckPath, "utf8"));
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8")) || {};

const mainDeckIds = [];
const extraDeckIds = [];
const cardMetaByName = new Map();
for (const c of deck.mainDeck || []) {
  cardMetaByName.set(c.name.toLowerCase(), c);
  for (let i = 0; i < (c.count || 1); i++) mainDeckIds.push(c.id);
}
for (const c of deck.extraDeck || []) {
  cardMetaByName.set(c.name.toLowerCase(), c);
  for (let i = 0; i < (c.count || 1); i++) extraDeckIds.push(c.id);
}
const deckProfile = analyzeDeckForOcg(mainDeckIds, extraDeckIds, ocgCards, ocgScripts);

function cleanZoneName(z) {
  return String(z || "").replace(/@.*$/, "").replace(/\s*\(.*\)$/, "").trim();
}

function getCardDb(name) {
  const meta = cardMetaByName.get(String(name || "").toLowerCase());
  const db = meta ? ocgCards[String(meta.id)] : null;
  return { meta, db };
}

function isSpellCard(name) {
  const { meta, db } = getCardDb(name);
  if (db && (db.t & 0x2)) return true;
  return /spell/i.test(meta?.cardType || "") || /Magic|Creation|Holiday|Walpurgis|Bystreet|Celebration|Draping|Empire|Timaeus|Crown|Droplet|Talent|Fusion/i.test(name);
}

function isQuickPlaySpell(name) {
  const { meta, db } = getCardDb(name);
  if (db && (db.t & 0x10002) === 0x10002) return true;
  return /quick-play/i.test(meta?.type || "");
}

function isFusionMonster(name) {
  const { meta, db } = getCardDb(name);
  if (db && (db.t & 0x40)) return true;
  return /Witchcrafter Vice-Madame|Witchcrafter Pupils|Red-Eyes Dark Dragoon|Dark Magician of Destruction/i.test(name);
}

function isNonFusionSpellcasterTrigger(name) {
  if (isFusionMonster(name)) return false;
  return [
    "Witchcrafter Madame Verre",
    "Witchcrafter Haine",
    "Dark Magician, the Pharaoh's Servant",
    "Selene, Queen of the Master Magicians",
    "Witchcrafter Genni",
    "Witchcrafter Pittore",
    "Witchcrafter Schmietta",
    "Witchcrafter Potterie",
    "Witchcrafter Seed",
  ].includes(name);
}

function estimateRecyclableWcSpells(entry, handNames) {
  // Check Witchcrafter Spells in endGY (if available) or referenced in steps (discarded/activated/sent)
  const candidates = new Set();
  const recyclableNames = ["Witchcrafter Creation", "Witchcrafter Holiday", "Witchcrafter Celebration", "Witchcrafter Bystreet", "Witchcrafter Draping"];
  if (Array.isArray(entry.endGY)) {
    for (const g of entry.endGY) {
      if (recyclableNames.includes(g) && !handNames.includes(g)) candidates.add(g);
    }
  } else {
    const stepText = (entry.steps || []).join("\n");
    for (const rn of recyclableNames) {
      if (stepText.includes(rn) && !handNames.includes(rn) && !(entry.endSZone || []).includes(rn)) {
        candidates.add(rn);
      }
    }
  }
  return [...candidates];
}

function auditEntry(entry, label) {
  const mzone = (entry.zones || []).map(cleanZoneName).filter(Boolean);
  const szone = (entry.endSZone || []).map(cleanZoneName).filter(Boolean);
  const rawHand = (entry.endHand || []).map(cleanZoneName).filter((n) => n && n !== "Javelin Beetle");
  const gy = Array.isArray(entry.endGY) ? entry.endGY.map(cleanZoneName) : [];
  const steps = entry.steps || [];

  const hasEpStep = steps.some((s) => /\[End Phase\]/i.test(s));
  const hasWcOnBoard = mzone.some((n) => /Witchcrafter/i.test(n) || n === "Verre, the Maid of Endymion" || n === "Genni, the Maid of Endymion");
  const recyclableWcSpells = (!hasEpStep && !Array.isArray(entry.endGY) && hasWcOnBoard) ? estimateRecyclableWcSpells(entry, rawHand) : [];
  const effectiveHand = [...rawHand];
  if (!hasEpStep && Array.isArray(entry.endGY) && hasWcOnBoard) {
    for (const g of gy) {
      if (["Witchcrafter Creation", "Witchcrafter Holiday", "Witchcrafter Celebration", "Witchcrafter Bystreet", "Witchcrafter Draping"].includes(g) && !effectiveHand.includes(g)) {
        recyclableWcSpells.push(g);
      }
    }
  }
  for (const r of recyclableWcSpells) {
    if (!effectiveHand.includes(r)) effectiveHand.push(r);
  }

  const nonComboSet = new Set(deckProfile.handtraps || []);
  const settableSet = new Set(Object.keys(deckProfile.settableDisruptions || {}));

  let spellFuel = effectiveHand.filter(isSpellCard).length;
  let discardFuel = effectiveHand.filter((h) => !nonComboSet.has(h) && !settableSet.has(h)).length;
  const handSpellNames = effectiveHand.filter(isSpellCard);
  const hasWcSpellInHand = handSpellNames.some((n) => /Witchcrafter|Verre Magic/i.test(n));

  // Extra Deck Quick-Link target pool: check what was ALREADY summoned on Turn 1
  const quickLinkTargets = ["S:P Little Knight", "Charmer Quartet in Bloom", "Underworld Goddess of the Closed World", "Knightmare Unicorn", "Apollousa, Bow of the Goddess"];
  const edAvailable = {};
  for (const ex of deck.extraDeck || []) {
    if (quickLinkTargets.includes(ex.name)) edAvailable[ex.name] = (edAvailable[ex.name] || 0) + (ex.count || 1);
  }
  const summonedLinksT1 = [];
  for (const st of steps) {
    for (const ql of quickLinkTargets) {
      if (st.includes(`Link Summon ${ql}`) || st.includes(`SP:${ql}`)) {
        if ((edAvailable[ql] || 0) > 0) {
          edAvailable[ql]--;
          summonedLinksT1.push(ql);
        }
      }
    }
  }
  let edQuickLinkRemaining = Object.values(edAvailable).reduce((a, b) => a + b, 0);

  // Vice-Madame Non-Fusion Trigger Accounting
  const validNonFusionSc = mzone.filter(isNonFusionSpellcasterTrigger);
  const excludedFusions = mzone.filter((n) => ["Witchcrafter Pupils", "Red-Eyes Dark Dragoon", "Witchcrafter Vice-Madame"].includes(n));
  const validQuickSpells = szone.filter((s) => isQuickPlaySpell(s) && settableSet.has(s));
  const viceTriggers = validNonFusionSc.length + validQuickSpells.length;
  const hasViceMadame = mzone.includes("Witchcrafter Vice-Madame");
  const hasCelebrationOrLacrimaInGy = gy.includes("Witchcrafter Celebration") || gy.includes("Verre Magic - Lacrima of Light")
    || steps.some((s) => /Celebration|Lacrima/.test(s) && !szone.includes("Witchcrafter Celebration") && !effectiveHand.includes("Witchcrafter Celebration"));
  const unlockPupilsViaVice = hasViceMadame && !hasWcSpellInHand && hasCelebrationOrLacrimaInGy && (viceTriggers >= 2 || (viceTriggers >= 1 && spellFuel >= 1));

  const valid = [];
  const invalid = [];

  // 1. Check MZone Monsters
  const seenM = new Set();
  for (const m of mzone) {
    if (seenM.has(m)) continue;
    seenM.add(m);
    if (m === "Witchcrafter Pupils") {
      if (hasWcSpellInHand) valid.push({ name: m, int: 1, note: `Reveal ${handSpellNames.find((s) => /Witchcrafter|Verre Magic/i.test(s))}` });
      else if (unlockPupilsViaVice) valid.push({ name: m, int: 1, note: "Unlocked via Vice-Madame Trigger Chain adding Celebration from GY" });
      else invalid.push({ name: m, reason: "No Witchcrafter Spell in hand and cannot unlock via Vice-Madame chain" });
    } else if (m === "Witchcrafter Vice-Madame") {
      if (viceTriggers === 0) {
        invalid.push({ name: m, reason: `0 non-Fusion Spellcaster/Quick-Play triggers (excluded Fusions: ${excludedFusions.join(", ") || "none"})` });
      } else {
        const can2nd = (!unlockPupilsViaVice && (viceTriggers >= 2 || (viceTriggers >= 1 && spellFuel >= 1))) || viceTriggers >= 3;
        if (can2nd) {
          valid.push({ name: m, int: 2, note: `2 effects via chain (${viceTriggers} live triggers: ${[...validNonFusionSc, ...validQuickSpells].join(", ")})` });
        } else {
          valid.push({ name: m, int: 1, note: `1 effect (${viceTriggers} live trigger; remaining trigger/fuel reserved or insufficient)` });
        }
      }
    } else if (["Witchcrafter Madame Verre", "Witchcrafter Haine", "Dark Magician, the Pharaoh's Servant"].includes(m)) {
      if (spellFuel > 0) {
        spellFuel--;
        valid.push({ name: m, int: 1, note: `Uses 1 Spell discard (remaining Spell fuel=${spellFuel})` });
      } else {
        invalid.push({ name: m, reason: "Out of Spell discard fuel in hand!" });
      }
    } else if (m === "Red-Eyes Dark Dragoon") {
      if (discardFuel > 0) {
        discardFuel--;
        valid.push({ name: m, int: 1, note: `Omni-negate using 1 non-disruption discard (remaining discard fuel=${discardFuel})` });
      } else {
        invalid.push({ name: m, reason: "No non-disruption discard in hand for Dragoon negate" });
      }
    } else if (m === "I:P Masquerena") {
      if (mzone.length < 2) {
        invalid.push({ name: m, reason: "Needs another monster on field to Link Summon" });
      } else if (edQuickLinkRemaining <= 0) {
        invalid.push({ name: m, reason: `Extra Deck Quick-Link pool exhausted (already summoned T1: ${summonedLinksT1.join(", ") || "all used"})` });
      } else {
        const targetName = Object.entries(edAvailable).find(([, cnt]) => cnt > 0)?.[0] || "ED Link";
        edAvailable[targetName] = Math.max(0, (edAvailable[targetName] || 1) - 1);
        edQuickLinkRemaining--;
        valid.push({ name: m, int: 1, note: `Quick-Link into ${targetName} (remaining ED Quick-Links=${edQuickLinkRemaining})` });
      }
    } else if (deckProfile.bossProfiles?.[m] && m !== "W:P Fancy Ball" && m !== "Selene, Queen of the Master Magicians") {
      valid.push({ name: m, int: deckProfile.bossProfiles[m].intCount || 1, note: deckProfile.bossProfiles[m].kind });
    }
  }

  // 2. Check Set / SZone cards
  const hasLv5Wc = mzone.some((m) => ["Witchcrafter Vice-Madame", "Witchcrafter Madame Verre", "Witchcrafter Haine", "Witchcrafter Pupils", "Witchcrafter Marka"].includes(m));
  const hasAnyWcMon = mzone.some((m) => /Witchcrafter/i.test(m));
  const hasOpenMmz = (entry.zones || []).filter((z) => !/@EMZ/i.test(z)).length < 5;
  const seedAvailable = !mzone.includes("Witchcrafter Seed") && !gy.includes("Witchcrafter Seed");
  const bigWcAvailable = (!mzone.includes("Witchcrafter Madame Verre") && !gy.includes("Witchcrafter Madame Verre"))
    || (!mzone.includes("Witchcrafter Haine") && !gy.includes("Witchcrafter Haine"));
  const hasDmTarget = mzone.some((m) => /Dark Magician/i.test(m)) || gy.some((g) => /Dark Magician/i.test(g));
  const hasDragoonInEd = !steps.some((s) => /Fusion Summon Red-Eyes Dark Dragoon|SP:Red-Eyes Dark Dragoon/i.test(s));
  const seenS = new Set();
  for (const s of szone) {
    if (seenS.has(s)) continue;
    seenS.add(s);
    if (!settableSet.has(s)) continue;
    if (s === "The Gaze of Timaeus") {
      if (!hasDmTarget) invalid.push({ name: `${s} (Set)`, reason: "No Dark Magician on Field/GY" });
      else if (!hasDragoonInEd) invalid.push({ name: `${s} (Set)`, reason: "Dragoon already summoned from Extra Deck" });
      else if (discardFuel <= 0) invalid.push({ name: `${s} (Set)`, reason: "No non-disruption discard left for summoned Dragoon!" });
      else {
        discardFuel--;
        valid.push({ name: `${s} (Set)`, int: 1, note: `Fuses Dragoon + 1 discard (remaining discard fuel=${discardFuel})` });
      }
    } else if (s === "Witchcrafter Distortion") {
      if (!hasLv5Wc) invalid.push({ name: `${s} (Set)`, reason: "No Level 5+ Witchcrafter on field!" });
      else valid.push({ name: `${s} (Set)`, int: 1, note: "Omni-negate (Lv5+ Witchcrafter on field)" });
    } else if (s === "Witchcrafter Celebration") {
      if (!hasAnyWcMon) invalid.push({ name: `${s} (Set)`, reason: "No Witchcrafter monster on field to pop with Celebration!" });
      else valid.push({ name: `${s} (Set)`, int: 1, note: "Pop disruption (Witchcrafter monster on field)" });
    } else if (s === "Verre Magic - Lacrima of Light") {
      const viaSeed = hasOpenMmz && hasAnyWcMon && seedAvailable;
      const viaBigWc = hasOpenMmz && spellFuel > 0 && bigWcAvailable;
      if (!hasOpenMmz) {
        invalid.push({ name: `${s} (Set)`, reason: "No open Main Monster Zone for Lacrima summon!" });
      } else if (viaSeed) {
        valid.push({ name: `${s} (Set)`, int: 1, note: "Opp-Turn SS Witchcrafter Seed (with WC on field)" });
      } else if (viaBigWc) {
        spellFuel--;
        valid.push({ name: `${s} (Set)`, int: 1, note: `Opp-Turn SS Verre/Haine using 1 Spell discard (remaining Spell fuel=${spellFuel})` });
      } else {
        invalid.push({ name: `${s} (Set)`, reason: "Needs (Witchcrafter on field + Seed in Deck/Hand) OR (Spell fuel + Verre/Haine in Deck/Hand)" });
      }
    } else {
      valid.push({ name: `${s} (Set)`, int: 1, note: "Set Quick-Play / Trap disruption" });
    }
  }

  // 3. Check W:P Fancy Ball + Selene
  if (mzone.includes("W:P Fancy Ball")) {
    if (mzone.length < 2) invalid.push({ name: "Fancy Ball -> Opp-Turn Link", reason: "Needs another monster to Link" });
    else if (edQuickLinkRemaining <= 0) invalid.push({ name: "Fancy Ball -> Opp-Turn Link", reason: `Extra Deck Quick-Link pool exhausted (conflicts with ${summonedLinksT1.join(", ") || "I:P Masquerena"})` });
    else {
      const targetName = Object.entries(edAvailable).find(([, cnt]) => cnt > 0)?.[0] || "ED Link";
      edAvailable[targetName] = Math.max(0, (edAvailable[targetName] || 1) - 1);
      edQuickLinkRemaining--;
      valid.push({ name: "Fancy Ball -> Opp-Turn Link", int: 1, note: `Quick-Link into ${targetName} (remaining ED Quick-Links=${edQuickLinkRemaining})` });
    }
  }
  const hasDragoonSetup = mzone.includes("Red-Eyes Dark Dragoon") || (mzone.some((m) => /Dark Magician, the Pharaoh/i.test(m)) && szone.includes("The Gaze of Timaeus"));
  const spellCountEst = szone.filter(isSpellCard).length + (gy.length > 0 ? gy.filter(isSpellCard).length : steps.filter((s) => /Activate .*Spell|Walpurgis|Creation|Holiday|Celebration|Timaeus|Talent|Crown|Lacrima/i.test(s)).length);
  if (mzone.includes("Selene, Queen of the Master Magicians") && mzone.includes("W:P Fancy Ball") && hasDragoonSetup) {
    if (spellCountEst < 3) invalid.push({ name: "Selene -> 2nd Dragoon Negate", reason: `Only ${spellCountEst} Spells in Field/GY (needs 3)` });
    else if (discardFuel <= 0) invalid.push({ name: "Selene -> 2nd Dragoon Negate", reason: "No non-disruption discard left for revived Dragoon" });
    else {
      discardFuel--;
      valid.push({ name: "Selene -> 2nd Dragoon Negate", int: 1, note: `Selene revives Dragoon after Fancy Ball Link (${spellCountEst} Spells)` });
    }
  }

  // 4. Reject false GY credits & count Handtrap bonus
  if ((entry.summary || "").includes("Witchcrafter Distortion (GY)")) {
    invalid.push({ name: "Witchcrafter Distortion (GY)", reason: "GY effect is a search (+discard), NOT a Turn-2 disruption" });
  }
  if ((entry.summary || "").includes("Witchcrafter Marka (GY)")) {
    invalid.push({ name: "Witchcrafter Marka (GY)", reason: "Passive Leave-Field insulation only, NOT a proactive disruption" });
  }
  const keptHts = rawHand.filter((h) => nonComboSet.has(h));
  for (const ht of keptHts) {
    valid.push({ name: `${ht} (Handtrap)`, int: 1, note: "Kept in hand" });
  }

  const auditedInt = valid.reduce((a, b) => a + b.int, 0);
  return {
    label,
    reportedInt: entry.bestInt || 0,
    auditedInt,
    mzone,
    szone,
    rawHand,
    recyclableWcSpells,
    validNonFusionSc,
    excludedFusions,
    validQuickSpells,
    summonedLinksT1,
    edQuickLinkRemaining,
    valid,
    invalid,
  };
}

function exportLuaPuzzle(entry, audit) {
  fs.mkdirSync(PUZZLES_DIR, { recursive: true });
  const slug = audit.label.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "").slice(0, 60);
  const luaPath = path.join(PUZZLES_DIR, `${slug}.lua`);
  const idOf = (nm) => getCardDb(nm).meta?.id || 0;
  const lines = [
    `-- Endboard Disruption Audit Sandbox: ${audit.label}`,
    `Debug.SetAIName("Turn-2 Audit Probe")`,
    `Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI, 5)`,
    `Debug.SetPlayerInfo(0, 8000, 0, 0)`,
    `Debug.SetPlayerInfo(1, 8000, 0, 0)`,
  ];
  let ms = 0;
  for (const m of audit.mzone) {
    const id = idOf(m); if (!id) continue;
    const pos = /EMZ/.test(m) ? 5 : ms++;
    lines.push(`Debug.AddCard(${id}, 0, 0, LOCATION_MZONE, ${pos}, POS_FACEUP_ATTACK) -- ${m}`);
  }
  let ss = 0;
  for (const s of audit.szone) {
    const id = idOf(s); if (!id) continue;
    lines.push(`Debug.AddCard(${id}, 0, 0, LOCATION_SZONE, ${ss++}, POS_FACEDOWN) -- ${s}`);
  }
  for (const h of audit.rawHand) {
    const id = idOf(h); if (!id) continue;
    lines.push(`Debug.AddCard(${id}, 0, 0, LOCATION_HAND, 0, POS_FACEDOWN) -- ${h}`);
  }
  for (const g of entry.endGY || []) {
    const id = idOf(g); if (!id) continue;
    lines.push(`Debug.AddCard(${id}, 0, 0, LOCATION_GRAVE, 0, POS_FACEUP) -- ${g}`);
  }
  for (const ex of deck.extraDeck || []) {
    for (let i = 0; i < (ex.count || 1); i++) lines.push(`Debug.AddCard(${ex.id}, 0, 0, LOCATION_EXTRA, 0, POS_FACEDOWN) -- ${ex.name}`);
  }
  lines.push(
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
  return luaPath;
}

async function runLiveReplay(entry) {
  if (!Array.isArray(entry.replayResponsesBase64) || !entry.replayResponsesBase64.length || !Array.isArray(entry.handIds) || !entry.handIds.length) {
    return null;
  }
  const SYSTEM_IDS = [12580477, 55144522, 53129443, 83764718, 19613556, 70095154, 32909498, 89631139, 14558127, 10045474, 27204311, 94145021, 23434538, 42141493, 84192580, 59438930, 26932788, 70088809, 97204936, 93125329];
  const allIds = new Set([...mainDeckIds, ...extraDeckIds, ...SYSTEM_IDS, ...(deckProfile.relatedIds || [])]);
  const cardsSubset = {}, scriptsSubset = {};
  for (const id of allIds) {
    if (ocgCards[String(id)]) cardsSubset[String(id)] = ocgCards[String(id)];
    if (ocgScripts[`c${id}.lua`]) scriptsSubset[`c${id}.lua`] = ocgScripts[`c${id}.lua`];
  }
  return new Promise((resolve) => {
    const proc = spawn(SOLVER_EXE, [ROOT, "--daemon"], { windowsHide: true });
    let buf = "";
    const tm = setTimeout(() => { try { proc.kill(); } catch {} resolve(null); }, 8000);
    proc.stdout.on("data", (ch) => {
      buf += ch.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const snap = JSON.parse(line);
          if (snap.type === "snapshot" && snap.done) {
            clearTimeout(tm);
            proc.kill();
            const best = (snap.options || []).sort((a, b) => (b.bestScore || 0) - (a.bestScore || 0))[0];
            resolve(best || null);
          }
        } catch {}
      }
    });
    const solveReq = {
      cmd: "solve", runId: 1, resetTT: true, mainDeck: mainDeckIds, extraDeck: extraDeckIds,
      hand: entry.handIds, prefixResponsesBase64: entry.replayResponsesBase64,
      committedMacroSteps: (entry.steps || []).length, oppHandtraps: Array.isArray(entry.htSpecs) ? entry.htSpecs : [],
      maxDepth: 4, threads: 2, maxMs: 1500, streamCheckpointsMs: [1500],
      cardsSubset, scriptsSubset, deckProfile,
    };
    if (entry.deckSeed) solveReq.deckSeed = entry.deckSeed;
    proc.stdin.write(JSON.stringify(solveReq) + "\n");
  });
}

async function main() {
  let entries = [];
  if (SOURCE === "hof") {
    if (!fs.existsSync(hofPath)) { console.error(`Missing ${hofPath}`); process.exit(1); }
    entries = JSON.parse(fs.readFileSync(hofPath, "utf8")).map((e, i) => ({ entry: e, label: `HoF #${i + 1} (HT=${e.ht || "none"})` }));
  } else {
    if (!fs.existsSync(treePath)) { console.error(`Missing ${treePath}`); process.exit(1); }
    const rep = JSON.parse(fs.readFileSync(treePath, "utf8"));
    for (const [bName, bObj] of [["1C", rep.oneCard], ["1.5C", rep.onePointFiveCard], ["2C", rep.twoCard], ["Fuw", rep.fuwalos], ["HT", rep.htPivots]]) {
      for (const [k, v] of Object.entries(bObj || {})) {
        if ((v.bestInt || 0) > 0) entries.push({ entry: v, label: `[${bName}] ${k}` });
      }
    }
    entries.sort((a, b) => (b.entry.bestInt || 0) - (a.entry.bestInt || 0) || (b.entry.bestScore || 0) - (a.entry.bestScore || 0));
  }

  const selected = INDEX_RAW !== "" ? [entries[Number(INDEX_RAW)]].filter(Boolean) : entries.slice(0, ALL_TOP);
  console.log(`=== ENDBOARD DISRUPTION & RESOURCE-CHAIN AUDIT (${SOURCE.toUpperCase()}, ${selected.length} boards) ===`);
  for (const item of selected) {
    const a = auditEntry(item.entry, item.label);
    console.log(`\n--- ${a.label}: Reported=${a.reportedInt} INT | Audited Real=${a.auditedInt} INT ---`);
    console.log(`  MZone: ${a.mzone.join(", ") || "(empty)"}`);
    console.log(`  SZone: ${a.szone.join(", ") || "(empty)"}`);
    console.log(`  Hand:  ${a.rawHand.join(", ") || "(empty)"}${a.recyclableWcSpells.length ? ` (+End Phase recycle est: ${a.recyclableWcSpells.join(", ")})` : ""}`);
    console.log(`  Vice-Madame Triggers (${a.validNonFusionSc.length + a.validQuickSpells.length}): Non-Fusion SC=[${a.validNonFusionSc.join(", ") || "none"}], Quick-Play=[${a.validQuickSpells.join(", ") || "none"}] | Excluded Fusions=[${a.excludedFusions.join(", ") || "none"}]`);
    console.log(`  ED Quick-Links Summoned T1: [${a.summonedLinksT1.join(", ") || "none"}] | Remaining ED Quick-Links: ${a.edQuickLinkRemaining}`);
    for (const v of a.valid) console.log(`    ✅ VALID (+${v.int}): ${v.name} — ${v.note}`);
    for (const iv of a.invalid) console.log(`    ❌ INVALID / OVERCOUNTED: ${iv.name} — ${iv.reason}`);
    const live = await runLiveReplay(item.entry);
    if (live) console.log(`  Live ocgcore.dll Turn-2 Probe: ${live.bestInt} INT | ${live.summary}`);
    if (EXPORT_LUA) console.log(`  Exported EDOPro Puzzle: ${exportLuaPuzzle(item.entry, a)}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
