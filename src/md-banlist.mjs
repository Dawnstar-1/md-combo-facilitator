// Master Duel Banlist & Deck Legality Module (Dec 2026 default + custom .lflist.conf support)
// Enforces 0/1/2/3 copy limits, alias sharing, 40-60 Main Deck, and 0-15 Extra Deck.
//
// CLI:
//   node src/md-banlist.mjs --build
//   node src/md-banlist.mjs --check data/decks/fiendsmith-unchained.json

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DEFAULT_BANLIST_JSON = path.join(ROOT, "data", "md-banlist.json");
const OCG_LFLIST_REF = "C:\\ProjectIgnis\\repositories\\lflists\\OCG.lflist.conf";

const MD_OVERRIDES_DEC_2026 = {
  0: [
    "Secreterion Dragon",
    "Beatrice, Lady of the Eternal",
    "Apollousa, Bow of the Goddess",
    "Chaos Ruler, the Chaotic Magical Dragon",
    "Crystron Halqifibrax",
    "Abyss Dweller",
    "Artifact Scythe",
    "Knightmare Mermaid",
    "Mystic Mine",
    "Imperial Order",
    "Vanity's Emptiness",
    "Summon Limit",
    "Block Dragon",
    "Toadally Awesome",
    "Union Carrier",
    "Terraforming",
    "Instant Fusion",
    "Pot of Greed",
    "Graceful Charity",
    "Delinquent Duo",
    "Painful Choice",
    "Substitoad",
    "Called by the Grave",
  ],
  1: [
    "Maxx \"C\"",
    "Crossout Designator",
    "S:P Little Knight",
    "Kashtira Fenrir",
    "Fallen of the White Dragon",
    "Ketu Dracotail",
    "Obedience Schooled",
    "One for One",
    "Foolish Burial",
    "Reinforcement of the Army",
    "Harpie's Feather Duster",
    "Monster Reborn",
    "Change of Heart",
    "Skill Drain",
    "Gozen Match",
    "Rivalry of Warlords",
    "There Can Be Only One",
    "Anti-Spell Fragrance",
    "Dimension Shifter",
    "Pot of Prosperity",
    "Pot of Extravagance",
    "Pot of Desires",
    "WANTED: Seeker of Sinful Spoils",
    "Bonfire",
    "Branded Fusion",
    "Rite of Aramesir",
    "Water Enchantress of the Temple",
    "Bystial Magnamhut",
    "Bystial Druiswurm",
    "Bystial Baldrake",
    "Phantom of Yubel",
    "Moon of the Closed Heaven",
    "Predaplant Verte Anaconda",
    "Zoodiac Broadbull",
  ],
  2: [
    "Droll & Lock Bird",
    "Fiendsmith Engraver",
    "Kashtira Unicorn",
    "Nadir Servant",
    "Emergency Teleport",
    "PSY-Framegear Gamma",
    "Gold Sarcophagus",
    "Lightning Storm",
  ],
  3: [
    "Ash Blossom & Joyous Spring",
    "Infinite Impermanence",
    "Mulcharmy Fuwalos",
    "Mulcharmy Purulia",
    "Forbidden Droplet",
    "Super Polymerization",
    "Triple Tactics Talent",
    "Triple Tactics Thrust",
    "Spright Elf",
    "Spright Starter",
    "Effect Veiler",
    "Ghost Ogre & Snow Rabbit",
    "Ghost Belle & Haunted Mansion",
    "Nibiru, the Primal Being",
    "Unchained Soul of Sharvara",
    "Vanquish Soul Jiaolong",
    "Treasures of the Kings",
    "Baronne de Fleur",
    "Borreload Savage Dragon",
    "Red-Eyes Dark Dragoon",
  ],
};

function findIdsByName(name, ocgCards) {
  const low = String(name || "").trim().toLowerCase();
  const ids = [];
  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if ((c?.n || "").toLowerCase() === low) ids.push(Number(idStr));
  }
  return ids;
}

export function parseLflistConf(filePath) {
  const limits = new Map();
  if (!filePath || !fs.existsSync(filePath)) return limits;
  const text = fs.readFileSync(filePath, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("!") || line.startsWith("$")) continue;
    const m = /^(\d+)\s+([0-3])\b/.exec(line);
    if (!m) continue;
    limits.set(Number(m[1]), Number(m[2]));
  }
  return limits;
}

export function buildDefaultMdBanlist(ocgCards) {
  const limitsById = {};
  const limitsByName = {};

  // 1. Seed universally banned/limited classics from read-only EDOPro OCG lflist if available
  if (fs.existsSync(OCG_LFLIST_REF)) {
    const ocgMap = parseLflistConf(OCG_LFLIST_REF);
    for (const [id, lim] of ocgMap.entries()) {
      limitsById[String(id)] = lim;
      const c = ocgCards?.[String(id)];
      if (c?.n) limitsByName[c.n.toLowerCase()] = lim;
    }
  }

  // 2. Apply accurate Dec 2026 Master Duel overrides (both by ID + alias + normalized name)
  for (const [limStr, names] of Object.entries(MD_OVERRIDES_DEC_2026)) {
    const lim = Number(limStr);
    for (const nm of names) {
      const low = nm.toLowerCase();
      if (lim === 3) delete limitsByName[low];
      else limitsByName[low] = lim;
      const ids = findIdsByName(nm, ocgCards);
      for (const id of ids) {
        if (lim === 3) delete limitsById[String(id)];
        else limitsById[String(id)] = lim;
        const c = ocgCards?.[String(id)];
        if (c?.al) {
          if (lim === 3) delete limitsById[String(c.al)];
          else limitsById[String(c.al)] = lim;
        }
      }
    }
  }

  return {
    name: "Master Duel (Dec 2026)",
    generatedAt: new Date().toISOString(),
    baseRef: fs.existsSync(OCG_LFLIST_REF) ? OCG_LFLIST_REF : "none",
    limitsById,
    limitsByName,
  };
}

export function loadBanlist({ lflistPath = "", ocgCards = null, disabled = false } = {}) {
  if (disabled) {
    return { name: "No Banlist (3-copy cap only)", limitsById: {}, limitsByName: {}, disabled: true };
  }
  const cards = ocgCards || JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
  if (lflistPath) {
    const abs = path.resolve(ROOT, lflistPath);
    const map = parseLflistConf(abs);
    const limitsById = {};
    const limitsByName = {};
    for (const [id, lim] of map.entries()) {
      limitsById[String(id)] = lim;
      const c = cards[String(id)];
      if (c?.n) limitsByName[c.n.toLowerCase()] = lim;
    }
    return { name: path.basename(abs), limitsById, limitsByName, source: abs };
  }
  if (fs.existsSync(DEFAULT_BANLIST_JSON)) {
    try {
      return JSON.parse(fs.readFileSync(DEFAULT_BANLIST_JSON, "utf8"));
    } catch {}
  }
  const built = buildDefaultMdBanlist(cards);
  fs.mkdirSync(path.dirname(DEFAULT_BANLIST_JSON), { recursive: true });
  fs.writeFileSync(DEFAULT_BANLIST_JSON, JSON.stringify(built, null, 2), "utf8");
  return built;
}

export function getCardLimit(idOrName, banlist, ocgCards) {
  if (!banlist || banlist.disabled) return 3;
  const byId = banlist.limitsById || {};
  const byName = banlist.limitsByName || {};

  if (typeof idOrName === "number" || /^\d+$/.test(String(idOrName))) {
    const idStr = String(Number(idOrName));
    if (Object.prototype.hasOwnProperty.call(byId, idStr)) return byId[idStr];
    const c = ocgCards?.[idStr];
    if (c?.al && Object.prototype.hasOwnProperty.call(byId, String(c.al))) return byId[String(c.al)];
    if (c?.n && Object.prototype.hasOwnProperty.call(byName, c.n.toLowerCase())) return byName[c.n.toLowerCase()];
    return 3;
  }
  const low = String(idOrName || "").trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(byName, low)) return byName[low];
  return 3;
}

export function validateDeckLegality(deckObj, banlist, ocgCards) {
  const violations = [];
  const mainList = deckObj?.mainDeck || [];
  const extraList = deckObj?.extraDeck || [];
  const mainCount = mainList.reduce((a, c) => a + (c.count || 1), 0);
  const extraCount = extraList.reduce((a, c) => a + (c.count || 1), 0);

  if (mainCount < 40) violations.push(`Main Deck too small (${mainCount} < 40)`);
  if (mainCount > 60) violations.push(`Main Deck too large (${mainCount} > 60)`);
  if (extraCount > 15) violations.push(`Extra Deck too large (${extraCount} > 15)`);

  // Aggregate copies across Main + Extra sharing canonical name / alias
  const totals = new Map();
  const sampleId = new Map();
  for (const c of [...mainList, ...extraList]) {
    const entry = ocgCards?.[String(c.id)];
    const canon = (entry?.al && ocgCards?.[String(entry.al)]?.n) || c.name || entry?.n || `#${c.id}`;
    const key = canon.toLowerCase();
    totals.set(key, (totals.get(key) || 0) + (c.count || 1));
    if (!sampleId.has(key)) sampleId.set(key, { id: c.id, name: canon });
  }
  for (const [key, cnt] of totals.entries()) {
    const { id, name } = sampleId.get(key);
    const lim = getCardLimit(id, banlist, ocgCards);
    if (cnt > lim) {
      violations.push(`${name}: ${cnt}x exceeds limit ${lim}x`);
    }
  }
  return { legal: violations.length === 0, mainCount, extraCount, violations };
}

export function clampDeckToBanlist(deckObj, banlist, ocgCards) {
  const clampList = (arr) => {
    const out = [];
    const seenName = new Map();
    for (const c of arr || []) {
      const lim = getCardLimit(c.id || c.name, banlist, ocgCards);
      if (lim <= 0) continue;
      const key = String(c.name || ocgCards?.[String(c.id)]?.n || c.id).toLowerCase();
      const used = seenName.get(key) || 0;
      const room = lim - used;
      if (room <= 0) continue;
      const kept = Math.min(c.count || 1, room);
      seenName.set(key, used + kept);
      out.push({ ...c, count: kept });
    }
    return out;
  };
  const mainDeck = clampList(deckObj?.mainDeck);
  const extraDeck = clampList(deckObj?.extraDeck).slice(0, 15);
  return {
    ...deckObj,
    mainDeck,
    extraDeck,
    mainCount: mainDeck.reduce((a, c) => a + (c.count || 1), 0),
    extraCount: extraDeck.reduce((a, c) => a + (c.count || 1), 0),
  };
}

// CLI entrypoint
const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectCli) {
  const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8")).cards || {};
  const args = process.argv.slice(2);
  if (args.includes("--build") || !fs.existsSync(DEFAULT_BANLIST_JSON)) {
    const built = buildDefaultMdBanlist(ocgCards);
    fs.writeFileSync(DEFAULT_BANLIST_JSON, JSON.stringify(built, null, 2), "utf8");
    console.log(`Built ${path.relative(ROOT, DEFAULT_BANLIST_JSON)} (${Object.keys(built.limitsById).length} ID entries, ${Object.keys(built.limitsByName).length} name entries)`);
    const probes = [
      'Maxx "C"',
      "Crossout Designator",
      "Called by the Grave",
      "Fiendsmith Engraver",
      "Droll & Lock Bird",
      "Secreterion Dragon",
      "Moon of the Closed Heaven",
      "Unchained Soul of Sharvara",
      "Ash Blossom & Joyous Spring",
      "S:P Little Knight",
      "Triple Tactics Talent",
      "Forbidden Droplet",
      "Pot of Greed",
    ];
    for (const p of probes) {
      console.log(`  ${p.padEnd(30)} => ${getCardLimit(p, built, ocgCards)}`);
    }
  }
  const chkIdx = args.indexOf("--check");
  if (chkIdx >= 0 && args[chkIdx + 1]) {
    const ban = loadBanlist({ ocgCards });
    const deck = JSON.parse(fs.readFileSync(path.resolve(ROOT, args[chkIdx + 1]), "utf8"));
    const v = validateDeckLegality(deck, ban, ocgCards);
    console.log(`CHECK ${args[chkIdx + 1]}: ${v.legal ? "LEGAL" : "ILLEGAL"} (${v.mainCount}M/${v.extraCount}E)`);
    for (const msg of v.violations) console.log(`  - ${msg}`);
  }
}
