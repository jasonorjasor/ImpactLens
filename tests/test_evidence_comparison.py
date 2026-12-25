import json

from benchmarks.evidence.compare import ANSWERS, score, totals


def test_a_place_counts_once_and_a_wrong_line_does_not_count():
    key = [[1, "app.py", "caller", [[10, 12], [20, 20]]], [2, "web.py", "page", [[5, 5]]]]
    places = [[1, "app.py", "caller", 11], [1, "app.py", "caller", 20], [2, "web.py", "page", 6]]
    assert score(key, places) == {"direct": 1, "one_step_out": 0, "wrong": 1}


def test_the_saved_answers_give_the_published_numbers():
    changes = list(json.loads(ANSWERS.read_text(encoding="utf-8")).values())
    assert totals(changes, [change["impactlens"] for change in changes]) == {"direct": 18, "one_step_out": 13, "wrong": 0}
    runs = [totals(changes, [change["ai_runs"][run] for change in changes]) for run in range(3)]
    assert [(run["direct"], run["one_step_out"], run["wrong"]) for run in runs] == [(18, 48, 0), (18, 48, 0), (18, 47, 1)]
