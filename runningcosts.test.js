#!/usr/bin/env node
'use strict';

// Regression test for Bug 2: workcover must be charged on super-inclusive
// rows. Historically the super checkbox suppressed BOTH super and workcover,
// so with four of six team rows ticked the on-cost rate collapsed to ~20.1%
// of only the unticked wages. Workers comp is payable on all wages.
//
// Run with: `node runningcosts.test.js` (no deps). Exits non-zero on failure.

// The source file guards its DOM access behind `window.*` short-circuits, so
// stubbing `window` is enough to let it load under Node.
global.window = {};

const {
  compute,
  DEFAULT_SUPER_PCT,
  DEFAULT_WORKCOVER_PCT,
} = require('./runningcosts.js');

let failures = 0;
function assert(cond, msg) {
  if (cond) { console.log('  PASS  ' + msg); return; }
  console.error('  FAIL  ' + msg);
  failures++;
}
function approx(a, b, eps) { return Math.abs(a - b) <= (eps != null ? eps : 0.01); }

function baseState(team) {
  return {
    workingYear: { annualLeaveWeeks: 4, sickDays: 10, publicHolidays: 10, rainedDays: 10 },
    team,
    fixedCosts: [],
    hoursPerDay: 8,
    marginTargetPct: 30,
    superPct: DEFAULT_SUPER_PCT,
    workcoverPct: DEFAULT_WORKCOVER_PCT,
  };
}

console.log('runningcosts: workcover on super-inclusive rows');

// ── Case 1: a single super-inclusive row ────────────────────────────────────
// Annual $112,000 super-inclusive at 12% super.
// Base wage  = 112000 / 1.12                 = 100000
// Workcover  = 100000 * 0.086                = 8600
// Super (already included) must NOT be added again.
{
  const s = baseState([{ id: 'p1', name: 'A', annual: 112000, superIncluded: true }]);
  const c = compute(s);
  assert(c.oncosts > 0,
    'super-inclusive row: oncosts are > 0 (workcover was applied)');
  assert(approx(c.oncosts, 8600, 1),
    `super-inclusive row: oncosts == 8600, got ${c.oncosts.toFixed(2)}`);
}

// ── Case 2: side-by-side with a non-super-inclusive row of equal base wage ──
// Both rows have a base wage of $100,000. Oncosts for the super-inclusive
// row should equal the workcover component only; the non-inclusive row
// should add both super and workcover.
{
  const inc = compute(baseState([{ id: 'inc', name: 'I', annual: 112000, superIncluded: true  }]));
  const exc = compute(baseState([{ id: 'exc', name: 'X', annual: 100000, superIncluded: false }]));
  // Workcover on both rows should be equal (same base wage).
  assert(approx(inc.oncosts, 8600, 1),
    `super-inclusive on-cost is workcover only (8600), got ${inc.oncosts.toFixed(2)}`);
  assert(approx(exc.oncosts, 100000 * (DEFAULT_SUPER_PCT + DEFAULT_WORKCOVER_PCT) / 100, 1),
    `non-inclusive on-cost is super+workcover (${(DEFAULT_SUPER_PCT + DEFAULT_WORKCOVER_PCT)}% of 100000), got ${exc.oncosts.toFixed(2)}`);
}

// ── Case 3: a mixed team — the old bug suppressed workcover on all ticked
// rows. Make sure the on-cost line now reflects workcover on every row.
{
  const team = [
    { id: 'a', name: 'A', annual: 112000, superIncluded: true  }, // base 100000
    { id: 'b', name: 'B', annual:  56000, superIncluded: true  }, // base  50000
    { id: 'c', name: 'C', annual:  80000, superIncluded: false },
  ];
  const c = compute(baseState(team));
  const expected =
    100000 * DEFAULT_WORKCOVER_PCT / 100 +                     // a: workcover on base
     50000 * DEFAULT_WORKCOVER_PCT / 100 +                     // b: workcover on base
     80000 * (DEFAULT_SUPER_PCT + DEFAULT_WORKCOVER_PCT) / 100; // c: super + workcover
  assert(approx(c.oncosts, expected, 1),
    `mixed team: oncosts == ${expected.toFixed(2)}, got ${c.oncosts.toFixed(2)}`);
}

if (failures > 0) {
  console.error(`\n${failures} assertion(s) failed`);
  process.exit(1);
}
console.log('\nAll assertions passed');
