from impactlens.github_summary import format_markdown, main


def _commit_service_change(comparison):
    repository, commit = comparison
    base = commit({
        "service.py": "def calculate():\n    return 1\n",
        "caller.py": "from service import calculate\n\ndef run():\n    return calculate()\n",
        "tests/test_run.py": "from caller import run\n\ndef test_run():\n    assert run() == 1\n",
    })
    head = commit({"service.py": "def calculate():\n    return 2\n"})
    return repository, base, head


def test_summary_lists_changed_function_callers_and_test_files(comparison, capsys):
    repository, base, head = _commit_service_change(comparison)

    assert main([str(repository), base, head]) == 0
    summary = capsys.readouterr().out

    assert f"Compared `{base[:7]}` (merge base) to `{head[:7]}` (pull request head)." in summary
    assert "**1 changed function · 1 unchanged caller · 1 suggested test file (1 edited or reached through calls)**" in summary
    assert "- `service.py::calculate`" in summary
    assert "Ranked: edited tests first" in summary
    assert "- `tests/test_run.py`: reaches the change in 2 call steps: `test_run`" in summary
    assert "- `calculate` ← `run` ← `test_run`" in summary
    assert "does not run tests" in summary and "<details>" not in summary


def test_summary_reports_analysis_failures_without_a_traceback(comparison, capsys):
    repository, base, head = _commit_service_change(comparison)

    assert main([str(repository), base, head, "--import-root", "missing"]) == 1
    assert "ImpactLens could not analyze this change: Import root 'missing' was not found" in capsys.readouterr().out


def test_summary_groups_repeated_warnings_and_limits_long_sections():
    report = {
        "base_commit": "a" * 40, "target_commit": "b" * 40,
        "changed_symbols": [{"id": f"m.py::f{index}"} for index in range(12)],
        "related_tests": [], "affected_symbols": [], "evidence_paths": [], "affected_routes": [],
        "analysis_errors": [{"path": "bad.py", "error": "invalid syntax"}],
        "analysis_warnings": [{"path": f"app{index}.py", "message": "Router not resolved."} for index in range(3)],
    }

    summary = format_markdown(report, limit=10)

    assert "- … and 2 more" in summary
    assert "<summary>4 analysis warnings</summary>" in summary
    assert "- Router not resolved. (3 files, e.g. `app0.py`)" in summary
    assert "- invalid syntax (1 file, e.g. `bad.py`)" in summary


def test_summary_shows_tests_that_depended_on_deleted_code(comparison, capsys):
    repository, commit = comparison
    base = commit({
        "service.py": "def calculate():\n    return 1\n",
        "tests/test_service.py": "from service import calculate\n\ndef test_calculate():\n    assert calculate() == 1\n",
    })
    head = commit({"service.py": "VALUE = 1\n"})

    assert main([str(repository), base, head]) == 0
    summary = capsys.readouterr().out

    assert "- `tests/test_service.py`: imports the changed code directly" in summary
    assert "### Before this change" in summary
    assert "### Former related test files (1)\n- `tests/test_service.py`" in summary
    assert "- `calculate` ← `test_calculate`" in summary


def test_summary_says_when_paths_were_limited():
    report = {
        "base_commit": "a" * 40, "target_commit": "b" * 40, "evidence_limit": {"resource": "connection paths", "limit": 2000},
        "changed_symbols": [{"id": "m.py::f"}], "related_tests": [], "affected_symbols": [], "evidence_paths": [],
        "affected_routes": [], "analysis_errors": [], "analysis_warnings": [],
    }

    summary = format_markdown(report)

    assert "> ImpactLens stopped listing impact paths after reaching its limit of 2000 connection paths" in summary
