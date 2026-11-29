import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveState } from '../src/core/ledger.js';
import { summarizeAccount, summarizePortfolio, attention } from '../src/core/portfolio.js';
import { setup, ISSUE_10G, RETURN_FULL } from './helpers.js';

const TODAY = '2026-11-17';

test('account summary: gold held, labour owed, open and overdue jobs, pending counts', async () => {
  const L = await setup();
  await L.both('jeweller', 'ISSUE', { ...ISSUE_10G, design: 'late', dueDate: '2026-11-10' });
  const j = await L.both('jeweller', 'ISSUE', ISSUE_10G);
  await L.both('jeweller', 'RETURN', RETURN_FULL(j));
  await L.add('jeweller', 'ISSUE', { ...ISSUE_10G, design: 'unconfirmed' });
  const r = summarizeAccount(deriveState(L.chain, { today: TODAY }), { today: TODAY });
  assert.equal(r.karigar, 'Karigar A');
  assert.equal(r.goldUg, 9_950_000 - 186_685); // late job held in full + credit from the returned job
  assert.equal(r.cashPaise, 372_750);
  assert.equal(r.openJobs, 1);
  assert.equal(r.overdue, 1);
  assert.equal(r.waitingOnKarigar, 1);
  assert.equal(r.nextDue, '2026-11-10');
  assert.equal(r.daysToNextDue, -7);
});

test('portfolio: overdue karigar sorts first; totals split gold held vs owed', async () => {
  const A = await setup();
  const ja = await A.both('jeweller', 'ISSUE', ISSUE_10G);
  await A.both('jeweller', 'RETURN', RETURN_FULL(ja)); // jeweller owes 186.685 mg fine, ₹3,727.50
  const B = await setup();
  await B.both('jeweller', 'ISSUE', { ...ISSUE_10G, dueDate: '2026-11-01' }); // overdue, holds 9.950 g
  const p = summarizePortfolio([deriveState(A.chain, { today: TODAY }), deriveState(B.chain, { today: TODAY })], { today: TODAY });
  assert.equal(p.rows[0].overdue, 1);
  assert.ok(attention(p.rows[0]) > attention(p.rows[1]));
  assert.equal(p.totals.karigars, 2);
  assert.equal(p.totals.goldOutUg, 9_950_000);
  assert.equal(p.totals.goldOwedUg, 186_685);
  assert.equal(p.totals.cashOwedPaise, 372_750);
  assert.equal(p.totals.overdue, 1);
});

test('portfolio of nothing is all zeros', () => {
  const p = summarizePortfolio([]);
  assert.deepEqual(p.rows, []);
  assert.equal(p.totals.goldOutUg, 0);
});

test('a wastage flag already taken to review is not counted again', async () => {
  const L = await setup();
  const j = await L.both('jeweller', 'ISSUE', { ...ISSUE_10G, wastageBp: 50 });
  await L.both('jeweller', 'RETURN', RETURN_FULL(j));
  assert.equal(summarizeAccount(deriveState(L.chain)).reviewFlags, 1);
  const d = await L.add('jeweller', 'DISPUTE', { target: j, reason: 'joint review' });
  await L.both('jeweller', 'DISPUTE_RESOLUTION', { dispute: d, outcome: 'agreed_as_recorded', note: 'ok' });
  assert.equal(summarizeAccount(deriveState(L.chain)).reviewFlags, 0);
});
