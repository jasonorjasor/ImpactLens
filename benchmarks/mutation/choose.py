"""Choose held-out mutations before any ImpactLens result is seen.

Run once per frozen set: python -m benchmarks.mutation.choose CHECKOUTS_DIR
CHECKOUTS_DIR holds one clone per project, named by project id, at the pinned commit.
The output manifest records every patch so later runs never re-select.
"""
import argparse
import ast
import difflib
import hashlib
import json
import random
import subprocess
from pathlib import Path

HERE = Path(__file__).parent
SKIP_DECORATORS = {"overload", "abstractmethod", "setter", "deleter"}


def _decorator_names(node):
    for decorator in node.decorator_list:
        target = decorator.func if isinstance(decorator, ast.Call) else decorator
        if isinstance(target, ast.Attribute):
            yield target.attr
        elif isinstance(target, ast.Name):
            yield target.id


def _body_start(node):
    body = node.body
    has_docstring = isinstance(body[0], ast.Expr) and isinstance(getattr(body[0], "value", None), ast.Constant) \
        and isinstance(body[0].value.value, str)
    rest = body[1:] if has_docstring else body
    return rest[0] if rest else None


def _is_trivial(statement):
    if isinstance(statement, ast.Pass):
        return True
    if isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Constant):
        return True
    if isinstance(statement, ast.Raise):
        exc = statement.exc.func if isinstance(statement.exc, ast.Call) else statement.exc
        return isinstance(exc, ast.Name) and exc.id == "NotImplementedError"
    return False


def candidates(checkout, source):
    """Every function or method with a real body that starts on its own line."""
    found = []
    for path in sorted((checkout / source).rglob("*.py")):
        relative = path.relative_to(checkout).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"))

        def visit(nodes, scope):
            for node in nodes:
                if isinstance(node, ast.ClassDef):
                    visit(node.body, [*scope, node.name])
                elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    first = _body_start(node)
                    if (first is not None and first.lineno > node.lineno
                            and not set(_decorator_names(node)) & SKIP_DECORATORS
                            and not all(_is_trivial(statement) for statement in node.body)):
                        found.append({"path": relative, "qualname": ".".join([*scope, node.name]),
                                      "line": node.lineno})

        visit(tree.body, [])
    return found


def _find(tree, line):
    return next(node for node in ast.walk(tree)
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.lineno == line)


def _first_if(function):
    stack = list(reversed(function.body))
    while stack:
        node = stack.pop()
        if isinstance(node, ast.If):
            return node
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            continue
        stack.extend(reversed(list(ast.iter_child_nodes(node))))
    return None


def mutate(source, line, kind):
    """Return (mutated source, kind actually applied)."""
    tree = ast.parse(source)
    function = _find(tree, line)
    lines = source.splitlines(keepends=True)
    if kind == "negate_first_if":
        branch = _first_if(function)
        if branch is None:
            kind = "return_at_entry"
        else:
            test = branch.test
            start, end = test.lineno - 1, test.end_lineno - 1
            text = "".join(lines[start:end + 1])
            offset_end = len(text) - len(lines[end]) + _byte_to_char(lines[end], test.end_col_offset)
            offset_start = _byte_to_char(lines[start], test.col_offset)
            text = text[:offset_start] + "not (" + text[offset_start:offset_end] + ")" + text[offset_end:]
            return "".join(lines[:start]) + text + "".join(lines[end + 1:]), kind
    first = _body_start(function)
    indent = lines[first.lineno - 1][:_byte_to_char(lines[first.lineno - 1], first.col_offset)]
    statement = 'raise RuntimeError("ImpactLens mutation")' if kind == "raise_at_entry" else "return"
    lines.insert(first.lineno - 1, f"{indent}{statement}\n")
    return "".join(lines), kind


def _byte_to_char(line, byte_offset):
    return len(line.encode("utf-8")[:byte_offset].decode("utf-8"))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("checkouts", type=Path)
    parser.add_argument("--set", type=Path, default=HERE, dest="set_dir",
                        help="Folder with projects.json and manifest.json (default: the first set)")
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()
    args.output = args.output or args.set_dir / "manifest.json"
    config = json.loads((args.set_dir / "projects.json").read_text(encoding="utf-8"))
    rng = random.Random(config["seed"])
    mutations = []
    for project in config["projects"]:
        checkout = args.checkouts / project["id"]
        head = subprocess.run(["git", "-C", str(checkout), "rev-parse", "HEAD"],
                              capture_output=True, text=True, check=True).stdout.strip()
        if head != project["commit"]:
            raise SystemExit(f"{project['id']} is at {head}, expected {project['commit']}")
        chosen = rng.sample(candidates(checkout, project["source"]), config["mutations_per_project"])
        kinds = [config["kinds"][index % len(config["kinds"])] for index in range(len(chosen))]
        rng.shuffle(kinds)
        for index, (target, kind) in enumerate(zip(chosen, kinds), start=1):
            original = (checkout / target["path"]).read_text(encoding="utf-8")
            mutated, applied = mutate(original, target["line"], kind)
            ast.parse(mutated)
            patch = "".join(difflib.unified_diff(
                original.splitlines(keepends=True), mutated.splitlines(keepends=True),
                f"a/{target['path']}", f"b/{target['path']}"))
            mutations.append({"id": f"{project['id']}-{index:02d}", "project": project["id"], **target,
                              "kind": applied, "patch": patch})
    body = json.dumps({"mutations": mutations}, indent=2) + "\n"
    args.output.write_text(body, encoding="utf-8")
    print(f"{len(mutations)} mutations, sha256 {hashlib.sha256(body.encode()).hexdigest()}")


if __name__ == "__main__":
    main()
