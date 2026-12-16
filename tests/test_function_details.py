"""What the report says about a function: its description, signature, and changed lines."""

import pytest

from impactlens import function_details
from impactlens.api import AnalyzeResponse
from impactlens.git_analyzer import analyze_change


def rows(symbol):
    marks = {"same": " ", "added": "+", "removed": "-", "skipped": "~"}
    return [marks[line["kind"]] + line["text"] for line in symbol["diff"]["lines"]]


def compare(comparison, before, after):
    repository, commit = comparison
    report = analyze_change(repository, commit(before), commit(after))
    AnalyzeResponse.model_validate(report)
    return report


def test_a_changed_function_shows_its_changed_lines_with_line_numbers(comparison):
    before = "import os\n\ndef check(user):\n    if not user:\n        return None\n    return user\n"
    report = compare(comparison, {"auth.py": before}, {"auth.py": before.replace("        return None\n", "        audit()\n        return False\n")})
    symbol, = report["changed_symbols"]
    assert rows(symbol) == [
        " def check(user):", "     if not user:", "-        return None", "+        audit()", "+        return False", "     return user"]
    assert [(line.get("old"), line.get("new")) for line in symbol["diff"]["lines"]] == [
        (3, 3), (4, 4), (5, None), (None, 5), (None, 6), (6, 7)]
    assert (symbol["diff"]["added"], symbol["diff"]["removed"]) == (2, 1)


def test_added_and_deleted_functions_show_only_one_side(comparison):
    report = compare(comparison, {"a.py": "def old():\n    return 1\n"}, {"a.py": "def new(value):\n    return 2\n"})
    shown = {symbol["qualname"]: rows(symbol) for symbol in report["changed_symbols"]}
    assert shown == {"new": ["+def new(value):", "+    return 2"], "old": ["-def old():", "-    return 1"]}


def test_a_function_in_a_renamed_file_shows_only_its_real_changes(comparison):
    repository, commit = comparison
    body = "def keep():\n    return 1\n\ndef edit():\n    first = 1\n    second = 2\n    third = 3\n    return first\n"
    base = commit({"old.py": body})
    (repository / "old.py").unlink()
    report = analyze_change(repository, base, commit({"new.py": body.replace("return first", "return third")}))
    symbols = {symbol["qualname"]: symbol for symbol in report["changed_symbols"]}
    assert (symbols["keep"]["diff"]["added"], symbols["keep"]["diff"]["removed"], symbols["keep"]["diff"]["lines"]) == (0, 0, [])
    assert rows(symbols["edit"])[-2:] == ["-    return first", "+    return third"]
    assert (symbols["edit"]["diff"]["added"], symbols["edit"]["diff"]["removed"]) == (1, 1)


def test_long_unchanged_parts_are_skipped_and_long_changes_are_cut(comparison):
    long = "def work():\n" + "".join(f"    step_{i} = {i}\n" for i in range(40))
    report = compare(comparison, {"a.py": long}, {"a.py": long.replace("step_30 = 30", "step_30 = 31") + "\n\ndef huge():\n" + "    call()\n" * 200})
    symbols = {symbol["qualname"]: symbol for symbol in report["changed_symbols"]}
    assert rows(symbols["work"]) == ["~", "     step_27 = 27", "     step_28 = 28", "     step_29 = 29", "-    step_30 = 30",
                                     "+    step_30 = 31", "     step_31 = 31", "     step_32 = 32", "     step_33 = 33", "~"]
    diff = symbols["huge"]["diff"]
    assert len(diff["lines"]) == function_details.MAX_DIFF_LINES
    assert diff["truncated"] and diff["added"] == 201


def test_the_report_stops_adding_changed_lines_at_its_limit(comparison, monkeypatch):
    monkeypatch.setattr(function_details, "MAX_REPORT_DIFF_LINES", 3)
    report = compare(comparison, {"a.py": "x = 1\n"}, {"a.py": "def one():\n    return 1\n\ndef two():\n    return 2\n\ndef three():\n    return 3\n"})
    assert [("diff" in symbol) for symbol in report["changed_symbols"]] == [True, True, False]


@pytest.mark.parametrize("source, signature, description", [
    ("def check(user: User, *, strict=False) -> bool:\n    \"\"\"Check a user.\n    Twice.\n\n    More.\"\"\"\n    return 1\n",
     "def check(user: User, *, strict=False) -> bool", "Check a user. Twice."),
    ("async def check():\n    return 1\n", "async def check()", None),
    ("class A:\n    def check(self):\n        '''   '''\n        return 1\n", "def check(self)", None),
])
def test_locations_carry_the_signature_and_the_authors_description(comparison, source, signature, description):
    report = compare(comparison, {"a.py": source}, {"a.py": source.replace("return 1", "return 2")})
    location, = report["symbol_locations"]
    assert location["signature"] == signature
    assert location.get("description") == description


def test_long_signatures_and_descriptions_are_shortened():
    import ast
    names = ", ".join(f"argument_{i}" for i in range(100))
    node = ast.parse(f'def f({names}):\n    """{"word " * 200}"""\n').body[0]
    details = function_details.describe(node)
    assert len(details["signature"]) == len(details["description"]) == function_details.MAX_TEXT
    assert details["signature"].endswith("…")


def test_a_description_that_cannot_be_encoded_does_not_break_the_report(comparison):
    source = 'def check():\n    """Bad \\ud800 mark."""\n    return 1\n'
    report = compare(comparison, {"a.py": source}, {"a.py": source.replace("return 1", "return 2")})
    assert report["symbol_locations"][0]["description"] == "Bad ? mark."
    AnalyzeResponse.model_validate(report).model_dump_json()
