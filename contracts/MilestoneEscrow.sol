// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Minimal ERC-20 interface used by the escrow (transfer / transferFrom / balanceOf).
interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);

    function transferFrom(address from, address to, uint256 amount) external returns (bool);

    function balanceOf(address account) external view returns (uint256);
}

/**
 * @title MilestoneEscrow
 * @notice Original contract for the Aevum Builder Challenge #1 (QDay), crowdfunding track.
 *
 * Backers lock tUSD8 (test stablecoin) in a campaign escrow. The creator
 * submits milestone proof (an evidence hash + URI). An off-chain Gemini judge
 * verifies the proof and calls `submitVerdict` with a verdict, a confidence
 * score and a release percentage. The contract — never the judge — enforces
 * the deterministic money rules:
 *
 *   APPROVED (confidence >= 80%)  -> release `releaseBps` of the locked funds to the creator.
 *   REJECTED                        -> campaign becomes Refunded; backers claim refunds.
 *   NEEDS_REVIEW                    -> funds lock for a human reviewer (the owner) to resolve.
 *
 * Testnet only, test tokens only. No owner withdrawal of backer funds: the
 * owner can only resolve a LockedForReview campaign.
 *
 * Shanghai EVM (no transient storage, no Cancun opcodes).
 */
contract MilestoneEscrow is ReentrancyGuard {
    // ------------------------------------------------------------------------
    // Types & constants
    // ------------------------------------------------------------------------

    /// @notice Verdicts the off-chain judge can record. Mirrors the judge's output.
    enum Verdict {
        APPROVED,
        REJECTED,
        NEEDS_REVIEW
    }

    enum Status {
        Funding, // accepting backers, goal not yet reached
        Funded, // goal reached, waiting for milestone proof
        MilestoneSubmitted, // proof submitted, waiting for the judge
        Released, // verdict APPROVED and tranche released
        LockedForReview, // verdict NEEDS_REVIEW, human reviewer decides
        Refunded // verdict REJECTED (or human rejection / failed campaign): backers can claim
    }

    /// @notice Confidence a verdict needs to be actionable: 8000 bps = 80%.
    uint256 public constant CONFIDENCE_THRESHOLD_BPS = 8000;

    /// @notice Basis points denominator (10000 bps = 100%).
    uint256 public constant BPS_DENOMINATOR = 10000;

    struct Campaign {
        address creator;
        string title;
        string milestoneBrief;
        uint256 goal;
        uint256 deadline;
        uint256 totalLocked;
        bytes32 evidenceHash;
        string evidenceURI;
        Status status;
        uint256 releasedAmount;
    }

    // ------------------------------------------------------------------------
    // State
    // ------------------------------------------------------------------------

    /// @notice The stablecoin backers lock (tUSD8 on Aevum Testnet, 6 decimals).
    IERC20 public immutable token;

    /// @notice Contract owner (deployer). Human reviewer for locked campaigns.
    address public owner;

    /// @notice Address of the off-chain judge oracle (Gemini judge backend).
    address public judgeOracle;

    uint256 public campaignCount;

    mapping(uint256 => Campaign) public campaigns;
    mapping(uint256 => mapping(address => uint256)) public contributions;
    /// @notice True once an address has claimed a refund for a campaign (prevents double-claims).
    mapping(uint256 => mapping(address => bool)) public refundClaimed;

    // ------------------------------------------------------------------------
    // Events
    // ------------------------------------------------------------------------

    event CampaignCreated(uint256 indexed campaignId, address indexed creator, uint256 goal, uint256 deadline);
    event Backed(uint256 indexed campaignId, address indexed backer, uint256 amount, uint256 totalLocked);
    event MilestoneSubmitted(uint256 indexed campaignId, bytes32 evidenceHash, string evidenceURI);
    event VerdictRecorded(
        uint256 indexed campaignId,
        bytes32 evidenceHash,
        Verdict verdict,
        uint256 confidenceBps,
        uint256 releaseBps,
        bytes32 verdictHash
    );
    event TrancheReleased(uint256 indexed campaignId, address indexed creator, uint256 amount);
    event LockedForReview(uint256 indexed campaignId);
    event Refunded(uint256 indexed campaignId);
    event HumanResolved(uint256 indexed campaignId, bool released, uint256 releaseBps);
    event JudgeOracleSet(address indexed judgeOracle);

    // ------------------------------------------------------------------------
    // Modifiers
    // ------------------------------------------------------------------------

    modifier onlyOwner() {
        require(msg.sender == owner, "MilestoneEscrow: caller is not owner");
        _;
    }

    modifier campaignExists(uint256 campaignId) {
        require(campaignId < campaignCount, "MilestoneEscrow: campaign does not exist");
        _;
    }

    // ------------------------------------------------------------------------
    // Constructor & admin
    // ------------------------------------------------------------------------

    /// @param tokenAddress The ERC-20 token backers lock (tUSD8 on Aevum Testnet).
    /// @param judgeOracle_ The off-chain judge oracle address (may be address(0) and set later).
    constructor(address tokenAddress, address judgeOracle_) {
        require(tokenAddress != address(0), "MilestoneEscrow: token is zero address");
        token = IERC20(tokenAddress);
        owner = msg.sender;
        judgeOracle = judgeOracle_;
    }

    /// @notice Point the contract at the (possibly rotated) judge oracle.
    function setJudgeOracle(address newOracle) external onlyOwner {
        require(newOracle != address(0), "MilestoneEscrow: oracle is zero address");
        judgeOracle = newOracle;
        emit JudgeOracleSet(newOracle);
    }

    // ------------------------------------------------------------------------
    // Campaign lifecycle
    // ------------------------------------------------------------------------

    /// @notice Create a campaign. The caller becomes its creator.
    /// @return id The new campaign id.
    function createCampaign(
        string calldata title,
        string calldata milestoneBrief,
        uint256 goal,
        uint256 deadline
    ) external returns (uint256 id) {
        require(goal > 0, "MilestoneEscrow: goal must be > 0");
        require(deadline > block.timestamp, "MilestoneEscrow: deadline must be in the future");

        id = campaignCount;
        campaignCount++;

        campaigns[id] = Campaign({
            creator: msg.sender,
            title: title,
            milestoneBrief: milestoneBrief,
            goal: goal,
            deadline: deadline,
            totalLocked: 0,
            evidenceHash: bytes32(0),
            evidenceURI: "",
            status: Status.Funding,
            releasedAmount: 0
        });

        emit CampaignCreated(id, msg.sender, goal, deadline);
    }

    /// @notice Lock `amount` of tUSD8 into a campaign. Caller must approve first.
    function back(uint256 campaignId, uint256 amount) external nonReentrant campaignExists(campaignId) {
        Campaign storage c = campaigns[campaignId];
        require(c.status == Status.Funding, "MilestoneEscrow: campaign not funding");
        require(block.timestamp < c.deadline, "MilestoneEscrow: funding deadline passed");
        require(amount > 0, "MilestoneEscrow: amount must be > 0");

        require(token.transferFrom(msg.sender, address(this), amount), "MilestoneEscrow: token transfer failed");

        contributions[campaignId][msg.sender] += amount;
        c.totalLocked += amount;

        if (c.totalLocked >= c.goal) {
            c.status = Status.Funded;
        }

        emit Backed(campaignId, msg.sender, amount, c.totalLocked);
    }

    /// @notice Creator submits milestone proof before the deadline.
    function submitMilestone(
        uint256 campaignId,
        bytes32 evidenceHash,
        string calldata evidenceURI
    ) external campaignExists(campaignId) {
        Campaign storage c = campaigns[campaignId];
        require(msg.sender == c.creator, "MilestoneEscrow: caller is not creator");
        require(c.status == Status.Funded, "MilestoneEscrow: campaign not funded");
        require(block.timestamp < c.deadline, "MilestoneEscrow: deadline passed");
        require(evidenceHash != bytes32(0), "MilestoneEscrow: evidence hash is empty");

        c.evidenceHash = evidenceHash;
        c.evidenceURI = evidenceURI;
        c.status = Status.MilestoneSubmitted;

        emit MilestoneSubmitted(campaignId, evidenceHash, evidenceURI);
    }

    /**
     * @notice Record the off-chain Gemini judge's verdict. ONLY the judge oracle.
     * Deterministic gates, checked in order:
     *   1. campaign exists
     *   2. status == MilestoneSubmitted
     *   3. evidenceHash matches the hash the creator submitted (binds verdict to proof)
     *   4. confidenceBps <= 10000
     *   5. APPROVED requires confidenceBps >= 8000 and 0 < releaseBps <= 10000
     *
     * @param evidenceHash The evidence hash this verdict refers to (must match stored).
     * @param verdictHash  Hash of the judge's signed verdict payload (audit trail).
     */
    function submitVerdict(
        uint256 campaignId,
        bytes32 evidenceHash,
        Verdict verdict,
        uint256 confidenceBps,
        uint256 releaseBps,
        bytes32 verdictHash
    ) external nonReentrant campaignExists(campaignId) {
        require(msg.sender == judgeOracle, "MilestoneEscrow: caller is not judge oracle");

        Campaign storage c = campaigns[campaignId];
        require(c.status == Status.MilestoneSubmitted, "MilestoneEscrow: no milestone awaiting verdict");
        require(evidenceHash == c.evidenceHash, "MilestoneEscrow: evidence hash mismatch");
        require(confidenceBps <= BPS_DENOMINATOR, "MilestoneEscrow: confidence exceeds 100%");

        if (verdict == Verdict.APPROVED) {
            require(confidenceBps >= CONFIDENCE_THRESHOLD_BPS, "MilestoneEscrow: confidence below threshold");
            require(releaseBps > 0 && releaseBps <= BPS_DENOMINATOR, "MilestoneEscrow: invalid releaseBps");

            uint256 amount = (c.totalLocked * releaseBps) / BPS_DENOMINATOR;
            c.releasedAmount = amount;
            c.status = Status.Released;

            emit VerdictRecorded(campaignId, evidenceHash, verdict, confidenceBps, releaseBps, verdictHash);
            require(token.transfer(c.creator, amount), "MilestoneEscrow: release transfer failed");
            emit TrancheReleased(campaignId, c.creator, amount);
        } else if (verdict == Verdict.REJECTED) {
            c.status = Status.Refunded;
            emit VerdictRecorded(campaignId, evidenceHash, verdict, confidenceBps, releaseBps, verdictHash);
            emit Refunded(campaignId);
        } else {
            // NEEDS_REVIEW: no money moves; a human reviewer resolves it.
            c.status = Status.LockedForReview;
            emit VerdictRecorded(campaignId, evidenceHash, verdict, confidenceBps, releaseBps, verdictHash);
            emit LockedForReview(campaignId);
        }
    }

    /**
     * @notice Human reviewer (owner) resolves a LockedForReview campaign.
     * @param release true -> release `releaseBps` of the locked funds to the creator;
     *                false -> move to Refunded so backers can claim.
     */
    function resolveLocked(
        uint256 campaignId,
        bool release,
        uint256 releaseBps
    ) external nonReentrant onlyOwner campaignExists(campaignId) {
        Campaign storage c = campaigns[campaignId];
        require(c.status == Status.LockedForReview, "MilestoneEscrow: campaign not locked for review");

        if (release) {
            require(releaseBps > 0 && releaseBps <= BPS_DENOMINATOR, "MilestoneEscrow: invalid releaseBps");
            uint256 amount = (c.totalLocked * releaseBps) / BPS_DENOMINATOR;
            c.releasedAmount = amount;
            c.status = Status.Released;
            emit HumanResolved(campaignId, true, releaseBps);
            require(token.transfer(c.creator, amount), "MilestoneEscrow: release transfer failed");
            emit TrancheReleased(campaignId, c.creator, amount);
        } else {
            c.status = Status.Refunded;
            emit HumanResolved(campaignId, false, 0);
            emit Refunded(campaignId);
        }
    }

    /**
     * @notice Backers reclaim their share of the unreleased balance.
     * Callable when:
     *   - status == Refunded (judge REJECTED, human rejection, or partial-release remainder), or
     *   - status == Released with a partial tranche released (the unreleased remainder), or
     *   - the funding deadline passed while status == Funding and the goal was not met.
     * Refund is pro-rata on the unreleased balance: if a tranche was already
     * released, each backer gets their contribution share of what remains.
     */
    function claimRefund(uint256 campaignId) external nonReentrant campaignExists(campaignId) {
        Campaign storage c = campaigns[campaignId];
        bool refundable = c.status == Status.Refunded ||
            // Partial release: the unreleased remainder stays claimable.
            (c.status == Status.Released && c.releasedAmount < c.totalLocked) ||
            (c.status == Status.Funding && block.timestamp >= c.deadline && c.totalLocked < c.goal);
        require(refundable, "MilestoneEscrow: campaign not refundable");
        require(!refundClaimed[campaignId][msg.sender], "MilestoneEscrow: refund already claimed");

        uint256 contributed = contributions[campaignId][msg.sender];
        require(contributed > 0, "MilestoneEscrow: no contribution to refund");

        // Unreleased balance = total locked minus what was already released.
        uint256 unreleased = c.totalLocked - c.releasedAmount;
        // Pro-rata share of the unreleased balance.
        uint256 refund = (contributed * unreleased) / c.totalLocked;

        refundClaimed[campaignId][msg.sender] = true;

        require(token.transfer(msg.sender, refund), "MilestoneEscrow: refund transfer failed");
    }

    // ------------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------------

    /// @notice Return the full campaign record.
    function getCampaign(uint256 campaignId) external view campaignExists(campaignId) returns (Campaign memory) {
        return campaigns[campaignId];
    }
}
