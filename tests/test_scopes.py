import ast

from impactlens.scopes import binding_counts, binding_targets, function_locals, resolve_import_module

SOURCE = """
import pkg.mod
import pkg.mod as alias
from pkg import name as renamed
from . import sibling
from .other import *
x = 1
obj.attr = 2
items[0] = 3
for loop_var in range(3):
    pass
with open("f") as handle:
    pass
try:
    pass
except ValueError as error:
    pass
match value:
    case {"a": 1, **rest}:
        pass
    case [first, *others]:
        pass
squares = [square for square in range(3)]

def function(parameter):
    inner = 1

class Klass:
    attribute = 1
"""


def test_scope_bindings_cover_each_binding_form():
    targets = binding_targets(ast.parse(SOURCE).body, "pkg.current")

    assert targets["pkg"] == {"pkg"}
    assert targets["alias"] == {"pkg.mod"}
    assert targets["renamed"] == {"pkg.name"}
    assert targets["sibling"] == {"pkg.sibling"}
    assert targets["*"] == {"pkg.other"}
    for name in ("x", "loop_var", "handle", "error", "rest", "first", "others", "squares", "square",
                 "function", "Klass"):
        assert targets[name] == {None}, name
    for name in ("obj", "items", "parameter", "inner", "attribute"):
        assert name not in targets, name


def test_relative_imports_stay_unresolved_without_a_module():
    targets = binding_targets(ast.parse("from .helpers import fixture\n").body)

    assert targets == {"fixture": {None}}


def test_counts_and_function_locals():
    tree = ast.parse("x = 1\nx = 2\ndef f(a, *b, c, **d):\n    e = 1\n    def g():\n        h = 1\n")
    function = tree.body[2]

    assert binding_counts(tree.body)["x"] == 2
    assert function_locals(function) == {"a", "b", "c", "d", "e", "g"}


def test_resolve_import_module_from_modules_and_packages():
    assert resolve_import_module(".sibling", "pkg.mod") == "pkg.sibling"
    assert resolve_import_module(".sibling", "pkg", is_package=True) == "pkg.sibling"
    assert resolve_import_module("..up", "pkg.sub.mod") == "pkg.up"
    assert resolve_import_module("absolute.name", "pkg.mod") == "absolute.name"
