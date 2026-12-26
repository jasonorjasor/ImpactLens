"""Analyze a Python repository: parse each file, resolve calls, and apply framework rules.

The steps live in parsing, resolution, pytest_facts, and fastapi_analysis.
"""

import ast
from collections import Counter
from pathlib import Path

from .domain import symbol_id
from .fastapi_analysis import apply_fastapi, declarations
from .function_details import source_lines
from .parsing import decode_python_source, extract_calls, extract_described_symbols, extract_imports
from .pytest_facts import is_test_symbol, pytest_fixtures, requested_fixture_names
from .request_budget import check_deadline
from .resolution import module_name, module_names, normalize_import_root, resolve_files, typed_class_facts
from .scopes import binding_targets, resolve_import_module

EXCLUDED_DIRS = {".git", ".venv", "venv", "__pycache__"}


def find_python_files(root):
    root = Path(root).resolve()

    for path in sorted(root.rglob("*.py")):
        if not any(part in EXCLUDED_DIRS for part in path.relative_to(root).parts):
            yield path


def read_imports(source_by_path):
    """Only what each file imports: enough to find the import root without a full analysis."""
    files = []
    for path, source in source_by_path.items():
        check_deadline()
        module = module_name(path)
        try:
            imports = extract_imports(ast.parse(decode_python_source(source)))
        except (SyntaxError, UnicodeDecodeError):
            continue
        for item in imports:
            item["resolved_module"] = resolve_import_module(item["module"], module, path.endswith("__init__.py"))
        files.append({"path": path, "module": module, "imports": imports})
    return files


def analyze_sources(source_by_path, *, import_root=None):
    files = []
    errors = []
    framework_facts = {}
    rooted_names = module_names(source_by_path, normalize_import_root(import_root))
    module_counts = Counter()

    for relative_path in sorted(source_by_path):
        check_deadline()
        module = rooted_names[relative_path] if rooted_names else module_name(relative_path)
        module_counts[module] += 1
        is_package = relative_path == "__init__.py" or relative_path.endswith("/__init__.py")
        try:
            source = decode_python_source(source_by_path[relative_path])
            tree = ast.parse(source)
            symbols = extract_described_symbols(tree)
            functions = [
                symbol
                for symbol in symbols
                if symbol["kind"] in {"function", "async_function"}
            ]
            calls = extract_calls(tree)
            imports = extract_imports(tree)
            type_names, class_methods, class_parents = typed_class_facts(tree, module, is_package)
            framework_module = f"{module}.__init__" if is_package and module else module
            facts = declarations(tree, framework_module, relative_path)
            framework_facts[relative_path] = facts
            calls.extend(facts["dependencies"])
        except (SyntaxError, UnicodeDecodeError) as error:
            errors.append({"path": relative_path, "error": str(error)})
            continue

        for symbol in symbols:
            symbol["path"] = relative_path
            symbol["id"] = symbol_id(relative_path, symbol["qualname"])
        lines = source_lines(source)
        for call in calls:
            call["path"] = relative_path
            line = lines[call["line"] - 1].strip()
            call["code"] = line[:240]
            call["code_truncated"] = len(line) > 240
            call["caller_id"] = (
                symbol_id(relative_path, call["caller"])
                if call["caller"] is not None
                else None
            )
        for item in imports:
            item["resolved_module"] = resolve_import_module(
                item["module"], module, is_package
            )
        fixture_facts = pytest_fixtures(tree)
        fixtures = set(fixture_facts)
        tests = [
            {
                "id": symbol["id"],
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
                "module_bindings": binding_targets(tree.body, module, is_package),
                "type_names": type_names,
                "class_methods": class_methods,
                "class_parents": class_parents,
                "symbols": symbols,
                "functions": functions,
                "calls": calls,
                "imports": imports,
                "routes": [],
                "tests": tests,
                "fixtures": {name: autouse for name, autouse in fixture_facts.values()},
                "requested_fixtures": sorted(requested_fixture_names(tree)),
            }
        )

    resolve_files(files, module_counts)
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
