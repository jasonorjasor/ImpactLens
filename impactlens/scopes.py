"""Which names a Python scope binds, read from source without running it.

A scope is a module, a class body, or a function body. Walking a scope's
statements reports every name bound directly in that scope:

- function and class definitions (their bodies are separate scopes and are
  not entered; decorators, defaults, and base classes are not entered either);
- imports, with the dotted target they import;
- assignment, deletion, ``for``/``with``/walrus targets, ``except ... as``
  names, and ``match`` capture patterns.

Comprehension and lambda bodies are entered, so their variables count as
bindings of the enclosing scope. That over-reports a little, which only makes
callers more cautious. Attribute and subscript assignments (``x.a = 1``) do
not bind ``x``.
"""
import ast
from collections import Counter

UNRESOLVED = None


def resolve_import_module(imported_module, current_module, is_package=False):
    """Resolve a possibly relative module name (``..pkg.mod``) from the importing module."""
    if not imported_module.startswith("."):
        return imported_module

    level = len(imported_module) - len(imported_module.lstrip("."))
    remainder = imported_module[level:]
    current_parts = current_module.split(".") if current_module else []
    package_parts = current_parts if is_package else current_parts[:-1]
    if level > 1:
        package_parts = package_parts[: -(level - 1)]

    parts = package_parts + ([remainder] if remainder else [])
    return ".".join(part for part in parts if part)


def scope_bindings(statements, current_module=None, is_package=False):
    """Yield ``(name, target)`` for each binding made directly in a scope.

    ``target`` is the dotted name an import binds (``pkg.mod`` or ``pkg.mod.name``)
    and None for any other binding. Relative imports are left unresolved (None)
    when ``current_module`` is None. A wildcard import yields the name ``"*"``
    with the imported module as its target.
    """
    to_visit = list(reversed(statements))
    while to_visit:
        node = to_visit.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            yield node.name, UNRESOLVED
            continue
        if isinstance(node, ast.Import):
            for alias in node.names:
                name = alias.asname or alias.name.split(".")[0]
                yield name, alias.name if alias.asname else name
            continue
        if isinstance(node, ast.ImportFrom):
            resolved = UNRESOLVED
            if current_module is not None or not node.level:
                module = "." * node.level + (node.module or "")
                resolved = resolve_import_module(module, current_module, is_package)
            for alias in node.names:
                target = resolved
                if resolved is not None and alias.name != "*":
                    target = f"{resolved}.{alias.name}" if resolved else alias.name
                yield alias.asname or alias.name, target
            continue
        if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            yield node.id, UNRESOLVED
        elif isinstance(node, (ast.ExceptHandler, ast.MatchAs, ast.MatchStar)) and node.name:
            yield node.name, UNRESOLVED
        elif isinstance(node, ast.MatchMapping) and node.rest:
            yield node.rest, UNRESOLVED
        to_visit.extend(reversed(list(ast.iter_child_nodes(node))))


def binding_targets(statements, current_module=None, is_package=False):
    """Map each bound name to the set of its targets (import targets or None)."""
    targets = {}
    for name, target in scope_bindings(statements, current_module, is_package):
        targets.setdefault(name, set()).add(target)
    return targets


def binding_counts(statements):
    """Count how many times each name is bound in a scope."""
    return Counter(name for name, _ in scope_bindings(statements))


def function_locals(function):
    """Names local to a function: its parameters plus names bound in its body."""
    args = function.args
    parameters = [*args.posonlyargs, *args.args, *args.kwonlyargs, args.vararg, args.kwarg]
    return set(binding_counts(function.body)) | {arg.arg for arg in parameters if arg is not None}
