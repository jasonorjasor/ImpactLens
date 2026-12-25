import ast
import json
import subprocess

from benchmarks.mutation.choose import candidates, mutate
from benchmarks.mutation.groundtruth import context_file
from benchmarks.mutation.score import VIEWS, load_cases, rank_by_name, score, suggest_for_project

SOURCE = '''from typing import overload


class Client:
    def get(self, token):
        """Docstring."""
        if token:
            return token
        return None

    @overload
    def fetch(self, value: int) -> int: ...

    def fetch(self, value):
        return value


def stub():
    raise NotImplementedError
'''


def test_candidates_skip_stubs_and_overloads(tmp_path):
    (tmp_path / "pkg").mkdir()
    (tmp_path / "pkg" / "client.py").write_text(SOURCE, encoding="utf-8")

    found = candidates(tmp_path, "pkg")

    assert [(item["qualname"], item["line"]) for item in found] == [("Client.get", 5), ("Client.fetch", 14)]


def test_mutations_target_the_chosen_definition_and_parse():
    raised, kind = mutate(SOURCE, 14, "raise_at_entry")
    negated, negated_kind = mutate(SOURCE, 5, "negate_first_if")
    fallback, fallback_kind = mutate(SOURCE, 14, "negate_first_if")

    assert kind == "raise_at_entry" and negated_kind == "negate_first_if" and fallback_kind == "return_at_entry"
    assert '    def fetch(self, value):\n        raise RuntimeError("ImpactLens mutation")\n' in raised
    assert "def fetch(self, value: int) -> int: ...\n" in raised
    assert "        if not (token):\n" in negated
    assert "    def fetch(self, value):\n        return\n        return value\n" in fallback
    for source in (raised, negated, fallback):
        ast.parse(source)


def test_coverage_contexts_map_to_test_files():
    modules = {"tests.test_client": "tests/test_client.py"}

    assert context_file("tests/test_client.py::TestClient::test_get|run", modules) == "tests/test_client.py"
    assert context_file("tests.test_client.TestClient.test_get", modules) == "tests/test_client.py"
    assert context_file("helpers.setup", modules) is None


def test_file_name_baseline_ranks_the_same_name_then_similar_names():
    tests = ["tests/test_app.py", "tests/test_host.py", "tests/test_trusted_host.py", "tests/test_trusted_host_errors.py"]

    assert rank_by_name("pkg/trustedhost.py", tests) == [
        "tests/test_trusted_host.py", "tests/test_host.py", "tests/test_trusted_host_errors.py", "tests/test_app.py"]


def test_score_counts_the_first_pick_and_every_failing_file():
    def row(suggested, failing, suite_broken=False):
        return {"P": suggested, "F": set(failing), "C": set(), "suite_broken": suite_broken}

    result = score([
        row(["a", "b"], ["a", "b"]),
        row(["x", "a", "y", "z", "w", "b"], ["a", "b"]),
        row(["x"], []),
        row(["a"], ["a"], suite_broken=True),
    ])

    assert result["mutations_where_the_first_suggestion_fails"] == {"hit": 1, "total": 2, "rate": 0.5}
    assert result["mutations_with_a_failing_file_in_top_5"] == {"hit": 2, "total": 2, "rate": 1.0}
    assert result["mutations_with_every_failing_file_in_top_5"] == {"hit": 1, "total": 2, "rate": 0.5}


def test_only_faults_with_a_recorded_answer_are_scored(tmp_path):
    def save(name, value):
        (tmp_path / name).write_text(json.dumps(value), encoding="utf-8")

    save("manifest.json", {"mutations": [
        {"id": "app-01", "project": "app", "path": "app.py", "patch": "..."},
        {"id": "app-02", "project": "app", "path": "app.py", "patch": "a spare that was never run"},
    ]})
    save("groundtruth.json", {
        "projects": {"app": {"test_files": ["test_app.py", "test_other.py"]}},
        "mutations": [{"id": "app-01", "failing_files": ["test_app.py"], "suite_broken": False}],
    })

    assert load_cases(tmp_path) == [{
        "id": "app-01", "project": "app", "path": "app.py", "patch": "...",
        "failing_files": ["test_app.py"], "suite_broken": False, "test_files": ["test_app.py", "test_other.py"],
    }]


def test_the_main_score_keeps_a_suggested_file_that_never_ran():
    ranked = [("test_web.py", "call", 1), ("test_app.py", "call", 2), ("test_other.py", "import", 1)]

    def files(view):
        return VIEWS[view](ranked, "app.py", ["test_other.py", "test_app.py"])

    assert files("all") == ["test_web.py", "test_app.py", "test_other.py"]
    assert files("all, only files that ran") == ["test_app.py", "test_other.py"]


def test_a_set_without_coverage_gets_no_coverage_scores():
    result = score([{"P": ["a"], "F": {"a"}, "suite_broken": False}])

    assert not [name for name in result if name.startswith("coverage")]
    assert result["mutations_with_every_failing_file_in_top_5"] == {"hit": 1, "total": 1, "rate": 1.0}


def test_a_fault_next_to_a_box_character_is_applied_and_scored(comparison):
    repository, commit = comparison
    pinned = commit({
        "app.py": 'BAR = "\u2502"\n\n\ndef size():\n    return 1\n',
        "test_app.py": "from app import size\n\n\ndef test_size():\n    assert size() == 1\n",
    })
    (repository / "app.py").write_bytes('BAR = "\u2502"\n\n\ndef size():\n    return 2\n'.encode())
    patch = subprocess.run(["git", "-C", str(repository), "diff"], capture_output=True, check=True).stdout.decode()
    subprocess.run(["git", "-C", str(repository), "checkout", "-q", "app.py"], check=True)

    ranked = suggest_for_project(repository, {"id": "app", "commit": pinned}, [{"id": "app-01", "patch": patch}])

    assert ranked == {"app-01": [("test_app.py", "call", 1)]}
