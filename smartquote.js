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
  // Single header "Quote" button now owns the whole journey: opens Smart Quote
  // first (work out the price), then the in-modal "Save & Generate Quote PDF"
  // hands off to the existing Quote Generator PDF flow.
  const openBtn  = document.getElementById('btnGenerateQuote');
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
  // Split-crew quantities default to 0 across the board — the M3 quote uses
  // Running Costs cost/day unless the user opens the optional split-crew
  // section and sets one or more qtys.
  const DEFAULT_QTYS = [0, 0, 0];

  // ── Persistence helpers ───────────────────────────────────────────────────
  // Strategy mirrors runningcosts.js (Chunk 3a): localStorage stays as instant
  // cache; Supabase is source of truth across devices when the user is logged
  // in via magic link. PIN-only users (no Supabase session) silently get the
  // localStorage-only behaviour from before.

  let cachedUserId        = null;
  let userRatesInteracted = false;
  let cloudRatesTimer     = null;
  let logMigrated         = false;

  async function currentUserId() {
    if (cachedUserId) return cachedUserId;
    if (!window.sb) return null;
    try {
      const { data: { session } } = await window.sb.auth.getSession();
      cachedUserId = session?.user?.id || null;
      return cachedUserId;
    } catch (_) { return null; }
  }

  // ── Per-user namespacing (privacy fix) ────────────────────────────────────
  // Every business-data localStorage key is suffixed `:${uid}` so two users
  // on the same browser are structurally isolated. If no UID is set (no
  // Supabase session), reads return defaults and writes are no-ops — meaning
  // PIN-only / logged-out sessions show empty data instead of cached data.
  function nsKey(base) {
    const uid = (typeof window.dynastyGetUid === 'function') ? window.dynastyGetUid() : null;
    return uid ? `${base}:${uid}` : null;
  }

  function loadRates() {
    const k = nsKey(RATES_KEY);
    if (!k) return { ...DEFAULT_RATES };
    try {
      const raw = localStorage.getItem(k);
      if (!raw) return { ...DEFAULT_RATES };
      return { ...DEFAULT_RATES, ...JSON.parse(raw) };
    } catch (_) { return { ...DEFAULT_RATES }; }
  }
  function saveRates(r) {
    userRatesInteracted = true;
    const k = nsKey(RATES_KEY);
    if (!k) return;
    try { localStorage.setItem(k, JSON.stringify(r)); } catch (_) {}
    scheduleCloudRatesPush();
  }
  function loadTeam() {
    const k = nsKey(TEAM_KEY);
    if (k) {
      try {
        const raw = localStorage.getItem(k);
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
    }
    return DEFAULT_TEAM.map((m, i) => ({ id: `tm-${i}`, name: m.name, cost: m.cost }));
  }
  function saveTeam(t) {
    userRatesInteracted = true;
    const k = nsKey(TEAM_KEY);
    if (!k) return;
    try {
      localStorage.setItem(k, JSON.stringify(t.map(m => ({ id: m.id, name: m.name, cost: m.cost }))));
    } catch (_) {}
    scheduleCloudRatesPush();
  }
  function loadDefaultMarkup() {
    const k = nsKey(MARKUP_KEY);
    if (!k) return 20;
    const v = parseFloat(localStorage.getItem(k));
    return (isNaN(v) || v < 0) ? 20 : v;
  }
  function saveDefaultMarkup(v) {
    const k = nsKey(MARKUP_KEY);
    if (!k) return;
    try { localStorage.setItem(k, String(v)); } catch (_) {}
  }
  function logQuote(record) {
    const augmented = { timestamp: new Date().toISOString(), ...record };
    const k = nsKey(LOG_KEY);
    if (k) {
      try {
        const raw = localStorage.getItem(k);
        const arr = raw ? JSON.parse(raw) : [];
        arr.push(augmented);
        const trimmed = arr.length > 500 ? arr.slice(-500) : arr;
        localStorage.setItem(k, JSON.stringify(trimmed));
      } catch (_) {}
    }
    // Fire-and-forget cloud append — never block quote generation.
    pushQuoteRow(augmented).catch(() => {});
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // SUPABASE CLOUD SYNC (CHUNK 3b — quote_rates + quotes log)
  // ═══════════════════════════════════════════════════════════════════════════

  // Debounced cloud push for rates/team: rapid edits coalesce into one upsert
  // with the final state.
  function scheduleCloudRatesPush() {
    clearTimeout(cloudRatesTimer);
    cloudRatesTimer = setTimeout(() => { pushRatesToCloud().catch(() => {}); }, 600);
  }

  async function fetchRatesFromCloud() {
    if (!window.sb) return null;
    const userId = await currentUserId();
    if (!userId) return null;
    try {
      const { data, error } = await window.sb
        .from('quote_rates')
        .select('rates, crew')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) { console.warn('[smartquote] rates cloud load:', error.message); return null; }
      return data || null;
    } catch (err) {
      console.warn('[smartquote] rates cloud load threw:', err?.message || err);
      return null;
    }
  }

  async function pushRatesToCloud() {
    if (!window.sb) return false;
    const userId = await currentUserId();
    if (!userId) return false;
    try {
      const crewPayload = team.map(m => ({ id: m.id, name: m.name, cost: m.cost }));
      const { error } = await window.sb
        .from('quote_rates')
        .upsert({ user_id: userId, rates: rates, crew: crewPayload }, { onConflict: 'user_id' });
      if (error) { console.warn('[smartquote] rates cloud save:', error.message); return false; }
      return true;
    } catch (err) {
      console.warn('[smartquote] rates cloud save threw:', err?.message || err);
      return false;
    }
  }

  // Reconcile rates+crew with cloud. Cloud wins if it has data and the user
  // hasn't typed yet. Else migrate local up.
  async function syncRatesFromCloud() {
    if (!window.sb) return;
    const cloud = await fetchRatesFromCloud();
    const hasCloud = cloud && (cloud.rates || (Array.isArray(cloud.crew) && cloud.crew.length > 0));

    if (hasCloud) {
      if (userRatesInteracted) return;  // race protection — user's in-flight save will push instead
      if (cloud.rates && typeof cloud.rates === 'object') {
        rates = { ...DEFAULT_RATES, ...cloud.rates };
        const rk = nsKey(RATES_KEY);
        if (rk) { try { localStorage.setItem(rk, JSON.stringify(rates)); } catch (_) {} }
      }
      if (Array.isArray(cloud.crew) && cloud.crew.length > 0) {
        team = cloud.crew.map((m, i) => ({
          id:   m.id || `tm-${i}-${Date.now()}`,
          name: String(m.name || 'Member'),
          cost: Math.max(0, parseFloat(m.cost) || 0),
        }));
        teamQtys = {};
        team.forEach((m, i) => { teamQtys[m.id] = DEFAULT_QTYS[i] ?? 0; });
        const tk = nsKey(TEAM_KEY);
        if (tk) {
          try {
            localStorage.setItem(tk, JSON.stringify(team.map(m => ({ id: m.id, name: m.name, cost: m.cost }))));
          } catch (_) {}
        }
      }
      // If modal is open, re-hydrate inputs + team rows to reflect cloud data.
      if (overlay && overlay.classList.contains('is-open')) {
        hydrateRates();
        renderTeam();
        recalcAll();
      }
    } else {
      // Cloud empty: migrate local up if anything saved under THIS user's
      // namespace. With per-user namespacing the dynastyDataOwner stamp guard
      // is no longer required — keys are structurally isolated per uid.
      const rk = nsKey(RATES_KEY);
      const tk = nsKey(TEAM_KEY);
      const hasLocal = (rk && !!localStorage.getItem(rk)) || (tk && !!localStorage.getItem(tk));
      if (hasLocal) pushRatesToCloud().catch(() => {});
    }
  }

  // ── Quote log: append one row to the cloud per quote generated ───────────
  async function pushQuoteRow(record) {
    if (!window.sb) return;
    const userId = await currentUserId();
    if (!userId) return;
    try {
      const { error } = await window.sb.from('quotes').insert({
        user_id:    userId,
        created_at: record.timestamp || new Date().toISOString(),
        method:     record.method     || 'unknown',
        quote_data: record,
      });
      if (error) console.warn('[smartquote] quote insert:', error.message);
    } catch (err) {
      console.warn('[smartquote] quote insert threw:', err?.message || err);
    }
  }

  // One-shot migration: if the cloud quotes table is empty for this user
  // AND localStorage has historic quotes, bulk-insert them. The cloud-count
  // gate naturally prevents re-migration on subsequent loads.
  async function migrateLogIfNeeded() {
    if (logMigrated || !window.sb) return;
    const userId = await currentUserId();
    if (!userId) return;
    // Per-user namespacing means LOG_KEY:${uid} can only contain THIS user's
    // history — no cross-account contamination possible at the read level.
    const k = nsKey(LOG_KEY);
    if (!k) { logMigrated = true; return; }
    let localLog;
    try {
      const raw = localStorage.getItem(k);
      localLog = raw ? JSON.parse(raw) : [];
    } catch (_) { localLog = []; }
    if (!Array.isArray(localLog) || localLog.length === 0) {
      logMigrated = true;  // nothing to migrate, never try again this session
      return;
    }
    try {
      const { count, error: countErr } = await window.sb
        .from('quotes')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', userId);
      if (countErr) { console.warn('[smartquote] log count check:', countErr.message); return; }
      if ((count || 0) > 0) { logMigrated = true; return; }   // cloud already has data — skip
      const rows = localLog.map(rec => ({
        user_id:    userId,
        created_at: rec.timestamp || new Date().toISOString(),
        method:     rec.method    || 'unknown',
        quote_data: rec,
      }));
      const { error: insertErr } = await window.sb.from('quotes').insert(rows);
      if (insertErr) { console.warn('[smartquote] log migration:', insertErr.message); return; }
      logMigrated = true;
      console.info(`[smartquote] migrated ${rows.length} historic quote(s) to cloud.`);
    } catch (err) {
      console.warn('[smartquote] log migration threw:', err?.message || err);
    }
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
  // ── Running Costs live context ────────────────────────────────────────────
  // Populated by readRunningCosts() on every modal open + before each crew
  // recalc, so quotes always reflect the latest Running Costs numbers.
  let runningCostsCtx = null;

  function readRunningCosts() {
    if (!window.RunningCosts || typeof window.RunningCosts.getDerived !== 'function') {
      runningCostsCtx = null;
      return;
    }
    const d = window.RunningCosts.getDerived();
    if (!d || !d.costPerDay || d.costPerDay <= 0) {
      runningCostsCtx = null;
      return;
    }
    const isSetUp = typeof window.RunningCosts.isSetUp === 'function'
      ? window.RunningCosts.isSetUp()
      : true;
    runningCostsCtx = {
      costPerDay:         d.costPerDay,
      targetProfitPerDay: d.targetProfitPerDay,
      marginTargetPct:    +d.marginTargetPct || 30,
      targetPerDay:       d.targetPerDay,
      isSetUp,
    };
  }

  function applyRunningCostsDefaults() {
    readRunningCosts();
    if (!runningCostsCtx) return;
    // Override the persisted SmartQuote rates with the live Running Costs
    // figures — but only the two that should track them. User can still edit
    // them per-quote; on next open they reset to Running Costs.
    rates.crewCost     = Math.round(runningCostsCtx.costPerDay);
    rates.profitTarget = Math.round(runningCostsCtx.targetProfitPerDay);
  }

  // ── Open / close ──────────────────────────────────────────────────────────
  function openModal() {
    // Clear any stale subtotal override from a previous session — it'll be
    // set fresh by handoffToPdf() if the user proceeds to Step 2.
    window.__smartQuoteOverride = null;
    rates = loadRates();
    team  = loadTeam();   // refresh from cache in case the cloud sync updated it
    teamQtys = {};
    team.forEach((m, i) => { teamQtys[m.id] = DEFAULT_QTYS[i] ?? 0; });
    applyRunningCostsDefaults();   // Running Costs wins
    lastMarkup = loadDefaultMarkup();
    hydrateRates();
    renderTeam();
    renderRcCards();
    recalcAll();
    overlay.classList.add('is-open');
    setTimeout(() => document.getElementById('sqBrickQty')?.focus(), 80);
    // Async: reconcile with cloud. Cloud wins unless the user has already
    // started editing (userRatesInteracted flag).
    syncRatesFromCloud().catch(() => {});
  }
  function closeModal() { overlay.classList.remove('is-open'); }
  openBtn.addEventListener('click', openModal);
  closeBtn?.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });

  // ── Deposit toggle (single instance, applies to whichever method generates) ─
  const depositReqEl  = document.getElementById('sqDepositRequired');
  const depositPctEl  = document.getElementById('sqDepositPct');
  const depositWrap   = document.querySelector('.sq-payment-options');
  const depositHelper = document.getElementById('sqPaymentHelper');

  function refreshDepositHelper() {
    if (!depositHelper) return;
    const required = depositReqEl?.checked ?? true;
    const pct = clampPct(parseFloat(depositPctEl?.value));
    depositWrap?.classList.toggle('sq-no-deposit', !required);
    if (!required) {
      depositHelper.textContent = 'No deposit. PDF will show "Full payment (100%) due on completion."';
    } else {
      const balance = 100 - pct;
      depositHelper.textContent = `PDF will show a ${pct}% deposit on acceptance, with the ${balance}% balance due on completion.`;
    }
  }
  function clampPct(v) {
    if (isNaN(v) || v < 0) return 30;
    if (v > 100) return 100;
    return v;
  }
  depositReqEl?.addEventListener('change', refreshDepositHelper);
  depositPctEl?.addEventListener('input',  refreshDepositHelper);
  refreshDepositHelper();

  // ── Render the Running Costs banner cards on both panes ───────────────────
  function renderRcCards() {
    const crewCard  = document.getElementById('sqCrewRcCard');
    const brickCard = document.getElementById('sqBrickRcCard');
    if (!runningCostsCtx) {
      const fallback = `<div class="sq-rc-prompt">
        <strong>Set up your Running Costs for your real numbers.</strong>
        Right now Smart Quote can&rsquo;t reach your real cost-per-day, so it&rsquo;s using fallback defaults you can edit below.
        <button type="button" class="sq-rc-prompt-btn" data-go-rc>Go to Running Costs &rarr;</button>
      </div>`;
      if (crewCard)  crewCard.innerHTML  = fallback;
      if (brickCard) brickCard.innerHTML = '';   // less noise on the per-brick pane
      return;
    }
    const c = runningCostsCtx;
    if (!c.isSetUp) {
      // Defaults compute but user hasn't committed — prompt them to make it real.
      const promptHtml = `<div class="sq-rc-prompt">
        <strong>Set up your Running Costs for your real numbers.</strong>
        These figures come from placeholder defaults &mdash; tap below to make them yours.
        <div class="sq-rc-prompt-stats">
          <span>Cost / day: <strong>${fmtRound(c.costPerDay)}</strong></span>
          <span>${Math.round(c.marginTargetPct)}% margin target: <strong>${fmtRound(c.targetPerDay)}/day</strong></span>
        </div>
        <button type="button" class="sq-rc-prompt-btn" data-go-rc>Go to Running Costs &rarr;</button>
      </div>`;
      if (crewCard)  crewCard.innerHTML  = promptHtml;
      if (brickCard) brickCard.innerHTML = promptHtml;
      return;
    }
    // Set up — show the real numbers nicely
    const realHtml = `<div class="sq-rc-real">
      <div class="sq-rc-real-main">
        <span class="sq-rc-real-lbl">Your real cost per day <span class="sq-hint-inline">(from Running Costs)</span></span>
        <span class="sq-rc-real-val">${fmtRound(c.costPerDay)}</span>
      </div>
      <div class="sq-rc-real-target">
        Target ${Math.round(c.marginTargetPct)}% margin &rarr; charge <strong>${fmtRound(c.targetPerDay)}/day</strong>
        (profit ${fmtRound(c.targetProfitPerDay)}/day)
      </div>
      <button type="button" class="sq-rc-edit-btn" data-go-rc>Update in Running Costs &rarr;</button>
    </div>`;
    if (crewCard) crewCard.innerHTML = realHtml;
    // For the per-brick reality check we just confirm the source — tighter.
    if (brickCard) brickCard.innerHTML = `<div class="sq-rc-mini">
      Using your real cost: <strong>${fmtRound(c.costPerDay)}/day</strong> &middot;
      ${Math.round(c.marginTargetPct)}% margin target &middot;
      <button type="button" class="sq-rc-mini-btn" data-go-rc>edit &rarr;</button>
    </div>`;
  }

  // "Go to Running Costs" — closes the modal and switches the top-nav tab.
  overlay.addEventListener('click', (e) => {
    const goBtn = e.target.closest?.('[data-go-rc]');
    if (!goBtn) return;
    closeModal();
    const rcTab = document.querySelector('.tab[data-site="__running__"]');
    if (rcTab) rcTab.click();
  });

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
    // Always re-read Running Costs so the traffic light reflects fresh numbers.
    readRunningCosts();
    renderRcCards();
    const days        = num(rcDaysEl);
    const cost        = rates.crewCost;
    const targetMargin = runningCostsCtx ? runningCostsCtx.marginTargetPct : 30;

    if (!days || days <= 0 || !quoteEx) {
      rcOutEl.innerHTML = '<p class="calc-hint" style="padding:0.5rem 0;text-align:center">Enter days above to see whether this quote actually profits.</p>';
      return;
    }
    const yourCost  = days * cost;
    const profit    = quoteEx - yourCost;
    const marginPct = quoteEx > 0 ? (profit / quoteEx) * 100 : 0;
    const profitDay = profit / days;
    // Price you'd need to charge to hit the margin target
    const targetPrice = cost > 0 && targetMargin < 100 ? yourCost / (1 - targetMargin / 100) : 0;

    let cls, headline, body;
    if (profit <= 0) {
      cls = 'red';
      headline = '⛔ WARNING — this quote does not cover your costs';
      body = `You&rsquo;ll lose <strong>${fmtRound(Math.abs(profit))}</strong> on this job (about <strong>${fmtRound(Math.abs(profitDay))}/day in the red</strong>). Your real cost is <strong>${fmtRound(cost)}/day</strong>. Re-check your brick rate or your days estimate &mdash; you&rsquo;d need to charge at least <strong>${fmtRound(yourCost)}</strong> to break even (<strong>${fmtRound(targetPrice)}</strong> to hit ${Math.round(targetMargin)}% margin).`;
    } else if (marginPct < targetMargin) {
      cls = 'amber';
      headline = `⚠ ${marginPct.toFixed(0)}% margin &mdash; under your ${Math.round(targetMargin)}% target`;
      body = `This job is about <strong>${days} day${days === 1 ? '' : 's'}</strong>. At <strong>${fmtRound(cost)}/day</strong> it costs you <strong>${fmtRound(yourCost)}</strong>. Your quote of <strong>${fmtRound(quoteEx)}</strong> makes <strong>${fmtRound(profit)} profit</strong> &mdash; only a <strong>${marginPct.toFixed(0)}% margin</strong> (${fmtRound(profitDay)}/day). Push the price to <strong>${fmtRound(targetPrice)}</strong> to hit your ${Math.round(targetMargin)}% target.`;
    } else {
      cls = 'green';
      headline = `✓ ${marginPct.toFixed(0)}% margin &mdash; hits your ${Math.round(targetMargin)}% target`;
      body = `This job is about <strong>${days} day${days === 1 ? '' : 's'}</strong>. At <strong>${fmtRound(cost)}/day</strong> it costs you <strong>${fmtRound(yourCost)}</strong>. Your quote of <strong>${fmtRound(quoteEx)}</strong> makes <strong>${fmtRound(profit)} profit</strong> &mdash; a <strong>${marginPct.toFixed(0)}% margin</strong> (${fmtRound(profitDay)}/day), on or above your ${Math.round(targetMargin)}% target.`;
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
    // Always re-read Running Costs so quotes reflect any updates made between opens.
    readRunningCosts();
    const days        = num(crDays);
    const splitSum    = teamCostPerDay();           // 0 unless user opened the split-crew section and added qtys
    const usingSplit  = splitSum > 0;
    const rcCost      = runningCostsCtx ? runningCostsCtx.costPerDay : null;
    // Real cost/day from Running Costs is the default; split-crew overrides
    // only when the user has actually set a quantity > 0.
    const costPerDay  = usingSplit ? splitSum : (rcCost != null ? rcCost : (rates.crewCost || 3500));
    const profPerDay  = num(crProfit, rates.profitTarget);
    const cost        = days * costPerDay;
    const profit      = days * profPerDay;
    const labourSub   = cost + profit;
    const matSub      = sumMaterials('crew');
    const sub         = labourSub + matSub;
    const gst         = sub * 0.10;
    const total       = sub + gst;
    // Margin on labour (materials pass through at their own markup).
    const labourMarginPct = labourSub > 0 ? (profit / labourSub) * 100 : 0;
    return { days, costPerDay, profPerDay, usingSplit, splitSum,
             cost, profit, labourSub, matSub, sub, gst, total, labourMarginPct,
             rcCostPerDay: rcCost,
             teamSnapshot: team.map(m => ({ id: m.id, name: m.name, cost: m.cost, qty: teamQtys[m.id] || 0 })) };
  }
  function recalcCrew() {
    const r = calcCrew();
    refreshMaterialsFoot('crew');
    renderRcCards();   // banner reflects latest Running Costs

    setText('sqCrCostOut',   fmt(r.cost));
    setText('sqCrProfitOut', fmt(r.profit));
    setText('sqCrSub',       fmtRound(r.sub));
    setText('sqCrGst',       fmt(r.gst));
    setText('sqCrTotal',     fmtRound(r.total));

    // Margin pill alongside profit
    const marginEl = document.getElementById('sqCrMarginPct');
    if (marginEl) {
      if (r.labourSub > 0) {
        marginEl.textContent = `(${r.labourMarginPct.toFixed(0)}% margin)`;
      } else {
        marginEl.textContent = '';
      }
    }

    // Cost label: clarify which cost/day is in play
    const costLbl = document.getElementById('sqCrCostLbl');
    if (costLbl) {
      costLbl.innerHTML = r.usingSplit
        ? `Your cost (days &times; split-crew <strong>${fmtRound(r.costPerDay)}/day</strong>)`
        : `Your cost (days &times; real <strong>${fmtRound(r.costPerDay)}/day</strong>)`;
    }

    // Profit-target hint: show what hits the RC margin target
    const profHint = document.getElementById('sqCrProfitHint');
    if (profHint && runningCostsCtx) {
      profHint.textContent = `(${Math.round(runningCostsCtx.marginTargetPct)}% margin = ${fmtRound(runningCostsCtx.targetProfitPerDay)}/day)`;
    } else if (profHint) {
      profHint.textContent = '';
    }

    const sum = document.getElementById('sqCrSummary');
    if (sum) {
      if (!r.days || r.days <= 0) {
        sum.textContent = 'Enter the number of days to see your quote.';
      } else if (r.costPerDay <= 0) {
        sum.textContent = 'Set up Running Costs (or add team quantities) to compute your cost per day.';
      } else {
        const matNote   = r.matSub > 0 ? ` + <strong>${fmtRound(r.matSub)}</strong> materials` : '';
        const splitNote = r.usingSplit ? ' <em>(split-crew override)</em>' : '';
        sum.innerHTML = `<strong>${r.days} day${r.days === 1 ? '' : 's'}.</strong> Crew costs you <strong>${fmtRound(r.cost)}</strong> (${fmtRound(r.costPerDay)}/day${splitNote})${matNote}. Quote <strong>${fmtRound(r.sub)}</strong> ex GST to make <strong>${fmtRound(r.profit)} profit</strong> &mdash; a <strong>${r.labourMarginPct.toFixed(0)}% margin</strong>.`;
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
      let calc, specialLines, quoteEx, estimatedDays = null;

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
        if (days > 0) estimatedDays = days;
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
        // Hourly has no "days" field — leave null so AI estimates as before.

      } else { // crew
        calc = calcCrew();
        quoteEx = calc.sub;
        if (calc.days > 0) estimatedDays = calc.days;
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
      const depositRequired = depositReqEl?.checked ?? true;
      const depositPct = depositRequired ? clampPct(parseFloat(depositPctEl?.value)) : 0;
      handoffToPdf(quoteEx, specialLines.join('\n'), method, estimatedDays, depositRequired, depositPct);
    });
  });

  function snapshotMaterials(method) {
    return materials[method].map(m => ({ name: m.name, cost: m.cost, markup: m.markup, lineTotal: matLineTotal(m) }));
  }

  function handoffToPdf(quoteEx, specialText, method, estimatedDays, depositRequired, depositPct) {
    closeModal();
    const qgOverlay = document.getElementById('quoteGenOverlay');
    if (!qgOverlay) {
      alert('Quote Generator not available — please refresh the page and try again.');
      return;
    }
    // Quote Generator exposes window.QuoteGen.open() — call it directly so
    // we don't bounce off the header button (which now opens THIS modal).
    if (window.QuoteGen && typeof window.QuoteGen.open === 'function') {
      window.QuoteGen.open();
    } else {
      qgOverlay.classList.add('is-open');
    }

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

      // ── Set the subtotal override AFTER all dispatched events have run ─────
      // calcQuote() in quotegen.js reads window.__smartQuoteOverride.subtotal
      // and uses it verbatim, so the PDF total can never drift from what the
      // calculator showed — regardless of saved rates, dim-mode quirks, or
      // form state that might otherwise sneak into the recompute.
      //
      // estimatedDays (when set) forces the AI to use the user's own duration
      // in the LABOUR ESTIMATE section, instead of inventing one from brick
      // count and lay rate.
      window.__smartQuoteOverride = {
        subtotal:        Math.round(quoteEx * 100) / 100,
        method:          method || null,
        source:          'smartquote',
        estimatedDays:   estimatedDays > 0 ? estimatedDays : null,
        depositRequired: depositRequired !== false,
        depositPct:      (depositRequired === false) ? 0 : (depositPct || 30),
      };
    }, 120);
  }

  // Initial hydrate, render team, render materials, recalc
  hydrateRates();
  renderTeam();
  recalcAll();

  // ── Auth-state hook: eager cloud sync + one-shot log migration ────────────
  // Mirrors runningcosts.js. Keeps the localStorage cache warm so when the
  // user opens Smart Quote the rates+crew are already current.
  if (window.sb && typeof window.sb.auth?.onAuthStateChange === 'function') {
    window.sb.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        cachedUserId = null;
        userRatesInteracted = false;
        logMigrated = false;
        return;
      }
      if (session?.user?.id) {
        cachedUserId = session.user.id;
        syncRatesFromCloud().catch(() => {});
        migrateLogIfNeeded().catch(() => {});
      }
    });
    // Catch the "session already restored at script load" case — onAuthStateChange
    // may have fired before we subscribed.
    syncRatesFromCloud().catch(() => {});
    migrateLogIfNeeded().catch(() => {});
  }
})();
