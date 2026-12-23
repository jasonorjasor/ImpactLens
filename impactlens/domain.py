"""The words ImpactLens and its map share, and the rules that belong to them.

- Symbol: a function or class, named by its file and qualified name.
- Version: the code before the change ("base") or after it ("target"), with what the change touched there.
- Link: one connection from changed code to a test file, and the chain that shows it.
"""

from dataclasses import dataclass
from functools import cached_property
from typing import ClassVar

from .graph import build_import_graph, build_reverse_graph


def symbol_id(path, qualname):
    return f"{path}::{qualname}"


def split_symbol_id(identifier):
    """The file and the qualified name. A plain file path has no name."""
    path, _, qualname = identifier.partition("::")
    return path, qualname


@dataclass(frozen=True)
class Link:
    # Strongest first. Suggested tests and the map both follow this order.
    STRENGTH: ClassVar = ("edited", "call", "import")

    kind: str
    changed: str
    source: str
    chain: list[str]

    @property
    def distance(self):
        return len(self.chain) - 1

    @property
    def rank(self):
        return self.STRENGTH.index(self.kind), self.distance

    def as_dict(self):
        return {"kind": self.kind, "changed": self.changed, "distance": self.distance,
                "source": self.source, "chain": self.chain}


@dataclass
class Version:
    source: str
    report: dict
    changed_ids: list[str]
    changed_paths: set[str]

    @property
    def files(self):
        return self.report["files"]

    @cached_property
    def paths(self):
        return {file["path"] for file in self.files}

    @cached_property
    def tests(self):
        return {test["id"]: test for file in self.files for test in file["tests"]}

    @cached_property
    def test_files(self):
        return {test["path"] for test in self.tests.values()}

    @cached_property
    def callers(self):
        return build_reverse_graph([call for file in self.files for call in file["calls"]])

    @cached_property
    def imports(self):
        return build_import_graph(self.files)
