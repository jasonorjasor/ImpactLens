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

from impactlens.git_analyzer import analyze_change  # noqa: E402


def _git(directory, *arguments, **options):
    return subprocess.run(["git", "-c", "user.name=ImpactLens", "-c", "user.email=benchmark@invalid",
                           "-C", str(directory), *arguments], capture_output=True, text=True, check=True,
                          **options).stdout.strip()


def ranked_test_files(report):
    """Suggested test files in rank order, with the reason for each.

    Reports from versions before ranked suggestions fall back to the files of related tests.
    """
    if "test_suggestions" in report:
        return [(item["path"], item["reason"]) for item in report["test_suggestions"]]
    paths = dict.fromkeys(test.split("::")[0] for test in report["related_tests"])
    return [(path, "call") for path in paths]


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
                predicted[mutation["id"]] = ranked_test_files(report)
                _git(clone, "reset", "-q", "--hard", project["commit"])
    return predicted


def _ratio(hit, total):
    return {"hit": hit, "total": total, "rate": round(hit / total, 3) if total else None}


def score(rows, top=5):
    """Pair-level recall and precision for a set of suggestions, plus the share of mutations
    whose first `top` suggestions include a file that actually fails."""
    failing = [row for row in rows if not row["suite_broken"]]
    with_failures = [row for row in failing if row["F"]]
    return {
        "mutations": len(rows),
        "suggested_files": sum(len(r["P"]) for r in rows),
        "coverage_recall": _ratio(sum(len(set(r["P"]) & r["C"]) for r in rows), sum(len(r["C"]) for r in rows)),
        "coverage_precision": _ratio(sum(len(set(r["P"]) & r["C"]) for r in rows), sum(len(r["P"]) for r in rows)),
        "failure_recall": _ratio(sum(len(set(r["P"]) & r["F"]) for r in failing), sum(len(r["F"]) for r in failing)),
        "mutations_with_a_failing_file_suggested": _ratio(
            sum(1 for r in with_failures if set(r["P"]) & r["F"]), len(with_failures)),
        f"mutations_with_a_failing_file_in_top_{top}": _ratio(
            sum(1 for r in with_failures if set(r["P"][:top]) & r["F"]), len(with_failures)),
        "mutations_with_no_suggestion": sum(1 for r in rows if not r["P"]),
    }


VIEWS = {
    "traced": lambda ranked: [path for path, reason in ranked if reason != "import"],
    "all": lambda ranked: [path for path, _ in ranked],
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

    result = {"views": {}, "mutations": []}
    for view, select in VIEWS.items():
        rows = [{"id": m["id"], "project": m["project"], "P": select(predicted[m["id"]]),
                 "C": set(truth[m["id"]]["covering_files"]), "F": set(truth[m["id"]]["failing_files"]),
                 "suite_broken": truth[m["id"]]["suite_broken"]} for m in manifest]
        result["views"][view] = {
            "overall": score(rows),
            "projects": {p["id"]: score([r for r in rows if r["project"] == p["id"]]) for p in config["projects"]},
        }
    for m in manifest:
        ranked = predicted[m["id"]]
        failing = set(truth[m["id"]]["failing_files"])
        result["mutations"].append({
            "id": m["id"], "suggested": [{"path": path, "reason": reason} for path, reason in ranked],
            "first_failing_rank": next((rank for rank, (path, _) in enumerate(ranked, 1) if path in failing), None),
            "suite_broken": truth[m["id"]]["suite_broken"],
        })
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")

    keys = ("coverage_recall", "coverage_precision", "failure_recall",
            "mutations_with_a_failing_file_suggested", "mutations_with_a_failing_file_in_top_5")
    print("| Suggestions | Scope | Coverage recall | Coverage precision | Failure recall | Mutations caught | Caught in top 5 |")
    print("| --- | --- | ---: | ---: | ---: | ---: | ---: |")
    for view, value in result["views"].items():
        for name, numbers in [("All", value["overall"]), *value["projects"].items()]:
            print(f"| {view} | {name} | " + " | ".join(f"{numbers[k]['hit']}/{numbers[k]['total']}" for k in keys) + " |")


if __name__ == "__main__":
    main()
