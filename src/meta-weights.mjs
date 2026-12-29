// Exact Hypergeometric Opening-Hand Probability & Joint Meta Scenario Generator
// Driven directly by live Master Duel Meta usage rates (data/meta-handtrap-rates.json),
// including Maxx "C", Ash, Fuwalos, Droll, Ogre, Imperm/Veiler/Mourner, Fydraulis Harmonia,
// Mulcharmy Purulia, Belle/Bystial, Dominus Impulse, Nibiru, Dominus Purge, Dominus Spark, and Meowls!

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RATES_PATH = path.join(__dirname, "..", "data", "meta-handtrap-rates.json");

export function probDrawAtLeastOne(copies, deckSize = 40, handSize = 5) {
  const exactInt = (k) => {
    if (k <= 0) return 0;
    if (k >= deckSize) return 1;
    let pZero = 1;
    for (let i = 0; i < handSize; i++) {
      pZero *= (deckSize - k - i) / (deckSize - i);
    }
    return 1 - pZero;
  };
  const lo = Math.floor(copies);
  const hi = Math.ceil(copies);
  if (lo === hi) return exactInt(lo);
  const frac = copies - lo;
  return exactInt(lo) * (1 - frac) + exactInt(hi) * frac;
}

export const BUCKET_META = {
  ash:      { label: "Ash Blossom",                        short: "Ash",       key: "A", cardName: "Ash Blossom & Joyous Spring" },
  imperm:   { label: "Imperm / Veiler / Mourner",          short: "Imperm",    key: "I", cardName: "Infinite Impermanence" },
  fuwalos:  { label: "Mulcharmy Fuwalos",                  short: "Fuwalos",   key: "F", cardName: "Mulcharmy Fuwalos" },
  droll:    { label: "Droll & Lock Bird",                  short: "Droll",     key: "D", cardName: "Droll & Lock Bird" },
  ogre:     { label: "Ghost Ogre",                         short: "Ogre",      key: "O", cardName: "Ghost Ogre & Snow Rabbit" },
  harmonia: { label: "Fydraulis Harmonia (Malong/Packbit)", short: "Harmonia", key: "H", cardName: "Fydraulis Harmonia" },
  griffoh:  { label: "Griffoh → Mind Shuffle → BLS Banish", short: "Griffoh",  key: "E", cardName: "Griffoh" },
  maxx_c:   { label: 'Maxx "C"',                           short: "Maxx C",    key: "M", cardName: 'Maxx "C"' },
  purulia:  { label: "Mulcharmy Purulia",                  short: "Purulia",   key: "P", cardName: "Mulcharmy Purulia" },
  bystial:  { label: "Belle / Bystial",                    short: "Bystial",   key: "B", cardName: "Bystial Magnamhut" },
  impulse:  { label: "Dominus Impulse",                    short: "Impulse",   key: "L", cardName: "Dominus Impulse" },
  izuna:    { label: "K9-17 Izuna (Ripper / N.As.H.)",     short: "Izuna",     key: "Z", cardName: "K9-17 Izuna" },
  purge:    { label: "Dominus Purge",                      short: "Purge",     key: "G", cardName: "Dominus Purge" },
  spark:    { label: "Dominus Spark",                      short: "Spark",     key: "S", cardName: "Dominus Spark" },
  nibiru:   { label: "Nibiru",                             short: "Nibiru",    key: "N", cardName: "Nibiru, the Primal Being" },
  meowls:   { label: "Mulcharmy Meowls",                   short: "Meowls",    key: "W", cardName: "Mulcharmy Meowls" },
};

export function buildMetaHandtrapDistribution(ratesData = null) {
  const data = ratesData || JSON.parse(fs.readFileSync(RATES_PATH, "utf8"));
  const N = data.deckSize || 40;
  const H = data.openingHandSize || 5;

  const bucketMiss = new Map();
  const cardProbs = [];

  for (const c of data.cards || []) {
    const pOpen = (c.usageRate || 0) * probDrawAtLeastOne(c.avgCopies || 0, N, H);
    cardProbs.push({
      ...c,
      pInOpeningHand: Number(pOpen.toFixed(4)),
    });
    if (pOpen <= 0 || !BUCKET_META[c.bucket]) continue;
    const curMiss = bucketMiss.has(c.bucket) ? bucketMiss.get(c.bucket) : 1.0;
    bucketMiss.set(c.bucket, curMiss * (1 - pOpen));
  }

  const buckets = [...bucketMiss.entries()]
    .map(([id, miss]) => ({
      id,
      label: BUCKET_META[id]?.label || id,
      short: BUCKET_META[id]?.short || id,
      key: BUCKET_META[id]?.key || "",
      cardName: BUCKET_META[id]?.cardName || id,
      prob: Number((1 - miss).toFixed(4)),
    }))
    .sort((a, b) => b.prob - a.prob);

  const pNone = buckets.reduce((acc, b) => acc * (1 - b.prob), 1.0);

  const scenarios = [{ id: "none", label: "0 HT", hts: [], rawProb: pNone, count: 0 }];

  // All 1-HT scenarios (exact probability across ALL 14 active MDM handtrap buckets!)
  for (const b of buckets) {
    const p = (pNone / Math.max(1e-6, 1 - b.prob)) * b.prob;
    scenarios.push({
      id: b.id,
      label: b.label,
      hts: [b.id],
      rawProb: p,
      count: 1,
    });
  }

  // Top 14 most probable 2-HT pairs (includes Ash+Imperm, Ash+Fuwalos, Imperm+Fuwalos, Ash+Harmonia, Ash+Purulia, etc.!)
  const pairs = [];
  for (let i = 0; i < buckets.length; i++) {
    for (let j = i + 1; j < buckets.length; j++) {
      const a = buckets[i];
      const b = buckets[j];
      const p = (pNone / Math.max(1e-6, (1 - a.prob) * (1 - b.prob))) * a.prob * b.prob;
      pairs.push({
        id: `${a.id}+${b.id}`,
        label: `${a.short} + ${b.short}`,
        hts: [a.id, b.id],
        rawProb: p,
        count: 2,
      });
    }
  }
  pairs.sort((a, b) => b.rawProb - a.rawProb);
  for (const pr of pairs.slice(0, 14)) scenarios.push(pr);

  const totalP = scenarios.reduce((s, x) => s + x.rawProb, 0);
  const normalizedScenarios = scenarios.map((sc) => ({
    id: sc.id,
    label: sc.label,
    hts: sc.hts,
    count: sc.count,
    rawProb: Number(sc.rawProb.toFixed(4)),
    weight: Number((sc.rawProb / totalP).toFixed(4)),
  }));

  return {
    source: data.source,
    updatedAt: data.updatedAt,
    cardProbs,
    buckets,
    scenarios: normalizedScenarios,
  };
}
