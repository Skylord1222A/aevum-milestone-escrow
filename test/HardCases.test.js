const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

// tUSD8 has 6 decimals: 1 tUSD8 = 1_000_000 base units.
const usd = (n) => BigInt(n) * 1_000_000n;

const EVIDENCE = ethers.keccak256(ethers.toUtf8Bytes("hard-case proof"));
const OTHER_EVIDENCE = ethers.keccak256(ethers.toUtf8Bytes("other campaign proof"));
const VERDICT_HASH = ethers.keccak256(ethers.toUtf8Bytes("hard-case verdict payload"));
const URI = "ipfs://QmHardCase";

describe("MilestoneEscrow hard cases", function () {
  let token, escrow, owner, judge, creator, backer1, backer2, stranger;

  async function createCampaign(goal, days = 7) {
    const deadline = (await time.latest()) + days * 24 * 3600;
    const tx = await escrow
      .connect(creator)
      .createCampaign("Hard case", "Hard case brief", usd(goal), deadline);
    const rc = await tx.wait();
    const ev = rc.logs
      .map((l) => { try { return escrow.interface.parseLog(l); } catch { return null; } })
      .find((e) => e && e.name === "CampaignCreated");
    return ev.args.campaignId;
  }

  async function fund(id, splits) {
    const addr = await escrow.getAddress();
    for (const [signer, amount] of splits) {
      await token.connect(signer).approve(addr, usd(amount));
      await escrow.connect(signer).back(id, usd(amount));
    }
  }

  async function fundedCampaign(goal = 100, splits = [[backer1, 60], [backer2, 40]]) {
    const id = await createCampaign(goal);
    await fund(id, splits);
    return id;
  }

  async function lockedCampaign(goal = 100) {
    const id = await fundedCampaign(goal);
    await escrow.connect(creator).submitMilestone(id, EVIDENCE, URI);
    await escrow.connect(judge).submitVerdict(id, EVIDENCE, 2, 5500, 0, VERDICT_HASH);
    return id;
  }

  beforeEach(async function () {
    [owner, judge, creator, backer1, backer2, stranger] = await ethers.getSigners();

    const MockUSD8 = await ethers.getContractFactory("MockUSD8");
    token = await MockUSD8.deploy();

    const Escrow = await ethers.getContractFactory("MilestoneEscrow");
    escrow = await Escrow.deploy(await token.getAddress(), judge.address);

    for (const b of [backer1, backer2, stranger]) {
      await token.mint(b.address, usd(10_000));
    }
    await token.mint(creator.address, usd(1_000));
  });

  describe("verdict gates", function () {
    it("reverts APPROVED at 7999 bps even with a valid releaseBps", async function () {
      const id = await fundedCampaign();
      await escrow.connect(creator).submitMilestone(id, EVIDENCE, URI);
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 7999, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: confidence below threshold");
    });

    it("APPROVED at exactly 8000 bps with releaseBps 1 releases the minimal tranche", async function () {
      const id = await fundedCampaign();
      await escrow.connect(creator).submitMilestone(id, EVIDENCE, URI);
      const before = await token.balanceOf(creator.address);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 8000, 1, VERDICT_HASH);
      const c = await escrow.getCampaign(id);
      expect(c.releasedAmount).to.equal(10_000n); // 0.01 tUSD8
      expect(await token.balanceOf(creator.address)).to.equal(before + 10_000n);
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(usd(100) - 10_000n);
    });

    it("confidence 10000 with releaseBps 10000 releases everything and empties the escrow", async function () {
      const id = await fundedCampaign();
      await escrow.connect(creator).submitMilestone(id, EVIDENCE, URI);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 10000, 10000, VERDICT_HASH);
      const c = await escrow.getCampaign(id);
      expect(c.status).to.equal(3); // Released
      expect(c.releasedAmount).to.equal(usd(100));
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(0);
    });

    it("checks confidence before releaseBps: 8000 bps + releaseBps 10001 reverts as invalid releaseBps", async function () {
      const id = await fundedCampaign();
      await escrow.connect(creator).submitMilestone(id, EVIDENCE, URI);
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 8000, 10001, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: invalid releaseBps");
    });

    it("reverts on the all-zero evidence hash (mismatch, not empty-submission)", async function () {
      const id = await fundedCampaign();
      await escrow.connect(creator).submitMilestone(id, EVIDENCE, URI);
      await expect(
        escrow.connect(judge).submitVerdict(id, ethers.ZeroHash, 0, 9500, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: evidence hash mismatch");
    });

    it("rejects cross-campaign evidence replay (verdict for campaign A cannot land on campaign B)", async function () {
      const idA = await fundedCampaign();
      await escrow.connect(creator).submitMilestone(idA, EVIDENCE, URI);
      const idB = await fundedCampaign();
      await escrow.connect(creator).submitMilestone(idB, OTHER_EVIDENCE, URI);
      await expect(
        escrow.connect(judge).submitVerdict(idB, EVIDENCE, 0, 9500, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: evidence hash mismatch");
      expect((await escrow.getCampaign(idB)).status).to.equal(2); // still MilestoneSubmitted
    });

    it("a second verdict after NEEDS_REVIEW reverts (campaign left MilestoneSubmitted)", async function () {
      const id = await lockedCampaign();
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: no milestone awaiting verdict");
    });

    it("reverts a verdict while the campaign is still Funding", async function () {
      const id = await createCampaign(100);
      await fund(id, [[backer1, 40]]); // below goal
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: no milestone awaiting verdict");
    });
  });

  describe("funding edges", function () {
    it("accumulating two backs from one backer flips to Funded exactly at the goal", async function () {
      const id = await createCampaign(100);
      const addr = await escrow.getAddress();
      await token.connect(backer1).approve(addr, usd(100));
      await escrow.connect(backer1).back(id, usd(30));
      expect((await escrow.getCampaign(id)).status).to.equal(0); // Funding
      await escrow.connect(backer1).back(id, usd(70));
      const c = await escrow.getCampaign(id);
      expect(c.status).to.equal(1); // Funded
      expect(c.totalLocked).to.equal(usd(100));
      expect(await escrow.contributions(id, backer1.address)).to.equal(usd(100));
    });

    it("reverts when the allowance is below the back amount", async function () {
      const id = await createCampaign(100);
      await token.connect(backer1).approve(await escrow.getAddress(), usd(5));
      await expect(escrow.connect(backer1).back(id, usd(10))).to.be.reverted;
    });

    it("a back that would reach the goal after the deadline still reverts", async function () {
      const id = await createCampaign(100, 1);
      await token.connect(backer1).approve(await escrow.getAddress(), usd(100));
      await escrow.connect(backer1).back(id, usd(40));
      await time.increase(2 * 24 * 3600); // past the 1-day deadline
      await expect(escrow.connect(backer1).back(id, usd(60)))
        .to.be.revertedWith("MilestoneEscrow: funding deadline passed");
      expect((await escrow.getCampaign(id)).status).to.equal(0); // still Funding
    });

    it("reverts createCampaign with deadline equal to now", async function () {
      const now = await time.latest();
      await expect(
        escrow.connect(creator).createCampaign("t", "b", usd(10), now)
      ).to.be.revertedWith("MilestoneEscrow: deadline must be in the future");
    });
  });

  describe("refunds and human review", function () {
    it("REJECTED records VerdictRecorded with zero releaseBps and transfers nothing", async function () {
      const id = await fundedCampaign();
      await escrow.connect(creator).submitMilestone(id, EVIDENCE, URI);
      const before = await token.balanceOf(creator.address);
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 1, 10000, 0, VERDICT_HASH)
      )
        .to.emit(escrow, "VerdictRecorded")
        .withArgs(id, EVIDENCE, 1, 10000, 0, VERDICT_HASH);
      expect(await token.balanceOf(creator.address)).to.equal(before);
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(usd(100));
    });

    it("partial release at 3333 bps refunds the remainder pro-rata with rounding (70/30 split)", async function () {
      const id = await fundedCampaign(100, [[backer1, 70], [backer2, 30]]);
      await escrow.connect(creator).submitMilestone(id, EVIDENCE, URI);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9000, 3333, VERDICT_HASH);
      const c = await escrow.getCampaign(id);
      expect(c.releasedAmount).to.equal(33_330_000n); // 33.33 tUSD8 raw

      await escrow.connect(backer1).claimRefund(id);
      await escrow.connect(backer2).claimRefund(id);
      // Remainder 66.67 tUSD8: 70% -> 46.669, 30% -> 20.001 (integer math).
      expect(await token.balanceOf(backer1.address)).to.equal(usd(10_000) - usd(70) + 46_669_000n);
      expect(await token.balanceOf(backer2.address)).to.equal(usd(10_000) - usd(30) + 20_001_000n);
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(0);
    });

    it("resolveLocked release of 10000 bps pays the full tranche and blocks refunds", async function () {
      const id = await lockedCampaign();
      const before = await token.balanceOf(creator.address);
      await escrow.connect(owner).resolveLocked(id, true, 10000);
      expect(await token.balanceOf(creator.address)).to.equal(before + usd(100));
      expect((await escrow.getCampaign(id)).status).to.equal(3); // Released
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(0);
      await expect(escrow.connect(backer1).claimRefund(id))
        .to.be.revertedWith("MilestoneEscrow: campaign not refundable");
    });

    it("resolveLocked refund lets backers claim, and a second resolveLocked reverts", async function () {
      const id = await lockedCampaign();
      await escrow.connect(owner).resolveLocked(id, false, 0);
      expect((await escrow.getCampaign(id)).status).to.equal(5); // Refunded
      await escrow.connect(backer1).claimRefund(id);
      await escrow.connect(backer2).claimRefund(id);
      expect(await token.balanceOf(backer1.address)).to.equal(usd(10_000));
      expect(await token.balanceOf(backer2.address)).to.equal(usd(10_000));
      await expect(escrow.connect(owner).resolveLocked(id, false, 0))
        .to.be.revertedWith("MilestoneEscrow: campaign not locked for review");
    });

    it("stranger cannot resolveLocked", async function () {
      const id = await lockedCampaign();
      await expect(escrow.connect(stranger).resolveLocked(id, false, 0))
        .to.be.revertedWith("MilestoneEscrow: caller is not owner");
    });

    it("claimRefund on a LockedForReview campaign reverts", async function () {
      const id = await lockedCampaign();
      await expect(escrow.connect(backer1).claimRefund(id))
        .to.be.revertedWith("MilestoneEscrow: campaign not refundable");
    });

    it("double claimRefund on an expired under-goal campaign reverts", async function () {
      const id = await createCampaign(100, 1);
      await token.connect(backer1).approve(await escrow.getAddress(), usd(40));
      await escrow.connect(backer1).back(id, usd(40));
      await time.increase(2 * 24 * 3600);
      await escrow.connect(backer1).claimRefund(id);
      expect(await token.balanceOf(backer1.address)).to.equal(usd(10_000));
      await expect(escrow.connect(backer1).claimRefund(id))
        .to.be.revertedWith("MilestoneEscrow: refund already claimed");
    });

    it("resolveLocked on a Refunded campaign reverts", async function () {
      const id = await fundedCampaign();
      await escrow.connect(creator).submitMilestone(id, EVIDENCE, URI);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 1, 9500, 0, VERDICT_HASH);
      await expect(escrow.connect(owner).resolveLocked(id, false, 0))
        .to.be.revertedWith("MilestoneEscrow: campaign not locked for review");
    });

    it("release is computed from totalLocked, not the goal, when the goal was overshot", async function () {
      const id = await fundedCampaign(100, [[backer1, 150]]);
      await escrow.connect(creator).submitMilestone(id, EVIDENCE, URI);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9500, 5000, VERDICT_HASH);
      expect((await escrow.getCampaign(id)).releasedAmount).to.equal(usd(75));
    });
  });
});
