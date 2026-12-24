import ast

from benchmarks.mutation.choose import candidates, mutate
from benchmarks.mutation.groundtruth import context_file
from benchmarks.mutation.score import rank_by_name, score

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
