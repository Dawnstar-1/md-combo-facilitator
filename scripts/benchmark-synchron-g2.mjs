// Benchmark Synchron Quetz going 2nd against 6 real Master Duel Meta top-deck endboards:
//   Dracotail, Fiendsmith/K9, Blue-Eyes Primite, Maliss, Branded Despia, Ryzeal
const BASE = "http://127.0.0.1:3847";

const BOARDS = ["dracotail", "fiendsmith", "blue-eyes", "maliss", "branded", "ryzeal"];
const SHOWCASE_HAND = [
  "Forbidden Droplet",
  "Emergency Teleport",
  "Junk Meister",
  "Assault Synchron",
  "Synchro Fellowship",
  "Ash Blossom & Joyous Spring",
];

async function run() {
  console.log("=== PART 1: SYNCHRON SHOWCASE HAND (Droplet + E-Tele + Meister + Assault + Fellowship + Ash) ===");
  for (const b of BOARDS) {
    const res = await fetch(`${BASE}/api/going-second/solve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deckId: "synchron-quetz", hand: SHOWCASE_HAND, oppBoardId: b, unknownCount: 0, maxMs: 3500, includePassiveSwing: false }),
    }).then((r) => r.json());
    const best = res.best || {};
    console.log(`\nvs ${res.oppBoard.name} (${res.oppBoard.description})`);
    console.log(`  VERDICT: ${res.verdict} | r=${res.rollouts} | OTK=${best.IsOtk} | Cleared=${best.BoardCleared} | OppRem=${best.OppRemainingCards} | Dmg=${best.DamageDealt} | MP2_INT=${best.Mp2Int} (${best.EndboardSummary})`);
    console.log(`  LEAD: ${best.FirstLabel} | BAITED: [${(best.BaitedOppCards || []).join(", ")}]`);
    console.log(`  STEPS: ${(best.Steps || []).slice(0, 9).join(" -> ")}`);
  }

  console.log("\n============================================================");
  console.log("=== PART 2: SYNCHRON RANDOM 6-CARD HANDS (8 HANDS PER META BOARD, 0 UNKNOWNS) ===");
  for (const b of BOARDS) {
    const bm = await fetch(`${BASE}/api/going-second/benchmark`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deckId: "synchron-quetz", oppBoardId: b, handsCount: 8, unknownCount: 0, maxMsPerHand: 2200 }),
    }).then((r) => r.json());
    console.log(`${b.padEnd(11)} | OTK=${String(bm.otkPct).padStart(4)}% | Clear=${String(bm.clearAndRebuildPct).padStart(4)}% | Playable=${String(bm.playablePct).padStart(4)}% | AvgDmg=${String(bm.avgDamage).padStart(4)} | AvgMP2_INT=${bm.avgMp2Int} | Leads: ${(bm.topOpeners || []).join(", ") || "(none)"}`);
  }
}

run().catch((e) => { console.error(e); process.exit(1); });
