"""Turn module names, imports, and calls into the functions they refer to."""

import ast
import sys
from functools import partial
from pathlib import PurePosixPath

from .parsing import extract_imports
from .request_budget import check_deadline
from .scopes import binding_counts, resolve_import_module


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


def module_names(source_by_path, import_root):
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


def _exported(module, name, definitions, files_by_module):
    """Definitions called `name` in a module, or the one its `from .api import name` passes on."""
    seen = set()
    while (module, name) not in definitions and (module, name) not in seen:
        seen.add((module, name))
        file = files_by_module.get(module)
        if file is None or "*" in file["module_bindings"]:
            return []
        targets = file["module_bindings"].get(name, {None})
        # Two possible sources, or any other assignment, leave the real one unknown.
        if len(targets) != 1 or None in targets:
            return []
        module, _, name = next(iter(targets)).rpartition(".")
    return definitions.get((module, name), [])


def typed_class_facts(tree, module, is_package):
    annotations = {}
    methods = {}
    writes = binding_counts(tree.body)
    if writes["*"]:
        return annotations, methods
    for statement in tree.body:
        if isinstance(statement, ast.ClassDef) and not statement.decorator_list and writes[statement.name] == 1:
            annotations[statement.name] = (module, statement.name)
            class_writes = binding_counts(statement.body)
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
    _resolve_method(call, file, target, class_name, call["callee"].split(".")[-1])


def _import_target(parts, imports_by_local_name, files_by_module):
    binding = imports_by_local_name.get(parts[0])
    if binding is None or len(parts) > 2:
        return None, None
    if len(parts) == 1:
        return (binding["resolved_module"], binding["name"]) if binding["name"] else (None, None)
    if binding["name"] is None:
        return binding["resolved_module"], parts[1]
    return _imported_submodule(binding, files_by_module), parts[1]


def _created_class(file, expression, imports_by_local_name, files_by_module, classes, typed_modules):
    """The class whose call `expression(...)` creates an object, as (file, class name)."""
    parts = expression.split(".")
    module, name = _import_target(parts, imports_by_local_name, files_by_module)
    if module is None and len(parts) == 1 and parts[0] not in imports_by_local_name:
        module, name = file["module"], parts[0]
    found = _exported(module, name, classes, typed_modules)
    return found[0] if len(found) == 1 else (None, None)


def _resolve_method(call, file, target, class_name, method):
    if target and method in target["class_methods"].get(class_name, ()):
        call["callee_id"] = f"{target['path']}::{class_name}.{method}"
        call["resolution"] = "local" if target is file else "import"


def resolve_files(files, module_counts):
    files_by_module = {file["module"]: file for file in files}
    typed_modules = {module: file for module, file in files_by_module.items() if module_counts[module] == 1}
    classes = {
        (module, class_name): [(file, class_name)]
        for module, file in typed_modules.items() for class_name in file["class_methods"]
    }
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

        created_class = partial(
            _created_class, file, imports_by_local_name=imports_by_local_name,
            files_by_module=files_by_module, classes=classes, typed_modules=typed_modules)

        for call in file["calls"]:
            if "receiver_annotation" in call:
                _resolve_typed_call(call, file, typed_modules)
                continue
            if "receiver_constructor" in call:
                call["callee_id"] = None
                call["resolution"] = "unresolved"
                _resolve_method(call, file, *created_class(call["receiver_constructor"]), call["callee"].split(".")[-1])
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
                target_module, target_name = _import_target(
                    call["callee"].split("."), imports_by_local_name, files_by_module)
                candidates = _exported(target_module, target_name, functions_by_module_and_name, typed_modules)
                if len(candidates) == 1:
                    call["callee_id"] = candidates[0]
                    call["resolution"] = "import"
                else:
                    call["callee_id"] = None
                    call["resolution"] = "ambiguous" if candidates else "unresolved"
                    if not candidates:
                        _resolve_method(call, file, *created_class(call["callee"]), "__init__")

    return files


def import_root_hint(files):
    """Suggest a folder to use as the import root when more of the project's imports resolve from
    inside it than from the repository root, for example `from app.crud import x` in a repository
    that keeps the code in backend/app/."""
    modules = {file["module"] for file in files}
    packages = {module.rsplit(".", 1)[0] for module in modules if "." in module}
    known = modules | packages
    folders = {file["path"].split("/", 1)[0] for file in files if "/" in file["path"]}
    counts = {}
    examples = {}
    resolved = relative = 0
    for file in files:
        for item in file["imports"]:
            module = item.get("resolved_module")
            if not module:
                continue
            top = module.split(".", 1)[0]
            if module in known or top in known:
                # Relative imports work from any folder, so they say nothing about where imports start.
                if item["module"].startswith("."):
                    relative += 1
                else:
                    resolved += 1
                continue
            if top in sys.stdlib_module_names:
                continue
            for folder in folders:
                if f"{folder}.{module}" in known:
                    counts[folder] = counts.get(folder, 0) + 1
                    examples.setdefault(folder, module)
    if not counts:
        return None
    folder, imports = max(sorted(counts.items()), key=lambda item: item[1])
    # A folder that is itself a package is normally imported by its own name.
    if folder in modules:
        resolved += relative
    # Only when most of the project's own imports would resolve from that folder instead.
    if imports < 3 or imports <= resolved:
        return None
    return {"folder": folder, "imports": imports, "example": examples[folder]}
