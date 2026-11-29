"""Reusable static-analysis functions for the ImpactLens lessons."""

import ast
import io
import tokenize
from collections import Counter
from pathlib import Path, PurePosixPath

from fastapi_analysis import apply_fastapi, declarations
from request_budget import TraversalBudget, check_deadline


EXCLUDED_DIRS = {".git", ".venv", "venv", "__pycache__"}


class SymbolVisitor(ast.NodeVisitor):
    def __init__(self):
        self.scope = []
        self.symbols = []

    def _visit_symbol(self, node, kind):
        qualname = ".".join(self.scope + [node.name])
        self.symbols.append(
            {
                "kind": kind,
                "name": node.name,
                "qualname": qualname,
                "line_start": node.lineno,
                "line_end": node.end_lineno,
            }
        )
        self.scope.append(node.name)
        self.generic_visit(node)
        self.scope.pop()

    def visit_ClassDef(self, node):
        self._visit_symbol(node, "class")

    def visit_FunctionDef(self, node):
        self._visit_symbol(node, "function")

    def visit_AsyncFunctionDef(self, node):
        self._visit_symbol(node, "async_function")


def _syntax_tree(source):
    return source if isinstance(source, ast.AST) else ast.parse(source)


def extract_symbols(source):
    tree = _syntax_tree(source)
    visitor = SymbolVisitor()
    visitor.visit(tree)
    return visitor.symbols


def decode_python_source(source):
    if isinstance(source, str):
        return source
    encoding, _ = tokenize.detect_encoding(io.BytesIO(source).readline)
    return source.decode(encoding)


def extract_functions(source):
    
    symbols = extract_symbols(source)

    return [symbol for symbol in symbols if symbol["kind"] in {"function", "async_function"}]


class CallVisitor(ast.NodeVisitor):

    def __init__(self):
        self.current_function = None
        self.scope = []
        self.class_scope = []
        self.calls = []
        self.typed_parameters = {}
        self.body_start = (0, 0)

    def _visit_function(self, node):
        previous_function = self.current_function
        previous_parameters, previous_start = self.typed_parameters, self.body_start
        self.typed_parameters = _typed_parameters(node) if not self.scope else {}
        self.body_start = (node.body[0].lineno, node.body[0].col_offset)
        self.scope.append(node.name)
        self.current_function = ".".join(self.scope)

        self.generic_visit(node)

        self.scope.pop()
        self.current_function = previous_function
        self.typed_parameters, self.body_start = previous_parameters, previous_start

    def visit_Lambda(self, node):
        previous_parameters = self.typed_parameters
        self.typed_parameters = {}
        self.generic_visit(node)
        self.typed_parameters = previous_parameters

    def visit_ClassDef(self, node):
        self.scope.append(node.name)
        self.class_scope.append(".".join(self.scope))
        self.generic_visit(node)
        self.class_scope.pop()
        self.scope.pop()

    def visit_FunctionDef(self, node):
        self._visit_function(node)

    def visit_AsyncFunctionDef(self, node):
        self._visit_function(node)

    def visit_Call(self, node):
        if isinstance(node.func, (ast.Name, ast.Attribute)):
            expression = ast.unparse(node.func)
            callee = expression
            if (
                isinstance(node.func, ast.Attribute)
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id in {"self", "cls"}
                and self.class_scope
            ):
                callee = f"{self.class_scope[-1]}.{node.func.attr}"

            call = {
                "caller": self.current_function,
                "callee": callee,
                "line": node.lineno,
                "line_end": node.end_lineno,
                "column": node.col_offset,
                "expression": expression,
            }
            if (self.typed_parameters and not self.class_scope
                    and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name)
                    and (node.lineno, node.col_offset) >= self.body_start):
                receiver = node.func.value.id
                if receiver in self.typed_parameters:
                    call["receiver_annotation"] = self.typed_parameters[receiver]
            self.calls.append(call)

        self.generic_visit(node)


def extract_calls(source):
    tree = _syntax_tree(source)
    visitor = CallVisitor()
    visitor.visit(tree)
    return visitor.calls


def extract_imports(source):
    tree = _syntax_tree(source)
    imports = []

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imports.append(
                    {
                        "local_name": alias.asname or alias.name.split(".")[0],
                        "module": alias.name,
                        "name": None,
                    }
                )
        elif isinstance(node, ast.ImportFrom):
            module = "." * node.level + (node.module or "")
            for alias in node.names:
                if alias.name != "*":
                    imports.append(
                        {
                            "local_name": alias.asname or alias.name,
                            "module": module,
                            "name": alias.name,
                        }
                    )

    return imports


FASTAPI_METHODS = {"delete", "get", "head", "options", "patch", "post", "put", "websocket"}


class RouteVisitor(ast.NodeVisitor):
    def __init__(self):
        self.scope = []
        self.routes = []

    def visit_ClassDef(self, node):
        self.scope.append(node.name)
        self.generic_visit(node)
        self.scope.pop()

    def _visit_function(self, node):
        qualname = ".".join(self.scope + [node.name])
        for decorator in node.decorator_list:
            if not isinstance(decorator, ast.Call):
                continue
            if not isinstance(decorator.func, ast.Attribute):
                continue
            method = decorator.func.attr.lower()
            if method not in FASTAPI_METHODS:
                continue
            if not decorator.args or not isinstance(decorator.args[0], ast.Constant):
                continue
            if not isinstance(decorator.args[0].value, str):
                continue
            self.routes.append(
                {
                    "qualname": qualname,
                    "method": method.upper(),
                    "path": decorator.args[0].value,
                }
            )

        self.scope.append(node.name)
        self.generic_visit(node)
        self.scope.pop()

    def visit_FunctionDef(self, node):
        self._visit_function(node)

    def visit_AsyncFunctionDef(self, node):
        self._visit_function(node)


def extract_routes(source):
    tree = _syntax_tree(source)
    visitor = RouteVisitor()
    visitor.visit(tree)
    return visitor.routes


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


def _local_names(function):
    args = function.args
    parameters = [*args.posonlyargs, *args.args, *args.kwonlyargs, args.vararg, args.kwarg]
    return set(_scope_writes(function.body)) | {arg.arg for arg in parameters if arg is not None}


def pytest_fixture_qualnames(tree):
    """Qualified names of functions whose decorator resolves to pytest's or pytest_asyncio's fixture.

    A decorator runs in the scope around its function. A module-level name counts only when every
    module-level binding of it imports the fixture (or its module); any binding in an enclosing
    function or class body hides it.
    """
    bindings = module_level_bindings(tree, "", False)
    # A relative import (`from .pytest import fixture`) names project code, never the pytest package.
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.level:
            for alias in node.names:
                bindings.setdefault(alias.asname or alias.name, set()).add(None)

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
                inner = function_hidden | _local_names(node)
                visit(node.body, [*scope, node.name], inner, inner)
            elif isinstance(node, ast.ClassDef):
                visit(node.body, [*scope, node.name], hidden | set(_scope_writes(node.body)), function_hidden)

    visit(tree.body, [], set(), set())
    return fixtures


def build_reverse_graph(calls):
    reverse_graph = {}

    for call in calls:
        check_deadline()
        caller = call.get("caller_id", call.get("caller"))
        if "callee_id" in call:
            callee = call["callee_id"]
        else:
            callee = call.get("callee")

        if caller is not None and callee is not None:
            reverse_graph.setdefault(callee, []).append(caller)

    for callee, callers in reverse_graph.items():
        check_deadline()
        reverse_graph[callee] = list(dict.fromkeys(callers))
    return reverse_graph


def find_affected_functions(changed_function, graph):
    affected = []
    to_visit = [changed_function]
    visited = {changed_function}

    while to_visit:
        check_deadline()
        current = to_visit.pop()

        for caller in graph.get(current, []):
            if caller not in visited:
                visited.add(caller)
                affected.append(caller)
                to_visit.append(caller)

    return affected


def find_impact_paths(changed_function, graph, budget=None):
    check_deadline()
    budget = budget if budget is not None else TraversalBudget()
    budget.consume_step()
    callers = graph.get(changed_function, ())
    if not callers:
        return [[changed_function]]

    paths = []
    current_path = [changed_function]
    members = {changed_function}
    stack = [iter(callers)]
    while stack:
        check_deadline()
        try:
            caller = next(stack[-1])
        except StopIteration:
            stack.pop()
            members.remove(current_path.pop())
            continue

        budget.consume_step()
        length = len(current_path) + 1
        budget.check_depth(length)
        callers = graph.get(caller, ())
        if caller in members or not callers:
            budget.record_path(length)
            endpoint = f"{caller} (cycle)" if caller in members else caller
            paths.append(current_path + [endpoint])
        else:
            current_path.append(caller)
            members.add(caller)
            stack.append(iter(callers))
    return paths


def find_python_files(root):
    root = Path(root).resolve()

    for path in sorted(root.rglob("*.py")):
        if not any(part in EXCLUDED_DIRS for part in path.parts):
            yield path


def module_name(relative_path):
    name = relative_path[:-3].replace("/", ".")
    if name == "__init__":
        return ""
    return name[:-9] if name.endswith(".__init__") else name


class ImportRootError(ValueError):
    pass


def normalize_import_root(import_root):
    if import_root is None:
        return None
    path = PurePosixPath(import_root.replace("\\", "/"))
    if (not import_root.strip() or path.is_absolute() or ".." in path.parts
            or ":" in import_root or not import_root.isprintable()):
        raise ImportRootError("The import root must be a repository-relative folder such as backend or src.")
    return path.as_posix() if path.parts else None


def _module_names(source_by_path, import_root):
    names = {}
    if import_root is None:
        return names

    prefix = import_root + "/"
    by_module = {}
    by_package = {}
    for path in source_by_path:
        check_deadline()
        inside_root = path.startswith(prefix)
        name = module_name(path[len(prefix):] if inside_root else path)
        names[path] = name
        previous = by_module.get(name)
        if name and previous is not None and (inside_root or previous.startswith(prefix)):
            raise ImportRootError(f"Import root {import_root!r} makes {name!r} ambiguous: {previous} and {path}.")
        by_module[name] = path

        # Two roots cannot safely share a top-level package without modeling Python's search order.
        package = name.partition(".")[0]
        previous = by_package.setdefault(package, path)
        if package and inside_root != previous.startswith(prefix):
            raise ImportRootError(f"Import root {import_root!r} makes {package!r} ambiguous: {previous} and {path}.")
    return names


def resolve_import_module(imported_module, current_module, is_package=False):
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


def module_level_bindings(tree, current_module, is_package):
    """Map each module-level name to what it is bound to: an imported module path or None.

    The key "*" records a wildcard import, which may bind any name.
    """
    bindings = {}
    to_visit = list(tree.body)
    while to_visit:
        node = to_visit.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            bindings.setdefault(node.name, set()).add(None)
            continue
        if isinstance(node, ast.Import):
            for alias in node.names:
                name = alias.asname or alias.name.split(".")[0]
                bindings.setdefault(name, set()).add(alias.name if alias.asname else name)
            continue
        if isinstance(node, ast.ImportFrom):
            module = "." * node.level + (node.module or "")
            resolved = resolve_import_module(module, current_module, is_package)
            for alias in node.names:
                if alias.name == "*":
                    bindings.setdefault("*", set()).add(resolved)
                    continue
                target = ".".join(part for part in (resolved, alias.name) if part)
                bindings.setdefault(alias.asname or alias.name, set()).add(target)
            continue
        if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            bindings.setdefault(node.id, set()).add(None)
        to_visit.extend(ast.iter_child_nodes(node))
    return bindings


def _imported_submodule(binding, files_by_module):
    module = ".".join(part for part in (binding["resolved_module"], binding["name"]) if part)
    package = files_by_module.get(binding["resolved_module"])
    if package is None:
        return module
    if not package["is_package"]:
        return None
    if "*" in package["module_bindings"]:
        return None
    package_binding = package["module_bindings"].get(binding["name"])
    # A package-level binding wins unless every binding re-exports this same submodule.
    if package_binding is None or package_binding == {module}:
        return module
    return None


def _scope_writes(statements):
    writes = Counter()
    nodes = list(statements)
    while nodes:
        node = nodes.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            writes[node.name] += 1
            continue
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            writes.update(alias.asname or alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            writes[node.id] += 1
        elif (isinstance(node, ast.Attribute) and isinstance(node.ctx, (ast.Store, ast.Del))
                and isinstance(node.value, ast.Name)):
            writes[node.value.id] += 1
        elif isinstance(node, (ast.ExceptHandler, ast.MatchAs, ast.MatchStar)) and node.name:
            writes[node.name] += 1
        elif isinstance(node, ast.MatchMapping) and node.rest:
            writes[node.rest] += 1
        nodes.extend(ast.iter_child_nodes(node))
    return writes


def _typed_parameters(function):
    if getattr(function, "type_params", ()):
        return {}
    args = function.args
    names = {
        arg.arg: arg.annotation.id
        for arg in [*args.posonlyargs, *args.args, *args.kwonlyargs]
        if isinstance(arg.annotation, ast.Name)
    }
    if not names:
        return {}
    writes = _scope_writes(function.body)
    return {name: None if writes[name] else annotation for name, annotation in names.items()}


def _typed_class_facts(tree, module, is_package):
    annotations = {}
    methods = {}
    writes = _scope_writes(tree.body)
    if writes["*"]:
        return annotations, methods
    for statement in tree.body:
        if isinstance(statement, ast.ClassDef) and not statement.decorator_list and writes[statement.name] == 1:
            annotations[statement.name] = (module, statement.name)
            class_writes = _scope_writes(statement.body)
            methods[statement.name] = {
                member.name for member in statement.body
                if isinstance(member, (ast.FunctionDef, ast.AsyncFunctionDef)) and class_writes[member.name] == 1
                and all(isinstance(decorator, ast.Name) and decorator.id in {"staticmethod", "classmethod"}
                        and not writes[decorator.id] and not class_writes[decorator.id]
                        for decorator in member.decorator_list)
            }
        elif isinstance(statement, ast.ImportFrom):
            for binding in extract_imports(statement):
                if writes[binding["local_name"]] == 1:
                    target_module = resolve_import_module(binding["module"], module, is_package)
                    annotations[binding["local_name"]] = (target_module, binding["name"])
    return annotations, methods


def _resolve_typed_call(call, file, modules):
    call["callee_id"] = None
    call["resolution"] = "unresolved"
    binding = file["type_names"].get(call["receiver_annotation"])
    if binding is None:
        return
    module, class_name = binding
    target = modules.get(module)
    if target and target["is_package"] and class_name not in target["class_methods"]:
        reexport = target["type_names"].get(class_name)
        if reexport is not None:
            module, class_name = reexport
            target = modules.get(module)
    method = call["callee"].split(".")[-1]
    if target and method in target["class_methods"].get(class_name, ()):
        call["callee_id"] = f"{target['path']}::{class_name}.{method}"
        call["resolution"] = "local" if target is file else "import"


def _resolve_files(files, module_counts):
    files_by_module = {file["module"]: file for file in files}
    typed_modules = {module: file for module, file in files_by_module.items() if module_counts[module] == 1}
    functions_by_file_and_qualname = {}
    for file in files:
        check_deadline()
        for function in file["functions"]:
            key = (function["path"], function["qualname"])
            functions_by_file_and_qualname.setdefault(key, []).append(function["id"])

    functions_by_module_and_name = {}
    for file in files:
        check_deadline()
        for function in file["functions"]:
            if function["name"] != function["qualname"]:
                continue
            key = (file["module"], function["name"])
            functions_by_module_and_name.setdefault(key, []).append(function["id"])

    for file in files:
        check_deadline()
        imports_by_local_name = {
            item["local_name"]: item for item in file["imports"]
        }

        for call in file["calls"]:
            if "receiver_annotation" in call:
                _resolve_typed_call(call, file, typed_modules)
                continue
            local_ids = functions_by_file_and_qualname.get(
                (call["path"], call["callee"])
            )

            if local_ids and len(local_ids) == 1:
                call["callee_id"] = local_ids[0]
                call["resolution"] = "local"
            elif local_ids:
                call["callee_id"] = None
                call["resolution"] = "ambiguous"
            else:
                parts = call["callee"].split(".")
                binding = imports_by_local_name.get(parts[0])
                target_module = None
                target_name = None

                if len(parts) == 1 and binding and binding["name"]:
                    target_module = binding["resolved_module"]
                    target_name = binding["name"]
                elif len(parts) == 2 and binding and binding["name"] is None:
                    target_module = binding["resolved_module"]
                    target_name = parts[1]
                elif len(parts) == 2 and binding:
                    target_module = _imported_submodule(binding, files_by_module)
                    target_name = parts[1]

                candidates = functions_by_module_and_name.get(
                    (target_module, target_name), []
                )
                if len(candidates) == 1:
                    call["callee_id"] = candidates[0]
                    call["resolution"] = "import"
                else:
                    call["callee_id"] = None
                    call["resolution"] = "ambiguous" if candidates else "unresolved"

    return files


def analyze_sources(source_by_path, *, import_root=None):
    files = []
    errors = []
    framework_facts = {}
    module_names = _module_names(source_by_path, normalize_import_root(import_root))
    module_counts = Counter()

    for relative_path in sorted(source_by_path):
        check_deadline()
        module = module_names[relative_path] if module_names else module_name(relative_path)
        module_counts[module] += 1
        is_package = relative_path == "__init__.py" or relative_path.endswith("/__init__.py")
        try:
            source = decode_python_source(source_by_path[relative_path])
            tree = ast.parse(source)
            symbols = extract_symbols(tree)
            functions = [
                symbol
                for symbol in symbols
                if symbol["kind"] in {"function", "async_function"}
            ]
            calls = extract_calls(tree)
            imports = extract_imports(tree)
            type_names, class_methods = _typed_class_facts(tree, module, is_package)
            framework_module = f"{module}.__init__" if is_package and module else module
            facts = declarations(tree, framework_module, relative_path)
            framework_facts[relative_path] = facts
            calls.extend(facts["dependencies"])
            routes = []
        except (SyntaxError, UnicodeDecodeError) as error:
            errors.append({"path": relative_path, "error": str(error)})
            continue

        for symbol in symbols:
            symbol["path"] = relative_path
            symbol["id"] = f"{relative_path}::{symbol['qualname']}"
        source_lines = source.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        for call in calls:
            call["path"] = relative_path
            line = source_lines[call["line"] - 1].strip()
            call["code"] = line[:240]
            call["code_truncated"] = len(line) > 240
            call["caller_id"] = (
                f"{relative_path}::{call['caller']}"
                if call["caller"] is not None
                else None
            )
        for item in imports:
            item["resolved_module"] = resolve_import_module(
                item["module"], module, is_package
            )
        for route in routes:
            route["id"] = f"{relative_path}::{route['qualname']}"

        fixtures = pytest_fixture_qualnames(tree)
        tests = [
            {
                "id": f"{relative_path}::{symbol['qualname']}",
                "path": relative_path,
                "qualname": symbol["qualname"],
            }
            for symbol in symbols
            if is_test_symbol(relative_path, symbol) and symbol["qualname"] not in fixtures
        ]

        files.append(
            {
                "path": relative_path,
                "module": module,
                "is_package": is_package,
                "module_bindings": module_level_bindings(tree, module, is_package),
                "type_names": type_names,
                "class_methods": class_methods,
                "symbols": symbols,
                "functions": functions,
                "calls": calls,
                "imports": imports,
                "routes": routes,
                "tests": tests,
            }
        )

    _resolve_files(files, module_counts)
    warnings = apply_fastapi(files, framework_facts)
    return {"files": files, "errors": errors, "warnings": warnings}


def analyze_repository(root, *, import_root=None):
    root = Path(root).resolve()
    if not root.is_dir():
        raise ValueError(f"Not a directory: {root}")

    sources = {}
    errors = []
    for path in find_python_files(root):
        check_deadline()
        relative_path = path.relative_to(root).as_posix()
        try:
            sources[relative_path] = path.read_bytes()
        except (OSError, UnicodeDecodeError) as error:
            errors.append({"path": relative_path, "error": str(error)})

    report = analyze_sources(sources, import_root=import_root)
    report["errors"] = errors + report["errors"]
    return report
