"""Choosing the folder Python imports start in, when the repository makes it clear."""

import pytest

from impactlens.api import AnalyzeResponse
from impactlens.git_analyzer import analyze_change

SOURCES = {
    "backend/app/__init__.py": "",
    "backend/app/crud.py": "def create():\n    return 1\n",
    "backend/app/api.py": "from app.crud import create\nfrom app import crud\n\ndef route():\n    return create()\n",
    "backend/tests/test_api.py": "from app.api import route\nimport app.crud\n\ndef test_route():\n    assert route()\n",
}
CHANGE = {"backend/app/crud.py": "def create():\n    return 2\n"}


def test_a_clear_import_root_is_used_and_reported(comparison):
    repository, commit = comparison
    base, head = commit(SOURCES), commit(CHANGE)
    plain = analyze_change(repository, base, head)
    assert plain["test_suggestions"] == [] and plain["import_root_hint"]["folder"] == "backend"

    report = analyze_change(repository, base, head, detect_import_root=True)
    AnalyzeResponse.model_validate(report)
    assert report["import_root_detected"] == plain["import_root_hint"]
    assert {key: value for key, value in report.items() if key != "import_root_detected"} == analyze_change(
        repository, base, head, import_root="backend")
    assert [item["path"] for item in report["test_suggestions"]] == ["backend/tests/test_api.py"]


def test_a_chosen_import_root_is_never_replaced(comparison):
    repository, commit = comparison
    base, head = commit({**SOURCES, "other/x.py": ""}), commit(CHANGE)
    report = analyze_change(repository, base, head, import_root="other", detect_import_root=True)
    assert report["import_root"] == "other" and "import_root_detected" not in report


@pytest.mark.parametrize("extra", [
    {},
    {"app/__init__.py": "", "app/tool.py": "def run():\n    return 1\n"},
])
def test_an_unclear_or_ambiguous_folder_changes_nothing(comparison, extra):
    repository, commit = comparison
    sources = {**SOURCES, **extra} if extra else {"pkg/a.py": "def one():\n    return 1\n", "pkg/b.py": "from pkg.a import one\n"}
    changed = CHANGE if extra else {"pkg/a.py": "def one():\n    return 2\n"}
    base, head = commit(sources), commit(changed)
    assert analyze_change(repository, base, head, detect_import_root=True) == analyze_change(repository, base, head)


def test_a_folder_that_was_ambiguous_only_in_the_older_version_keeps_the_plain_result(comparison):
    repository, commit = comparison
    base = commit({**SOURCES, "app/__init__.py": "", "app/old.py": "def gone():\n    return 1\n"})
    (repository / "app/old.py").unlink()
    (repository / "app/__init__.py").unlink()
    head = commit(CHANGE)
    report = analyze_change(repository, base, head, detect_import_root=True)
    assert "import_root" not in report
    assert report["import_root_hint"]["folder"] == "backend"


def test_the_pull_request_summary_says_the_folder_was_chosen(comparison, capsys):
    from impactlens import github_summary
    repository, commit = comparison
    base, head = commit(SOURCES), commit(CHANGE)
    assert github_summary.main([str(repository), base, head]) == 0
    assert "Python import root: `backend` (chosen automatically)." in capsys.readouterr().out
    assert github_summary.main([str(repository), base, head, "--import-root", "backend"]) == 0
    assert "chosen automatically" not in capsys.readouterr().out
