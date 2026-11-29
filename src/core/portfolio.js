// Portfolio view across all of a jeweller's karigar accounts.
// Pure functions over deriveState() results: no I/O, no AI.

import { daysBetween } from './ledger.js';

/** One row per karigar account. */
export function summarizeAccount(state, { today } = {}) {
  const live = state.jobs.filter((j) => j.issueStatus === 'approved');
  const open = live.filter((j) => !j.isFinal);
  const has = (j, code) => (j.flags || []).some((f) => f.code === code);
  return {
    accountId: state.accountId,
    karigar: state.parties?.karigar?.name ?? '?',
    language: state.parties?.karigar?.language ?? null,
    accountOpen: state.accountOpen,
    goldUg: state.goldBalanceUg,
    cashPaise: state.cashBalancePaise,
    openJobs: open.length,
    overdue: open.filter((j) => has(j, 'OVERDUE')).length,
    dueSoon: open.filter((j) => has(j, 'DUE_SOON')).length,
    customerRisk: open.filter((j) => has(j, 'CUSTOMER_DATE_RISK')).length,
    // wastage above allowance that has not been taken to a review yet
    reviewFlags: live.filter((j) => has(j, 'EXCESS_WASTAGE') && !state.disputes.some((d) => d.target === j.id)).length,
    waitingOnKarigar: state.pending.filter((p) => p.waitingFor === 'karigar').length,
    waitingOnJeweller: state.pending.filter((p) => p.waitingFor === 'jeweller').length,
    openDisputes: state.disputes.filter((d) => d.open).length,
    nextDue: open.map((j) => j.dueDate).sort()[0] ?? null,
    daysToNextDue: today && open.length ? daysBetween(today, open.map((j) => j.dueDate).sort()[0]) : null,
  };
}

/** Attention score: higher means look at this karigar first. Deterministic, documented weights. */
export function attention(row) {
  return row.overdue * 100 + row.customerRisk * 50 + row.openDisputes * 40 + row.waitingOnJeweller * 30
    + row.reviewFlags * 20 + row.dueSoon * 10 + row.waitingOnKarigar * 5 + (row.accountOpen ? 0 : 1);
}

/** Rows sorted by attention (ties: more gold out first), plus shop-wide totals. */
export function summarizePortfolio(states, opts = {}) {
  const rows = states.map((s) => summarizeAccount(s, opts))
    .sort((a, b) => attention(b) - attention(a) || b.goldUg - a.goldUg || a.karigar.localeCompare(b.karigar));
  const sum = (f) => rows.reduce((t, r) => t + f(r), 0);
  return {
    rows,
    totals: {
      karigars: rows.length,
      goldOutUg: sum((r) => Math.max(0, r.goldUg)),        // fine gold karigars hold
      goldOwedUg: sum((r) => Math.max(0, -r.goldUg)),      // fine gold the jeweller owes karigars
      cashOwedPaise: sum((r) => Math.max(0, r.cashPaise)), // labour the jeweller owes
      openJobs: sum((r) => r.openJobs),
      overdue: sum((r) => r.overdue),
      waitingOnJeweller: sum((r) => r.waitingOnJeweller),
    },
  };
}
