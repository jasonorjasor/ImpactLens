import json
import subprocess
from types import SimpleNamespace as Fake

import pytest

from benchmarks.mutation import ai_contest
from benchmarks.mutation.ai_contest import NoAnswer, ask, ask_all, build_prompt, questions, read_result, spread, totals

CASE = {
    "id": "app-01", "project": "app", "path": "app.py", "patch": "+    return 2", "kind": "THE KIND",
    "test_files": ["test_app.py", "test_web.py"], "failing_files": ["THE ANSWER"], "covering_files": ["THE COVERAGE"],
}
SUGGESTED = {"app-01": [{"path": "test_web.py", "reason": "call"}, {"path": "test_app.py", "reason": "import"}]}


def result(files=None, **changes):
    """What Claude Code prints for one question."""
    printed = {"subtype": "success", "is_error": False, "stop_reason": "tool_use", "total_cost_usd": 0.001, "duration_ms": 5000, "result": ""}
    return {**printed, **({"structured_output": {"files": files}} if files else {}), **changes}


def test_both_prompts_are_the_same_apart_from_the_list():
    alone, helped = build_prompt(CASE), build_prompt(CASE, SUGGESTED["app-01"])
    start, question, end = alone.partition("Which of the test files")

    assert helped.startswith(start) and helped.endswith(question + end)
    assert "ImpactLens" not in alone
    assert helped.index("test_web.py (call)") < helped.index("test_app.py (import)")


@pytest.mark.parametrize("suggestions", [None, SUGGESTED["app-01"]])
def test_the_prompt_never_gives_away_the_answer(suggestions):
    assert "THE " not in build_prompt(CASE, suggestions)


def test_the_ai_gets_no_tools_no_files_and_no_paid_key(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setenv("ANTHROPIC_API_KEY", "a key that would be billed")
    monkeypatch.setattr(subprocess, "run", lambda command, **options: calls.append((command, options)) or Fake(stdout=json.dumps(result(["a"]))))

    ask("the question", tmp_path)

    (command, options), = calls
    assert command[command.index("--tools") + 1] == ""
    assert {"--safe-mode", "--strict-mcp-config", "--no-session-persistence"} <= set(command)
    assert options["cwd"] == tmp_path and options["input"] == "the question"
    assert "ANTHROPIC_API_KEY" not in options["env"] and "PATH" in {name.upper() for name in options["env"]}


def test_only_the_first_five_files_count_and_a_refusal_is_a_miss():
    assert read_result(result(["a", "b", "c", "d", "e", "f"])) == {"files": ["a", "b", "c", "d", "e"], "price": 0.001, "seconds": 5.0}
    assert read_result(result(stop_reason="refusal", is_error=True))["files"] == []
    assert read_result(result(subtype="error_max_structured_output_retries", is_error=True))["files"] == []


def test_a_question_that_never_ran_is_not_a_miss():
    with pytest.raises(NoAnswer, match="limit"):
        read_result(result(is_error=True, result="You've hit your weekly limit"))


def test_a_stopped_run_keeps_its_answers_and_asks_only_the_rest(tmp_path, monkeypatch):
    saved, asked, limit = tmp_path / "answers.json", [], [1]

    def ask_until_the_limit(prompt, folder):
        asked.append(prompt)
        if len(asked) > limit[0]:
            raise NoAnswer("You've hit your weekly limit")
        return read_result(result(["test_app.py"]))

    monkeypatch.setattr(ai_contest, "ask", ask_until_the_limit)
    with pytest.raises(SystemExit, match="weekly limit"):
        ask_all([CASE], SUGGESTED, saved, runs=2, at_once=1)
    assert len(json.loads(saved.read_text(encoding="utf-8"))) == 1

    asked.clear()
    limit[0] = 99
    ask_all([CASE], SUGGESTED, saved, runs=2, at_once=1)

    assert len(asked) == 3
    assert set(json.loads(saved.read_text(encoding="utf-8"))) == set(questions([CASE], runs=2))


def test_a_small_trial_is_spread_over_the_whole_set():
    assert spread(list(range(23)), 10) == [0, 2, 4, 6, 9, 11, 13, 16, 18, 20]
    assert spread([1, 2], None) == spread([1, 2], 5) == [1, 2]


def test_each_run_is_scored_by_itself():
    cases = [{**CASE, "id": "app-01", "failing_files": ["a"]}, {**CASE, "id": "app-02", "failing_files": ["b", "c"]}]
    picks = {("app-01", 1): ["a"], ("app-02", 1): ["x", "b"], ("app-01", 2): ["x"], ("app-02", 2): ["b", "c"]}
    answers = {name: {"files": picks[case["id"], run]} for name, (_, run, case) in questions(cases, runs=2).items()}

    # For each run: the first pick fails, a failing file is in the top 5, every failing file is.
    assert totals(cases, answers, helped=True, runs=2) == [(1, 2, 1), (1, 1, 1)]
