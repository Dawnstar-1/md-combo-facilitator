// Live test of updated 58-card Witchcrafter Endymion DM (+Illusion of Chaos, +Cyberse Contract Witch)
const BASE_URL = "http://127.0.0.1:3847";

async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

const HANDS = [
  {
    name: "Hand 1: Regulus + Illusion of Chaos + Creation",
    cards: ["Regulus, the Prince of Endymion", "Illusion of Chaos", "Witchcrafter Creation", "Ash Blossom & Joyous Spring", "Infinite Impermanence"],
  },
  {
    name: "Hand 2: Witchcrafter Schmietta + Walpurgis + Magicians' Souls",
    cards: ["Witchcrafter Schmietta", "Witchcrafter Walpurgis", "Magicians' Souls", "Maxx \"C\"", "Droll & Lock Bird"],
  },
  {
    name: "Hand 3: Witchcrafter Marka + Verre Magic - Lacrima of Light + Creation",
    cards: ["Witchcrafter Marka", "Verre Magic - Lacrima of Light", "Witchcrafter Creation", "Ash Blossom & Joyous Spring", "Forbidden Crown"],
  },
  {
    name: "Hand 4: Illusion of Chaos + Witchcrafter Pittore + Holiday",
    cards: ["Illusion of Chaos", "Witchcrafter Pittore", "Witchcrafter Holiday", "Mulcharmy Fuwalos", "Infinite Impermanence"],
  },
];

async function run() {
  // Sync art for newly added Illusion of Chaos & Cyberse Contract Witch
  const sync = await fetch(`${BASE_URL}/api/sync-art`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deckId: "witchcrafter-endymion" }),
  }).then((r) => r.json());
  console.log("Art sync:", JSON.stringify(sync.artSync));

  await fetch(`${BASE_URL}/api/active`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ activeDeckId: "witchcrafter-endymion" }),
  });

  for (const h of HANDS) {
    console.log("\n============================================================");
    console.log(h.name);
    await fetch(`${BASE_URL}/api/session/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deckId: "witchcrafter-endymion", hand: h.cards }),
    });
    await sleep(14000);
    const st = await fetch(`${BASE_URL}/api/session`).then((r) => r.json());
    console.log(`  RESULT: status=${st.deepStatus} | rollouts=${st.plan?.rollouts} | ttHit=${st.plan?.ttHitRate}% | elapsed=${st.plan?.lookupMs}ms`);
    for (const opt of (st.plan?.options || []).slice(0, 3)) {
      console.log(`    #${opt.index} ${opt.unitId} => ${opt.ceilingInt} INT (EV ${opt.metaEV}, 1HT ${opt.oneHtAvgInt}) | ${opt.projectedSummary}`);
    }
    const top = st.plan?.options?.[0];
    if (top?.projectedPath?.length) {
      console.log(`  TOP LINE (${top.projectedPath.length} steps):`);
      for (const s of top.projectedPath.slice(0, 14)) {
        console.log(`    -> ${s.text || s.label || JSON.stringify(s)}`);
      }
    }
  }
}

run().catch((e) => { console.error(e); process.exit(1); });
