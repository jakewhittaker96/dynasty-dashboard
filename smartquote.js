'use strict';

// ── Smart Quote / Pricing Calculator ──────────────────────────────────────────
// Three methods (Per Brick + Extras, Hourly, Crew Cost + Profit) sharing one
// modal. All rates editable + persisted to localStorage so each brickie's price
// sheet sticks between sessions. Every saved quote is logged to dynastyQuoteLog
// for future analysis. PDF handoff feeds the existing Quote Generator.

(function initSmartQuote() {
  const overlay  = document.getElementById('smartQuoteOverlay');
  const openBtn  = document.getElementById('btnSmartQuote');
  const closeBtn = document.getElementById('smartQuoteClose');
  if (!overlay || !openBtn) return;

  const RATES_KEY = 'dynastySmartQuoteRates';
  const LOG_KEY   = 'dynastyQuoteLog';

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
    crewCost:   3500.00,
    profitTarget:1000.00,
  };

  // Definition of every extra line — single source of truth for the rendered
  // rows and the calculation.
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

  // ── Rates load / save ─────────────────────────────────────────────────────
  function loadRates() {
    try {
      const raw = localStorage.getItem(RATES_KEY);
      if (!raw) return { ...DEFAULT_RATES };
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_RATES, ...parsed };
    } catch (_) {
      return { ...DEFAULT_RATES };
    }
  }
  function saveRates(rates) {
    try { localStorage.setItem(RATES_KEY, JSON.stringify(rates)); }
    catch (_) { /* localStorage may be disabled — calculator still works in-memory */ }
  }
  let rates = loadRates();

  // ── Quote log ─────────────────────────────────────────────────────────────
  function logQuote(record) {
    try {
      const raw = localStorage.getItem(LOG_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      arr.push({ timestamp: new Date().toISOString(), ...record });
      // Cap the log so it doesn't grow without bound (keep last 500)
      const trimmed = arr.length > 500 ? arr.slice(-500) : arr;
      localStorage.setItem(LOG_KEY, JSON.stringify(trimmed));
    } catch (_) { /* ignore */ }
  }

  // ── Formatting ────────────────────────────────────────────────────────────
  const fmt = (n) => '$' + (Math.round((+n || 0) * 100) / 100).toLocaleString('en-AU', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  const fmtRound = (n) => '$' + Math.round(+n || 0).toLocaleString('en-AU');
  const num = (el, def = 0) => {
    if (!el) return def;
    const v = parseFloat(el.value);
    return isNaN(v) ? def : v;
  };
  const int = (el, def = 0) => {
    if (!el) return def;
    const v = parseInt(el.value, 10);
    return isNaN(v) ? def : v;
  };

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

  // ── Persist rate edits on any change ──────────────────────────────────────
  overlay.addEventListener('input', (e) => {
    const t = e.target;
    if (t && t.classList && t.classList.contains('sq-rate') && t.dataset.rateKey) {
      const key = t.dataset.rateKey;
      const v = parseFloat(t.value);
      if (!isNaN(v) && v >= 0) {
        rates[key] = v;
        saveRates(rates);
        // Mirror rate change across all inputs sharing the same key
        overlay.querySelectorAll(`input.sq-rate[data-rate-key="${key}"]`).forEach(other => {
          if (other !== t) other.value = v;
        });
        // Brick storey rate echoed into the "active" input
        if (key === 'brickSingle' || key === 'brickTwo') syncBrickActiveRate();
      }
    }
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

  // ── Open / close ──────────────────────────────────────────────────────────
  function openModal() {
    rates = loadRates();
    hydrateRates();
    recalcAll();
    overlay.classList.add('is-open');
    setTimeout(() => document.getElementById('sqBrickQty')?.focus(), 80);
  }
  function closeModal() { overlay.classList.remove('is-open'); }
  openBtn.addEventListener('click', openModal);
  closeBtn?.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });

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

  // When the user edits the active per-brick rate, push that back into the
  // stored storey rate so it persists.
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

    const sub   = brickAmt + blockAmt + extrasTotal;
    const gst   = sub * 0.10;
    const total = sub + gst;

    return { storey, bricks, brickRate: rate, brickAmt, blocks, blockRate, blockAmt,
             extras, extrasTotal, sub, gst, total };
  }

  function recalcBrick() {
    const r = calcBrick();
    // Per-row totals
    EXTRAS.forEach(ex => {
      const cell = extrasEl?.querySelector(`[data-total="${ex.key}"]`);
      if (!cell) return;
      const amt = r.extras[ex.key].amount;
      cell.textContent = fmtRound(amt);
      cell.classList.toggle('sq-extra-total--zero', amt === 0);
    });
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

  // Hook all per-brick inputs (qty fields aren't .sq-rate so handle here)
  [brickQty, brickRate, blockQty].forEach(el => el?.addEventListener('input', recalcBrick));
  extrasEl?.addEventListener('input', recalcBrick);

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
    const sub      = tradeAmt + labAmt;
    const gst      = sub * 0.10;
    const total    = sub + gst;

    return { trades, tradeHrs: tHrs, tradeRate: tRate, tradeAmt,
             labs, labHrs: lHrs, labRate: lRate, labAmt,
             sub, gst, total };
  }
  function recalcHourly() {
    const r = calcHourly();
    setText('sqHrTradeAmt', fmt(r.tradeAmt));
    setText('sqHrLabAmt',   fmt(r.labAmt));
    setText('sqHrSub',      fmt(r.sub));
    setText('sqHrGst',      fmt(r.gst));
    setText('sqHrTotal',    fmtRound(r.total));
  }
  [hrTrades, hrTradeHrs, hrLabs, hrLabHrs].forEach(el => el?.addEventListener('input', recalcHourly));

  // ═══════════════════════════════════════════════════════════════════════════
  // METHOD 3 — CREW COST + PROFIT
  // ═══════════════════════════════════════════════════════════════════════════
  const crDays   = document.getElementById('sqCrDays');
  const crCost   = document.getElementById('sqCrCost');
  const crProfit = document.getElementById('sqCrProfit');

  function calcCrew() {
    const days       = num(crDays);
    // Read crew cost / profit live from the per-quote inputs (they share data-rate-key
    // so storage stays in sync, but a user may bump these for split-crew days).
    const costPerDay = num(crCost, rates.crewCost);
    const profPerDay = num(crProfit, rates.profitTarget);
    const cost   = days * costPerDay;
    const profit = days * profPerDay;
    const sub    = cost + profit;
    const gst    = sub * 0.10;
    const total  = sub + gst;
    return { days, costPerDay, profPerDay, cost, profit, sub, gst, total };
  }
  function recalcCrew() {
    const r = calcCrew();
    setText('sqCrCostOut',   fmt(r.cost));
    setText('sqCrProfitOut', fmt(r.profit));
    setText('sqCrSub',       fmtRound(r.sub));
    setText('sqCrGst',       fmt(r.gst));
    setText('sqCrTotal',     fmtRound(r.total));
    const sum = document.getElementById('sqCrSummary');
    if (sum) {
      if (!r.days || r.days <= 0) {
        sum.textContent = 'Enter the number of days to see your quote.';
      } else {
        sum.innerHTML = `<strong>${r.days} day${r.days === 1 ? '' : 's'}.</strong> Costs you <strong>${fmtRound(r.cost)}</strong>. Quote <strong>${fmtRound(r.sub)}</strong> ex GST to make <strong>${fmtRound(r.profit)} profit</strong> (${fmtRound(r.profPerDay)}/day).`;
      }
    }
  }
  [crDays, crCost, crProfit].forEach(el => el?.addEventListener('input', recalcCrew));

  // ═══════════════════════════════════════════════════════════════════════════
  // RECALC EVERYTHING (e.g. on open, or after rate edit that affects many panes)
  // ═══════════════════════════════════════════════════════════════════════════
  function recalcAll() { recalcBrick(); recalcHourly(); recalcCrew(); }

  // Also recalc whenever a rate is edited (rates affect every pane)
  overlay.addEventListener('input', (e) => {
    if (e.target?.classList?.contains('sq-rate')) {
      // The mirror handler above will have already updated; trigger recalc.
      recalcAll();
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // PDF HANDOFF (each pane has its own button — pre-fills existing Quote Gen)
  // ═══════════════════════════════════════════════════════════════════════════
  overlay.querySelectorAll('button[data-pdf]').forEach(btn => {
    btn.addEventListener('click', () => {
      const method = btn.dataset.pdf;
      let calc, special, quoteEx;
      if (method === 'brick') {
        calc = calcBrick();
        quoteEx = calc.sub;
        const lines = [
          `Smart Quote — Per Brick + Extras`,
          `${calc.bricks.toLocaleString()} bricks @ ${fmt(calc.brickRate)} (${calc.storey === 'double' ? 'two storey' : 'single storey'}) = ${fmtRound(calc.brickAmt)}`,
        ];
        if (calc.blocks > 0) lines.push(`${calc.blocks.toLocaleString()} blocks @ ${fmt(calc.blockRate)} = ${fmtRound(calc.blockAmt)}`);
        EXTRAS.forEach(ex => {
          const e = calc.extras[ex.key];
          if (e.qty > 0) {
            const plain = ex.label.replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>');
            lines.push(`${plain}: ${e.qty} × ${fmt(e.rate)} = ${fmtRound(e.amount)}`);
          }
        });
        special = lines.join('\n');

        // Reality check snapshot for the log
        const days = num(rcDaysEl);
        const rc = days > 0 ? {
          days,
          crewCost: rates.crewCost,
          profitTarget: rates.profitTarget,
          yourCost: days * rates.crewCost,
          profit: quoteEx - (days * rates.crewCost),
          profitPerDay: (quoteEx - (days * rates.crewCost)) / days,
        } : null;
        logQuote({ method: 'brick', inputs: calc, realityCheck: rc, quoteExGst: quoteEx });

      } else if (method === 'hourly') {
        calc = calcHourly();
        quoteEx = calc.sub;
        const lines = [`Smart Quote — Hourly`];
        if (calc.trades > 0 && calc.tradeHrs > 0) {
          lines.push(`${calc.trades} tradesmen × ${calc.tradeHrs}h × ${fmt(calc.tradeRate)}/h = ${fmtRound(calc.tradeAmt)}`);
        }
        if (calc.labs > 0 && calc.labHrs > 0) {
          lines.push(`${calc.labs} labourers × ${calc.labHrs}h × ${fmt(calc.labRate)}/h = ${fmtRound(calc.labAmt)}`);
        }
        special = lines.join('\n');
        logQuote({ method: 'hourly', inputs: calc, quoteExGst: quoteEx });

      } else { // crew
        calc = calcCrew();
        quoteEx = calc.sub;
        special = [
          `Smart Quote — Crew Cost + Profit`,
          `${calc.days} days × ${fmtRound(calc.costPerDay)}/day crew cost = ${fmtRound(calc.cost)}`,
          `${calc.days} days × ${fmtRound(calc.profPerDay)}/day profit = ${fmtRound(calc.profit)}`,
        ].join('\n');
        logQuote({ method: 'crew', inputs: calc, quoteExGst: quoteEx });
      }

      if (!quoteEx || quoteEx <= 0) {
        alert('Enter some numbers first — the quote is currently $0.');
        return;
      }
      handoffToPdf(quoteEx, special);
    });
  });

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

    // Pre-fill once the QG modal has animated in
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

  // ── Small helper ──────────────────────────────────────────────────────────
  function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  // Initial hydrate & calc (so a closed modal still has correct stored values
  // if any other code reads them later)
  hydrateRates();
  recalcAll();
})();
