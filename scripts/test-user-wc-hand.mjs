const BASE = "http://127.0.0.1:3847";
async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function main() {
  const hand = [
    "Droll & Lock Bird",
    "Witchcrafter Schmietta",
    "Mulcharmy Fuwalos",
    "Verre Magic - Lacrima of Light",
    "Infinite Impermanence",
  ];
  await fetch(BASE + "/api/session/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deckId: "witchcrafter-endymion", hand }),
  });
  for (const wait of [12, 16, 18]) {
    await sleep(wait * 1000);
    const st = await fetch(BASE + "/api/session").then((r) => r.json());
    console.log(`ELAPSED=${st.plan?.lookupMs}ms status=${st.deepStatus} rollouts=${st.plan?.rollouts} ttHit=${st.plan?.ttHitRate}%`);
    for (const o of (st.plan?.options || []).slice(0, 4)) {
      console.log(`  #${o.index} ${o.unitId} => ${o.ceilingInt} INT (EV ${o.metaEV}, 1HT ${o.oneHtAvgInt}) | ${o.projectedSummary}`);
    }
    if (st.deepStatus === "verified") {
      const top = st.plan?.options?.[0];
      console.log("\n=== TOP LINE (" + (top?.projectedPath?.length || 0) + " steps) ===");
      for (const s of top?.projectedPath || []) console.log("  ->", s.text || s.label || JSON.stringify(s));
      console.log("=== FINAL ZONES ===", JSON.stringify(top?.ocgZoneLayout));
      break;
    }
  }
}
main().catch(console.error);
