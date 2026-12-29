#!/usr/bin/env node
// One-Command Decklist -> Mathematical Model & Policy Atlas Compiler -> Live Server/Overlay Importer
// Usage:
//   node scripts/analyze-deck.mjs <path-to-.ydk|.json|.txt | ydke://... | Neuron/MDM URL> [--name "My Deck"] [--roots 1100] [--no-import]
//
// Automatically:
//   1. Imports & normalizes any decklist format + downloads missing card artwork into data/art-cache/
//   2. Compiles the exact Canonical State-Transition DAG & Handtrap-Equivalence Policy Atlas
//      against ALL 14 Master Duel Meta handtrap buckets (including Harmonia, Purulia, Impulse, Purge, Ogre, etc.)
//   3. Saves the deck, compiled atlas (.json.gz), metadata, and top discovered combo lines
//   4. Activates the deck & hot-reloads it directly into the live running server/overlay!

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importDeck, syncDeckArtCache, loadArtCacheIndex } from "../src/deck-importer.mjs";
import { buildComboAtlas, saveAtlas } from "../src/graph-builder.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const DECKS_DIR = path.join(DATA_DIR, "decks");
const PLAYS_DIR = path.join(DATA_DIR, "plays");
const GRAPHS_DIR = path.join(DATA_DIR, "graphs");
const ART_DIR = path.join(DATA_DIR, "art-cache");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const API_BASE = process.env.MD_FACILITATOR_URL || "http://127.0.0.1:3847";

function parseArgs(argv) {
  const args = { input: null, name: null, roots: 900, depth: 9, pushServer: true, format: "auto" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--name" && argv[i + 1]) args.name = argv[++i];
    else if (a === "--roots" && argv[i + 1]) args.roots = Math.max(100, Number(argv[++i]));
    else if (a === "--depth" && argv[i + 1]) args.depth = Math.max(4, Number(argv[++i]));
    else if (a === "--format" && argv[i + 1]) args.format = argv[++i];
    else if (a === "--no-import") args.pushServer = false;
    else if (!args.input) args.input = a;
  }
  return args;
}

async function loadInputDeck(args) {
  let raw = args.input;
  let derivedName = args.name;

  if (!raw) {
    console.error("Usage: node scripts/analyze-deck.mjs <deck.ydk | deck.json | deck.txt | ydke://... | Neuron/MDM URL> [--name \"Deck Name\"] [--roots 900]");
    process.exit(1);
  }

  // Direct JSON deck file in our schema?
  if (fs.existsSync(raw) && raw.toLowerCase().endsWith(".json")) {
    const parsed = JSON.parse(fs.readFileSync(raw, "utf8"));
    if (Array.isArray(parsed.mainDeck) && Array.isArray(parsed.extraDeck)) {
      const deck = {
        ...parsed,
        name: derivedName || parsed.name || path.basename(raw, ".json"),
      };
      if (!deck.id || derivedName) {
        deck.id = deck.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      }
      await syncDeckArtCache(deck, ART_DIR);
      return { deck, detectedFormat: "json" };
    }
  }

  // Local .ydk or .txt file?
  if (fs.existsSync(raw)) {
    if (!derivedName) derivedName = path.basename(raw, path.extname(raw));
    raw = fs.readFileSync(raw, "utf8");
  }

  const res = await importDeck({
    input: raw,
    format: args.format,
    deckName: derivedName || "Custom Imported Deck",
    artCacheDir: ART_DIR,
  });
  return { deck: res.deck, detectedFormat: res.detectedFormat };
}

function loadPlaySetForDeck(deck) {
  const exact = path.join(PLAYS_DIR, `${deck.id}.json`);
  if (fs.existsSync(exact)) return JSON.parse(fs.readFileSync(exact, "utf8"));
  const base = path.join(PLAYS_DIR, "dracotail-branded.json");
  return JSON.parse(fs.readFileSync(base, "utf8"));
}

async function main() {
  const tAll = Date.now();
  const args = parseArgs(process.argv.slice(2));

  console.log(`\n[1/4] Importing & resolving decklist...`);
  const { deck, detectedFormat } = await loadInputDeck(args);
  const mainCount = (deck.mainDeck || []).reduce((s, c) => s + (c.count || 1), 0);
  const extraCount = (deck.extraDeck || []).reduce((s, c) => s + (c.count || 1), 0);
  fs.mkdirSync(DECKS_DIR, { recursive: true });
  const deckPath = path.join(DECKS_DIR, `${deck.id}.json`);
  fs.writeFileSync(deckPath, JSON.stringify(deck, null, 2), "utf8");
  console.log(`      Deck: "${deck.name}" (id=${deck.id}, format=${detectedFormat}, ${mainCount} Main / ${extraCount} Extra)`);

  console.log(`\n[2/4] Compiling Canonical Combo-Graph & 14-Handtrap Policy Atlas (roots=${args.roots}, depth=${args.depth})...`);
  const playSet = loadPlaySetForDeck(deck);
  const artIndex = loadArtCacheIndex(ART_DIR);
  const unitById = new Map((playSet.units || []).map((u) => [u.id, u]));

  const atlas = buildComboAtlas({
    deck,
    playSet,
    artIndex,
    maxRoots: args.roots,
    maxDepth: args.depth,
    maxCleanNodes: 110000,
    maxTotalNodes: 210000,
  });

  const saved = saveAtlas(GRAPHS_DIR, atlas);
  console.log(`      Atlas compiled in ${(atlas.elapsedMs / 1000).toFixed(1)}s -> ${saved.meta.compressedMB} MB (${atlas.stats.totalNodes.toLocaleString()} states)`);

  // Extract top 15 highest-ceiling / highest-EV combo lines for instant inspection!
  const topLines = atlas.roots
    .map((r) => {
      const n = atlas.nodes[r.nodeId];
      const topAct = n.a?.[0];
      return {
        hand: r.hand,
        probPct: Number((r.prob * 100).toFixed(3)),
        zeroHtInt: n.v0I,
        oneHtAvgInt: topAct?.oI ?? 0,
        twoHtAvgInt: topAct?.tI ?? 0,
        metaEV: topAct?.ev ?? 0,
        fuwalosEdDraws: n.v0Ed,
        endboard: n.v0LeafSum,
        path: (n.v0Path || []).map((uid) => unitById.get(uid)?.label || uid),
      };
    })
    .filter((x) => x.zeroHtInt >= 3)
    .sort((a, b) => b.metaEV - a.metaEV || b.zeroHtInt - a.zeroHtInt)
    .slice(0, 15);

  const reportPath = path.join(GRAPHS_DIR, `${deck.id}-discovered-combos.json`);
  fs.writeFileSync(
    reportPath,
    JSON.stringify({ deckId: deck.id, deckName: deck.name, stats: atlas.stats, topLines }, null, 2),
    "utf8"
  );

  // Activate in state.json
  const st = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : {};
  st.activeDeckId = deck.id;
  fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2), "utf8");

  console.log(`\n[3/4] Mathematical Test Results for "${deck.name}":`);
  console.log(`      Opening Hand Coverage : ${atlas.stats.openingHandCoveragePct}% of ${atlas.stats.totalPossibleOpeningHands.toLocaleString()} hands`);
  console.log(`      HT Equivalence Savings: -${atlas.stats.cardLevelHtSavingsPct}% (${atlas.stats.rawCardHtTransitions.toLocaleString()} -> ${atlas.stats.mergedHtTransitions.toLocaleString()} edges)`);
  console.log(`      Playable Rate         : ${atlas.stats.playableProbabilityPct}%`);
  console.log(`      Avg 0-HT Ceiling      : ${atlas.stats.weightedAvg0HtInt} INT`);
  console.log(`      Avg vs 1-HT (Optimal) : ${atlas.stats.weightedAvg1HtInt} INT`);
  console.log(`      Avg vs 2-HT (Optimal) : ${atlas.stats.weightedAvg2HtInt} INT`);
  console.log(`      Weighted Meta EV      : ${atlas.stats.weightedAvgMetaEV}`);
  console.log(`\n      Top 5 Highest-EV Hands Discovered:`);
  for (const l of topLines.slice(0, 5)) {
    console.log(`        • [${l.hand.join(" + ")}] => ${l.zeroHtInt} INT (${l.fuwalosEdDraws} ED) | EV=${l.metaEV} | 1HT=${l.oneHtAvgInt} | 2HT=${l.twoHtAvgInt}`);
    console.log(`          Path: ${l.path.join(" -> ")}`);
  }

  // Hot-import into live server/overlay if running!
  if (args.pushServer) {
    console.log(`\n[4/4] Importing directly into live server/overlay (${API_BASE})...`);
    try {
      const sampleHand = topLines[0]?.hand || (deck.mainDeck || []).slice(0, 5).map((c) => c.name);
      const r = await fetch(`${API_BASE}/api/atlas/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deckId: deck.id, sampleHand }),
      });
      if (r.ok) {
        console.log(`      ✓ Live server & overlay reloaded with "${deck.name}"! Ready to play immediately!`);
      } else {
        console.log(`      Server returned HTTP ${r.status} — saved locally; will load automatically on next start.bat launch.`);
      }
    } catch {
      console.log(`      Server is not currently running — deck & Policy Atlas saved and set as active! Launch start.bat to use it.`);
    }
  }

  console.log(`\nDone in ${((Date.now() - tAll) / 1000).toFixed(1)}s. Report saved to: ${reportPath}\n`);
}

main().catch((err) => {
  console.error("Failed to analyze deck:", err.message);
  process.exit(1);
});
