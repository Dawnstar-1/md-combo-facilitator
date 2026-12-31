// Reusable Parallel Hand Worker Pool for ocg_live_solver_v4_5.exe (G1) & ocg_going_second_v3_3.exe (G2)
// Spawns up to `workers` independent 32-bit solver processes LAZILY, divides total `threads` cleanly across
// workers (zero CPU oversubscription), runs batches via a shared index queue, and preserves exact result order.

import { spawn } from "node:child_process";

const EMPTY_G1 = { options: [], rollouts: 0, azSamples: [] };
const EMPTY_G2 = { evScore: 0, otkRate: 0, clearRate: 0, avgMp2Int: 0, rollouts: 0, azSamples: [] };

class G1Worker {
  constructor(exePath, rootDir, threadsPerWorker, fuwalosTax) {
    this.exePath = exePath;
    this.rootDir = rootDir;
    this.threadsPerWorker = Math.max(1, Number(threadsPerWorker || 1));
    this.fuwalosTax = Number(fuwalosTax ?? 0.85);
    this.proc = null;
    this.runId = 0;
    this.buf = "";
    this.pending = null;
  }

  _spawn() {
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) return;
    this.buf = "";
    const child = spawn(this.exePath, [this.rootDir, "--daemon"], { cwd: this.rootDir, windowsHide: true });
    this.proc = child;
    child.stdout.on("data", (chunk) => {
      if (this.proc !== child) return;
      this.buf += chunk.toString("utf8");
      let nl;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        try {
          const snap = JSON.parse(line);
          if (this.pending && snap.type === "snapshot" && snap.runId === this.pending.runId && snap.done) {
            const fn = this.pending.resolve;
            clearTimeout(this.pending.timer);
            this.pending = null;
            fn(snap);
          }
        } catch {}
      }
    });
    child.stderr.on("data", () => {});
    child.on("exit", () => {
      if (this.proc !== child) return;
      this.proc = null;
      if (this.pending) {
        const fn = this.pending.resolve;
        clearTimeout(this.pending.timer);
        this.pending = null;
        fn(EMPTY_G1);
      }
    });
  }

  async solveHand(reqBase, handIds, worldHandtraps, maxMs, seed, deckSeeds, exportSamples = false, threadsOverride = 0) {
    this._spawn();
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return EMPTY_G1;
    const activeChild = this.proc;
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) {
          this.pending = null;
          this.close();
          resolve(EMPTY_G1);
        }
      }, maxMs + 12000);
      this.pending = { runId: myId, resolve, timer };
      const req = {
        ...reqBase,
        cmd: "solve",
        runId: myId,
        resetTT: true,
        hand: handIds,
        prefixResponsesBase64: [],
        committedMacroSteps: 0,
        oppHandtraps: [],
        worldHandtraps,
        maxDepth: 40,
        threads: threadsOverride > 0 ? threadsOverride : this.threadsPerWorker,
        maxMs,
        streamCheckpointsMs: [maxMs],
        fuwalosDrawTax: this.fuwalosTax,
        allowTopdeckDraws: reqBase.allowTopdeckDraws !== undefined ? Boolean(reqBase.allowTopdeckDraws) : true,
        exportAzSamples: exportSamples,
        azCPuct: 1.65,
        seed,
        deckSeeds,
      };
      try {
        activeChild.stdin.write(JSON.stringify(req) + "\n");
      } catch {
        clearTimeout(timer);
        if (this.pending?.runId === myId) this.pending = null;
        this.close();
        resolve(EMPTY_G1);
      }
    });
  }

  close() {
    const old = this.proc;
    this.proc = null;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      const fn = this.pending.resolve;
      this.pending = null;
      fn(EMPTY_G1);
    }
    if (old) {
      try { old.stdin.write(JSON.stringify({ cmd: "stop" }) + "\n"); } catch {}
      try { old.kill(); } catch {}
    }
  }
}

class G2Worker {
  constructor(exePath, rootDir, threadsPerWorker) {
    this.exePath = exePath;
    this.rootDir = rootDir;
    this.threadsPerWorker = Math.max(1, Number(threadsPerWorker || 1));
    this.proc = null;
    this.runId = 0;
    this.buf = "";
    this.pending = null;
    this.readyP = null;
  }

  _spawn() {
    if (this.proc && !this.proc.killed && this.proc.stdin && !this.proc.stdin.destroyed) return;
    this.buf = "";
    let rr;
    const child = spawn(this.exePath, [this.rootDir, "--daemon"], { cwd: this.rootDir, windowsHide: true });
    this.proc = child;
    this.readyP = new Promise((r) => { rr = r; });
    child.stdout.on("data", (chunk) => {
      if (this.proc !== child) return;
      this.buf += chunk.toString("utf8");
      let nl;
      while ((nl = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        try {
          const o = JSON.parse(line);
          if (o.type === "ready" && rr) { rr(); rr = null; }
          else if (this.pending && o.type === "g2_snapshot" && o.done) {
            const fn = this.pending.resolve;
            clearTimeout(this.pending.timer);
            this.pending = null;
            fn(o);
          }
        } catch {}
      }
    });
    child.stderr.on("data", () => {});
    child.on("exit", () => {
      if (this.proc !== child) return;
      this.proc = null;
      if (rr) { rr(); rr = null; }
      if (this.pending) {
        const fn = this.pending.resolve;
        clearTimeout(this.pending.timer);
        this.pending = null;
        fn(EMPTY_G2);
      }
    });
  }

  async solve(reqBase, handIds, scenario, maxMs, deckSeeds, exportSamples = false, seed = 0, threadsOverride = 0) {
    this._spawn();
    await this.readyP;
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return EMPTY_G2;
    const activeChild = this.proc;
    return new Promise((resolve) => {
      this.runId++;
      const myId = this.runId;
      const timer = setTimeout(() => {
        if (this.pending && this.pending.runId === myId) {
          this.pending = null;
          this.close();
          resolve(EMPTY_G2);
        }
      }, maxMs + 15000);
      this.pending = { runId: myId, resolve, timer };
      const req = {
        ...reqBase,
        runId: myId,
        hand: handIds,
        worldOppBoards: scenario.worldOppBoards,
        oppProfiles: scenario.oppProfiles,
        deckSeeds,
        maxMs,
        threads: threadsOverride > 0 ? threadsOverride : this.threadsPerWorker,
        azCPuct: 1.65,
        exportAzSamples: exportSamples,
        ...(seed ? { seed } : {}),
      };
      try {
        activeChild.stdin.write(JSON.stringify(req) + "\n");
      } catch {
        clearTimeout(timer);
        if (this.pending?.runId === myId) this.pending = null;
        this.close();
        resolve(EMPTY_G2);
      }
    });
  }

  close() {
    const old = this.proc;
    this.proc = null;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      const fn = this.pending.resolve;
      this.pending = null;
      fn(EMPTY_G2);
    }
    if (old) {
      try { old.stdin.write(JSON.stringify({ cmd: "quit" }) + "\n"); } catch {}
      try { old.kill(); } catch {}
    }
  }
}

export class G1WorkerPool {
  constructor(opts = {}) {
    this.exePath = opts.exePath;
    this.rootDir = opts.rootDir;
    this.totalThreads = Math.max(1, Number(opts.threads || 4));
    this.workers = Math.max(1, Math.min(6, Number(opts.workers || Math.min(6, this.totalThreads))));
    this.threadsPerWorker = Math.max(1, Math.floor(this.totalThreads / this.workers));
    this.fuwalosTax = Number(opts.fuwalosTax ?? 0.85);
    this._pool = [];
  }

  _ensureWorker(idx) {
    while (this._pool.length <= idx) {
      this._pool.push(new G1Worker(this.exePath, this.rootDir, this.threadsPerWorker, this.fuwalosTax));
    }
    return this._pool[idx];
  }

  async solveHand(reqBase, handIds, worldHandtraps, maxMs, seed, deckSeeds, exportSamples = false) {
    const w = this._ensureWorker(0);
    return w.solveHand(reqBase, handIds, worldHandtraps, maxMs, seed, deckSeeds, exportSamples, this.totalThreads);
  }

  async solveBatch(tasks) {
    if (!Array.isArray(tasks) || tasks.length === 0) return [];
    const results = new Array(tasks.length);
    const activeCount = Math.min(this.workers, tasks.length);
    let nextIdx = 0;
    const runners = [];
    for (let wi = 0; wi < activeCount; wi++) {
      const worker = this._ensureWorker(wi);
      runners.push((async () => {
        while (true) {
          const i = nextIdx++;
          if (i >= tasks.length) break;
          const t = tasks[i];
          results[i] = await worker.solveHand(
            t.reqBase, t.handIds, t.worldHandtraps, t.maxMs, t.seed, t.deckSeeds, Boolean(t.exportSamples)
          );
        }
      })());
    }
    await Promise.all(runners);
    return results;
  }

  close() {
    for (const w of this._pool) w.close();
    this._pool = [];
  }
}

export class G2WorkerPool {
  constructor(opts = {}) {
    this.exePath = opts.exePath;
    this.rootDir = opts.rootDir;
    this.totalThreads = Math.max(1, Number(opts.threads || 4));
    this.workers = Math.max(1, Math.min(6, Number(opts.workers || Math.min(6, this.totalThreads))));
    this.threadsPerWorker = Math.max(1, Math.floor(this.totalThreads / this.workers));
    this._pool = [];
  }

  _ensureWorker(idx) {
    while (this._pool.length <= idx) {
      this._pool.push(new G2Worker(this.exePath, this.rootDir, this.threadsPerWorker));
    }
    return this._pool[idx];
  }

  async solve(reqBase, handIds, scenario, maxMs, deckSeeds, exportSamples = false, seed = 0) {
    const w = this._ensureWorker(0);
    return w.solve(reqBase, handIds, scenario, maxMs, deckSeeds, exportSamples, seed, this.totalThreads);
  }

  async solveBatch(tasks) {
    if (!Array.isArray(tasks) || tasks.length === 0) return [];
    const results = new Array(tasks.length);
    const activeCount = Math.min(this.workers, tasks.length);
    let nextIdx = 0;
    const runners = [];
    for (let wi = 0; wi < activeCount; wi++) {
      const worker = this._ensureWorker(wi);
      runners.push((async () => {
        while (true) {
          const i = nextIdx++;
          if (i >= tasks.length) break;
          const t = tasks[i];
          results[i] = await worker.solve(
            t.reqBase, t.handIds, t.scenario, t.maxMs, t.deckSeeds, Boolean(t.exportSamples), t.seed || 0
          );
        }
      })());
    }
    await Promise.all(runners);
    return results;
  }

  close() {
    for (const w of this._pool) w.close();
    this._pool = [];
  }
}
