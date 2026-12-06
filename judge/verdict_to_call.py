"""Print the exact submitVerdict arguments for a judged verdict.

Reads a verdict JSON file produced by judge.py and prints the six
arguments of the contract call, in order:

    submitVerdict(campaignId, evidenceHash, verdict, confidenceBps,
                  releaseBps, verdictHash)

- verdict: enum int (0=APPROVED, 1=REJECTED, 2=NEEDS_REVIEW).
- confidenceBps: confidence * 10000, integer.
- releaseBps: only meaningful for APPROVED, else 0 (enforced here too).
- verdictHash: SHA-256 of the canonical verdict JSON (sorted keys,
  compact separators), so anyone can re-derive it from the verdict.

The deployer/oracle submits these on-chain; this script never touches
a key or a network — it only prints the arguments.

Usage:
    python -m judge.verdict_to_call --verdict verdict.json --campaign-id 0
    python -m judge.verdict_to_call --verdict verdict.json --campaign-id 0 \\
        --evidence-file proof.txt
    python -m judge.verdict_to_call --verdict verdict.json --campaign-id 0 \\
        --evidence-hash 0x<64 hex chars>
"""

import argparse
import hashlib
import json
import sys

VERDICT_ENUM = {"APPROVED": 0, "REJECTED": 1, "NEEDS_REVIEW": 2}


def canonical_verdict_json(verdict: dict) -> str:
    """Canonical JSON used for verdictHash: sorted keys, compact."""
    return json.dumps(verdict, sort_keys=True, separators=(",", ":"))


def verdict_hash(verdict: dict) -> str:
    return hashlib.sha256(
        canonical_verdict_json(verdict).encode("utf-8")).hexdigest()


def confidence_to_bps(confidence) -> int:
    return int(round(max(0.0, min(1.0, float(confidence))) * 10000))


def verdict_to_call(verdict: dict, campaign_id: int,
                    evidence_hash: str) -> dict:
    """Map a verdict dict to the six submitVerdict arguments."""
    name = verdict.get("verdict")
    if name not in VERDICT_ENUM:
        raise ValueError("unknown verdict: %r" % (name,))
    enum_value = VERDICT_ENUM[name]
    confidence_bps = confidence_to_bps(verdict.get("confidence", 0.0))
    release_bps = int(verdict.get("releaseBps") or 0)
    if enum_value != 0:  # only APPROVED releases
        release_bps = 0
    if enum_value == 0:
        # Contract requires 0 < releaseBps <= 10000 for APPROVED.
        release_bps = max(1, min(10000, release_bps or 10000))
        # Contract also requires confidenceBps >= 8000 for APPROVED.
        if confidence_bps < 8000:
            raise ValueError(
                "APPROVED verdict with confidence %d bps is below the "
                "contract's 8000 bps threshold; this verdict must be "
                "NEEDS_REVIEW, not submitted as APPROVED." % confidence_bps)
    return {
        "campaignId": int(campaign_id),
        "evidenceHash": evidence_hash,
        "verdict": enum_value,
        "verdictName": name,
        "confidenceBps": confidence_bps,
        "releaseBps": release_bps,
        "verdictHash": verdict_hash(verdict),
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="Print submitVerdict arguments for a verdict JSON file.")
    parser.add_argument("--verdict", required=True,
                        help="Verdict JSON file from judge.py.")
    parser.add_argument("--campaign-id", required=True, type=int,
                        help="On-chain campaign id.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--evidence-hash",
                       help="Evidence SHA-256 hex (with or without 0x).")
    group.add_argument("--evidence-file",
                       help="Proof file; its SHA-256 is used.")
    parser.add_argument("--json", action="store_true",
                        help="Print only the machine-readable JSON.")
    args = parser.parse_args(argv)

    try:
        with open(args.verdict, "r", encoding="utf-8") as fh:
            verdict = json.load(fh)
    except (OSError, json.JSONDecodeError) as exc:
        print("cannot read verdict file: %s" % exc, file=sys.stderr)
        return 2

    if args.evidence_hash:
        evidence_hash = args.evidence_hash.lower()
        if evidence_hash.startswith("0x"):
            evidence_hash = evidence_hash[2:]
    else:
        from judge.verify import sha256_file
        try:
            evidence_hash = sha256_file(args.evidence_file)
        except OSError as exc:
            print("cannot read evidence file: %s" % exc, file=sys.stderr)
            return 2

    if len(evidence_hash) != 64 or any(
            c not in "0123456789abcdef" for c in evidence_hash):
        print("evidence hash must be 64 hex chars", file=sys.stderr)
        return 2
    evidence_hash = "0x" + evidence_hash

    try:
        call = verdict_to_call(verdict, args.campaign_id, evidence_hash)
    except ValueError as exc:
        print("refusing to build call: %s" % exc, file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(call, indent=2, sort_keys=True))
        return 0

    print("submitVerdict arguments (in contract order):")
    print("  campaignId    : %d" % call["campaignId"])
    print("  evidenceHash  : %s" % call["evidenceHash"])
    print("  verdict       : %d (%s)" % (call["verdict"], call["verdictName"]))
    print("  confidenceBps : %d" % call["confidenceBps"])
    print("  releaseBps    : %d" % call["releaseBps"])
    print("  verdictHash   : 0x%s" % call["verdictHash"])
    print()
    print("Canonical verdict JSON (verdictHash = sha256 of this):")
    print("  %s" % canonical_verdict_json(verdict))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
