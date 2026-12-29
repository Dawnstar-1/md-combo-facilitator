// Fast Offline-First Universal .ydk Importer
// Resolves all #main / #extra passcodes directly against EDOPro's 24,566-card data/ocg-cards.json,
// runs the Universal Lua Card Analyzer (src/ocg-card-analyzer.mjs), and syncs missing cropped art.

import fs from "node:fs";
import path from "node:path";
import { analyzeDeckForOcg } from "./ocg-card-analyzer.mjs";

const TYPE_SPELL   = 0x2;
const TYPE_TRAP    = 0x4;
const TYPE_FUSION  = 0x40;
const TYPE_SYNCHRO = 0x2000;
const TYPE_XYZ     = 0x800000;
const TYPE_LINK    = 0x4000000;

function slugify(s) {
  return String(s || "ydk-deck")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "ydk-deck";
}

function classifyCardType(t) {
  if (t & TYPE_TRAP) return "Trap";
  if (t & TYPE_SPELL) return "Spell";
  if (t & TYPE_LINK) return "Link";
  if (t & TYPE_XYZ) return "XYZ";
  if (t & TYPE_SYNCHRO) return "Synchro";
  if (t & TYPE_FUSION) return "Fusion";
  return "Monster";
}

export function parseYdkText(ydkText) {
  const main = [];
  const extra = [];
  const side = [];
  let section = "main";
  for (const rawLine of String(ydkText || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#main/i.test(line)) { section = "main"; continue; }
    if (/^#extra/i.test(line)) { section = "extra"; continue; }
    if (/^!side/i.test(line)) { section = "side"; continue; }
    if (line.startsWith("#") || line.startsWith("!")) continue;
    const id = Number(line);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (section === "main") main.push(id);
    else if (section === "extra") extra.push(id);
    else side.push(id);
  }
  return { main, extra, side };
}

async function downloadArtIfMissing(id, artCacheDir) {
  if (!artCacheDir) return false;
  fs.mkdirSync(artCacheDir, { recursive: true });
  const dst = path.join(artCacheDir, `${id}.jpg`);
  if (fs.existsSync(dst) && fs.statSync(dst).size > 800) return true;
  try {
    const url = `https://images.ygoprodeck.com/images/cards_cropped/${id}.jpg`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 800) return false;
    fs.writeFileSync(dst, buf);
    return true;
  } catch {
    return false;
  }
}

export async function importYdkDeck({ ydkText, ydkPath, deckName, rootDir, artCacheDir, syncArt = true }) {
  const rawText = ydkText || (ydkPath && fs.existsSync(ydkPath) ? fs.readFileSync(ydkPath, "utf8") : "");
  if (!rawText.trim()) throw new Error("Empty YDK input");

  const parsed = parseYdkText(rawText);
  if (parsed.main.length === 0) throw new Error("No #main cards found in YDK");

  const ocgCards = JSON.parse(fs.readFileSync(path.join(rootDir, "data", "ocg-cards.json"), "utf8")).cards || {};
  const ocgScripts = JSON.parse(fs.readFileSync(path.join(rootDir, "data", "ocg-scripts.json"), "utf8")) || {};

  const collapse = (ids) => {
    const counts = new Map();
    const order = [];
    for (const id of ids) {
      if (!counts.has(id)) order.push(id);
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    return order.map((id) => {
      const c = ocgCards[String(id)];
      const t = Number(c?.t || 0);
      return {
        id,
        name: c?.n || `#${id}`,
        count: counts.get(id),
        cardType: classifyCardType(t),
        level: Number(c?.lv || 0),
        artFile: `${id}.jpg`,
        hasLua: Boolean(ocgScripts[`c${id}.lua`]),
      };
    });
  };

  const mainDeck = collapse(parsed.main);
  const extraDeck = collapse(parsed.extra);
  const profile = analyzeDeckForOcg(parsed.main, parsed.extra, ocgCards, ocgScripts);

  let artDownloaded = 0;
  let artCached = 0;
  if (syncArt && artCacheDir) {
    const uniq = [...new Set([...parsed.main, ...parsed.extra])];
    // Download in parallel batches of 8
    for (let i = 0; i < uniq.length; i += 8) {
      const batch = uniq.slice(i, i + 8);
      const results = await Promise.all(batch.map(async (id) => {
        const existed = fs.existsSync(path.join(artCacheDir, `${id}.jpg`));
        const ok = await downloadArtIfMissing(id, artCacheDir);
        return { existed, ok };
      }));
      for (const r of results) {
        if (r.existed) artCached++;
        else if (r.ok) artDownloaded++;
      }
    }
  }

  const finalName = deckName || (ydkPath ? path.basename(ydkPath, path.extname(ydkPath)) : "Imported YDK Deck");
  const id = slugify(finalName);

  const deck = {
    id,
    name: finalName,
    source: "ydk",
    mainCount: parsed.main.length,
    extraCount: parsed.extra.length,
    mainDeck,
    extraDeck,
    ocgSummary: {
      bossCount: Object.keys(profile.bossProfiles).length,
      bosses: Object.keys(profile.bossProfiles),
      settableDisruptions: Object.keys(profile.settableDisruptions),
      gyDisruptions: Object.keys(profile.gyDisruptions),
      defensiveNegates: profile.defensiveChainNegates,
      handtraps: profile.handtraps,
      relatedTokenCount: profile.relatedIds.length,
    },
    updatedAt: new Date().toISOString(),
  };

  return {
    deck,
    profile,
    artSync: { cached: artCached, downloaded: artDownloaded, total: new Set([...parsed.main, ...parsed.extra]).size },
  };
}
