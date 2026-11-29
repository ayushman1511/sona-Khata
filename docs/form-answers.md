# HackCulture submission form: copy-paste answers

One section per field, in the form's order. Text is plain (no markdown) so it pastes cleanly.

---

## Theme *
Jeweltech

## Project Title *
Sona Khata: a shared, voice-first gold ledger for jewellers and karigars

## Brief Explanation of the Idea *
Jewellers give gold to karigars (artisan goldsmiths) by weight and get finished jewellery back weeks later, minus an agreed wastage allowance. Today each side tracks this in its own notebook, so the numbers drift apart, wastage is disputed, wedding deadlines are missed and karigars wait weeks to be paid. Sona Khata replaces the two notebooks with one shared ledger. Every issue, return and payment is weighed to the milligram, reconciled automatically on pure (fine) gold, and counts only after both the jeweller and the karigar approve it. The karigar confirms by WhatsApp voice in his own language. An AI case agent chases deadlines, flags unusual wastage for a joint review, and drafts settlements and payments, but never moves gold or money without a human's approval.

## Describe your proposed solution and what makes it innovative *
Sona Khata covers the whole job-work cycle: the jeweller issues gold, the karigar confirms, the agent tracks the deadline, the karigar returns pieces and scrap, the app reconciles, and both sides approve the settlement and payment.

What makes it innovative:
1. Two-party truth instead of one side's notebook. Every entry is digitally signed by the person who made it and hash-chained to the previous one, so any later edit or deletion is detectable. A gold or money entry changes no balance until the other party approves it. Mistakes are corrected openly with an entry both sides approve, never by editing.
2. Exact gold maths, not AI guesses. Weights are whole milligrams and purity is parts per thousand, so fine gold is computed exactly (1 mg of 22K = 916 micrograms of pure gold) after subtracting stones and adding scrap. The agreed wastage is applied and the balance is shown to the milligram. This core is deterministic and covered by 48 automated tests.
3. The karigar has full access to his own account. His phone keeps its own copy of the ledger and verifies every signature itself, which meets the problem's official boundary.
4. An agent that does the chasing, never the deciding. It remembers every job and deadline, nudges before a customer's wedding date is missed, turns unusual wastage into a signed evidence pack framed as "please review" (never an accusation), drafts settlements, and prepares payments. Every action touching gold or money waits at a human approval gate, settlements need both parties, and failed actions (e.g. a payment timeout) are kept and retried only after fresh approval.
5. Built for real conditions: voice-first on WhatsApp in the karigar's language, works offline (both sides keep writing and the copies merge safely when the network returns), and runs on entry-level Android phones as a PWA.

Honest status: the ledger, reconciliation, two-party approval, offline sync, jeweller app, simulated karigar phone and rule-based agent work today. UPI, HUID/hallmarking, WhatsApp and speech are clearly labelled mocks, as the rules allow. Next: AI that reads the digital scale from a photo, AI that converts old handwritten bahi-khata pages into opening balances (with a human checking every row), a wastage anomaly model per design type, and real Indic voice.

## What tech stacks, tools and dataset did you use? *
Prototype (built and working):
- Frontend: Progressive Web App in plain JavaScript (ES modules), HTML and CSS. No framework and no build step, so it stays light on entry-level Android phones.
- Offline: Service Worker for the app shell and IndexedDB for each device's copy of the ledger.
- Security and integrity: Web Crypto API (SHA-256 hash chain over canonical JSON, ECDSA P-256 digital signatures for each party).
- Ledger engine: pure JavaScript functions with integer-only arithmetic (milligrams, parts per thousand, micrograms, paise; BigInt for large products).
- Agent: rule-based case planner plus a human approval gate.
- Testing and CI: Node.js built-in test runner (48 tests), GitHub Actions on Node 20 and 22.
- Mocks, clearly labelled: UPI payment, HUID lookup, WhatsApp channel, speech (ASR/TTS).

Planned next: WhatsApp Business API, Bhashini / AI4Bharat for Indic speech recognition and text-to-speech, a vision model for reading scale displays and handwritten ledger pages, an LLM with tool calling layered over the existing approval gate, and a FastAPI + PostgreSQL sync server.

Dataset: no real dataset yet. All weights and rates in the app and tests are synthetic test values, labelled as such. The problem framing comes from the official Tech4Bharat 2026 problem statement 2.2. We plan to collect 300+ photos of shop scale displays and anonymised ledger pages (with consent) to train and measure the AI components.

## How would this scale or sustain itself beyond the hackathon (business model, scalability)? *
Business model: the jeweller pays a monthly subscription, because he gains control over gold that is out with many karigars and spends less time on disputes and month-end reconciliation. The karigar side is free, which removes adoption friction on the side with less power. The price will be set after interviews with jewellers.

Growth: (1) a higher tier for manufacturers and wholesalers who work with dozens of karigars; (2) jewellers' associations as a sales channel, since one association reaches many shops; (3) bundling with digital-scale vendors, since the scale reader removes typing. Every karigar works for several jewellers, so each new jeweller brings karigars who are already on the app, and each karigar brings his other jewellers.

Longer term: every karigar builds a verified, portable record of work delivered and paid. That record can support credit, insurance or better rates for artisans, which is a second revenue line through partners and a job-creation story.

Scalability: the ledger logic runs on each phone and every copy verifies itself, so a server only has to store and relay signed entries. That keeps hosting costs low per shop. The app works offline and on low-end phones, and an assisted path (e.g. a JanAI Café) can serve karigars without smartphones.

## Did you talk to any MSME owners or users while building? What did you learn and how did it contribute? (NA if no) *

ONLY ONE of these is honest for you. Do not submit the other.

Option A (no interviews happened):
NA. We have not yet interviewed jewellers or karigars. We built the prototype from the official problem statement and kept every uncertain business rule configurable: whether wastage applies to the finished weight or the gold issued, and whether unused allowance belongs to the karigar. Our interview plan (5+ jewellers and 5+ karigars, ledger and slip artefacts, scale photos) is ready, and the answers will set these defaults before the finale.

Option B (if you did talk to someone): replace the brackets with what really happened.
We spoke to [number] jewellers and [number] karigars in [market/city]. We learned [2–3 concrete findings, e.g. how issue is recorded, how wastage is agreed, how long payment takes, one quote]. This changed our build by [what you changed or configured because of it].

## Upload your Project Presentation (PPT/PDF)
docs/Sona-Khata-pitch.pdf (PDF is safest; it looks the same everywhere). Fill in the team line on slide 1 first.

## GitHub Repository Link *
https://github.com/ayushman1511/sona-khata

## Deployed Application Link (optional)
https://sona-khata.vercel.app
(Opens the jeweller app. Click "Load synthetic demo" to see a full worked example.)

## Demo Video Link (optional; must be a public YouTube URL)
Leave empty unless you upload a video. Do NOT put the GitHub link here.
