// Live Going-Second Tactical Solver & Meta Matchup Statistics Benchmark
const BASE = "http://127.0.0.1:3847";

async function run() {
  console.log("=== 1. TACTICAL HAND-BY-HAND GOING-SECOND ANALYSIS ===");
  const tacticalTests = [
    {
      label: "Synchron vs Ryzeal Board (0 unknowns)",
      deckId: "synchron-quetz",
      oppBoardId: "ryzeal",
      unknownCount: 0,
      hand: ["Forbidden Droplet", "Emergency Teleport", "Junk Meister", "Assault Synchron", "Ash Blossom & Joyous Spring", "Maxx \"C\""],
    },
    {
      label: "Ryzeal vs Blue-Eyes Primite Board (0 unknowns)",
      deckId: "ryzeal-ydk",
      oppBoardId: "blue-eyes",
      unknownCount: 0,
      hand: ["Ext Ryzeal", "Ice Ryzeal", "Infinite Impermanence", "Bonfire", "Ash Blossom & Joyous Spring", "Maxx \"C\""],
    },
    {
      label: "Ryzeal vs Blue-Eyes Primite Board (1 unknown HT)",
      deckId: "ryzeal-ydk",
      oppBoardId: "blue-eyes",
      unknownCount: 1,
      hand: ["Ext Ryzeal", "Ice Ryzeal", "Infinite Impermanence", "Bonfire", "Ash Blossom & Joyous Spring", "Maxx \"C\""],
    },
  ];

  for (const t of tacticalTests) {
    console.log("\n------------------------------------------------------------");
    console.log(t.label);
    const res = await fetch(`${BASE}/api/going-second/solve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deckId: t.deckId, hand: t.hand, oppBoardId: t.oppBoardId, unknownCount: t.unknownCount, maxMs: 4000 }),
    }).then((r) => r.json());
    console.log(`  VERDICT: ${res.verdict} | rollouts=${res.rollouts} (${res.elapsedMs}ms)`);
    if (res.best) {
      console.log(`  BEST LINE: ${res.best.FirstLabel} | OTK=${res.best.IsOtk} | Cleared=${res.best.BoardCleared} | OppRem=${res.best.OppRemainingCards} | Dmg=${res.best.DamageDealt} | MP2_INT=${res.best.Mp2Int} (${res.best.EndboardSummary})`);
      console.log(`  BAITED OPP CARDS: ${(res.best.BaitedOppCards || []).join(", ") || "(none)"}`);
      console.log(`  STEPS: ${(res.best.Steps || []).slice(0, 10).join(" -> ")}`);
    }
    if (res.ifUninterrupted) {
      console.log(`  IF RESOLVES UNINTERRUPTED: ${res.ifUninterrupted.verdict} (OTK=${res.ifUninterrupted.isOtk}, Cleared=${res.ifUninterrupted.boardCleared}, Dmg=${res.ifUninterrupted.damageDealt}, MP2_INT=${res.ifUninterrupted.mp2Int}, Lead=${res.ifUninterrupted.bestOpener})`);
    }
    console.log("  TOP OPENERS / BAIT RANKING:");
    for (const op of (res.openers || []).slice(0, 4)) {
      console.log(`    - ${op.FirstLabel}: OTK=${op.IsOtk}, Cleared=${op.BoardCleared}, OppRem=${op.OppRemainingCards}, Dmg=${op.DamageDealt}, MP2_INT=${op.Mp2Int}, Baited=[${(op.BaitedOppCards || []).join(",")}]`);
    }
  }

  console.log("\n============================================================");
  console.log("=== 2. MONTE CARLO META MATCHUP STATISTICS (10 RANDOM 6-CARD HANDS EACH) ===");
  const matchups = [
    { deckId: "synchron-quetz", oppBoardId: "ryzeal", handsCount: 10, unknownCount: 0 },
    { deckId: "ryzeal-ydk", oppBoardId: "blue-eyes", handsCount: 10, unknownCount: 0 },
    { deckId: "blue-eyes-primite-ydk", oppBoardId: "maliss", handsCount: 10, unknownCount: 0 },
  ];
  for (const m of matchups) {
    const bm = await fetch(`${BASE}/api/going-second/benchmark`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...m, maxMsPerHand: 2200 }),
    }).then((r) => r.json());
    console.log(`\n${bm.deckId} GOING 2ND vs ${bm.oppBoardId.toUpperCase()} BOARD (${bm.handsTested} hands, ${bm.unknownCount} unknowns):`);
    console.log(`  OTK%: ${bm.otkPct}% | Board-Clear%: ${bm.clearAndRebuildPct}% | Playable/Rebuild%: ${bm.playablePct}% | Avg Dmg: ${bm.avgDamage} | Avg MP2 INT: ${bm.avgMp2Int}`);
    console.log(`  Top Winning Leads: ${(bm.topOpeners || []).join(" | ") || "(none)"}`);
  }
}

run().catch((e) => { console.error(e); process.exit(1); });
