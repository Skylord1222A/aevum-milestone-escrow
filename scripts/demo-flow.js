/**
 * Demo: full happy path on the local Hardhat network using MockUSD8.
 * No wallet, no testnet, no funds needed.
 *
 *   npx hardhat run scripts/demo-flow.js
 *
 * Flow: deploy mock tUSD8 -> mint to backers -> deploy escrow ->
 * create campaign -> back to goal -> creator submits milestone ->
 * judge oracle records APPROVED (95% confidence, 100% release) ->
 * print balances.
 */
async function main() {
  const [owner, judge, creator, backer1, backer2] = await ethers.getSigners();
  const usd = (n) => BigInt(n) * 1_000_000n; // 6 decimals

  console.log("== Milestone Escrow demo (local Hardhat network) ==\n");

  // 1. Mock tUSD8
  const MockUSD8 = await ethers.getContractFactory("MockUSD8");
  const token = await MockUSD8.deploy();
  const tokenAddr = await token.getAddress();
  console.log(`MockUSD8 deployed: ${tokenAddr}`);
  await token.mint(backer1.address, usd(1000));
  await token.mint(backer2.address, usd(1000));

  // 2. Escrow with judge oracle set
  const Escrow = await ethers.getContractFactory("MilestoneEscrow");
  const escrow = await Escrow.deploy(tokenAddr, judge.address);
  const escrowAddr = await escrow.getAddress();
  console.log(`MilestoneEscrow deployed: ${escrowAddr}`);
  console.log(`Judge oracle: ${judge.address}\n`);

  // 3. Create campaign: goal 100 tUSD8, deadline 7 days out
  const { time } = require("@nomicfoundation/hardhat-network-helpers");
  const deadline = (await time.latest()) + 7 * 24 * 3600;
  const tx = await escrow
    .connect(creator)
    .createCampaign("Build the widget", "Ship v1 with unit tests", usd(100), deadline);
  const receipt = await tx.wait();
  const campaignId = 0n;
  console.log(`Campaign #${campaignId} created by ${creator.address} (goal 100 tUSD8)`);

  // 4. Backers fund it to the goal
  await token.connect(backer1).approve(escrowAddr, usd(60));
  await token.connect(backer2).approve(escrowAddr, usd(40));
  await escrow.connect(backer1).back(campaignId, usd(60));
  await escrow.connect(backer2).back(campaignId, usd(40));
  let c = await escrow.getCampaign(campaignId);
  console.log(`Backed: totalLocked=${Number(c.totalLocked) / 1e6} tUSD8, status=${c.status} (1 = Funded)`);

  // 5. Creator submits milestone proof
  const evidenceHash = ethers.keccak256(ethers.toUtf8Bytes("milestone proof: demo video + repo link"));
  await escrow.connect(creator).submitMilestone(campaignId, evidenceHash, "ipfs://QmExampleEvidence");
  c = await escrow.getCampaign(campaignId);
  console.log(`Milestone submitted, evidenceHash=${evidenceHash}, status=${c.status} (2 = MilestoneSubmitted)`);

  // 6. Judge oracle records APPROVED, 95% confidence, 100% release
  const verdictHash = ethers.keccak256(ethers.toUtf8Bytes("gemini verdict payload v1"));
  const creatorBefore = await token.balanceOf(creator.address);
  await escrow.connect(judge).submitVerdict(campaignId, evidenceHash, 0, 9500, 10000, verdictHash);
  c = await escrow.getCampaign(campaignId);
  const creatorAfter = await token.balanceOf(creator.address);
  console.log(`Verdict: APPROVED, confidence 9500 bps, release 10000 bps`);
  console.log(`Status=${c.status} (3 = Released), releasedAmount=${Number(c.releasedAmount) / 1e6} tUSD8`);
  console.log(`Creator balance: ${Number(creatorBefore) / 1e6} -> ${Number(creatorAfter) / 1e6} tUSD8`);
  console.log(`Escrow balance: ${Number(await token.balanceOf(escrowAddr)) / 1e6} tUSD8`);
  console.log("\nDemo complete: full tranche released to the creator.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
