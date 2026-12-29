// Multi-Format Deck Importer + YGOProDeck Metadata & Cropped-Art Cache
// Supports: Konami Neuron / TCG Card DB URL, Master Duel Meta URL, .ydk, ydke://, Plain Text, and JSON/CSV export

import fs from "node:fs";
import path from "node:path";

const YGOPRO_API = "https://db.ygoprodeck.com/api/v7/cardinfo.php";

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[""'’`]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function classifyCard(apiCard) {
  const type = apiCard?.type || "";
  const race = apiCard?.race || "";
  const attr = apiCard?.attribute || "";
  const name = apiCard?.name || "";
  const tags = [];

  let cardType = "Monster";
  if (/Spell/i.test(type)) cardType = "Spell";
  else if (/Trap/i.test(type)) cardType = "Trap";
  else if (/Fusion/i.test(type)) cardType = "Fusion";
  else if (/Synchro/i.test(type)) cardType = "Synchro";
  else if (/XYZ/i.test(type)) cardType = "XYZ";
  else if (/Link/i.test(type)) cardType = "Link";

  if (/Dragon/i.test(race)) tags.push("DRAGON");
  if (/Spellcaster/i.test(race)) tags.push("SPELLCASTER");
  if (attr) tags.push(attr.toUpperCase());
  if (apiCard?.archetype) tags.push(apiCard.archetype.toUpperCase());

  const knownHandtraps = [
    "ash blossom",
    "maxx \"c\"",
    "effect veiler",
    "droll & lock bird",
    "mulcharmy",
    "nibiru",
    "infinite impermanence",
    "ghost belle",
    "ghost ogre",
    "ghost mourner",
    "bystial",
    "d.d. crow",
    "psy-framegear",
    "dimension shifter",
    "artifact lancea",
    "dominus",
  ];
  if (knownHandtraps.some((h) => norm(name).includes(h))) {
    tags.push("HANDTRAP");
  }
  if (/dracotail/i.test(name)) tags.push("DRACOTAIL");
  if (/branded|albaz|ecclesia|cartesia|albion|mirrorjade|rindbrumm|titaniklad|lubellion|fallen of the white/i.test(name)) {
    tags.push("BRANDED");
  }

  return {
    id: apiCard.id,
    name: apiCard.name,
    cardType,
    type: apiCard.type,
    race,
    attribute: attr || null,
    level: apiCard.level ?? apiCard.linkval ?? null,
    archetype: apiCard.archetype || null,
    tags: [...new Set(tags)],
  };
}

export function loadArtCacheIndex(artCacheDir) {
  const indexPath = path.join(artCacheDir, "index.json");
  if (fs.existsSync(indexPath)) {
    try {
      return JSON.parse(fs.readFileSync(indexPath, "utf8"));
    } catch {
      return { byName: {}, byId: {} };
    }
  }
  return { byName: {}, byId: {} };
}

export function saveArtCacheIndex(artCacheDir, index) {
  fs.mkdirSync(artCacheDir, { recursive: true });
  fs.writeFileSync(path.join(artCacheDir, "index.json"), JSON.stringify(index, null, 2), "utf8");
}

// Fetch card info by exact names or passcodes from YGOProDeck API
export async function lookupCardsByPasscodes(passcodes, artCacheDir) {
  const index = loadArtCacheIndex(artCacheDir);
  const missing = [...new Set(passcodes.map(String))].filter((id) => !index.byId[id]);

  // Batch in chunks of 40
  for (let i = 0; i < missing.length; i += 40) {
    const chunk = missing.slice(i, i + 40);
    const url = `${YGOPRO_API}?id=${encodeURIComponent(chunk.join(","))}`;
    const res = await fetch(url);
    if (!res.ok) continue;
    const json = await res.json();
    for (const c of json.data || []) {
      const meta = classifyCard(c);
      const cropUrl = c.card_images?.[0]?.image_url_cropped || `https://images.ygoprodeck.com/images/cards_cropped/${c.id}.jpg`;
      const entry = { ...meta, cropUrl };
      index.byId[String(c.id)] = entry;
      index.byName[norm(c.name)] = entry;
    }
  }
  saveArtCacheIndex(artCacheDir, index);
  return index;
}

export async function lookupCardsByNames(names, artCacheDir) {
  const index = loadArtCacheIndex(artCacheDir);
  const missing = [...new Set(names.map((n) => n.trim()).filter(Boolean))].filter((n) => !index.byName[norm(n)]);

  for (const name of missing) {
    try {
      let res = await fetch(`${YGOPRO_API}?name=${encodeURIComponent(name)}`);
      if (!res.ok) {
        // Fallback fuzzy search
        res = await fetch(`${YGOPRO_API}?fname=${encodeURIComponent(name)}`);
      }
      if (!res.ok) continue;
      const json = await res.json();
      const c = (json.data || []).find((x) => norm(x.name) === norm(name)) || json.data?.[0];
      if (!c) continue;
      const meta = classifyCard(c);
      const cropUrl = c.card_images?.[0]?.image_url_cropped || `https://images.ygoprodeck.com/images/cards_cropped/${c.id}.jpg`;
      const entry = { ...meta, cropUrl };
      index.byId[String(c.id)] = entry;
      index.byName[norm(c.name)] = entry;
      index.byName[norm(name)] = entry;
    } catch {
      // Ignore individual lookup failures
    }
  }

  saveArtCacheIndex(artCacheDir, index);
  return index;
}

// Download cropped card art JPEGs for all cards in a deck so the offline C# hand matcher works with 0 latency
export async function syncDeckArtCache(deck, artCacheDir) {
  fs.mkdirSync(artCacheDir, { recursive: true });
  const allCards = [...(deck.mainDeck || []), ...(deck.extraDeck || [])];
  const names = allCards.map((c) => c.name);
  const index = await lookupCardsByNames(names, artCacheDir);

  let downloaded = 0;
  let cached = 0;
  const missingArt = [];

  for (const card of allCards) {
    const entry = index.byName[norm(card.name)];
    if (!entry) {
      missingArt.push(card.name);
      continue;
    }
    card.id = entry.id;
    card.race = card.race || entry.race;
    card.attribute = card.attribute || entry.attribute;
    card.archetype = card.archetype || entry.archetype;
    card.level = card.level ?? entry.level;
    card.cardType = card.cardType || entry.cardType;
    card.tags = [...new Set([...(card.tags || []), ...(entry.tags || [])])];

    const imgFile = path.join(artCacheDir, `${entry.id}.jpg`);
    card.artFile = `${entry.id}.jpg`;
    if (fs.existsSync(imgFile) && fs.statSync(imgFile).size > 500) {
      cached++;
      continue;
    }
    try {
      const r = await fetch(entry.cropUrl);
      if (r.ok) {
        const buf = Buffer.from(await r.arrayBuffer());
        fs.writeFileSync(imgFile, buf);
        downloaded++;
      } else {
        missingArt.push(card.name);
      }
    } catch {
      missingArt.push(card.name);
    }
  }

  return { downloaded, cached, total: allCards.length, missingArt };
}

// Parse .ydk text into main/extra passcode arrays
export function parseYdk(text) {
  const main = [];
  const extra = [];
  let section = "main";
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("#main")) { section = "main"; continue; }
    if (line.startsWith("#extra")) { section = "extra"; continue; }
    if (line.startsWith("!side")) { section = "side"; continue; }
    if (line.startsWith("#")) continue;
    if (/^\d+$/.test(line)) {
      if (section === "main") main.push(line);
      else if (section === "extra") extra.push(line);
    }
  }
  return { main, extra };
}

// Parse ydke://main!extra!side! URL
export function parseYdke(ydkeUrl) {
  const stripped = String(ydkeUrl || "").trim().replace(/^ydke:\/\//i, "");
  const parts = stripped.split("!");
  const decodePart = (b64) => {
    if (!b64) return [];
    const buf = Buffer.from(b64, "base64");
    const ids = [];
    for (let i = 0; i + 4 <= buf.length; i += 4) {
      ids.push(String(buf.readUInt32LE(i)));
    }
    return ids;
  };
  return {
    main: decodePart(parts[0]),
    extra: decodePart(parts[1]),
  };
}

// Parse plain text decklist (e.g. "3x Ash Blossom & Joyous Spring" or "Ash Blossom x3")
export function parsePlainTextDeck(text) {
  const main = [];
  const extra = [];
  let section = "main";
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(extra\s*deck|#extra)/i.test(line)) { section = "extra"; continue; }
    if (/^(main\s*deck|#main)/i.test(line)) { section = "main"; continue; }
    if (/^(side\s*deck|!side)/i.test(line)) { section = "side"; continue; }
    if (section === "side") continue;

    let count = 1;
    let name = line.replace(/^[-*•]\s*/, "");
    const mPrefix = name.match(/^(\d+)\s*[xX×]?\s+(.+)$/);
    const mSuffix = name.match(/^(.+?)\s+[xX×]\s*(\d+)$/);
    if (mPrefix) {
      count = Math.min(3, Math.max(1, Number(mPrefix[1])));
      name = mPrefix[2].trim();
    } else if (mSuffix) {
      name = mSuffix[1].trim();
      count = Math.min(3, Math.max(1, Number(mSuffix[2])));
    }
    if (!name || name.length < 2) continue;
    (section === "extra" ? extra : main).push({ name, count });
  }
  return { main, extra };
}

// Parse Konami Official Card Database (Neuron / Linked Decklist) public URL
// e.g. https://www.db.yugioh-card.com/yugiohdb/member_deck.action?ope=1&wname=...
export async function parseKonamiNeuronUrl(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
  });
  if (!res.ok) throw new Error(`Konami DB returned HTTP ${res.status}`);
  const html = await res.text();

  const extractSection = (idAttr) => {
    const idx = html.indexOf(`id="${idAttr}"`);
    if (idx < 0) return [];
    const nextSection = html.indexOf("class=\"deck_set\"", idx + 20);
    const slice = nextSection > idx ? html.slice(idx, nextSection) : html.slice(idx, idx + 60000);
    const counts = new Map();
    const re = /class="card_name"[^>]*>([^<]+)</g;
    let m;
    while ((m = re.exec(slice)) !== null) {
      const name = m[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
      if (!name) continue;
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    return [...counts.entries()].map(([name, count]) => ({ name, count }));
  };

  const main = extractSection("main");
  const extra = extractSection("extra");
  if (main.length === 0) {
    throw new Error("Could not find cards on that Konami Neuron page. Make sure the deck is set to Public.");
  }
  return { main, extra };
}

// Parse Master Duel Meta deck URL
export async function parseMasterDuelMetaUrl(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
  });
  if (!res.ok) throw new Error(`Master Duel Meta returned HTTP ${res.status}`);
  const html = await res.text();

  // MDM embeds deck JSON inside Svelte/script data ("main":[...],"extra":[...])
  const mainMatch = html.match(/"main"\s*:\s*(\[\s*\{[\s\S]*?\}\s*\])/);
  const extraMatch = html.match(/"extra"\s*:\s*(\[\s*\{[\s\S]*?\}\s*\])/);

  const parseArr = (m) => {
    if (!m) return [];
    try {
      const arr = JSON.parse(m[1]);
      return arr
        .map((item) => ({
          name: item?.card?.name || item?.name || "",
          count: Number(item?.amount ?? item?.count ?? 1),
        }))
        .filter((x) => x.name);
    } catch {
      return [];
    }
  };

  const main = parseArr(mainMatch);
  const extra = parseArr(extraMatch);
  if (main.length === 0) {
    throw new Error("Could not extract decklist from that Master Duel Meta URL. Try exporting YDK/YDKE from MDM and pasting it here.");
  }
  return { main, extra };
}

function collapsePasscodes(ids, index) {
  const map = new Map();
  for (const id of ids) {
    const entry = index.byId[String(id)];
    const name = entry ? entry.name : `Card #${id}`;
    if (!map.has(name)) {
      map.set(name, {
        ...(entry || { id: Number(id), name, cardType: "Monster", tags: [] }),
        count: 0,
      });
    }
    map.get(name).count += 1;
  }
  return [...map.values()];
}

export async function importDeck({ input, format = "auto", deckName = "Imported Deck", artCacheDir }) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Empty deck input.");

  let detected = format;
  if (detected === "auto") {
    if (/^ydke:\/\//i.test(raw)) detected = "ydke";
    else if (/db\.yugioh-card\.com/i.test(raw)) detected = "neuron";
    else if (/masterduelmeta\.com/i.test(raw)) detected = "mdm";
    else if (/^#main|^\d{6,9}\r?$/m.test(raw)) detected = "ydk";
    else detected = "text";
  }

  let mainDeck = [];
  let extraDeck = [];

  if (detected === "ydk" || detected === "ydke") {
    const parsed = detected === "ydke" ? parseYdke(raw) : parseYdk(raw);
    const index = await lookupCardsByPasscodes([...parsed.main, ...parsed.extra], artCacheDir);
    mainDeck = collapsePasscodes(parsed.main, index);
    extraDeck = collapsePasscodes(parsed.extra, index);
  } else {
    let parsed;
    if (detected === "neuron") parsed = await parseKonamiNeuronUrl(raw);
    else if (detected === "mdm") parsed = await parseMasterDuelMetaUrl(raw);
    else parsed = parsePlainTextDeck(raw);

    const allNames = [...parsed.main, ...parsed.extra].map((c) => c.name);
    const index = await lookupCardsByNames(allNames, artCacheDir);

    const enrichList = (list) =>
      list.map((c) => {
        const entry = index.byName[norm(c.name)];
        return entry
          ? { ...entry, count: c.count }
          : { name: c.name, count: c.count, cardType: "Monster", tags: [] };
      });

    // If user pasted flat text without "Extra Deck" header, auto-separate Fusion/Synchro/XYZ/Link!
    const enrichedMain = enrichList(parsed.main);
    const enrichedExtra = enrichList(parsed.extra);
    if (enrichedExtra.length === 0) {
      for (const c of enrichedMain) {
        if (["Fusion", "Synchro", "XYZ", "Link"].includes(c.cardType)) extraDeck.push(c);
        else mainDeck.push(c);
      }
    } else {
      mainDeck = enrichedMain;
      extraDeck = enrichedExtra;
    }
  }

  const deck = {
    id: deckName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `deck-${Date.now()}`,
    name: deckName,
    source: detected,
    updatedAt: new Date().toISOString().slice(0, 10),
    mainDeck,
    extraDeck,
  };

  const artSync = await syncDeckArtCache(deck, artCacheDir);
  return { deck, artSync, detectedFormat: detected };
}

// Export deck to clean parseable CSV, YDK, or YDKE
export function exportDeck(deck, format = "json") {
  if (format === "csv") {
    const header = "section,count,name,cardType,level,attribute,race,archetype,passcode,tags";
    const rows = [];
    for (const [sec, list] of [["Main", deck.mainDeck || []], ["Extra", deck.extraDeck || []]]) {
      for (const c of list) {
        const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        rows.push(
          [sec, c.count, esc(c.name), esc(c.cardType), c.level ?? "", esc(c.attribute), esc(c.race), esc(c.archetype), c.id ?? "", esc((c.tags || []).join("|"))].join(",")
        );
      }
    }
    return [header, ...rows].join("\n");
  }

  if (format === "ydk") {
    const lines = ["#created by MD Combo Facilitator", "#main"];
    for (const c of deck.mainDeck || []) {
      if (!c.id) continue;
      for (let i = 0; i < (c.count || 1); i++) lines.push(String(c.id));
    }
    lines.push("#extra");
    for (const c of deck.extraDeck || []) {
      if (!c.id) continue;
      for (let i = 0; i < (c.count || 1); i++) lines.push(String(c.id));
    }
    lines.push("!side");
    return lines.join("\n");
  }

  if (format === "ydke") {
    const encodeIds = (list) => {
      const ids = [];
      for (const c of list || []) {
        if (!c.id) continue;
        for (let i = 0; i < (c.count || 1); i++) ids.push(Number(c.id));
      }
      const buf = Buffer.alloc(ids.length * 4);
      ids.forEach((id, i) => buf.writeUInt32LE(id, i * 4));
      return buf.toString("base64");
    };
    return `ydke://${encodeIds(deck.mainDeck)}!${encodeIds(deck.extraDeck)}!!`;
  }

  return JSON.stringify(deck, null, 2);
}
