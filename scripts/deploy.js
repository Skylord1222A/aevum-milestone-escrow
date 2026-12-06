const fs = require("fs");
const path = require("path");
require("dotenv").config();

// Real tUSD8 on Aevum Testnet (ERC-20, 6 decimals).
const DEFAULT_TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";

/**
 * Deploy MilestoneEscrow to the selected network.
 *
 *   npx hardhat run scripts/deploy.js --network aevum
 *
 * Env:
 *   TUSD8_ADDRESS         tUSD8 token address (defaults to the real testnet address)
 *   JUDGE_ORACLE_ADDRESS  off-chain Gemini judge wallet (optional; set later via setJudgeOracle)
 *
 * Writes deployments/aevum.json (gitignored) and prints the explorer link.
 * A placeholder example lives at deployments/aevum.json.example.
 */
async function main() {
  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  console.log(`Deploying to chain ${network.chainId} as ${deployer.address}`);

  const tokenAddress = process.env.TUSD8_ADDRESS || DEFAULT_TUSD8;
  const judgeOracle = process.env.JUDGE_ORACLE_ADDRESS || ethers.ZeroAddress;
  console.log(`tUSD8 token: ${tokenAddress}`);
  console.log(`Judge oracle: ${judgeOracle === ethers.ZeroAddress ? "(unset — call setJudgeOracle later)" : judgeOracle}`);

  const Escrow = await ethers.getContractFactory("MilestoneEscrow");
  const escrow = await Escrow.deploy(tokenAddress, judgeOracle);
  await escrow.waitForDeployment();
  const address = await escrow.getAddress();

  console.log(`\nMilestoneEscrow deployed: ${address}`);
  console.log(`Explorer: https://explorer-test.qday.info/address/${address}`);

  const out = {
    network: network.name || `chain-${network.chainId}`,
    chainId: Number(network.chainId),
    tokenAddress,
    judgeOracle,
    escrow: address,
    deployer: deployer.address,
    explorer: `https://explorer-test.qday.info/address/${address}`,
    deployedAt: new Date().toISOString(),
  };

  const dir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, network.chainId === 44005n ? "aevum.json" : `chain-${network.chainId}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(`Deployment written to ${file}`);

  if (judgeOracle === ethers.ZeroAddress) {
    console.log("\nNext step: set the judge oracle with");
    console.log(`  npx hardhat console --network aevum  (then escrow.setJudgeOracle("<oracle>"))`);
    console.log("or from the frontend/admin tooling. See DEPLOY.md.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
