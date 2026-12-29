// Real EDOPro ocgcore.dll v11.0 Verification Engine & Persistent JSONL Audit Logger
// Replays candidate combo lines inside real Master Rule 5 ocgcore.dll with zone-aware placement
// (EMZ-first for Extra Deck summons, Link-arrow priority, center-out MMZ) and logs EVERY pass & failure.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import {
  createInitialState,
  applyUnit,
  buildVisualFlow,
  scoreBoard,
  canRunUnit,
} from "./state-planner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SANDBOX_EXE = path.join(ROOT, "native", "ocg_sandbox.exe");
const LOG_FILE = path.join(ROOT, "data", "ocg-verification-log.jsonl");

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Persistent warm ocg_sandbox.exe worker (loads 24,566 cards ONCE; ~25-60ms per full combo replay!)
class PersistentOcgWorker {
  constructor() {
    this.proc = null;
    this.rl = null;
    this.ready = false;
    this.pending = [];
    this.mutex = Promise.resolve();
  }

  async ensureStarted() {
    if (this.proc && !this.proc.killed && this.ready) return;
    this.kill();
    if (!fs.existsSync(SANDBOX_EXE)) {
      throw new Error(`ocg_sandbox.exe not found at ${SANDBOX_EXE}`);
    }
    this.proc = spawn(SANDBOX_EXE, [ROOT], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.pending = [];
    this.rl.on("line", (line) => {
      if (this.pending.length > 0) {
        const { resolve, reject, timer } = this.pending.shift();
        clearTimeout(timer);
        try {
          resolve(JSON.parse(line));
        } catch (err) {
          reject(new Error(`Invalid JSON from ocg_sandbox.exe: ${line.slice(0, 200)}`));
        }
      }
    });
    this.proc.on("exit", () => {
      this.ready = false;
      while (this.pending.length > 0) {
        const { reject, timer } = this.pending.shift();
        clearTimeout(timer);
        reject(new Error("ocg_sandbox.exe exited unexpectedly"));
      }
    });

    // Wait for initial {"ok":true,"ready":true,...} banner
    const initMsg = await this._nextMessage(10000);
    if (!initMsg?.ready) {
      throw new Error(`ocg_sandbox.exe failed to initialize: ${JSON.stringify(initMsg)}`);
    }
    this.ready = true;
  }

  _nextMessage(timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.kill();
        reject(new Error(`ocg_sandbox.exe timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.push({ resolve, reject, timer });
    });
  }

  async send(obj, timeoutMs = 4000) {
    await this.ensureStarted();
    const p = this._nextMessage(timeoutMs);
    this.proc.stdin.write(JSON.stringify(obj) + "\n");
    return p;
  }

  // Serialize entire multi-step duel verification so two verifications never interleave
  runExclusive(fn) {
    const next = this.mutex.then(fn, fn);
    this.mutex = next.then(
      () => {},
      () => {}
    );
    return next;
  }

  kill() {
    this.ready = false;
    try {
      if (this.rl) this.rl.close();
    } catch {}
    try {
      if (this.proc && !this.proc.killed) {
        this.proc.stdin.write(JSON.stringify({ cmd: "quit" }) + "\n");
        this.proc.kill();
      }
    } catch {}
    this.proc = null;
    this.rl = null;
  }
}

const sharedWorker = new PersistentOcgWorker();

export function shutdownOcgWorker() {
  sharedWorker.kill();
}

// Exact subset-sum solver for Synchro MSG_SELECT_SUM (handles dual-level params like Wheel Synchron / level mods)
function solveSelectSum(cards, must, targetSum, min, max, preferredNames = []) {
  const mustSum = (must || []).reduce((acc, c) => acc + (c.sumParam & 0xffff), 0);
  const need = targetSum - mustSum;
  const prefCounts = new Map();
  for (const n of preferredNames) {
    const k = norm(n);
    prefCounts.set(k, (prefCounts.get(k) || 0) + 1);
  }

  const best = { indices: null, prefScore: -1 };
  const dfs = (start, chosen, sum) => {
    if (sum === need && chosen.length >= min && chosen.length <= max) {
      const rem = new Map(prefCounts);
      let score = 0;
      for (const idx of chosen) {
        const k = norm(cards[idx].name);
        const cnt = rem.get(k) || 0;
        if (cnt > 0) {
          score += 20;
          rem.set(k, cnt - 1);
        }
      }
      // Slight bonus for exact material count match
      if (chosen.length === preferredNames.length) score += 5;
      if (score > best.prefScore) {
        best.prefScore = score;
        best.indices = [...chosen];
      }
      return;
    }
    if (chosen.length >= max || sum > need) return;
    for (let i = start; i < cards.length; i++) {
      const p1 = cards[i].sumParam & 0xffff;
      const p2 = (cards[i].sumParam >> 16) & 0xffff;
      chosen.push(i);
      if (p1 > 0) dfs(i + 1, chosen, sum + p1);
      if (p2 > 0 && p2 !== p1) dfs(i + 1, chosen, sum + p2);
      chosen.pop();
    }
  };
  dfs(0, [], 0);
  return best.indices;
}

// Drive all sub-prompts until ocgcore returns to idle (or end/retry)
async function drainSubPrompts(worker, cur, ctx) {
  const {
    unit,
    vf,
    desiredOutputNames,
    desiredInputNames,
    desiredTargets,
    desiredDiscards,
    subTrace,
    zoneEvents,
    pendingFollowUpActions,
  } = ctx;

  const unitId = unit.id || "";
  const pickedSoFar = new Set();
  const chainedCodes = new Set();
  let subGuard = 0;

  const recordEvents = (msg) => {
    for (const ev of msg.events || []) {
      if (ev.startsWith("PLACE:")) zoneEvents.push(ev);
    }
  };
  recordEvents(cur);

  while (cur.prompt && cur.prompt.type !== "end" && subGuard++ < 45) {
    const p = cur.prompt;
    if (p.type === "idle") {
      // Execute queued composite follow-up actions (e.g. Fellowship GY -> Extra NS, NS Junk Armor -> Tribute Armor, Assault GY Revive -> Crimson Dragon -> Dis Pater)
      if (pendingFollowUpActions.length > 0) {
        const nextAct = pendingFollowUpActions.shift();
        const list =
          nextAct.action === "summon"
            ? p.summons
            : nextAct.action === "spsummon"
            ? p.spsummons
            : nextAct.action === "sset"
            ? p.ssets
            : p.activates;
        const idx = (list || []).findIndex(
          (c) =>
            norm(c.name) === norm(nextAct.name) &&
            (nextAct.loc == null || c.loc === nextAct.loc)
        );
        if (idx < 0) {
          return {
            ok: false,
            reason: `Composite follow-up [${nextAct.action} ${nextAct.name}${nextAct.loc ? `@loc${nextAct.loc}` : ""}] NOT LEGAL in real EDOPro! Legal: summons=[${(p.summons || []).map((c) => c.name).join(",")}] spsummons=[${(p.spsummons || []).map((c) => c.name).join(",")}] acts=[${(p.activates || []).map((c) => `${c.name}@${c.loc}`).join(",")}]`,
            msg: cur,
          };
        }
        subTrace.push(`${nextAct.action}:${nextAct.name}`);
        cur = await worker.send({ cmd: "respond", type: "idle", action: nextAct.action, index: idx });
        recordEvents(cur);
        continue;
      }
      break;
    }

    if (p.type === "retry") {
      return { ok: false, reason: `OCGCORE RETRY on ${unitId} after [${subTrace.join(" | ")}]`, msg: cur };
    }

    if (p.type === "chain") {
      // NEVER chain Turn-1 Traps/Quick-Spells in SZONE (loc=8), Handtraps in HAND (loc=2),
      // OR Accel Synchro Stardust Dragon's Quick-Effect Tribute tag-out during our own Turn-1 climb!
      const triggerIdx = (p.chains || []).findIndex((c) => {
        if (chainedCodes.has(`${c.code}:${c.loc}`)) return false;
        if (c.loc === 8) return false;
        if (norm(c.name) === "thestarham" && !unitId.includes("star_ham_revive")) return false;
        if (norm(c.name) === "accelsynchrostardustdragon" && !unitId.includes("accel_tag") && !unitId.startsWith("accel_tribute_")) return false;
        if (norm(c.name) === "crimsondragon" && !unitId.includes("crimson_tag") && !unitId.includes("crimson_dis_pater")) return false;
        if (norm(c.name) === "stardustdragonvictimsanctuary" && !unitId.startsWith("victim_gy_")) return false;
        if (norm(c.name) === "assaultsynchron" && c.loc === 16 && !unitId.includes("assault_revive")) return false;
        if (norm(c.name) === "jetsynchron" && c.loc === 16) return false;
        if (c.loc === 2 && norm(c.name) === "junkarmor") {
          return desiredOutputNames.some((t) => norm(t) === "junkarmor");
        }
        if (c.loc === 4 || c.loc === 16) {
          return (
            desiredTargets.some((t) => norm(t) === norm(c.name)) ||
            norm(c.name) === norm(unit.card)
          );
        }
        return false;
      });
      if (triggerIdx >= 0) {
        const ch = p.chains[triggerIdx];
        chainedCodes.add(`${ch.code}:${ch.loc}`);
        subTrace.push(`chain:${ch.name}`);
        cur = await worker.send({ cmd: "respond", type: "int", value: triggerIdx });
        recordEvents(cur);
      } else {
        cur = await worker.send({ cmd: "respond", type: "int", value: p.forced ? 0 : -1 });
        recordEvents(cur);
      }
      continue;
    }

    if (p.type === "effectyn") {
      const pname = norm(p.name);
      let wantYes = false;
      if (pname === "thestarham") {
        wantYes = unitId.includes("star_ham_revive");
      } else if (pname === "junkarmor") {
        // Only auto-SS Junk Armor from hand if this unit explicitly puts Junk Armor on field!
        wantYes = desiredOutputNames.some((t) => norm(t) === "junkarmor") || unitId.includes("armor");
      } else if (pname === "synchroemergency") {
        wantYes = false;
      } else if (pname === "jetsynchron" && p.loc === 16) {
        // Never trigger Jet Synchron's optional "search Junk monster when sent as Synchro material" unless requested!
        wantYes = false;
      } else if (pname === "junksynchron" && unitId === "ns_junk_sync_raw") {
        // Raw NS Junk Synchron intentionally skips GY revive so MMZ stays open for 4-Tuner Junk Speeder!
        wantYes = false;
      } else if (pname === "accelsynchrostardustdragon" && unitId === "synchro_accel_from_speeder_steam_raw") {
        // Raw Accel intentionally skips GY revive so Assault Synchron stays in GY for Accel Tribute -> Assault GY revive!
        wantYes = false;
      } else if (pname === "goldencloudbeastmalong") {
        // Keep Malong at exact Lv6 unless explicitly requested!
        wantYes = false;
      } else if (pname === "assaultsynchron" && p.loc === 16) {
        wantYes = unitId.includes("assault_revive");
      } else if (pname === "assaultsonicwarrior" && unit.usesSearch === false) {
        // Droll-proof already-drew-Scrap lines intentionally skip Assault Sonic's optional search!
        wantYes = false;
      } else if (pname === "stardustsynchron" && p.loc === 4 && unitId.includes("speeder")) {
        // Stardust Synchron summoned by Junk Speeder cleanly searches Junk Signal!
        wantYes = true;
      } else {
        wantYes =
          desiredTargets.some((t) => norm(t) === pname) ||
          pname === norm(unit.card);
      }
      if (wantYes && p.code != null) {
        chainedCodes.add(`${p.code}:${p.loc}`);
      }
      subTrace.push(`effectyn:${p.name}=${wantYes ? "YES" : "NO"}`);
      cur = await worker.send({ cmd: "respond", type: "int", value: wantYes ? 1 : 0 });
      recordEvents(cur);
      continue;
    }

    if (p.type === "yesno") {
      // Handle optional yes/no prompts (e.g. Stardust/Speeder/Crimson optional follow-up)
      const wantYes = !unitId.includes("no_optional");
      subTrace.push(`yesno=${wantYes ? "YES" : "NO"}`);
      cur = await worker.send({ cmd: "respond", type: "int", value: wantYes ? 1 : 0 });
      recordEvents(cur);
      continue;
    }

    if (p.type === "option") {
      let optIdx = 0;
      if (ctx.wantMeisterLv2 && (p.options || []).length > 1) optIdx = 1;
      else if (unitId.includes("droll_mill") && (p.options || []).length > 1) optIdx = 1;
      subTrace.push(`option=${optIdx}`);
      cur = await worker.send({ cmd: "respond", type: "int", value: optIdx });
      recordEvents(cur);
      continue;
    }

    if (p.type === "announce_number") {
      const nums = p.numbers || [];
      let pick = 0;
      // Pick exact reduction amount: "2" for Junk Meister -> Speeder OR Wheel GY -> Speeder (5->3), else "1" (Blazar 12->11)!
      const wantTwo = ctx.wantMeisterLv2 || unitId === "synchro_blazar_wheel_gy_reduce_speeder";
      if (nums.includes("2") && wantTwo) pick = nums.indexOf("2");
      else if (nums.includes("1")) pick = nums.indexOf("1");
      subTrace.push(`number=${nums[pick]}`);
      cur = await worker.send({ cmd: "respond", type: "int", value: pick });
      recordEvents(cur);
      continue;
    }

    if (p.type === "select_sum") {
      const idxs = solveSelectSum(p.cards || [], p.must || [], p.targetSum, p.min, p.max, desiredInputNames);
      if (!idxs) {
        return {
          ok: false,
          reason: `SYNCHRO MATERIAL/LEVEL MISMATCH for ${unitId}: targetSum=${p.targetSum} must=[${(p.must || []).map((c) => c.name).join(",")}] avail=[${(p.cards || []).map((c) => `${c.name}(${c.sumParam & 0xffff})`).join(",")}]`,
          msg: cur,
        };
      }
      subTrace.push(`sum:[${idxs.map((i) => p.cards[i].name).join("+")}]`);
      cur = await worker.send({ cmd: "respond", type: "cards", indices: idxs });
      recordEvents(cur);
      continue;
    }

    if (p.type === "select_card" || p.type === "select_tribute") {
      const cards = p.cards || [];
      const isHandDiscard =
        cards.length > 0 &&
        cards.every((c) => c.loc === 2) &&
        (p.hint === "501" || unitId.includes("fellowship") || unitId.includes("jet_gy"));

      const chosen = [];
      if (isHandDiscard) {
        for (const dn of desiredDiscards) {
          const i = cards.findIndex((c, idx) => !chosen.includes(idx) && norm(c.name) === norm(dn));
          if (i >= 0 && chosen.length < p.max) chosen.push(i);
        }
      } else if (ctx.preferCardNames && ctx.preferCardNames.length > 0) {
        for (const want of ctx.preferCardNames) {
          const i = cards.findIndex((c, idx) => !chosen.includes(idx) && norm(c.name) === norm(want));
          if (i >= 0 && chosen.length < p.max) chosen.push(i);
        }
      } else {
        // Special case: Synchro Fellowship GY Banish reducing a Synchro's level — prefer Lv10 bosses first so Scrap stays Lv3!
        const isFellowshipGyReduce =
          unitId.startsWith("fellowship_gy_") &&
          cards.length > 0 &&
          cards.every((c) => c.loc === 4);
        // Special case: Blazar 12->11 reduction for Shooting Majestic Star Dragon!
        const isBlazarLv11 =
          unitId.includes("blazar") &&
          unitId.includes("shooting_majestic") &&
          cards.some((c) => norm(c.name) === "cosmicblazardragon");
        // Special case: Wheel GY reducing Junk Speeder (5->3) for Cosmic Blazar!
        const isSpeederLv3 =
          unitId === "synchro_blazar_wheel_gy_reduce_speeder" &&
          cards.some((c) => norm(c.name) === "junkspeeder");
        // Special case: Accel Stardust Quick Tribute -> SS Stardust Dragon + Synchro Boss + Assault GY revive Accel!
        const isAccelTribute = unitId.startsWith("accel_tribute_");
        // Special case: Crimson Dragon targeting Lv10 boss -> Bystial Dis Pater!
        const isCrimsonLv10 = unitId === "crimson_tag_lv10_to_dis_pater";
        // Special case: Stardust Synchron bonus search triggered right after Junk Speeder resolves!
        const isStardustBonusSearch =
          unitId.includes("speeder") &&
          cards.length > 0 &&
          cards.every((c) => c.loc === 1 && (norm(c.name) === "junksignal" || norm(c.name) === "synchrofellowship"));

        const pool = isBlazarLv11
          ? ["Cosmic Blazar Dragon", "Shooting Majestic Star Dragon"]
          : isSpeederLv3
          ? ["Junk Speeder"]
          : isAccelTribute
          ? ["Stardust Dragon", ...desiredOutputNames, "Accel Synchro Stardust Dragon", ...desiredInputNames]
          : isCrimsonLv10
          ? ["Baronne de Fleur", "Kewl Tune B2B", "Bystial Dis Pater"]
          : isFellowshipGyReduce
          ? ["Herald of the Arc Light", "Junk Speeder", "THE Star Ham", "Scrap Warrior", "Accel Synchro Stardust Dragon", "Baronne de Fleur", "Bystial Dis Pater", "Kewl Tune B2B", ...desiredOutputNames, ...desiredInputNames]
          : isStardustBonusSearch
          ? ["Junk Signal", "Synchro Fellowship"]
          : [...desiredOutputNames, ...desiredInputNames];

        for (const want of pool) {
          const i = cards.findIndex((c, idx) => !chosen.includes(idx) && norm(c.name) === norm(want));
          if (i >= 0 && chosen.length < p.max) chosen.push(i);
        }

        // Strict target verification: if selecting from Deck/GY/Extra for a specific named output
        // and NONE of the desired targets are even in `cards`, flag illegal target mismatch!
        const isDeckOrExtraSearch = cards.length > 0 && cards.every((c) => c.loc === 1 || c.loc === 64);
        if (isDeckOrExtraSearch && chosen.length === 0 && desiredOutputNames.length > 0 && !isStardustBonusSearch) {
          // Exception: Junk Meister Reveal from Extra Deck (reveals Stardust Dragon or Junk Warrior!)
          const isReveal = p.hint === "508" || cards.every((c) => c.loc === 64);
          if (!isReveal) {
            return {
              ok: false,
              reason: `ILLEGAL TARGET for ${unitId}: Facilitator wanted [${desiredOutputNames.join(", ")}] from Deck, but real EDOPro ONLY allows [${[...new Set(cards.map((c) => c.name))].join(", ")}]`,
              msg: cur,
            };
          }
        }
      }

      for (let i = 0; i < cards.length && chosen.length < p.min; i++) {
        if (!chosen.includes(i)) chosen.push(i);
      }
      subTrace.push(`${p.type}:[${chosen.map((i) => cards[i].name).join(",")}]`);
      cur = await worker.send({ cmd: "respond", type: "cards", indices: chosen });
      recordEvents(cur);
      continue;
    }

    if (p.type === "select_unselect") {
      const sel = p.selectable || [];
      let pickIdx = -1;
      // When selecting Synchro/Fusion materials from Field/Hand (loc 4 or 2), match exact desiredInputNames FIRST!
      // CRITICAL OCG RULING: Pick pure Tuners FIRST and Wheel Synchron (EFFECT_NONTUNER) LAST so ocgcore treats Wheel Synchron as the non-Tuner!
      const isDeckPick = sel.length > 0 && sel.every((c) => c.loc === 1);
      const isMaterialPick = !isDeckPick && sel.length > 0 && sel.every((c) => c.loc === 4 || c.loc === 2);
      const baseInputs = unitId.startsWith("accel_tribute_")
        ? ["Stardust Dragon", ...desiredInputNames]
        : desiredInputNames;
      const orderedInputs = isMaterialPick
        ? [...baseInputs].sort((a, b) => (norm(a) === "wheelsynchron" ? 1 : 0) - (norm(b) === "wheelsynchron" ? 1 : 0))
        : baseInputs;
      const pool = isMaterialPick
        ? [...orderedInputs, ...desiredOutputNames]
        : [...desiredOutputNames, ...desiredInputNames];
      for (const want of pool) {
        const i = sel.findIndex(
          (c) => norm(c.name) === norm(want) && !pickedSoFar.has(`${c.loc}:${c.seq}:${c.code}`)
        );
        if (i >= 0) {
          pickIdx = i;
          pickedSoFar.add(`${sel[i].loc}:${sel[i].seq}:${sel[i].code}`);
          break;
        }
      }
      if (pickIdx >= 0) {
        subTrace.push(`unsel:+${sel[pickIdx].name}`);
        cur = await worker.send({ cmd: "respond", type: "unselect", index: sel[pickIdx].index });
        recordEvents(cur);
      } else if (p.finishable) {
        subTrace.push(`unsel:FINISH`);
        cur = await worker.send({ cmd: "respond", type: "unselect", cancel: true });
        recordEvents(cur);
      } else if (sel.length > 0) {
        // Strict check if picking from Deck (e.g. Fellowship pair search) and desired card is absent!
        const isDeckPick = sel.every((c) => c.loc === 1);
        if (isDeckPick && desiredOutputNames.length > 0 && pickedSoFar.size === 0) {
          return {
            ok: false,
            reason: `ILLEGAL DECK TARGET for ${unitId}: Wanted [${desiredOutputNames.join(", ")}], but EDOPro selectable=[${[...new Set(sel.map((c) => c.name))].join(", ")}]`,
            msg: cur,
          };
        }
        subTrace.push(`unsel:+${sel[0].name}`);
        cur = await worker.send({ cmd: "respond", type: "unselect", index: sel[0].index });
        recordEvents(cur);
      } else {
        cur = await worker.send({ cmd: "respond", type: "unselect", cancel: true });
        recordEvents(cur);
      }
      continue;
    }

    break;
  }

  return { ok: true, msg: cur };
}

// Execute a single micro-play unit inside REAL ocgcore.dll
async function executeUnitInOcg(worker, stateMsg, unit, vf) {
  const unitId = unit.id || "";
  const badge = vf.badge || "";
  const inputs = vf.inputs || [];
  const outputs = vf.outputs || [];
  const followUps = vf.followUps || [];
  const desiredOutputNames = [...followUps.map((c) => c.name), ...outputs.map((c) => c.name)];
  const desiredInputNames = inputs.map((c) => c.name);
  const desiredTargets = [...desiredOutputNames, ...desiredInputNames];
  const desiredDiscards = (vf.discards || []).map((c) => c.name);
  const subTrace = [];
  const zoneEvents = [];

  let cur = stateMsg;
  if (!cur.prompt || cur.prompt.type !== "idle") {
    return { ok: false, reason: `Expected idle before ${unitId}, got ${cur.prompt?.type}`, msg: cur, zoneEvents };
  }

  const findIn = (arr, name, locFilter = null) =>
    (arr || []).findIndex(
      (c) => norm(c.name) === norm(name) && (locFilter == null || c.loc === locFilter)
    );

  // 1. Pre-Synchro Junk Meister level reduction (select JUNK MEISTER specifically — NOT index 0!)
  const meisterOnFieldLv4 = (cur.board?.mzone || []).some(
    (c) => norm(c.name) === "junkmeister" && Number(c.level) === 4
  );
  const needsLvMod =
    vf.needsMeisterLvReduce ||
    (meisterOnFieldLv4 &&
      outputs.some((o) => norm(o.name) === "junkspeeder" || norm(o.name) === "heraldofthearclight") &&
      desiredInputNames.some((n) => norm(n) === "junkmeister"));

  if (needsLvMod) {
    const jmIdx = findIn(cur.prompt.activates, "Junk Meister", 4);
    if (jmIdx >= 0) {
      const wantLv2 = outputs.some((o) => norm(o.name) === "junkspeeder");
      subTrace.push(`meisterLvMod(${wantLv2 ? "4->2" : "4->3"})`);
      cur = await worker.send({ cmd: "respond", type: "idle", action: "activate", index: jmIdx });
      const modRes = await drainSubPrompts(worker, cur, {
        unit,
        vf,
        desiredOutputNames: [],
        desiredInputNames: ["Junk Meister"],
        desiredTargets: ["Junk Meister"],
        desiredDiscards: [],
        preferCardNames: ["Junk Meister"],
        wantMeisterLv2: wantLv2,
        subTrace,
        zoneEvents,
        pendingFollowUpActions: [],
      });
      if (!modRes.ok) return { ...modRes, subTrace, zoneEvents };
      cur = modRes.msg;
    }
  }

  const curIdle = cur.prompt;
  if (!curIdle || curIdle.type !== "idle") {
    return { ok: false, reason: `Expected idle after LvMod for ${unitId}, got ${curIdle?.type}`, msg: cur, zoneEvents };
  }

  // 2. Map micro-play unit -> exact primary IDLE action + optional composite follow-up queue!
  let action = null;
  let index = -1;
  const pendingFollowUpActions = [];

  if (unitId === "stardust_field_search_signal") {
    // Stardust Synchron's on-summon search already triggered automatically during the previous summon step!
    // Check if Junk Signal is ALREADY in hand in real EDOPro!
    const hasSignal = (cur.board?.hand || []).some((c) => norm(c.name) === "junksignal");
    if (hasSignal) {
      return { ok: true, msg: cur, subTrace: ["already_triggered_on_summon"], zoneEvents };
    }
    return { ok: false, reason: `stardust_field_search_signal: Junk Signal was NOT added on Stardust Synchron's summon!`, msg: cur, zoneEvents };
  }

  if (unitId.startsWith("fellowship_gy_extra_ns_")) {
    // Specifically activate Synchro Fellowship IN GRAVEYARD (loc=16), then Extra Normal Summon Junk/Starjunk!
    index = findIn(curIdle.activates, "Synchro Fellowship", 16);
    if (index >= 0) {
      action = "activate";
      pendingFollowUpActions.push({
        action: "summon",
        name: unitId.includes("starjunk") ? "Starjunk Synchron" : "Junk Synchron",
      });
    }
  } else if (unitId.startsWith("ns_junk_armor_1cc_") || unitId === "ns_junk_armor_tribute_starjunk") {
    // Composite: NS Junk Armor, then Activate Junk Armor on field (loc=4) to Tribute self & SS from Deck!
    index = findIn(curIdle.summons, "Junk Armor");
    if (index >= 0) {
      action = "summon";
      pendingFollowUpActions.push({ action: "activate", name: "Junk Armor", loc: 4 });
    }
  } else if (unitId.startsWith("armor_tribute_")) {
    index = findIn(curIdle.activates, "Junk Armor", 4);
    if (index >= 0) action = "activate";
  } else if (unitId === "jet_gy_revive_herald") {
    index = findIn(curIdle.activates, "Jet Synchron", 16);
    if (index >= 0) {
      action = "activate";
      pendingFollowUpActions.push({ action: "spsummon", name: "Herald of the Arc Light" });
    }
  } else if (unitId === "stardust_gy_revive_into_dis_pater") {
    index = findIn(curIdle.activates, "Stardust Synchron", 16);
    if (index >= 0) {
      action = "activate";
      pendingFollowUpActions.push({ action: "spsummon", name: "Bystial Dis Pater" });
    }
  } else if (unitId === "synchro_crimson_dis_pater_from_accel_stardust") {
    index = findIn(curIdle.spsummons, "Crimson Dragon");
    if (index >= 0) {
      action = "spsummon";
      pendingFollowUpActions.push({ action: "activate", name: "Crimson Dragon", loc: 4 });
    }
  } else if (unitId === "stardust_gy_revive_into_crimson_dis_pater") {
    index = findIn(curIdle.activates, "Stardust Synchron", 16);
    if (index >= 0) {
      action = "activate";
      pendingFollowUpActions.push({ action: "spsummon", name: "Crimson Dragon" });
      pendingFollowUpActions.push({ action: "activate", name: "Crimson Dragon", loc: 4 });
    }
  } else if (unitId === "assault_gy_revive_accel_into_crimson_dis_pater") {
    index = findIn(curIdle.activates, "Assault Synchron", 16);
    if (index >= 0) {
      action = "activate";
      pendingFollowUpActions.push({ action: "spsummon", name: "Crimson Dragon" });
      pendingFollowUpActions.push({ action: "activate", name: "Crimson Dragon", loc: 4 });
    }
  } else if (unitId === "stardust_hand_tribute_ss_signal") {
    index = findIn(curIdle.activates, "Stardust Synchron", 2);
    if (index >= 0) action = "activate";
  } else if (unitId === "stardust_gy_revive_tribute_body") {
    index = findIn(curIdle.activates, "Stardust Synchron", 16);
    if (index >= 0) action = "activate";
  } else if (unitId === "jet_gy_revive_tuner") {
    index = findIn(curIdle.activates, "Jet Synchron", 16);
    if (index >= 0) action = "activate";
  } else if (unitId === "dis_pater_revive_assault_sync") {
    index = findIn(curIdle.activates, "Bystial Dis Pater", 4);
    if (index >= 0) action = "activate";
  } else if (unitId.startsWith("accel_tribute_")) {
    index = findIn(curIdle.activates, "Accel Synchro Stardust Dragon", 4);
    if (index >= 0) action = "activate";
  } else if (unitId.startsWith("victim_gy_banish_")) {
    index = findIn(curIdle.activates, "Stardust Dragon - Victim Sanctuary", 16);
    if (index >= 0) action = "activate";
  } else if (unitId === "crimson_tag_lv10_to_dis_pater") {
    index = findIn(curIdle.activates, "Crimson Dragon", 4);
    if (index >= 0) action = "activate";
  } else if (unitId === "synchro_blazar_wheel_gy_reduce_speeder") {
    index = findIn(curIdle.activates, "Wheel Synchron", 16);
    if (index >= 0) {
      action = "activate";
      pendingFollowUpActions.push({ action: "spsummon", name: "Cosmic Blazar Dragon" });
    }
  } else if (unitId === "crimson_tag_blazar_wheel_gy_to_shooting_majestic") {
    index = findIn(curIdle.activates, "Wheel Synchron", 16);
    if (index >= 0) {
      action = "activate";
      pendingFollowUpActions.push({ action: "activate", name: "Crimson Dragon", loc: 4 });
    }
  } else if (unitId === "crimson_tag_blazar_fellowship_gy_to_shooting_majestic") {
    index = findIn(curIdle.activates, "Synchro Fellowship", 16);
    if (index >= 0) {
      action = "activate";
      pendingFollowUpActions.push({ action: "activate", name: "Crimson Dragon", loc: 4 });
    }
  } else if (unitId === "wheel_field_extra_ns_junk_sync_revive") {
    index = findIn(curIdle.activates, "Wheel Synchron", 4);
    if (index >= 0) action = "activate";
  } else if (badge === "NS") {
    const targetName = inputs[0]?.name || unit.card;
    index = findIn(curIdle.summons, targetName);
    if (index >= 0) action = "summon";
  } else if (badge === "SET") {
    const targetName = inputs[0]?.name || unit.card;
    index = findIn(curIdle.ssets, targetName);
    if (index >= 0) action = "sset";
  } else if (badge === "SYNCHRO" || badge === "LINK" || badge === "XYZ") {
    const edName = outputs.find((o) => o.zone === "ED")?.name || unit.card;
    index = findIn(curIdle.spsummons, edName);
    if (index >= 0) action = "spsummon";
  } else if (badge === "SS" && !unitId.includes("starjunk") && !unitId.includes("meister")) {
    const targetName = inputs[0]?.name || unit.card;
    index = findIn(curIdle.spsummons, targetName);
    if (index >= 0) action = "spsummon";
    else {
      index = findIn(curIdle.activates, targetName);
      if (index >= 0) action = "activate";
    }
  } else {
    const actName = inputs[0]?.name || unit.card;
    index = findIn(curIdle.activates, actName);
    if (index >= 0) action = "activate";
    else {
      for (const inp of inputs) {
        const idx2 = findIn(curIdle.activates, inp.name);
        if (idx2 >= 0) {
          index = idx2;
          action = "activate";
          break;
        }
      }
      if (!action) {
        const idx3 = findIn(curIdle.spsummons, actName);
        if (idx3 >= 0) {
          index = idx3;
          action = "spsummon";
        }
      }
    }
  }

  if (!action || index < 0) {
    const avail = `summons=[${(curIdle.summons || []).map((c) => c.name).join(",")}] spsummons=[${(curIdle.spsummons || []).map((c) => c.name).join(",")}] acts=[${(curIdle.activates || []).map((c) => `${c.name}@${c.loc}`).join(",")}]`;
    return {
      ok: false,
      reason: `ILLEGAL ACTION in real EDOPro for [${unitId}] (${vf.resolvedText || unit.label}) | Legal: ${avail}`,
      msg: cur,
      subTrace,
      zoneEvents,
    };
  }

  subTrace.push(`${action}:${unit.card}`);
  cur = await worker.send({ cmd: "respond", type: "idle", action, index });

  const drainRes = await drainSubPrompts(worker, cur, {
    unit,
    vf,
    desiredOutputNames,
    desiredInputNames,
    desiredTargets,
    desiredDiscards,
    subTrace,
    zoneEvents,
    pendingFollowUpActions,
  });

  return {
    ok: drainRes.ok,
    reason: drainRes.reason || null,
    msg: drainRes.msg,
    subTrace,
    zoneEvents,
  };
}

// Convert real EDOPro board snapshot into state-planner format to compute EXACT verified interruption count!
function scoreRealOcgBoard(ocgBoard, playSet, deckMeta) {
  const field = (ocgBoard?.mzone || []).map((c) => c.name);
  const st = (ocgBoard?.szone || []).map((c) => `${c.name} (Set)`);
  const hand = (ocgBoard?.hand || []).map((c) => c.name);
  const gy = (ocgBoard?.gy || []).map((c) => c.name);
  const banished = (ocgBoard?.banished || []).map((c) => c.name);

  // Use Facilitator's own scoreBoard so claimedInt vs realOcgInt are 100% apples-to-apples!
  const fakeState = {
    hand,
    field,
    st,
    gy,
    banished,
    deck: {},
    extra: {},
    usedHopt: [],
    floodgates: [],
    normalSummonUsed: true,
    summonCount: 0,
  };
  const scored = scoreBoard(fakeState, playSet, deckMeta);
  const zoneLayout = (ocgBoard?.mzone || []).map((c) => `${c.name}@${c.zoneLabel || c.seq}`);
  const stLayout = (ocgBoard?.szone || []).map((c) => `${c.name}@${c.zoneLabel || c.seq}`);
  return {
    intCount: scored.intCount,
    summary: scored.summary,
    score: scored.score,
    mzone: field,
    szone: (ocgBoard?.szone || []).map((c) => c.name),
    hand,
    zoneLayout,
    stLayout,
  };
}

function appendVerificationLog(entry) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n", "utf8");
  } catch (err) {
    console.error("[OCG-LOG ERROR]", err.message);
  }
}

/**
 * Replay an entire candidate combo line (`unitIds`) from an opening hand inside real EDOPro ocgcore.dll!
 * Logs EVERY success and failure to `data/ocg-verification-log.jsonl`.
 */
export async function verifyComboLineInOcg({
  deck,
  handNames,
  unitIds,
  playSet,
  deckMeta,
  artIndex,
  claimedInt = null,
  source = "live",
  logResult = true,
}) {
  const t0 = Date.now();
  const unitMap = new Map((playSet.units || []).map((u) => [u.id, u]));

  const mainDeck = [];
  const nameToId = new Map();
  for (const c of deck.mainDeck || []) {
    nameToId.set(norm(c.name), c.id);
    for (let i = 0; i < (c.count || 1); i++) mainDeck.push(c.id);
  }
  const extraDeck = [];
  for (const c of deck.extraDeck || []) {
    nameToId.set(norm(c.name), c.id);
    for (let i = 0; i < (c.count || 1); i++) extraDeck.push(c.id);
  }

  const handIds = [];
  for (const h of handNames || []) {
    const id = nameToId.get(norm(h));
    if (!id) {
      const res = {
        ok: false,
        deckId: deck.id,
        hand: handNames,
        unitIds,
        stepsPassed: 0,
        totalSteps: unitIds.length,
        failStep: 0,
        failUnitId: null,
        failReason: `Card "${h}" has no YGOPRODeck ID in deck JSON`,
        elapsedMs: Date.now() - t0,
      };
      if (logResult) appendVerificationLog({ timestamp: new Date().toISOString(), source, ...res });
      return res;
    }
    handIds.push(id);
  }

  const result = await sharedWorker.runExclusive(async () => {
    let ocgMsg = await sharedWorker.send({ cmd: "start", mainDeck, extraDeck, hand: handIds });
    if (!ocgMsg?.ok) {
      return {
        ok: false,
        stepsPassed: 0,
        failStep: 0,
        failUnitId: null,
        failReason: `OCG start failed: ${ocgMsg?.error || "unknown"}`,
        stepTraces: [],
        zonesUsed: [],
        ocgBoard: null,
      };
    }

    // Advance past Draw/Standby Quick-Effect prompts (e.g. Emergency Teleport / Mulcharmy) to Main Phase 1 idle
    let mpGuard = 0;
    while (ocgMsg.prompt && ocgMsg.prompt.type === "chain" && mpGuard++ < 12) {
      ocgMsg = await sharedWorker.send({ cmd: "respond", type: "int", value: -1 });
    }

    let simState = createInitialState(handNames, deck);
    const stepTraces = [];
    const zonesUsed = [];
    let stepsPassed = 0;

    for (let i = 0; i < unitIds.length; i++) {
      const uid = unitIds[i];
      const unit = unitMap.get(uid);
      if (!unit) {
        return {
          ok: false,
          stepsPassed,
          failStep: i + 1,
          failUnitId: uid,
          failReason: `Unknown unitId: ${uid}`,
          stepTraces,
          zonesUsed,
          ocgBoard: ocgMsg.board,
        };
      }

      const vf = buildVisualFlow(unit, deckMeta, artIndex, simState);
      const exec = await executeUnitInOcg(sharedWorker, ocgMsg, unit, vf);
      if (!exec.ok) {
        return {
          ok: false,
          stepsPassed,
          failStep: i + 1,
          failUnitId: uid,
          failReason: exec.reason,
          stepTraces,
          zonesUsed,
          ocgBoard: exec.msg?.board || ocgMsg.board,
        };
      }

      ocgMsg = exec.msg;
      stepsPassed++;
      zonesUsed.push(...(exec.zoneEvents || []));
      stepTraces.push({
        step: i + 1,
        unitId: uid,
        trace: exec.subTrace,
        mzone: (ocgMsg.board?.mzone || []).map((c) => `${c.name}@${c.zoneLabel || c.seq}`),
      });

      // Keep Facilitator simState synced step-by-step so buildVisualFlow stays exact
      if (canRunUnit(simState, unit, deckMeta)) {
        simState = applyUnit(simState, unit, deckMeta);
      }
    }

    return {
      ok: true,
      stepsPassed,
      failStep: null,
      failUnitId: null,
      failReason: null,
      stepTraces,
      zonesUsed,
      ocgBoard: ocgMsg.board,
    };
  });

  const realBoard = result.ocgBoard ? scoreRealOcgBoard(result.ocgBoard, playSet, deckMeta) : null;
  const elapsedMs = Date.now() - t0;

  // Also check if realOcgInt matches or beats claimedInt (flag severe phantom-boss inflation!)
  let ok = result.ok;
  let failReason = result.failReason;
  if (ok && claimedInt != null && realBoard && realBoard.intCount < claimedInt - 1) {
    // Keep ok=true for legality, or flag discrepancy clearly! Let's record intDelta AND require realBoard.intCount >= 1 if claimedInt >= 1
    if (claimedInt >= 2 && realBoard.intCount === 0) {
      ok = false;
      failReason = `PHANTOM ENDBOARD: Facilitator claimed ${claimedInt} INT, but real EDOPro board has 0 INT (${realBoard.zoneLayout.join(", ")})`;
    }
  }

  const finalRecord = {
    timestamp: new Date().toISOString(),
    source,
    deckId: deck.id,
    hand: handNames,
    unitIds,
    ok,
    stepsPassed: result.stepsPassed,
    totalSteps: unitIds.length,
    failStep: result.failStep,
    failUnitId: result.failUnitId,
    failReason,
    claimedInt,
    realOcgInt: realBoard?.intCount ?? 0,
    realEndboard: realBoard?.summary || "",
    zoneLayout: realBoard?.zoneLayout || [],
    stLayout: realBoard?.stLayout || [],
    zonesUsed: result.zonesUsed || [],
    stepTraces: result.stepTraces || [],
    elapsedMs,
  };

  if (logResult) {
    appendVerificationLog({
      timestamp: finalRecord.timestamp,
      source: finalRecord.source,
      deckId: finalRecord.deckId,
      hand: finalRecord.hand,
      unitIds: finalRecord.unitIds,
      ok: finalRecord.ok,
      stepsPassed: finalRecord.stepsPassed,
      totalSteps: finalRecord.totalSteps,
      failStep: finalRecord.failStep,
      failUnitId: finalRecord.failUnitId,
      failReason: finalRecord.failReason,
      claimedInt: finalRecord.claimedInt,
      realOcgInt: finalRecord.realOcgInt,
      realEndboard: finalRecord.realEndboard,
      zoneLayout: finalRecord.zoneLayout,
      stLayout: finalRecord.stLayout,
      elapsedMs: finalRecord.elapsedMs,
    });
  }

  return finalRecord;
}

export function getVerificationLogSummary(limit = 30) {
  if (!fs.existsSync(LOG_FILE)) {
    return { total: 0, passed: 0, failed: 0, passRatePct: 0, recent: [], recentFailures: [] };
  }
  const lines = fs
    .readFileSync(LOG_FILE, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  const rows = [];
  for (const l of lines) {
    try {
      rows.push(JSON.parse(l));
    } catch {}
  }
  const passed = rows.filter((r) => r.ok).length;
  const failed = rows.length - passed;
  return {
    total: rows.length,
    passed,
    failed,
    passRatePct: rows.length > 0 ? Number(((passed / rows.length) * 100).toFixed(1)) : 0,
    recent: rows.slice(-limit).reverse(),
    recentFailures: rows.filter((r) => !r.ok).slice(-15).reverse(),
  };
}
