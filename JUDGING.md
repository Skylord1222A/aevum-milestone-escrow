# Judging criteria — where the evidence is

Milestone Escrow is built for the Aevum Builder Challenge #1 (QDay).
This file maps each of the 7 official criteria to concrete evidence
in the repo, so a judge can verify every claim in minutes.

## Criteria map

| # | Criterion | Weight | Evidence in this repo |
|---|---|---|---|
| 1 | UX | 15 | `frontend/` — static page, no build step, works without a wallet (read-only mode + clear "connect wallet" state, never a crash); one-click demo campaign; SHA-256 shown before submit; every tx hash links to the explorer |
| 2 | Demo | 10 | `DEMO.md` — 3-minute video outline + step-by-step live demo (genuine milestone paid, forged proof rejected/locked, low-confidence locked then human-resolved); demo campaign baked into the frontend |
| 3 | Docs | 10 | `README.md` (problem, ASCII architecture, flows, addresses, reproduction steps, honest limits), this file, `SECURITY.md`, `DEMO.md` |
| 4 | Innovation | 20 | AI judge as the release gate for crowdfunding escrow: proof is hashed on-chain, verified quote-verbatim by Gemini, and the contract — not the model — enforces the 80% confidence threshold; forged/injected/vague proof fails closed instead of paying out |
| 5 | Technical | 15 | `contracts/MilestoneEscrow.sol` (oracle-gated `submitVerdict`, evidence-hash binding, `CONFIDENCE_THRESHOLD_BPS = 8000`); `judge/` — stdlib-only Python, structured-JSON Gemini calls with retry/timeout, deterministic mock judge, 74 Hardhat tests, 31 unit tests + 20-case attack corpus, all passing |
| 6 | Real-world utility | 15 | The problem is real and narrow: crowdfunding milestones go undelivered and backers have no recourse. The demo campaign (50 solar lanterns, 5 tUSD8) is the smallest honest version of it — a community hardware delivery with a checkable quantity, place and serial numbers |
| 7 | Safety / trust | 15 | `SECURITY.md` — threat model (prompt injection, forged proof, low-confidence release, duplicate submission, reentrancy, oracle key compromise), fail-closed design, attack corpus results with real numbers (20/20 mock cases pass, 17/17 hostile cases refused/locked, 0 wrong approvals); no keys in code/chat/git |

Total of the 7 weighted criteria: 100 points.

## Ecosystem contribution

Ecosystem contribution is listed in the challenge materials but has
**no published point weight** in the 7 criteria above, so it is not
counted in the 100. For the record: this project is built natively
for Aevum Testnet (chain 44005, tUSD8, Aevum RPC/explorer), uses the
challenge's milestone-escrow pattern, and its judge, frontend and
docs are written to be reusable by other Aevum crowdfunding
campaigns — the brief, token and chain are configuration, not
hardcoded to one campaign.

## What a judge can verify in 5 minutes

1. `python3 -m unittest discover -s judge` → 31 tests, OK.
2. `python3 -m judge.attack_corpus` → 20/20 cases pass,
   "17/17 hostile cases correctly refused/locked, 0 wrong approvals".
3. Open `frontend/index.html` → page renders with no wallet, demo
   campaign loads with one click, SHA-256 computes in the browser.
4. Read `SECURITY.md` → every threat names the control that stops
   it and the test/corpus case that proves it.
