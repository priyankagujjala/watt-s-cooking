#!/usr/bin/env python3
"""Block commits/pushes containing likely secrets or forbidden files.

Usage:
  check_secrets.py --staged
  check_secrets.py --range <rev-list args...>   e.g. origin/main..HEAD
Add the marker 'nosecret' on a line to allow a deliberate fake value in tests.
"""
import re
import subprocess
import sys

BLOCKED_NAME = re.compile(
    r"(^|/)(\.env(\..*)?"
    r"|.*\.(pem|key|p12|pfx|jks|keystore|sqlite|sqlite3|db|log)"
    r"|id_(rsa|ed25519)(\.pub)?"
    r"|credentials[^/]*\.json"
    r"|secrets\.[^/]+"
    r"|wpa_supplicant\.conf)$"
)
ALLOWED_NAME = re.compile(r"(^|/)\.env\.example$")

PATTERNS = [
    ("private key block", r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    ("GitHub token", r"\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}"),
    ("AWS access key", r"\bAKIA[0-9A-Z]{16}\b"),
    ("Google API key", r"\bAIza[0-9A-Za-z_\-]{35}\b"),
    ("Slack token", r"\bxox[abprs]-[A-Za-z0-9-]{10,}"),
    ("Razorpay key", r"\brzp_(live|test)_[A-Za-z0-9]{10,}"),
    ("URL with credentials", r"[a-z][a-z0-9+.\-]*://[^/\s:@]+:[^/\s:@]+@"),
    ("hardcoded secret",
     r"(?i)\b(password|passwd|secret|api[_-]?key|token)\b\s*[:=]\s*['\"][^'\"\s]{8,}['\"]"),
]


def sh(*args):
    return subprocess.run(args, capture_output=True, text=True, check=True).stdout


def collect(mode, rev_args):
    if mode == "staged":
        names = sh("git", "diff", "--cached", "--name-only", "--diff-filter=ACMR")
        diff = sh("git", "diff", "--cached", "-U0", "--no-color")
    else:
        names = sh("git", "log", "--name-only", "--diff-filter=ACMR", "--format=", *rev_args)
        diff = sh("git", "log", "-p", "-U0", "--no-color", "--format=", *rev_args)
    return [n for n in names.splitlines() if n], diff


def main():
    args = sys.argv[1:]
    if args == ["--staged"]:
        mode, rev_args = "staged", []
    elif len(args) >= 2 and args[0] == "--range":
        mode, rev_args = "range", args[1:]
    else:
        sys.exit(__doc__)

    names, diff = collect(mode, rev_args)
    problems = set()

    for name in names:
        if BLOCKED_NAME.search(name) and not ALLOWED_NAME.search(name):
            problems.add(f"forbidden file: {name}")

    current = "?"
    for line in diff.splitlines():
        if line.startswith("+++ b/"):
            current = line[6:]
            continue
        if not line.startswith("+") or line.startswith("+++") or "nosecret" in line:
            continue
        for label, pattern in PATTERNS:
            if re.search(pattern, line):
                problems.add(f"{label} in {current}")  # never print the value itself

    if problems:
        print("BLOCKED: possible secrets or forbidden files found:")
        for p in sorted(problems):
            print("  -", p)
        sys.exit(1)
    print("check_secrets: OK")


if __name__ == "__main__":
    main()
