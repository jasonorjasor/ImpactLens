import ast

from benchmarks.mutation.choose import candidates, mutate
from benchmarks.mutation.groundtruth import context_file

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
