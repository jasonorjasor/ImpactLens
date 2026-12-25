"""Score the saved answers against the key: python -m benchmarks.evidence.compare"""
import json
from pathlib import Path

ANSWERS = Path(__file__).with_name("answers.json")


def score(key, places):
    """Count the key's places found one and two steps out, and the places given that are not in it."""
    found, wrong = set(), 0
    for _, file, _, line in places:
        match = next(((step, path, name) for step, path, name, calls in key
                      if path == file and any(first <= line <= last for first, last in calls)), None)
        if match:
            found.add(match)
        else:
            wrong += 1
    return {"direct": sum(step == 1 for step, *_ in found), "one_step_out": sum(step == 2 for step, *_ in found),
            "wrong": wrong}


def totals(changes, answers):
    scores = [score(change["key"], places) for change, places in zip(changes, answers, strict=True)]
    return {name: sum(item[name] for item in scores) for name in ("direct", "one_step_out", "wrong")}


def main():
    changes = list(json.loads(ANSWERS.read_text(encoding="utf-8")).values())
    for step, name in ((1, "direct"), (2, "one step out")):
        print(f"In the key, {name}: {sum(place[0] == step for change in changes for place in change['key'])}")
    print("ImpactLens:", totals(changes, [change["impactlens"] for change in changes]))
    for run in range(3):
        print(f"AI, run {run + 1}:", totals(changes, [change["ai_runs"][run] for change in changes]))


if __name__ == "__main__":
    main()
