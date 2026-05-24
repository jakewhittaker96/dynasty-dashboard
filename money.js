'use strict';

// ── "How Am I Travelling" Money screen ────────────────────────────────────────
// Plain-English money view for a non-tech bricklayer. Combines the MYOB
// historical snapshot (myob-seed.js) with live dynastyJobs from localStorage.
// No jargon. Big numbers. Mobile-first.
//
// Additive — does NOT modify myjobs.js, ServiceM8, or Xero behaviour.

(function () {

  const esc = s => (typeof escHtml === 'function')
    ? escHtml(s)
    : String(s == null ? '' : s)
        .replace(/&/g,'&amp;').replace(/</g,'&lt;')
        .replace(/>/g,'&gt;').replace(/"/g,'&quot;');

  function money(n, opts) {
    const round = (opts && opts.round) ? Math.round(Number(n || 0)) : Number(n || 0);
    return '$' + round.toLocaleString('en-AU', {
      minimumFractionDigits: (opts && opts.round) ? 0 : 2,
      maximumFractionDigits: (opts && opts.round) ? 0 : 2,
    });
  }

  // ─── Data assembly ─────────────────────────────────────────────────────────
  // Build combined per-client totals from MYOB history + live dynasty jobs.
  // Client matching: case-insensitive, trimmed.
  function buildClientIndex() {
    const idx = new Map(); // key: lowercase trimmed name → { name, invoiced, owing }

    const myob = (typeof MYOB_HISTORY === 'object' && MYOB_HISTORY) ? MYOB_HISTORY : null;
    if (myob && Array.isArray(myob.clients)) {
      for (const row of myob.clients) {
        const key = String(row.c || '').trim().toLowerCase();
        if (!key) continue;
        idx.set(key, {
          name:     row.c,
          invoiced: Number(row.total || 0),   // inc-GST
          owing:    Number(row.owing || 0),
        });
      }
    }

    // Live dynasty jobs — only invoiced ones count toward totals.
    const dynastyJobs = (window.MyJobs && typeof window.MyJobs.list === 'function')
      ? window.MyJobs.list()
      : [];

    for (const j of dynastyJobs) {
      const invoiced = isInvoiced(j);
      if (!invoiced) continue;
      const key = String(j.clientName || '').trim().toLowerCase();
      if (!key) continue;
      const amt   = Number(j.quoteAmount || 0);
      const owing = jobOwing(j);
      const cur   = idx.get(key) || { name: j.clientName, invoiced: 0, owing: 0 };
      cur.invoiced += amt;
      cur.owing    += owing;
      idx.set(key, cur);
    }

    return idx;
  }

  function isInvoiced(j) {
    return j.status === 'Invoice Sent' || j.status === 'Paid' || j.status === 'In Progress' || j.status === 'Deposit Received';
  }

  // What's still owed on a single dynasty job — unpaid deposit + unpaid balance.
  function jobOwing(j) {
    let owe = 0;
    if (!j.depositPaid) owe += Number(j.depositAmount || 0);
    if (!j.balancePaid) owe += Number(j.balanceAmount || j.quoteAmount || 0);
    // If both unpaid and balance/deposit haven't been split, fall back to quote
    if (!j.depositPaid && !j.balancePaid && !j.depositAmount && !j.balanceAmount) {
      owe = Number(j.quoteAmount || 0);
    }
    return Math.max(0, owe);
  }

  function buildTotals(idx) {
    let invoiced = 0, owing = 0;
    for (const v of idx.values()) {
      invoiced += v.invoiced;
      owing    += v.owing;
    }
    return {
      invoiced,
      owing,
      collected: Math.max(0, invoiced - owing),
    };
  }

  // ─── Render ────────────────────────────────────────────────────────────────
  function render() {
    const root = document.getElementById('viewMoney');
    if (!root) return;

    const idx     = buildClientIndex();
    const totals  = buildTotals(idx);
    const clients = [...idx.values()];

    const oweRows = clients
      .filter(c => c.owing > 0.005)
      .sort((a, b) => b.owing - a.owing);
    const topRows = clients
      .filter(c => c.invoiced > 0)
      .sort((a, b) => b.invoiced - a.invoiced)
      .slice(0, 5);

    root.innerHTML = `
      <section class="money-screen">

        <!-- Hero line -->
        <div class="money-hero">
          You've invoiced
          <span class="money-hero-num">${money(totals.invoiced, { round: true })}</span>
          and collected
          <span class="money-hero-num money-hero-num--good">${money(totals.collected, { round: true })}</span>.
          ${totals.owing > 0
            ? `You're still owed <span class="money-hero-num money-hero-num--bad">${money(totals.owing, { round: true })}</span>.`
            : `<span class="money-hero-num money-hero-num--good">You're all paid up!</span>`}
        </div>

        <!-- Three big stat cards -->
        <div class="money-stat-grid">
          <div class="money-stat money-stat--invoiced">
            <div class="money-stat-label">Total Invoiced</div>
            <div class="money-stat-value">${money(totals.invoiced, { round: true })}</div>
            <div class="money-stat-sub">all the work you've billed</div>
          </div>
          <div class="money-stat money-stat--collected">
            <div class="money-stat-label">Collected</div>
            <div class="money-stat-value">${money(totals.collected, { round: true })}</div>
            <div class="money-stat-sub">money in the bank</div>
          </div>
          <div class="money-stat money-stat--owed">
            <div class="money-stat-label">Still Owed to You</div>
            <div class="money-stat-value">${money(totals.owing, { round: true })}</div>
            <div class="money-stat-sub">${oweRows.length === 0 ? 'nothing outstanding' : `${oweRows.length} client${oweRows.length===1?'':'s'} to chase`}</div>
          </div>
        </div>

        <!-- Who owes you money -->
        <div class="money-section">
          <div class="money-section-head">
            <h2 class="money-section-title">Who Owes You Money</h2>
            ${oweRows.length > 0
              ? `<div class="money-section-total">Total outstanding: <strong>${money(totals.owing, { round: true })}</strong></div>`
              : ''}
          </div>
          ${oweRows.length === 0
            ? `<div class="money-empty">&#10003; Nobody owes you anything right now. Nice one.</div>`
            : `<div class="money-list">
                 ${oweRows.map(c => `
                   <div class="money-row" data-client="${esc(c.name)}" data-owing="${c.owing.toFixed(2)}">
                     <div class="money-row-main">
                       <div class="money-row-name">${esc(c.name)}</div>
                       <div class="money-row-amt">${money(c.owing)}</div>
                     </div>
                     <button class="chase-btn money-chase-btn" data-action="chase">Chase</button>
                   </div>`).join('')}
               </div>`}
        </div>

        <!-- Best clients -->
        <div class="money-section">
          <div class="money-section-head">
            <h2 class="money-section-title">Your Best Clients</h2>
          </div>
          <p class="money-section-hint">These are the clients who've given you the most work.</p>
          ${topRows.length === 0
            ? `<div class="money-empty">No client history yet.</div>`
            : `<ol class="money-rank">
                 ${topRows.map((c, i) => `
                   <li class="money-rank-row">
                     <span class="money-rank-num">${i + 1}</span>
                     <span class="money-rank-name">${esc(c.name)}</span>
                     <span class="money-rank-amt">${money(c.invoiced, { round: true })}</span>
                   </li>`).join('')}
               </ol>`}
        </div>

        <p class="money-footnote">
          Historical totals imported from MYOB
          (${esc((typeof MYOB_HISTORY === 'object' && MYOB_HISTORY && MYOB_HISTORY.period) || '')}).
          New jobs you add in Dynasty are tracked live from here on.
        </p>

      </section>`;

    // Chase button handlers
    root.querySelectorAll('button[data-action="chase"]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const row    = btn.closest('.money-row');
        const client = row?.dataset.client || '';
        const owing  = Number(row?.dataset.owing || 0);
        chase(client, owing, btn);
      });
    });
  }

  function chase(clientName, amount, btn) {
    const msg = `Hi ${clientName || 'there'}, just following up on the outstanding balance of ${money(amount)}. Please get in touch to arrange payment. Thanks.`;
    copyText(msg, btn);
  }

  function copyText(text, srcBtn) {
    const done = () => {
      if (!srcBtn) return;
      const orig = srcBtn.textContent;
      srcBtn.textContent = 'Copied ✓';
      srcBtn.classList.add('chase-btn--done');
      setTimeout(() => {
        srcBtn.textContent = orig;
        srcBtn.classList.remove('chase-btn--done');
      }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }
  function fallbackCopy(text, cb) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch {}
    document.body.removeChild(ta); cb && cb();
  }

  window.Money = { render };
})();
