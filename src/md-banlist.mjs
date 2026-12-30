// Master Duel Banlist & Deck Legality Module (Exact Jan 8, 2027 official list + custom .lflist.conf support)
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

// Exact official Master Duel Forbidden & Limited List (effective January 8, 2027)
// Source: https://www.masterduelmeta.com/forbidden-limited-list (113 Forbidden, 80 Limited, 18 Semi-Limited)
const MD_BANLIST_JAN_2027 = {
  0: [
    "Abyss Dweller",
    "Agido the Ancient Sentinel",
    "Amazoness Archer",
    "Anti-Spell Fragrance",
    "Apollousa, Bow of the Goddess",
    "Appointer of the Red Lotus",
    "Archlord Kristya",
    "Artifact Mjollnir",
    "Artifact Scythe",
    "Barrier Statue of the Drought",
    "Barrier Statue of the Stormwinds",
    "Beatrice, Lady of the Eternal",
    "Blackwing - Gofu the Vague Shadow",
    "Branded Expulsion",
    "Butterfly Dagger - Elma",
    "Called by the Grave",
    "Cannon Soldier",
    "Cannon Soldier MK-2",
    "Card of Demise",
    "Card of Safe Return",
    "Catapult Turtle",
    "Chaos Ruler, the Chaotic Magical Dragon",
    "Cold Wave",
    "Confiscation",
    "Crystron Halqifibrax",
    "Cyber-Stein",
    "Dandylion",
    "Delinquent Duo",
    "Dimension Fusion",
    "Dimension Shifter",
    "Divine Sword - Phoenix Blade",
    "Djinn Releaser of Rituals",
    "Dracotail Phryxul",
    "Evilswarm Ouroboros",
    "Fiber Jar",
    "Fishborg Blaster",
    "Fossil Dyna Pachycephalo",
    "Giant Trunade",
    "Gimmick Puppet Nightmare",
    "Go! - D/D/D Divine Zero King Rage",
    "Graceful Charity",
    "Grinder Golem",
    "Guardragon Agarpain",
    "Guardragon Elpy",
    "Harpie's Feather Storm",
    "Hot Red Dragon Archfiend King Calamity",
    "Ido the Supreme Magical Force",
    "Imperial Order",
    "Jowgen the Spiritualist",
    "Kaiser Colosseum",
    "Kelbek the Ancient Vanguard",
    "Knightmare Corruptor Iblee",
    "Last Turn",
    "Last Will",
    "Lavalval Chain",
    "Level Eater",
    "Life Equalizer",
    "Linkross",
    "Lyrilusc - Independent Nightingale",
    "Magical Explosion",
    "Magical Scientist",
    "Maliss <Q> Red Ransom",
    "Mass Driver",
    "Mirage of Nightmare",
    "Mystic Mine",
    "Naturia Rosewhip",
    "Number 16: Shock Master",
    "Number 41: Bagooska the Terribly Tired Tapir",
    "Number 67: Pair-a-Dice Smasher",
    "Number 86: Heroic Champion - Rhongomyniad",
    "Number 89: Diablosis the Mind Hacker",
    "Number 95: Galaxy-Eyes Dark Matter Dragon",
    "Number S0: Utopic ZEXAL",
    "Outer Entity Azathot",
    "Painful Choice",
    "Performapal Five-Rainbow Magician",
    "Phantasmal Lord Ultimitl Bishbaalkin",
    "Phoenixian Cluster Amaryllis",
    "Pot of Greed",
    "Pot of Prosperity",
    "Primeval Planet Perlereino",
    "Protectcode Talker",
    "Protector of the Sanctuary",
    "PSY-Framelord Omega",
    "Return from the Different Dimension",
    "Royal Oppression",
    "Ryzeal Cross",
    "Secret Village of the Spellcasters",
    "Secreterion Dragon",
    "Self-Destruct Button",
    "Set Rotation",
    "Sixth Sense",
    "Smoke Grenade of the Thief",
    "Soul Charge",
    "Spell Canceller",
    "Substitoad",
    "Summon Limit",
    "Superheavy Samurai Soulbreaker Armor",
    "Synchro Overtake",
    "Tearlaments Merrli",
    "Tempest Magician",
    "Terraforming",
    "The Forceful Sentry",
    "The Tyrant Neptune",
    "Toadally Awesome",
    "Toon Cannon Soldier",
    "Topologic Gumblar Dragon",
    "Trap Dustshoot",
    "True King of All Calamities",
    "Ultimate Offering",
    "Union Carrier",
    "Vanity's Emptiness",
    "Wind-Up Hunter",
  ],
  1: [
    "Allure of Darkness",
    "Amano-Iwato",
    "Blaze Fenix, the Burning Bombardment Bird",
    "Bonfire",
    "Branded Fusion",
    "Bystial Magnamhut",
    "Card Destruction",
    "Crossout Designator",
    "Cupsy☆Yummy",
    "Dracotail Lukias",
    "Elfnote Power Patron",
    "Elfnote Tinia",
    "Exodia the Forbidden One",
    "Ext Ryzeal",
    "Fairy Tail - Snow",
    "Fallen of the White Dragon",
    "Floowandereeze and the Magnificent Map",
    "Foolish Burial",
    "Foolish Burial Goods",
    "Gold Sarcophagus",
    "Gozen Match",
    "Harpie's Feather Duster",
    "Heavy Storm",
    "Herald of Orange Light",
    "Herald of the Arc Light",
    "Inspector Boarder",
    "Instant Fusion",
    "Keldo the Sacred Protector",
    "Ketu Dracotail",
    "Kewl Tune Cue",
    "Kewl Tune Mix",
    "Kewl Tune Reco",
    "Kewl Tune Rotary",
    "Left Arm of the Forbidden One",
    "Left Leg of the Forbidden One",
    "Maliss <P> Chessy Cat",
    "Maliss <P> Dormouse",
    "Maliss <P> White Rabbit",
    "Maliss in Underground",
    "Maxx \"C\"",
    "Mitsurugi Prayers",
    "Monster Reborn",
    "Mudora the Sword Oracle",
    "Obedience Schooled",
    "One Day of Peace",
    "One for One",
    "Perfectron Hydradrive Dragon",
    "Pot of Duality",
    "Pot of Extravagance",
    "Predaplant Verte Anaconda",
    "Premature Burial",
    "Pressured Planet Wraitsoth",
    "PSY-Framegear Gamma",
    "Radiant Typhoon Vision",
    "Rahu Dracotail",
    "Reinforcement of the Army",
    "Right Arm of the Forbidden One",
    "Right Leg of the Forbidden One",
    "Rivalry of Warlords",
    "Runick Destruction",
    "Runick Fountain",
    "Sangen Kaimen",
    "Sangen Summoning",
    "Skill Drain",
    "Sky Striker Mecha - Hornet Drones",
    "Snake-Eye Ash",
    "Solemn Judgment",
    "Solemn Strike",
    "Solemn Warning",
    "Superheavy Samurai Soulpiercer",
    "Sword Ryzeal",
    "Synchro Zone",
    "Tearlaments Kashtira",
    "Tearlaments Kitkallos",
    "Tearlaments Sulliek",
    "Tenpai Dragon Chundra",
    "That Grass Looks Greener",
    "There Can Be Only One",
    "WANTED: Seeker of Sinful Spoils",
    "Zoodiac Broadbull",
  ],
  2: [
    "Ame no Habakiri no Mitsurugi",
    "D.D. Dynamite",
    "Dracotail Mululu",
    "Droll & Lock Bird",
    "K9-66a Jokul",
    "Kashtira Unicorn",
    "Kewl Tune Synchro",
    "Marshmao☆Yummy",
    "Necroface",
    "Radiant Typhoon Chant",
    "Red Reboot",
    "Runick Freezing Curses",
    "Runick Slumber",
    "Runick Tip",
    "Super Polymerization",
    "Tearlaments Scheiren",
    "The Fallen & The Virtuous",
    "Zoodiac Ratpier",
  ],
};

function normName(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/[<>]/g, "")
    .replace(/[☆★♪♫]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function findIdsByName(name, ocgCards) {
  const low = String(name || "").trim().toLowerCase();
  const exact = [];
  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if ((c?.n || "").toLowerCase() === low) exact.push(Number(idStr));
  }
  if (exact.length > 0) return exact;
  const target = normName(name);
  const fuzzy = [];
  for (const [idStr, c] of Object.entries(ocgCards || {})) {
    if (normName(c?.n) === target) fuzzy.push(Number(idStr));
  }
  return fuzzy;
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
  const unresolved = [];

  for (const [limStr, names] of Object.entries(MD_BANLIST_JAN_2027)) {
    const lim = Number(limStr);
    for (const nm of names) {
      const low = nm.toLowerCase();
      limitsByName[low] = lim;
      const ids = findIdsByName(nm, ocgCards);
      if (ids.length === 0) {
        unresolved.push(`${nm} (${lim})`);
        continue;
      }
      for (const id of ids) {
        limitsById[String(id)] = lim;
        const c = ocgCards?.[String(id)];
        if (c?.n) limitsByName[c.n.toLowerCase()] = lim;
        // Only propagate banlist limit to true alternate arts (identical name), NOT "always treated as" different cards
        // (e.g., Fallen of the White Dragon=1 must NOT falsely cap Fallen of Albaz=3!).
        if (c?.al) {
          const ac = ocgCards?.[String(c.al)];
          if (ac?.n && ac.n.toLowerCase() === (c.n || "").toLowerCase()) {
            limitsById[String(c.al)] = lim;
          }
        }
      }
    }
  }

  return {
    name: "Master Duel (Jan 8, 2027)",
    generatedAt: new Date().toISOString(),
    baseRef: "masterduelmeta.com/forbidden-limited-list (effective 2027-01-08)",
    unresolved,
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
    if (c?.n && Object.prototype.hasOwnProperty.call(byName, c.n.toLowerCase())) return byName[c.n.toLowerCase()];
    if (c?.al) {
      const ac = ocgCards?.[String(c.al)];
      if (ac?.n && ac.n.toLowerCase() === (c.n || "").toLowerCase() && Object.prototype.hasOwnProperty.call(byId, String(c.al))) {
        return byId[String(c.al)];
      }
    }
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

  // 1. Check per-card-ID / exact-name limit (e.g., Fallen of the White Dragon <= 1, Fallen of Albaz <= 3)
  const perNameTotals = new Map();
  const perNameSample = new Map();
  // 2. Check combined alias-shared copy limit (max 3 across "always treated as" cards like Albaz + Fallen of the White Dragon)
  const aliasTotals = new Map();
  const aliasSample = new Map();
  for (const c of [...mainList, ...extraList]) {
    const entry = ocgCards?.[String(c.id)];
    const cnt = c.count || 1;
    const ownName = entry?.n || c.name || `#${c.id}`;
    const ownKey = ownName.toLowerCase();
    perNameTotals.set(ownKey, (perNameTotals.get(ownKey) || 0) + cnt);
    if (!perNameSample.has(ownKey)) perNameSample.set(ownKey, { id: c.id, name: ownName });

    const canon = (entry?.al && ocgCards?.[String(entry.al)]?.n) || ownName;
    const canonKey = canon.toLowerCase();
    aliasTotals.set(canonKey, (aliasTotals.get(canonKey) || 0) + cnt);
    if (!aliasSample.has(canonKey)) aliasSample.set(canonKey, { name: canon });
  }
  for (const [key, cnt] of perNameTotals.entries()) {
    const { id, name } = perNameSample.get(key);
    const lim = getCardLimit(id, banlist, ocgCards);
    if (cnt > lim) {
      violations.push(`${name}: ${cnt}x exceeds limit ${lim}x`);
    }
  }
  for (const [key, cnt] of aliasTotals.entries()) {
    if (cnt > 3) {
      const { name } = aliasSample.get(key);
      violations.push(`${name} (shared name): ${cnt}x exceeds limit 3x`);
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
    console.log(`Built ${path.relative(ROOT, DEFAULT_BANLIST_JSON)} (${Object.keys(built.limitsById).length} ID entries, ${Object.keys(built.limitsByName).length} name entries, unresolved=${(built.unresolved || []).length})`);
    if ((built.unresolved || []).length > 0) {
      console.log(`  UNRESOLVED: ${built.unresolved.join(", ")}`);
    }
    const probes = [
      'Maxx "C"',
      "Crossout Designator",
      "Called by the Grave",
      "Dominus Impulse",
      "Emergency Teleport",
      "Fiendsmith Engraver",
      "Protectcode Talker",
      "Ice Ryzeal",
      "Ext Ryzeal",
      "Sword Ryzeal",
      "Ryzeal Cross",
      "Maliss <P> White Rabbit",
      "Maliss <P> Chessy Cat",
      "Maliss <P> Dormouse",
      "Maliss in Underground",
      "Maliss <Q> Red Ransom",
      "S:P Little Knight",
      "PSY-Framegear Gamma",
      "Instant Fusion",
      "Super Polymerization",
      "Synchro Overtake",
      "The Fallen & The Virtuous",
      "Secreterion Dragon",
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
