// Step 5C: Blind Full-Duel Deck Evaluation & Paired CRN Mutation CLI
//
// Usage:
//   node scripts/eval-deck-full-duel.mjs --decks maliss-ydk,ryzeal-ydk --gauntlet meta --pairs 64 --workers 4 --max-turns 8 --out data/models/step5c-ranking.md
//   node scripts/eval-deck-full-duel.mjs --deck ryzeal-ydk --mutate "-Ash Blossom & Joyous Spring,+Dark Magician" --pairs 96 --max-turns 8
//   node scripts/eval-deck-full-duel.mjs --determinism-check

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  META_GAUNTLET_SLUGS,
  UNSEEN_GAUNTLET_SLUGS,
  FullDuelArenaPool,
  loadDeckBundle,
  loadDeckBundleFromObj,
  evaluateDeckFullDuel,
  compareDecksPairedCRN,
} from "../src/full-duel-evaluator.mjs";
import { loadBanlist, validateDeckLegality } from "../src/md-banlist.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
function hasFlag(name) { return args.includes(`--${name}`); }

const DECKS_ARG = getFlag("decks", "").trim();
const DECK_ARG = getFlag("deck", "").trim();
const MUTATE_ARG = getFlag("mutate", "").trim();
const GAUNTLET_MODE = getFlag("gauntlet", "meta").toLowerCase();
const PAIRS = Math.max(2, Number(getFlag("pairs", "64")));
const MAX_TURNS = Math.max(2, Number(getFlag("max-turns", "7")));
const ACTIVE_ROLLOUTS = Math.max(0, Number(getFlag("active-rollouts", "10")));
const WORKERS = Math.max(1, Number(getFlag("workers", "4")));
const SEED = Number(getFlag("seed", "20276001"));
const REACT_MODE = getFlag("react-mode", "az");
const COMPARE = hasFlag("compare");
const DETERMINISM_CHECK = hasFlag("determinism-check");
const OUT_MD = getFlag("out", "").trim() ? path.resolve(ROOT, getFlag("out", "").trim()) : "";

const G1_MODEL = path.resolve(ROOT, getFlag("g1-model", path.join("data", "models", "universal-az-g1.best.json")));
const G2_MODEL = path.resolve(ROOT, getFlag("g2-model", path.join("data", "models", "universal-az-g2.best.json")));
const REACT_MODEL = path.resolve(ROOT, getFlag("react-model", path.join("data", "models", "universal-az-react.best.json")));

const ocgCardsRaw = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-cards.json"), "utf8"));
const ocgCards = ocgCardsRaw.cards || ocgCardsRaw;
const ocgScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ocg-scripts.json"), "utf8"));
const banlist = loadBanlist({ ocgCards });

function findCardByNameOrId(token) {
  const clean = token.trim();
  if (/^\d+$/.test(clean)) {
    const c = ocgCards[clean];
    if (c) return { id: Number(clean), name: c.n || `#${clean}`, type: Number(c.t || 0) };
  }
  const low = clean.toLowerCase();
  for (const [idStr, c] of Object.entries(ocgCards)) {
    if ((c.n || "").toLowerCase() === low) {
      return { id: Number(idStr), name: c.n, type: Number(c.t || 0) };
    }
  }
  throw new Error(`Card not found in ocg-cards.json: "${clean}"`);
}

function applyMutations(baseDeckObj, spec) {
  const clone = {
    ...baseDeckObj,
    mainDeck: (baseDeckObj.mainDeck || []).map((c) => ({ ...c })),
    extraDeck: (baseDeckObj.extraDeck || []).map((c) => ({ ...c })),
  };
  const TYPE_EXTRA = 0x40 | 0x2000 | 0x800000 | 0x4000000;
  const ops = spec.split(",").map((s) => s.trim()).filter(Boolean);
  for (const raw of ops) {
    const sign = raw[0];
    if (sign !== "+" && sign !== "-") throw new Error(`Invalid mutation op "${raw}" (must start with + or -)`);
    let body = raw.slice(1).trim();
    let copies = 1;
    const m = body.match(/^(\d+)x\s+(.+)$/i);
    if (m) {
      copies = Math.max(1, Number(m[1]));
      body = m[2].trim();
    }
    const card = findCardByNameOrId(body);
    const zone = (card.type & TYPE_EXTRA) !== 0 ? clone.extraDeck : clone.mainDeck;
    if (sign === "-") {
      let rem = copies;
      for (let i = zone.length - 1; i >= 0 && rem > 0; i--) {
        if (Number(zone[i].id) === card.id || (zone[i].name || "").toLowerCase() === card.name.toLowerCase()) {
          const cur = Number(zone[i].count ?? 1);
          if (cur <= rem) {
            rem -= cur;
            zone.splice(i, 1);
          } else {
            zone[i].count = cur - rem;
            rem = 0;
          }
        }
      }
      if (rem > 0) throw new Error(`Could not remove ${copies}x "${card.name}" (missing ${rem})`);
    } else {
      const existing = zone.find((c) => Number(c.id) === card.id);
      if (existing) existing.count = Number(existing.count ?? 1) + copies;
      else zone.push({ id: card.id, name: card.name, count: copies });
    }
  }
  return clone;
}

function fmtSigned(v, digits = 4) {
  return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}`;
}

function getGauntletSlugs() {
  if (GAUNTLET_MODE === "unseen") return UNSEEN_GAUNTLET_SLUGS;
  if (GAUNTLET_MODE === "all") return [...META_GAUNTLET_SLUGS, ...UNSEEN_GAUNTLET_SLUGS];
  return META_GAUNTLET_SLUGS;
}

function legalitySummary(deckObj) {
  const res = validateDeckLegality(deckObj, { ocgCards, banlist });
  if (res.legal) return "LEGAL";
  return `ILLEGAL (${(res.violations || []).length}: ${(res.violations || []).slice(0, 2).join("; ")})`;
}

async function main() {
  const t0 = Date.now();
  const pool = new FullDuelArenaPool(ROOT, WORKERS);
  try {
    const oppSlugs = getGauntletSlugs();
    const opponentBundles = oppSlugs.map((s) => loadDeckBundle(ROOT, s, ocgCards, ocgScripts));

    if (DETERMINISM_CHECK) {
      const b = loadDeckBundle(ROOT, "ryzeal-ydk", ocgCards, ocgScripts);
      const r1 = await evaluateDeckFullDuel({
        pool, candidateBundle: b, opponentBundles, pairsPerDeck: 4, maxTurns: MAX_TURNS, activeRollouts: ACTIVE_ROLLOUTS,
        seed: SEED, g1Model: G1_MODEL, g2Model: G2_MODEL, reactModel: REACT_MODEL, reactMode: REACT_MODE,
        ocgCards, ocgScripts,
      });
      const r2 = await evaluateDeckFullDuel({
        pool, candidateBundle: b, opponentBundles, pairsPerDeck: 4, maxTurns: MAX_TURNS, activeRollouts: ACTIVE_ROLLOUTS,
        seed: SEED, g1Model: G1_MODEL, g2Model: G2_MODEL, reactModel: REACT_MODEL, reactMode: REACT_MODE,
        ocgCards, ocgScripts,
      });
      const exact = r1.g1Scores.every((v, i) => v === r2.g1Scores[i]) && r1.g2Scores.every((v, i) => v === r2.g2Scores[i]);
      console.log(`=== FULL-DUEL DETERMINISM CHECK (activeRollouts=${ACTIVE_ROLLOUTS}) ===`);
      console.log(`  Run 1: G1=${r1.g1Mean.toFixed(4)} G2=${r1.g2Mean.toFixed(4)} Match=${r1.matchMean.toFixed(4)} (${r1.elapsedMs}ms)`);
      console.log(`  Run 2: G1=${r2.g1Mean.toFixed(4)} G2=${r2.g2Mean.toFixed(4)} Match=${r2.matchMean.toFixed(4)} (${r2.elapsedMs}ms)`);
      console.log(`  EXACT MATCH: ${exact ? "PASS" : "FAIL"}`);
      if (!exact) process.exitCode = 1;
      return;
    }

    if (DECK_ARG && MUTATE_ARG) {
      const baseBundle = loadDeckBundle(ROOT, DECK_ARG, ocgCards, ocgScripts);
      const mutObj = applyMutations(baseBundle.deckObj, MUTATE_ARG);
      const mutBundle = loadDeckBundleFromObj(`${DECK_ARG} [MUTATED]`, mutObj, ocgCards, ocgScripts);
      console.log(`=== FULL-DUEL CRN MUTATION PROOF: ${DECK_ARG} (${PAIRS} pairs, ${PAIRS * 2} duels/variant, maxTurns=${MAX_TURNS}, activeRollouts=${ACTIVE_ROLLOUTS}, gauntlet=${GAUNTLET_MODE}) ===`);
      console.log(`  Base:    main=${baseBundle.mainDeck.length} extra=${baseBundle.extraDeck.length} (${legalitySummary(baseBundle.deckObj)})`);
      console.log(`  Mutated: main=${mutBundle.mainDeck.length} extra=${mutBundle.extraDeck.length} (${legalitySummary(mutObj)}) | ops: ${MUTATE_ARG}`);

      const rBase = await evaluateDeckFullDuel({
        pool, candidateBundle: baseBundle, opponentBundles, pairsPerDeck: PAIRS, maxTurns: MAX_TURNS, activeRollouts: ACTIVE_ROLLOUTS,
        seed: SEED, g1Model: G1_MODEL, g2Model: G2_MODEL, reactModel: REACT_MODEL, reactMode: REACT_MODE,
        ocgCards, ocgScripts,
      });
      const rMut = await evaluateDeckFullDuel({
        pool, candidateBundle: mutBundle, opponentBundles, pairsPerDeck: PAIRS, maxTurns: MAX_TURNS, activeRollouts: ACTIVE_ROLLOUTS,
        seed: SEED, g1Model: G1_MODEL, g2Model: G2_MODEL, reactModel: REACT_MODEL, reactMode: REACT_MODE,
        ocgCards, ocgScripts,
      });
      const cmp = compareDecksPairedCRN(rBase, rMut);
      console.log(`  [BASE   ] G1=${fmtSigned(rBase.g1Mean)} (W=${(100 * rBase.g1WinRate).toFixed(1)}%) | G2=${fmtSigned(rBase.g2Mean)} (W=${(100 * rBase.g2WinRate).toFixed(1)}%) | Match=${fmtSigned(rBase.matchMean)} | T1INT=${rBase.avgT1Int.toFixed(2)} | G2HT=${rBase.avgG2Ht.toFixed(2)} | Cap=${(100 * rBase.capRate).toFixed(1)}% | ${(rBase.elapsedMs / 1000).toFixed(1)}s`);
      console.log(`  [MUTATED] G1=${fmtSigned(rMut.g1Mean)} (W=${(100 * rMut.g1WinRate).toFixed(1)}%) | G2=${fmtSigned(rMut.g2Mean)} (W=${(100 * rMut.g2WinRate).toFixed(1)}%) | Match=${fmtSigned(rMut.matchMean)} | T1INT=${rMut.avgT1Int.toFixed(2)} | G2HT=${rMut.avgG2Ht.toFixed(2)} | Cap=${(100 * rMut.capRate).toFixed(1)}% | ${(rMut.elapsedMs / 1000).toFixed(1)}s`);
      console.log(`  [DELTA  ] dG1=${fmtSigned(cmp.dG1.mean)} (t=${cmp.dG1.t.toFixed(2)}) | dG2=${fmtSigned(cmp.dG2.mean)} (t=${cmp.dG2.t.toFixed(2)}) | dMatch=${fmtSigned(cmp.dMatch.mean)} (t=${cmp.dMatch.t.toFixed(2)}) | dT1INT=${fmtSigned(cmp.dT1Int.mean, 2)} | dG2HT=${fmtSigned(cmp.dG2Ht.mean, 2)} | diff=${cmp.diffPairs}/${cmp.pairs}`);
      if (OUT_MD) {
        const md = [
          `# Full-Duel CRN Mutation Proof: \`${DECK_ARG}\``,
          ``,
          `- **Generated:** ${new Date().toISOString()}`,
          `- **Mutation:** \`${MUTATE_ARG}\``,
          `- **Gauntlet:** \`${GAUNTLET_MODE}\` (${oppSlugs.length} decks, ${PAIRS} mirrored pairs = ${PAIRS * 2} duels/variant, maxTurns=${MAX_TURNS}, activeRollouts=${ACTIVE_ROLLOUTS}, seed \`${SEED}\`)`,
          ``,
          `| Variant | Main | G1 Mean | G2 Mean | Match Mean | G1 W% | G2 W% | T1 INT | G2 HT | Cap% |`,
          `| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
          `| Base | ${rBase.mainSize} | ${fmtSigned(rBase.g1Mean)} | ${fmtSigned(rBase.g2Mean)} | ${fmtSigned(rBase.matchMean)} | ${(100 * rBase.g1WinRate).toFixed(1)}% | ${(100 * rBase.g2WinRate).toFixed(1)}% | ${rBase.avgT1Int.toFixed(2)} | ${rBase.avgG2Ht.toFixed(2)} | ${(100 * rBase.capRate).toFixed(1)}% |`,
          `| Mutated | ${rMut.mainSize} | ${fmtSigned(rMut.g1Mean)} | ${fmtSigned(rMut.g2Mean)} | ${fmtSigned(rMut.matchMean)} | ${(100 * rMut.g1WinRate).toFixed(1)}% | ${(100 * rMut.g2WinRate).toFixed(1)}% | ${rMut.avgT1Int.toFixed(2)} | ${rMut.avgG2Ht.toFixed(2)} | ${(100 * rMut.capRate).toFixed(1)}% |`,
          ``,
          `- **Paired Δ (Mutated - Base):** \`dG1=${fmtSigned(cmp.dG1.mean)} (t=${cmp.dG1.t.toFixed(2)})\` | \`dG2=${fmtSigned(cmp.dG2.mean)} (t=${cmp.dG2.t.toFixed(2)})\` | **\`dMatch=${fmtSigned(cmp.dMatch.mean)} (t=${cmp.dMatch.t.toFixed(2)})\`** | \`dT1INT=${fmtSigned(cmp.dT1Int.mean, 2)}\` | \`dG2HT=${fmtSigned(cmp.dG2Ht.mean, 2)}\` (${cmp.diffPairs}/${cmp.pairs} differed)`,
          ``,
        ].join("\n");
        fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
        fs.writeFileSync(OUT_MD, md);
        console.log(`Report saved: ${OUT_MD}`);
      }
      return;
    }

    const deckSlugs = DECKS_ARG ? DECKS_ARG.split(",").map((s) => s.trim()).filter(Boolean) : (DECK_ARG ? [DECK_ARG] : META_GAUNTLET_SLUGS);
    console.log(`=== STEP 5C FULL-DUEL POWER EVALUATION (${deckSlugs.length} deck(s) vs ${GAUNTLET_MODE}[${oppSlugs.length}], ${PAIRS} pairs = ${PAIRS * 2} duels/deck, maxTurns=${MAX_TURNS}, activeRollouts=${ACTIVE_ROLLOUTS}, workers=${WORKERS}) ===`);
    console.log(`    Models: G1=${path.basename(G1_MODEL)} | G2=${path.basename(G2_MODEL)} | React=${path.basename(REACT_MODEL)} (${REACT_MODE})`);

    const allRes = [];
    for (const slug of deckSlugs) {
      const bundle = loadDeckBundle(ROOT, slug, ocgCards, ocgScripts);
      const r = await evaluateDeckFullDuel({
        pool, candidateBundle: bundle, opponentBundles, pairsPerDeck: PAIRS, maxTurns: MAX_TURNS, activeRollouts: ACTIVE_ROLLOUTS,
        seed: SEED, g1Model: G1_MODEL, g2Model: G2_MODEL, reactModel: REACT_MODEL, reactMode: REACT_MODE,
        ocgCards, ocgScripts,
      });
      allRes.push(r);
      console.log(`  [${slug.padEnd(38)}] G1=${fmtSigned(r.g1Mean)} (W=${(100 * r.g1WinRate).toFixed(1)}%) | G2=${fmtSigned(r.g2Mean)} (W=${(100 * r.g2WinRate).toFixed(1)}%) | Match=${fmtSigned(r.matchMean)} | T1INT=${r.avgT1Int.toFixed(2)} | G2HT=${r.avgG2Ht.toFixed(2)} | Cap=${(100 * r.capRate).toFixed(1)}% | ${(r.elapsedMs / 1000).toFixed(1)}s`);
    }

    const ranked = [...allRes].sort((a, b) => b.matchMean - a.matchMean);
    const cmpRows = [];
    if (COMPARE && allRes.length >= 2) {
      const base = allRes[0];
      console.log(`--- PAIRED CRN vs ${base.slug} ---`);
      for (let i = 1; i < allRes.length; i++) {
        const cmp = compareDecksPairedCRN(base, allRes[i]);
        cmpRows.push(cmp);
        console.log(`  ${allRes[i].slug.padEnd(38)} dG1=${fmtSigned(cmp.dG1.mean)} (t=${cmp.dG1.t.toFixed(2)}) | dG2=${fmtSigned(cmp.dG2.mean)} (t=${cmp.dG2.t.toFixed(2)}) | dMatch=${fmtSigned(cmp.dMatch.mean)} (t=${cmp.dMatch.t.toFixed(2)})`);
      }
    }

    if (OUT_MD) {
      const lines = [
        `# Step 5C: Blind Full-Duel Power Ranking`,
        ``,
        `- **Generated:** ${new Date().toISOString()}`,
        `- **Models:** G1=\`${path.basename(G1_MODEL)}\` | G2=\`${path.basename(G2_MODEL)}\` | React=\`${path.basename(REACT_MODEL)}\` (\`${REACT_MODE}\`)`,
        `- **Gauntlet:** \`${GAUNTLET_MODE}\` (${oppSlugs.length} decks) | **Pairs/deck:** ${PAIRS} (${PAIRS * 2} mirrored duels/deck, maxTurns=${MAX_TURNS}, activeRollouts=${ACTIVE_ROLLOUTS}, seed \`${SEED}\`, workers=${WORKERS})`,
        `- **Total Elapsed:** ${((Date.now() - t0) / 1000).toFixed(1)}s`,
        ``,
        `## Ranked Table`,
        `| # | Deck | Set | Main | G1 Mean | G2 Mean | **Match Mean** | G1 W% | G2 W% | Match W% | T1 INT | G2 HT | Cap% | Avg Turns |`,
        `| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
        ...ranked.map((r, idx) => {
          const tag = UNSEEN_GAUNTLET_SLUGS.includes(r.slug) ? "UNSEEN" : "META";
          return `| ${idx + 1} | \`${r.slug}\` | ${tag} | ${r.mainSize} | ${fmtSigned(r.g1Mean)} | ${fmtSigned(r.g2Mean)} | **${fmtSigned(r.matchMean)}** | ${(100 * r.g1WinRate).toFixed(1)}% | ${(100 * r.g2WinRate).toFixed(1)}% | ${(100 * r.matchWinRate).toFixed(1)}% | ${r.avgT1Int.toFixed(2)} | ${r.avgG2Ht.toFixed(2)} | ${(100 * r.capRate).toFixed(1)}% | ${r.avgTurns.toFixed(2)} |`;
        }),
        ``,
      ];
      if (cmpRows.length > 0) {
        lines.push(
          `## Paired CRN vs \`${allRes[0].slug}\``,
          `| Deck | Δ G1 (t) | Δ G2 (t) | Combined Δ (t) | Δ Match W% | Diff Pairs |`,
          `| :--- | :---: | :---: | :---: | :---: | :---: |`,
          ...cmpRows.map((c) => `| \`${c.candSlug}\` | ${fmtSigned(c.dG1.mean)} (${c.dG1.t.toFixed(2)}) | ${fmtSigned(c.dG2.mean)} (${c.dG2.t.toFixed(2)}) | **${fmtSigned(c.dMatch.mean)}** (${c.dMatch.t.toFixed(2)}) | ${fmtSigned(100 * c.dMatchWinRate, 1)}% | ${c.diffPairs}/${c.pairs} |`),
          ``
        );
      }
      fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
      fs.writeFileSync(OUT_MD, lines.join("\n"));
      console.log(`Report saved: ${OUT_MD} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    }
  } finally {
    pool.close();
  }
}

main().catch((err) => { console.error("FATAL:", err); process.exit(1); });
