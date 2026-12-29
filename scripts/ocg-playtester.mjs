import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const API_BASE = process.env.MD_API_BASE || "http://127.0.0.1:3847";

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

async function api(method, endpoint, body = null) {
  const opts = { method, headers: { "Content-Type": "application/json" } };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(`${API_BASE}${endpoint}`, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(`API ${endpoint} -> ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

class OcgClient {
  constructor() {
    this.proc = spawn(path.join(ROOT, "native", "ocg_sandbox.exe"), [ROOT], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.queue = [];
    this.rl.on("line", (line) => {
      if (this.queue.length > 0) this.queue.shift()(JSON.parse(line));
    });
  }
  next() {
    return new Promise((resolve) => this.queue.push(resolve));
  }
  async init() {
    return this.next();
  }
  async send(obj) {
    const p = this.next();
    this.proc.stdin.write(JSON.stringify(obj) + "\n");
    return p;
  }
  close() {
    try {
      this.proc.stdin.write(JSON.stringify({ cmd: "quit" }) + "\n");
      this.proc.kill();
    } catch {}
  }
}

// Find an exact subset of `cards` whose sum_param values sum to `targetSum` (for Synchro MSG_SELECT_SUM!)
function solveSelectSum(cards, must, targetSum, min, max, preferredNames = []) {
  const mustSum = (must || []).reduce((acc, c) => acc + (c.sumParam & 0xffff), 0);
  const need = targetSum - mustSum;
  const prefSet = new Set(preferredNames.map(norm));

  const best = { indices: null, prefScore: -1 };
  const dfs = (start, chosen, sum) => {
    if (sum === need && chosen.length >= min && chosen.length <= max) {
      const score = chosen.reduce((s, idx) => s + (prefSet.has(norm(cards[idx].name)) ? 10 : 0), 0);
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

// Execute a single Facilitator-recommended play unit inside REAL EDOPro ocgcore.dll!
async function executeOptionInOcg(ocg, stateMsg, opt, issues) {
  const vf = opt.visualFlow || {};
  const badge = vf.badge || "";
  const inputs = vf.inputs || [];
  const outputs = vf.outputs || [];
  const followUps = vf.followUps || [];
  const unitId = opt.unitId || "";

  const desiredTargets = [
    ...followUps.map((c) => c.name),
    ...outputs.map((c) => c.name),
    ...inputs.map((c) => c.name),
  ];
  const desiredDiscards = (vf.discards || []).map((c) => c.name);

  let cur = stateMsg;
  const idle = cur.prompt;
  if (!idle || idle.type !== "idle") {
    return { ok: false, reason: `Expected idle prompt, got ${idle?.type}`, msg: cur };
  }

  const findIn = (arr, name) => (arr || []).findIndex((c) => norm(c.name) === norm(name));

  // If Facilitator says to reduce Junk Meister's level first (Lv 4 -> 2 for Junk Speeder, or 4 -> 3 for Herald), do that in real EDOPro!
  if (vf.needsMeisterLvReduce) {
    const jmActIdx = findIn(idle.activates, "Junk Meister");
    if (jmActIdx >= 0) {
      cur = await ocg.send({ cmd: "respond", type: "idle", action: "activate", index: jmActIdx });
      let g = 0;
      while (cur.prompt && cur.prompt.type !== "idle" && g++ < 10) {
        const p = cur.prompt;
        if (p.type === "select_card") cur = await ocg.send({ cmd: "respond", type: "cards", indices: [0] });
        else if (p.type === "option" || p.type === "announce_number") {
          // 0 = reduce by 1 (Lv3 for Herald), 1 = reduce by 2 (Lv2 for Speeder)!
          const list = p.numbers || p.options || [];
          const wantLv2 = outputs.some((o) => norm(o.name) === "junkspeeder");
          cur = await ocg.send({ cmd: "respond", type: "int", value: wantLv2 && list.length > 1 ? 1 : 0 });
        } else if (p.type === "chain") cur = await ocg.send({ cmd: "respond", type: "int", value: -1 });
        else break;
      }
    }
  }
  const curIdle = cur.prompt;
  if (!curIdle || curIdle.type !== "idle") {
    return { ok: false, reason: `Expected idle prompt after LV mod, got ${curIdle?.type}`, msg: cur };
  }

  // 1. Map Facilitator's move to the exact legal EDOPro IDLE action!
  let action = null;
  let index = -1;

  if (badge === "NS") {
    const targetName = inputs[0]?.name || opt.card;
    index = findIn(curIdle.summons, targetName);
    if (index >= 0) action = "summon";
  } else if (badge === "SET") {
    const targetName = inputs[0]?.name || opt.card;
    index = findIn(curIdle.ssets, targetName);
    if (index >= 0) action = "sset";
  } else if (badge === "SYNCHRO" || badge === "LINK" || badge === "XYZ") {
    const edName = outputs.find((o) => o.zone === "ED")?.name || opt.card;
    index = findIn(curIdle.spsummons, edName);
    if (index >= 0) action = "spsummon";
  } else if (badge === "SS" && !unitId.includes("starjunk") && !unitId.includes("meister")) {
    const targetName = inputs[0]?.name || opt.card;
    index = findIn(curIdle.spsummons, targetName);
    if (index >= 0) action = "spsummon";
    else {
      index = findIn(curIdle.activates, targetName);
      if (index >= 0) action = "activate";
    }
  } else {
    // Activate spell / monster effect (Junk Signal, Synchro Fellowship, Starjunk, Junk Meister, E-Tele, ROTA, Duel Evolution, etc.)
    const actName = inputs[0]?.name || opt.card;
    index = findIn(curIdle.activates, actName);
    if (index >= 0) action = "activate";
    else {
      // Check GY / field activation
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
    const availSummary = `summons=[${(curIdle.summons || []).map((c) => c.name).join(",")}] spsummons=[${(curIdle.spsummons || []).map((c) => c.name).join(",")}] acts=[${(curIdle.activates || []).map((c) => c.name).join(",")}]`;
    return {
      ok: false,
      reason: `ILLEGAL IN REAL EDOPRO: Could not execute [${badge}] ${vf.resolvedText || opt.label} | Legal now: ${availSummary}`,
      msg: cur,
    };
  }

  cur = await ocg.send({ cmd: "respond", type: "idle", action, index });

  // 2. Drive ALL sub-prompts (effectyn, option, select_card, select_unselect, select_tribute, select_sum, chain) until back to idle!
  let subGuard = 0;
  const subTrace = [];
  const desiredOutputNames = [
    ...followUps.map((c) => c.name),
    ...outputs.map((c) => c.name),
  ];
  const desiredInputNames = inputs.map((c) => c.name);
  const pickedSoFar = new Set();
  const chainedCodes = new Set();
  let extraNsPending = unitId.startsWith("fellowship_gy_extra_ns_") ? (unitId.includes("starjunk") ? "Starjunk Synchron" : "Junk Synchron") : null;

  while (cur.prompt && cur.prompt.type !== "end" && subGuard++ < 35) {
    const p = cur.prompt;
    if (p.type === "idle") {
      // If Synchro Fellowship GY just granted an Extra Normal Summon, execute that Normal Summon now as part of the unit!
      if (extraNsPending) {
        const nsIdx = findIn(p.summons, extraNsPending);
        if (nsIdx >= 0) {
          subTrace.push(`extraNS:${extraNsPending}`);
          extraNsPending = null;
          cur = await ocg.send({ cmd: "respond", type: "idle", action: "summon", index: nsIdx });
          continue;
        }
      }
      break;
    }
    if (p.type === "retry") {
      return { ok: false, reason: `OCGCORE RETRY during ${opt.unitId} after trace: ${subTrace.join(" | ")}`, msg: cur };
    }
    if (p.type === "chain") {
      // Only activate mandatory or our own matching on-summon triggers ONCE (never double-chain Quick Effect tag-outs!)
      const triggerIdx = (p.chains || []).findIndex(
        (c) =>
          !chainedCodes.has(c.code) &&
          (c.loc === 4 || c.loc === 16) &&
          (desiredTargets.some((t) => norm(t) === norm(c.name)) || norm(c.name) === norm(opt.card))
      );
      if (triggerIdx >= 0) {
        chainedCodes.add(p.chains[triggerIdx].code);
        subTrace.push(`chain:${p.chains[triggerIdx].name}`);
        cur = await ocg.send({ cmd: "respond", type: "int", value: triggerIdx });
      } else {
        cur = await ocg.send({ cmd: "respond", type: "int", value: p.forced ? 0 : -1 });
      }
      continue;
    }
    if (p.type === "effectyn") {
      // Say YES to our combo card's trigger / Junk Armor auto-SS, NO to unrelated optional triggers
      const wantYes =
        desiredTargets.some((t) => norm(t) === norm(p.name)) ||
        norm(p.name) === norm(opt.card) ||
        norm(p.name) === "junkarmor";
      subTrace.push(`effectyn:${p.name}=${wantYes ? "YES" : "NO"}`);
      cur = await ocg.send({ cmd: "respond", type: "int", value: wantYes ? 1 : 0 });
      continue;
    }
    if (p.type === "yesno") {
      subTrace.push(`yesno=YES`);
      cur = await ocg.send({ cmd: "respond", type: "int", value: 1 });
      continue;
    }
    if (p.type === "option") {
      // e.g. Junk Signal (0=Tribute & SS), Scrap Warrior (0=Add to Hand, 1=Send to GY)
      let optIdx = 0;
      if (unitId.includes("droll_mill") && (p.options || []).length > 1) optIdx = 1;
      subTrace.push(`option=${optIdx}`);
      cur = await ocg.send({ cmd: "respond", type: "int", value: optIdx });
      continue;
    }
    if (p.type === "select_sum") {
      const idxs = solveSelectSum(p.cards || [], p.must || [], p.targetSum, p.min, p.max, desiredInputNames);
      if (!idxs) {
        return {
          ok: false,
          reason: `SYNCHRO LEVEL MATH FAILED in real EDOPro for ${opt.unitId}: targetSum=${p.targetSum} must=${JSON.stringify((p.must || []).map((c) => c.name))} cards=${JSON.stringify((p.cards || []).map((c) => `${c.name}(${c.sumParam & 0xffff})`))}`,
          msg: cur,
        };
      }
      subTrace.push(`sum:[${idxs.map((i) => p.cards[i].name).join("+")}]`);
      cur = await ocg.send({ cmd: "respond", type: "cards", indices: idxs });
      continue;
    }
    if (p.type === "select_card" || p.type === "select_tribute") {
      const cards = p.cards || [];
      const isHandDiscard = cards.length > 0 && cards.every((c) => c.loc === 2) && (p.hint === "501" || unitId.includes("fellowship") || unitId.includes("jet_gy"));
      const chosen = [];

      if (isHandDiscard) {
        if (desiredDiscards.length === 0) {
          issues.push(`MISSING DISCARD GUIDANCE on [${opt.unitId}]: EDOPro required discarding ${p.min} card(s) from hand [${cards.map((c) => c.name).join(", ")}], but Facilitator did not specify which card to discard!`);
        }
        for (const dn of desiredDiscards) {
          const i = cards.findIndex((c, idx) => !chosen.includes(idx) && norm(c.name) === norm(dn));
          if (i >= 0 && chosen.length < p.max) chosen.push(i);
        }
      } else {
        // Match exact desired outputs first, then desired inputs (for tributes/materials)
        const pool = [...desiredOutputNames, ...desiredInputNames];
        for (const want of pool) {
          const i = cards.findIndex((c, idx) => !chosen.includes(idx) && norm(c.name) === norm(want));
          if (i >= 0 && chosen.length < p.max) chosen.push(i);
        }
      }
      // Fill up to p.min if still needed (fallback picks lowest-priority card)
      for (let i = 0; i < cards.length && chosen.length < p.min; i++) {
        if (!chosen.includes(i)) chosen.push(i);
      }
      subTrace.push(`${p.type}:[${chosen.map((i) => cards[i].name).join(",")}]`);
      cur = await ocg.send({ cmd: "respond", type: "cards", indices: chosen });
      continue;
    }
    if (p.type === "select_unselect") {
      const sel = p.selectable || [];
      // Pick matching desired targets one-by-one, then finish when done!
      let pickIdx = -1;
      const pool = [...desiredOutputNames, ...desiredInputNames];
      for (const want of pool) {
        const i = sel.findIndex((c) => norm(c.name) === norm(want) && !pickedSoFar.has(`${c.loc}:${c.seq}:${c.code}`));
        if (i >= 0) {
          pickIdx = i;
          pickedSoFar.add(`${sel[i].loc}:${sel[i].seq}:${sel[i].code}`);
          break;
        }
      }
      if (pickIdx >= 0) {
        subTrace.push(`unsel:+${sel[pickIdx].name}`);
        cur = await ocg.send({ cmd: "respond", type: "unselect", index: sel[pickIdx].index });
      } else if (p.finishable) {
        subTrace.push(`unsel:FINISH`);
        cur = await ocg.send({ cmd: "respond", type: "unselect", cancel: true });
      } else if (sel.length > 0) {
        subTrace.push(`unsel:+${sel[0].name}(fallback)`);
        cur = await ocg.send({ cmd: "respond", type: "unselect", index: sel[0].index });
      } else {
        cur = await ocg.send({ cmd: "respond", type: "unselect", cancel: true });
      }
      continue;
    }
    break;
  }

  return { ok: true, msg: cur, subTrace };
}

async function playtestHand(deckId, handNames, { waitDeepMs = 0 } = {}) {
  const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "decks", `${deckId}.json`), "utf8"));
  const mainDeck = [];
  const nameToId = new Map();
  for (const c of deck.mainDeck) {
    nameToId.set(norm(c.name), c.id);
    for (let i = 0; i < (c.count || 1); i++) mainDeck.push(c.id);
  }
  const extraDeck = [];
  for (const c of deck.extraDeck) {
    nameToId.set(norm(c.name), c.id);
    for (let i = 0; i < (c.count || 1); i++) extraDeck.push(c.id);
  }
  const handIds = handNames.map((n) => nameToId.get(norm(n)));

  console.log(`\n==================================================================`);
  console.log(`SANDBOX PLAYTEST [${deckId}] (${waitDeepMs ? `waitDeep=${waitDeepMs}ms` : "INSTANT Stage-1 click"})`);
  console.log(`HAND: ${handNames.join(" | ")}`);
  console.log(`==================================================================`);

  const ocg = new OcgClient();
  await ocg.init();
  let ocgMsg = await ocg.send({ cmd: "start", mainDeck, extraDeck, hand: handIds });
  // Advance past Draw/Standby Quick-Effect chain prompts (e.g. Emergency Teleport / Mulcharmy) into Main Phase 1 idle!
  let mpGuard = 0;
  while (ocgMsg.prompt && ocgMsg.prompt.type === "chain" && mpGuard++ < 10) {
    ocgMsg = await ocg.send({ cmd: "respond", type: "int", value: -1 });
  }

  let sess = await api("POST", "/api/session/start", { deckId, hand: handNames });
  if (waitDeepMs > 0) {
    await new Promise((r) => setTimeout(r, waitDeepMs));
    sess = await api("GET", "/api/session");
  }

  const issues = [];
  let promisedInt = sess.plan?.options?.[0]?.certainInt || 0;
  let stepNum = 0;

  while (stepNum < 16) {
    const opts = sess.plan?.options || [];
    if (opts.length === 0) break;
    const top = opts[0];
    stepNum++;

    // Check for the exact "9-INT -> 5-INT" line-drop bug!
    if (stepNum > 1 && top.certainInt < promisedInt) {
      issues.push(
        `INT-DROP BUG at Step ${stepNum}: Previous step promised ${promisedInt} INT, but Step ${stepNum} (${sess.plan.source}) only offers ${top.certainInt} INT (${top.unitId})!`
      );
    }
    promisedInt = Math.max(promisedInt, top.certainInt);

    console.log(
      `  Step ${stepNum}: [${top.visualFlow?.badge}] ${top.visualFlow?.resolvedText || top.label} -> ${top.certainInt} INT (src=${sess.plan.source})`
    );

    const execRes = await executeOptionInOcg(ocg, ocgMsg, top, issues);
    if (!execRes.ok) {
      issues.push(`STEP ${stepNum} FAILED IN REAL EDOPRO: ${execRes.reason}`);
      console.log(`    ❌ ${execRes.reason}`);
      break;
    }
    ocgMsg = execRes.msg;
    console.log(`    ✓ EDOPro OK (${execRes.subTrace.join(" | ")}) | MZONE=[${ocgMsg.board.mzone.map((c) => c.name).join(", ")}]`);

    // Commit play in Facilitator
    sess = await api("POST", "/api/session/choose", { unitId: top.unitId, commitAll: true });
    if (waitDeepMs > 0 && sess.deepStatus === "refining") {
      await new Promise((r) => setTimeout(r, Math.min(waitDeepMs, 2600)));
      sess = await api("GET", "/api/session");
    }
  }

  console.log(`\n  FINAL REAL EDOPRO BOARD:`);
  console.log(`    MZONE: [${ocgMsg.board.mzone.map((c) => c.name).join(" | ")}]`);
  console.log(`    SZONE: [${ocgMsg.board.szone.map((c) => c.name).join(" | ")}]`);
  console.log(`    HAND:  [${ocgMsg.board.hand.map((c) => c.name).join(" | ")}]`);
  console.log(`  FACILITATOR CLAIMED: ${sess.plan?.currentBoard?.intCount || 0} INT (${sess.plan?.currentBoard?.summary || ""})`);
  console.log(`  ISSUES FOUND (${issues.length}):`);
  for (const iss of issues) console.log(`    ⚠ ${iss}`);

  ocg.close();
  return issues;
}

const hands = [
  ["Ash Blossom & Joyous Spring", "Stardust Synchron", "Fydraulis Harmonia", "Synchro Emergency", "Synchro Emergency"],
  ["Assault Synchron", "Ghost Ogre & Snow Rabbit", "Mulcharmy Purulia", "Junk Meister", "Emergency Teleport"],
  ["Full-Speed Warrior", "Ghost Ogre & Snow Rabbit", "Starjunk Synchron", "Mulcharmy Fuwalos", "Duel Evolution - Assault Zone"],
];

let totalIssues = 0;
for (const h of hands) {
  const iss = await playtestHand("synchron-emergency", h, { waitDeepMs: 3200 });
  totalIssues += iss.length;
}
console.log(`\nTOTAL AUDIT ISSUES ACROSS 3 HANDS: ${totalIssues}`);
