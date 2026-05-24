'use strict';

// ── Smart Quote / Crew Cost Calculator ────────────────────────────────────────
// Pricing engine: takes crew + job inputs, returns the price you should actually
// charge based on loaded crew costs and labour multipliers. Additive — does not
// touch the existing Quote PDF generator, just feeds numbers into it on request.

(function initSmartQuote() {
  const overlay  = document.getElementById('smartQuoteOverlay');
  const openBtn  = document.getElementById('btnSmartQuote');
  const closeBtn = document.getElementById('smartQuoteClose');
  if (!overlay || !openBtn) return;

  const crewSel   = document.getElementById('sqCrew');
  const bricksInp = document.getElementById('sqBricks');
  const layInp    = document.getElementById('sqLayRate');
  const layHelp   = document.getElementById('sqLayRateHelper');
  const compSel   = document.getElementById('sqComplexity');
  const supplySel = document.getElementById('sqSupply');
  const matInp    = document.getElementById('sqMatCost');
  const matField  = document.getElementById('sqMatField');
  const contInp   = document.getElementById('sqContingency');
  const contPct   = document.getElementById('sqContPct');
  const runBtn    = document.getElementById('sqRunBtn');
  const resultsEl = document.getElementById('sqResults');
  const pdfBtn    = document.getElementById('sqPdfBtn');

  let lastResult = null;

  // ── Currency / number formatting ────────────────────────────────────────────
  const fmt = (n) => '$' + (Math.round(n * 100) / 100).toLocaleString('en-AU', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  const fmtRound = (n) => '$' + Math.round(n).toLocaleString('en-AU');

  // ── Open / close ────────────────────────────────────────────────────────────
  function openModal() {
    overlay.classList.add('is-open');
    setTimeout(() => bricksInp?.focus(), 80);
  }
  function closeModal() { overlay.classList.remove('is-open'); }

  openBtn.addEventListener('click', openModal);
  closeBtn?.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });

  // ── Crew change → adjust default daily lay rate ─────────────────────────────
  crewSel?.addEventListener('change', () => {
    const isFullCrew = crewSel.value === 'full';
    if (layInp) {
      layInp.value = isFullCrew ? 1000 : 500;
    }
    if (layHelp) {
      layHelp.textContent = isFullCrew
        ? 'Full crew default: 2 brickies × 500/day = 1,000/day. Adjust for your crew speed.'
        : 'Sub-crew default: 1 brickie × 500/day = 500/day (apprentice helps but doesn’t lay solo).';
    }
  });

  // ── Supply method change → enable/disable material cost input ───────────────
  supplySel?.addEventListener('change', () => {
    const opt = supplySel.options[supplySel.selectedIndex];
    const isClient = opt?.dataset?.supply === 'client';
    if (matInp) {
      matInp.disabled = isClient;
      if (isClient) matInp.value = '';
    }
    if (matField) matField.style.opacity = isClient ? '0.5' : '1';
  });

  // ── Contingency slider live label ───────────────────────────────────────────
  contInp?.addEventListener('input', () => {
    if (contPct) contPct.textContent = parseFloat(contInp.value).toFixed(contInp.value % 1 === 0 ? 0 : 1);
  });

  // ── Core calculation ────────────────────────────────────────────────────────
  function calculate() {
    const crewOpt   = crewSel.options[crewSel.selectedIndex];
    const dayRate   = parseFloat(crewOpt?.dataset?.rate || 0);
    const crewLabel = crewOpt?.value === 'full' ? 'Full crew' : 'Sub-crew';

    const bricks    = parseInt(bricksInp.value, 10) || 0;
    const layRate   = parseInt(layInp.value, 10)    || 500;
    const compMult  = parseFloat(compSel.value)     || 2.3;
    const compLabel = compSel.options[compSel.selectedIndex].text.split(' — ')[0];

    const supplyOpt   = supplySel.options[supplySel.selectedIndex];
    const supplyMult  = parseFloat(supplyOpt?.value || 1);
    const supplyKind  = supplyOpt?.dataset?.supply || 'client';
    const supplyLabel = supplyOpt?.text.split(' — ')[0];
    const clientSupplies = supplyKind === 'client';

    const matCost = clientSupplies ? 0 : (parseFloat(matInp.value) || 0);
    const contPctVal = parseFloat(contInp.value) || 7.5;

    if (bricks <= 0) {
      resultsEl.innerHTML = '<p class="sq-warning">Enter a brick / block count to calculate.</p>';
      pdfBtn.hidden = true;
      return null;
    }

    // Days estimate (always round up — you don't part-day a crew)
    const days = Math.max(1, Math.ceil(bricks / layRate));

    // Labour
    const baseLabourCost = days * dayRate;          // raw cost to you
    let chargedLabour    = baseLabourCost * compMult;

    // Floor rule: charged labour must never dip below cost
    const belowFloor = chargedLabour < baseLabourCost;
    if (belowFloor) chargedLabour = baseLabourCost;

    // Materials
    const markedUpMaterials = matCost * supplyMult;

    // Subtotal → contingency → GST
    const subtotalPreContingency = chargedLabour + markedUpMaterials;
    const contingencyAmt = subtotalPreContingency * (contPctVal / 100);
    const quoteExGst = subtotalPreContingency + contingencyAmt;
    const gst        = quoteExGst * 0.10;
    const totalIncGst = quoteExGst + gst;

    // Your real cost + profit
    const yourCost = baseLabourCost + matCost;
    const profit   = quoteExGst - yourCost;
    const marginPct = quoteExGst > 0 ? (profit / quoteExGst) * 100 : 0;

    return {
      crewLabel, dayRate, bricks, layRate, days,
      compLabel, compMult,
      supplyLabel, supplyMult, clientSupplies,
      matCost, markedUpMaterials,
      baseLabourCost, chargedLabour, belowFloor,
      contPctVal, contingencyAmt,
      subtotalPreContingency, quoteExGst, gst, totalIncGst,
      yourCost, profit, marginPct,
    };
  }

  // ── Render results ──────────────────────────────────────────────────────────
  function render(r) {
    if (!r) return;
    const profitColour = r.profit < 0 ? '#f87171' : '#4ade80';

    const warningBlock = r.belowFloor
      ? `<div class="sq-warning">⚠ Charged labour fell below your day-rate cost floor. The quote has been raised to the floor — do not quote any lower than this.</div>`
      : '';

    const matLine = r.clientSupplies
      ? `<div class="sq-row"><span class="sq-row-lbl">Materials</span><span class="sq-row-val">Client supplies</span></div>`
      : `<div class="sq-row"><span class="sq-row-lbl">Materials (×${r.supplyMult.toFixed(2)} markup)</span><span class="sq-row-val">${fmt(r.markedUpMaterials)}</span></div>`;

    resultsEl.innerHTML = `
      <div class="sq-row sq-row--days">
        <span class="sq-row-lbl">Estimated days on site</span>
        <span class="sq-row-val">${r.days} day${r.days === 1 ? '' : 's'}</span>
      </div>
      <div class="sq-row sq-row--cost">
        <span class="sq-row-lbl">Your cost (day rate × days + raw materials)</span>
        <span class="sq-row-val">${fmt(r.yourCost)}</span>
      </div>
      <div class="sq-row">
        <span class="sq-row-lbl">Charged labour (×${r.compMult.toFixed(1)} ${r.compLabel.toLowerCase()})</span>
        <span class="sq-row-val">${fmt(r.chargedLabour)}</span>
      </div>
      ${matLine}
      <div class="sq-row">
        <span class="sq-row-lbl">Contingency (${r.contPctVal}%)</span>
        <span class="sq-row-val">${fmt(r.contingencyAmt)}</span>
      </div>

      <div class="sq-headline">
        <span class="sq-headline-lbl">Recommended quote (ex GST)</span>
        <div class="sq-headline-val">${fmtRound(r.quoteExGst)}</div>
      </div>

      <div class="sq-row">
        <span class="sq-row-lbl">GST (10%)</span>
        <span class="sq-row-val">${fmt(r.gst)}</span>
      </div>

      <div class="sq-total-row">
        <span class="sq-total-lbl">Total inc GST</span>
        <span class="sq-total-val">${fmtRound(r.totalIncGst)}</span>
      </div>

      <div class="sq-profit-row">
        <span class="sq-profit-lbl">Your profit on this job</span>
        <span><span class="sq-profit-val" style="color:${profitColour}">${fmtRound(r.profit)}</span><span class="sq-profit-margin">${r.marginPct.toFixed(1)}% margin</span></span>
      </div>

      <div class="sq-summary">
        This job should take about <strong>${r.days} day${r.days === 1 ? '' : 's'}</strong> and you should charge <strong>${fmtRound(r.quoteExGst)}</strong> ex GST (${fmtRound(r.totalIncGst)} inc GST) to make <strong>${fmtRound(r.profit)} profit</strong>.
      </div>

      ${warningBlock}
    `;

    pdfBtn.hidden = false;
  }

  // ── Run button ──────────────────────────────────────────────────────────────
  runBtn?.addEventListener('click', () => {
    lastResult = calculate();
    if (lastResult) render(lastResult);
  });

  // ── PDF handoff → open existing Quote Generator pre-filled ──────────────────
  pdfBtn?.addEventListener('click', () => {
    if (!lastResult) return;
    const r = lastResult;

    // Close this modal
    closeModal();

    // Open Quote Generator
    const qgOverlay = document.getElementById('quoteGenOverlay');
    const qgBtn     = document.getElementById('btnGenerateQuote');
    if (!qgOverlay) {
      alert('Quote Generator not available — please load the dashboard fresh and try again.');
      return;
    }

    // Reuse Quote Generator's open flow so its init runs (rate prefill etc.)
    if (qgBtn) qgBtn.click();
    else qgOverlay.classList.add('is-open');

    // Pre-fill fields after open animation
    setTimeout(() => {
      // Job type → Other so the rate becomes effectively a lump-sum per "unit"
      const jobType = document.getElementById('qg_jobtype');
      if (jobType) {
        jobType.value = 'Other';
        jobType.dispatchEvent(new Event('change'));
      }

      // Switch to area mode and set area=1 so labour = 1 × rate = quoteExGst
      if (typeof window.qgSetDimMode === 'function') {
        try { window.qgSetDimMode('area'); } catch (_) {}
      }
      const areaInp = document.getElementById('qg_area');
      if (areaInp) areaInp.value = 1;

      // Rate = full ex-GST quote price (smart quote has already baked in
      // labour, materials, markup, and contingency)
      const rateInp = document.getElementById('qg_rate');
      if (rateInp) {
        rateInp.value = Math.round(r.quoteExGst * 100) / 100;
        rateInp.dispatchEvent(new Event('input'));
      }

      // Materials toggle OFF — they're already inside the lump sum
      const matToggle = document.getElementById('qg_materials');
      if (matToggle && matToggle.checked) {
        matToggle.checked = false;
        matToggle.dispatchEvent(new Event('change'));
      }

      // GST toggle ON
      const gstToggle = document.getElementById('qg_gst');
      if (gstToggle && !gstToggle.checked) {
        gstToggle.checked = true;
        gstToggle.dispatchEvent(new Event('change'));
      }

      // Drop the breakdown into Special Requirements so it appears on the quote
      const special = document.getElementById('qg_special');
      if (special) {
        const lines = [
          `Smart Quote pricing breakdown (internal reference):`,
          `• ${r.crewLabel} @ ${fmtRound(r.dayRate)}/day × ${r.days} day${r.days === 1 ? '' : 's'} = ${fmtRound(r.baseLabourCost)} crew cost`,
          `• ${r.bricks.toLocaleString()} bricks @ ${r.layRate}/day lay rate`,
          `• Complexity: ${r.compLabel} (×${r.compMult.toFixed(1)} labour multiplier)`,
          r.clientSupplies
            ? `• Client supplies materials`
            : `• Materials: ${fmtRound(r.matCost)} raw × ${r.supplyMult.toFixed(2)} markup = ${fmtRound(r.markedUpMaterials)}`,
          `• Contingency: ${r.contPctVal}% = ${fmtRound(r.contingencyAmt)}`,
        ];
        special.value = lines.join('\n');
      }
    }, 120);
  });

  // Initialise default helper text on first load
  if (layHelp) layHelp.textContent = 'Full crew default: 2 brickies × 500/day = 1,000/day. Adjust for your crew speed.';
})();
