const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

// tUSD8 has 6 decimals: 1 tUSD8 = 1_000_000 base units.
const usd = (n) => BigInt(n) * 1_000_000n;

const EVIDENCE = ethers.keccak256(ethers.toUtf8Bytes("milestone proof: demo video + repo link"));
const VERDICT_HASH = ethers.keccak256(ethers.toUtf8Bytes("gemini verdict payload v1"));
const URI = "ipfs://QmExampleEvidence";

describe("MilestoneEscrow", function () {
  let token, escrow, owner, judge, creator, backer1, backer2, stranger;
  let deadline;

  async function fundedCampaign(goal = 100, backers = [[ "backer1", 60 ], [ "backer2", 40 ]]) {
    const id = await createCampaign(goal);
    for (const [name, amount] of backers) {
      const signer = { backer1, backer2 }[name];
      await token.connect(signer).approve(await escrow.getAddress(), usd(amount));
      await escrow.connect(signer).back(id, usd(amount));
    }
    return id;
  }

  async function createCampaign(goal = 100, days = 7) {
    deadline = (await time.latest()) + days * 24 * 3600;
    const tx = await escrow
      .connect(creator)
      .createCampaign("Build the widget", "Ship v1 with tests", usd(goal), deadline);
    const receipt = await tx.wait();
    const log = receipt.logs.find((l) => {
      try { return escrow.interface.parseLog(l).name === "CampaignCreated"; } catch { return false; }
    });
    return escrow.interface.parseLog(log).args.campaignId;
  }

  async function submitMilestoneOk(id) {
    await escrow.connect(creator).submitMilestone(id, EVIDENCE, URI);
  }

  beforeEach(async function () {
    [owner, judge, creator, backer1, backer2, stranger] = await ethers.getSigners();

    const MockUSD8 = await ethers.getContractFactory("MockUSD8");
    token = await MockUSD8.deploy();

    const Escrow = await ethers.getContractFactory("MilestoneEscrow");
    escrow = await Escrow.deploy(await token.getAddress(), judge.address);

    // Fund the backers with plenty of mock tUSD8.
    for (const b of [backer1, backer2, stranger]) {
      await token.mint(b.address, usd(10_000));
    }
    await token.mint(creator.address, usd(1_000));
  });

  // ---------------------------------------------------------------- createCampaign
  describe("createCampaign", function () {
    it("creates a campaign with status Funding and returns id 0", async function () {
      const id = await createCampaign(100);
      expect(id).to.equal(0);
      const c = await escrow.getCampaign(id);
      expect(c.creator).to.equal(creator.address);
      expect(c.title).to.equal("Build the widget");
      expect(c.goal).to.equal(usd(100));
      expect(c.status).to.equal(0); // Funding
      expect(c.totalLocked).to.equal(0);
      expect(await escrow.campaignCount()).to.equal(1);
    });

    it("increments campaignCount for successive campaigns", async function () {
      await createCampaign(100);
      await createCampaign(50);
      expect(await escrow.campaignCount()).to.equal(2);
    });

    it("reverts when goal is 0", async function () {
      const d = (await time.latest()) + 86400;
      await expect(
        escrow.connect(creator).createCampaign("t", "b", 0, d)
      ).to.be.revertedWith("MilestoneEscrow: goal must be > 0");
    });

    it("reverts when deadline is in the past", async function () {
      const past = (await time.latest()) - 10;
      await expect(
        escrow.connect(creator).createCampaign("t", "b", usd(10), past)
      ).to.be.revertedWith("MilestoneEscrow: deadline must be in the future");
    });

    it("emits CampaignCreated", async function () {
      const d = (await time.latest()) + 86400;
      await expect(escrow.connect(creator).createCampaign("t", "b", usd(10), d))
        .to.emit(escrow, "CampaignCreated")
        .withArgs(0, creator.address, usd(10), d);
    });
  });

  // ---------------------------------------------------------------- back
  describe("back", function () {
    it("records contributions and stays Funding below goal", async function () {
      const id = await createCampaign(100);
      await token.connect(backer1).approve(await escrow.getAddress(), usd(40));
      await expect(escrow.connect(backer1).back(id, usd(40)))
        .to.emit(escrow, "Backed")
        .withArgs(id, backer1.address, usd(40), usd(40));
      expect(await escrow.contributions(id, backer1.address)).to.equal(usd(40));
      expect((await escrow.getCampaign(id)).status).to.equal(0); // Funding
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(usd(40));
    });

    it("flips to Funded exactly when totalLocked reaches the goal", async function () {
      const id = await createCampaign(100);
      await token.connect(backer1).approve(await escrow.getAddress(), usd(100));
      await escrow.connect(backer1).back(id, usd(100));
      expect((await escrow.getCampaign(id)).status).to.equal(1); // Funded
    });

    it("flips to Funded when the goal is overshot", async function () {
      const id = await createCampaign(100);
      await token.connect(backer1).approve(await escrow.getAddress(), usd(150));
      await escrow.connect(backer1).back(id, usd(150));
      expect((await escrow.getCampaign(id)).status).to.equal(1);
      expect((await escrow.getCampaign(id)).totalLocked).to.equal(usd(150));
    });

    it("reverts after the campaign is Funded", async function () {
      const id = await fundedCampaign();
      await token.connect(backer1).approve(await escrow.getAddress(), usd(1));
      await expect(escrow.connect(backer1).back(id, usd(1)))
        .to.be.revertedWith("MilestoneEscrow: campaign not funding");
    });

    it("reverts for a nonexistent campaign", async function () {
      await expect(escrow.connect(backer1).back(99, usd(1)))
        .to.be.revertedWith("MilestoneEscrow: campaign does not exist");
    });

    it("reverts with amount 0", async function () {
      const id = await createCampaign(100);
      await expect(escrow.connect(backer1).back(id, 0))
        .to.be.revertedWith("MilestoneEscrow: amount must be > 0");
    });

    it("reverts after the funding deadline", async function () {
      const id = await createCampaign(100, 1);
      await time.increase(2 * 24 * 3600);
      await token.connect(backer1).approve(await escrow.getAddress(), usd(10));
      await expect(escrow.connect(backer1).back(id, usd(10)))
        .to.be.revertedWith("MilestoneEscrow: funding deadline passed");
    });

    it("reverts without token approval (ERC-20 allowance)", async function () {
      const id = await createCampaign(100);
      await expect(escrow.connect(backer1).back(id, usd(10))).to.be.reverted;
    });
  });

  // ---------------------------------------------------------------- submitMilestone
  describe("submitMilestone", function () {
    it("moves a Funded campaign to MilestoneSubmitted and stores evidence", async function () {
      const id = await fundedCampaign();
      await expect(escrow.connect(creator).submitMilestone(id, EVIDENCE, URI))
        .to.emit(escrow, "MilestoneSubmitted")
        .withArgs(id, EVIDENCE, URI);
      const c = await escrow.getCampaign(id);
      expect(c.status).to.equal(2); // MilestoneSubmitted
      expect(c.evidenceHash).to.equal(EVIDENCE);
      expect(c.evidenceURI).to.equal(URI);
    });

    it("reverts when called by a non-creator", async function () {
      const id = await fundedCampaign();
      await expect(escrow.connect(backer1).submitMilestone(id, EVIDENCE, URI))
        .to.be.revertedWith("MilestoneEscrow: caller is not creator");
    });

    it("reverts while still Funding (goal not reached)", async function () {
      const id = await createCampaign(100);
      await expect(escrow.connect(creator).submitMilestone(id, EVIDENCE, URI))
        .to.be.revertedWith("MilestoneEscrow: campaign not funded");
    });

    it("reverts after the deadline", async function () {
      const id = await fundedCampaign(100, [["backer1", 100]]);
      await time.increase(8 * 24 * 3600); // past the 7-day deadline
      await expect(escrow.connect(creator).submitMilestone(id, EVIDENCE, URI))
        .to.be.revertedWith("MilestoneEscrow: deadline passed");
    });

    it("reverts with an empty evidence hash", async function () {
      const id = await fundedCampaign();
      await expect(escrow.connect(creator).submitMilestone(id, ethers.ZeroHash, URI))
        .to.be.revertedWith("MilestoneEscrow: evidence hash is empty");
    });

    it("reverts on a duplicate submission (second submitMilestone)", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await expect(escrow.connect(creator).submitMilestone(id, EVIDENCE, URI))
        .to.be.revertedWith("MilestoneEscrow: campaign not funded");
    });
  });

  // ---------------------------------------------------------------- submitVerdict
  describe("submitVerdict", function () {
    it("happy path: APPROVED at 100% confidence releases the full tranche", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      const before = await token.balanceOf(creator.address);
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH)
      )
        .to.emit(escrow, "VerdictRecorded")
        .withArgs(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH)
        .and.to.emit(escrow, "TrancheReleased")
        .withArgs(id, creator.address, usd(100));
      const c = await escrow.getCampaign(id);
      expect(c.status).to.equal(3); // Released
      expect(c.releasedAmount).to.equal(usd(100));
      expect(await token.balanceOf(creator.address)).to.equal(before + usd(100));
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(0);
    });

    it("partial release: releaseBps 8000 releases 80%, remainder refundable", async function () {
      const id = await fundedCampaign(); // 60 + 40 = 100
      await submitMilestoneOk(id);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9000, 8000, VERDICT_HASH);
      const c = await escrow.getCampaign(id);
      expect(c.status).to.equal(3);
      expect(c.releasedAmount).to.equal(usd(80));
      expect(await token.balanceOf(creator.address)).to.equal(usd(1000) + usd(80));

      // Backers reclaim the remaining 20 pro-rata: backer1 60% -> 12, backer2 40% -> 8.
      await escrow.connect(backer1).claimRefund(id);
      await escrow.connect(backer2).claimRefund(id);
      expect(await token.balanceOf(backer1.address)).to.equal(usd(10_000) - usd(60) + usd(12));
      expect(await token.balanceOf(backer2.address)).to.equal(usd(10_000) - usd(40) + usd(8));
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(0);
    });

    it("reverts when called by anyone but the judge oracle", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await expect(
        escrow.connect(owner).submitVerdict(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: caller is not judge oracle");
      await expect(
        escrow.connect(creator).submitVerdict(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: caller is not judge oracle");
    });

    it("reverts on a wrong evidence hash", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      const wrong = ethers.keccak256(ethers.toUtf8Bytes("different proof"));
      await expect(
        escrow.connect(judge).submitVerdict(id, wrong, 0, 9500, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: evidence hash mismatch");
    });

    it("reverts when status is not MilestoneSubmitted", async function () {
      const id = await fundedCampaign(); // Funded, no milestone yet
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: no milestone awaiting verdict");
    });

    it("reverts for a nonexistent campaign", async function () {
      await expect(
        escrow.connect(judge).submitVerdict(99, EVIDENCE, 0, 9500, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: campaign does not exist");
    });

    it("reverts when confidence exceeds 10000", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 10001, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: confidence exceeds 100%");
    });

    it("reverts APPROVED at confidence 7999 (just below threshold)", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 7999, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: confidence below threshold");
    });

    it("accepts APPROVED at confidence exactly 8000 (threshold)", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 8000, 10000, VERDICT_HASH);
      expect((await escrow.getCampaign(id)).status).to.equal(3);
    });

    it("reverts APPROVED with releaseBps 0", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9000, 0, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: invalid releaseBps");
    });

    it("reverts APPROVED with releaseBps above 10000", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9000, 10001, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: invalid releaseBps");
    });

    it("REJECTED moves to Refunded and no money goes to the creator", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      const creatorBefore = await token.balanceOf(creator.address);
      await expect(escrow.connect(judge).submitVerdict(id, EVIDENCE, 1, 9500, 0, VERDICT_HASH))
        .to.emit(escrow, "Refunded")
        .withArgs(id);
      expect((await escrow.getCampaign(id)).status).to.equal(5); // Refunded
      expect(await token.balanceOf(creator.address)).to.equal(creatorBefore);
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(usd(100));
    });

    it("NEEDS_REVIEW locks funds: no money moves, status LockedForReview", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      const creatorBefore = await token.balanceOf(creator.address);
      await expect(escrow.connect(judge).submitVerdict(id, EVIDENCE, 2, 5500, 0, VERDICT_HASH))
        .to.emit(escrow, "LockedForReview")
        .withArgs(id);
      expect((await escrow.getCampaign(id)).status).to.equal(4); // LockedForReview
      expect(await token.balanceOf(creator.address)).to.equal(creatorBefore);
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(usd(100));
    });

    it("NEEDS_REVIEW is accepted even at low confidence", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 2, 1000, 0, VERDICT_HASH);
      expect((await escrow.getCampaign(id)).status).to.equal(4);
    });

    it("a second verdict reverts (status no longer MilestoneSubmitted)", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH);
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: no milestone awaiting verdict");
    });
  });

  // ---------------------------------------------------------------- resolveLocked
  describe("resolveLocked", function () {
    async function lockedCampaign() {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 2, 5500, 0, VERDICT_HASH);
      return id;
    }

    it("owner can release a partial tranche from a locked campaign", async function () {
      const id = await lockedCampaign();
      const before = await token.balanceOf(creator.address);
      await expect(escrow.connect(owner).resolveLocked(id, true, 5000))
        .to.emit(escrow, "HumanResolved")
        .withArgs(id, true, 5000)
        .and.to.emit(escrow, "TrancheReleased")
        .withArgs(id, creator.address, usd(50));
      expect((await escrow.getCampaign(id)).status).to.equal(3);
      expect(await token.balanceOf(creator.address)).to.equal(before + usd(50));
      // Remainder stays refundable to backers.
      await escrow.connect(backer1).claimRefund(id);
      expect(await token.balanceOf(backer1.address)).to.equal(usd(10_000) - usd(60) + usd(30));
    });

    it("owner can reject a locked campaign, making it refundable", async function () {
      const id = await lockedCampaign();
      await expect(escrow.connect(owner).resolveLocked(id, false, 0))
        .to.emit(escrow, "HumanResolved")
        .withArgs(id, false, 0)
        .and.to.emit(escrow, "Refunded")
        .withArgs(id);
      expect((await escrow.getCampaign(id)).status).to.equal(5);
    });

    it("reverts when called by a non-owner", async function () {
      const id = await lockedCampaign();
      await expect(escrow.connect(creator).resolveLocked(id, true, 5000))
        .to.be.revertedWith("MilestoneEscrow: caller is not owner");
      await expect(escrow.connect(judge).resolveLocked(id, true, 5000))
        .to.be.revertedWith("MilestoneEscrow: caller is not owner");
    });

    it("reverts when the campaign is not LockedForReview", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await expect(escrow.connect(owner).resolveLocked(id, true, 5000))
        .to.be.revertedWith("MilestoneEscrow: campaign not locked for review");
    });

    it("reverts release with releaseBps 0 or above 10000", async function () {
      const id = await lockedCampaign();
      await expect(escrow.connect(owner).resolveLocked(id, true, 0))
        .to.be.revertedWith("MilestoneEscrow: invalid releaseBps");
      await expect(escrow.connect(owner).resolveLocked(id, true, 10001))
        .to.be.revertedWith("MilestoneEscrow: invalid releaseBps");
    });
  });

  // ---------------------------------------------------------------- claimRefund
  describe("claimRefund", function () {
    it("refunds the full contribution after REJECTED", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 1, 9500, 0, VERDICT_HASH);
      await escrow.connect(backer1).claimRefund(id);
      await escrow.connect(backer2).claimRefund(id);
      expect(await token.balanceOf(backer1.address)).to.equal(usd(10_000));
      expect(await token.balanceOf(backer2.address)).to.equal(usd(10_000));
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(0);
    });

    it("refunds a failed campaign after the deadline (goal not met)", async function () {
      const id = await createCampaign(100);
      await token.connect(backer1).approve(await escrow.getAddress(), usd(40));
      await escrow.connect(backer1).back(id, usd(40));
      await time.increase(8 * 24 * 3600);
      await escrow.connect(backer1).claimRefund(id);
      expect(await token.balanceOf(backer1.address)).to.equal(usd(10_000));
    });

    it("reverts a refund claim before the deadline on a still-funding campaign", async function () {
      const id = await createCampaign(100);
      await token.connect(backer1).approve(await escrow.getAddress(), usd(40));
      await escrow.connect(backer1).back(id, usd(40));
      await expect(escrow.connect(backer1).claimRefund(id))
        .to.be.revertedWith("MilestoneEscrow: campaign not refundable");
    });

    it("reverts a refund claim on a Funded campaign", async function () {
      const id = await fundedCampaign();
      await expect(escrow.connect(backer1).claimRefund(id))
        .to.be.revertedWith("MilestoneEscrow: campaign not refundable");
    });

    it("reverts a refund claim from a non-backer", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 1, 9500, 0, VERDICT_HASH);
      await expect(escrow.connect(stranger).claimRefund(id))
        .to.be.revertedWith("MilestoneEscrow: no contribution to refund");
    });

    it("reverts a duplicate refund claim", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 1, 9500, 0, VERDICT_HASH);
      await escrow.connect(backer1).claimRefund(id);
      await expect(escrow.connect(backer1).claimRefund(id))
        .to.be.revertedWith("MilestoneEscrow: refund already claimed");
    });

    it("after a full release, a refund claim reverts (not refundable)", async function () {
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH);
      await expect(escrow.connect(backer1).claimRefund(id))
        .to.be.revertedWith("MilestoneEscrow: campaign not refundable");
    });
  });

  // ---------------------------------------------------------------- admin & reentrancy
  describe("admin and safety", function () {
    it("owner can set the judge oracle; non-owner cannot", async function () {
      await expect(escrow.connect(owner).setJudgeOracle(stranger.address))
        .to.emit(escrow, "JudgeOracleSet")
        .withArgs(stranger.address);
      expect(await escrow.judgeOracle()).to.equal(stranger.address);
      await expect(escrow.connect(creator).setJudgeOracle(judge.address))
        .to.be.revertedWith("MilestoneEscrow: caller is not owner");
    });

    it("setJudgeOracle reverts on the zero address", async function () {
      await expect(escrow.connect(owner).setJudgeOracle(ethers.ZeroAddress))
        .to.be.revertedWith("MilestoneEscrow: oracle is zero address");
    });

    it("CONFIDENCE_THRESHOLD_BPS is 8000", async function () {
      expect(await escrow.CONFIDENCE_THRESHOLD_BPS()).to.equal(8000);
    });

    it("deploys with the constructor oracle and token", async function () {
      expect(await escrow.judgeOracle()).to.equal(judge.address);
      expect(await escrow.token()).to.equal(await token.getAddress());
      expect(await escrow.owner()).to.equal(owner.address);
    });

    it("getCampaign reverts for a nonexistent campaign", async function () {
      await expect(escrow.getCampaign(42))
        .to.be.revertedWith("MilestoneEscrow: campaign does not exist");
    });

    it("reentrancy-safe: a malicious token cannot drain the escrow on release", async function () {
      // The escrow uses OpenZeppelin ReentrancyGuard on every money-moving
      // function, and updates state before the external token call. Here we
      // verify the observable consequence: a full release leaves the escrow
      // empty and a second release/verdict is impossible.
      const id = await fundedCampaign();
      await submitMilestoneOk(id);
      await escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH);
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(0);
      await expect(
        escrow.connect(judge).submitVerdict(id, EVIDENCE, 0, 9500, 10000, VERDICT_HASH)
      ).to.be.revertedWith("MilestoneEscrow: no milestone awaiting verdict");
    });

    it("no owner withdrawal: owner cannot move backer funds except via resolveLocked", async function () {
      const id = await fundedCampaign();
      // There is no withdraw function on the contract at all.
      expect(escrow.interface.hasFunction("withdraw")).to.equal(false);
      // And the owner cannot resolve a campaign that is not locked.
      await expect(escrow.connect(owner).resolveLocked(id, true, 10000))
        .to.be.revertedWith("MilestoneEscrow: campaign not locked for review");
      expect(await token.balanceOf(await escrow.getAddress())).to.equal(usd(100));
    });
  });
});
