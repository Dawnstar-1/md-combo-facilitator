const BASE = "http://127.0.0.1:3847";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function main() {
  for (const t of [
    { id: "ryzeal-ydk", hand: ["Ice Ryzeal", "Ash Blossom & Joyous Spring", "Maxx \"C\"", "Droll & Lock Bird", "Infinite Impermanence"] },
    { id: "synchron-quetz", hand: ["Junk Meister", "Ash Blossom & Joyous Spring", "Maxx \"C\"", "Droll & Lock Bird", "Forbidden Droplet"] },
  ]) {
    await fetch(BASE + "/api/active", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ activeDeckId: t.id }) });
    await fetch(BASE + "/api/session/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deckId: t.id, hand: t.hand }) });
    await sleep(9500);
    const st = await fetch(BASE + "/api/session").then((r) => r.json());
    const top = st.plan?.options?.[0];
    console.log(`${t.id} | rollouts=${st.plan?.rollouts} | ttHit=${st.plan?.ttHitRate}% | #1: ${top?.unitId} => ${top?.ceilingInt} INT (EV ${top?.metaEV}) | ${top?.projectedSummary}`);
  }
  await fetch(BASE + "/api/active", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ activeDeckId: "witchcrafter-endymion" }) });
}
main().catch(console.error);
