// Jeweller PWA plus a simulated karigar phone, running in one browser for the demo.
//
// A jeweller has many karigars. Each jeweller–karigar pair is one ACCOUNT with its own shared ledger.
// Within an account, each side keeps ITS OWN copy (jChain = jeweller's device, kChain = karigar's
// phone) and signs with its own key. When the karigar's phone is "online" the copies are merged with
// mergeChains(); offline, each side keeps writing and the copies merge on reconnect. That is the same
// code path a two-device deployment would use; only the transport is simulated.
//
// The jeweller uses ONE signing key across all his accounts. Each karigar has his own key.

import * as L from '../src/core/ledger.js';
import { generateKeyPair, randomNonce } from '../src/core/crypto.js';
import { ApprovalGate } from '../src/core/gate.js';
import { planActions } from '../src/core/agent.js';
import { summarizePortfolio } from '../src/core/portfolio.js';
import * as U from '../src/core/units.js';
import { mockUpiPay } from '../src/mocks/upi.js';
import { mockHuidLookup, LABEL as HUID_LABEL } from '../src/mocks/huid.js';
import { mockUnderstand, LABEL as SPEECH_LABEL } from '../src/mocks/speech.js';
import { messageFor, LABEL as WA_LABEL } from '../src/mocks/whatsapp.js';
import { load, save, clearAll } from './store.js';

// ------------------------------------------------------------------ state
const todayIso = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);

// Fields that belong to the account currently on screen. They are swapped in and out of S.accounts.
// Bump when a ledger rule changes in a way that can invalidate demo data saved by an older version.
// v2: settlements must state estimated scrap gold (estimatedScrapFineUg).
const DATA_VERSION = 2;
const ACC_FIELDS = ['keys', 'jChain', 'kChain', 'chat', 'lang', 'vpa', 'conflicts', 'online', 'prefs', 'spoken'];
const freshAccountFields = () => ({ keys: null, jChain: [], kChain: [], chat: [], lang: 'hi', vpa: 'karigar@mockupi', conflicts: [], online: true, prefs: {}, spoken: [] });

let S = {
  ...freshAccountFields(),
  accounts: {}, current: null, adding: false,
  shop: null, jewellerKey: null,
  today: todayIso(), simFail: false, phoneTab: 'chat', autoSpeak: false, verify: null,
  dataVersion: DATA_VERSION, staleData: false,
};
const gate = new ApprovalGate({ onChange: () => render() });
const seenKeys = new Set();
let busy = false;
let tour = null; // { step, account } while the guided tour runs

const accountId = () => S.jChain[0]?.item.statement.account;
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
function stash() { if (S.current) S.accounts[S.current] = pick(S, ACC_FIELDS); }
const persist = () => { stash(); return save('state', { ...S, verify: null }); };

function switchTo(id) {
  if (id === S.current) { S.adding = false; return; }
  stash();
  Object.assign(S, S.accounts[id]);
  S.current = id; S.adding = false; S.verify = null; S.phoneTab = 'chat';
}
function startNewAccount() { stash(); Object.assign(S, freshAccountFields()); S.current = null; S.verify = null; }

// ------------------------------------------------------------------ helpers
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (h) => h ? h.slice(0, 8) : '—';
const fine = (ug) => `<span title="exact: ${U.formatFineUgExact(ug)}">${U.formatFineUg(ug)}</span>`;
const fineOfIssue = (p) => p.gold.reduce((a, g) => a + g.grossMg * g.fineness, 0);
const fineOfReturn = (p) => p.pieces.reduce((a, q) => a + (q.grossMg - (q.stoneMg ?? 0)) * q.fineness, 0) + p.scrap.reduce((a, q) => a + q.grossMg * q.fineness, 0);

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = err ? 'err' : ''; t.style.display = 'block';
  clearTimeout(toast.h); toast.h = setTimeout(() => (t.style.display = 'none'), err ? 6000 : 3000);
}

/** Modal dialog. Returns null on cancel, or an object of field values. */
function dialog({ title, lines = [], fields = [], ok = 'OK', note = '', danger = false }) {
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog">
    <h3>${esc(title)}</h3>
    ${lines.length ? `<ul>${lines.map((l) => `<li>${l}</li>`).join('')}</ul>` : ''}
    ${fields.map((f) => `<label>${esc(f.label)}${f.type === 'select'
      ? `<select name="${f.name}">${f.options.map((o) => `<option value="${esc(o[0])}">${esc(o[1])}</option>`).join('')}</select>`
      : `<input name="${f.name}" value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder ?? '')}" ${f.required ? 'required' : ''}/>`}</label>`).join('')}
    ${note ? `<p class="hint">${note}</p>` : ''}
    <div class="row" style="justify-content:flex-end;margin-top:12px">
      <button value="cancel" class="ghost" formnovalidate>Cancel</button>
      <button value="ok" class="${danger ? 'danger' : ''}">${esc(ok)}</button>
    </div></form>`;
  return new Promise((res) => {
    d.onclose = () => {
      if (d.returnValue !== 'ok') return res(null);
      const out = {};
      for (const f of fields) out[f.name] = d.querySelector(`[name="${f.name}"]`).value;
      res(out);
    };
    d.returnValue = '';
    d.showModal();
  });
}

/** Human approval gate for a party signing a gold or money entry. */
const confirmSign = (party, title, lines) => dialog({
  title, lines, ok: `Sign as ${party}`,
  note: `This is signed with the ${party}'s key and added to the shared ledger. <b>It changes no balance until the ${party === 'jeweller' ? 'karigar' : 'jeweller'} also approves.</b>`,
});

async function guarded(fn) {
  if (busy) return;
  busy = true;
  try { await fn(); } catch (e) { console.error(e); toast(e.message, true); } finally { busy = false; render(); }
}

// ------------------------------------------------------------------ speech (real browser text-to-speech)
// Uses the device's own voices through the Web Speech API. This is real TTS, not a mock; quality and
// language coverage depend on the device. Speech INPUT is still a mock (typed text, keyword matcher).
const TTS_LANG = { hi: 'hi-IN', en: 'en-IN' };
function speak(text, lang) {
  if (!('speechSynthesis' in window)) { toast('This browser cannot speak aloud', true); return; }
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = TTS_LANG[lang] ?? 'en-IN';
  const voice = synth.getVoices().find((v) => v.lang?.toLowerCase().startsWith(lang));
  if (voice) u.voice = voice;
  else if (lang === 'hi') toast('No Hindi voice installed on this device; the default voice is used');
  u.rate = 0.92;
  synth.speak(u);
}

// ------------------------------------------------------------------ ledger plumbing
async function signAs(party, type, payload, account = accountId()) {
  const key = party === 'jeweller' ? S.jewellerKey : S.keys.karigar;
  const item = await L.createItem({ account, author: party, type, payload, privateKey: key.privateKey });
  if (party === 'jeweller') S.jChain = await L.append(S.jChain, item);
  else S.kChain = await L.append(S.kChain, item);
  await sync();
  await persist();
  return item.id;
}

/** Merge both device copies (only while the karigar's phone is "online"). */
async function sync() {
  if (!S.online || !S.jChain.length) return;
  const r = await L.mergeChains(S.jChain, S.kChain);
  for (const c of r.conflicts) {
    S.conflicts.push({ ...c, at: new Date().toISOString() });
    pushChat('system', `⚠ An entry you made offline (${c.type}) could not be added: ${c.message}. Please redo it.`);
  }
  S.jChain = r.chain;
  S.kChain = r.chain;
}

function pushChat(from, text) { S.chat.push({ from, text, ts: new Date().toISOString() }); }

const parseG = (v, name) => { try { return U.parseGramsToMg(v); } catch { throw new Error(`${name}: enter grams with up to 3 decimals, e.g. 10.250`); } };
const parseInt10 = (v, name, min, max) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number ${min}–${max}`); return n; };
const tryG = (v) => { try { return v ? U.parseGramsToMg(v) : null; } catch { return undefined; } };

// ------------------------------------------------------------------ boot
async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW not registered', e));
  const saved = await load('state').catch(() => null);
  if (saved) {
    S = { ...S, ...saved, verify: null };
    // Migrate a save from the single-account version.
    if (!saved.accounts && saved.jChain?.length) {
      const id = saved.jChain[0].item.statement.account;
      S.jewellerKey = saved.keys.jeweller;
      S.shop = saved.jChain[0].item.statement.payload.parties.jeweller.name;
      S.prefs = {}; S.spoken = [];
      S.accounts = {}; S.current = id; stash();
    }
    // Demo data saved under older rules may no longer verify. Say so plainly instead of showing "FAILED" later.
    if ((saved.dataVersion ?? 1) < DATA_VERSION) {
      stash();
      for (const acc of Object.values(S.accounts)) {
        if (acc.jChain?.length && !(await L.verifyChain(acc.jChain)).ok) { S.staleData = true; break; }
      }
      S.dataVersion = DATA_VERSION;
      await persist();
    }
  }
  document.addEventListener('click', onClick);
  document.addEventListener('submit', onSubmit);
  document.addEventListener('change', onChange);
  document.addEventListener('input', onInput);
  if ('speechSynthesis' in window) window.speechSynthesis.getVoices(); // warm the voice list
  render();
}

// ------------------------------------------------------------------ render
function staleBanner() {
  return S.staleData ? `<div class="banner warn"><b>This demo data was saved by an older version of the app.</b>
    A ledger rule has changed since (settlements now state any gold that rests on estimated scrap purity), so some old entries no longer verify.
    All demo data is synthetic. <button class="small danger" data-act="reset">Reset and start fresh</button></div>` : '';
}

function render() {
  const root = $('#root');
  const hasAccounts = Object.keys(S.accounts).length > 0 || S.current;
  if (!hasAccounts) { root.innerHTML = renderWelcome(); renderTour(); return; }
  stash();
  const dash = staleBanner() + renderDashboard();
  if (S.adding || !S.current) {
    root.innerHTML = `<div>${dash}${renderSetup()}</div>${phonePlaceholder()}`;
    renderTour(); return;
  }
  const js = L.deriveState(S.jChain, { today: S.today });
  const ks = L.deriveState(S.kChain.length ? S.kChain : [], { today: S.today });

  // Agent: plan for THIS account, then register proposals with the gate (once per situation).
  const plan = js.accountOpen ? planActions(js, { today: S.today }) : [];
  const keyed = plan.map((a) => ({ ...a, key: `${S.current}|${a.key}` }));
  const live = new Set(keyed.map((a) => a.key));
  for (const a of keyed) {
    if (seenKeys.has(a.key)) continue;
    seenKeys.add(a.key);
    gate.propose({ ...a, evidence: a.data?.evidence, run: runnerFor(a, js) });
  }
  root.innerHTML = `<div>${dash}${renderJeweller(js, live)}</div>${renderPhone(ks)}`;
  const body = $('.phone .body'); if (body) body.scrollTop = body.scrollHeight;
  autoSpeakNew(ks);
  renderTour();
}

function renderWelcome() {
  return `<div>
  <section class="card hero">
    <h2 style="font-size:22px">Sona Khata <span class="sub">one gold ledger that the jeweller and the karigar both sign</span></h2>
    <p>New here? The guided tour plays one complete job in 10 short steps: issue gold → karigar confirms by voice → reminder → return → wastage review → settlement → payment. You'll see both phones update as it goes.</p>
    <div class="row"><button class="big" data-act="tour-start">▶ Start the guided tour (2 min)</button>
      <button class="ghost" data-act="seed">Load a demo shop with 3 karigars</button></div>
    <p class="hint">All weights, names and amounts in the demos are <b>synthetic</b>.</p>
  </section>
  ${renderSetup(true)}</div>${phonePlaceholder()}`;
}

const phonePlaceholder = () => `<aside class="phone"><div class="bar"><div class="title">Karigar's phone</div><div class="s">appears when you open a karigar's account</div></div></aside>`;

function renderSetup(first = false) {
  return `<section class="card"><h2>${first ? 'Or start your own shop' : 'Add a karigar'} <span class="sub">opens a shared gold account</span></h2>
    <form class="grid" data-form="open">
      ${S.shop ? `<input type="hidden" name="shop" value="${esc(S.shop)}" />` : '<label>Shop name<input name="shop" required value="My Jewellers" /></label>'}
      <label>Karigar name<input name="karigar" required placeholder="e.g. Ramesh" /></label>
      <label>Karigar's language<select name="lang"><option value="hi">Hindi</option><option value="en">English</option></select></label>
      <label>Karigar UPI ID <span class="tag mock">MOCK</span><input name="vpa" value="karigar@mockupi" /></label>
      <label>Wastage applies to<select name="basis"><option value="finished_net">finished net weight</option><option value="issued">gold issued</option></select></label>
      <label>Unused allowance<select name="mode"><option value="fixed">credited to karigar (fixed)</option><option value="capped">not credited (capped at actual loss)</option></select></label>
      <button>Create account</button>
      ${!first ? '<button type="button" class="ghost" data-act="cancel-add">Cancel</button>' : ''}
    </form>
    <p class="hint">A new signing key is made for the karigar's (simulated) phone. In real use it would live on his own phone. Wastage basis and allowance handling vary by shop; both are supported.</p>
  </section>`;
}

function renderDashboard() {
  const states = Object.entries(S.accounts).map(([id, a]) => ({ id, st: L.deriveState(a.jChain, { today: S.today }) }));
  const { rows, totals } = summarizePortfolio(states.map((x) => x.st), { today: S.today });
  const agentCount = (accId) => {
    const st = states.find((x) => x.id === accId)?.st;
    return st?.accountOpen ? planActions(st, { today: S.today }).length : 0;
  };
  const lang = { hi: 'Hindi', en: 'English' };
  return `<section class="card" id="card-karigars">
    <h2>${esc(S.shop ?? 'Your shop')}: karigars <span class="sub">sorted by what needs attention first</span>
      <span style="flex:1"></span><button class="small" data-act="add-karigar">+ Add karigar</button></h2>
    <div class="totals">
      <div><div class="k">Gold out with karigars</div><div class="v">${fine(totals.goldOutUg)}</div></div>
      <div><div class="k">Labour you owe</div><div class="v">${U.formatPaise(totals.cashOwedPaise)}</div></div>
      <div><div class="k">Open jobs</div><div class="v">${totals.openJobs}</div></div>
      <div><div class="k">Overdue</div><div class="v ${totals.overdue ? 'warnv' : ''}">${totals.overdue}</div></div>
      <div><div class="k">Waiting for you</div><div class="v ${totals.waitingOnJeweller ? 'warnv' : ''}">${totals.waitingOnJeweller}</div></div>
    </div>
    <div style="overflow-x:auto"><table class="karigars"><thead><tr><th>Karigar</th><th class="num">Holds (fine)</th><th class="num">Labour owed</th><th class="num">Open jobs</th><th>Needs attention</th></tr></thead><tbody>
    ${rows.map((r) => {
      const n = agentCount(r.accountId);
      const chips = [
        !r.accountOpen && '<span class="tag pend">awaiting consent</span>',
        r.overdue && `<span class="tag bad">${r.overdue} overdue</span>`,
        r.customerRisk && `<span class="tag bad">wedding date close</span>`,
        r.openDisputes && `<span class="tag bad">${r.openDisputes} dispute</span>`,
        r.waitingOnJeweller && `<span class="tag pend">${r.waitingOnJeweller} for you</span>`,
        r.reviewFlags && `<span class="tag pend">wastage review</span>`,
        r.dueSoon && `<span class="tag pend">due soon</span>`,
        r.waitingOnKarigar && `<span class="tag">${r.waitingOnKarigar} unconfirmed</span>`,
        n && `<span class="tag rule">${n} agent suggestion${n > 1 ? 's' : ''}</span>`,
      ].filter(Boolean).join(' ');
      return `<tr class="${r.accountId === S.current && !S.adding ? 'on' : ''}" data-act="open-account" data-id="${r.accountId}">
        <td><b>${esc(r.karigar)}</b><div class="hint">${lang[r.language] ?? ''}${r.nextDue ? ` · next due ${esc(r.nextDue)}` : ''}</div></td>
        <td class="num">${r.goldUg < 0 ? `<span class="hint">you owe</span> ${fine(-r.goldUg)}` : fine(r.goldUg)}</td>
        <td class="num">${U.formatPaise(Math.max(0, r.cashPaise))}</td>
        <td class="num">${r.openJobs}</td>
        <td>${chips || '<span class="hint">all clear</span>'}</td></tr>`;
    }).join('')}
    </tbody></table></div>
  </section>`;
}

function balanceText(goldUg, cashPaise, viewer) {
  const g = goldUg === 0 ? 'Settled: 0.000 g' : goldUg > 0
    ? (viewer === 'jeweller' ? `Karigar holds ${U.formatFineUg(goldUg)}` : `You hold ${U.formatFineUg(goldUg)} of the jeweller's gold`)
    : (viewer === 'jeweller' ? `You owe karigar ${U.formatFineUg(-goldUg)}` : `Jeweller owes you ${U.formatFineUg(-goldUg)}`);
  const c = cashPaise === 0 ? 'Nothing owed' : cashPaise > 0
    ? (viewer === 'jeweller' ? `You owe ${U.formatPaise(cashPaise)}` : `Jeweller owes you ${U.formatPaise(cashPaise)}`)
    : (viewer === 'jeweller' ? `Karigar owes ${U.formatPaise(-cashPaise)}` : `You owe ${U.formatPaise(-cashPaise)}`);
  return { g, c };
}

// One row per finished piece / scrap lot in a return. Names repeat across rows; rows are read by position.
const PIECE_ROW = `<div class="lot" data-lot="piece">
  <label>Piece label<input name="plabel" placeholder="bangle pair" /></label>
  <label>Gross (g)<input name="pgross" class="weight" inputmode="decimal" autocomplete="off" placeholder="10.900" /></label>
  <label>Stones / enamel (g)<input name="pstone" class="weight" inputmode="decimal" value="0" /></label>
  <label>Purity (‰)<input name="pfine" inputmode="numeric" value="916" /></label>
  <label>HUID <span class="tag mock">MOCK check</span><input name="huid" placeholder="optional, 6 chars" /></label>
  <button type="button" class="small ghost del" data-act="del-lot" title="Remove this piece">✕</button></div>`;
const SCRAP_ROW = `<div class="lot" data-lot="scrap">
  <label>Scrap kind<select name="skind"><option value="filings">filings (lalli/bhuka)</option><option value="dust">dust</option><option value="unused">unused gold</option><option value="other">other</option></select></label>
  <label>Gross (g)<input name="sgross" class="weight" inputmode="decimal" autocomplete="off" placeholder="0.150" /></label>
  <label>Purity (‰)<input name="sfine" inputmode="numeric" value="916" /></label>
  <label class="inline"><input type="checkbox" name="sprov" checked /> purity is an estimate (refiner will confirm)</label>
  <button type="button" class="small ghost del" data-act="del-lot" title="Remove this scrap lot">✕</button></div>`;

/** Read the return form's piece and scrap rows. Rows with no weight are skipped. Throws on bad input. */
function readReturnRows(form) {
  const v = (row, n) => row.querySelector(`[name="${n}"]`);
  const pieces = [...form.querySelectorAll('[data-lot="piece"]')].filter((r) => v(r, 'pgross').value.trim()).map((r, i) => ({
    label: v(r, 'plabel').value.trim() || `piece ${i + 1}`,
    grossMg: parseG(v(r, 'pgross').value, `Piece ${i + 1} gross`), stoneMg: parseG(v(r, 'pstone').value || '0', `Piece ${i + 1} stones`),
    fineness: parseInt10(v(r, 'pfine').value, `Piece ${i + 1} purity`, 1, 1000), huidInput: v(r, 'huid').value.trim(),
  }));
  pieces.forEach((q, i) => { if (q.stoneMg > q.grossMg) throw new Error(`Piece ${i + 1}: stones weigh more than the piece`); });
  const scrap = [...form.querySelectorAll('[data-lot="scrap"]')].filter((r) => v(r, 'sgross').value.trim()).map((r, i) => ({
    kind: v(r, 'skind').value, grossMg: parseG(v(r, 'sgross').value, `Scrap lot ${i + 1} gross`),
    fineness: parseInt10(v(r, 'sfine').value, `Scrap lot ${i + 1} purity`, 1, 1000), provisional: v(r, 'sprov').checked,
  }));
  return { pieces, scrap };
}

function renderJeweller(s, live) {
  const p = s.parties;
  const b = balanceText(s.goldBalanceUg, s.cashBalancePaise, 'jeweller');
  const openJobs = s.jobs.filter((j) => j.issueStatus === 'approved' && !j.isFinal);
  const v = S.verify;
  const mine = (a) => a.key.startsWith(`${S.current}|`);
  const actions = gate.list().filter((a) => mine(a) && ((live.has(a.key) && ['awaiting_approval', 'running'].includes(a.status)) || a.status === 'failed'));
  const history = gate.list().filter((a) => mine(a) && ['done', 'rejected'].includes(a.status)).slice(-4).reverse();
  const waitingK = s.pending.filter((x) => x.waitingFor === 'karigar');
  const waitingJ = s.pending.filter((x) => x.waitingFor === 'jeweller');

  return `
  ${S.conflicts.length ? `<div class="banner bad"><b>Sync conflicts (${S.conflicts.length}).</b> Entries made offline that no longer fit the ledger were NOT added and must be redone:
    ${S.conflicts.map((c) => `<div class="mono">${esc(c.type)} ${short(c.id)}: ${esc(c.message)}</div>`).join('')} <button class="small ghost" data-act="clear-conflicts">Dismiss</button></div>` : ''}
  ${!s.accountOpen ? `<div class="banner warn">Waiting for <b>${esc(p.karigar.name)}</b> to accept the account and consent text on his phone →</div>` : ''}

  <section class="card" id="card-account">
    <h2>${esc(p.jeweller.name)} ↔ ${esc(p.karigar.name)} <span class="sub">shared ledger</span></h2>
    <div class="balances">
      <div class="bal"><div class="k">Fine gold balance</div><div class="v">${fine(Math.abs(s.goldBalanceUg))}</div><div class="x">${esc(b.g)}</div>
        ${s.provisionalFineUg ? `<div class="x"><span class="tag pend">PROVISIONAL</span> ${fine(s.provisionalFineUg)} rests on estimated scrap purity until the refiner reports</div>` : ''}</div>
      <div class="bal"><div class="k">Cash (labour) balance</div><div class="v">${U.formatPaise(Math.abs(s.cashBalancePaise))}</div><div class="x">${esc(b.c)}</div></div>
      <div class="bal" id="card-verify"><div class="k">Ledger</div><div class="v mono" style="font-size:15px">${s.order.length} entries</div>
        <div class="x">head <span class="mono">${short(S.jChain.at(-1)?.hash)}</span> · ${v ? (v.ok ? '<span class="tag ok">verified</span>' : '<span class="tag bad">FAILED</span>') : 'not checked'}
        ${v?.same !== undefined ? (v.same ? ' · both copies identical' : ' · <b>copies differ</b> (karigar offline or unsynced)') : ''}</div>
        <div class="row" style="margin-top:6px"><button class="small ghost" data-act="verify">Verify both copies</button><button class="small ghost" data-act="export-j">Export JSON</button></div></div>
    </div>
    <p class="hint">Only entries <b>both</b> parties approved count. Weights are integer mg, purity in ‰, and fine gold is kept exactly in µg (hover a figure to see it).
      Wastage on <b>${s.terms.wastageBasis === 'finished_net' ? 'finished net weight' : 'gold issued'}</b>, allowance <b>${s.terms.allowanceMode}</b>.</p>
    <div class="row hint">
      <label class="inline">Demo date <input type="date" data-bind="today" value="${esc(S.today)}" /></label>
      <label class="inline">Karigar messages in <select data-bind="lang"><option value="hi" ${S.lang === 'hi' ? 'selected' : ''}>Hindi</option><option value="en" ${S.lang === 'en' ? 'selected' : ''}>English</option></select></label>
      <button class="small danger" data-act="reset">Reset everything</button>
    </div>
  </section>

  <section class="card" id="card-agent">
    <h2>Case agent <span class="tag rule">RULE-BASED</span> <span class="sub">proposes next steps; nothing runs without your approval</span></h2>
    ${actions.length ? actions.map(renderAction).join('') : '<p class="hint">Nothing to do right now.</p>'}
    <label class="inline hint"><input type="checkbox" data-bind="simFail" ${S.simFail ? 'checked' : ''}/> Make the next <span class="tag mock">MOCK</span> UPI call fail (to test recovery)</label>
    ${history.length ? `<details style="margin-top:8px"><summary class="hint">Recent agent actions</summary>${history.map((a) => `<div class="hint">${a.status === 'done' ? '✔' : '✖'} ${esc(a.summary)} ${a.result && typeof a.result === 'string' ? `<span class="mono">${esc(a.result)}</span>` : ''}</div>`).join('')}</details>` : ''}
  </section>

  <section class="card" id="card-pending">
    <h2>Waiting for approval</h2>
    ${waitingJ.length ? `<p><b>Needs YOUR approval</b> (entered by the karigar):</p>${waitingJ.map((x) => `<div class="action gm"><b>${esc(x.type)}</b> ${describe(x.type, x.payload, s)}
      <div class="row" style="margin-top:6px"><button class="small" data-act="j-approve" data-id="${x.id}">Review &amp; approve</button><button class="small danger" data-act="j-reject" data-id="${x.id}">Reject…</button></div></div>`).join('')}` : ''}
    ${waitingK.length ? `<p><b>Waiting for ${esc(p.karigar.name)}</b>:</p>${waitingK.map((x) => `<div class="hint">• ${esc(x.type)}: ${describe(x.type, x.payload, s)}</div>`).join('')}` : ''}
    ${!waitingJ.length && !waitingK.length ? '<p class="hint">Nothing pending.</p>' : ''}
  </section>

  ${s.disputes.length ? `<section class="card" id="card-disputes"><h2>Reviews &amp; disputes</h2>${s.disputes.map((d) => `<div class="action ${d.open ? 'gm' : ''}">
    <b>${d.open ? 'Open' : 'Resolved'}</b>, raised by ${esc(d.by)} on entry <span class="mono">${short(d.target)}</span><div class="evidence">${esc(d.reason)}</div>
    ${d.open ? `<button class="small" data-act="resolve" data-id="${d.id}">Propose resolution…</button>` : ''}</div>`).join('')}</section>` : ''}

  <section class="card" id="card-jobs">
    <h2>Jobs <span class="sub">fine-gold reconciliation per job</span></h2>
    ${s.jobs.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Design</th><th>Status</th><th class="num">Issued (fine)</th><th class="num">Returned (fine)</th><th class="num">Loss</th><th class="num">Allowance</th><th class="num">Balance</th><th class="num">Labour</th><th></th></tr></thead><tbody>
    ${s.jobs.map((j) => `<tr>
      <td><b>${esc(j.design)}</b><div class="hint">${esc(j.category)} · due ${esc(j.dueDate)}${j.customerDate ? ` · customer ${esc(j.customerDate)}` : ''}</div>
        ${(j.flags || []).map((f) => `<span class="flag">⚑ ${esc(f.text)}</span>`).join('')}</td>
      <td>${statusTag(j)}</td>
      ${j.issuedFineUg !== undefined ? `<td class="num">${fine(j.issuedFineUg)}</td><td class="num">${fine(j.returnedFineUg)}</td>
      ${j.isFinal ? `<td class="num">${fine(j.lossUg)}<div class="hint">${U.formatBp(Math.abs(j.lossBp))}</div></td>` : '<td class="num hint">in progress</td>'}<td class="num">${fine(j.allowanceUg)}</td>
      <td class="num">${fine(j.balanceUg)}</td><td class="num">${U.formatPaise(j.labourPaise)}</td>` : '<td colspan="6" class="hint">counts once both parties approve the issue</td>'}
      <td><button class="small ghost" data-act="void" data-id="${j.id}">Void…</button></td></tr>`).join('')}
    </tbody></table></div>` : '<p class="hint">No jobs yet.</p>'}
  </section>

  ${s.accountOpen ? renderForms(s, openJobs) : ''}

  <section class="card"><details><summary>Audit trail: every record, hash-chained and signed (${S.jChain.length})</summary>
    <div style="overflow-x:auto"><table><thead><tr><th>#</th><th>Type</th><th>By</th><th>Status</th><th>Entry id</th><th>Record hash</th><th>Prev</th></tr></thead><tbody>
    ${S.jChain.map((r) => { const st = r.item.statement; return `<tr><td>${r.seq}</td><td>${esc(st.type)}${st.payload.target ? ` → <span class="mono">${short(st.payload.target)}</span>` : ''}</td><td>${esc(st.author)}</td>
      <td>${['APPROVE', 'REJECT'].includes(st.type) ? '' : esc(s.statusOf(r.item.id))}</td><td class="mono">${short(r.item.id)}</td><td class="mono">${short(r.hash)}</td><td class="mono">${short(r.prevHash)}</td></tr>`; }).join('')}
    </tbody></table></div>
    ${v && !v.ok ? `<div class="banner bad">${v.errors.map((e) => `#${e.seq} ${esc(e.code)}: ${esc(e.message)}`).join('<br>')}</div>` : ''}
  </details></section>`;
}

function statusTag(j) {
  if (j.issueStatus === 'voided') return '<span class="tag void">voided</span>';
  if (j.issueStatus === 'pending') return '<span class="tag pend">awaiting karigar</span>';
  if (j.issueStatus === 'rejected') return '<span class="tag bad">rejected</span>';
  if (j.isFinal) return `<span class="tag ok">returned</span>${j.pendingReturns ? '<div class="hint">+ return pending</div>' : ''}`;
  return `<span class="tag pend">with karigar</span>${j.pendingReturns ? '<div class="hint">return pending approval</div>' : ''}`;
}

function renderAction(a) {
  const ev = a.evidence?.lines;
  return `<div class="action ${a.goldOrMoney ? 'gm' : ''} ${a.status === 'failed' ? 'failed' : ''}" data-kind="${a.kind}">
    <div>${a.goldOrMoney ? '<span class="tag gm">GOLD / MONEY</span> ' : ''}${a.kind === 'PAY_VIA_UPI_MOCK' ? '<span class="tag mock">MOCK UPI</span> ' : ''}${a.kind.match(/CHASE|REMIND/) ? '<span class="tag mock">MOCK WHATSAPP</span> ' : ''}${esc(a.summary)}</div>
    ${ev ? `<div class="evidence">${ev.map(esc).join('<br>')}</div>` : ''}
    <div class="meta">Needs approval from: ${a.requires.join(', ')} · ${esc(a.status.replace('_', ' '))}${a.error ? ` · <b style="color:var(--bad)">${esc(a.error)}</b>` : ''}</div>
    <div class="row">
      ${a.status === 'awaiting_approval' ? `<button class="small" data-act="gate-approve" data-id="${a.id}">Approve &amp; run</button><button class="small danger" data-act="gate-reject" data-id="${a.id}">Reject</button>` : ''}
      ${a.status === 'failed' ? `<button class="small" data-act="gate-reopen" data-id="${a.id}">Retry (asks again)</button><button class="small danger" data-act="gate-reject" data-id="${a.id}">Drop</button>` : ''}
    </div></div>`;
}

function describe(type, p, s) {
  const job = (id) => esc(s.jobs.find((j) => j.id === id)?.design ?? short(id));
  switch (type) {
    case 'OPEN_ACCOUNT': return 'open shared account + consent';
    case 'ISSUE': return `${esc(p.design)}: ${p.gold.map((g) => `${U.formatMg(g.grossMg)} @ ${g.fineness}‰`).join(' + ')} = ${U.formatFineUg(fineOfIssue(p))} fine, wastage ${U.formatBp(p.wastageBp)}, due ${esc(p.dueDate)}`;
    case 'RETURN': return `${job(p.job)}: ${p.pieces.length} piece(s), ${p.scrap.length} scrap lot(s)${p.final ? ', final' : ''}`;
    case 'SETTLEMENT': return `labour ${U.formatPaise(p.cashBalancePaise)}, gold ${U.formatFineUg(p.goldBalanceUg)} fine (${p.goldAction.replace(/_/g, ' ')}), payable ${U.formatPaise(p.payablePaise)}${p.estimatedScrapFineUg ? `; PROVISIONAL: ${U.formatFineUg(p.estimatedScrapFineUg)} of the gold rests on estimated scrap purity` : ''}`;
    case 'PAYMENT': return `${U.formatPaise(p.amountPaise)} via ${esc(p.method)} <span class="mono">${esc(p.reference)}</span>`;
    case 'OPENING_BALANCE': return `gold ${U.formatFineUg(p.goldUg)} fine, cash ${U.formatPaise(p.cashPaise)} (from ${esc(p.source)})`;
    case 'REFINER_RESULT': return `${job(p.job)}: refiner recovered ${U.formatFineUg(p.recoveredFineUg)} fine`;
    case 'VOID': return `cancel entry ${short(p.target)}: ${esc(p.reason)}`;
    case 'DISPUTE_RESOLUTION': return `${esc(p.outcome.replace(/_/g, ' '))}: ${esc(p.note)}`;
    default: return '';
  }
}

// Issue-form defaults are remembered per karigar (each karigar tends to get the same purity, wastage and rate).
const ISSUE_DEFAULTS = { category: 'bangle', fineness: '995', form: 'bar', wastage: '2.5', lmode: 'per_gram', rate: '350' };
const PURITIES = [['999', '24K 999'], ['995', '24K 995'], ['916', '22K'], ['750', '18K']];

function renderForms(s, openJobs) {
  const P = { ...ISSUE_DEFAULTS, ...S.prefs };
  const sel = (v, x) => (String(v) === String(x) ? 'selected' : '');
  return `
  <section class="card" id="card-issue"><h2>Issue gold to karigar <span class="tag gm">GOLD</span>
    ${S.prefs.fineness ? '<span class="sub">last values for this karigar are filled in</span>' : ''}</h2>
    <form class="grid" data-form="issue">
      <label>Design / order<input name="design" required placeholder="e.g. 2 bangles, order 118" /></label>
      <label>Category<select name="category">${['bangle', 'chain', 'ring', 'earring', 'necklace', 'other'].map((c) => `<option ${sel(P.category, c)}>${c}</option>`).join('')}</select></label>
      <label>Gross weight (g)<input name="gross" class="weight" inputmode="decimal" autocomplete="off" required placeholder="10.000" /></label>
      <label>Purity (‰)<input name="fineness" inputmode="numeric" value="${esc(P.fineness)}" required />
        <span class="chips">${PURITIES.map(([v, t]) => `<button type="button" class="chip ${String(P.fineness) === v ? 'on' : ''}" data-act="chip" data-field="fineness" data-id="${v}">${t}</button>`).join('')}</span></label>
      <label>Form<select name="form"><option value="bar" ${sel(P.form, 'bar')}>bar / pure</option><option value="wire" ${sel(P.form, 'wire')}>wire / sheet</option><option value="old_jewellery" ${sel(P.form, 'old_jewellery')}>old jewellery</option></select></label>
      <label>Agreed wastage (%)<input name="wastage" inputmode="decimal" value="${esc(P.wastage)}" required /></label>
      <label>Labour<select name="lmode"><option value="per_gram" ${sel(P.lmode, 'per_gram')}>per gram</option><option value="per_piece" ${sel(P.lmode, 'per_piece')}>per piece</option></select></label>
      <label>Labour rate (₹)<input name="rate" inputmode="decimal" value="${esc(P.rate)}" required /></label>
      <label>Due date<input type="date" name="due" value="${addDays(S.today, 7)}" required />
        <span class="chips">${[3, 7, 14].map((n) => `<button type="button" class="chip" data-act="chip" data-field="due" data-id="${addDays(S.today, n)}">+${n} days</button>`).join('')}</span></label>
      <label>Customer's occasion date (optional)<input type="date" name="cust" /></label>
      <div class="preview" id="issue-preview">Type the weight to see the pure-gold value.</div>
      <button>Review &amp; sign…</button>
    </form>
    <p class="hint">📷 <i>Read weight from a scale photo</i> is <b>not built yet</b> (planned AI component). Weights are typed for now; "10" becomes 10.000 g.</p>
  </section>

  <section class="card" id="card-return"><h2>Record a return <span class="tag gm">GOLD</span></h2>
    ${openJobs.length ? `<form class="grid" data-form="return">
      <label>Job<select name="job">${openJobs.map((j) => `<option value="${j.id}">${esc(j.design)} (due ${esc(j.dueDate)})</option>`).join('')}</select></label>
      <div class="lots" data-lots="piece"><div class="lots-head">Finished pieces</div>${PIECE_ROW}
        <button type="button" class="small ghost" data-act="add-lot" data-id="piece">+ Add piece</button></div>
      <div class="lots" data-lots="scrap"><div class="lots-head">Scrap lots</div>${SCRAP_ROW}
        <button type="button" class="small ghost" data-act="add-lot" data-id="scrap">+ Add scrap lot</button></div>
      <label class="inline"><input type="checkbox" name="final" checked /> this closes the job</label>
      <div class="preview" id="return-preview">Type the weights to see what comes back in pure gold.</div>
      <button>Review &amp; sign…</button>
    </form><p class="hint">Add a row for each piece and each scrap lot that comes back in this handover. Leave a row's weight empty to skip it. For a partial delivery, untick "this closes the job".</p>` : '<p class="hint">No open jobs (an issue counts once the karigar approves it).</p>'}
  </section>

  <section class="card"><details><summary>Opening balance from an old bahi-khata page <span class="tag gm">GOLD / MONEY</span></summary>
    <p class="hint">📷 Reading a handwritten bahi page is <b>not built yet</b> (planned AI component, with a human checking every row). Type the figures for now.</p>
    <form class="grid" data-form="opening">
      <label>Fine gold karigar holds (g, negative if you owe him)<input name="gold" placeholder="0.000" value="0" /></label>
      <label>Cash you owe karigar (₹, negative if he owes you)<input name="cash" value="0" /></label>
      <label>Source<select name="source"><option value="bahi_page">bahi page</option><option value="verbal">verbal</option><option value="other">other</option></select></label>
      <label>Note<input name="note" placeholder="page / date" /></label>
      <button>Review &amp; sign…</button>
    </form></details></section>`;
}

/** Live pure-gold preview while typing, so mistakes show before signing. */
function updatePreviews() {
  const issue = $('[data-form="issue"]');
  if (issue) {
    const out = $('#issue-preview');
    const mg = tryG(issue.gross.value), f = Number(issue.fineness.value);
    if (mg === null) out.innerHTML = 'Type the weight to see the pure-gold value.';
    else if (mg === undefined) out.innerHTML = '<span class="badv">Weight must be grams with up to 3 decimals, e.g. 10.250</span>';
    else if (!Number.isInteger(f) || f < 1 || f > 1000) out.innerHTML = '<span class="badv">Purity must be 1–1000 ‰</span>';
    else out.innerHTML = `${U.formatMg(mg)} × ${f}‰ = <b>${U.formatFineUg(mg * f)} pure gold</b>`;
    issue.querySelectorAll('.chip[data-field="fineness"]').forEach((c) => c.classList.toggle('on', c.dataset.id === issue.fineness.value));
  }
  const ret = $('[data-form="return"]');
  if (ret) {
    const out = $('#return-preview');
    let rows;
    try { rows = readReturnRows(ret); } catch (err) { out.innerHTML = `<span class="badv">${esc(err.message)}</span>`; return; }
    const { pieces, scrap } = rows;
    const pieceUg = pieces.reduce((t, q) => t + (q.grossMg - q.stoneMg) * q.fineness, 0);
    const scrapUg = scrap.reduce((t, q) => t + q.grossMg * q.fineness, 0);
    const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
    out.innerHTML = !pieces.length && !scrap.length ? 'Type the weights to see what comes back in pure gold.'
      : `${n(pieces.length, 'piece')} ${U.formatFineUg(pieceUg)} + ${n(scrap.length, 'scrap lot')} ${U.formatFineUg(scrapUg)} = <b>${U.formatFineUg(pieceUg + scrapUg)} pure gold back</b>`;
  }
}

function renderPhone(ks) {
  const p = ks.parties ?? S.jChain[0].item.statement.payload.parties;
  const mine = ks.pending?.filter((x) => x.waitingFor === 'karigar') ?? [];
  const b = balanceText(ks.goldBalanceUg ?? 0, ks.cashBalancePaise ?? 0, 'karigar');
  const hi = S.lang === 'hi';
  const tab = S.phoneTab;
  const chat = S.chat.map((m) => m.from === 'system'
    ? `<div class="bubble sys">${esc(m.text)}</div>`
    : `<div class="bubble ${m.from === 'karigar' ? 'me' : ''}"><div class="who">${m.from === 'karigar' ? (hi ? 'आप' : 'You') : esc(p.jeweller.name)} · ${m.ts.slice(11, 16)}
        ${m.from !== 'karigar' ? `<button class="speak" data-act="speak" data-text="${esc(m.text)}" title="Play aloud">🔊</button>` : ''}</div>${esc(m.text)}</div>`).join('');
  const cards = mine.map((x) => {
    const m = messageFor(S.lang, x.type, x.payload, cardExtra(x, p));
    const big = bigFigure(x);
    return `<div class="bubble card-ask"><div class="who">${esc(p.jeweller.name)} · ${hi ? 'आवाज़ संदेश' : 'voice note'}
        <button class="speak" data-act="speak" data-text="${esc(m?.text ?? '')}" title="Play aloud">🔊</button></div>
      ${big ? `<div class="bigfig">${big}</div>` : ''}${esc(m?.text ?? x.type)}
      <div class="acts big"><button class="yes" data-act="k-approve" data-id="${x.id}">✔ ${hi ? 'हाँ' : 'Yes'}</button><button class="no" data-act="k-reject" data-id="${x.id}">✖ ${hi ? 'नहीं' : 'No'}</button></div></div>`;
  }).join('');

  return `<aside class="phone" aria-label="Simulated karigar phone">
    <div class="bar"><div class="title">${esc(p.karigar.name)}'s phone ${S.online ? '' : '<span class="offline-pill">OFFLINE</span>'}</div>
      <div class="s"><span class="tag mock">MOCK</span> ${esc(WA_LABEL)} · 🔊 uses this device's real voice</div>
      <div class="row" style="gap:12px;margin-top:4px">
        <label class="inline" style="color:#fff;font-size:12px"><input type="checkbox" data-bind="online" ${S.online ? 'checked' : ''}/> phone has network</label>
        <label class="inline" style="color:#fff;font-size:12px"><input type="checkbox" data-bind="autoSpeak" ${S.autoSpeak ? 'checked' : ''}/> read new messages aloud</label></div></div>
    <div class="tabs"><button class="${tab === 'chat' ? 'on' : ''}" data-act="tab" data-id="chat">WhatsApp${mine.length ? ` <span class="count">${mine.length}</span>` : ''}</button><button class="${tab === 'khata' ? 'on' : ''}" data-act="tab" data-id="khata">${hi ? 'मेरा खाता' : 'My account'}</button></div>
    <div class="body">
    ${tab === 'chat' ? `${chat}${cards}${!S.online ? `<div class="bubble sys">${hi ? 'नेटवर्क नहीं है। आपके जवाब फ़ोन में सेव हैं, नेटवर्क आते ही भेज दिए जाएँगे।' : 'No network. Your replies are saved on this phone and sent when the network returns.'}</div>` : ''}`
    : `<div class="bubble sys">${hi ? 'यह आपका <b>पूरा खाता</b> है। आपका फ़ोन अपनी कॉपी रखता है और हर दस्तख़त खुद जाँचता है।' : 'This is your <b>full account</b>. Your phone keeps its own copy and checks every signature itself.'}</div>
      <div class="bubble"><div class="who">${hi ? 'सोना (शुद्ध)' : 'Gold (fine)'}</div><div class="bigfig">${fine(Math.abs(ks.goldBalanceUg ?? 0))}</div>${esc(b.g)}
        ${ks.provisionalFineUg ? `<span class="flag">⚑ ${hi ? `${fine(ks.provisionalFineUg)} अंदाज़े पर, रिफ़ाइनर के बाद पक्का होगा` : `${fine(ks.provisionalFineUg)} is an estimate until the refiner reports`}</span>` : ''}</div>
      <div class="bubble"><div class="who">${hi ? 'पैसे' : 'Money'}</div><div class="bigfig">${U.formatPaise(Math.abs(ks.cashBalancePaise ?? 0))}</div>${esc(b.c)}</div>
      ${(ks.jobs ?? []).filter((j) => j.issuedFineUg !== undefined).map((j) => `<div class="bubble"><div class="who">${esc(j.design)} · ${hi ? 'तारीख' : 'due'} ${esc(j.dueDate)}</div>
        ${hi ? 'मिला' : 'Issued'} ${fine(j.issuedFineUg)} · ${hi ? 'लौटाया' : 'returned'} ${fine(j.returnedFineUg)}<br>${j.isFinal
          ? `${hi ? 'छीजत' : 'Wastage'} ${fine(j.lossUg)} (${U.formatBp(Math.abs(j.lossBp))}) · ${hi ? 'छूट' : 'allowed'} ${fine(j.allowanceUg)}`
          : `${hi ? 'काम चालू: आपके पास' : 'In progress: with you'} ${fine(j.issuedFineUg - j.returnedFineUg)}`}<br>${hi ? 'मजदूरी' : 'Labour'} ${U.formatPaise(j.labourPaise)}
        ${(j.flags || []).map((f) => `<span class="flag">⚑ ${esc(f.text)}</span>`).join('')}
        <div class="acts"><button class="small ghost" data-act="k-dispute" data-id="${j.id}">${hi ? 'मैं सहमत नहीं…' : 'I disagree…'}</button></div></div>`).join('')}
      ${(ks.settlements ?? []).map((st) => `<div class="bubble"><div class="who">${hi ? 'हिसाब' : 'Settlement'}</div>${hi ? 'देय' : 'Payable'} ${U.formatPaise(st.payablePaise)} · ${hi ? 'मिला' : 'paid'} ${U.formatPaise(st.paidPaise)}${st.estimatedScrapFineUg ? `<br>${hi ? 'सोना अंदाज़े पर' : 'gold on estimate'}: ${fine(st.estimatedScrapFineUg)}` : ''}</div>`).join('')}
      <div class="bubble"><button class="small ghost" data-act="export-k">${hi ? 'मेरा खाता डाउनलोड करें (JSON)' : 'Download my account (JSON)'}</button></div>`}
    </div>
    <form class="compose" data-form="voice">
      <div class="hint" style="margin-bottom:4px">🎤 <span class="tag mock">MOCK SPEECH INPUT</span> type what the karigar says, e.g. "haan", "nahi, 9.950 mila tha", "do din aur"</div>
      <div class="row"><input name="said" autocomplete="off" placeholder="${hi ? 'हाँ / नहीं / काम की खबर…' : 'yes / no / progress…'}" /><button>Send</button></div>
    </form>
  </aside>`;
}

function cardExtra(x, p) {
  if (x.type === 'ISSUE') return { jeweller: p.jeweller.name, fine: U.formatFineUg(fineOfIssue(x.payload)) };
  if (x.type === 'RETURN') return { fine: U.formatFineUg(fineOfReturn(x.payload)) };
  return {};
}

/** The one number the karigar must check, shown large. */
function bigFigure(x) {
  const p = x.payload, hi = S.lang === 'hi';
  switch (x.type) {
    case 'ISSUE': return `${U.formatMg(p.gold.reduce((a, g) => a + g.grossMg, 0))} <small>→ ${U.formatFineUg(fineOfIssue(p))} ${hi ? 'शुद्ध' : 'fine'}</small>`;
    case 'RETURN': return `${U.formatFineUg(fineOfReturn(p))} <small>${hi ? 'शुद्ध वापस' : 'fine returned'}</small>`;
    case 'SETTLEMENT': return `${U.formatPaise(p.payablePaise)} <small>${hi ? 'मजदूरी' : 'labour'}</small>`;
    case 'PAYMENT': return `${U.formatPaise(p.amountPaise)} <small>${hi ? 'भेजे गए' : 'sent'}</small>`;
    case 'REFINER_RESULT': return `${U.formatFineUg(p.recoveredFineUg)} <small>${hi ? 'शुद्ध' : 'fine'}</small>`;
    default: return '';
  }
}

/** If "read new messages aloud" is on, speak each newly arrived request once. */
function autoSpeakNew(ks) {
  if (!S.autoSpeak) return;
  const p = ks.parties; if (!p) return;
  const next = (ks.pending ?? []).find((x) => x.waitingFor === 'karigar' && !S.spoken.includes(x.id));
  if (!next) return;
  S.spoken.push(next.id);
  const m = messageFor(S.lang, next.type, next.payload, cardExtra(next, p));
  if (m) speak(m.text, S.lang);
}

// ------------------------------------------------------------------ agent action runners (run only after gate approval)
function runnerFor(a, s) {
  const needPhone = () => { if (!S.online) throw new Error("Karigar's phone is offline, so the message was not delivered. Retry when it is back."); };
  switch (a.kind) {
    case 'CHASE_APPROVAL':
      return async () => { needPhone(); pushChat('jeweller', messageFor(S.lang, 'CHASE_APPROVAL', null, { count: a.data.ids.length }).text); await persist(); return 'sent (mock WhatsApp)'; };
    case 'REMIND_DEADLINE':
      return async () => { needPhone(); const j = s.jobs.find((x) => x.id === a.data.job); pushChat('jeweller', messageFor(S.lang, 'REMIND_DEADLINE', null, { design: j.design, dueDate: j.dueDate }).text); await persist(); return 'sent (mock WhatsApp)'; };
    case 'REVIEW_WASTAGE':
      return async () => {
        await signAs('jeweller', 'DISPUTE', { target: a.data.job, reason: `Joint review requested: wastage above the agreed allowance. ${a.data.evidence.lines.slice(1).join(' | ')}` });
        pushChat('jeweller', S.lang === 'hi' ? 'छीजत तय सीमा से ज़्यादा दिख रही है। साथ में देख लेते हैं, आप अपनी बात "मेरा खाता" में बता सकते हैं।' : 'Wastage looks above the agreed allowance. Let us review together; you can reply from "My account".');
        await persist(); return 'review opened';
      };
    case 'REFINER_FOLLOWUP':
      return async () => {
        const j = s.jobs.find((x) => x.id === a.data.job);
        const rets = s.order.filter((id) => s.get(id).item.statement.type === 'RETURN' && s.get(id).item.statement.payload.job === j.id && s.isEffective(id));
        const lots = rets.flatMap((rid) => s.get(rid).item.statement.payload.scrap.map((lot, i) => ({ rid, i, lot }))).filter((x) => x.lot.provisional);
        const v = await dialog({ title: `Refiner result: ${j.design}`, fields: [
          { name: 'lot', label: 'Scrap lot', type: 'select', options: lots.map((x) => [`${x.rid}:${x.i}`, `${x.lot.kind} ${U.formatMg(x.lot.grossMg)} @ ${x.lot.fineness}‰ (est.)`]) },
          { name: 'fine', label: 'Recovered FINE gold (g)', required: true, placeholder: '0.130' }, { name: 'refiner', label: 'Refiner', required: true, value: '' }], ok: 'Review & sign…' });
        if (!v) throw new Error('Cancelled. Nothing was recorded.');
        const [rid, idx] = v.lot.split(':');
        const payload = { job: j.id, returnId: rid, scrapIndex: Number(idx), recoveredFineUg: parseG(v.fine, 'Recovered fine') * 1000, refiner: v.refiner };
        if (!(await confirmSign('jeweller', 'Sign refiner result?', [describe('REFINER_RESULT', payload, s)]))) throw new Error('Cancelled. Nothing was signed.');
        await signAs('jeweller', 'REFINER_RESULT', payload); return 'recorded';
      };
    case 'PROPOSE_SETTLEMENT':
      return async () => {
        const figs = L.proposeSettlementFigures(L.deriveState(S.jChain)); // recomputed at run time, never stale
        await signAs('jeweller', 'SETTLEMENT', figs); return `settlement sent: payable ${U.formatPaise(figs.payablePaise)}`;
      };
    case 'PAY_VIA_UPI_MOCK':
      return async () => {
        const simulateFailure = S.simFail;
        S.simFail = false; // "fail the NEXT call" only: the retry should go through
        await persist();
        const r = await mockUpiPay({ amountPaise: a.data.amountPaise, payeeVpa: S.vpa, note: 'job-work labour', simulateFailure });
        await signAs('jeweller', 'PAYMENT', { settlement: a.data.settlement, amountPaise: a.data.amountPaise, method: 'UPI_MOCK', reference: r.reference });
        return r.reference;
      };
    default: return async () => { throw new Error(`no runner for ${a.kind}`); };
  }
}

// ------------------------------------------------------------------ events
async function onClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const { act, id } = el.dataset;
  const s = () => L.deriveState(S.jChain, { today: S.today });
  const H = {
    seed: () => guarded(seedDemo),
    'tour-start': () => guarded(tourStart),
    'tour-next': () => guarded(tourNext),
    'tour-end': () => { tour = null; render(); },
    'add-karigar': () => { S.adding = true; render(); },
    'cancel-add': () => { S.adding = false; render(); },
    'open-account': () => { switchTo(id); persist(); render(); window.scrollTo({ top: 0 }); },
    chip: () => {
      const form = el.closest('form');
      form[el.dataset.field].value = id;
      updatePreviews();
    },
    speak: () => speak(el.dataset.text, S.lang),
    'add-lot': () => {
      const box = el.closest('.lots');
      const tpl = document.createElement('div');
      tpl.innerHTML = id === 'piece' ? PIECE_ROW : SCRAP_ROW;
      const row = box.insertBefore(tpl.firstElementChild, el);
      row.querySelector('input.weight').focus();
      updatePreviews();
    },
    'del-lot': () => {
      const box = el.closest('.lots');
      if (box.querySelectorAll('.lot').length > 1) el.closest('.lot').remove();
      else el.closest('.lot').querySelectorAll('input.weight').forEach((x) => { x.value = x.name === 'pstone' ? '0' : ''; });
      updatePreviews();
    },
    reset: () => guarded(async () => { if (await dialog({ title: 'Reset everything?', lines: ['Deletes every karigar account, both ledger copies and all keys from this browser.'], ok: 'Delete everything', danger: true })) { await clearAll(); location.reload(); } }),
    tab: () => { S.phoneTab = id; render(); },
    'clear-conflicts': () => { S.conflicts = []; persist(); render(); },
    verify: () => guarded(doVerify),
    'export-j': () => download(`ledger-jeweller-${accountId()}.json`, S.jChain),
    'export-k': () => download(`my-account-${accountId()}.json`, S.kChain),
    'gate-approve': () => guarded(() => gate.approve(id, 'jeweller')),
    'gate-reject': () => { gate.reject(id, 'jeweller', 'rejected in UI'); },
    'gate-reopen': () => { gate.reopen(id); },
    'j-approve': () => guarded(async () => {
      const x = s().pending.find((p) => p.id === id);
      if (await confirmSign('jeweller', `Approve ${x.type}?`, [describe(x.type, x.payload, s())])) await signAs('jeweller', 'APPROVE', { target: id });
    }),
    'j-reject': () => guarded(async () => {
      const v = await dialog({ title: 'Reject entry', fields: [{ name: 'reason', label: 'Reason (shown to the karigar)', required: true }], ok: 'Reject', danger: true });
      if (v) await signAs('jeweller', 'REJECT', { target: id, reason: v.reason });
    }),
    void: () => guarded(async () => {
      const v = await dialog({ title: 'Void this job?', lines: ['Nothing is deleted. A VOID entry is added, and it only takes effect if the karigar agrees.'], fields: [{ name: 'reason', label: 'Reason', required: true }], ok: 'Sign VOID request', danger: true });
      if (v) await signAs('jeweller', 'VOID', { target: id, reason: v.reason });
    }),
    resolve: () => guarded(async () => {
      const v = await dialog({ title: 'Propose a resolution', fields: [{ name: 'outcome', label: 'Outcome', type: 'select', options: [['agreed_as_recorded', 'Agreed: figures stand as recorded'], ['corrected', 'Corrected (void + re-enter the wrong entry)'], ['withdrawn', 'Withdrawn']] }, { name: 'note', label: 'What was agreed', required: true }], ok: 'Sign & send to karigar' });
      if (v) await signAs('jeweller', 'DISPUTE_RESOLUTION', { dispute: id, outcome: v.outcome, note: v.note });
    }),
    'k-approve': () => guarded(() => karigarDecide(id, true, S.lang === 'hi' ? 'हाँ ✔' : 'Yes ✔')),
    'k-reject': () => guarded(async () => {
      const v = await dialog({ title: 'Karigar says "no". Why?', fields: [{ name: 'reason', label: 'Reason (MOCK SPEECH: typed)', required: true, placeholder: 'e.g. mujhe 9.950 g mila tha' }], ok: 'Send' });
      if (v) await karigarDecide(id, false, v.reason);
    }),
    'k-dispute': () => guarded(async () => {
      const v = await dialog({ title: 'What is wrong? (karigar)', fields: [{ name: 'reason', label: 'Reason (MOCK SPEECH: typed)', required: true }], ok: 'Raise with jeweller' });
      if (v) { await signAs('karigar', 'DISPUTE', { target: id, reason: v.reason }); pushChat('karigar', `⚑ ${v.reason}`); await persist(); }
    }),
  };
  H[act]?.();
}

async function doVerify() {
  const a = await L.verifyChain(S.jChain), b = await L.verifyChain(S.kChain);
  S.verify = { ok: a.ok && b.ok, errors: [...a.errors, ...b.errors], same: a.head === b.head };
  toast(S.verify.ok ? `Both copies verified (${a.length} / ${b.length} records). ${S.verify.same ? 'Identical heads.' : 'Heads differ: sync pending.'}` : 'Verification FAILED', !S.verify.ok);
}

async function karigarDecide(id, yes, said) {
  pushChat('karigar', said);
  if (yes) await signAs('karigar', 'APPROVE', { target: id });
  else await signAs('karigar', 'REJECT', { target: id, reason: said });
  await persist();
}

function onInput(e) {
  if (e.target.closest('[data-form="issue"], [data-form="return"]')) updatePreviews();
}

function onChange(e) {
  // "10" -> "10.000": normalise weights when the field is left.
  if (e.target.classList?.contains('weight')) {
    const mg = tryG(e.target.value);
    if (typeof mg === 'number') e.target.value = U.formatMg(mg).replace(' g', '');
    updatePreviews();
    return;
  }
  const k = e.target.dataset?.bind;
  if (!k) return;
  if (k === 'online') {
    S.online = e.target.checked;
    guarded(async () => {
      if (S.online) { await sync(); pushChat('system', 'Network back: ledger copies merged.'); toast('Phone back online: copies merged'); }
      else pushChat('system', 'Phone has no network. Both sides keep working on their own copy.');
      await persist();
    });
    return;
  }
  S[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
  if (k === 'autoSpeak' && S.autoSpeak) S.spoken = []; // start fresh: read the current request
  persist(); render();
}

async function onSubmit(e) {
  const form = e.target.closest('[data-form]');
  if (!form || form.method === 'dialog') return;
  e.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  const kind = form.dataset.form;
  await guarded(async () => {
    if (kind === 'open') return openAccount(f);
    if (kind === 'issue') {
      const payload = {
        design: f.design.trim(), category: f.category,
        gold: [{ grossMg: parseG(f.gross, 'Gross weight'), fineness: parseInt10(f.fineness, 'Purity', 1, 1000), form: f.form }],
        wastageBp: U.parsePercentToBp(f.wastage), labour: { mode: f.lmode, ratePaise: U.parseRupeesToPaise(f.rate) }, dueDate: f.due,
        ...(f.cust ? { customerDate: f.cust } : {}),
      };
      const fu = fineOfIssue(payload);
      const ok = await confirmSign('jeweller', 'Issue gold?', [
        `${esc(payload.design)} (${esc(payload.category)})`,
        `${U.formatMg(payload.gold[0].grossMg)} × ${payload.gold[0].fineness}‰ = <b>${U.formatFineUg(fu)} fine</b> <span class="hint">(${U.formatFineUgExact(fu)})</span>`,
        `Wastage allowance ${U.formatBp(payload.wastageBp)} · labour ${U.formatPaise(payload.labour.ratePaise)} ${payload.labour.mode.replace('_', ' ')} · due ${esc(payload.dueDate)}`]);
      if (!ok) return;
      await signAs('jeweller', 'ISSUE', payload);
      S.prefs = { category: f.category, fineness: f.fineness, form: f.form, wastage: f.wastage, lmode: f.lmode, rate: f.rate };
      await persist();
      if (!S.online) toast("Saved. The karigar's phone is offline, so he will see it when it reconnects.");
      return;
    }
    if (kind === 'return') {
      const { pieces, scrap } = readReturnRows(form);
      if (!pieces.length && !scrap.length) throw new Error('Enter the weight of at least one piece or scrap lot.');
      for (const [i, q] of pieces.entries()) {
        const input = q.huidInput; delete q.huidInput;
        if (!input) continue;
        const h = await mockHuidLookup(input);
        if (!h.ok) throw new Error(`Piece ${i + 1} HUID: ${h.message}`);
        q.huid = h.huid; toast(`${HUID_LABEL}: ${h.message}`);
      }
      const payload = { job: f.job, pieces, scrap, final: !!f.final };
      const ok = await confirmSign('jeweller', 'Record return?', [
        ...pieces.map((q) => `${esc(q.label)}: ${U.formatMg(q.grossMg)} − stones ${U.formatMg(q.stoneMg)} = ${U.formatMg(q.grossMg - q.stoneMg)} × ${q.fineness}‰ = <b>${U.formatFineUg((q.grossMg - q.stoneMg) * q.fineness)} fine</b>${q.huid ? ` · HUID ${esc(q.huid)} <span class="tag mock">MOCK</span>` : ''}`),
        ...scrap.map((q) => `${q.kind}: ${U.formatMg(q.grossMg)} × ${q.fineness}‰ = <b>${U.formatFineUg(q.grossMg * q.fineness)} fine</b>${q.provisional ? ' (estimate until refiner)' : ''}`),
        `Total returned: <b>${U.formatFineUg(fineOfReturn(payload))} fine</b>${payload.final ? ' · closes the job' : ''}`]);
      if (!ok) return;
      await signAs('jeweller', 'RETURN', payload); return;
    }
    if (kind === 'opening') {
      const neg = (v) => v.trim().startsWith('-');
      const g = parseG(f.gold.replace('-', '') || '0', 'Gold') * 1000 * (neg(f.gold) ? -1 : 1);
      const c = U.parseRupeesToPaise(f.cash.replace('-', '') || '0') * (neg(f.cash) ? -1 : 1);
      const payload = { goldUg: g, cashPaise: c, source: f.source, note: f.note };
      if (await confirmSign('jeweller', 'Record opening balance?', [describe('OPENING_BALANCE', payload)])) await signAs('jeweller', 'OPENING_BALANCE', payload);
      return;
    }
    if (kind === 'voice') {
      const said = f.said?.trim(); if (!said) return;
      form.reset();
      const ks = L.deriveState(S.kChain, { today: S.today });
      const mine = ks.pending.filter((x) => x.waitingFor === 'karigar');
      const u = mockUnderstand(said);
      if ((u.intent === 'approve' || u.intent === 'reject') && mine.length) {
        // Voice yes/no applies to the OLDEST waiting entry only, which is the one shown first on the phone.
        await karigarDecide(mine[0].id, u.intent === 'approve', said);
        toast(`${SPEECH_LABEL}: understood "${u.intent}" for ${mine[0].type}`);
      } else {
        pushChat('karigar', said);
        const job = ks.jobs.find((j) => j.issueStatus === 'approved' && !j.isFinal);
        await signAs('karigar', 'NOTE', { text: said, ...(job ? { job: job.id } : {}) });
        toast(`${SPEECH_LABEL}: saved as a progress note`);
      }
      await persist();
    }
  });
}

async function openAccount(f) {
  startNewAccount();
  if (!S.jewellerKey) S.jewellerKey = await generateKeyPair();
  if (!S.shop) S.shop = f.shop;
  S.keys = { karigar: await generateKeyPair() };
  S.lang = f.lang; S.vpa = f.vpa || 'karigar@mockupi';
  const consentText = f.lang === 'hi'
    ? 'इसमें सिर्फ़ हमारे काम का वज़न, तारीख और पैसे दर्ज होंगे।'
    : 'Only weights, dates and amounts for our job-work are stored.';
  const payload = { parties: { jeweller: { name: S.shop, publicJwk: S.jewellerKey.publicJwk }, karigar: { name: f.karigar, publicJwk: S.keys.karigar.publicJwk, language: f.lang } },
    terms: { wastageBasis: f.basis, allowanceMode: f.mode }, consent: { text: consentText, language: f.lang } };
  const acct = `acct-${randomNonce()}`;
  await signAs('jeweller', 'OPEN_ACCOUNT', payload, acct);
  S.current = acct; S.adding = false;
  pushChat('system', 'Account created. Waiting for the karigar to accept on his phone.');
  await persist();
  return acct;
}

/** Synthetic demo shop with three karigars in different situations. Invented weights, real signed code paths. */
async function seedDemo() {
  if (!S.shop) S.shop = 'Demo Jewellers (synthetic)';
  const T = S.today;
  const k = (id) => signAs('karigar', 'APPROVE', { target: id });
  const base = { vpa: 'karigar@mockupi', basis: 'finished_net', mode: 'fixed' };

  // 1. Imran: opening balance from an old bahi page, one job due next week. All calm.
  await openAccount({ ...base, karigar: 'Imran (demo)', lang: 'en' });
  await k(S.jChain[0].item.id);
  await k(await signAs('jeweller', 'OPENING_BALANCE', { goldUg: 1_250_000, cashPaise: 80_000, source: 'bahi_page', note: 'page 14, carried forward' }));
  await k(await signAs('jeweller', 'ISSUE', { design: 'Ring set, order D-5', category: 'ring', gold: [{ grossMg: 6_200, fineness: 916, form: 'old_jewellery' }], wastageBp: 200, labour: { mode: 'per_piece', ratePaise: 60_000 }, dueDate: addDays(T, 6) }));
  pushChat('system', 'SYNTHETIC demo data: all names and weights are invented.');

  // 2. Sujoy: one returned job within allowance (labour owed), one new issue he has not confirmed yet.
  await openAccount({ ...base, karigar: 'Sujoy (demo)', lang: 'hi' });
  await k(S.jChain[0].item.id);
  const s1 = await signAs('jeweller', 'ISSUE', { design: 'Earrings, order D-3', category: 'earring', gold: [{ grossMg: 8_000, fineness: 995, form: 'wire' }], wastageBp: 250, labour: { mode: 'per_gram', ratePaise: 30_000 }, dueDate: addDays(T, -1) });
  await k(s1);
  await k(await signAs('jeweller', 'RETURN', { job: s1, final: true, pieces: [{ label: 'earring pair', grossMg: 8_520, stoneMg: 120, fineness: 916 }], scrap: [{ kind: 'filings', grossMg: 90, fineness: 916, provisional: false }] }));
  await signAs('jeweller', 'ISSUE', { design: 'Necklace, order D-4', category: 'necklace', gold: [{ grossMg: 22_000, fineness: 995, form: 'bar' }], wastageBp: 300, labour: { mode: 'per_gram', ratePaise: 40_000 }, dueDate: addDays(T, 12) });
  pushChat('system', 'SYNTHETIC demo data: all names and weights are invented.');

  // 3. Ramesh: wastage above the allowance on one job, another overdue with a wedding close.
  await openAccount({ ...base, karigar: 'Ramesh (demo)', lang: 'hi' });
  await k(S.jChain[0].item.id);
  const j1 = await signAs('jeweller', 'ISSUE', { design: 'Bangle pair, order D-1', category: 'bangle', gold: [{ grossMg: 10_000, fineness: 995, form: 'bar' }], wastageBp: 50, labour: { mode: 'per_gram', ratePaise: 35_000 }, dueDate: addDays(T, -3) });
  await k(j1);
  await k(await signAs('jeweller', 'RETURN', { job: j1, final: true, pieces: [{ label: 'bangle pair', grossMg: 10_900, stoneMg: 250, fineness: 916 }], scrap: [{ kind: 'filings', grossMg: 150, fineness: 916, provisional: true }] }));
  await k(await signAs('jeweller', 'ISSUE', { design: 'Chain, order D-2', category: 'chain', gold: [{ grossMg: 15_500, fineness: 995, form: 'wire' }], wastageBp: 300, labour: { mode: 'per_gram', ratePaise: 25_000 }, dueDate: addDays(T, -1), customerDate: addDays(T, 2) }));
  pushChat('system', 'SYNTHETIC demo data: all names and weights are invented.');
  await persist();
}

// ------------------------------------------------------------------ guided tour
// Plays one complete job on its own demo account. Each step performs the real action through the same
// signed code paths and approval gate a person would use; the tour just clicks for you.
const TOUR = [
  { title: 'A jeweller opens a shared account', hl: '#card-account',
    text: 'The jeweller adds a karigar. The account is created with consent text in the karigar\'s language, and nothing can be recorded until the karigar accepts it on his own phone.',
    run: async () => { if (!S.shop) S.shop = 'Demo Jewellers (synthetic)'; tour.account = await openAccount({ karigar: 'Tour Karigar (demo)', lang: 'hi', vpa: 'karigar@mockupi', basis: 'finished_net', mode: 'fixed' }); } },
  { title: 'The karigar accepts on his phone', hl: '.phone',
    text: 'He taps ✔ हाँ (or says "haan"). That is his digital signature. From now on he keeps his own full copy of the ledger.',
    run: async () => { await karigarDecide(S.jChain[0].item.id, true, 'हाँ ✔'); } },
  { title: 'The jeweller issues 10 g of gold', hl: '.phone',
    text: '10.000 g of 995 gold = 9.950 g pure gold, for a bangle pair, wastage 0.5%, due in 2 days. The karigar instantly gets a voice note in Hindi with the key number shown large. Note: the balance has NOT changed yet.',
    run: async () => { await signAs('jeweller', 'ISSUE', { design: 'Bangle pair, tour order', category: 'bangle', gold: [{ grossMg: 10_000, fineness: 995, form: 'bar' }], wastageBp: 50, labour: { mode: 'per_gram', ratePaise: 35_000 }, dueDate: addDays(S.today, 2), customerDate: addDays(S.today, 3) }); } },
  { title: 'The karigar confirms by voice', hl: '#card-account',
    text: 'He says "haan, sahi hai". Only now does the entry count: the jeweller\'s screen shows the karigar holds 9.950 g of pure gold. Both phones show the same number.',
    run: async () => { await karigarDecide(pendingFor('karigar')[0].id, true, 'haan, sahi hai'); } },
  { title: 'The agent chases the deadline', hl: '#card-agent',
    text: 'The order is due in 2 days and the customer\'s wedding is close, so the case agent proposes a reminder. The jeweller approves it, the message goes out, and the karigar replies with a progress update.',
    run: async () => { await approveAgent('REMIND_DEADLINE'); await karigarSays('do din aur lagenge'); } },
  { title: 'The bangles come back', hl: '#card-jobs',
    text: 'The karigar returns 10.900 g of bangles with 0.250 g of stones (22K) plus 0.150 g of filings. The app subtracts the stones, converts everything to pure gold and reconciles to the milligram: 57 mg was lost, but only 49 mg was allowed. The job is flagged "please review", not as an accusation.',
    run: async () => {
      const job = L.deriveState(S.jChain).jobs[0].id;
      await signAs('jeweller', 'RETURN', { job, final: true, pieces: [{ label: 'bangle pair', grossMg: 10_900, stoneMg: 250, fineness: 916 }], scrap: [{ kind: 'filings', grossMg: 150, fineness: 916, provisional: true }] });
      await karigarDecide(pendingFor('karigar')[0].id, true, 'हाँ ✔');
    } },
  { title: 'A fair, evidence-based review', hl: '#card-disputes',
    text: 'The agent assembles only facts both sides signed into an evidence pack, and the jeweller opens a joint review. They re-weigh together and agree the figures stand; the karigar approves the resolution on his phone. Settlement was blocked until this was resolved.',
    run: async () => {
      await approveAgent('REVIEW_WASTAGE');
      const d = L.deriveState(S.jChain).disputes.find((x) => x.open);
      await signAs('jeweller', 'DISPUTE_RESOLUTION', { dispute: d.id, outcome: 'agreed_as_recorded', note: 'Re-weighed together; filings were slightly under. Figures stand.' });
      await karigarDecide(pendingFor('karigar')[0].id, true, 'theek hai');
    } },
  { title: 'Settlement, approved by both', hl: '.phone',
    text: 'The agent drafts the settlement from the ledger: ₹3,727.50 labour, and the 8 mg gold difference carried forward. The filings\' purity is still an estimate, so the settlement marks that part PROVISIONAL and both sign that too; estimated gold can never be converted to cash. It cannot be altered or based on stale numbers. The karigar approves it.',
    run: async () => { await approveAgent('PROPOSE_SETTLEMENT'); await karigarDecide(pendingFor('karigar')[0].id, true, 'हाँ ✔'); } },
  { title: 'Paid the same day', hl: '#card-account',
    text: 'The jeweller approves the payment (MOCK UPI: no real money moves) and the karigar confirms he received it. Labour owed is now ₹0, weeks earlier than a month-end settle-up.',
    run: async () => { await approveAgent('PAY_VIA_UPI_MOCK'); await karigarDecide(pendingFor('karigar')[0].id, true, 'paise mil gaye'); } },
  { title: 'Proof nobody changed anything', hl: '#card-verify',
    text: 'Both copies of the ledger are verified: every entry is signed and hash-chained, and the jeweller\'s and karigar\'s copies are identical. Editing any old weight would break the chain on both phones. That\'s the tour! Explore freely, or open the other demo karigars from the list.',
    run: async () => { await doVerify(); } },
];

const pendingFor = (who) => L.deriveState(S.kChain).pending.filter((x) => x.waitingFor === who);
async function approveAgent(kind) {
  render(); // registers the agent's current proposals with the gate
  const a = gate.list().find((x) => x.key.startsWith(`${S.current}|`) && x.kind === kind && x.status === 'awaiting_approval');
  if (!a) throw new Error(`The agent has no ${kind} proposal right now`);
  await gate.approve(a.id, 'jeweller');
  if (a.status !== 'done') throw new Error(a.error ?? `${kind} did not complete`);
}
async function karigarSays(text) {
  pushChat('karigar', text);
  const job = L.deriveState(S.kChain).jobs.find((j) => j.issueStatus === 'approved' && !j.isFinal);
  await signAs('karigar', 'NOTE', { text, ...(job ? { job: job.id } : {}) });
}

async function tourStart() {
  tour = { step: 0, done: -1 };
  S.phoneTab = 'chat';
  render();
}
async function tourNext() {
  if (!tour) return;
  const step = TOUR[tour.step];
  if (tour.done < tour.step) {
    if (tour.account && S.current !== tour.account) switchTo(tour.account);
    await step.run();
    tour.done = tour.step;
  } else if (tour.step < TOUR.length - 1) {
    tour.step += 1;
  }
}

function renderTour() {
  const box = $('#tour');
  if (!tour) { box.innerHTML = ''; box.hidden = true; return; }
  box.hidden = false;
  const step = TOUR[tour.step];
  const ran = tour.done >= tour.step;
  const last = tour.step === TOUR.length - 1;
  box.innerHTML = `<div class="tour-head"><b>Guided tour</b> <span class="hint">step ${tour.step + 1} of ${TOUR.length}</span><span style="flex:1"></span><button class="small ghost" data-act="tour-end">✕ Close</button></div>
    <div class="tour-bar"><span style="width:${((tour.step + (ran ? 1 : 0)) / TOUR.length) * 100}%"></span></div>
    <h3>${esc(step.title)}</h3><p>${esc(step.text)}</p>
    <div class="row">${ran
      ? (last ? '<button data-act="tour-end">Finish</button>' : '<button data-act="tour-next">Next step →</button>')
      : '<button data-act="tour-next">▶ Do this step</button>'}</div>`;
  if (ran && step.hl) {
    const el = document.querySelector(step.hl);
    if (el) { el.classList.add('tour-hl'); if (!el.classList.contains('phone')) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  }
}

function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

boot();
