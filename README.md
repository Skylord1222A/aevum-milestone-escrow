# Milestone Escrow — Aevum Builder Challenge #1 (QDay)

Crowdfunding where backers only pay for milestones that are actually
delivered. Backers lock test stablecoin in a campaign escrow; the
creator submits milestone proof; a Gemini judge verifies it against
the milestone brief; the contract releases the tranche — or locks it
for human review / refunds the backers.

**Testnet only, test tokens only.** No real money, no mainnet, no
production claims.

## Links

- **Live demo:** https://aevum-milestone-escrow-frontend.vercel.app/
- **Demo video (3:01):** https://youtu.be/07MKILFWsGw
- **GitHub:** https://github.com/Skylord1222A/aevum-milestone-escrow
- **DoraHacks:** https://dorahacks.io/hackathon/qday/detail
- **X post:** https://x.com/Dannyart_/status/2130818968080290085
- **Explorer:** https://explorer-test.qday.info
- **Contract:** `0x639f36b77427a847fe619F6Db58bF24Ace562997` (Aevum Testnet, chain 44005)

## The problem

Crowdfunding milestones go undelivered and backers have no recourse.
Today a backer sends money up front and hopes: if the creator ships
nothing, stalls, or ships something different from what was promised,
the money is already gone. There is no neutral check between "promise"
and "payment", and no cheap way for a small campaign to prove delivery.

Milestone Escrow puts a verifiable gate between the two:

1. Backers lock funds in escrow — the creator cannot touch them yet.
2. The creator submits proof of the milestone (text + SHA-256 hash
   stored on-chain).
3. An off-chain Gemini judge checks the proof quote-verbatim against
   the milestone brief.
4. The contract releases the tranche only on a high-confidence
   APPROVED verdict. Anything else refunds or locks the funds for a
   human reviewer.

## Architecture

```
  Backer ── tUSD8 ──► ┌──────────────────────────┐
                      │  MilestoneEscrow (Aevum   │
  Creator ─ proof ──► │  Testnet, chain 44005)   │──► tranche to creator
                      │                          │      (APPROVED only)
  Judge oracle ─────► │  createCampaign / back / │
  (Gemini verdict)    │  submitMilestone /       │──► refund to backers
                      │  submitVerdict /         │      (REJECTED)
                      │  resolveLocked /         │
                      │  claimRefund             │──► locked, human review
                      └──────────────────────────┘      (NEEDS_REVIEW)
                              ▲   ▲
                              │   │
              ┌───────────────┘   └───────────────┐
              │ judge/judge.py (Gemini, REST)    │
              │ verify.py / verdict_to_call.py    │
              └───────────────────────────────────┘
                              ▲
              ┌───────────────┴───────────────┐
              │ frontend/ (static, ethers v6) │
              │ create / back / submit / view │
              └───────────────────────────────┘
```

Flow:

```
createCampaign(title, brief, goal, deadline)
        │
        ▼
back(campaignId, amount)            # tUSD8 locked; approve first
        │
        ▼
submitMilestone(campaignId, evidenceHash, evidenceURI)
        │  evidenceHash = SHA-256 of the proof text
        ▼
judge.py --brief ... --evidence-file proof.txt
        │  Gemini returns structured verdict JSON
        ▼
submitVerdict(campaignId, evidenceHash, verdict, confidenceBps,
              releaseBps, verdictHash)   # judgeOracle only
        │
        ├── APPROVED (confidence ≥ 8000 bps) → TrancheReleased
        ├── REJECTED                         → backers claimRefund
        └── NEEDS_REVIEW                     → LockedForReview →
                                               owner resolveLocked
                                               (release or refund)
```

## Contract

`contracts/MilestoneEscrow.sol` (see `DEPLOY.md` for deploy steps).

Key functions — the frontend, judge and docs match these exactly:

| Function | Who | What it does |
|---|---|---|
| `createCampaign(title, milestoneBrief, goal, deadline)` → `id` | anyone | Opens a campaign |
| `back(campaignId, amount)` | backer | Locks tUSD8 in escrow |
| `submitMilestone(campaignId, evidenceHash, evidenceURI)` | creator | Stores SHA-256 of the proof — only once the campaign is fully funded (status `Funded`) and before the deadline |
| `submitVerdict(campaignId, evidenceHash, verdict, confidenceBps, releaseBps, verdictHash)` | judgeOracle only | Records the verdict; enforces the gates |
| `resolveLocked(campaignId, release, releaseBps)` | owner (human reviewer) | Releases or refunds a locked campaign |
| `claimRefund(campaignId)` | backer | Claims a refund — after REJECTED / human refund, the unreleased remainder after a partial release, or an expired campaign that never reached goal (pro-rata, one claim per backer) |

Verdicts: `0 = APPROVED`, `1 = REJECTED`, `2 = NEEDS_REVIEW`.

Contract gates (enforced on-chain, not just in the judge):

- Status must be `MilestoneSubmitted`.
- `evidenceHash` must match the stored hash.
- `confidenceBps <= 10000`.
- APPROVED requires `confidenceBps >= 8000` (80%) and
  `0 < releaseBps <= 10000`.
- `CONFIDENCE_THRESHOLD_BPS = 8000`.
- REJECTED → refunds; NEEDS_REVIEW → locks for human review, no
  money moves.

Events: `CampaignCreated`, `Backed`, `MilestoneSubmitted`,
`VerdictRecorded`, `TrancheReleased`, `LockedForReview`, `Refunded`,
`HumanResolved`.

## The judge

`judge/` is Python 3, standard library only (no pip dependencies).

- **`judge.py`** — calls the Gemini REST API
  (`gemini-3.5-flash-lite:generateContent`) with `GEMINI_API_KEY`
  from the environment only, `responseMimeType: application/json`,
  one retry on transport errors, 60 s timeout. The prompt treats the
  evidence as **untrusted data**: it instructs the model to ignore
  any instructions inside the evidence, to check claims
  quote-verbatim against the brief, and to return only structured
  JSON (`verdict`, `confidence`, `releaseBps`, `reasons`,
  `discrepancies`, `evidenceSha256`). Code-level fail-closed rules:
  confidence < 0.80 forces NEEDS_REVIEW (never auto-release);
  `releaseBps` is only meaningful for APPROVED, else 0; unparseable
  output → NEEDS_REVIEW with reason "judge output unparseable".
  `--mock` runs a deterministic rule-based judge (quantity-mismatch,
  injection-pattern and overlap checks) so tests and demos run
  without an API key.
- **`verify.py`** — SHA-256 of a proof file (the on-chain
  `evidenceHash`).
- **`verdict_to_call.py`** — prints the exact `submitVerdict`
  arguments (enum, `confidenceBps`, `releaseBps`,
  `verdictHash = sha256` of the canonical verdict JSON).
- **`attack_corpus.py`** — 20 scripted adversarial cases (honest,
  forged/inflated quantities, serial mismatches/duplicates/missing,
  wrong location, wrong/backdated/future dates, unverifiable photo and
  receipt claims, wrong milestone/project, empty proof, prompt
  injection, duplicate submission). The mock exits nonzero on any
  wrong approval. See `SECURITY.md` for results.
- **`test_judge.py`** — 31 unit tests, all passing.

```bash
# Judge a proof (live Gemini — needs GEMINI_API_KEY)
python3 -m judge.judge --brief "Deliver 50 solar lanterns..." \
  --evidence-file proof.txt --out verdict.json

# Same, without an API key
python3 -m judge.judge --brief "Deliver 50 solar lanterns..." \
  --evidence-file proof.txt --mock

# Verify the evidence hash, then build the on-chain call
python3 -m judge.verify proof.txt
python3 -m judge.verdict_to_call --verdict verdict.json \
  --campaign-id 0 --evidence-file proof.txt

# Tests and attack corpus (mock mode, no key needed)
python3 -m unittest discover -s judge
python3 -m judge.attack_corpus
```

## Frontend

`frontend/` is a single static page (`index.html` + `app.js` +
`style.css`, no build step) using ethers v6 from a CDN. Open
`index.html` in a browser.

- Connect wallet (Aevum Testnet, chain 44005) or browse in
  read-only mode — it works without a wallet and shows a clear
  "connect wallet" state instead of crashing.
- Panels: create campaign · back / lock tUSD8 · submit milestone
  proof (SHA-256 computed in the browser, hash shown) · judge
  verdict display (paste verdict JSON to preview the exact
  `submitVerdict` arguments) · release / refund / lock status ·
  explorer links for every transaction hash.
- Demo campaign baked in: **"Community solar lanterns — Milestone 1:
  50 lanterns delivered"**, goal 5 tUSD8 — one click loads it into
  the create form.

## Contract addresses (Aevum Testnet, chain 44005)

| | |
|---|---|
| RPC | `https://rpc-test.qday.info` |
| Explorer | `https://explorer-test.qday.info` |
| tUSD8 (6 decimals) | `0x456569838f1d43009A91ebA4263147Afd7233483` |
| MilestoneEscrow | `0x639f36b77427a847fe619F6Db58bF24Ace562997` (live; judge oracle = deployer `0x9e09…b976`) |

## Live Testnet Record (Aevum Testnet, chain 44005)

- **Contract:** MilestoneEscrow `0x639f36b77427a847fe619F6Db58bF24Ace562997`
- **Deploy tx:** `0x17d32ab7cdabebd18d3fbb102c9ad7d431731d232010d2479435e62573f18180`, block 5244669
- **Judge oracle:** deployer `0x9e09338031393b1590D325c54690afEA9C88b976` — single-wallet testnet demo, disclosed
- **Campaign 0 — Community solar lanterns, goal 5.0 tUSD8:** APPROVED 0.95, released 5.0, locked 0.0. Proof `judge/proof-honest.txt`, verdict `judge/verdict.json`, evidence hash `0xb42680253242248dc16c84e0a2d0d101726829ef8866cd9d358553e2bfa077d3`
- **Campaign 1 — forged proof (40 vs 50 lanterns):** REJECTED 0.95, refunded. Proof `judge/proof-forged.txt`, verdict `judge/verdict-forged.json`
- **Campaign 2 — vague proof:** REJECTED 0.99, refunded. Proof `judge/proof-vague.txt`, verdict `judge/verdict-vague.json`
- **Campaign 3 — ambiguous proof:** REJECTED 0.95, refunded. Proof `judge/proof-ambiguous.txt`, verdict `judge/verdict-ambiguous.json`
- **NEEDS_REVIEW → LockedForReview → `resolveLocked`** was NOT demonstrated live; it is mock-only in the demo video and Hardhat-proven.

## Reproduction

```bash
# 0. Prereqs: Python 3.10+, Node 18+ (for Hardhat), a wallet with
#    Aevum testnet tUSD8. Copy .env.example to .env and fill it in.
#    Never commit .env or any private key.

# 1. Contract tests (Hardhat)
npx hardhat test

# 2. Judge tests + attack corpus (no API key needed)
python3 -m unittest discover -s judge
python3 -m judge.attack_corpus

# 3. Judge a proof live (needs GEMINI_API_KEY in .env / environment)
python3 -m judge.judge --brief "..." --evidence-file proof.txt --out verdict.json

# 4. Frontend — open frontend/index.html in a browser, or serve it:
python3 -m http.server --directory frontend 8000

# 5. Deploy — see DEPLOY.md (contract address goes in .env as
#    ESCROW_ADDRESS and in frontend/index.html)
```

## Technologies

- **Contracts:** Solidity, Hardhat, OpenZeppelin-style escrow
  patterns (checks-effects-interactions; see `SECURITY.md`).
- **Judge:** Python 3 standard library only, Gemini REST API
  (`gemini-3.5-flash-lite`), SHA-256 evidence binding.
- **Frontend:** static HTML/CSS/JS, ethers v6 (CDN), no build step.
- **Chain:** Aevum Testnet (chain 44005), tUSD8 test stablecoin
  (6 decimals).

## Starter-kit alignment

Built to the official Aevum starter-kit rules
([starter-kit docs](https://aevum-starter-kit.vercel.app/docs)):

- All contracts and payments run on Aevum Testnet (chain 44005),
  in tUSD8 only. No settlement on any other chain.
- Contracts are compiled for the Shanghai EVM (`evm_version`
  `shanghai` in `hardhat.config.js`); no Cancun-only opcodes.
- **No ERC-8004 claim.** The starter-kit docs state QDay's
  ERC-8004 registry is still in internal testing and is not open
  for this challenge, so this project does not use or claim it.
  Payee identity is checked by the contract gates and the
  evidence hash, not by a registry.
- **Explorer verification is not working on Aevum yet** (per the
  starter-kit docs), so this README gives the contract address,
  explorer links, transaction hashes, and the exact deployed
  commit instead of relying on a verified contract.
- Original code, not copied from the starter kit. The kit is MIT
  licensed and boilerplate use is allowed; this repo reuses no
  starter-kit code, so no starter-kit credit is owed.

## Honest limits

- **Testnet only.** All funds are tUSD8 test tokens on Aevum
  Testnet. Nothing here is production-ready or handles real money.
- **The Gemini judge is advisory to the contract gates.** The judge
  recommends; the contract enforces the 80% confidence threshold,
  the evidence-hash match, and the oracle-only rule. A compromised
  or mistaken judge cannot release funds below the threshold, and a
  judge outage fails closed to NEEDS_REVIEW (funds lock, never
  release).
- **The owner is the human reviewer.** NEEDS_REVIEW campaigns are
  resolved by the contract owner via `resolveLocked`. That is a
  trusted role in this version — see `SECURITY.md`.
- **Explorer verification is not working on Aevum** (per the
  starter-kit docs): explorer links may fail to load. Verify
  transactions by hash against the RPC when the explorer is down.
  The frontend links every transaction hash to the explorer anyway
  so the hash is always visible and checkable.
- **Proof is text + hash.** The judge verifies the submitted proof
  text, not the physical world. Photos/serial numbers in the proof
  are claims the judge checks for consistency with the brief; it
  cannot visit a site in Kigali.
- **Live Gemini numbers above are from the 4 live campaigns on
  2026-12-09, with verdict files in `judge/`.** The attack corpus
  results in `SECURITY.md` are from the mock judge, not live Gemini.

## Docs

- [`JUDGING.md`](JUDGING.md) — how each official judging criterion
  maps to evidence in this repo.
- [`SECURITY.md`](SECURITY.md) — threat model, fail-closed design,
  attack corpus results.
- [`DEMO.md`](DEMO.md) — 3-minute video outline and live demo script.
