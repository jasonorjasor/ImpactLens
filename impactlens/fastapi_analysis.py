"""Static FastAPI declarations; analyzed applications are never imported."""

import ast
from collections import Counter

from .domain import split_symbol_id, symbol_id
from .request_budget import check_deadline
from .scopes import scope_bindings


CONSTRUCTORS = {"fastapi.FastAPI", "fastapi.APIRouter"}
ANNOTATED = {"typing.Annotated", "typing_extensions.Annotated"}
METHODS = {"delete", "get", "head", "options", "patch", "post", "put", "websocket"}


def _name(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        parent = _name(node.value)
        return f"{parent}.{node.attr}" if parent else None
    return None


def _keyword(call, name):
    return next((item.value for item in call.keywords if item.arg == name), None)


def _literal(node, default=""):
    if node is None:
        return default
    return node.value if isinstance(node, ast.Constant) and isinstance(node.value, str) else None


def _argument(call, name):
    """A call's single argument, given by position or by name."""
    if call.args:
        return call.args[0] if len(call.args) == 1 else None
    return _keyword(call, name)


def _has_unpacked_keywords(call):
    return any(item.arg is None for item in call.keywords)


def _is_prefix(text):
    return text.startswith("/") and not text.endswith("/")


def _bindings(tree, module):
    """Names bound exactly once at module level, mapped to the dotted name they import (None if not an import).

    A name bound more than once is left out: a reassigned import is not evidence of framework identity.
    """
    events = list(scope_bindings(tree.body, module))
    counts = Counter(name for name, _ in events)
    return {name: target for name, target in events if counts[name] == 1}


def _qualified_name(name, bindings):
    """The dotted name behind a local one, for example fastapi.APIRouter for APIRouter."""
    root, *rest = name.split(".")
    target = bindings.get(root)
    return ".".join([target, *rest]) if target else None


def _qualified(node, bindings):
    name = _name(node)
    return _qualified_name(name, bindings) if name else None


class _ModuleReader:
    """Collects the FastAPI declarations in one module."""

    def __init__(self, tree, module, path):
        self.tree = tree
        self.path = path
        self.bindings = _bindings(tree, module)
        self.facts = {
            "bindings": self.bindings, "objects": {}, "routes": [], "includes": [], "dependencies": [], "warnings": [],
            "function_names": {
                statement.name for statement in tree.body
                if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef)) and statement.name in self.bindings
            },
        }

    def read(self):
        for statement in self.tree.body:
            check_deadline()
            if (isinstance(statement, ast.Assign) and len(statement.targets) == 1
                    and isinstance(statement.targets[0], ast.Name) and self.calls(statement.value, CONSTRUCTORS)):
                self.read_object(statement)
        for statement in self.tree.body:
            check_deadline()
            if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef)):
                self.read_routes(statement)
                self.read_dependencies(statement)
            elif isinstance(statement, ast.Expr) and self.is_include(statement.value):
                self.read_include(statement.value)
        self.read_unsupported_forms()
        return self.facts

    def warn(self, node, message):
        item = {"path": self.path, "line": node.lineno, "message": message}
        if item not in self.facts["warnings"]:
            self.facts["warnings"].append(item)

    def calls(self, node, names):
        return isinstance(node, ast.Call) and _qualified(node.func, self.bindings) in names

    def is_include(self, node):
        return isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "include_router"

    def read_object(self, statement):
        name, call = statement.targets[0].id, statement.value
        if name not in self.bindings:
            self.warn(statement, "A reassigned FastAPI app or router was omitted from route registration analysis.")
            return
        kind = _qualified(call.func, self.bindings).rsplit(".", 1)[1]
        prefix = _literal(_keyword(call, "prefix")) if kind == "APIRouter" else ""
        if prefix is None or (prefix and not _is_prefix(prefix)) or _has_unpacked_keywords(call):
            self.warn(call, "A FastAPI router has a dynamic or unsupported prefix/configuration; its full routes are unknown.")
            prefix = None
        self.facts["objects"][name] = {"kind": kind, "prefix": prefix}
        if _keyword(call, "dependencies") is not None:
            self.warn(call, "App- and router-level FastAPI dependencies are not traced yet; parameter dependencies are supported.")

    def read_routes(self, function):
        for decorator in function.decorator_list:
            if not isinstance(decorator, ast.Call) or not isinstance(decorator.func, ast.Attribute):
                continue
            method = decorator.func.attr.lower()
            owner = _name(decorator.func.value)
            if method not in METHODS or not owner:
                continue
            route_path = _literal(decorator.args[0] if decorator.args else _keyword(decorator, "path"), default=None)
            self.facts["routes"].append({
                "qualname": function.name, "method": method.upper(), "path": route_path, "owner": owner, "node": decorator,
            })

    def read_dependencies(self, function):
        arguments = function.args
        for default in [*arguments.defaults, *arguments.kw_defaults]:
            self.read_dependency(default, function.name)
        for argument in [*arguments.posonlyargs, *arguments.args, *arguments.kwonlyargs]:
            annotation = argument.annotation
            if isinstance(annotation, ast.Subscript) and _qualified(annotation.value, self.bindings) in ANNOTATED:
                elements = annotation.slice.elts if isinstance(annotation.slice, ast.Tuple) else []
                for metadata in elements[1:]:
                    self.read_dependency(metadata, function.name)

    def read_dependency(self, node, caller):
        if not self.calls(node, {"fastapi.Depends"}):
            return
        callee = _name(_argument(node, "dependency"))
        if callee is None or _has_unpacked_keywords(node):
            self.warn(node, "A FastAPI dependency could not be resolved: use an explicit function name in Depends().")
            return
        self.facts["dependencies"].append({
            "caller": caller, "callee": callee, "line": node.lineno,
            "line_end": node.end_lineno, "column": node.col_offset,
            "expression": ast.unparse(node), "relationship": "fastapi_dependency",
        })

    def read_include(self, call):
        prefix = _literal(_keyword(call, "prefix"))
        if prefix and not _is_prefix(prefix):
            prefix = None
        self.facts["includes"].append({
            "owner": _name(call.func.value), "child": _name(_argument(call, "router")), "prefix": prefix, "node": call,
        })
        if _keyword(call, "dependencies") is not None:
            self.warn(call, "include_router dependencies are not traced yet; parameter dependencies are supported.")

    def read_unsupported_forms(self):
        """Flag recognizable declarations outside the forms read above."""
        handled = {(item["line"], item["column"]) for item in self.facts["dependencies"]}
        included = {id(item["node"]) for item in self.facts["includes"]}
        constructors = {id(statement.value) for statement in self.tree.body if isinstance(statement, ast.Assign)}
        for node in ast.walk(self.tree):
            if self.calls(node, {"fastapi.Depends"}) and (node.lineno, node.col_offset) not in handled:
                self.warn(node, "This Depends() declaration is outside the supported explicit top-level function parameter forms.")
            if self.calls(node, CONSTRUCTORS) and id(node) not in constructors:
                self.warn(node, "FastAPI app/router construction outside a simple module-level assignment is not supported.")
            if self.is_include(node) and id(node) not in included:
                child = node.args[0] if node.args else _keyword(node, "router")
                self.facts["includes"].append({
                    "owner": _name(node.func.value), "child": _name(child), "prefix": None, "node": node,
                })


def declarations(tree, module, path):
    return _ModuleReader(tree, module, path).read()


class _Application:
    """Joins the declarations of every module into full routes and resolved dependencies."""

    def __init__(self, files, facts_by_path):
        self.files = files
        self.facts = facts_by_path
        self.warnings = []
        self.paths_by_module = {}
        for file in files:
            self.paths_by_module.setdefault(file["module"], []).append(file["path"])

    def warn(self, path, line, message):
        item = {"path": path, "line": line, "message": message}
        if item not in self.warnings:
            self.warnings.append(item)

    def find_object(self, path, name):
        """The (path, name) where an app or router used in this file is defined."""
        if not name:
            return None
        facts = self.facts[path]
        if name in facts["objects"]:
            return path, name
        qualified = _qualified_name(name, facts["bindings"])
        if not qualified:
            return None
        module, _, attribute = qualified.rpartition(".")
        paths = self.paths_by_module.get(module, [])
        if len(paths) == 1 and attribute in self.facts[paths[0]]["objects"]:
            return paths[0], attribute
        return None

    def describe(self, reference):
        path, name = reference
        return self.facts[path]["objects"][name]

    def read_mounts(self):
        """Where each router is included, as {router: [(prefix, path, line)]}, and routers whose address is unknown."""
        mounts = {}
        blocked = set()
        for path, facts in self.facts.items():
            check_deadline()
            self.warnings.extend(facts["warnings"])
            for include in facts["includes"]:
                parent = self.find_object(path, include["owner"])
                child = self.find_object(path, include["child"])
                line = include["node"].lineno
                if parent is None:
                    continue
                if child is None:
                    self.warn(path, line, "An included router could not be resolved; registered route coverage may be incomplete.")
                elif self.describe(parent)["kind"] != "FastAPI":
                    blocked.add(child)
                    self.warn(path, line, "Nested router registration is not supported yet; these full routes are unknown.")
                elif (self.describe(child)["kind"] != "APIRouter" or include["prefix"] is None
                        or _has_unpacked_keywords(include["node"])):
                    blocked.add(child)
                    self.warn(path, line, "A router registration has unsupported configuration; these full routes are unknown.")
                else:
                    mounts.setdefault(child, []).append((include["prefix"], path, line))
        return mounts, blocked

    def registrations(self, path, route, owner, mounts, blocked):
        """The (prefix, registration) pairs under which a route is reachable."""
        if self.describe(owner)["kind"] == "FastAPI":
            return [("", "registered")]
        if not mounts.get(owner):
            return [] if owner in blocked else [("", "declared")]
        line = route["node"].lineno
        result = []
        for prefix, mount_path, mount_line in mounts[owner]:
            if path == mount_path and line > mount_line:
                self.warn(path, line, "A route declared after include_router was omitted from that registration.")
            else:
                result.append((prefix, "registered"))
        return result

    def file_routes(self, path, mounts, blocked):
        routes = []
        for route in self.facts[path]["routes"]:
            check_deadline()
            owner = self.find_object(path, route["owner"])
            if owner is None:
                continue
            line = route["node"].lineno
            if _keyword(route["node"], "dependencies") is not None:
                self.warn(path, line, "Decorator-level FastAPI dependencies are not traced yet; parameter dependencies are supported.")
            own_prefix = self.describe(owner)["prefix"]
            if route["path"] is None or own_prefix is None:
                self.warn(path, line, "A FastAPI route path or prefix is not a literal string; its full address was omitted.")
                continue
            for prefix, registration in self.registrations(path, route, owner, mounts, blocked):
                item = {
                    "id": symbol_id(path, route["qualname"]), "qualname": route["qualname"], "method": route["method"],
                    "path": prefix + own_prefix + route["path"], "registration": registration,
                }
                if item not in routes:
                    routes.append(item)
        return routes

    def check_dependencies(self, file):
        """Keep a dependency link only when both names are bound once, so the link cannot be a guess."""
        path = file["path"]
        for call in file["calls"]:
            if call.get("relationship") != "fastapi_dependency":
                continue
            if call["callee_id"]:
                target_path, target_name = split_symbol_id(call["callee_id"])
                root = call["callee"].split(".")[0]
                if root not in self.facts[path]["bindings"] or target_name not in self.facts[target_path]["function_names"]:
                    call["callee_id"] = None
                    call["resolution"] = "unresolved"
            if call["callee_id"] is None:
                self.warn(path, call["line"], f"FastAPI dependency {call['callee']} could not be matched to a unique Python function.")


def apply_fastapi(files, facts_by_path):
    application = _Application(files, facts_by_path)
    mounts, blocked = application.read_mounts()
    for file in files:
        file["routes"] = application.file_routes(file["path"], mounts, blocked)
        application.check_dependencies(file)
    return application.warnings
