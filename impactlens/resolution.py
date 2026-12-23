"""Turn module names, imports, and calls into the functions they refer to."""

import ast
import sys
from pathlib import PurePosixPath

from .domain import symbol_id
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


def _base_name(base):
    if isinstance(base, ast.Subscript):
        base = base.value
    name = ast.unparse(base)
    return name if all(part.isidentifier() for part in name.split(".")) else None


def _instance_attributes(statement):
    return {
        node.attr for node in ast.walk(statement)
        if isinstance(node, ast.Attribute) and isinstance(node.ctx, ast.Store)
        and isinstance(node.value, ast.Name) and node.value.id in {"self", "cls"}
    }


def typed_class_facts(tree, module, is_package):
    annotations = {}
    methods = {}
    parents = {}
    writes = binding_counts(tree.body)
    if writes["*"]:
        return annotations, methods, parents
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
            parents[statement.name] = {
                "bases": [_base_name(base) for base in statement.bases],
                "bound": set(class_writes) | _instance_attributes(statement),
            }
        elif isinstance(statement, ast.ImportFrom):
            for binding in extract_imports(statement):
                if writes[binding["local_name"]] == 1:
                    target_module = resolve_import_module(binding["module"], module, is_package)
                    annotations[binding["local_name"]] = (target_module, binding["name"])
    return annotations, methods, parents


def _import_target(parts, imports_by_local_name, files_by_module):
    binding = imports_by_local_name.get(parts[0])
    if binding is None or len(parts) > 2:
        return None, None
    if len(parts) == 1:
        return (binding["resolved_module"], binding["name"]) if binding["name"] else (None, None)
    if binding["name"] is None:
        return binding["resolved_module"], parts[1]
    return _imported_submodule(binding, files_by_module), parts[1]


class _Classes:
    """Finds the class a name stands for, and the class that defines one of its methods."""

    def __init__(self, files, files_by_module, typed_modules):
        self.files_by_module = files_by_module
        self.typed_modules = typed_modules
        self.keys = {
            (module, name): [(module, name)] for module, file in typed_modules.items() for name in file["class_methods"]
        }
        self.imports = {
            file["path"]: {item["local_name"]: item for item in file["imports"]} for file in files
        }
        self.orders = {}

    def named(self, file, expression):
        """The class that `expression` names in this file."""
        parts = expression.split(".")
        imports = self.imports[file["path"]]
        module, name = _import_target(parts, imports, self.files_by_module)
        if module is None and len(parts) == 1 and parts[0] not in imports:
            module, name = file["module"], parts[0]
        found = _exported(module, name, self.keys, self.typed_modules)
        return found[0] if len(found) == 1 else None

    def annotated(self, file, annotation):
        binding = file["type_names"].get(annotation)
        found = _exported(*binding, self.keys, self.typed_modules) if binding else []
        return found[0] if len(found) == 1 else None

    def order(self, key, active=()):
        """Python's method resolution order, ending with None where a parent class is unknown."""
        if key in self.orders:
            return self.orders[key]
        if key in active:
            return [None]
        file = self.typed_modules[key[0]]
        bases = [base and self.named(file, base) for base in file["class_parents"][key[1]]["bases"] if base != "object"]
        orders = [self.order(base, (*active, key)) if base else [None] for base in bases] + [bases]
        result = [key]
        while orders := [order for order in orders if order]:
            following = next((order[0] for order in orders if not any(order[0] in other[1:] for other in orders)), None)
            result.append(following)
            if following is None:
                break
            orders = [order[1:] if order[0] == following else order for order in orders]
        if not active:
            self.orders[key] = result
        return result

    def own(self, file, name):
        """A class defined at the top of this file, which `self.method()` calls are named after."""
        return (file["module"], name) if self.typed_modules.get(file["module"]) is file and name in file["class_methods"] else None

    def resolve_receiver(self, call, file):
        method = call["callee"].rpartition(".")[2]
        if "receiver_annotation" in call:
            self.resolve(call, file, self.annotated(file, call["receiver_annotation"]), method)
        elif "receiver_constructor" in call:
            self.resolve(call, file, self.named(file, call["receiver_constructor"]), method)
        else:
            self.resolve(call, file, self.own(file, call["super_of"]), method, skip=1)

    def resolve_name(self, call, file):
        """An inherited `Class.method()`, or `Class()`, which runs the class's __init__."""
        owner, _, method = call["callee"].rpartition(".")
        if key := self.own(file, owner):
            self.resolve(call, file, key, method)
        else:
            self.resolve(call, file, self.named(file, call["callee"]), "__init__")

    def resolve(self, call, file, key, method, *, skip=0):
        """Point the call at the first class in the order that defines the method."""
        for module, name in self._known(key, skip):
            target = self.typed_modules[module]
            if method in target["class_methods"][name]:
                call["callee_id"] = symbol_id(target["path"], f"{name}.{method}")
                call["resolution"] = "local" if target is file else "import"
                return
            if method in target["class_parents"][name]["bound"]:
                return

    def _known(self, key, skip):
        for item in (self.order(key) if key else [])[skip:]:
            if item is None:
                return
            yield item


def resolve_files(files, module_counts):
    files_by_module = {file["module"]: file for file in files}
    typed_modules = {module: file for module, file in files_by_module.items() if module_counts[module] == 1}
    classes = _Classes(files, files_by_module, typed_modules)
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
        for call in file["calls"]:
            call["callee_id"] = None
            call["resolution"] = "unresolved"
            if any(key in call for key in ("receiver_annotation", "receiver_constructor", "super_of")):
                classes.resolve_receiver(call, file)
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
                    call["callee"].split("."), classes.imports[file["path"]], files_by_module)
                candidates = _exported(target_module, target_name, functions_by_module_and_name, typed_modules)
                if len(candidates) == 1:
                    call["callee_id"] = candidates[0]
                    call["resolution"] = "import"
                else:
                    call["callee_id"] = None
                    call["resolution"] = "ambiguous" if candidates else "unresolved"
                    if not candidates:
                        classes.resolve_name(call, file)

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
