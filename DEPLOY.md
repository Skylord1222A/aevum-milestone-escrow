# Deploying MilestoneEscrow to Aevum Testnet

Testnet only, test tokens only. The contract holds **tUSD8** (test stablecoin)
and is deployed on **Aevum Testnet, chain 44005**.

- RPC: `https://rpc-test.qday.info`
- Explorer: `https://explorer-test.qday.info`
- tUSD8: `0x456569838f1d43009A91ebA4263147Afd7233483` (ERC-20, 6 decimals)

## 1. Prerequisites

- Node.js 18+ and npm
- A wallet with tQDAY (gas) and tUSD8 (to test backing) on Aevum Testnet

## 2. Get test tokens

Faucet: **https://faucet.qday.info**

Request tQDAY (gas) and tUSD8 (test stablecoin) for your deployer address.

## 3. Configure

```bash
cd aevum-milestone-escrow
npm install
cp .env.example .env
```

Edit `.env`:

```dotenv
AEVUM_DEPLOYER_KEY=0xYOUR_PRIVATE_KEY        # deployer wallet, testnet only
TUSD8_ADDRESS=0x456569838f1d43009A91ebA4263147Afd7233483
AEVUM_RPC_URL=https://rpc-test.qday.info
JUDGE_ORACLE_ADDRESS=0x...                   # optional; set later via setJudgeOracle()
```

Never commit `.env` — it is gitignored. Never use a mainnet key or real funds.

## 4. Deploy

```bash
npx hardhat run scripts/deploy.js --network aevum
```

This prints the deployed address and explorer link, and writes
`deployments/aevum.json` (gitignored; a placeholder lives at
`deployments/aevum.json.example`).

## 5. Set the judge oracle

The off-chain Gemini judge backend calls `submitVerdict`. Authorise its wallet:

```bash
npx hardhat console --network aevum
```

```js
const escrow = await ethers.getContractAt("MilestoneEscrow", "<DEPLOYED_ADDRESS>");
await escrow.setJudgeOracle("<JUDGE_ORACLE_ADDRESS>");
await escrow.judgeOracle(); // verify
```

Only the contract owner (deployer) can call `setJudgeOracle`. Rotate the oracle
any time with the same call if the judge backend wallet changes.

## 6. Wire it into the frontend

Paste the deployed address from `deployments/aevum.json` into the frontend
config (see the frontend's own README for the exact variable name) and into
the project README's deployment section.

## 7. Local checks (no wallet needed)

```bash
npx hardhat compile
npx hardhat test
npx hardhat run scripts/demo-flow.js   # full happy path on localhost with MockUSD8
```
