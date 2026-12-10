/* Milestone Escrow frontend — static, no build step.
 *
 * Defaults: Aevum Testnet chain 44005, RPC https://rpc-test.qday.info,
 * tUSD8 0x456569838f1d43009A91ebA4263147Afd7233483 (6 decimals),
 * MilestoneEscrow 0x639f36b77427a847fe619F6Db58bF24Ace562997 (live).
 *
 * Works without a wallet: reads go through the public RPC, wallet
 * buttons stay disabled with a clear message instead of crashing.
 * No keys are ever handled here — the wallet signs in the browser.
 */
(function () {
  "use strict";

  var CHAIN_ID = 44005;
  var RPC_URL = "https://rpc-test.qday.info";
  var EXPLORER = "https://explorer-test.qday.info";
  var TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
  var ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
  var TOKEN_DECIMALS = 6;

  // Minimal ABI — must match contracts/MilestoneEscrow.sol.
  var ESCROW_ABI = [
    "function createCampaign(string title, string milestoneBrief, uint256 goal, uint256 deadline) returns (uint256)",
    "function back(uint256 campaignId, uint256 amount)",
    "function submitMilestone(uint256 campaignId, bytes32 evidenceHash, string evidenceURI)",
    "function submitVerdict(uint256 campaignId, bytes32 evidenceHash, uint8 verdict, uint256 confidenceBps, uint256 releaseBps, bytes32 verdictHash)",
    "function resolveLocked(uint256 campaignId, bool release, uint256 releaseBps)",
    "function claimRefund(uint256 campaignId)",
    "function campaigns(uint256) view returns (address creator, string title, string milestoneBrief, uint256 goal, uint256 deadline, uint256 totalLocked, bytes32 evidenceHash, string evidenceURI, uint8 status, uint256 releasedAmount)",
    "function getCampaign(uint256) view returns (address creator, string title, string milestoneBrief, uint256 goal, uint256 deadline, uint256 totalLocked, bytes32 evidenceHash, string evidenceURI, uint8 status, uint256 releasedAmount)",
    "function judgeOracle() view returns (address)",
    "function owner() view returns (address)",
    "event CampaignCreated(uint256 indexed campaignId, address indexed creator, uint256 goal, uint256 deadline)",
    "event Backed(uint256 indexed campaignId, address indexed backer, uint256 amount, uint256 totalLocked)",
    "event MilestoneSubmitted(uint256 indexed campaignId, bytes32 evidenceHash, string evidenceURI)",
    "event VerdictRecorded(uint256 indexed campaignId, bytes32 evidenceHash, uint8 verdict, uint256 confidenceBps, uint256 releaseBps, bytes32 verdictHash)",
    "event TrancheReleased(uint256 indexed campaignId, address indexed creator, uint256 amount)",
    "event LockedForReview(uint256 indexed campaignId)",
    "event Refunded(uint256 indexed campaignId)",
    "event HumanResolved(uint256 indexed campaignId, bool released, uint256 releaseBps)",
    "event JudgeOracleSet(address indexed judgeOracle)"
  ];
  var ERC20_ABI = [
    "function approve(address spender, uint256 amount) returns (bool)",
    "function allowance(address owner, address spender) view returns (uint256)",
    "function balanceOf(address account) view returns (uint256)",
    "function decimals() view returns (uint8)"
  ];

  var STATUS_LABELS = ["Funding", "Funded", "MilestoneSubmitted",
    "Released", "LockedForReview", "Refunded"];

  var provider = null;      // read-only JSON-RPC provider
  var signer = null;        // ethers signer once a wallet connects
  var walletAddress = null;
  var escrow = null;        // read-only contract instance
  var lastEvidenceHash = null;

  function $(id) { return document.getElementById(id); }

  function escrowAddress() {
    return ($("contractAddress").value || "").trim();
  }
  function tokenAddress() {
    return ($("tokenAddress").value || TUSD8).trim();
  }
  function contractIsSet() {
    var addr = escrowAddress();
    return addr && addr.toLowerCase() !== ZERO_ADDRESS.toLowerCase();
  }
  function explorerTx(hash) {
    return EXPLORER + "/tx/" + hash;
  }
  function explorerAddress(addr) {
    return EXPLORER + "/address/" + addr;
  }
  function txLink(hash) {
    return '<a href="' + explorerTx(hash) + '" target="_blank" rel="noopener">' +
      hash + "</a>";
  }
  function setStatus(text) { $("walletStatus").textContent = text; }

  function enableWalletButtons(enabled) {
    ["btnCreate", "btnApprove", "btnBack", "btnSubmit",
     "btnResolveRelease", "btnResolveRefund", "btnClaimRefund"
    ].forEach(function (id) { $(id).disabled = !enabled; });
  }

  function getProvider() {
    if (!provider) {
      var rpc = ($("rpcUrl").value || RPC_URL).trim();
      provider = new ethers.JsonRpcProvider(rpc, CHAIN_ID);
    }
    return provider;
  }

  function getEscrow(signerOrProvider) {
    if (!contractIsSet()) return null;
    return new ethers.Contract(escrowAddress(), ESCROW_ABI, signerOrProvider);
  }

  function requireContract() {
    if (!contractIsSet()) {
      alert("Set the escrow contract address first (the field is " +
        "empty or still the zero address).");
      return false;
    }
    return true;
  }

  function requireWallet() {
    if (!signer) {
      alert("Connect a wallet first. This action sends a transaction.");
      return false;
    }
    return true;
  }

  async function sendTx(promise, outEl) {
    try {
      var tx = await promise;
      outEl.innerHTML = "Transaction sent: " + txLink(tx.hash) +
        "<br>Waiting for confirmation…";
      var receipt = await tx.wait();
      outEl.innerHTML = "Confirmed in block " + receipt.blockNumber + ": " +
        txLink(tx.hash);
      return receipt;
    } catch (err) {
      outEl.textContent = "Transaction failed: " + (err && err.message || err);
      return null;
    }
  }

  // ---- Demo campaign ----------------------------------------------------
  var DEMO = {
    title: "Community solar lanterns — Milestone 1: 50 lanterns delivered",
    brief: "Deliver 50 solar lanterns to the community centre in Kigali, " +
      "with photos and serial numbers for each lantern.",
    goal: "5",
    deadlineDays: "30",
    proof: "Delivered 50 solar lanterns to the community centre in " +
      "Kigali. Photos attached for all 50 lanterns, serial numbers " +
      "LAN-001 to LAN-050 recorded at handover."
  };

  $("btnDemo").addEventListener("click", function () {
    $("createTitle").value = DEMO.title;
    $("createBrief").value = DEMO.brief;
    $("createGoal").value = DEMO.goal;
    $("createDeadline").value = DEMO.deadlineDays;
    $("proofText").value = DEMO.proof;
    computeHash();
    $("panel-create").scrollIntoView({ behavior: "smooth" });
  });

  // ---- Wallet ------------------------------------------------------------
  $("btnConnect").addEventListener("click", async function () {
    if (typeof window.ethereum === "undefined") {
      setStatus("No wallet found in this browser. Install MetaMask (or " +
        "another injected wallet), or use read-only mode to browse.");
      return;
    }
    try {
      var browserProvider = new ethers.BrowserProvider(window.ethereum);
      var network = await browserProvider.getNetwork();
      if (Number(network.chainId) !== CHAIN_ID) {
        setStatus("Wallet is on chain " + network.chainId + " — please " +
          "switch to Aevum Testnet (chain " + CHAIN_ID + ").");
        try {
          await window.ethereum.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: "0x" + CHAIN_ID.toString(16) }]
          });
        } catch (switchErr) {
          setStatus("Could not switch network: " +
            (switchErr && switchErr.message || switchErr));
          return;
        }
      }
      signer = await browserProvider.getSigner();
      walletAddress = await signer.getAddress();
      provider = browserProvider;
      enableWalletButtons(true);
      setStatus("Connected: " + walletAddress + " (Aevum Testnet).");
    } catch (err) {
      setStatus("Wallet connection failed: " + (err && err.message || err));
    }
  });

  $("btnReadOnly").addEventListener("click", async function () {
    try {
      var p = getProvider();
      var block = await p.getBlockNumber();
      setStatus("Read-only mode: connected to RPC, latest block " + block +
        ". Connect a wallet to send transactions.");
    } catch (err) {
      setStatus("RPC unreachable: " + (err && err.message || err) +
        " — check the RPC URL.");
    }
  });

  // ---- Create campaign ----------------------------------------------------
  $("btnCreate").addEventListener("click", async function () {
    if (!requireWallet() || !requireContract()) return;
    var title = $("createTitle").value.trim();
    var brief = $("createBrief").value.trim();
    var goal = $("createGoal").value;
    var days = parseInt($("createDeadline").value, 10);
    if (!title || !brief || !goal || !(days > 0)) {
      $("createTx").textContent = "Fill in title, brief, goal and deadline.";
      return;
    }
    var goalUnits = ethers.parseUnits(goal, TOKEN_DECIMALS);
    var deadline = Math.floor(Date.now() / 1000) + days * 86400;
    var contract = getEscrow(signer);
    await sendTx(contract.createCampaign(title, brief, goalUnits, deadline),
      $("createTx"));
  });

  // ---- Back ---------------------------------------------------------------
  $("btnApprove").addEventListener("click", async function () {
    if (!requireWallet() || !requireContract()) return;
    var amount = $("backAmount").value;
    if (!amount || Number(amount) <= 0) {
      $("backTx").textContent = "Enter an amount greater than 0.";
      return;
    }
    var token = new ethers.Contract(tokenAddress(), ERC20_ABI, signer);
    var units = ethers.parseUnits(amount, TOKEN_DECIMALS);
    await sendTx(token.approve(escrowAddress(), units), $("backTx"));
  });

  $("btnBack").addEventListener("click", async function () {
    if (!requireWallet() || !requireContract()) return;
    var campaignId = parseInt($("backCampaignId").value, 10);
    var amount = $("backAmount").value;
    if (!amount || Number(amount) <= 0) {
      $("backTx").textContent = "Enter an amount greater than 0.";
      return;
    }
    var contract = getEscrow(signer);
    var units = ethers.parseUnits(amount, TOKEN_DECIMALS);
    await sendTx(contract.back(campaignId, units), $("backTx"));
  });

  // ---- Submit milestone ---------------------------------------------------
  async function computeHash() {
    var text = $("proofText").value;
    if (!text) {
      $("proofHash").textContent = "SHA-256: enter proof text first.";
      lastEvidenceHash = null;
      return;
    }
    var digest = await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(text));
    var hash = "0x" + Array.from(new Uint8Array(digest))
      .map(function (b) { return b.toString(16).padStart(2, "0"); })
      .join("");
    lastEvidenceHash = hash;
    $("proofHash").innerHTML = "SHA-256: <code>" + hash + "</code><br>" +
      "Verify it matches <code>judge/verify.py</code> on the same text " +
      "before submitting.";
  }
  $("btnHash").addEventListener("click", computeHash);
  $("proofText").addEventListener("input", function () {
    lastEvidenceHash = null;
    $("proofHash").textContent =
      "SHA-256: proof changed — recompute the hash before submitting.";
  });

  $("btnSubmit").addEventListener("click", async function () {
    if (!requireWallet() || !requireContract()) return;
    if (!lastEvidenceHash) await computeHash();
    if (!lastEvidenceHash) return;
    var campaignId = parseInt($("submitCampaignId").value, 10);
    var contract = getEscrow(signer);
    // evidenceURI is left empty in the demo: the proof text itself is
    // hashed; a URI (e.g. IPFS) can be added here after deploy.
    await sendTx(
      contract.submitMilestone(campaignId, lastEvidenceHash, ""),
      $("submitTx"));
  });

  // ---- Verdict preview ----------------------------------------------------
  $("btnPreviewVerdict").addEventListener("click", function () {
    var raw = $("verdictJson").value.trim();
    var box = $("verdictPreview");
    if (!raw) {
      box.textContent = "Paste a verdict JSON first (run judge.py with " +
        "--out verdict.json).";
      return;
    }
    var verdict;
    try {
      verdict = JSON.parse(raw);
    } catch (err) {
      box.textContent = "Not valid JSON: " + err.message;
      return;
    }
    var name = verdict.verdict;
    var enumValue = { APPROVED: 0, REJECTED: 1, NEEDS_REVIEW: 2 }[name];
    if (enumValue === undefined) {
      box.textContent = "Unknown verdict: " + name +
        " (expected APPROVED, REJECTED or NEEDS_REVIEW).";
      return;
    }
    var confidence = Number(verdict.confidence || 0);
    var confidenceBps = Math.round(
      Math.max(0, Math.min(1, confidence)) * 10000);
    var releaseBps = enumValue === 0 ? (verdict.releaseBps || 10000) : 0;
    var gated = "";
    if (enumValue === 0 && confidenceBps < 8000) {
      gated = "\n! BLOCKED: APPROVED needs confidence >= 8000 bps, " +
        "this verdict has " + confidenceBps + " — the contract and the " +
        "judge both force this to NEEDS_REVIEW.";
    }
    box.textContent =
      "verdict       : " + enumValue + " (" + name + ")\n" +
      "confidenceBps : " + confidenceBps + "\n" +
      "releaseBps    : " + releaseBps +
      (enumValue === 0 ? " (tranche released to creator)"
        : enumValue === 1 ? " (backers refunded)"
        : " (locked for human review)") + "\n" +
      "evidenceHash  : " + (verdict.evidenceSha256 || "(from verdict JSON)") +
      "\nreasons       : " + (verdict.reasons || []).join("; ") +
      "\ndiscrepancies : " + (verdict.discrepancies || []).join("; ") +
      gated +
      "\n\nOnly the judgeOracle address may call submitVerdict on-chain.";
  });

  // ---- Campaign status -----------------------------------------------------
  $("btnStatus").addEventListener("click", async function () {
    var box = $("campaignStatus");
    if (!requireContract()) {
      box.textContent = "Set the escrow contract address first.";
      return;
    }
    var campaignId = parseInt($("statusCampaignId").value, 10);
    try {
      var contract = getEscrow(getProvider());
      var c = await contract.campaigns(campaignId);
      var status = STATUS_LABELS[Number(c.status)] || ("Unknown (" + c.status + ")");
      var unreleased = c.totalLocked - c.releasedAmount;
      // The contract keeps no refund accumulator: once status is Refunded,
      // the whole unreleased balance belongs to backers and nothing stays locked.
      var refunded = Number(c.status) === 5 ? unreleased : 0n;
      var locked = unreleased - refunded;
      box.textContent =
        "Campaign #" + campaignId + ": " + c.title + "\n" +
        "creator   : " + c.creator + "\n" +
        "brief     : " + c.milestoneBrief + "\n" +
        "goal      : " + ethers.formatUnits(c.goal, TOKEN_DECIMALS) + " tUSD8\n" +
        "locked    : " + ethers.formatUnits(locked, TOKEN_DECIMALS) + " tUSD8 (remaining)\n" +
        "released  : " + ethers.formatUnits(c.releasedAmount, TOKEN_DECIMALS) + " tUSD8\n" +
        "deadline  : " + new Date(Number(c.deadline) * 1000).toISOString() + "\n" +
        "status    : " + status + "\n" +
        "evidence  : " + c.evidenceHash +
        (c.evidenceURI ? "\nproof URI : " + c.evidenceURI : "") +
        "\n(The verdict itself is not stored on the campaign — read it " +
        "from the VerdictRecorded event for this campaign id.)";
    } catch (err) {
      box.textContent = "Could not load campaign #" + campaignId + ": " +
        (err && err.message || err);
    }
  });

  function resolveLocked(release) {
    return async function () {
      if (!requireWallet() || !requireContract()) return;
      var campaignId = parseInt($("statusCampaignId").value, 10);
      var contract = getEscrow(signer);
      var releaseBps = release ? 10000 : 0;
      await sendTx(contract.resolveLocked(campaignId, release, releaseBps),
        $("resolveTx"));
    };
  }
  $("btnResolveRelease").addEventListener("click", resolveLocked(true));
  $("btnResolveRefund").addEventListener("click", resolveLocked(false));

  $("btnClaimRefund").addEventListener("click", async function () {
    if (!requireWallet() || !requireContract()) return;
    var campaignId = parseInt($("statusCampaignId").value, 10);
    var contract = getEscrow(signer);
    await sendTx(contract.claimRefund(campaignId), $("resolveTx"));
  });

  // Initial state: usable without a wallet; wallet actions disabled.
  enableWalletButtons(false);
  setStatus("Not connected. You can browse and prepare everything below " +
    "without a wallet — connect only to send a transaction.");
})();
