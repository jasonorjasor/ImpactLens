"""Score ImpactLens's suggested test files against the frozen ground truth.

python -m benchmarks.mutation.score CHECKOUTS_DIR [--output results.json]
Needs only clones at the pinned commits; no project environments.
Scores count (mutation, test file) pairs.
"""
import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parents[1]))

from git_analyzer import analyze_change  # noqa: E402


def _git(directory, *arguments, **options):
    return subprocess.run(["git", "-c", "user.name=ImpactLens", "-c", "user.email=benchmark@invalid",
                           "-C", str(directory), *arguments], capture_output=True, text=True, check=True,
                          **options).stdout.strip()


def suggestions(checkouts, config, manifest):
    predicted = {}
    for project in config["projects"]:
        with tempfile.TemporaryDirectory() as directory:
            clone = Path(directory) / project["id"]
            subprocess.run(["git", "clone", "-q", "--shared", "--no-checkout",
                            str((checkouts / project["id"]).resolve()), str(clone)], check=True)
            _git(clone, "checkout", "-q", project["commit"])
            for mutation in (item for item in manifest if item["project"] == project["id"]):
                _git(clone, "apply", "-", input=mutation["patch"])
                _git(clone, "commit", "-q", "-am", mutation["id"])
                report = analyze_change(clone, project["commit"], "HEAD")
                predicted[mutation["id"]] = sorted({test.split("::")[0] for test in report["related_tests"]})
                _git(clone, "reset", "-q", "--hard", project["commit"])
    return predicted


def _ratio(hit, total):
    return {"hit": hit, "total": total, "rate": round(hit / total, 3) if total else None}


def score(rows):
    covering = [row for row in rows]
    failing = [row for row in rows if not row["suite_broken"]]
    return {
        "mutations": len(rows),
        "coverage_recall": _ratio(sum(len(r["P"] & r["C"]) for r in covering), sum(len(r["C"]) for r in covering)),
        "coverage_precision": _ratio(sum(len(r["P"] & r["C"]) for r in covering), sum(len(r["P"]) for r in covering)),
        "failure_recall": _ratio(sum(len(r["P"] & r["F"]) for r in failing), sum(len(r["F"]) for r in failing)),
        "mutations_with_a_failing_file_suggested": _ratio(
            sum(1 for r in failing if r["P"] & r["F"]), sum(1 for r in failing if r["F"])),
        "mutations_with_no_suggestion": sum(1 for r in rows if not r["P"]),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("checkouts", type=Path)
    parser.add_argument("--set", type=Path, default=HERE, dest="set_dir",
                        help="Folder with projects.json and manifest.json (default: the first set)")
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()
    args.output = args.output or args.set_dir / "results.json"
    config = json.loads((args.set_dir / "projects.json").read_text(encoding="utf-8"))
    manifest = json.loads((args.set_dir / "manifest.json").read_text(encoding="utf-8"))["mutations"]
    truth = {item["id"]: item for item in json.loads((args.set_dir / "groundtruth.json").read_text(encoding="utf-8"))["mutations"]}
    predicted = suggestions(args.checkouts, config, manifest)

    rows = [{"id": m["id"], "project": m["project"], "P": set(predicted[m["id"]]),
             "C": set(truth[m["id"]]["covering_files"]), "F": set(truth[m["id"]]["failing_files"]),
             "suite_broken": truth[m["id"]]["suite_broken"]} for m in manifest]
    result = {
        "overall": score(rows),
        "projects": {p["id"]: score([r for r in rows if r["project"] == p["id"]]) for p in config["projects"]},
        "mutations": [{"id": r["id"], "suggested": sorted(r["P"]), "suggested_and_covering": sorted(r["P"] & r["C"]),
                       "suggested_and_failing": sorted(r["P"] & r["F"]), "suite_broken": r["suite_broken"]}
                      for r in rows],
    }
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print("| Scope | Coverage recall | Coverage precision | Failure recall | Mutations caught |")
    print("| --- | ---: | ---: | ---: | ---: |")
    for name, value in [("All", result["overall"]), *result["projects"].items()]:
        cells = [value[key] for key in ("coverage_recall", "coverage_precision", "failure_recall",
                                        "mutations_with_a_failing_file_suggested")]
        print(f"| {name} | " + " | ".join(f"{c['hit']}/{c['total']}" for c in cells) + " |")


if __name__ == "__main__":
    main()
