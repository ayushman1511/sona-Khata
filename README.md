# Sona Khata

**A shared, voice-first gold ledger for jewellers and karigars.**

[![tests](https://github.com/ayushman1511/sona-Khata/actions/workflows/test.yml/badge.svg)](https://github.com/ayushman1511/sona-Khata/actions/workflows/test.yml)
&nbsp;**Live demo:** [sona-khata.vercel.app](https://sona-khata.vercel.app) (click **▶ Start the guided tour**)

Built for **Tech4Bharat 2026** (JanAI Mass Entrepreneurship Challenge), Theme 2 *Jeweltech*, Problem 2.2: *"Gold given to karigars for job-work is tracked on trust, and disputes follow"* (Agentic AI).

---

## The problem

Jewellers issue gold to karigars (artisan goldsmiths) by weight and receive finished pieces back weeks later, less an agreed wastage allowance. Each side records this in its own notebook (*bahi-khata*). Wastage is agreed verbally, deadlines are chased by phone, and accounts are settled at month end.

The two records drift apart. The results are unexplained gold losses, disputes that damage long working relationships, missed wedding dates, and artisans who wait weeks to be paid.

## The solution

Sona Khata replaces two private notebooks with **one ledger that both parties sign**.

| | |
|---|---|
| **Two-party approval** | A gold or money entry changes no balance until the other party approves it. Settlements always require both parties. |
| **Tamper-evident** | Every entry is signed by its author (ECDSA P-256) and hash-chained (SHA-256). Editing, deleting or reordering any past entry is detectable on either device. |
| **Exact gold arithmetic** | Weights in milligrams and purity in parts per thousand give pure (fine) gold exactly, in micrograms. Stones are deducted, scrap is credited and the agreed wastage is applied. No floating point anywhere. |
| **Karigar owns his account** | The karigar's phone keeps its own copy of the ledger, verifies every signature itself, and can export the full account. |
| **Human-gated agent** | A case agent proposes reminders, wastage reviews, settlements and payments. Nothing that touches gold or money runs without a person's approval. |
| **Offline-first** | Both sides keep working without a network; copies merge safely on reconnect, and any conflict is surfaced for a person to resolve. |
| **Voice-first, vernacular** | The karigar confirms with "haan" / "nahi" on WhatsApp in his own language. Each request shows the one number he must check in large type, and it can be read aloud in Hindi by the phone's own voice. |
| **Many karigars, one view** | A shop dashboard shows the gold each karigar holds, labour owed and open jobs. Karigars are sorted by what needs attention first: overdue work, close wedding dates, disputes and unconfirmed entries. |
| **Fast, safe entry** | Purity and due-date shortcuts, a live pure-gold preview as you type, and each karigar's usual purity, wastage and rate remembered. One return can record any number of pieces and scrap lots, and a partial delivery keeps the job open. |

### The job-work cycle

```
Issue ──► Confirm ──► Track ──► Return ──► Reconcile ──► Settle ──► Pay
jeweller   karigar     agent     both       automatic     both       jeweller → karigar confirms receipt
signs      approves    nudges    approve    (to the mg)   approve
```

---

## Getting started

**Requirements:** Node.js 20+ (tests only, no dependencies) and any static file server.

```bash
git clone https://github.com/ayushman1511/sona-Khata.git
cd sona-Khata
npm test                         # 54 tests, no install step
python3 -m http.server 8766      # then open http://localhost:8766/app/
```

No environment variables are needed. See [`.env.example`](.env.example) for the keys that planned integrations will use.

### Demo walkthrough

- **▶ Guided tour (2 minutes).** Plays one complete job in 10 steps, from opening the account through issue, voice confirmation, deadline reminder, return, wastage review, settlement and payment to verification. Each step runs the real signed action and explains what changed on both phones.
- **Demo shop with 3 karigars.** Loads three karigars in different situations: one calm, one with an unconfirmed issue and labour owed, and one with overdue work and wastage above the allowance. Click a karigar in the dashboard to open his account, then:
  1. In **Case agent**, approve the proposed actions.
  2. On the karigar's phone (right), tap ✔ हाँ / ✖ नहीं, press 🔊 to hear the message, or type `haan`, `nahi`, or a progress update.
  3. Untick **phone has network**, record an entry on each side, then reconnect and click **Verify both copies**.
  4. Tick **Make the next MOCK UPI call fail** to see a failed payment and an approved retry.

All names, weights and amounts in the demos are synthetic.

---

## Architecture

```
src/core/          shared by the app and the tests; pure, deterministic
  units.js         integer units, exact parsing and rounding
  crypto.js        canonical JSON, SHA-256, ECDSA P-256 (Web Crypto API)
  reconcile.js     fine-gold reconciliation per job
  ledger.js        signed, hash-chained entries; validation; state derivation; offline merge
  agent.js         case planner: turns ledger state into proposed actions
  portfolio.js     shop-wide view across karigar accounts, sorted by attention
  gate.js          human approval gate: runs an action only after approval; keeps failures
src/mocks/         upi.js, huid.js, whatsapp.js, speech.js (each labelled MOCK)
app/               PWA: karigar dashboard, jeweller app, simulated karigar phone, guided tour
test/              node:test suites
```

**Ledger model.** Each entry is a statement `{account, author, type, payload, ts, nonce}`. Its id is the SHA-256 of its canonical JSON, and the author signs that id. Records chain as `hash = SHA-256(seq, prevHash, id, signature)`. Signatures cover content, not position, so entries written offline can be appended later without re-signing. Both devices replay the same chain through `deriveState()` and arrive at identical balances.

**Reconciliation rules.**
- `fine (µg) = weight (mg) × purity (‰)`
- `loss = fine issued − fine returned`
- `allowance = ⌈basis × wastage % ⌉`, rounded in the karigar's favour
- Scrap whose purity is only an estimate keeps the gold balance **provisional** until the refiner reports. A settlement may carry that gold forward only if the estimated amount is in the figures both parties sign; it can never be converted to cash.

Two things are configurable per account, because practice varies between shops: the basis (finished net weight or gold issued), and whether unused allowance is credited to the karigar.

**Entry types.** `OPEN_ACCOUNT`, `OPENING_BALANCE`, `ISSUE`, `RETURN`, `REFINER_RESULT`, `SETTLEMENT`, `PAYMENT`, `VOID`, `DISPUTE`, `DISPUTE_RESOLUTION`, `NOTE`, `APPROVE`, `REJECT`.

**Tech stack.** Vanilla JavaScript (ES modules), Web Crypto API, IndexedDB, Service Worker, Node.js test runner, GitHub Actions and Vercel. There is no framework and no build step, which keeps the app light enough for entry-level Android phones.

---

## Project status

| Component | Status |
|---|---|
| Fine-gold reconciliation, integer units | ✅ Implemented and tested |
| Signed, hash-chained ledger; tamper detection | ✅ Implemented and tested |
| Two-party approval, voids, disputes, settlement and payment rules | ✅ Implemented and tested |
| Offline copies and conflict-safe merge | ✅ Implemented. The transport is simulated: both devices run in one browser tab |
| Jeweller PWA, multi-karigar dashboard, karigar account view, JSON export | ✅ Implemented |
| Guided demo tour | ✅ Implemented |
| Case agent and human approval gate | ✅ Implemented (rule-based; LLM layer planned) |
| UPI payments | 🟣 Mock, clearly labelled, no money moves |
| HUID / hallmark lookup | 🟣 Mock (format check only) |
| WhatsApp channel | 🟣 Mock (simulated phone in the app) |
| Text-to-speech (messages read aloud) | ✅ Real, using the device's own voices (Web Speech API); quality depends on the device |
| Speech recognition | 🟣 Mock (typed text, keyword matching) |
| Scale-display reading from a photo | 🔜 Planned |
| Handwritten bahi-khata page digitisation | 🔜 Planned |
| Wastage anomaly model per design category | 🔜 Planned |

All weights, rates and names in the app and tests are **synthetic**. No field data is included.

### Testing

`npm test` runs 54 tests on Node 20 and 22 in CI. They cover:
- **Exact arithmetic:** hand-worked milligram and microgram cases, including a test that one extra milligram of 22K gold moves the balance by exactly 916 µg.
- **Ledger integrity:** forgery, deletion, reordering and tampering are all detected.
- **Approval rules:** no self-approval or double approval; stale or altered settlements are refused; estimated scrap is never converted to cash; overpayment is refused.
- **Offline merge:** copies merge correctly, and conflicts are reported rather than dropped.
- **The approval gate:** agent actions never run without a human.

### Known limitations

- In the demo, both parties' signing keys live in one browser. Production needs a key on the karigar's own device, and a custody design for karigars without smartphones.
- There is no sync server, key rotation or encryption at rest yet.
- Karigar messages are in Hindi and English only, and still need a native-speaker review.

---

## Roadmap

1. **Field research** with jewellers and karigars, to freeze the data model and default wastage rules.
2. **Sync server** that only stores and verifies signed entries, plus key management.
3. **AI components**, each with a measured metric:
   - scale-display reader: exact-match accuracy
   - ledger-page digitisation: field-level accuracy
   - wastage anomaly flags: precision and recall
4. **Real channels:** WhatsApp Business API, and Bhashini / AI4Bharat speech for Hindi, Bengali and more.
5. **Pilot** with real jeweller–karigar pairs alongside their existing notebooks.

## Business model

Jewellers pay a monthly subscription for control over gold out with karigars and fewer disputes. The karigar side is free. Over time, each karigar builds a verified, portable record of work delivered and paid, which can support access to credit and better opportunities.
