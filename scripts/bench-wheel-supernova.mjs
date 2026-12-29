// Apples-to-Apples A/B Benchmark inside real ocgcore.dll (0 weights, 12 threads, identical seeds):
//   Deck A (OLD): 42-card list (no Wheel Synchron, Red Hypernova Dragon)
//   Deck B (NEW): 43-card list (+1x Wheel Synchron, Red Supernova Dragon replacing Red Hypernova)
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const EXE = path.join(ROOT, "native", "ocg_experiment.exe");
const SCRATCH = "C:\\Users\\agywork\\.gemini\\antigravity\\brain\\8079f09a-195e-4405-9b6e-69f167b74a5c\\scratch";
fs.mkdirSync(SCRATCH, { recursive: true });

const newDeck = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "decks", "synchron-quetz.json"), "utf8"));
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const nameToId = new Map();
const newMain = [];
for (const c of newDeck.mainDeck) {
  nameToId.set(norm(c.name), c.id);
  for (let i = 0; i < (c.count || 1); i++) newMain.push(c.id);
}
const newExtra = [];
for (const c of newDeck.extraDeck) {
  nameToId.set(norm(c.name), c.id);
  for (let i = 0; i < (c.count || 1); i++) newExtra.push(c.id);
}
// Build exact OLD 42-card deck by removing Wheel Synchron (60283232) and swapping Supernova (99585850) -> Hypernova (30698243)
const oldMain = newMain.filter((id) => id !== 60283232);
const oldExtra = newExtra.map((id) => (id === 99585850 ? 30698243 : id));
const idOf = (n) => nameToId.get(norm(n));

const F4 = ["Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Mulcharmy Fuwalos", "Mulcharmy Purulia"];
const F3 = ["Ash Blossom & Joyous Spring", "Droll & Lock Bird", "Mulcharmy Fuwalos"];

function runCase(label, mainDeck, extraDeck, hand, opts = {}) {
  const cfgPath = path.join(SCRATCH, `ab_${Date.now()}_${Math.floor(Math.random() * 1000)}.json`);
  const cfg = {
    mainDeck,
    extraDeck,
    hand: hand.map(idOf),
    mode: "mcts",
    useTT: true,
    useWeights: false,
    maxDepth: 24,
    threads: 12,
    maxMs: opts.maxMs || 10000,
    seed: opts.seed || 777,
    oppHandtrap: opts.oppHandtrap || "none",
    oppHtStep: opts.oppHandtrap ? 0 : -1,
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  const res = spawnSync(EXE, [ROOT, cfgPath], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  try { fs.unlinkSync(cfgPath); } catch {}
  const out = res.stdout || "";
  const mRes = out.match(/RESULT .* => (\d+) HONEST INT \(score=([-\d.]+), oppDraws=(\d+), htFired=(\w+), htNegated=(\w+)\)/);
  const mConv = out.match(/Peak first found at T=(\d+)ms/);
  const mSum = out.match(/SUMMARY:\s+(.+)/);
  const mLine = out.split(/\r?\n/).filter((l) => /^\s+\d+\./.test(l));
  const usedWheel = mLine.some((l) => l.includes("Wheel Synchron"));
  const usedSupernova = (mSum?.[1] || "").includes("Supernova");
  console.log(
    `[${label.padEnd(36)}] => ${mRes ? `${mRes[1]} INT (score=${mRes[2]}, draws=${mRes[3]}, htNeg=${mRes[5]})` : "ERR"} @ ${mConv ? mConv[1] + "ms" : "?"} | wheel=${usedWheel} supernova=${usedSupernova}`
  );
  console.log(`   SUMMARY: ${mSum ? mSum[1] : out.slice(-200)}`);
  if (usedWheel || usedSupernova) {
    console.log(`   LINE: ${mLine.map((l) => l.trim()).join(" -> ")}`);
  }
}

const cases = [
  { name: "1cc Emergency Teleport", hand: ["Emergency Teleport", ...F4], seed: 101, maxMs: 10000 },
  { name: "1cc Junk Meister", hand: ["Junk Meister", ...F4], seed: 202, maxMs: 10000 },
  { name: "1cc Assault Sonic Warrior", hand: ["Assault Sonic Warrior", ...F4], seed: 303, maxMs: 10000 },
  { name: "E-Tele + Meister vs REAL ASH", hand: ["Emergency Teleport", "Junk Meister", ...F3], oppHandtrap: "ash", seed: 404, maxMs: 10000 },
  { name: "E-Tele + Meister vs REAL NIBIRU", hand: ["Emergency Teleport", "Junk Meister", ...F3], oppHandtrap: "nibiru", seed: 505, maxMs: 10000 },
  { name: "1cc Junk Meister vs REAL FUWALOS", hand: ["Junk Meister", ...F4], oppHandtrap: "fuwalos", seed: 606, maxMs: 10000 },
];

for (const c of cases) {
  console.log(`\n=== ${c.name} ===`);
  runCase("OLD (42c, No Wheel, Hypernova)", oldMain, oldExtra, c.hand, c);
  runCase("NEW (43c, +Wheel, Red Supernova)", newMain, newExtra, c.hand, c);
}

console.log(`\n=== GARNET CHECK: Drawing Wheel Synchron in Opening Hand (Meister + Wheel + 3 HTs) ===`);
runCase("NEW (Meister + Wheel in Hand)", newMain, newExtra, ["Junk Meister", "Wheel Synchron", ...F3], { seed: 707, maxMs: 10000 });
