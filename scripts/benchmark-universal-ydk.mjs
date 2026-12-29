// End-to-End Universal YDK Benchmark across 4 completely different Master Duel meta archetypes:
//   1. Ryzeal (Xyz)
//   2. Maliss (Link + Banish + Traps)
//   3. Blue-Eyes Primite (Link-1 + Synchro + Traps)
//   4. Synchron Quetz (Synchro regression check)

import fs from "node:fs";
import path from "node:path";

const ROOT = "C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator";
const BASE_URL = "http://127.0.0.1:3847";
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data/ocg-cards.json"), "utf8")).cards;

const nameToId = new Map();
for (const [id, c] of Object.entries(ocgCards)) {
  if (!c?.n) continue;
  const k = c.n.toLowerCase();
  // Prefer canonical passcode (lowest or alias=0)
  if (!nameToId.has(k) || c.al === 0) nameToId.set(k, Number(id));
}

function makeYdk(name, mainList, extraList) {
  const lines = [`#created by universal-ydk-benchmark (${name})`, "#main"];
  const missing = [];
  for (const [cardName, count] of mainList) {
    const id = nameToId.get(cardName.toLowerCase());
    if (!id) { missing.push(cardName); continue; }
    for (let i = 0; i < count; i++) lines.push(String(id));
  }
  lines.push("#extra");
  for (const [cardName, count] of extraList) {
    const id = nameToId.get(cardName.toLowerCase());
    if (!id) { missing.push(cardName); continue; }
    for (let i = 0; i < count; i++) lines.push(String(id));
  }
  lines.push("!side");
  if (missing.length) console.warn(`[WARN ${name}] Missing cards:`, missing);
  const ydkDir = path.join(ROOT, "data/ydk");
  fs.mkdirSync(ydkDir, { recursive: true });
  const ydkPath = path.join(ydkDir, `${name}.ydk`);
  fs.writeFileSync(ydkPath, lines.join("\n") + "\n", "utf8");
  return { ydkPath, ydkText: lines.join("\n") };
}

const DECKS = [
  {
    slug: "ryzeal-md",
    deckName: "Ryzeal (YDK)",
    main: [
      ["Ice Ryzeal", 3], ["Ext Ryzeal", 3], ["Sword Ryzeal", 3], ["Node Ryzeal", 2], ["Palm Ryzeal", 1],
      ["Ryzeal Cross", 2], ["Ryzeal Plugin", 1], ["Ryzeal Plasma Hole", 1],
      ["Bonfire", 1], ["Seventh Tachyon", 3], ["Small World", 1],
      ["Ash Blossom & Joyous Spring", 3], ["Maxx \"C\"", 2], ["Mulcharmy Fuwalos", 3],
      ["Droll & Lock Bird", 2], ["Effect Veiler", 3], ["Infinite Impermanence", 3],
      ["Called by the Grave", 2], ["Crossout Designator", 1],
    ],
    extra: [
      ["Ryzeal Detonator", 2], ["Ryzeal Duo Drive", 2], ["Mereologic Aggregator", 1],
      ["Evilswarm Exciton Knight", 1], ["Abyss Dweller", 1], ["Number 41: Bagooska the Terribly Tired Tapir", 1],
      ["Tornado Dragon", 1], ["Time Thief Redoer", 1], ["Traptrix Rafflesia", 1],
      ["Number 60: Dugares the Timeless", 1], ["Infernal Flame Banshee", 1],
      ["Divine Arsenal AA-ZEUS - Sky Thunder", 1], ["Super Starslayer TY-PHON - Sky Crisis", 1],
    ],
    testHand: ["Ice Ryzeal", "Ash Blossom & Joyous Spring", "Maxx \"C\"", "Droll & Lock Bird", "Infinite Impermanence"],
  },
  {
    slug: "maliss-md",
    deckName: "Maliss (YDK)",
    main: [
      ["Maliss <P> Dormouse", 3], ["Maliss <P> White Rabbit", 3], ["Maliss <P> Chessy Cat", 3], ["Maliss <P> March Hare", 3],
      ["Maliss in Underground", 3], ["Maliss <C> GWC-06", 1], ["Maliss <C> MTP-07", 1], ["Maliss <C> TB-11", 1],
      ["Gold Sarcophagus", 1], ["Cynet Mining", 3], ["Bystial Druiswurm", 1], ["Bystial Magnamhut", 1],
      ["Ash Blossom & Joyous Spring", 3], ["Maxx \"C\"", 2], ["Mulcharmy Fuwalos", 3],
      ["Droll & Lock Bird", 2], ["Infinite Impermanence", 3], ["Called by the Grave", 2], ["Crossout Designator", 1],
    ],
    extra: [
      ["Maliss <Q> Hearts Crypter", 2], ["Maliss <Q> Red Ransom", 2], ["Maliss <Q> White Binder", 2],
      ["Link Decoder", 1], ["Linguriboh", 1], ["Splash Mage", 1], ["Cyberse Wicckid", 1],
      ["I:P Masquerena", 1], ["S:P Little Knight", 1], ["Apollousa, Bow of the Goddess", 1],
      ["Firewall Dragon", 1], ["Accesscode Talker", 1],
    ],
    testHand: ["Maliss <P> Dormouse", "Ash Blossom & Joyous Spring", "Maxx \"C\"", "Droll & Lock Bird", "Infinite Impermanence"],
  },
  {
    slug: "blue-eyes-primite-md",
    deckName: "Blue-Eyes Primite (YDK)",
    main: [
      ["Blue-Eyes White Dragon", 2], ["Sage with Eyes of Blue", 3], ["Maiden of White", 3], ["Neo Kaiser Sea Horse", 2],
      ["Wishes for Eyes of Blue", 3], ["Roar of the Blue-Eyed Dragons", 1], ["Mausoleum of White", 1],
      ["True Light", 1], ["Majesty of the White Dragons", 1],
      ["Primite Dragon Ether Beryl", 3], ["Primite Lordly Lode", 3], ["Primite Drillbeam", 2],
      ["Ash Blossom & Joyous Spring", 3], ["Maxx \"C\"", 2], ["Mulcharmy Fuwalos", 3],
      ["Effect Veiler", 3], ["Infinite Impermanence", 3], ["Called by the Grave", 1],
    ],
    extra: [
      ["Spirit with Eyes of Blue", 2], ["Hieratic Seal of the Heavenly Spheres", 1], ["S:P Little Knight", 1],
      ["Blue-Eyes Spirit Dragon", 3], ["Blue-Eyes Ultimate Spirit Dragon", 2], ["Crimson Dragon", 1],
      ["Stardust Sifr Divine Dragon", 1], ["Cosmic Blazar Dragon", 1], ["Lightstorm Dragon", 1],
      ["Ancient Fairy Dragon", 1], ["Blue-Eyes Tyrant Dragon", 1],
    ],
    testHand: ["Sage with Eyes of Blue", "Primite Dragon Ether Beryl", "Ash Blossom & Joyous Spring", "Maxx \"C\"", "Effect Veiler"],
  },
];

async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function runBenchmark() {
  for (const d of DECKS) {
    console.log("\n============================================================");
    console.log(`TESTING: ${d.deckName}`);
    const { ydkText } = makeYdk(d.slug, d.main, d.extra);
    const impRes = await fetch(`${BASE_URL}/api/import-ydk`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ydkText, deckName: d.deckName, syncArt: false, activate: true }),
    }).then((r) => r.json());

    console.log(`  Imported: id=${impRes.deck.id} | Main=${impRes.deck.mainCount} Extra=${impRes.deck.extraCount} | Auto-Bosses=${impRes.deck.ocgSummary.bossCount} | Tokens=${impRes.deck.ocgSummary.relatedTokenCount}`);
    console.log(`  Bosses detected: ${impRes.deck.ocgSummary.bosses.join(", ")}`);
    console.log(`  Settable disruptions: ${impRes.deck.ocgSummary.settableDisruptions.join(", ")}`);

    await fetch(`${BASE_URL}/api/session/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deckId: impRes.deck.id, hand: d.testHand }),
    });

    await sleep(12500);
    const st = await fetch(`${BASE_URL}/api/session`).then((r) => r.json());
    console.log(`  LIVE OCG RESULT: status=${st.deepStatus} | rollouts=${st.plan?.rollouts} | ttHit=${st.plan?.ttHitRate}% | elapsed=${st.plan?.lookupMs}ms`);
    for (const opt of (st.plan?.options || []).slice(0, 3)) {
      console.log(`    #${opt.index} ${opt.unitId} => ${opt.ceilingInt} INT (EV ${opt.metaEV}, 1HT ${opt.oneHtAvgInt}) | ${opt.projectedSummary}`);
    }
    const top = st.plan?.options?.[0];
    if (top?.projectedPath?.length) {
      console.log(`  TOP LINE (${top.projectedPath.length} steps):`);
      for (const s of top.projectedPath.slice(0, 10)) {
        console.log(`    -> ${s.text || s.label || JSON.stringify(s)}`);
      }
    }
  }

  // Regression test Synchron Quetz & restore it as active deck!
  console.log("\n============================================================");
  console.log("REGRESSION CHECK: synchron-quetz");
  await fetch(`${BASE_URL}/api/active`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ activeDeckId: "synchron-quetz" }),
  });
  await fetch(`${BASE_URL}/api/session/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      deckId: "synchron-quetz",
      hand: ["Junk Meister", "Ash Blossom & Joyous Spring", "Maxx \"C\"", "Droll & Lock Bird", "Forbidden Droplet"],
    }),
  });
  await sleep(10000);
  const syn = await fetch(`${BASE_URL}/api/session`).then((r) => r.json());
  console.log(`  SYNCHRON RESULT: status=${syn.deepStatus} | rollouts=${syn.plan?.rollouts} | ttHit=${syn.plan?.ttHitRate}% | elapsed=${syn.plan?.lookupMs}ms`);
  for (const opt of (syn.plan?.options || []).slice(0, 3)) {
    console.log(`    #${opt.index} ${opt.unitId} => ${opt.ceilingInt} INT (EV ${opt.metaEV}, 1HT ${opt.oneHtAvgInt}) | ${opt.projectedSummary}`);
  }
}

runBenchmark().catch((e) => { console.error(e); process.exit(1); });
