'use strict';

// ── Smart Quote / Pricing Calculator ──────────────────────────────────────────
// Three methods (Per Brick + Extras, Hourly, Crew Cost + Profit) sharing one
// modal. All rates editable + persisted to localStorage so each brickie's price
// sheet sticks between sessions. Every saved quote is logged to dynastyQuoteLog
// for future analysis. PDF handoff feeds the existing Quote Generator.
//
// Persistence keys:
//   dynastySmartQuoteRates   — the base price sheet (brick/block/extras/hourly/profitTarget/crewCost)
//   dynastyCrewRates         — user's editable team (role + day cost)
//   dynastyMaterialsMarkup   — last-used materials markup %, used as default for new rows
//   dynastyQuoteLog          — append-only log of every generated quote

(function initSmartQuote() {
  const overlay  = document.getElementById('smartQuoteOverlay');
  const openBtn  = document.getElementById('btnSmartQuote');
  const closeBtn = document.getElementById('smartQuoteClose');
  if (!overlay || !openBtn) return;

  const RATES_KEY   = 'dynastySmartQuoteRates';
  const LOG_KEY     = 'dynastyQuoteLog';
  const TEAM_KEY    = 'dynastyCrewRates';
  const MARKUP_KEY  = 'dynastyMaterialsMarkup';

  // ── Default price sheet (every brickie can override; saved per-browser) ───
  const DEFAULT_RATES = {
    brickSingle:   1.90,
    brickTwo:      2.20,
    block:         6.00,
    sills:        50.00,
    piers:       200.00,
    attachedPiers: 10.00,
    isoSmall:     30.00,
    isoLarge:     60.00,
    bayHalf:     150.00,
    bayFull:     300.00,
    gableSmall:  200.00,
    gableLarge:  300.00,
    stepSmall:    70.00,
    stepLarge:   100.00,
    hourlyTrade: 100.00,
    hourlyLab:    50.00,
    crewCost:   3500.00,    // used by per-brick Reality Check only
    profitTarget:1000.00,
  };

  // Single source of truth for the per-brick extras (rendered + calculated).
  const EXTRAS = [
    { key: 'sills',        label: 'Sills &amp; headers',         unit: 'per m'   },
    { key: 'piers',        label: 'Piers',                       unit: 'each'    },
    { key: 'attachedPiers',label: 'Attached piers',              unit: 'each'    },
    { key: 'isoSmall',     label: 'Isolated piers &lt;1m',       unit: 'each'    },
    { key: 'isoLarge',     label: 'Isolated piers &gt;1m',       unit: 'each'    },
    { key: 'bayHalf',      label: 'Bay window — half height',    unit: 'each'    },
    { key: 'bayFull',      label: 'Bay window — full height',    unit: 'each'    },
    { key: 'gableSmall',   label: 'Small gable',                 unit: 'each'    },
    { key: 'gableLarge',   label: 'Large gable',                 unit: 'each'    },
    { key: 'stepSmall',    label: 'Step treads ≤1200mm',         unit: 'each'    },
    { key: 'stepLarge',    label: 'Step treads &gt;1200mm',      unit: 'each'    },
  ];

  // Placeholder team — user is expected to overwrite role names and costs.
  const DEFAULT_TEAM = [
    { name: 'Tradesman',  cost: 400 },
    { name: 'Apprentice', cost: 200 },
    { name: 'Labourer',   cost: 250 },
  ];
  // Default on-site quantities for the first three team rows (positional).
  const DEFAULT_QTYS = [2, 1, 0];

  // ── Persistence helpers ───────────────────────────────────────────────────
  function loadRates() {
    try {
      const raw = localStorage.getItem(RATES_KEY);
      if (!raw) return { ...DEFAULT_RATES };
      return { ...DEFAULT_RATES, ...JSON.parse(raw) };
    } catch (_) { return { ...DEFAULT_RATES }; }
  }
  function saveRates(r) {
    try { localStorage.setItem(RATES_KEY, JSON.stringify(r)); } catch (_) {}
  }
  function loadTeam() {
    try {
      const raw = localStorage.getItem(TEAM_KEY);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr) && arr.length > 0) {
          return arr.map((m, i) => ({
            id:   m.id || `tm-${i}-${Date.now()}`,
            name: String(m.name || 'Member'),
            cost: Math.max(0, parseFloat(m.cost) || 0),
          }));
        }
      }
    } catch (_) {}
    return DEFAULT_TEAM.map((m, i) => ({ id: `tm-${i}`, name: m.name, cost: m.cost }));
  }
  function saveTeam(t) {
    try {
      localStorage.setItem(TEAM_KEY, JSON.stringify(t.map(m => ({ id: m.id, name: m.name, cost: m.cost }))));
    } catch (_) {}
  }
  function loadDefaultMarkup() {
    const v = parseFloat(localStorage.getItem(MARKUP_KEY));
    return (isNaN(v) || v < 0) ? 20 : v;
  }
  function saveDefaultMarkup(v) {
    try { localStorage.setItem(MARKUP_KEY, String(v)); } catch (_) {}
  }
  function logQuote(record) {
    try {
      const raw = localStorage.getItem(LOG_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      arr.push({ timestamp: new Date().toISOString(), ...record });
      const trimmed = arr.length > 500 ? arr.slice(-500) : arr;
      localStorage.setItem(LOG_KEY, JSON.stringify(trimmed));
    } catch (_) {}
  }

  let rates         = loadRates();
  let team          = loadTeam();
  let teamQtys      = {};          // { teamId: qty } — per-quote, in-memory
  let lastMarkup    = loadDefaultMarkup();
  let materials     = { brick: [], hourly: [], crew: [] };  // per-method, in-memory
  let matCounter    = 0;
  let teamCounter   = team.length;

  // Initialise per-quote quantities for current team
  team.forEach((m, i) => { teamQtys[m.id] = DEFAULT_QTYS[i] ?? 0; });

  // ── Formatting + small utils ──────────────────────────────────────────────
  const fmt = (n) => '$' + (Math.round((+n || 0) * 100) / 100).toLocaleString('en-AU', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  const fmtRound = (n) => '$' + Math.round(+n || 0).toLocaleString('en-AU');
  const num = (el, def = 0) => { if (!el) return def; const v = parseFloat(el.value); return isNaN(v) ? def : v; };
  const int = (el, def = 0) => { if (!el) return def; const v = parseInt(el.value, 10); return isNaN(v) ? def : v; };
  const escHtml = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  function setText(id, t) { const el = document.getElementById(id); if (el) el.textContent = t; }

  // ── Build extras rows ─────────────────────────────────────────────────────
  const extrasEl = document.getElementById('sqExtras');
  if (extrasEl) {
    extrasEl.innerHTML = EXTRAS.map(ex => `
      <div class="sq-extra-row" data-extra="${ex.key}">
        <div class="sq-extra-lbl">${ex.label} <span class="sq-hint-inline">(${ex.unit})</span></div>
        <input type="number" class="calc-input" data-qty="${ex.key}" min="0" step="1" value="0" placeholder="0" />
        <span class="sq-extra-x">×</span>
        <input type="number" class="calc-input sq-rate" data-rate-key="${ex.key}" min="0" step="1" />
        <span class="sq-extra-eq">=</span>
        <span class="sq-extra-total sq-extra-total--zero" data-total="${ex.key}">$0</span>
      </div>
    `).join('');
  }

  // ── Hydrate every rate input from localStorage ────────────────────────────
  function hydrateRates() {
    overlay.querySelectorAll('input.sq-rate[data-rate-key]').forEach(inp => {
      const key = inp.dataset.rateKey;
      if (rates[key] != null) inp.value = rates[key];
    });
    syncBrickActiveRate();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // RATE INPUT MIRROR + PERSIST  (shared across all panes)
  // ═══════════════════════════════════════════════════════════════════════════
  overlay.addEventListener('input', (e) => {
    const t = e.target;
    if (!t.classList || !t.classList.contains('sq-rate') || !t.dataset.rateKey) return;
    const key = t.dataset.rateKey;
    const v = parseFloat(t.value);
    if (isNaN(v) || v < 0) return;
    rates[key] = v;
    saveRates(rates);
    overlay.querySelectorAll(`input.sq-rate[data-rate-key="${key}"]`).forEach(other => {
      if (other !== t) other.value = v;
    });
    if (key === 'brickSingle' || key === 'brickTwo') syncBrickActiveRate();
    recalcAll();
  });

  // ── Tab switching ─────────────────────────────────────────────────────────
  const tabs  = overlay.querySelectorAll('.sq-tab');
  const panes = overlay.querySelectorAll('.sq-pane');
  function setMethod(method) {
    tabs.forEach(b => {
      const on = b.dataset.method === method;
      b.classList.toggle('sq-tab--active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    panes.forEach(p => p.classList.toggle('sq-pane--active', p.dataset.pane === method));
  }
  tabs.forEach(b => b.addEventListener('click', () => setMethod(b.dataset.method)));

  // ── Override Reality-Check defaults from Running Costs (if set up) ────────
  // When the user has filled in Running Costs, that becomes the single source
  // of truth for "what does my business actually cost per day" — Smart Quote's
  // reality check should reflect it instead of the generic $3,500/$1,000.
  // Per-quote edits in the modal still work; they just reset to the Running
  // Costs values on the next open.
  function applyRunningCostsDefaults() {
    if (!window.RunningCosts || typeof window.RunningCosts.getDerived !== 'function') return;
    const d = window.RunningCosts.getDerived();
    if (!d || !d.costPerDay || d.costPerDay <= 0) return;
    rates.crewCost     = Math.round(d.costPerDay);
    rates.profitTarget = Math.round(d.targetProfitPerDay);
  }

  // ── Open / close ──────────────────────────────────────────────────────────
  function openModal() {
    rates = loadRates();
    applyRunningCostsDefaults();   // Running Costs wins if set up
    lastMarkup = loadDefaultMarkup();
    hydrateRates();
    renderTeam();
    recalcAll();
    overlay.classList.add('is-open');
    setTimeout(() => document.getElementById('sqBrickQty')?.focus(), 80);
  }
  function closeModal() { overlay.classList.remove('is-open'); }
  openBtn.addEventListener('click', openModal);
  closeBtn?.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });

  // ═══════════════════════════════════════════════════════════════════════════
  // MATERIALS (shared across all 3 methods)
  // ═══════════════════════════════════════════════════════════════════════════
  function addMaterial(method) {
    const id = `mat-${++matCounter}-${Date.now()}`;
    materials[method].push({ id, name: '', cost: 0, markup: lastMarkup });
    renderMaterials(method);
    setTimeout(() => {
      overlay.querySelector(`[data-mat-rows="${method}"] [data-row-id="${id}"] .sq-mat-name`)?.focus();
    }, 30);
    recalcMethod(method);
  }
  function removeMaterial(method, id) {
    materials[method] = materials[method].filter(m => m.id !== id);
    renderMaterials(method);
    recalcMethod(method);
  }
  function matLineTotal(m) { return (+m.cost || 0) * (1 + (+m.markup || 0) / 100); }
  function sumMaterials(method) {
    return materials[method].reduce((s, m) => s + matLineTotal(m), 0);
  }
  function renderMaterials(method) {
    const container = overlay.querySelector(`[data-mat-rows="${method}"]`);
    const foot      = overlay.querySelector(`[data-mat-foot="${method}"]`);
    if (!container) return;
    if (materials[method].length === 0) {
      container.innerHTML = `<p class="sq-mat-empty">No materials added. Tap &ldquo;+ Add material&rdquo; if you&rsquo;re supplying anything (bricks, sand, cement, etc).</p>`;
      if (foot) foot.hidden = true;
      return;
    }
    container.innerHTML = materials[method].map(m => `
      <div class="sq-mat-row" data-row-id="${m.id}">
        <input type="text" class="calc-input sq-mat-name" placeholder="Material" value="${escHtml(m.name)}" />
        <span class="sq-mat-prefix">$</span>
        <input type="number" class="calc-input sq-mat-cost" min="0" step="1" placeholder="0" value="${m.cost || ''}" />
        <span class="sq-mat-x">×</span>
        <input type="number" class="calc-input sq-mat-markup" min="0" step="1" value="${m.markup}" />
        <span class="sq-mat-pct">%</span>
        <span class="sq-mat-eq">=</span>
        <span class="sq-mat-total">${fmt(matLineTotal(m))}</span>
        <button type="button" class="sq-mat-remove" aria-label="Remove material">×</button>
      </div>
    `).join('');
    if (foot) foot.hidden = false;
  }
  function refreshMaterialsFoot(method) {
    const sub = sumMaterials(method);
    const totalEl = overlay.querySelector(`[data-mat-total="${method}"]`);
    if (totalEl) totalEl.textContent = fmt(sub);
    const foot = overlay.querySelector(`[data-mat-foot="${method}"]`);
    if (foot) foot.hidden = materials[method].length === 0;
  }

  // Delegated input handler for material rows (preserves focus, updates in place)
  overlay.addEventListener('input', (e) => {
    const row = e.target.closest?.('.sq-mat-row');
    if (!row) return;
    const id = row.dataset.rowId;
    const method = row.closest('[data-mat-rows]')?.dataset.matRows;
    if (!method) return;
    const m = materials[method].find(x => x.id === id);
    if (!m) return;
    if (e.target.classList.contains('sq-mat-name'))   m.name   = e.target.value;
    else if (e.target.classList.contains('sq-mat-cost')) m.cost = Math.max(0, parseFloat(e.target.value) || 0);
    else if (e.target.classList.contains('sq-mat-markup')) {
      m.markup = Math.max(0, parseFloat(e.target.value) || 0);
      lastMarkup = m.markup;
      saveDefaultMarkup(lastMarkup);
    }
    const totalEl = row.querySelector('.sq-mat-total');
    if (totalEl) totalEl.textContent = fmt(matLineTotal(m));
    refreshMaterialsFoot(method);
    recalcMethod(method);
  });

  // Click handler for + Add material / × remove
  overlay.addEventListener('click', (e) => {
    const addBtn = e.target.closest?.('[data-add-mat]');
    if (addBtn) { addMaterial(addBtn.dataset.addMat); return; }
    const removeBtn = e.target.closest?.('.sq-mat-remove');
    if (removeBtn) {
      const row = removeBtn.closest('.sq-mat-row');
      const method = row.closest('[data-mat-rows]')?.dataset.matRows;
      if (method && row) removeMaterial(method, row.dataset.rowId);
      return;
    }
  });

  // Initial materials render (empty state for all three)
  ['brick', 'hourly', 'crew'].forEach(renderMaterials);

  // ═══════════════════════════════════════════════════════════════════════════
  // TEAM BUILDER  (M3 Crew Cost pane)
  // ═══════════════════════════════════════════════════════════════════════════
  const teamRowsEl = document.getElementById('sqTeamRows');
  const teamCostOutEl = document.getElementById('sqTeamCostPerDay');
  const addPersonBtn  = document.getElementById('sqAddPerson');

  function renderTeam() {
    if (!teamRowsEl) return;
    if (team.length === 0) {
      teamRowsEl.innerHTML = `<p class="sq-mat-empty">No team members. Tap &ldquo;+ Add person&rdquo; to add yourself or a crew member.</p>`;
      refreshTeamCost();
      return;
    }
    teamRowsEl.innerHTML = team.map(m => `
      <div class="sq-team-row" data-team-id="${m.id}">
        <div class="sq-team-field sq-team-name-field">
          <span class="sq-team-field-lbl">Role</span>
          <input type="text" class="calc-input sq-team-name" placeholder="Role" value="${escHtml(m.name)}" />
        </div>
        <div class="sq-team-field sq-team-cost-field">
          <span class="sq-team-field-lbl">$ / day</span>
          <input type="number" class="calc-input sq-team-cost sq-team-cost-input" min="0" step="10" value="${m.cost}" />
        </div>
        <div class="sq-team-field sq-team-qty-field">
          <span class="sq-team-field-lbl"># on site (this job)</span>
          <input type="number" class="calc-input sq-team-qty sq-team-qty-input" min="0" step="1" value="${teamQtys[m.id] || 0}" />
        </div>
        <button type="button" class="sq-team-remove" aria-label="Remove team member">×</button>
      </div>
    `).join('');
    refreshTeamCost();
  }
  function refreshTeamCost() {
    if (!teamCostOutEl) return;
    teamCostOutEl.textContent = fmt(teamCostPerDay());
  }
  function teamCostPerDay() {
    return team.reduce((s, m) => s + (m.cost || 0) * (teamQtys[m.id] || 0), 0);
  }

  // Delegated input for team rows
  overlay.addEventListener('input', (e) => {
    const row = e.target.closest?.('.sq-team-row');
    if (!row) return;
    const id = row.dataset.teamId;
    const m = team.find(x => x.id === id);
    if (!m) return;
    if (e.target.classList.contains('sq-team-name')) {
      m.name = e.target.value;
      saveTeam(team);
    } else if (e.target.classList.contains('sq-team-cost')) {
      m.cost = Math.max(0, parseFloat(e.target.value) || 0);
      saveTeam(team);
    } else if (e.target.classList.contains('sq-team-qty')) {
      teamQtys[id] = Math.max(0, parseInt(e.target.value, 10) || 0);
    }
    refreshTeamCost();
    recalcCrew();
  });

  // + Add person
  addPersonBtn?.addEventListener('click', () => {
    const id = `tm-${++teamCounter}-${Date.now()}`;
    team.push({ id, name: '', cost: 0 });
    teamQtys[id] = 0;
    saveTeam(team);
    renderTeam();
    setTimeout(() => {
      overlay.querySelector(`[data-team-id="${id}"] .sq-team-name`)?.focus();
    }, 30);
    recalcCrew();
  });

  // × Remove person
  overlay.addEventListener('click', (e) => {
    const removeBtn = e.target.closest?.('.sq-team-remove');
    if (!removeBtn) return;
    const row = removeBtn.closest('.sq-team-row');
    const id = row?.dataset.teamId;
    if (!id) return;
    team = team.filter(m => m.id !== id);
    delete teamQtys[id];
    saveTeam(team);
    renderTeam();
    recalcCrew();
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // METHOD 1 — PER BRICK + EXTRAS
  // ═══════════════════════════════════════════════════════════════════════════
  let storey = 'single';
  const storeyBtns = overlay.querySelectorAll('.sq-storey-btn');
  const brickQty   = document.getElementById('sqBrickQty');
  const brickRate  = document.getElementById('sqBrickRateActive');
  const brickHint  = document.getElementById('sqBrickRateHint');
  const blockQty   = document.getElementById('sqBlockQty');

  function syncBrickActiveRate() {
    if (!brickRate) return;
    brickRate.value = storey === 'double' ? rates.brickTwo : rates.brickSingle;
    if (brickHint) brickHint.textContent = storey === 'double' ? '(two storey)' : '(single storey)';
  }
  storeyBtns.forEach(b => b.addEventListener('click', () => {
    storey = b.dataset.storey;
    storeyBtns.forEach(x => x.classList.toggle('sq-storey-btn--active', x === b));
    syncBrickActiveRate();
    recalcBrick();
  }));
  brickRate?.addEventListener('input', () => {
    const v = parseFloat(brickRate.value);
    if (isNaN(v) || v < 0) return;
    const key = storey === 'double' ? 'brickTwo' : 'brickSingle';
    rates[key] = v;
    saveRates(rates);
    const stored = overlay.querySelector(`input.sq-rate[data-rate-key="${key}"]`);
    if (stored) stored.value = v;
  });

  function calcBrick() {
    const bricks = int(brickQty);
    const rate   = num(brickRate, storey === 'double' ? rates.brickTwo : rates.brickSingle);
    const blocks = int(blockQty);
    const blockRate = rates.block;

    const brickAmt = bricks * rate;
    const blockAmt = blocks * blockRate;

    const extras = {};
    let extrasTotal = 0;
    EXTRAS.forEach(ex => {
      const qEl = extrasEl.querySelector(`input[data-qty="${ex.key}"]`);
      const r   = rates[ex.key] || 0;
      const q   = int(qEl);
      const amt = q * r;
      extras[ex.key] = { qty: q, rate: r, amount: amt };
      extrasTotal += amt;
    });

    const labourSub = brickAmt + blockAmt + extrasTotal;
    const matSub    = sumMaterials('brick');
    const sub       = labourSub + matSub;
    const gst       = sub * 0.10;
    const total     = sub + gst;

    return { storey, bricks, brickRate: rate, brickAmt, blocks, blockRate, blockAmt,
             extras, extrasTotal, labourSub, matSub, sub, gst, total };
  }
  function recalcBrick() {
    const r = calcBrick();
    EXTRAS.forEach(ex => {
      const cell = extrasEl?.querySelector(`[data-total="${ex.key}"]`);
      if (!cell) return;
      const amt = r.extras[ex.key].amount;
      cell.textContent = fmtRound(amt);
      cell.classList.toggle('sq-extra-total--zero', amt === 0);
    });
    refreshMaterialsFoot('brick');
    setText('sqBrickSub',   fmt(r.sub));
    setText('sqBrickGst',   fmt(r.gst));
    setText('sqBrickTotal', fmtRound(r.total));
    recalcReality(r.sub);
  }

  // ── Reality check ─────────────────────────────────────────────────────────
  const rcDaysEl = document.getElementById('sqRcDays');
  const rcOutEl  = document.getElementById('sqRcOut');

  function recalcReality(quoteEx) {
    if (!rcOutEl) return;
    const days   = num(rcDaysEl);
    const cost   = rates.crewCost;
    const target = rates.profitTarget;
    if (!days || days <= 0 || !quoteEx) {
      rcOutEl.innerHTML = '<p class="calc-hint" style="padding:0.5rem 0;text-align:center">Enter days above to see whether this quote actually profits.</p>';
      return;
    }
    const yourCost   = days * cost;
    const profit     = quoteEx - yourCost;
    const profitDay  = profit / days;

    let cls, headline, body;
    if (profit <= 0 || profitDay <= 0) {
      cls = 'red';
      headline = '⛔ WARNING — this quote does not cover your costs';
      body = `You'll lose <strong>${fmtRound(Math.abs(profit))}</strong> on this job (about <strong>${fmtRound(Math.abs(profitDay))}/day in the red</strong>). Re-check your brick rate or your days estimate before sending.`;
    } else if (profitDay < target) {
      cls = 'amber';
      headline = '⚠ Below your daily profit target';
      body = `This job is about <strong>${days} day${days === 1 ? '' : 's'}</strong>. At ${fmtRound(cost)}/day it costs you <strong>${fmtRound(yourCost)}</strong>. Your quote of <strong>${fmtRound(quoteEx)}</strong> makes <strong>${fmtRound(profit)} profit</strong> — only <strong>${fmtRound(profitDay)}/day</strong>, below your ${fmtRound(target)}/day target. Consider pushing the price.`;
    } else {
      cls = 'green';
      headline = '✓ Good quote — above your daily target';
      body = `This job is about <strong>${days} day${days === 1 ? '' : 's'}</strong>. At ${fmtRound(cost)}/day it costs you <strong>${fmtRound(yourCost)}</strong>. Your quote of <strong>${fmtRound(quoteEx)}</strong> makes <strong>${fmtRound(profit)} profit</strong> — that's <strong>${fmtRound(profitDay)}/day</strong>, well above your ${fmtRound(target)}/day target.`;
    }
    rcOutEl.innerHTML = `
      <div class="sq-rc-banner sq-rc-banner--${cls}">
        <span class="sq-rc-banner-headline">${headline}</span>
        ${body}
      </div>
    `;
  }
  rcDaysEl?.addEventListener('input', () => recalcBrick());

  [brickQty, brickRate, blockQty].forEach(el => el?.addEventListener('input', recalcBrick));
  extrasEl?.addEventListener('input', (e) => {
    if (!e.target.closest?.('.sq-mat-row')) recalcBrick();
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // METHOD 2 — HOURLY
  // ═══════════════════════════════════════════════════════════════════════════
  const hrTrades    = document.getElementById('sqHrTrades');
  const hrTradeHrs  = document.getElementById('sqHrTradeHrs');
  const hrLabs      = document.getElementById('sqHrLabs');
  const hrLabHrs    = document.getElementById('sqHrLabHrs');

  function calcHourly() {
    const trades = int(hrTrades);
    const tHrs   = num(hrTradeHrs);
    const tRate  = rates.hourlyTrade;
    const labs   = int(hrLabs);
    const lHrs   = num(hrLabHrs);
    const lRate  = rates.hourlyLab;

    const tradeAmt = trades * tHrs * tRate;
    const labAmt   = labs   * lHrs * lRate;
    const labourSub= tradeAmt + labAmt;
    const matSub   = sumMaterials('hourly');
    const sub      = labourSub + matSub;
    const gst      = sub * 0.10;
    const total    = sub + gst;

    return { trades, tradeHrs: tHrs, tradeRate: tRate, tradeAmt,
             labs, labHrs: lHrs, labRate: lRate, labAmt,
             labourSub, matSub, sub, gst, total };
  }
  function recalcHourly() {
    const r = calcHourly();
    refreshMaterialsFoot('hourly');
    setText('sqHrTradeAmt', fmt(r.tradeAmt));
    setText('sqHrLabAmt',   fmt(r.labAmt));
    setText('sqHrSub',      fmt(r.sub));
    setText('sqHrGst',      fmt(r.gst));
    setText('sqHrTotal',    fmtRound(r.total));
  }
  [hrTrades, hrTradeHrs, hrLabs, hrLabHrs].forEach(el => el?.addEventListener('input', recalcHourly));

  // ═══════════════════════════════════════════════════════════════════════════
  // METHOD 3 — CREW COST + PROFIT  (team builder drives crew cost/day)
  // ═══════════════════════════════════════════════════════════════════════════
  const crDays   = document.getElementById('sqCrDays');
  const crProfit = document.getElementById('sqCrProfit');

  function calcCrew() {
    const days       = num(crDays);
    const costPerDay = teamCostPerDay();
    const profPerDay = num(crProfit, rates.profitTarget);
    const cost   = days * costPerDay;
    const profit = days * profPerDay;
    const labourSub = cost + profit;
    const matSub    = sumMaterials('crew');
    const sub    = labourSub + matSub;
    const gst    = sub * 0.10;
    const total  = sub + gst;
    return { days, costPerDay, profPerDay, cost, profit, labourSub, matSub, sub, gst, total,
             teamSnapshot: team.map(m => ({ id: m.id, name: m.name, cost: m.cost, qty: teamQtys[m.id] || 0 })) };
  }
  function recalcCrew() {
    const r = calcCrew();
    refreshMaterialsFoot('crew');
    setText('sqCrCostOut',   fmt(r.cost));
    setText('sqCrProfitOut', fmt(r.profit));
    setText('sqCrSub',       fmtRound(r.sub));
    setText('sqCrGst',       fmt(r.gst));
    setText('sqCrTotal',     fmtRound(r.total));
    const sum = document.getElementById('sqCrSummary');
    if (sum) {
      if (!r.days || r.days <= 0) {
        sum.textContent = 'Build your crew and enter the number of days to see your quote.';
      } else if (r.costPerDay <= 0) {
        sum.textContent = 'Add at least one team member with a quantity to calculate your crew cost.';
      } else {
        const matNote = r.matSub > 0 ? ` + <strong>${fmtRound(r.matSub)}</strong> materials` : '';
        sum.innerHTML = `<strong>${r.days} day${r.days === 1 ? '' : 's'}.</strong> Crew costs you <strong>${fmtRound(r.cost)}</strong> (${fmtRound(r.costPerDay)}/day)${matNote}. Quote <strong>${fmtRound(r.sub)}</strong> ex GST to make <strong>${fmtRound(r.profit)} profit</strong> (${fmtRound(r.profPerDay)}/day).`;
      }
    }
  }
  [crDays, crProfit].forEach(el => el?.addEventListener('input', recalcCrew));

  // ═══════════════════════════════════════════════════════════════════════════
  // RECALC HELPERS
  // ═══════════════════════════════════════════════════════════════════════════
  function recalcMethod(method) {
    if (method === 'brick')  recalcBrick();
    else if (method === 'hourly') recalcHourly();
    else if (method === 'crew')   recalcCrew();
  }
  function recalcAll() { recalcBrick(); recalcHourly(); recalcCrew(); }

  // ═══════════════════════════════════════════════════════════════════════════
  // PDF HANDOFF
  // ═══════════════════════════════════════════════════════════════════════════
  function materialsLines(method) {
    if (materials[method].length === 0) return [];
    const out = ['--- Materials supplied ---'];
    materials[method].forEach(m => {
      if (m.cost > 0) {
        const lt = matLineTotal(m);
        out.push(`${m.name || 'Material'}: ${fmt(m.cost)} × ${m.markup}% markup = ${fmt(lt)}`);
      }
    });
    out.push(`Materials subtotal: ${fmt(sumMaterials(method))}`);
    return out;
  }

  overlay.querySelectorAll('button[data-pdf]').forEach(btn => {
    btn.addEventListener('click', () => {
      const method = btn.dataset.pdf;
      let calc, specialLines, quoteEx;

      if (method === 'brick') {
        calc = calcBrick();
        quoteEx = calc.sub;
        specialLines = [
          `Smart Quote — Per Brick + Extras`,
          `${calc.bricks.toLocaleString()} bricks @ ${fmt(calc.brickRate)} (${calc.storey === 'double' ? 'two storey' : 'single storey'}) = ${fmtRound(calc.brickAmt)}`,
        ];
        if (calc.blocks > 0) specialLines.push(`${calc.blocks.toLocaleString()} blocks @ ${fmt(calc.blockRate)} = ${fmtRound(calc.blockAmt)}`);
        EXTRAS.forEach(ex => {
          const e = calc.extras[ex.key];
          if (e.qty > 0) {
            const plain = ex.label.replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>');
            specialLines.push(`${plain}: ${e.qty} × ${fmt(e.rate)} = ${fmtRound(e.amount)}`);
          }
        });
        specialLines.push(...materialsLines('brick'));

        const days = num(rcDaysEl);
        const rc = days > 0 ? {
          days,
          crewCost: rates.crewCost,
          profitTarget: rates.profitTarget,
          yourCost: days * rates.crewCost,
          profit: quoteEx - (days * rates.crewCost),
          profitPerDay: (quoteEx - (days * rates.crewCost)) / days,
        } : null;
        logQuote({ method: 'brick', inputs: calc, materials: snapshotMaterials('brick'), realityCheck: rc, quoteExGst: quoteEx });

      } else if (method === 'hourly') {
        calc = calcHourly();
        quoteEx = calc.sub;
        specialLines = [`Smart Quote — Hourly`];
        if (calc.trades > 0 && calc.tradeHrs > 0) {
          specialLines.push(`${calc.trades} tradesmen × ${calc.tradeHrs}h × ${fmt(calc.tradeRate)}/h = ${fmtRound(calc.tradeAmt)}`);
        }
        if (calc.labs > 0 && calc.labHrs > 0) {
          specialLines.push(`${calc.labs} labourers × ${calc.labHrs}h × ${fmt(calc.labRate)}/h = ${fmtRound(calc.labAmt)}`);
        }
        specialLines.push(...materialsLines('hourly'));
        logQuote({ method: 'hourly', inputs: calc, materials: snapshotMaterials('hourly'), quoteExGst: quoteEx });

      } else { // crew
        calc = calcCrew();
        quoteEx = calc.sub;
        specialLines = [
          `Smart Quote — Crew Cost + Profit`,
          `Team makeup (cost/day for this job: ${fmtRound(calc.costPerDay)}):`,
        ];
        calc.teamSnapshot.forEach(m => {
          if ((m.qty || 0) > 0) specialLines.push(`  • ${m.qty} × ${m.name || 'Member'} @ ${fmtRound(m.cost)}/day = ${fmtRound(m.cost * m.qty)}/day`);
        });
        specialLines.push(`${calc.days} days × ${fmtRound(calc.costPerDay)}/day crew cost = ${fmtRound(calc.cost)}`);
        specialLines.push(`${calc.days} days × ${fmtRound(calc.profPerDay)}/day profit = ${fmtRound(calc.profit)}`);
        specialLines.push(...materialsLines('crew'));
        logQuote({ method: 'crew', inputs: calc, crewMakeup: calc.teamSnapshot, materials: snapshotMaterials('crew'), quoteExGst: quoteEx });
      }

      if (!quoteEx || quoteEx <= 0) {
        alert('Enter some numbers first — the quote is currently $0.');
        return;
      }
      handoffToPdf(quoteEx, specialLines.join('\n'));
    });
  });

  function snapshotMaterials(method) {
    return materials[method].map(m => ({ name: m.name, cost: m.cost, markup: m.markup, lineTotal: matLineTotal(m) }));
  }

  function handoffToPdf(quoteEx, specialText) {
    closeModal();
    const qgOverlay = document.getElementById('quoteGenOverlay');
    const qgBtn     = document.getElementById('btnGenerateQuote');
    if (!qgOverlay) {
      alert('Quote Generator not available — please refresh the page and try again.');
      return;
    }
    if (qgBtn) qgBtn.click();
    else qgOverlay.classList.add('is-open');

    setTimeout(() => {
      const jobType = document.getElementById('qg_jobtype');
      if (jobType) {
        jobType.value = 'Other';
        jobType.dispatchEvent(new Event('change'));
      }
      if (typeof window.qgSetDimMode === 'function') {
        try { window.qgSetDimMode('area'); } catch (_) {}
      }
      const areaInp = document.getElementById('qg_area');
      if (areaInp) areaInp.value = 1;
      const rateInp = document.getElementById('qg_rate');
      if (rateInp) {
        rateInp.value = Math.round(quoteEx * 100) / 100;
        rateInp.dispatchEvent(new Event('input'));
      }
      const matToggle = document.getElementById('qg_materials');
      if (matToggle && matToggle.checked) {
        matToggle.checked = false;
        matToggle.dispatchEvent(new Event('change'));
      }
      const gstToggle = document.getElementById('qg_gst');
      if (gstToggle && !gstToggle.checked) {
        gstToggle.checked = true;
        gstToggle.dispatchEvent(new Event('change'));
      }
      const special = document.getElementById('qg_special');
      if (special) special.value = specialText || '';
    }, 120);
  }

  // Initial hydrate, render team, render materials, recalc
  hydrateRates();
  renderTeam();
  recalcAll();
})();
