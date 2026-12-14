"""Save analyzer output so a refactor can be checked for unchanged behavior.

python -m benchmarks.snapshot OUTPUT_DIR --repo NAME=PATH [...] [--cases PREFIX=PATH [...]]

--repo saves analyze_repository() for a checkout. --cases saves the full report
for every pinned case in benchmarks/pr_cases.json whose id starts with PREFIX,
using the clone at PATH (it needs the cases' commits). Run once before and once
after a change, then compare the folders with `diff -r`. Sets are sorted, so
identical behavior gives identical files.
"""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from impactlens.analyzer import analyze_repository  # noqa: E402
from impactlens.git_analyzer import analyze_change  # noqa: E402


def _json(value):
    def default(item):
        if isinstance(item, (set, frozenset)):
            return sorted(item, key=repr)
        return str(item)
    return json.dumps(value, sort_keys=True, indent=1, default=default) + "\n"


def _pairs(values):
    return [value.split("=", 1) for value in values]


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("output", type=Path)
    parser.add_argument("--repo", action="append", default=[], metavar="NAME=PATH")
    parser.add_argument("--cases", action="append", default=[], metavar="PREFIX=PATH")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)

    for name, path in _pairs(args.repo):
        (args.output / f"repo-{name}.json").write_text(_json(analyze_repository(path)), encoding="utf-8")

    cases = json.loads((ROOT / "benchmarks" / "pr_cases.json").read_text(encoding="utf-8"))["cases"]
    for prefix, path in _pairs(args.cases):
        for case in (case for case in cases if case["id"].startswith(prefix)):
            try:
                report = analyze_change(path, case["base"], case["head"])
            except Exception as error:  # a failure is part of the recorded behavior
                report = {"error": repr(error)}
            (args.output / f"case-{case['id']}.json").write_text(_json(report), encoding="utf-8")
    print(f"Saved {len(list(args.output.glob('*.json')))} files to {args.output}")


if __name__ == "__main__":
    main()
