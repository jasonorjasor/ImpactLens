from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
import threading
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from fastapi.testclient import TestClient
import pytest

from impactlens import api
from impactlens import cli
from impactlens import git_analyzer
from impactlens import repository_loader
from impactlens.request_budget import AnalysisLimitExceeded, TraversalBudget


def branching_comparison(comparison):
    repository, commit = comparison
    base = commit({"service.py": "def work():\n    return 1\n\ndef first():\n    return work()\n\ndef second():\n    return work()\n"})
    target = commit({"service.py": "def work():\n    return 2\n\ndef first():\n    return work()\n\ndef second():\n    return work()\n"})
    return repository, base, target


def branching_comparison_with_tests(comparison):
    repository, commit = comparison
    base = commit({
        "service.py": "def work():\n    return 1\n\ndef first():\n    return work()\n\ndef second():\n    return work()\n",
        "tests/test_service.py": "from service import first, second\n\ndef test_first():\n    first()\n\ndef test_second():\n    second()\n",
    })
    target = commit({"service.py": "def work():\n    return 2\n\ndef first():\n    return work()\n\ndef second():\n    return work()\n"})
    return repository, base, target


def test_path_limit_keeps_every_affected_symbol_and_test(comparison, monkeypatch):
    repository, base, target = branching_comparison_with_tests(comparison)
    monkeypatch.setattr(git_analyzer, "TraversalBudget", lambda: TraversalBudget(max_paths=1))

    report = git_analyzer.analyze_change(repository, base, target)

    assert len(report["evidence_paths"]) == 1
    assert report["evidence_limit"] == {"resource": "connection paths", "limit": 1}
    assert set(report["affected_symbols"]) >= {"service.py::first", "service.py::second"}
    assert sorted(report["related_tests"]) == ["tests/test_service.py::test_first", "tests/test_service.py::test_second"]


def test_reports_under_the_limit_say_nothing_about_it(comparison, monkeypatch):
    repository, base, target = branching_comparison_with_tests(comparison)
    monkeypatch.setattr(git_analyzer, "TraversalBudget", lambda: TraversalBudget(max_paths=2))

    report = git_analyzer.analyze_change(repository, base, target)

    assert "evidence_limit" not in report
    assert len(report["evidence_paths"]) == 2


def test_api_returns_a_limited_report_and_releases_its_slot(comparison, monkeypatch):
    repository, base, target = branching_comparison(comparison)
    closed = []

    @contextmanager
    def loader(*args):
        try:
            yield repository
        finally:
            closed.append(True)

    monkeypatch.setattr(api, "open_repository", loader)
    monkeypatch.setattr(api, "analysis_slots", threading.BoundedSemaphore(1))
    monkeypatch.setattr(git_analyzer, "TraversalBudget", lambda: TraversalBudget(max_paths=1))
    client = TestClient(api.app)
    payload = {"repository": "https://github.com/owner/repo", "base_commit": base, "target_commit": target}
    response = client.post("/analyze", json=payload)
    assert response.status_code == 200
    assert response.json()["evidence_limit"] == {"resource": "connection paths", "limit": 1}
    assert len(response.json()["evidence_paths"]) == 1
    assert set(response.json()["affected_symbols"]) == {"service.py::first", "service.py::second"}
    assert closed == [True]
    monkeypatch.setattr(git_analyzer, "TraversalBudget", lambda: TraversalBudget(max_paths=2))
    response = client.post("/analyze", json=payload)
    assert response.status_code == 200
    assert "evidence_limit" not in response.json()
    assert len(response.json()["evidence_paths"]) == 2
    assert closed == [True, True]


def test_cli_reports_the_limit_and_keeps_json(comparison, monkeypatch, capsys):
    repository, base, target = branching_comparison(comparison)
    monkeypatch.setattr(git_analyzer, "TraversalBudget", lambda: TraversalBudget(max_paths=1))

    cli.main([str(repository), base, target, "--json"])
    assert '"evidence_limit"' in capsys.readouterr().out

    cli.main([str(repository), base, target])
    assert "ImpactLens stopped listing paths after reaching its limit of 1 connection paths." in capsys.readouterr().out


def test_changed_and_deleted_symbols_share_one_comparison_budget(comparison, monkeypatch):
    repository, commit = comparison
    base = commit({"service.py": "def old():\n    return 1\n\ndef new():\n    return 1\n\ndef old_caller():\n    return old()\n\ndef new_caller():\n    return new()\n"})
    target = commit({"service.py": "def new():\n    return 2\n\ndef old_caller():\n    return old()\n\ndef new_caller():\n    return new()\n"})
    monkeypatch.setattr(git_analyzer, "TraversalBudget", lambda: TraversalBudget(max_paths=1))
    limited = git_analyzer.analyze_change(repository, base, target)
    assert limited["evidence_limit"]["resource"] == "connection paths"
    assert len(limited["evidence_paths"]) == 1
    assert limited["affected_symbols"] == ["service.py::new_caller"]
    assert limited["historical_impact"]["affected_symbols"] == ["service.py::old_caller"]
    monkeypatch.setattr(git_analyzer, "TraversalBudget", lambda: TraversalBudget(max_paths=2))
    report = git_analyzer.analyze_change(repository, base, target)
    assert {path["source"] for path in report["evidence_paths"]} == {"base", "target"}


def test_overlapping_comparisons_have_independent_budgets(comparison, monkeypatch):
    repository, base, target = branching_comparison(comparison)
    monkeypatch.setattr(git_analyzer, "TraversalBudget", lambda: TraversalBudget(max_paths=2))
    with ThreadPoolExecutor(max_workers=2) as pool:
        reports = list(pool.map(lambda _: git_analyzer.analyze_change(repository, base, target), range(2)))
    assert reports[0] == reports[1]
    assert len(reports[0]["evidence_paths"]) == 2


def test_public_checkout_cleanup_preserves_the_limit_error(tmp_path, monkeypatch):
    def command(arguments):
        if "clone" in arguments:
            Path(arguments[-1]).mkdir()

    monkeypatch.setattr(repository_loader, "tempfile", SimpleNamespace(
        TemporaryDirectory=lambda **kwargs: TemporaryDirectory(dir=tmp_path, **kwargs),
    ))
    monkeypatch.setattr(repository_loader, "_run_command", command)
    monkeypatch.setattr(repository_loader, "_commit_exists", lambda *_: True)
    failure = AnalysisLimitExceeded("connection paths", 1)
    with pytest.raises(AnalysisLimitExceeded) as caught:
        with repository_loader.open_repository("https://github.com/owner/repo", "base", "target") as repository:
            checkout_root = repository.parent.resolve()
            assert checkout_root.is_relative_to(tmp_path.resolve())
            assert repository.is_dir()
            raise failure
    assert caught.value is failure
    assert not checkout_root.exists()
