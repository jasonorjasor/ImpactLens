"""Choosing the folder Python imports start in, when the repository makes it clear."""

import pytest

from impactlens import git_analyzer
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


def test_a_large_project_is_fully_read_once_to_find_the_folder(comparison, monkeypatch):
    # Reading calibre's 1,625 files takes over a minute, so doing it twice passed the time limit.
    repository, commit = comparison
    base, head = commit(SOURCES), commit(CHANGE)
    read = []
    real = git_analyzer.analyze_sources
    monkeypatch.setattr(git_analyzer, "analyze_sources", lambda *args, **options: read.append(options) or real(*args, **options))
    assert analyze_change(repository, base, head, detect_import_root=True)["import_root"] == "backend"
    assert read == [{"import_root": "backend"}]


SRC_LAYOUT = {
    "src/shop/__init__.py": "from .cart import total\nfrom .cart import Cart\n",
    "src/shop/cart.py": "from .money import add\nfrom .money import zero\n\ndef total():\n    return add(zero(), 1)\n\nclass Cart:\n    pass\n",
    "src/shop/money.py": "def add(a, b):\n    return a + b\n\ndef zero():\n    return 0\n",
    "tests/test_cart.py": "import shop\nfrom shop.cart import total\nfrom shop.money import add\n\ndef test_total():\n    assert total() == 1\n",
}


def test_relative_imports_do_not_hide_a_src_folder(comparison):
    repository, commit = comparison
    base = commit(SRC_LAYOUT)
    head = commit({"src/shop/cart.py": SRC_LAYOUT["src/shop/cart.py"].replace(", 1)", ", 2)")})
    report = analyze_change(repository, base, head, detect_import_root=True)
    assert report["import_root_detected"] == {"folder": "src", "imports": 3, "example": "shop"}
    [suggestion] = report["test_suggestions"]
    assert (suggestion["path"], suggestion["reason"]) == ("tests/test_cart.py", "call")


@pytest.mark.parametrize("extra", [
    # Python's own modules are not the project's, even when a folder has a module with the same name.
    {"tests/typing/check.py": "", "shop/a.py": "import typing\n", "shop/b.py": "import typing\n", "shop/c.py": "import typing\n"},
    # A folder that is a package is imported by its own name, so its modules do not start there.
    {"shop/click.py": "", "shop/a.py": "import click\n", "shop/b.py": "import click\n", "shop/c.py": "import click\n"},
])
def test_a_module_that_shares_an_outside_name_does_not_choose_a_folder(comparison, extra):
    repository, commit = comparison
    package = {path.removeprefix("src/"): text for path, text in SRC_LAYOUT.items() if path.startswith("src/")}
    base = commit({**package, "tests/test_cart.py": "from shop.cart import total\n\ndef test_total():\n    assert total()\n", **extra})
    head = commit({"shop/money.py": "def add(a, b):\n    return b + a\n\ndef zero():\n    return 0\n"})
    report = analyze_change(repository, base, head, detect_import_root=True)
    assert "import_root" not in report and "import_root_hint" not in report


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
