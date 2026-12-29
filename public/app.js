const API = "";

const appState = {
  activeDeck: null,
  activeComboSet: null,
  decks: [],
  comboSets: [],
  hand: [], // [{ name, confidence, alternatives }]
  usedHopt: [],
  evaluation: null,
};

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getCardMeta(name) {
  if (!appState.activeDeck) return null;
  const all = [...(appState.activeDeck.mainDeck || []), ...(appState.activeDeck.extraDeck || [])];
  return all.find((c) => c.name.toLowerCase() === String(name).toLowerCase()) || null;
}

function getArtUrl(name) {
  const meta = getCardMeta(name);
  if (meta?.artFile) return `/art/${encodeURIComponent(meta.artFile)}`;
  if (meta?.id) return `/art/${meta.id}.jpg`;
  return "";
}

async function apiJson(url, opts = {}) {
  const res = await fetch(API + url, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function loadInitialState() {
  const data = await apiJson("/api/state");
  appState.activeDeck = data.activeDeck;
  appState.activeComboSet = data.activeComboSet;
  appState.decks = data.decks || [];
  appState.comboSets = data.comboSets || [];
  appState.usedHopt = data.usedHopt || [];

  renderTopbarSelectors();
  renderHandDeckPicker();
  renderDeckCards();
  renderAllCombosList();
  updateExportLinks();

  if (data.lastScanResult?.scan?.cards?.length) {
    appState.hand = data.lastScanResult.scan.cards.map((c) => ({
      name: c.name,
      confidence: c.confidence,
      alternatives: c.alternatives || [],
    }));
    renderHand();
    await evaluateCurrentHand();
  } else {
    // Load our Solo Mode demo hand by default so the user sees the branch tree immediately!
    setHandNames([
      "Dracotail Lukias",
      "Dracotail Faimena",
      "Droll & Lock Bird",
      "Mulcharmy Fuwalos",
      "Bystial Magnamhut",
    ]);
  }
}

function renderTopbarSelectors() {
  const deckSel = document.getElementById("activeDeckSelect");
  deckSel.innerHTML = appState.decks
    .map(
      (d) =>
        `<option value="${esc(d.id)}" ${d.id === appState.activeDeck?.id ? "selected" : ""}>${esc(d.name)} (${d.mainCount}/${d.extraCount})</option>`
    )
    .join("");

  const comboSel = document.getElementById("activeComboSelect");
  comboSel.innerHTML = appState.comboSets
    .map(
      (cs) =>
        `<option value="${esc(cs.id)}" ${cs.id === appState.activeComboSet?.deckId ? "selected" : ""}>${esc(cs.archetype)} (${cs.count} lines)</option>`
    )
    .join("");
}

function setHandNames(names) {
  appState.hand = names.map((name) => ({ name, confidence: null, alternatives: [] }));
  renderHand();
  evaluateCurrentHand();
}

function renderHand() {
  const row = document.getElementById("handCardsRow");
  const badge = document.getElementById("handCountBadge");
  badge.textContent = `${appState.hand.length} ${appState.hand.length === 1 ? "card" : "cards"}`;

  if (appState.hand.length === 0) {
    row.innerHTML = `<span class="muted">No cards in hand yet. Click <strong>Scan Live Hand</strong>, pick a preset, or click cards in the Manual Hand Picker below.</span>`;
    return;
  }

  const mainNames = (appState.activeDeck?.mainDeck || []).map((c) => c.name);

  row.innerHTML = appState.hand
    .map((item, idx) => {
      const art = getArtUrl(item.name);
      const confBadge =
        item.confidence !== null && item.confidence !== undefined
          ? `<span class="pill ${item.confidence >= 0.8 ? "green" : "amber"}">${Math.round(item.confidence * 100)}%</span>`
          : `<span class="pill">Manual</span>`;

      // Put top alternatives first in 1-click swap dropdown
      const altNames = (item.alternatives || []).map((a) => a.name);
      const ordered = [...new Set([item.name, ...altNames, ...mainNames])];
      const optionsHtml = ordered
        .map((n) => `<option value="${esc(n)}" ${n === item.name ? "selected" : ""}>${esc(n)}</option>`)
        .join("");

      return `
        <div class="hand-card-tile">
          <button class="remove-x" data-idx="${idx}" title="Remove">×</button>
          ${art ? `<img src="${art}" alt="${esc(item.name)}" />` : `<div style="height:96px;background:#0c1220;border-radius:6px"></div>`}
          <div class="card-name">${esc(item.name)}</div>
          <div class="card-meta"><span>Slot ${idx + 1}</span>${confBadge}</div>
          <select class="swap-select" data-idx="${idx}" title="1-click fix card">${optionsHtml}</select>
        </div>
      `;
    })
    .join("");

  row.querySelectorAll(".remove-x").forEach((btn) => {
    btn.addEventListener("click", () => {
      appState.hand.splice(Number(btn.dataset.idx), 1);
      renderHand();
      evaluateCurrentHand();
    });
  });

  row.querySelectorAll(".swap-select").forEach((sel) => {
    sel.addEventListener("change", () => {
      const i = Number(sel.dataset.idx);
      appState.hand[i] = { name: sel.value, confidence: null, alternatives: [] };
      renderHand();
      evaluateCurrentHand();
    });
  });
}

function renderHandDeckPicker() {
  const q = (document.getElementById("handPickerSearch").value || "").toLowerCase().trim();
  const grid = document.getElementById("handDeckPicker");
  const list = (appState.activeDeck?.mainDeck || []).filter((c) => !q || c.name.toLowerCase().includes(q));

  grid.innerHTML = list
    .map(
      (c) => `
      <button class="mini-card" data-name="${esc(c.name)}">
        ${c.artFile ? `<img src="/art/${encodeURIComponent(c.artFile)}" alt="" />` : ""}
        <span><strong>${esc(c.name)}</strong><br/><small class="muted">${esc(c.cardType)} ×${c.count}</small></span>
      </button>
    `
    )
    .join("");

  grid.querySelectorAll(".mini-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      appState.hand.push({ name: btn.dataset.name, confidence: null, alternatives: [] });
      renderHand();
      evaluateCurrentHand();
    });
  });
}

async function evaluateCurrentHand() {
  const options = {
    handtrapFilter: document.getElementById("filterHandtrap").value,
    minInterruptions: Number(document.getElementById("filterMinInt").value || 0),
    cardFilter: document.getElementById("filterCard").value.trim(),
    includeUnplayable: document.getElementById("filterIncludeUnplayable").checked,
  };

  const evalRes = await apiJson("/api/evaluate", {
    method: "POST",
    body: JSON.stringify({
      hand: appState.hand.map((h) => h.name),
      deckId: appState.activeDeck?.id,
      comboId: appState.activeComboSet?.deckId,
      options,
    }),
  });
  appState.evaluation = evalRes;
  renderEvaluation(evalRes);
}

function renderHoptBar(ev) {
  const row = document.getElementById("hoptChipsRow");
  const badge = document.getElementById("hoptCountBadge");
  const usedSet = new Set(ev.usedHopt || appState.usedHopt || []);
  appState.usedHopt = [...usedSet];
  badge.textContent = `${usedSet.size} used`;

  const cat = ev.hoptCatalog || [];
  row.innerHTML = cat
    .map((item) => {
      const isUsed = usedSet.has(item.id);
      return `
        <button class="pill hopt-chip ${isUsed ? "used" : ""}" data-hopt="${esc(item.id)}">
          ${item.artFile ? `<img src="/art/${encodeURIComponent(item.artFile)}" style="width:16px;height:16px;border-radius:3px;object-fit:cover" />` : ""}
          ${isUsed ? "✕" : "○"} ${esc(item.label)}
        </button>
      `;
    })
    .join("");

  row.querySelectorAll(".hopt-chip").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const r = await apiJson("/api/hopt", { method: "POST", body: JSON.stringify({ toggle: btn.dataset.hopt }) });
      appState.usedHopt = r.usedHopt || [];
      await evaluateCurrentHand();
    });
  });
}

function renderFanHtml(cardArts, intCount) {
  const cards = (cardArts || []).slice(0, 3);
  return `
    <div class="fan-stack">
      ${cards
        .map(
          (c, i) => `
          <div class="fan-card pos-${i}" title="${esc(c.name)}">
            ${c.artFile ? `<img src="/art/${encodeURIComponent(c.artFile)}" alt="${esc(c.name)}" />` : ""}
          </div>
        `
        )
        .join("")}
      <span class="fan-badge">${intCount} INT</span>
    </div>
  `;
}

function renderHtIconsHtml(safeList, weakList) {
  const safeHtml = (safeList || [])
    .map(
      (h) => `
      <span class="ht-icon-pill safe" title="Plays around ${esc(h.name)}">
        ${h.artFile ? `<img src="/art/${encodeURIComponent(h.artFile)}" alt="" />` : ""}✓ ${esc(h.short)}
      </span>
    `
    )
    .join("");
  const weakHtml = (weakList || [])
    .map(
      (h) => `
      <span class="ht-icon-pill weak" title="Weak to ${esc(h.name)}">
        ${h.artFile ? `<img src="/art/${encodeURIComponent(h.artFile)}" alt="" />` : ""}✕ ${esc(h.short)}
      </span>
    `
    )
    .join("");
  return safeHtml + weakHtml;
}

function renderEvaluation(ev) {
  renderHoptBar(ev);
  const kpi = document.getElementById("evalSummary");
  const bonusHt = ev.handtrapsInHand?.length || 0;
  kpi.innerHTML = `
    <div class="kpi">
      <div class="kpi-label">Legal Combo Lines</div>
      <div class="kpi-val">${ev.playableMatches} <span style="font-size:13px;color:var(--muted)">legal</span></div>
      <div class="kpi-sub">${ev.blockedByHopt ? `${ev.blockedByHopt} blocked by used OPT • ` : ""}${ev.trees.length} starting plays</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Max Board Interruptions</div>
      <div class="kpi-val" style="color:var(--green)">${ev.bestInterruptions}</div>
      <div class="kpi-sub">From combo endboard alone</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Handtraps Held in Hand</div>
      <div class="kpi-val" style="color:var(--amber)">+${bonusHt}</div>
      <div class="kpi-sub">${bonusHt > 0 ? esc(ev.handtrapsInHand.join(", ")) : "None in current hand"}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Total Effective Disruptions</div>
      <div class="kpi-val" style="color:#a5b4fc">${ev.bestInterruptions + bonusHt}</div>
      <div class="kpi-sub">Endboard + live handtraps</div>
    </div>
  `;

  const container = document.getElementById("treesContainer");
  if (!ev.trees || ev.trees.length === 0) {
    container.innerHTML = `
      <div class="card-surface">
        <h3>No matching combos for this hand with current filters</h3>
        <p class="muted">Try clearing the handtrap/interruption filters, enabling "Show combos requiring missing deck cards", or adding another card to your hand.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = ev.trees
    .map((group) => {
      if (group.type === "single") {
        const c = group.combo;
        return `
          <div class="tree-card">
            <div class="tree-header">
              <div>
                <h3>${esc(c.name)}</h3>
                <div class="pills-row" style="margin-top:6px">
                  ${(c.matchedStarters || []).map((s) => `<span class="pill">${esc(s.card)}</span>`).join("")}
                  ${c.playable ? `<span class="pill green">Playable in your deck</span>` : `<span class="pill amber">Missing: ${esc((c.missingCards || []).join(", "))}</span>`}
                </div>
              </div>
              <div class="int-badge">${c.interruptions?.count ?? 0} Interruptions</div>
            </div>
            <div class="branches-grid" style="grid-template-columns:1fr">
              ${renderBranchCard(c, c.steps || [], 1)}
            </div>
          </div>
        `;
      }

      // Multi-branch shared-prefix group!
      const sharedHtml = group.sharedSteps
        .map((st, idx) => `<li><strong>Step ${idx + 1}:</strong> ${esc(st)}</li>`)
        .join("");

      const matrixHtml =
        group.handtrapMatrix && group.handtrapMatrix.length > 0
          ? `
          <div class="ht-matrix-wrap">
            <div class="shared-steps-title" style="margin-bottom:6px">Handtrap &amp; Interruption Branch Comparison</div>
            <table class="ht-matrix">
              <thead>
                <tr>
                  <th>Metric / Handtrap</th>
                  ${group.branches
                    .map(
                      (b) =>
                        `<th>${esc(b.branchLabel)} <span class="pill green">${b.interruptions?.count ?? 0} INT</span></th>`
                    )
                    .join("")}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>Board Interruptions</strong></td>
                  ${group.branches
                    .map((b) => `<td><strong>${b.interruptions?.count ?? 0}</strong> — <span class="muted">${esc(b.interruptions?.summary || "")}</span></td>`)
                    .join("")}
                </tr>
                ${group.handtrapMatrix
                  .map(
                    (row) => `
                    <tr>
                      <td>${esc(row.handtrap)}</td>
                      ${row.perBranch
                        .map((cell) => {
                          if (cell.status === "safe") return `<td class="ht-safe">✓ Plays around${cell.note !== row.handtrap ? ` <small>(${esc(cell.note)})</small>` : ""}</td>`;
                          if (cell.status === "weak") return `<td class="ht-weak">✕ Weak to${cell.note !== row.handtrap ? ` <small>(${esc(cell.note)})</small>` : ""}</td>`;
                          return `<td class="ht-neutral">—</td>`;
                        })
                        .join("")}
                    </tr>
                  `
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        `
          : "";

      return `
        <div class="tree-card">
          <div class="tree-header">
            <div>
              <h3>${esc(group.title)}</h3>
              <p class="muted">Identical opening plays collapsed once — compare branches below by handtrap safety &amp; interruptions.</p>
            </div>
            <div class="int-badge">Up to ${group.maxInterruptions} Interruptions</div>
          </div>

          <div class="shared-steps-box">
            <div class="shared-steps-title">Shared Initial Plays (Do These First)</div>
            <ol class="step-list">${sharedHtml}</ol>
          </div>

          <div class="branch-divider">⑂ Branch Point at Step ${group.branchPointStepNumber} — Choose Your Line</div>
          ${matrixHtml}

          <div class="branches-grid">
            ${group.branches.map((b) => renderBranchCard(b, b.remainingSteps || [], group.branchPointStepNumber)).join("")}
          </div>
        </div>
      `;
    })
    .join("");
}

function renderBranchCard(b, steps, startStepNum) {
  const htIcons = renderHtIconsHtml(b.playsAroundIcons, b.weakToIcons);
  const intItems = (b.interruptions?.items || [])
    .map((it) => `<li><strong>${esc(it.source)}</strong> (${esc(it.type)}): ${esc(it.detail)}</li>`)
    .join("");
  const hoptBanner = b.hoptBlocked
    ? `<div class="pill red">⚠ BLOCKED — OPT already used: ${esc((b.hoptConflicts || []).map((x) => x.label).join(", "))}</div>`
    : "";

  return `
    <div class="branch-col ${b.playable ? "" : "unplayable"} ${b.hoptBlocked ? "hopt-blocked" : ""}">
      <div class="branch-col-head">
        <div>
          <h4>${esc(b.branchLabel || b.name)}</h4>
          ${b.branchTrigger ? `<p class="muted" style="color:#a5b4fc;margin-top:2px">${esc(b.branchTrigger)}</p>` : ""}
          <div class="pills-row" style="margin-top:5px">
            ${(b.matchedStarters || []).map((s) => `<span class="pill purple">${esc(s.card)}</span>`).join("")}
            ${b.playable ? "" : `<span class="pill amber">Missing: ${esc((b.missingCards || []).join(", "))}</span>`}
          </div>
        </div>
        ${renderFanHtml(b.interruptionCardArt, b.interruptions?.count ?? 0)}
      </div>

      ${hoptBanner}
      <div class="pills-row">${htIcons}</div>
      ${b.handtraps?.notes ? `<p class="muted">${esc(b.handtraps.notes)}</p>` : ""}

      <div class="int-breakdown">
        <strong>Interruptions (${b.interruptions?.count ?? 0}):</strong>
        <ul>${intItems}</ul>
      </div>

      <div>
        <div class="shared-steps-title" style="margin-bottom:5px">Line Steps</div>
        <ol class="step-list" start="${startStepNum}">
          ${steps.map((st) => `<li>${esc(st)}</li>`).join("")}
        </ol>
      </div>

      <div class="endboard-row"><strong>Endboard:</strong> ${esc((b.endboard || []).join(" • "))}</div>
    </div>
  `;
}

// ── Tab 2: Deck Transfer & Cards ──
function updateExportLinks() {
  const id = encodeURIComponent(appState.activeDeck?.id || "");
  document.getElementById("exportJsonLink").href = `/api/export-deck?deckId=${id}&format=json`;
  document.getElementById("exportCsvLink").href = `/api/export-deck?deckId=${id}&format=csv`;
  document.getElementById("exportYdkLink").href = `/api/export-deck?deckId=${id}&format=ydk`;
}

function renderDeckCards() {
  const deck = appState.activeDeck;
  if (!deck) return;
  const q = (document.getElementById("deckCardFilter").value || "").toLowerCase().trim();
  const mainTotal = (deck.mainDeck || []).reduce((s, c) => s + (c.count || 1), 0);
  const extraTotal = (deck.extraDeck || []).reduce((s, c) => s + (c.count || 1), 0);
  document.getElementById("deckTotalBadge").textContent = `${mainTotal} Main / ${extraTotal} Extra`;

  const matchCard = (c) => {
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      String(c.cardType || "").toLowerCase().includes(q) ||
      (c.tags || []).some((t) => t.toLowerCase().includes(q)) ||
      String(c.archetype || "").toLowerCase().includes(q)
    );
  };

  const renderGrid = (elId, list) => {
    document.getElementById(elId).innerHTML = (list || [])
      .filter(matchCard)
      .map(
        (c) => `
        <div class="deck-card-item">
          ${c.artFile ? `<img src="/art/${encodeURIComponent(c.artFile)}" alt="" />` : `<div style="width:46px;height:46px;background:#0c1220;border-radius:6px"></div>`}
          <div>
            <div class="dc-name">${c.count}× ${esc(c.name)}</div>
            <div class="dc-sub">${esc(c.cardType || "")}${c.level ? ` • Lv${c.level}` : ""}${c.id ? ` • #${c.id}` : ""}</div>
          </div>
        </div>
      `
      )
      .join("");
  };

  renderGrid("deckMainGrid", deck.mainDeck);
  renderGrid("deckExtraGrid", deck.extraDeck);
}

// ── Tab 3: Combo Spreadsheet List ──
function renderAllCombosList() {
  const q = (document.getElementById("comboSearchInput").value || "").toLowerCase().trim();
  const listEl = document.getElementById("allCombosTable");
  const combos = appState.activeComboSet?.combos || [];
  const deckNames = new Set(
    [...(appState.activeDeck?.mainDeck || []), ...(appState.activeDeck?.extraDeck || [])].map((c) => c.name.toLowerCase())
  );

  const filtered = combos.filter((c) => {
    if (!q) return true;
    return JSON.stringify(c).toLowerCase().includes(q);
  });

  listEl.innerHTML = filtered
    .map((c) => {
      const missing = (c.requiredCards || []).filter((r) => !deckNames.has(r.toLowerCase()));
      return `
        <div class="combo-row">
          <div class="combo-row-head">
            <div>
              <strong>${esc(c.name)}</strong>
              <span class="muted"> by ${esc(c.author || "Community")}</span>
              <div class="pills-row" style="margin-top:5px">
                ${(c.starterSlots || []).map((s) => `<span class="pill">${esc(s.label)}</span>`).join("")}
                ${missing.length === 0 ? `<span class="pill green">Playable</span>` : `<span class="pill amber">Missing: ${esc(missing.join(", "))}</span>`}
                ${(c.handtraps?.playsAround || []).map((h) => `<span class="pill green">✓ ${esc(h)}</span>`).join("")}
              </div>
            </div>
            <span class="int-badge">${c.interruptions?.count ?? 0} INT</span>
          </div>
          <ol class="step-list" style="margin-top:10px">
            ${(c.steps || []).map((st) => `<li>${esc(st)}</li>`).join("")}
          </ol>
        </div>
      `;
    })
    .join("");
}

// ── Wire Events ──
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

document.getElementById("btnScanLive").addEventListener("click", async () => {
  const status = document.getElementById("scanStatusText");
  status.textContent = "Scanning live Master Duel screen...";
  try {
    const res = await apiJson("/api/scan-hand", {
      method: "POST",
      body: JSON.stringify({
        deckId: appState.activeDeck?.id,
        comboId: appState.activeComboSet?.deckId,
      }),
    });
    appState.hand = (res.scan.cards || []).map((c) => ({
      name: c.name,
      confidence: c.confidence,
      alternatives: c.alternatives || [],
    }));
    status.textContent = `Scanned ${appState.hand.length} cards in ${res.scan.elapsedMs} ms (offline art match).`;
    renderHand();
    await evaluateCurrentHand();
  } catch (err) {
    status.textContent = `Scan failed: ${err.message}`;
  }
});

document.getElementById("handScreenshotInput").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const status = document.getElementById("scanStatusText");
  status.textContent = "Scanning uploaded screenshot...";
  const b64 = await new Promise((resolve) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.readAsDataURL(file);
  });
  try {
    const res = await apiJson("/api/scan-hand", {
      method: "POST",
      body: JSON.stringify({
        imageBase64: b64,
        deckId: appState.activeDeck?.id,
        comboId: appState.activeComboSet?.deckId,
      }),
    });
    appState.hand = (res.scan.cards || []).map((c) => ({
      name: c.name,
      confidence: c.confidence,
      alternatives: c.alternatives || [],
    }));
    status.textContent = `Detected ${appState.hand.length} cards from screenshot in ${res.scan.elapsedMs} ms.`;
    renderHand();
    await evaluateCurrentHand();
  } catch (err) {
    status.textContent = `Upload scan failed: ${err.message}`;
  }
});

document.getElementById("btnClearHand").addEventListener("click", () => setHandNames([]));
document.getElementById("btnResetHopt").addEventListener("click", async () => {
  await apiJson("/api/hopt", { method: "POST", body: JSON.stringify({ reset: true }) });
  appState.usedHopt = [];
  await evaluateCurrentHand();
});
document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => setHandNames(btn.dataset.hand.split("|")));
});

["filterHandtrap", "filterMinInt", "filterCard", "filterIncludeUnplayable"].forEach((id) => {
  document.getElementById(id).addEventListener("input", evaluateCurrentHand);
  document.getElementById(id).addEventListener("change", evaluateCurrentHand);
});

document.getElementById("handPickerSearch").addEventListener("input", renderHandDeckPicker);
document.getElementById("deckCardFilter").addEventListener("input", renderDeckCards);
document.getElementById("comboSearchInput").addEventListener("input", renderAllCombosList);

document.getElementById("activeDeckSelect").addEventListener("change", async (e) => {
  await apiJson("/api/active", { method: "POST", body: JSON.stringify({ activeDeckId: e.target.value }) });
  await loadInitialState();
});
document.getElementById("activeComboSelect").addEventListener("change", async (e) => {
  await apiJson("/api/active", { method: "POST", body: JSON.stringify({ activeComboId: e.target.value }) });
  await loadInitialState();
});

document.getElementById("btnImportDeck").addEventListener("click", async () => {
  const status = document.getElementById("importDeckStatus");
  status.className = "status-box";
  status.textContent = "Importing deck and resolving card names + cropped artwork via YGOProDeck...";
  try {
    const res = await apiJson("/api/import-deck", {
      method: "POST",
      body: JSON.stringify({
        deckName: document.getElementById("importDeckName").value.trim() || "Imported Deck",
        format: document.getElementById("importFormat").value,
        input: document.getElementById("importDeckInput").value,
      }),
    });
    status.textContent = `Imported "${res.deck.name}" (${res.detectedFormat}): ${res.deck.mainDeck.length} unique Main, ${res.deck.extraDeck.length} unique Extra. Art downloaded: ${res.artSync.downloaded}, cached: ${res.artSync.cached}.`;
    await loadInitialState();
  } catch (err) {
    status.className = "status-box error";
    status.textContent = `Import error: ${err.message}`;
  }
});

document.getElementById("deckScreenshotInput").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const status = document.getElementById("importDeckStatus");
  status.className = "status-box";
  status.textContent = "Scanning Master Duel Deck Editor screenshot against cached card art...";
  const b64 = await new Promise((resolve) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.readAsDataURL(file);
  });
  try {
    const res = await apiJson("/api/import-deck-screenshot", {
      method: "POST",
      body: JSON.stringify({
        imageBase64: b64,
        deckName: document.getElementById("importDeckName").value.trim() || "Screenshot Deck",
      }),
    });
    status.textContent = `Parsed screenshot in ${res.scan.elapsedMs} ms: ${res.scan.mainCards.length} Main slots & ${res.scan.extraCards.length} Extra slots matched!`;
    await loadInitialState();
  } catch (err) {
    status.className = "status-box error";
    status.textContent = `Screenshot import error: ${err.message}`;
  }
});

document.getElementById("btnCopyYdke").addEventListener("click", async () => {
  const res = await fetch(`/api/export-deck?deckId=${encodeURIComponent(appState.activeDeck?.id || "")}&format=ydke`);
  const txt = await res.text();
  await navigator.clipboard.writeText(txt);
  document.getElementById("exportStatus").textContent = "Copied ydke:// deck string to clipboard!";
});

document.getElementById("btnSyncArt").addEventListener("click", async () => {
  const st = document.getElementById("exportStatus");
  st.textContent = "Syncing cropped artwork from YGOProDeck...";
  const res = await apiJson("/api/sync-art", { method: "POST", body: JSON.stringify({ deckId: appState.activeDeck?.id }) });
  st.textContent = `Art sync complete: ${res.artSync.downloaded} downloaded, ${res.artSync.cached} already cached.`;
  await loadInitialState();
});

document.getElementById("btnToggleAddCombo").addEventListener("click", () => {
  document.getElementById("addComboDrawer").classList.toggle("hidden");
});
document.getElementById("btnCancelCombo").addEventListener("click", () => {
  document.getElementById("addComboDrawer").classList.add("hidden");
});
document.getElementById("btnSaveCombo").addEventListener("click", async () => {
  const name = document.getElementById("newComboName").value.trim();
  const branchLabel = document.getElementById("newComboBranch").value.trim() || name;
  const intCount = Number(document.getElementById("newComboIntCount").value || 0);
  const startersRaw = document.getElementById("newComboStarters").value.split("+").map((s) => s.trim()).filter(Boolean);
  const playsAround = document.getElementById("newComboPlaysAround").value.split(",").map((s) => s.trim()).filter(Boolean);
  const weakTo = document.getElementById("newComboWeakTo").value.split(",").map((s) => s.trim()).filter(Boolean);
  const steps = document.getElementById("newComboSteps").value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!name || steps.length === 0) return alert("Please enter a combo name and at least 1 step.");

  const starterSlots = startersRaw.map((token) => {
    if (/^ANY_/i.test(token)) return { label: token, tag: token.toUpperCase() };
    const anyOf = token.split("/").map((x) => x.trim()).filter(Boolean);
    return { label: token, anyOf };
  });

  const combo = {
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, "_") + "_" + Date.now().toString().slice(-4),
    name,
    branchLabel,
    author: "Custom",
    tier: "A",
    starterSlots,
    requiredCards: [],
    interruptions: { count: intCount, summary: `${intCount} interruptions`, items: [] },
    handtraps: { playsAround, weakTo, notes: "" },
    endboard: [],
    steps,
  };

  await apiJson("/api/combos", {
    method: "POST",
    body: JSON.stringify({ comboSetId: appState.activeComboSet?.deckId, combo }),
  });
  document.getElementById("addComboDrawer").classList.add("hidden");
  await loadInitialState();
});

loadInitialState();


function renderVisualFlowHtml(vf) {
  if (!vf) return "";
  const nodeHtml = (it, isOut) => `
    <span class="vf-card ${isOut ? "out" : ""}" title="${esc(it.name)}${it.zone ? ` (${esc(it.zone)})` : ""}">
      ${it.artFile ? `<img src="/art/${encodeURIComponent(it.artFile)}" alt="${esc(it.short)}" />` : `<span class="vf-short">${esc(it.short)}</span>`}
      ${it.zone ? `<span class="vf-zone">${esc(it.zone)}</span>` : ""}
    </span>
  `;
  const ins = (vf.inputs || []).map((x) => nodeHtml(x, false)).join(`<span class="vf-plus">+</span>`);
  const outs = (vf.outputs || []).map((x) => nodeHtml(x, true)).join("");
  const extra = vf.extraTag ? `<span class="pill green">${esc(vf.extraTag)}</span>` : "";
  return `<div class="vf-eq">${ins}<span class="vf-badge">${esc(vf.badge)} ➜</span>${outs}${extra}</div>`;
}

function renderLegalHtChipsHtml(list, unitId, targetLastStep = false) {
  if (!list || list.length === 0) return "";
  return list
    .map(
      (h) => `
      <button class="ht-icon-pill weak live-step-ht-btn" style="cursor:pointer;opacity:1;padding:4px 8px"
        data-ht="${esc(h.id)}" data-unit="${esc(unitId || "")}" data-last="${targetLastStep ? "1" : "0"}"
        title="${esc(h.label || h.short)}${h.survivingInt != null ? ` → ${h.survivingInt} INT` : ""}">
        <span class="ht-overlap">
          ${h.artFile ? `<img src="/art/${encodeURIComponent(h.artFile)}" alt="" />` : ""}
          ${h.secondaryArtFile ? `<img class="sec" src="/art/${encodeURIComponent(h.secondaryArtFile)}" alt="" />` : ""}
        </span>
        ${h.key && !targetLastStep ? `[${esc(h.key)}] ` : ""}${esc(h.short)}${h.survivingInt != null ? ` → ${h.survivingInt}` : ""}
      </button>
    `
    )
    .join("");
}

// ── Live 1-Step Tactical Planner Tab ──
async function refreshLiveSession(dataOverride = null) {
  const s = dataOverride || (await apiJson("/api/session"));
  const st = s.state;
  const plan = s.plan;

  document.getElementById("liveNoteText").textContent = s.lastNote || "";
  document.getElementById("liveStatePills").innerHTML = `
    <span class="pill ${plan.source === "atlas" ? "green" : "amber"}">${plan.source === "atlas" ? `⚡ Atlas O(1) • ${plan.lookupMs}ms` : `Live Solver • ${plan.lookupMs}ms`}</span>
    <span class="pill ${st.normalSummonUsed ? "red" : "green"}">NS: ${st.normalSummonUsed ? "Used" : "Available"}</span>
    <span class="pill ${st.summonCount >= 5 ? "red" : st.summonCount === 4 ? "amber" : ""}">SS: ${st.summonCount}${st.summonCount >= 5 ? " (Nib!)" : ""}</span>
    ${st.fusionLocked ? `<span class="pill purple">Fusion Locked</span>` : ""}
    ${(st.floodgates || []).map((f) => `<span class="pill red">${esc(f.toUpperCase())}</span>`).join("")}
    <span class="pill amber">OPT Used: ${st.usedHopt.length}</span>
  `;

  document.getElementById("liveZonesGrid").innerHTML = `
    <div class="kpi"><div class="kpi-label">Hand (${st.hand.length})</div><div class="kpi-sub">${esc(st.hand.join(" • ") || "Empty")}</div></div>
    <div class="kpi"><div class="kpi-label">Field (${st.field.length})</div><div class="kpi-sub">${esc(st.field.join(" • ") || "Empty")}</div></div>
    <div class="kpi"><div class="kpi-label">S/T Zone (${st.st.length})</div><div class="kpi-sub">${esc(st.st.join(" • ") || "Empty")}</div></div>
    <div class="kpi"><div class="kpi-label">GY (${st.gy.length})</div><div class="kpi-sub">${esc(st.gy.join(" • ") || "Empty")}</div></div>
  `;

  const host = document.getElementById("liveStepCards");
  const lastStripHtml =
    s.lastStepTarget && s.lastStepTarget.legalHandtraps?.length
      ? `
        <div class="last-step-strip">
          ${s.lastStepTarget.artFile ? `<img src="/art/${encodeURIComponent(s.lastStepTarget.artFile)}" style="width:24px;height:24px;border-radius:4px;object-fit:cover" />` : ""}
          <strong style="font-size:12px;color:#fda4af">Just played ${esc(s.lastStepTarget.label)} — Got Handtrapped?</strong>
          ${renderLegalHtChipsHtml(s.lastStepTarget.legalHandtraps, s.lastStepTarget.unitId, true)}
        </div>
      `
      : "";

  if (!plan.options || plan.options.length === 0) {
    host.innerHTML =
      lastStripHtml +
      `
      <div class="tree-card" style="border-color:var(--green)">
        <div class="tree-header">
          <div>
            <h3 style="color:var(--green)">✓ Endboard Complete — ${plan.currentBoard.intCount} Board Interruptions${plan.handtrapsInHand.length ? ` + ${plan.handtrapsInHand.length} Handtraps` : ""}</h3>
            <p class="muted">${esc(plan.currentBoard.summary)}</p>
          </div>
          ${renderFanHtml(plan.currentBoard.top3Cards, plan.currentBoard.intCount)}
        </div>
      </div>
    `;
  } else {
    host.innerHTML =
      lastStripHtml +
      plan.options
        .map(
          (opt, i) => `
        <div class="tree-card" style="border-color:${i === 0 ? "var(--accent)" : "var(--border)"}">
          <div class="tree-header">
            <div style="flex:1">
              <h3><span class="pill ${i === 0 ? "" : "purple"}" style="margin-right:6px">[${opt.index}]</span> ${esc(opt.label)}</h3>
              ${renderVisualFlowHtml(opt.visualFlow)}
              <div class="pills-row" style="margin-top:4px">
                <span class="pill">Meta EV: ${opt.metaEV}</span>
                <span class="pill green">0-HT: ${opt.zeroHtInt} INT</span>
                <span class="pill amber">1-HT: ${opt.oneHtAvgInt} INT</span>
                <span class="pill red">2-HT: ${opt.twoHtAvgInt} INT</span>
                ${opt.fuwalosEdDraws != null ? `<span class="pill">ED: ${opt.fuwalosEdDraws}</span>` : ""}
              </div>
              ${
                opt.legalHandtraps && opt.legalHandtraps.length > 0
                  ? `<div class="pills-row" style="margin-top:6px"><span class="muted" style="font-size:11px">Legal HTs on this play:</span>${renderLegalHtChipsHtml(opt.legalHandtraps, opt.unitId, false)}</div>`
                  : `<div class="muted" style="font-size:11px;margin-top:4px">✓ No opponent handtraps can legally activate on this step!</div>`
              }
              <p class="muted" style="margin-top:6px;font-size:12px"><strong>Path (${opt.stepsRemaining} steps):</strong> ${esc(opt.projectedPath.join(" → "))}</p>
            </div>
            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:8px">
              ${renderFanHtml(opt.top3Cards, opt.projectedInterruptions)}
              <button class="btn ${i === 0 ? "primary" : "secondary"} live-pick-btn" data-idx="${opt.index}">
                ${i === 0 ? "✓ Done → Next [1]" : `Pivot [${opt.index}]`}
              </button>
            </div>
          </div>
        </div>
      `
        )
        .join("");

    host.querySelectorAll(".live-pick-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const res = await apiJson("/api/session/choose", { method: "POST", body: JSON.stringify({ index: Number(btn.dataset.idx) }) });
        refreshLiveSession(res);
      });
    });
  }

  host.querySelectorAll(".live-step-ht-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const res = await apiJson("/api/session/handtrap", {
        method: "POST",
        body: JSON.stringify({
          handtrap: btn.dataset.ht,
          unitId: btn.dataset.unit || undefined,
          targetLastStep: btn.dataset.last === "1",
        }),
      });
      refreshLiveSession(res);
    });
  });

  const htRow = document.getElementById("liveHtButtons");
  htRow.innerHTML =
    (plan.handtrapButtons || []).length > 0
      ? (plan.handtrapButtons || [])
          .map(
            (b) => `
        <button class="ht-icon-pill weak live-ht-btn" style="cursor:pointer;opacity:1;padding:5px 10px" data-ht="${esc(b.id)}" data-unit="${esc(b.targetUnitId || "")}" title="${esc(b.fullLabel || b.label)}">
          <span class="ht-overlap">
            ${b.artFile ? `<img src="/art/${encodeURIComponent(b.artFile)}" alt="" />` : ""}
            ${b.secondaryArtFile ? `<img class="sec" src="/art/${encodeURIComponent(b.secondaryArtFile)}" alt="" />` : ""}
          </span>
          [${esc(b.key)}] ${esc(b.label)}
        </button>
      `
          )
          .join("")
      : `<span class="muted">No opponent handtraps can legally activate on the current top play.</span>`;

  htRow.querySelectorAll(".live-ht-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const res = await apiJson("/api/session/handtrap", {
        method: "POST",
        body: JSON.stringify({ handtrap: btn.dataset.ht, unitId: btn.dataset.unit || undefined }),
      });
      refreshLiveSession(res);
    });
  });
}

document.getElementById("btnLiveScan").addEventListener("click", async () => {
  const res = await apiJson("/api/session/start", { method: "POST", body: JSON.stringify({ scanLive: true }) });
  refreshLiveSession(res);
});
document.getElementById("btnLiveUndo").addEventListener("click", async () => {
  const res = await apiJson("/api/session/undo", { method: "POST", body: "{}" });
  refreshLiveSession(res);
});
document.getElementById("btnLiveReset").addEventListener("click", async () => {
  const res = await apiJson("/api/session/command", { method: "POST", body: JSON.stringify({ command: "reset" }) });
  refreshLiveSession(res);
});
document.querySelectorAll(".live-preset-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const res = await apiJson("/api/session/start", { method: "POST", body: JSON.stringify({ hand: btn.dataset.hand.split("|") }) });
    refreshLiveSession(res);
  });
});
const runLiveCmd = async () => {
  const inp = document.getElementById("liveCmdInput");
  const cmd = inp.value.trim();
  if (!cmd) return;
  inp.value = "";
  const res = await apiJson("/api/session/command", { method: "POST", body: JSON.stringify({ command: cmd }) });
  refreshLiveSession(res);
};
document.getElementById("btnLiveCmdRun").addEventListener("click", runLiveCmd);
document.getElementById("liveCmdInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") runLiveCmd();
});

refreshLiveSession();

// ── Adversarial ML & Chokepoint Lab Tab ──
async function loadModelReport() {
  const res = await apiJson("/api/model/report");
  renderModelReport(res.model);
}

function renderModelReport(m) {
  const kpi = document.getElementById("labKpiStrip");
  const chEl = document.getElementById("labChokepoints");
  const stEl = document.getElementById("labStarters");
  if (!m) {
    kpi.innerHTML = `<div class="kpi"><div class="kpi-label">Model Status</div><div class="kpi-sub">Click "Train / Re-Solve Model" to run Monte Carlo Expectiminimax!</div></div>`;
    return;
  }

  kpi.innerHTML = `
    <div class="kpi"><div class="kpi-label">Simulated Hands</div><div class="kpi-val">${m.numHands}</div><div class="kpi-sub">Solved in ${(m.elapsedMs / 1000).toFixed(1)}s • ${m.playableRatePct}% playable</div></div>
    <div class="kpi"><div class="kpi-label">Avg 0-HT Board</div><div class="kpi-val" style="color:var(--green)">${m.avg0HtInt} INT</div><div class="kpi-sub">Clean uninterrupted ceiling</div></div>
    <div class="kpi"><div class="kpi-label">Avg vs Optimal 1-HT</div><div class="kpi-val" style="color:var(--amber)">${m.avg1HtInt} INT</div><div class="kpi-sub">Against worst-timed handtrap</div></div>
    <div class="kpi"><div class="kpi-label">Avg vs Optimal 2-HT</div><div class="kpi-val" style="color:#a5b4fc">${m.avg2HtInt} INT</div><div class="kpi-sub">Against 2 optimal handtraps</div></div>
  `;

  chEl.innerHTML = `
    <table class="ht-matrix">
      <thead><tr><th>Handtrap</th><th>Chokepoint Step</th><th>Avg INT Drop</th><th>Hits</th></tr></thead>
      <tbody>
        ${(m.chokepoints || [])
          .map(
            (c) => `<tr><td class="ht-weak">${esc(c.htLabel)}</td><td>${esc(c.step)}</td><td><strong>-${c.avgIntDrop} INT</strong></td><td>${c.hits}</td></tr>`
          )
          .join("")}
      </tbody>
    </table>
  `;

  stEl.innerHTML = `
    <table class="ht-matrix">
      <thead><tr><th>Starter Play</th><th>Meta EV</th><th>0-HT</th><th>1-HT</th><th>2-HT</th><th>Best%</th></tr></thead>
      <tbody>
        ${(m.starterRankings || [])
          .map(
            (s) => `<tr><td><strong>${esc(s.label)}</strong></td><td class="ht-safe">${s.avgMetaEV}</td><td>${s.avg0HtInt}</td><td>${s.avg1HtInt}</td><td>${s.avg2HtInt}</td><td>${s.winRatePct}%</td></tr>`
          )
          .join("")}
      </tbody>
    </table>
  `;
}

document.getElementById("btnTrainModel").addEventListener("click", async () => {
  const st = document.getElementById("labStatus");
  const n = Number(document.getElementById("trainHandsSelect").value || 300);
  st.textContent = `Running Expectiminimax across ${n} random hands × 13 handtrap scenarios...`;
  const res = await apiJson("/api/model/train", { method: "POST", body: JSON.stringify({ numHands: n }) });
  st.textContent = `Trained ${res.model.numHands} hands in ${(res.model.elapsedMs / 1000).toFixed(1)}s and saved learned Ridge weights (${res.model.weights.length} features)!`;
  renderModelReport(res.model);
  refreshLiveSession();
});

loadModelReport();

// ── Precomputed Canonical Policy Atlas vs Website Spreadsheet Benchmark ──
async function loadAtlasBenchmark() {
  try {
    const res = await apiJson("/api/atlas/summary");
    renderAtlasBenchmark(res.meta, res.comparison);
  } catch {}
}

async function openHandInLivePlanner(hand) {
  const res = await apiJson("/api/session/start", {
    method: "POST",
    body: JSON.stringify({ hand }),
  });
  refreshLiveSession(res);
  document.querySelector('.tab[data-tab="live"]')?.click();
}

function renderAtlasBenchmark(meta, cmp) {
  const kpi = document.getElementById("atlasKpiStrip");
  const tbl = document.getElementById("atlasWebsiteTable");
  const newEl = document.getElementById("atlasNewCombos");
  if (!kpi || !tbl || !newEl) return;

  if (meta && meta.stats) {
    const s = meta.stats;
    kpi.innerHTML = `
      <div class="kpi">
        <div class="kpi-label">Deduplicated DAG States</div>
        <div class="kpi-val">${s.totalNodes.toLocaleString()}</div>
        <div class="kpi-sub">${meta.compressedMB} MB gzip • ${s.openingHandCoveragePct}% of 658k opening hands</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">HT Equivalence Compression</div>
        <div class="kpi-val" style="color:#a5b4fc">-${s.cardLevelHtSavingsPct}%</div>
        <div class="kpi-sub">${s.rawCardHtTransitions.toLocaleString()} raw → ${s.mergedHtTransitions.toLocaleString()} merged edges</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Deck-Wide Exact Avg Board</div>
        <div class="kpi-val" style="color:var(--green)">${s.weightedAvg0HtInt} INT</div>
        <div class="kpi-sub">1-HT: ${s.weightedAvg1HtInt} INT • 2-HT: ${s.weightedAvg2HtInt} INT • EV: ${s.weightedAvgMetaEV}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">vs. 18 MDM Website Combos</div>
        <div class="kpi-val" style="color:var(--amber)">${cmp ? `${cmp.summary.improvedPlayable}/11 Beat` : "Ready"}</div>
        <div class="kpi-sub">${cmp ? `+${cmp.summary.totalIntGainPlayable} INT, -${cmp.summary.totalEdSavedPlayable} ED draws, +${cmp.summary.newCombosDiscovered} new lines!` : ""}</div>
      </div>
    `;
  }

  if (cmp && cmp.websiteComparison) {
    tbl.innerHTML = `
      <table class="ht-matrix">
        <thead>
          <tr>
            <th>Website Combo (Author)</th>
            <th>Website Board</th>
            <th>Math Atlas Board</th>
            <th>Delta</th>
            <th>1-HT / 2-HT / EV</th>
            <th>Verdict</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          ${cmp.websiteComparison
            .map((r, idx) => {
              const badgeCls = r.verdict.includes("IMPROVED") || r.verdict.includes("BEAT")
                ? "green"
                : r.verdict.includes("EXACT")
                ? "purple"
                : "amber";
              const deltaStr = `${r.intDelta >= 0 ? "+" : ""}${r.intDelta} INT${r.edDelta !== 0 ? `, ${r.edDelta > 0 ? "+" : ""}${r.edDelta} ED` : ""}`;
              return `
                <tr>
                  <td>
                    <strong>${esc(r.name)}</strong> <span class="muted">(${esc(r.author)})</span>
                    ${!r.webLegalInDawnstar ? `<br/><small style="color:var(--red)">Web needs: ${esc(r.webMissing)}</small>` : ""}
                  </td>
                  <td>${r.webInt} INT <span class="muted">(${r.webEdDraws} ED)</span></td>
                  <td>
                    <strong style="color:var(--green)">${r.atlas0HtInt} INT</strong> <span class="muted">(${r.atlasEdDraws} ED • ${r.lookupMs}ms)</span>
                    <br/><small class="muted">${esc(r.atlasEndSummary)}</small>
                  </td>
                  <td class="${r.intDelta > 0 || r.edDelta < 0 ? "ht-safe" : ""}"><strong>${esc(deltaStr)}</strong></td>
                  <td>${r.atlas1HtAvgInt} / ${r.atlas2HtAvgInt} / <strong>${r.atlasMetaEV}</strong></td>
                  <td><span class="pill ${badgeCls}">${esc(r.verdict)}</span></td>
                  <td><button class="btn secondary sm atlas-load-web" data-idx="${idx}">Play</button></td>
                </tr>
              `;
            })
            .join("")}
        </tbody>
      </table>
    `;

    tbl.querySelectorAll(".atlas-load-web").forEach((btn) => {
      btn.addEventListener("click", () => {
        const row = cmp.websiteComparison[Number(btn.dataset.idx)];
        if (row) openHandInLivePlanner(row.hand);
      });
    });
  }

  if (cmp && cmp.discoveredNewCombos) {
    newEl.innerHTML = cmp.discoveredNewCombos
      .map(
        (c, idx) => `
        <div class="tree-card" style="border-color:rgba(16,185,129,0.4)">
          <div class="tree-header">
            <div style="flex:1">
              <h3>★ ${esc(c.name)}</h3>
              <div class="pills-row" style="margin-top:4px">
                <span class="pill green">0-HT: ${c.atlas0HtInt} INT</span>
                <span class="pill">Fuwalos ED: ${c.atlasEdDraws}</span>
                <span class="pill amber">1-HT Avg: ${c.atlas1HtAvgInt}</span>
                <span class="pill red">2-HT Avg: ${c.atlas2HtAvgInt}</span>
                <span class="pill purple">Meta EV: ${c.atlasMetaEV}</span>
                <span class="pill">⚡ ${c.lookupMs}ms</span>
              </div>
              <p style="margin:6px 0 4px;font-size:13px;color:#d1fae5">${esc(c.whyNew)}</p>
              <p class="muted" style="font-size:12px"><strong>Path:</strong> ${esc(c.atlasV0Path.join(" → "))}</p>
              <p class="muted" style="font-size:12px"><strong>Endboard:</strong> ${esc(c.atlasEndSummary)}</p>
            </div>
            <div>
              <button class="btn primary atlas-load-new" data-idx="${idx}">Load in Planner</button>
            </div>
          </div>
        </div>
      `
      )
      .join("");

    newEl.querySelectorAll(".atlas-load-new").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = cmp.discoveredNewCombos[Number(btn.dataset.idx)];
        if (item) openHandInLivePlanner(item.hand);
      });
    });
  }
}

document.getElementById("btnRebuildAtlas")?.addEventListener("click", async () => {
  const st = document.getElementById("labStatus");
  st.textContent = "Rebuilding exhaustive Canonical Combo-Graph & Handtrap-Equivalence Policy Atlas (~25s)...";
  const res = await apiJson("/api/atlas/rebuild", { method: "POST", body: JSON.stringify({ maxRoots: 1100 }) });
  st.textContent = `Rebuilt Policy Atlas (${res.meta.stats.totalNodes.toLocaleString()} states, ${res.meta.compressedMB} MB gzip) in ${(res.meta.elapsedMs / 1000).toFixed(1)}s!`;
  await loadAtlasBenchmark();
  refreshLiveSession();
});

loadAtlasBenchmark();
