// Portable zero-dependency builder for data/ocg-cards.json and data/ocg-scripts.json
// Uses Node 22+ built-in node:sqlite (DatabaseSync) to read EDOPro .cdb SQLite databases
// and indexes all *.lua scripts from ProjectIgnis (with DeltaBagooska overrides).
//
// Usage:
//   node scripts/build-ocg-cache.mjs [--base C:\ProjectIgnis] [--out-dir data] [--with-derived]

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
function getFlag(name, defVal) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}

const BASE_DIR = path.resolve(getFlag("base", process.env.OCG_PROJECT_IGNIS_DIR || "C:\\ProjectIgnis"));
const OUT_DIR = path.resolve(getFlag("out-dir", path.join(ROOT, "data")));
const WITH_DERIVED = args.includes("--with-derived");

const TYPE_LINK = 0x4000000;

function collectCdbFiles(baseDir) {
  const files = [];
  const addDir = (dir, priorityName) => {
    if (!fs.existsSync(dir)) return;
    const priorityPath = path.join(dir, priorityName);
    if (fs.existsSync(priorityPath)) {
      files.push(priorityPath);
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".cdb") && e.name.toLowerCase() !== priorityName.toLowerCase())
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
    for (const name of entries) {
      files.push(path.join(dir, name));
    }
  };

  addDir(path.join(baseDir, "expansions"), "cards.cdb");
  addDir(path.join(baseDir, "repositories", "delta-bagooska"), "cards.delta.cdb");
  return files;
}

function unpackSetcode(scBig) {
  const sc = [];
  let v = typeof scBig === "bigint" ? scBig : BigInt(scBig || 0);
  if (v < 0n) {
    v = BigInt.asUintN(64, v);
  }
  for (let shift = 0n; shift <= 48n; shift += 16n) {
    const part = Number((v >> shift) & 0xffffn);
    if (part !== 0) sc.push(part);
  }
  return sc;
}

function loadCdbIntoCards(cdbPath, cards) {
  const db = new DatabaseSync(cdbPath, { readOnly: true });
  try {
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name))
    );
    const hasDatas = tables.has("datas");
    const hasTexts = tables.has("texts");
    if (!hasDatas && !hasTexts) return 0;

    let count = 0;
    if (hasDatas) {
      const sql = hasTexts
        ? "SELECT d.id, d.alias, d.setcode, d.type, d.atk, d.def, d.level, d.race, d.attribute, t.name FROM datas d LEFT JOIN texts t ON d.id = t.id"
        : "SELECT d.id, d.alias, d.setcode, d.type, d.atk, d.def, d.level, d.race, d.attribute, NULL AS name FROM datas d";
      const stmt = db.prepare(sql);
      stmt.setReadBigInts(true);
      const rows = stmt.all();
      for (const row of rows) {
        const id = Number(row.id ?? 0n);
        if (!id) continue;
        const key = String(id);
        const existing = cards[key];
        const t = Number(row.type ?? 0n);
        const lvRaw = Number(BigInt.asUintN(32, row.level ?? 0n));
        const lv = lvRaw & 0xff;
        const ls = (lvRaw >>> 24) & 0xff;
        const rs = (lvRaw >>> 16) & 0xff;
        const isLink = (t & TYPE_LINK) !== 0;
        const rawDef = Number(row.def ?? 0n);
        const df = isLink ? 0 : rawDef;
        const lm = isLink ? rawDef : 0;
        const rawName = row.name !== null && row.name !== undefined ? String(row.name) : "";
        const n = rawName.length > 0 ? rawName : (existing ? existing.n : "");

        cards[key] = {
          c: id,
          al: Number(row.alias ?? 0n),
          sc: unpackSetcode(row.setcode ?? 0n),
          t,
          lv,
          at: Number(row.attribute ?? 0n),
          ra: String(row.race ?? 0n),
          ak: Number(row.atk ?? 0n),
          df,
          ls,
          rs,
          lm,
          n,
        };
        count++;
      }
    }

    if (hasTexts) {
      const tStmt = db.prepare("SELECT id, name FROM texts");
      tStmt.setReadBigInts(true);
      for (const row of tStmt.all()) {
        const id = Number(row.id ?? 0n);
        if (!id) continue;
        const key = String(id);
        const rawName = row.name !== null && row.name !== undefined ? String(row.name) : "";
        if (rawName.length > 0 && cards[key]) {
          cards[key].n = rawName;
        }
      }
    }
    return count;
  } finally {
    db.close();
  }
}

function indexLuaScripts(dir, scripts) {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) {
        stack.push(full);
      } else if (e.isFile() && e.name.toLowerCase().endsWith(".lua")) {
        scripts[e.name] = full;
        count++;
      }
    }
  }
  return count;
}

function runNodeScript(relScript, extraArgs = []) {
  const scriptPath = path.join(ROOT, relScript);
  console.log(`> Running node ${relScript} ${extraArgs.join(" ")}`.trim());
  const res = spawnSync(process.execPath, [scriptPath, ...extraArgs], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    throw new Error(`${relScript} exited with code ${res.status}`);
  }
}

function main() {
  const t0 = Date.now();
  if (!fs.existsSync(BASE_DIR)) {
    console.error(`ERROR: ProjectIgnis base dir not found: ${BASE_DIR}`);
    process.exit(1);
  }

  const cdbFiles = collectCdbFiles(BASE_DIR);
  if (cdbFiles.length === 0) {
    console.error(`ERROR: No .cdb files found under ${BASE_DIR}`);
    process.exit(1);
  }

  const cards = Object.create(null);
  let totalRows = 0;
  for (const cdb of cdbFiles) {
    const rows = loadCdbIntoCards(cdb, cards);
    totalRows += rows;
  }

  const scripts = Object.create(null);
  const baseScripts = indexLuaScripts(path.join(BASE_DIR, "script"), scripts);
  const deltaScripts = indexLuaScripts(path.join(BASE_DIR, "repositories", "delta-bagooska", "script"), scripts);

  const cardCount = Object.keys(cards).length;
  const scriptCount = Object.keys(scripts).length;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const cardsOut = path.join(OUT_DIR, "ocg-cards.json");
  const scriptsOut = path.join(OUT_DIR, "ocg-scripts.json");
  fs.writeFileSync(cardsOut, JSON.stringify({ cards, scriptCount }));
  fs.writeFileSync(scriptsOut, JSON.stringify(scripts));

  const dt = ((Date.now() - t0) / 1000).toFixed(2);
  console.log(
    `Built OCG cache from ${BASE_DIR} in ${dt}s:\n` +
    `  CDBs loaded: ${cdbFiles.length} (${totalRows} rows) -> ${cardCount} unique cards -> ${cardsOut}\n` +
    `  Lua scripts: ${scriptCount} unique (base=${baseScripts}, delta=${deltaScripts}) -> ${scriptsOut}`
  );

  if (WITH_DERIVED) {
    const defaultDataDir = path.join(ROOT, "data");
    if (path.resolve(OUT_DIR) !== path.resolve(defaultDataDir)) {
      throw new Error(`--with-derived requires --out-dir to be ${defaultDataDir} (got ${OUT_DIR})`);
    }
    runNodeScript("src/synergy-graph.mjs", ["--build"]);
    runNodeScript("src/universal-interaction-decomposer.mjs");
  }
}

main();
