"""Choose small, realistic faults before any ImpactLens result is seen.

Run once per frozen set: python -m benchmarks.mutation.subtle CHECKOUTS_DIR --set SET_DIR
CHECKOUTS_DIR holds one clone per project, named by project id, at the pinned commit.
SET_DIR/projects.json holds the seed and how many faults to list for each project.
"""
import argparse
import ast
import difflib
import hashlib
import json
import random
import re
import subprocess
from pathlib import Path

from benchmarks.mutation.choose import candidates

BOUNDARY = {"<": "<=", "<=": "<", ">": ">=", ">=": ">"}
OPPOSITE = {"==": "!=", "!=": "==", "is": "is not", "is not": "is", "in": "not in", "not in": "in"}
KINDS = ("boundary", "comparison", "off_by_one", "and_or", "flag", "dropped_line")
OPERATOR = re.compile(rb"[\s)]*(<=|>=|==|!=|<|>|is\s+not|not\s+in|is|in|and|or)[\s(]*")
ENVIRONMENT = re.compile(rb"version_info|platform|TYPE_CHECKING")
NOT_CODE = {"annotation", "returns", "type_params"}


def _nodes(function, span, source):
    """The code in a function's body, without annotations, f-strings, or version checks."""
    stack = list(reversed(function.body))
    while stack:
        node = stack.pop()
        test = getattr(node, "test", node if isinstance(node, (ast.Compare, ast.BoolOp)) else None)
        if isinstance(node, ast.JoinedStr) or (test is not None and ENVIRONMENT.search(source, *span(test))):
            continue
        yield node
        for field, value in ast.iter_fields(node):
            if field not in NOT_CODE:
                children = value if isinstance(value, list) else [value]
                stack.extend(child for child in reversed(children) if isinstance(child, ast.AST))


def _can_drop(statement):
    if isinstance(statement, ast.Expr):
        value = statement.value.value if isinstance(statement.value, ast.Await) else statement.value
        return isinstance(value, ast.Call)
    if isinstance(statement, ast.Assign):
        return all(isinstance(target, (ast.Attribute, ast.Subscript)) for target in statement.targets)
    return isinstance(statement, ast.AugAssign)


def edits(source, function):
    """Every small slip that fits this function, as (kind, start, end, replacement) in bytes."""
    lines = source.splitlines(keepends=True)
    starts = [0]
    for line in lines:
        starts.append(starts[-1] + len(line))

    def span(node):
        return starts[node.lineno - 1] + node.col_offset, starts[node.end_lineno - 1] + node.end_col_offset

    def operator(left, right):
        match = OPERATOR.fullmatch(source, span(left)[1], span(right)[0])
        return (*match.span(1), " ".join(match[1].decode().split())) if match else None

    found = []
    blocks = [function.body]
    for node in _nodes(function, span, source):
        start, end = span(node) if hasattr(node, "lineno") else (0, 0)
        if isinstance(node, ast.Compare) and len(node.ops) == 1:
            if place := operator(node.left, node.comparators[0]):
                kind, swaps = ("boundary", BOUNDARY) if place[2] in BOUNDARY else ("comparison", OPPOSITE)
                found.append((kind, *place[:2], swaps[place[2]].encode()))
        elif isinstance(node, ast.BoolOp) and len(node.values) == 2:
            if place := operator(*node.values):
                found.append(("and_or", *place[:2], b"or" if place[2] == "and" else b"and"))
        elif isinstance(node, ast.Constant) and isinstance(node.value, bool):
            found.append(("flag", start, end, str(not node.value).encode()))
        elif isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            found.append(("flag", start, re.compile(rb"not\s*").match(source, start).end(), b""))
        elif isinstance(node, ast.Constant) and isinstance(node.value, int) and source[start:end].isdigit():
            found.append(("off_by_one", start, end, str(node.value + 1).encode()))
        blocks.extend(block for field in ("body", "orelse", "finalbody")
                      if isinstance(block := getattr(node, field, None), list))

    for block in blocks:
        for statement in block if len(block) > 1 else ():
            if _can_drop(statement) and not ENVIRONMENT.search(source, *span(statement)):
                start, end = starts[statement.lineno - 1], starts[statement.end_lineno]
                before, after = source[start:span(statement)[0]], source[span(statement)[1]:end]
                if not before.strip() and (not after.strip() or after.strip().startswith(b"#")):
                    found.append(("dropped_line", start, end, b""))
    return found


def choose(checkout, project, seed, count):
    """An ordered list of faults: one per function, taking each kind in turn."""
    rng = random.Random(f"{seed}:{project['id']}")
    trees, options = {}, {kind: [] for kind in KINDS}
    for target in candidates(checkout, project["source"]):
        path = target["path"]
        if any(path.startswith(f"{folder}/") for folder in project.get("exclude", ())):
            continue
        if path not in trees:
            source = (checkout / path).read_bytes()
            trees[path] = source, {node.lineno: node for node in ast.walk(ast.parse(source))
                                   if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))}
        source, functions = trees[path]
        by_kind = {}
        for kind, *edit in edits(source, functions[target["line"]]):
            by_kind.setdefault(kind, []).append(edit)
        for kind, places in by_kind.items():
            options[kind].append((target, places))

    faults, used = [], set()
    while len(faults) < count:
        before = len(faults)
        for kind in rng.sample(KINDS, len(KINDS)):
            free = [option for option in options[kind] if (option[0]["path"], option[0]["line"]) not in used]
            if not free or len(faults) == count:
                continue
            target, places = rng.choice(free)
            start, end, new = rng.choice(places)
            source = trees[target["path"]][0]
            faulty = source[:start] + new + source[end:]
            ast.parse(faulty)
            used.add((target["path"], target["line"]))
            patch = "".join(difflib.unified_diff(
                source.decode().splitlines(keepends=True), faulty.decode().splitlines(keepends=True),
                f"a/{target['path']}", f"b/{target['path']}"))
            faults.append({"id": f"{project['id']}-{len(faults) + 1:02d}", "project": project["id"], **target,
                           "kind": kind, "patch": patch})
        if len(faults) == before:
            raise SystemExit(f"{project['id']} has only {before} functions to choose from")
    return faults


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("checkouts", type=Path)
    parser.add_argument("--set", type=Path, required=True, dest="set_dir")
    args = parser.parse_args()
    output = args.set_dir / "manifest.json"
    if output.exists():
        raise SystemExit(f"{output} is frozen; choosing again would defeat its purpose")
    config = json.loads((args.set_dir / "projects.json").read_text(encoding="utf-8"))
    faults = []
    for project in config["projects"]:
        checkout = args.checkouts / project["id"]
        head = subprocess.run(["git", "-C", str(checkout), "rev-parse", "HEAD"],
                              capture_output=True, text=True, check=True).stdout.strip()
        if head != project["commit"]:
            raise SystemExit(f"{project['id']} is at {head}, expected {project['commit']}")
        faults.extend(choose(checkout, project, config["seed"], config["faults_per_project"]))
    body = json.dumps({"mutations": faults}, indent=2) + "\n"
    output.write_text(body, encoding="utf-8", newline="\n")
    print(f"{len(faults)} faults, sha256 {hashlib.sha256(body.encode()).hexdigest()}")


if __name__ == "__main__":
    main()
