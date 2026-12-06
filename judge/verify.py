"""Verify a milestone proof file: print its SHA-256 evidence hash.

The hash printed here is the evidenceHash stored on-chain by
submitMilestone and checked by submitVerdict — the same hash the
judge returns in its verdict JSON. Run this before submitting proof
so the hash you put on-chain matches the hash the judge saw.

Usage:
    python -m judge.verify proof.txt
    python -m judge.verify proof.txt --json
    python -m judge.verify --text "proof text here"
"""

import argparse
import hashlib
import json
import sys


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_text(text: str) -> str:
    return sha256_hex(text.encode("utf-8"))


def sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="SHA-256 of a milestone proof file (on-chain evidenceHash)."
    )
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("path", nargs="?", help="Proof file to hash.")
    group.add_argument("--text", help="Hash this literal text instead.")
    parser.add_argument("--json", action="store_true",
                        help="Print machine-readable JSON.")
    args = parser.parse_args(argv)

    try:
        if args.text is not None:
            digest = sha256_text(args.text)
            size = len(args.text.encode("utf-8"))
            source = "<text>"
        else:
            digest = sha256_file(args.path)
            import os
            size = os.path.getsize(args.path)
            source = args.path
    except OSError as exc:
        print("cannot read proof: %s" % exc, file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(
            {"source": source, "bytes": size, "sha256": digest},
            indent=2, sort_keys=True,
        ))
    else:
        print("source: %s" % source)
        print("bytes:  %d" % size)
        print("sha256: %s" % digest)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
