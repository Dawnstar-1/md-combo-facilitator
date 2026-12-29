// Stress-test the 3 hardest Turn-1 edge-case archetypes directly via .ydk import:
//   1. Branded Despia (End-Phase triggers: Albion -> Branded in Red / Banishment, Mirrorjade)
//   2. Snake-Eye (Indirect S/T-zone I:P via Flamberge, Promethean Princess GY, Link co-links)
//   3. Supreme King Pendulum (Pendulum Scales + Pendulum Summon + Boss payoffs)

import fs from "node:fs";
import path from "node:path";

const ROOT = "C:/Users/agywork/.gemini/antigravity/scratch/md-combo-facilitator";
const BASE_URL = "http://127.0.0.1:3847";
const ocgCards = JSON.parse(fs.readFileSync(path.join(ROOT, "data/ocg-cards.json"), "utf8")).cards;

const nameToId = new Map();
for (const [id, c] of Object.entries(ocgCards)) {
  if (!c?.n) continue;
  const k = c.n.toLowerCase();
  if (!nameToId.has(k) || c.al === 0) nameToId.set(k, Number(id));
}

function makeYdk(name, mainList, extraList) {
  const lines = [`#created by stress-test (${name})`, "#main"];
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
  if (missing.length) console.warn(`[WARN ${name}] Missing:`, missing);
  const ydkDir = path.join(ROOT, "data/ydk");
  fs.mkdirSync(ydkDir, { recursive: true });
  fs.writeFileSync(path.join(ydkDir, `${name}.ydk`), lines.join("\n") + "\n", "utf8");
  return lines.join("\n");
}

const TESTS = [
  {
    slug: "branded-despia-md",
    deckName: "Branded Despia (YDK)",
    main: [
      ["Aluber the Jester of Despia", 3], ["Fallen of Albaz", 3], ["Despian Tragedy", 2],
      ["Blazing Cartesia, the Virtuous", 2], ["Guiding Quem, the Virtuous", 2], ["Springans Kitt", 1],
      ["Tri-Brigade Mercourier", 1], ["The Bystial Lubellion", 2], ["Bystial Saronir", 2],
      ["Branded Fusion", 2], ["Branded Opening", 3], ["Fusion Deployment", 3],
      ["Branded in Red", 2], ["Branded Lost", 1], ["Branded Banishment", 1],
      ["Ash Blossom & Joyous Spring", 3], ["Maxx \"C\"", 2], ["Infinite Impermanence", 3], ["Called by the Grave", 2],
    ],
    extra: [
      ["Mirrorjade the Iceblade Dragon", 2], ["Albion the Branded Dragon", 2], ["Lubellion the Searing Dragon", 2],
      ["Titaniklad the Ash Dragon", 1], ["Granguignol the Dusk Dragon", 1], ["Rindbrumm the Striking Dragon", 1],
      ["Albion the Sanctifire Dragon", 1], ["Guardian Chimera", 1], ["Masquerade the Blazing Dragon", 1],
      ["Predaplant Dragostapelia", 1], ["Despian Quaeritis", 1], ["Garura, Wings of Resonant Life", 1],
    ],
    testHand: ["Aluber the Jester of Despia", "Ash Blossom & Joyous Spring", "Maxx \"C\"", "Infinite Impermanence", "Called by the Grave"],
  },
  {
    slug: "snake-eye-md",
    deckName: "Snake-Eye (YDK)",
    main: [
      ["Snake-Eye Ash", 3], ["Snake-Eyes Poplar", 2], ["Snake-Eye Oak", 1], ["Snake-Eyes Flamberge Dragon", 2],
      ["Diabellstar the Black Witch", 3], ["WANTED: Seeker of Sinful Spoils", 2], ["Original Sinful Spoils - Snake-Eye", 2],
      ["Divine Temple of the Snake-Eye", 1], ["Bonfire", 2], ["Jet Synchron", 1],
      ["Ash Blossom & Joyous Spring", 3], ["Maxx \"C\"", 2], ["Mulcharmy Fuwalos", 3],
      ["Effect Veiler", 3], ["Droll & Lock Bird", 2], ["Infinite Impermanence", 3], ["Called by the Grave", 2], ["Crossout Designator", 1],
    ],
    extra: [
      ["Linkuriboh", 1], ["Hiita the Fire Charmer, Ablaze", 1], ["I:P Masquerena", 1], ["S:P Little Knight", 1],
      ["Promethean Princess, Bestower of Flames", 2], ["Salamangreat Sunlight Wolf", 1],
      ["Worldsea Dragon Zealantis", 1], ["Salamangreat Raging Phoenix", 1], ["Apollousa, Bow of the Goddess", 1],
      ["Accesscode Talker", 1], ["Formula Synchron", 1], ["Baronne de Fleur", 1], ["Borreload Savage Dragon", 1], ["Amphibious Swarmship Amblowhale", 1],
    ],
    testHand: ["Snake-Eye Ash", "Ash Blossom & Joyous Spring", "Maxx \"C\"", "Droll & Lock Bird", "Infinite Impermanence"],
  },
  {
    slug: "supreme-king-pendulum-md",
    deckName: "Supreme King Pendulum (YDK)",
    main: [
      ["Supreme King Dragon Darkwurm", 3], ["Supreme King Gate Magician", 3], ["Supreme King Gate Zero", 2],
      ["Supreme King Dragon Lightwurm", 2], ["Dragon Shrine", 3], ["Foolish Burial", 1],
      ["Wings of Light", 2], ["Harmonizing Magician", 3], ["Astrograph Sorcerer", 1],
      ["Performapal Skullcrobat Joker", 3], ["Double Iris Magician", 2], ["Purple Poison Magician", 2],
      ["Star Pendulumgraph", 1], ["Time Pendulumgraph", 1],
      ["Ash Blossom & Joyous Spring", 3], ["Maxx \"C\"", 2], ["Infinite Impermanence", 3], ["Called by the Grave", 2],
    ],
    extra: [
      ["Heavymetalfoes Electrumite", 1], ["Beyond the Pendulum", 1], ["Exceed the Pendulum", 1],
      ["Apollousa, Bow of the Goddess", 1], ["I:P Masquerena", 1], ["S:P Little Knight", 1],
      ["Odd-Eyes Absolute Dragon", 1], ["Odd-Eyes Vortex Dragon", 1], ["Baronne de Fleur", 1],
      ["Borreload Savage Dragon", 1], ["Supreme King Dragon Clear Wing", 1], ["Supreme King Dragon Starving Venom", 1],
      ["Timestar Magician", 1], ["Bagooska the Terribly Tired Tapir", 1], ["Accesscode Talker", 1],
    ],
    testHand: ["Supreme King Gate Magician", "Supreme King Dragon Darkwurm", "Harmonizing Magician", "Ash Blossom & Joyous Spring", "Infinite Impermanence"],
  },
];

async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function run() {
  for (const t of TESTS) {
    console.log("\n============================================================");
    console.log(`STRESS TEST: ${t.deckName}`);
    const ydkText = makeYdk(t.slug, t.main, t.extra);
    const imp = await fetch(`${BASE_URL}/api/import-ydk`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ydkText, deckName: t.deckName, syncArt: false, activate: true }),
    }).then((r) => r.json());
    console.log(`  Imported: Main=${imp.deck.mainCount} Extra=${imp.deck.extraCount} | Auto-Bosses=${imp.deck.ocgSummary.bossCount} | Tokens=${imp.deck.ocgSummary.relatedTokenCount}`);
    console.log(`  Bosses: ${imp.deck.ocgSummary.bosses.join(", ")}`);

    await fetch(`${BASE_URL}/api/session/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deckId: imp.deck.id, hand: t.testHand }),
    });
    await sleep(12500);
    const st = await fetch(`${BASE_URL}/api/session`).then((r) => r.json());
    console.log(`  RESULT: status=${st.deepStatus} | rollouts=${st.plan?.rollouts} | ttHit=${st.plan?.ttHitRate}% | elapsed=${st.plan?.lookupMs}ms`);
    for (const opt of (st.plan?.options || []).slice(0, 3)) {
      console.log(`    #${opt.index} ${opt.unitId} => ${opt.ceilingInt} INT (EV ${opt.metaEV}, 1HT ${opt.oneHtAvgInt}) | ${opt.projectedSummary}`);
    }
    const top = st.plan?.options?.[0];
    if (top?.projectedPath?.length) {
      console.log(`  TOP LINE (${top.projectedPath.length} steps):`);
      for (const s of top.projectedPath.slice(0, 12)) {
        console.log(`    -> ${s.text || s.label || JSON.stringify(s)}`);
      }
    }
  }

  // Restore synchron-quetz as active deck
  await fetch(`${BASE_URL}/api/active`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ activeDeckId: "synchron-quetz" }),
  });
  console.log("\nRestored synchron-quetz as active deck.");
}

run().catch((e) => { console.error(e); process.exit(1); });
