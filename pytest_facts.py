"""Decide which symbols are pytest tests and which functions are pytest fixtures."""

import ast
from pathlib import Path

from scopes import binding_counts, binding_targets, function_locals


def is_test_symbol(relative_path, symbol):
    path = Path(relative_path)
    is_test_file = (
        "tests" in path.parts
        or path.name.startswith("test_")
        or path.name.endswith("_test.py")
    )
    return is_test_file and (
        symbol["name"].startswith("test_")
        or (symbol["kind"] == "class" and symbol["name"].startswith("Test"))
    )


FIXTURE_MODULES = {"pytest", "pytest_asyncio"}


FIXTURE_DECORATORS = {f"{module}.fixture" for module in FIXTURE_MODULES}



def pytest_fixture_qualnames(tree):
    """Qualified names of functions whose decorator resolves to pytest's or pytest_asyncio's fixture.

    A decorator runs in the scope around its function. A module-level name counts only when every
    module-level binding of it imports the fixture (or its module); any binding in an enclosing
    function or class body hides it.
    """
    bindings = binding_targets(tree.body)

    def imports_only(name, targets):
        bound = bindings.get(name)
        return bool(bound) and bound <= targets

    def is_fixture(decorator, hidden):
        target = decorator.func if isinstance(decorator, ast.Call) else decorator
        if isinstance(target, ast.Name):
            return target.id not in hidden and imports_only(target.id, FIXTURE_DECORATORS)
        return (isinstance(target, ast.Attribute) and target.attr == "fixture"
                and isinstance(target.value, ast.Name) and target.value.id not in hidden
                and imports_only(target.value.id, FIXTURE_MODULES))

    fixtures = set()

    def visit(nodes, scope, hidden, function_hidden):
        # hidden: names bound in the scope where these nodes' decorators run.
        # function_hidden: the same, minus class bodies, which nested functions cannot see.
        for node in nodes:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                if any(is_fixture(decorator, hidden) for decorator in node.decorator_list):
                    fixtures.add(".".join([*scope, node.name]))
                inner = function_hidden | function_locals(node)
                visit(node.body, [*scope, node.name], inner, inner)
            elif isinstance(node, ast.ClassDef):
                visit(node.body, [*scope, node.name], hidden | set(binding_counts(node.body)), function_hidden)

    visit(tree.body, [], set(), set())
    return fixtures
