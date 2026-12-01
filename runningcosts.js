'use strict';

// ── Running Costs ─────────────────────────────────────────────────────────────
// Works out a bricklayer's TRUE cost-per-day to run their business, and the
// price they need to charge to hit their target margin (default 30%). Plain
// English, mobile-first, big numbers. Persisted to localStorage so the brickie
// fills it in once. Smart Quote's reality check reads from here.
//
// Storage key: dynastyRunningCosts (only written after first user edit, so
// Smart Quote can detect "set up" vs "not set up").

(function initRunningCosts() {
  const KEY = 'dynastyRunningCosts';
  // Australian super guarantee: 12% from 1 July 2025. Stored on state so the
  // user can override and the next rate change doesn't require a code edit.
  const DEFAULT_SUPER_PCT     = 12;
  // Workcover + income protection: real premiums vary a lot by employer, so
  // this is also on state and editable in the UI.
  const DEFAULT_WORKCOVER_PCT = 8.6;

  // The placeholder defaults the user starts with — their real numbers as
  // provided. They'll tweak these to match their actual business.
  const DEFAULTS = {
    workingYear: {
      annualLeaveWeeks: 4,
      sickDays:        10,
      publicHolidays:  10,
      rainedDays:      10,
    },
    team: [
      { id: 'p-0', name: 'Owner / Director',     annual: 90000,  superIncluded: false },
      { id: 'p-1', name: 'Tommy (supervisor)',   annual: 102048, superIncluded: true  },
      { id: 'p-2', name: 'Scott (supervisor)',   annual: 94660,  superIncluded: true  },
      { id: 'p-3', name: 'Henry (apprentice)',   annual: 47007,  superIncluded: false },
      { id: 'p-4', name: 'Jhy (apprentice)',     annual: 43868,  superIncluded: false },
      { id: 'p-5', name: 'Alex (apprentice)',    annual: 69264,  superIncluded: false },
    ],
    superPct:        DEFAULT_SUPER_PCT,
    workcoverPct:    DEFAULT_WORKCOVER_PCT,
    fixedCosts: [
      { id: 'f-0',  name: 'Public liability insurance',          annual: 2600 },
      { id: 'f-1',  name: 'Vehicle repayments',                  annual: 22000 },
      { id: 'f-2',  name: 'Vehicle registration',                annual: 5100 },
      { id: 'f-3',  name: 'Vehicle insurance',                   annual: 5500 },
      { id: 'f-4',  name: 'Vehicle maintenance / tyres / service', annual: 6000 },
      { id: 'f-5',  name: 'Fuel',                                annual: 20000 },
      { id: 'f-6',  name: 'Tolls',                               annual: 0 },
      { id: 'f-7',  name: 'Trailer rego / insurance / maintenance', annual: 600 },
      { id: 'f-8',  name: 'Tools / equipment maintenance',       annual: 5000 },
      { id: 'f-9',  name: 'Tools / equipment replacement',       annual: 12000 },
      { id: 'f-10', name: 'Tool / equipment insurance',          annual: 1000 },
      { id: 'f-11', name: 'Phone',                               annual: 1200 },
      { id: 'f-12', name: 'Internet',                            annual: 800 },
      { id: 'f-13', name: 'Office / yard rent',                  annual: 0 },
      { id: 'f-14', name: 'Bookkeeping',                         annual: 4620 },
      { id: 'f-15', name: 'Software',                            annual: 7200 },
      { id: 'f-16', name: 'Accounting',                          annual: 2000 },
      { id: 'f-17', name: 'Brickies network membership',         annual: 4800 },
      { id: 'f-18', name: 'Legal',                               annual: 1000 },
      { id: 'f-19', name: 'Advertising & signage',               annual: 4000 },
      { id: 'f-20', name: 'Recruitment',                         annual: 1000 },
      { id: 'f-21', name: 'Christmas party / team',              annual: 4000 },
    ],
    hoursPerDay:     8,
    marginTargetPct: 30,
  };

  let state;
  let pCounter = 100;   // for adding new people
  let fCounter = 100;   // for adding new fixed costs
  let rendered = false;

  // ── Persistence ───────────────────────────────────────────────────────────
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  // Shallow-merge a parsed blob with the defaults so new fields added later
  // don't break older saved data. Reused by load() AND the Supabase sync path
  // so both sources go through the same shape-cleaning pipeline.
  function applyDefaults(parsed) {
    const base = clone(DEFAULTS);
    if (!parsed || typeof parsed !== 'object') return base;
    if (parsed.workingYear)              base.workingYear = { ...base.workingYear, ...parsed.workingYear };
    if (Array.isArray(parsed.team))      base.team        = parsed.team;
    if (Array.isArray(parsed.fixedCosts)) base.fixedCosts = parsed.fixedCosts;
    if (parsed.hoursPerDay)              base.hoursPerDay     = +parsed.hoursPerDay || 8;
    if (parsed.marginTargetPct != null)  base.marginTargetPct = +parsed.marginTargetPct;
    if (parsed.superPct != null)         base.superPct        = +parsed.superPct;
    if (parsed.workcoverPct != null)     base.workcoverPct    = +parsed.workcoverPct;
    if (parsed.updatedAt != null)        base.updatedAt       = +parsed.updatedAt || 0;
    return base;
  }

  // ── Per-user namespacing (privacy fix) ────────────────────────────────────
  // Reads/writes use `${KEY}:${uid}` so two users on the same browser can
  // never read each other's cache. If no UID is set (no Supabase session),
  // load() returns defaults and save() is a no-op — meaning PIN-only or
  // logged-out sessions display empty data instead of cached data.
  function nsKey() {
    const uid = (typeof window.dynastyGetUid === 'function') ? window.dynastyGetUid() : null;
    return uid ? `${KEY}:${uid}` : null;
  }

  function load() {
    const k = nsKey();
    if (!k) return clone(DEFAULTS);
    try {
      const raw = localStorage.getItem(k);
      if (!raw) return clone(DEFAULTS);
      return applyDefaults(JSON.parse(raw));
    } catch (_) { return clone(DEFAULTS); }
  }

  // ── Save: localStorage cache (sync, instant) + debounced cloud push ───────
  // localStorage stays as the cache so synchronous reads from
  // window.RunningCosts.getDerived() (called by smartquote.js) always see the
  // latest data. The cloud push is debounced so a flurry of typing only
  // triggers ONE upsert at the end.
  let cloudSaveTimer = null;
  let userHasInteracted = false;
  function save() {
    userHasInteracted = true;
    const k = nsKey();
    if (!k) return;   // no UID = no save (and the screen showed empty anyway)
    // Stamp updatedAt so sync can resolve races: whichever side has the
    // newer timestamp wins. Without this, the periodic cloud fetch (via the
    // nav "Last updated" refresh or SIGNED_IN callback) overwrites freshly
    // added local rows with the older cloud snapshot.
    state.updatedAt = Date.now();
    try { localStorage.setItem(k, JSON.stringify(state)); } catch (_) {}
    clearTimeout(cloudSaveTimer);
    cloudSaveTimer = setTimeout(() => { pushToSupabase().catch(() => {}); }, 600);
  }
  function isSavedSetup() {
    const k = nsKey();
    if (!k) return false;
    try { return !!localStorage.getItem(k); } catch (_) { return false; }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // SUPABASE PER-USER STORAGE (CHUNK 3a — Running Costs only)
  // ═══════════════════════════════════════════════════════════════════════════
  // Strategy: localStorage stays as instant cache. Supabase is the source of
  // truth for sync across devices. Magic-link users get their data; PIN-only
  // users (no Supabase session) silently fall back to localStorage as before.

  let cachedUserId = null;

  async function currentUserId() {
    if (cachedUserId) return cachedUserId;
    if (!window.sb) return null;
    try {
      const { data: { session } } = await window.sb.auth.getSession();
      cachedUserId = session?.user?.id || null;
      return cachedUserId;
    } catch (_) { return null; }
  }

  async function fetchFromSupabase() {
    if (!window.sb) return null;
    const userId = await currentUserId();
    if (!userId) return null;
    try {
      const { data, error } = await window.sb
        .from('running_costs')
        .select('data')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) { console.warn('[runningcosts] cloud load:', error.message); return null; }
      return (data && data.data) || null;
    } catch (err) {
      console.warn('[runningcosts] cloud load threw:', err?.message || err);
      return null;
    }
  }

  async function pushToSupabase() {
    if (!window.sb || !state) return false;
    const userId = await currentUserId();
    if (!userId) return false;
    try {
      const { error } = await window.sb
        .from('running_costs')
        .upsert({ user_id: userId, data: state }, { onConflict: 'user_id' });
      if (error) { console.warn('[runningcosts] cloud save:', error.message); return false; }
      return true;
    } catch (err) {
      console.warn('[runningcosts] cloud save threw:', err?.message || err);
      return false;
    }
  }

  // Reconcile cloud vs local using updatedAt timestamps. The periodic
  // "Last updated" refresh in the nav re-enters this path, so we cannot let
  // cloud blindly overwrite local — a freshly added row (or any edit whose
  // 600ms cloud-push debounce hadn't fired before a reload) would vanish.
  // Rule: whichever side has the newer updatedAt wins. Ties and missing
  // timestamps default to trusting local, so saved user data always beats
  // defaults and cross-device cloud data only replaces local when it's
  // genuinely newer.
  async function syncFromSupabase() {
    if (!window.sb) return;
    const cloudData = await fetchFromSupabase();
    if (userHasInteracted) return;

    const localSaved = isSavedSetup();
    const localUpdatedAt = (state && +state.updatedAt) || 0;
    const cloudUpdatedAt = (cloudData && +cloudData.updatedAt) || 0;

    if (cloudData && cloudUpdatedAt > localUpdatedAt) {
      // Cloud is strictly newer — pull it down.
      state = applyDefaults(cloudData);
      const k = nsKey();
      if (k) {
        try { localStorage.setItem(k, JSON.stringify(state)); } catch (_) {}
      }
      if (rendered) { mountView(); refreshAll(); }
      return;
    }

    if (!cloudData && localSaved) {
      // Cloud empty + local has data under this user's namespace → one-shot
      // migration. With per-user namespacing, isSavedSetup() is true ONLY
      // for the current uid's namespaced key, so we can't accidentally
      // upload another user's cache under this account.
      state = state || load();
      pushToSupabase().catch(() => {});
      return;
    }

    if (cloudData && localSaved && localUpdatedAt > cloudUpdatedAt) {
      // Local is newer than cloud (e.g. a save happened while offline, or
      // the debounced push hadn't fired before the last reload). Push up.
      pushToSupabase().catch(() => {});
    }
  }

  // ── Formatting + small utils ──────────────────────────────────────────────
  const fmt = (n) => '$' + Math.round(+n || 0).toLocaleString('en-AU');
  const fmt2 = (n) => '$' + (Math.round((+n || 0) * 100) / 100).toLocaleString('en-AU', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  const escHtml = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  // ── Core computation ──────────────────────────────────────────────────────
  // Pure function — takes state, returns derived values. Kept pure so it can
  // be exercised by runningcosts.test.js without a DOM.
  function compute(st) {
    const wy = st.workingYear;
    const totalWeekdays = 52 * 5; // 260
    const leaveDays  = (+wy.annualLeaveWeeks || 0) * 5;
    const sickDays   = +wy.sickDays || 0;
    const pubDays    = +wy.publicHolidays || 0;
    const rainDays   = +wy.rainedDays || 0;
    const workingDays  = Math.max(1, totalWeekdays - leaveDays - sickDays - pubDays - rainDays);
    const workingWeeks = workingDays / 5;

    const superPct    = (st.superPct    != null) ? +st.superPct    : DEFAULT_SUPER_PCT;
    const workcoverPct = (st.workcoverPct != null) ? +st.workcoverPct : DEFAULT_WORKCOVER_PCT;

    let wages = 0, oncosts = 0;
    st.team.forEach(p => {
      const ann = +p.annual || 0;
      wages += ann;
      // Workcover is payable on gross wages regardless of whether the figure
      // the user typed is super-inclusive, so it always applies. The
      // checkbox controls super only. On a super-inclusive row we strip the
      // already-included super out of `ann` to get the base wage before
      // applying the workcover rate.
      if (p.superIncluded) {
        const baseWage = ann / (1 + superPct / 100);
        oncosts += baseWage * workcoverPct / 100;
      } else {
        oncosts += ann * superPct     / 100;
        oncosts += ann * workcoverPct / 100;
      }
    });

    const fixed = st.fixedCosts.reduce((s, f) => s + (+f.annual || 0), 0);
    const total = wages + oncosts + fixed;

    const hoursPerDay = +st.hoursPerDay || 8;
    const costPerDay   = total / workingDays;
    const costPerWeek  = costPerDay * 5;
    const costPerMonth = total / 12;
    const costPerYear  = total;
    const costPerHour  = costPerDay / hoursPerDay;

    const margin = (+st.marginTargetPct || 0) / 100;
    // To hit margin M: price = cost / (1 - M)
    const targetPerDay = margin >= 1 ? Infinity : costPerDay / (1 - margin);
    const targetProfitPerDay = targetPerDay - costPerDay;

    return { workingDays, workingWeeks, wages, oncosts, fixed, total,
             costPerDay, costPerWeek, costPerMonth, costPerYear, costPerHour,
             targetPerDay, targetProfitPerDay };
  }

  // ── Public API (consumed by app.js + smartquote.js) ───────────────────────
  window.RunningCosts = {
    render() {
      // Instant: show whatever localStorage has so the screen is never blank.
      state = load();
      mountView();
      refreshAll();
      // Async: reconcile with cloud. Cloud wins unless user has typed.
      syncFromSupabase().catch(() => {});
    },
    // Always returns computed values (from saved data if present, else from
    // the placeholder defaults). Smart Quote always uses these for accurate
    // numbers; it uses isSetUp() separately to decide whether to show the
    // "set this up properly" prompt.
    getDerived() {
      state = load();
      const c = compute(state);
      if (!c.costPerDay || c.costPerDay <= 0) return null;
      return {
        costPerDay:         c.costPerDay,
        targetProfitPerDay: c.targetProfitPerDay,
        marginTargetPct:    state.marginTargetPct,
        targetPerDay:       c.targetPerDay,
      };
    },
    // True once the user has saved at least one edit. Defaults still compute
    // before then, but the user hasn't yet committed to them as their own.
    isSetUp() { return isSavedSetup(); },
  };

  // ─────────────────────────────────────────────────────────────────────────
  // VIEW MARKUP
  // ─────────────────────────────────────────────────────────────────────────
  function teamRowHtml(p) {
    return `
      <div class="rc-person-row" data-person-id="${p.id}">
        <div class="rc-row-field rc-row-name">
          <label class="rc-row-lbl">Name / role</label>
          <input type="text" class="rc-input rc-person-name" placeholder="Their name" value="${escHtml(p.name)}" />
        </div>
        <div class="rc-row-field rc-row-money">
          <label class="rc-row-lbl">What you pay them per year</label>
          <div class="rc-money-wrap">
            <span class="rc-money-prefix">$</span>
            <input type="number" class="rc-input rc-person-annual" min="0" step="100" value="${p.annual || 0}" />
          </div>
        </div>
        <label class="rc-check">
          <input type="checkbox" class="rc-person-super" ${p.superIncluded ? 'checked' : ''} />
          <span>Super already included in this number</span>
        </label>
        <button type="button" class="rc-remove" aria-label="Remove this person">×</button>
      </div>
    `;
  }

  function fixedRowHtml(f) {
    return `
      <div class="rc-fixed-row" data-fixed-id="${f.id}">
        <input type="text" class="rc-input rc-fixed-name" placeholder="What is it?" value="${escHtml(f.name)}" />
        <div class="rc-money-wrap">
          <span class="rc-money-prefix">$</span>
          <input type="number" class="rc-input rc-fixed-annual" min="0" step="50" value="${f.annual || 0}" />
        </div>
        <span class="rc-suffix">/ year</span>
        <button type="button" class="rc-remove" aria-label="Remove this cost">×</button>
      </div>
    `;
  }

  function template() {
    return `
      <div class="rc-view">

        <!-- ── Intro ───────────────────────────────────────────── -->
        <div class="rc-intro">
          <h1 class="rc-title">Running Costs</h1>
          <p class="rc-sub">
            Most brickies have no idea what they actually cost to run a day &mdash; so they guess on quotes
            and work for next to nothing. Fill this in once. Dynasty works out your real number and what
            you need to charge to actually make money.
          </p>
        </div>

        <!-- ── Section 1: Your Working Year ──────────────────────── -->
        <details class="rc-section" open>
          <summary class="rc-section-summary">
            <span class="rc-section-num">1</span>
            <span class="rc-section-headings">
              <span class="rc-section-title">Your Working Year</span>
              <span class="rc-section-sub">You don&rsquo;t work 365 days. Take out weekends, holidays, sick days and rained-off days &mdash; what&rsquo;s left is what you actually earn money on.</span>
            </span>
            <span class="rc-section-toggle" aria-hidden="true">▾</span>
          </summary>
          <div class="rc-section-body">

            <div class="rc-year-fixed">
              <span class="rc-row-lbl">Weeks per year</span>
              <span class="rc-year-fixed-val">52</span>
            </div>

            <div class="rc-year-grid">
              <div class="rc-year-cell">
                <label class="rc-row-lbl">Annual leave (weeks)</label>
                <input type="number" class="rc-input" id="rcLeave" min="0" max="52" step="1" />
              </div>
              <div class="rc-year-cell">
                <label class="rc-row-lbl">Sick / personal days</label>
                <input type="number" class="rc-input" id="rcSick" min="0" step="1" />
              </div>
              <div class="rc-year-cell">
                <label class="rc-row-lbl">Public holidays</label>
                <input type="number" class="rc-input" id="rcPub" min="0" step="1" />
              </div>
              <div class="rc-year-cell">
                <label class="rc-row-lbl">Rained-off days</label>
                <input type="number" class="rc-input" id="rcRain" min="0" step="1" />
              </div>
            </div>

            <div class="rc-callout">
              <span class="rc-callout-lbl">You actually work about</span>
              <span class="rc-callout-val" id="rcWorkingDays">210</span>
              <span class="rc-callout-suffix">days a year</span>
              <p class="rc-callout-note">That&rsquo;s about <strong id="rcWorkingWeeks">42</strong> working weeks. Every dollar you need to earn this year has to come out of those days.</p>
            </div>
          </div>
        </details>

        <!-- ── Section 2: What You Pay Your Team ─────────────────── -->
        <details class="rc-section" open>
          <summary class="rc-section-summary">
            <span class="rc-section-num">2</span>
            <span class="rc-section-headings">
              <span class="rc-section-title">What You Pay Your Team</span>
              <span class="rc-section-sub">Everyone on the books, including you. Put in the full yearly cost.</span>
            </span>
            <span class="rc-section-toggle" aria-hidden="true">▾</span>
          </summary>
          <div class="rc-section-body">
            <p class="rc-help">
              For wages that <em>don&rsquo;t</em> already include super, Dynasty adds super on top.
              Workcover &amp; income protection is charged on every wage, whether super was baked in
              or not. If a wage already includes super, tick the box so we don&rsquo;t add it twice
              &mdash; we&rsquo;ll still apply workcover to the underlying wage.
            </p>

            <div class="rc-rates-grid">
              <div class="rc-rates-cell">
                <label class="rc-row-lbl" for="rcSuperPct">Super rate (%)</label>
                <input type="number" class="rc-input" id="rcSuperPct" min="0" max="30" step="0.1" />
                <span class="rc-rates-note">AU super guarantee &mdash; 12% from 1 Jul 2025.</span>
              </div>
              <div class="rc-rates-cell">
                <label class="rc-row-lbl" for="rcWorkcoverPct">Workcover + income protection (%)</label>
                <input type="number" class="rc-input" id="rcWorkcoverPct" min="0" max="30" step="0.1" />
                <span class="rc-rates-note">Your actual premium varies &mdash; check your renewal.</span>
              </div>
            </div>

            <div class="rc-person-rows" id="rcTeamRows"></div>
            <button type="button" class="rc-add-btn" id="rcAddPerson">+ Add person</button>

            <div class="rc-subtotal">
              <div class="rc-subtotal-row">
                <span>Wages</span>
                <span id="rcWagesTotal">$0</span>
              </div>
              <div class="rc-subtotal-row">
                <span>Super &amp; workcover (the stuff you forget)</span>
                <span id="rcOncostsTotal">$0</span>
              </div>
              <div class="rc-subtotal-row rc-subtotal-row--total">
                <span>Team total / year</span>
                <span id="rcTeamTotal">$0</span>
              </div>
            </div>
          </div>
        </details>

        <!-- ── Section 3: Running The Business ───────────────────── -->
        <details class="rc-section" open>
          <summary class="rc-section-summary">
            <span class="rc-section-num">3</span>
            <span class="rc-section-headings">
              <span class="rc-section-title">Running The Business</span>
              <span class="rc-section-sub">All the bills that show up whether you lay a brick or not.</span>
            </span>
            <span class="rc-section-toggle" aria-hidden="true">▾</span>
          </summary>
          <div class="rc-section-body">
            <div class="rc-fixed-rows" id="rcFixedRows"></div>
            <button type="button" class="rc-add-btn" id="rcAddFixed">+ Add another cost</button>
            <div class="rc-subtotal">
              <div class="rc-subtotal-row rc-subtotal-row--total">
                <span>Fixed costs / year</span>
                <span id="rcFixedTotal">$0</span>
              </div>
            </div>
          </div>
        </details>

        <!-- ── Output Hero ───────────────────────────────────────── -->
        <div class="rc-output">
          <span class="rc-output-eyebrow">Your Real Number</span>
          <p class="rc-output-sub">This is what your business costs every single day, whether you lay a brick or not.</p>

          <div class="rc-hero">
            <span class="rc-hero-pre">Your business costs about</span>
            <div class="rc-hero-val" id="rcHeroDay">$0</div>
            <span class="rc-hero-suffix">every single day to run.</span>
          </div>

          <div class="rc-hero-line">
            That&rsquo;s <strong id="rcHeroHour">$0</strong> an hour for your <strong>whole operation</strong> just to break even
            &mdash; all crew + overheads combined, not per bricklayer
            (based on a <input type="number" class="rc-input rc-input-inline" id="rcHours" min="1" max="24" step="0.5" />-hour day).
          </div>

          <div class="rc-stats-grid">
            <div class="rc-stat">
              <span class="rc-stat-lbl">Per week</span>
              <span class="rc-stat-val" id="rcStatWeek">$0</span>
            </div>
            <div class="rc-stat">
              <span class="rc-stat-lbl">Per month</span>
              <span class="rc-stat-val" id="rcStatMonth">$0</span>
            </div>
            <div class="rc-stat">
              <span class="rc-stat-lbl">Per year</span>
              <span class="rc-stat-val" id="rcStatYear">$0</span>
            </div>
          </div>

          <div class="rc-target">
            <h3 class="rc-target-title">To actually build a business &mdash; not just survive &mdash; aim for a margin.</h3>
            <div class="rc-margin-control">
              <label class="rc-row-lbl">My margin target</label>
              <input type="number" class="rc-input rc-input-inline" id="rcMargin" min="0" max="80" step="1" />
              <span>%</span>
            </div>

            <div class="rc-compare">
              <div class="rc-compare-card rc-compare-card--break">
                <span class="rc-compare-lbl">Break even</span>
                <span class="rc-compare-val" id="rcCompBreak">$0</span>
                <span class="rc-compare-suffix">/ day</span>
                <p class="rc-compare-note">Charge this to not lose money.</p>
              </div>
              <div class="rc-compare-card rc-compare-card--target">
                <span class="rc-compare-lbl">Target (<span id="rcCompTargetPct">30</span>% margin)</span>
                <span class="rc-compare-val" id="rcCompTarget">$0</span>
                <span class="rc-compare-suffix">/ day</span>
                <p class="rc-compare-note">Charge this to actually build a business.</p>
              </div>
            </div>

            <p class="rc-gap" id="rcGap">The gap is your wage for the stress.</p>
          </div>

          <p class="rc-punch">Most brickies charge less than their break-even and don&rsquo;t know it. Now you do.</p>

          <p class="rc-handoff">
            Smart Quote&rsquo;s Profit Reality Check now uses this number automatically &mdash;
            so every quote you build is measured against your real cost of doing business.
          </p>
        </div>

      </div>
    `;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // MOUNT + EVENT BINDING
  // ─────────────────────────────────────────────────────────────────────────
  function mountView() {
    const container = document.getElementById('viewRunningCosts');
    if (!container) return;
    if (!rendered) {
      container.innerHTML = template();
      rendered = true;
      bindEvents(container);
    }
    // Hydrate inputs from state
    container.querySelector('#rcLeave').value = state.workingYear.annualLeaveWeeks;
    container.querySelector('#rcSick').value  = state.workingYear.sickDays;
    container.querySelector('#rcPub').value   = state.workingYear.publicHolidays;
    container.querySelector('#rcRain').value  = state.workingYear.rainedDays;
    container.querySelector('#rcHours').value = state.hoursPerDay;
    container.querySelector('#rcMargin').value= state.marginTargetPct;
    const superEl    = container.querySelector('#rcSuperPct');
    const workcovEl  = container.querySelector('#rcWorkcoverPct');
    if (superEl)   superEl.value   = (state.superPct    != null) ? state.superPct    : DEFAULT_SUPER_PCT;
    if (workcovEl) workcovEl.value = (state.workcoverPct != null) ? state.workcoverPct : DEFAULT_WORKCOVER_PCT;
    renderTeam();
    renderFixed();
  }

  function renderTeam() {
    const rowsEl = document.getElementById('rcTeamRows');
    if (!rowsEl) return;
    rowsEl.innerHTML = state.team.map(teamRowHtml).join('');
  }
  function renderFixed() {
    const rowsEl = document.getElementById('rcFixedRows');
    if (!rowsEl) return;
    rowsEl.innerHTML = state.fixedCosts.map(fixedRowHtml).join('');
  }

  function bindEvents(container) {
    // Working year inputs
    container.querySelector('#rcLeave')?.addEventListener('input', e => { state.workingYear.annualLeaveWeeks = +e.target.value || 0; save(); refreshAll(); });
    container.querySelector('#rcSick' )?.addEventListener('input', e => { state.workingYear.sickDays        = +e.target.value || 0; save(); refreshAll(); });
    container.querySelector('#rcPub'  )?.addEventListener('input', e => { state.workingYear.publicHolidays  = +e.target.value || 0; save(); refreshAll(); });
    container.querySelector('#rcRain' )?.addEventListener('input', e => { state.workingYear.rainedDays      = +e.target.value || 0; save(); refreshAll(); });
    container.querySelector('#rcHours')?.addEventListener('input', e => { state.hoursPerDay      = +e.target.value || 8;  save(); refreshAll(); });
    container.querySelector('#rcMargin')?.addEventListener('input',e => { state.marginTargetPct  = +e.target.value || 0;  save(); refreshAll(); });
    container.querySelector('#rcSuperPct')?.addEventListener('input', e => {
      state.superPct = Math.max(0, +e.target.value || 0);
      save(); refreshAll();
    });
    container.querySelector('#rcWorkcoverPct')?.addEventListener('input', e => {
      state.workcoverPct = Math.max(0, +e.target.value || 0);
      save(); refreshAll();
    });

    // Delegated input for team rows
    container.addEventListener('input', e => {
      const row = e.target.closest?.('.rc-person-row');
      if (!row) return;
      const id = row.dataset.personId;
      const p = state.team.find(x => x.id === id);
      if (!p) return;
      if (e.target.classList.contains('rc-person-name'))   p.name = e.target.value;
      else if (e.target.classList.contains('rc-person-annual')) p.annual = Math.max(0, +e.target.value || 0);
      save(); refreshAll();
    });
    // Checkbox is "change" not "input"
    container.addEventListener('change', e => {
      const row = e.target.closest?.('.rc-person-row');
      if (!row) return;
      if (!e.target.classList.contains('rc-person-super')) return;
      const id = row.dataset.personId;
      const p = state.team.find(x => x.id === id);
      if (!p) return;
      p.superIncluded = e.target.checked;
      save(); refreshAll();
    });

    // Delegated input for fixed-cost rows
    container.addEventListener('input', e => {
      const row = e.target.closest?.('.rc-fixed-row');
      if (!row) return;
      const id = row.dataset.fixedId;
      const f = state.fixedCosts.find(x => x.id === id);
      if (!f) return;
      if (e.target.classList.contains('rc-fixed-name'))   f.name = e.target.value;
      else if (e.target.classList.contains('rc-fixed-annual')) f.annual = Math.max(0, +e.target.value || 0);
      save(); refreshAll();
    });

    // Click handlers (add / remove)
    container.addEventListener('click', e => {
      if (e.target.id === 'rcAddPerson') {
        const id = `p-new-${++pCounter}-${Date.now()}`;
        state.team.push({ id, name: '', annual: 0, superIncluded: false });
        save();
        renderTeam();
        refreshAll();
        setTimeout(() => container.querySelector(`[data-person-id="${id}"] .rc-person-name`)?.focus(), 30);
        return;
      }
      if (e.target.id === 'rcAddFixed') {
        const id = `f-new-${++fCounter}-${Date.now()}`;
        state.fixedCosts.push({ id, name: '', annual: 0 });
        save();
        renderFixed();
        refreshAll();
        setTimeout(() => container.querySelector(`[data-fixed-id="${id}"] .rc-fixed-name`)?.focus(), 30);
        return;
      }
      const removeBtn = e.target.closest?.('.rc-remove');
      if (removeBtn) {
        const personRow = removeBtn.closest('.rc-person-row');
        if (personRow) {
          state.team = state.team.filter(p => p.id !== personRow.dataset.personId);
          save(); renderTeam(); refreshAll();
          return;
        }
        const fixedRow = removeBtn.closest('.rc-fixed-row');
        if (fixedRow) {
          state.fixedCosts = state.fixedCosts.filter(f => f.id !== fixedRow.dataset.fixedId);
          save(); renderFixed(); refreshAll();
          return;
        }
      }
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // LIVE REFRESH (recompute + paint every output)
  // ─────────────────────────────────────────────────────────────────────────
  function refreshAll() {
    const c = compute(state);
    setText('rcWorkingDays',  Math.round(c.workingDays));
    setText('rcWorkingWeeks', Math.round(c.workingWeeks));
    setText('rcWagesTotal',   fmt(c.wages));
    setText('rcOncostsTotal', fmt(c.oncosts));
    setText('rcTeamTotal',    fmt(c.wages + c.oncosts));
    setText('rcFixedTotal',   fmt(c.fixed));

    setText('rcHeroDay',      fmt(c.costPerDay));
    setText('rcHeroHour',     fmt2(c.costPerHour));
    setText('rcStatWeek',     fmt(c.costPerWeek));
    setText('rcStatMonth',    fmt(c.costPerMonth));
    setText('rcStatYear',     fmt(c.costPerYear));

    setText('rcCompBreak',    fmt(c.costPerDay));
    setText('rcCompTarget',   isFinite(c.targetPerDay) ? fmt(c.targetPerDay) : '—');
    setText('rcCompTargetPct',Math.round(state.marginTargetPct));

    const gapEl = document.getElementById('rcGap');
    if (gapEl) {
      if (!isFinite(c.targetPerDay)) {
        gapEl.textContent = 'Set a margin under 100% to see your target charge-out rate.';
      } else {
        const gap = c.targetPerDay - c.costPerDay;
        gapEl.innerHTML = `The gap between break-even and your target &mdash; <strong>${fmt(gap)}/day</strong> &mdash; is your wage for the stress, the risk and the time you put in.`;
      }
    }
  }

  function setText(id, v) {
    const el = document.getElementById(id);
    if (el) el.textContent = v;
  }

  // ── Auth-state hook + eager initial sync ─────────────────────────────────
  // Two reasons to keep this OUTSIDE render():
  //   1. A logged-in user landing on a fresh device should have their cloud
  //      Running Costs pulled into the localStorage cache BEFORE they tap
  //      Smart Quote — getDerived() reads localStorage synchronously, so the
  //      cache must already be warm.
  //   2. On sign-out, invalidate the cached user-id so the next sign-in
  //      resolves fresh.
  if (window.sb && typeof window.sb.auth?.onAuthStateChange === 'function') {
    window.sb.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        cachedUserId = null;
        userHasInteracted = false;
        return;
      }
      if (session?.user?.id) {
        cachedUserId = session.user.id;
        syncFromSupabase().catch(() => {});
      }
    });
    // Catch the "session already restored from localStorage at script load"
    // case — onAuthStateChange may have already fired before we subscribed.
    syncFromSupabase().catch(() => {});
  }

  // Expose pure helpers for Node-side testing (runningcosts.test.js).
  // In a browser `module` is undefined, so this is a no-op.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { compute, DEFAULTS, applyDefaults,
                       DEFAULT_SUPER_PCT, DEFAULT_WORKCOVER_PCT };
  }
})();
