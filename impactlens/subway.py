"""Check an AI's description of what uses a change, and turn it into the subway map.

ImpactLens finds the changed functions. The AI finds what uses them and names each stop in plain
words. Every connection is looked up in the source here, and one that is not there is dropped.
"""

import ast
from dataclasses import dataclass, field

from .parsing import decode_python_source
from .pytest_facts import is_test_path

MODULE = "<module>"
ENDPOINT_DECORATORS = {"get", "post", "put", "patch", "delete", "route", "api_route", "websocket", "command"}


@dataclass
class _File:
    lines: list[str]
    tree: ast.Module
    functions: dict = field(default_factory=dict)

    def find(self, qualname):
        if qualname == MODULE:
            return [self.tree]
        return self.functions.get(qualname) or [
            node for name, nodes in self.functions.items() for node in nodes
            if name.split(".")[-1] == qualname.split(".")[-1]]


def _read(source):
    text = decode_python_source(source)
    file = _File(text.splitlines(), ast.parse(text))
    pending = [(file.tree, [])]
    while pending:
        node, scope = pending.pop()
        for child in ast.iter_child_nodes(node):
            inner = scope
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                inner = [*scope, child.name]
                file.functions.setdefault(".".join(inner), []).append(child)
            pending.append((child, inner))
    return file


class _Sources:
    def __init__(self, sources):
        self.sources = sources
        self.files = {}

    def get(self, path):
        if path not in self.files:
            try:
                self.files[path] = _read(self.sources[path])
            except (KeyError, SyntaxError, ValueError):
                self.files[path] = None
        return self.files[path]


def _bare_names(file, name, same_file):
    """The names this file can use for a function without a dot before them."""
    names = {name} if same_file else set()
    for node in ast.walk(file.tree):
        if isinstance(node, ast.ImportFrom):
            for alias in node.names:
                if alias.name == name:
                    names.add(alias.asname or name)
                elif alias.name == "*":
                    names.add(name)
    return names


def _used_values(node):
    """Expressions a statement calls, passes to a call, or applies as a decorator."""
    if isinstance(node, ast.Call):
        yield node.func
        yield from node.args
        yield from (keyword.value for keyword in node.keywords)
    elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        yield from node.decorator_list


def _call_lines(file, box, name, same_file):
    bare = _bare_names(file, name, same_file)
    for node in ast.walk(box):
        for value in _used_values(node):
            if (isinstance(value, ast.Name) and value.id in bare) or (isinstance(value, ast.Attribute) and value.attr == name):
                yield value.end_lineno


def _annotation_lines(file, box, name, same_file):
    bare = _bare_names(file, name, same_file)
    for node in ast.walk(box):
        if isinstance(node, ast.arg) and node.annotation is not None:
            for value in ast.walk(node.annotation):
                if isinstance(value, ast.Name) and value.id in bare:
                    yield value.lineno


def _assigned_name(file, line):
    for node in file.tree.body:
        if isinstance(node, ast.Assign) and node.lineno <= line <= node.end_lineno and isinstance(node.targets[0], ast.Name):
            return node.targets[0].id
    return None


def _locate(stop, used, sources):
    """The stop with the line that uses ``used``, or None when the source has no such line."""
    path = stop["file"].replace("\\", "/").removeprefix("./")
    file = sources.get(path)
    if file is None or is_test_path(path):
        return None
    names = used["qualname"].split(".")
    name = names[-2] if names[-1] == "__init__" and len(names) > 1 else names[-1]
    same_file = path == used["path"]
    lines = []
    for box in file.find(stop["function"]):
        if used.get("alias"):
            lines += _annotation_lines(file, box, used["alias"], same_file)
            lines += _call_lines(file, box, used["alias"], same_file)
        else:
            lines += _call_lines(file, box, name, same_file)
    if not lines:
        return None
    line = min(lines, key=lambda number: abs(number - stop["line"]))
    alias = _assigned_name(file, line) if stop["function"] == MODULE else None
    return {"path": path, "qualname": alias or stop["function"], "alias": alias, "line": line,
            "code": file.lines[line - 1].strip()[:200]}


def _is_endpoint(place, sources):
    file = sources.get(place["path"])
    return file is not None and any(
        isinstance(decorator, ast.Call) and isinstance(decorator.func, ast.Attribute)
        and decorator.func.attr in ENDPOINT_DECORATORS
        for node in file.find(place["qualname"]) for decorator in getattr(node, "decorator_list", []))


def changed_parts(report):
    """Changed functions to draw. A function is left out when the change is inside one nested in it."""
    parts = [symbol for symbol in report["changed_symbols"]
             if symbol.get("change_type") != "deleted" and not is_test_path(symbol["path"])]
    return [part for part in parts
            if not any(other["id"].startswith(part["id"] + ".") for other in parts)]


def _check(answer, parts, sources):
    """Keep the connections found in the source, working outwards from the changed functions."""
    described = {start["id"]: start for start in answer["starts"]}
    places, uses = {}, {}
    known = {}
    for number, part in enumerate(parts, start=1):
        words = described.get(f"c{number}", {})
        key = (part["path"], part["qualname"])
        known[f"c{number}"] = key
        places[key] = {"path": part["path"], "qualname": part["qualname"], "line": part["line_start"], "changed": True,
                       "name": words.get("name") or part["qualname"].split(".")[-1], "did": words.get("say", ""), "icon": None}
        uses[key] = {}

    waiting = list(answer["stops"])
    dropped = 0
    ready = [stop for stop in waiting if stop["from"] in known]
    while ready:
        for stop in ready:
            waiting.remove(stop)
            place = _locate(stop, places[known[stop["from"]]], sources)
            if place is None:
                dropped += 1
                continue
            key = (place["path"], place["qualname"])
            known.setdefault(stop["id"], key)
            saved = places.setdefault(key, {**place, "changed": False, "name": stop["name"], "icon": None})
            saved["icon"] = saved["icon"] or stop["icon"]
            uses.setdefault(key, {})
            uses[known[stop["from"]]].setdefault(key, {"say": stop["say"], "line": place["line"], "code": place["code"]})
        ready = [stop for stop in waiting if stop["from"] in known]
    return places, uses, dropped + len(waiting)


def _routes_to_endings(places, uses, endings):
    """One route to each ending: the one through the most changed code, then the shortest."""
    best = {}
    for start in (key for key, place in places.items() if place["changed"]):
        # Each stop is extended once per start, so a large map cannot grow without end.
        reached, queue = {start}, [[start]]
        while queue:
            route = queue.pop(0)
            if route[-1] in endings:
                rank = (-sum(places[key]["changed"] for key in route), len(route))
                if route[-1] not in best or rank < best[route[-1]][0]:
                    best[route[-1]] = (rank, route)
            for key in uses[route[-1]]:
                if key not in reached:
                    reached.add(key)
                    queue.append([*route, key])
    return [best[key][1] for key in endings if key in best]


def _leading_to(endings, uses):
    """Everything an ending can be followed back to, including by routes that are not drawn."""
    reached, before = set(endings), 0
    while len(reached) != before:
        before = len(reached)
        reached |= {key for key, users in uses.items() if reached.intersection(users)}
    return reached


def _draw(routes, places, uses):
    stops, drawn = [], {}
    for route in routes:
        for index, key in enumerate(route):
            prefix = tuple(route[:index + 1])
            if prefix in drawn:
                continue
            place, use = places[key], uses[route[index - 1]][key] if index else None
            drawn[prefix] = f"s{len(drawn)}"
            stops.append({
                "id": drawn[prefix], "from": drawn[prefix[:-1]] if index else None,
                "name": place["name"], "changed": place["changed"], "did": place.get("did"),
                "say": use["say"] if use else place["did"], "path": place["path"],
                "line": use["line"] if use else place["line"], "code": use["code"] if use else None,
                "icon": place["icon"], "end": index == len(route) - 1,
            })
    return stops


def build_subway(answer, parts, sources):
    sources = _Sources(sources)
    places, uses, dropped = _check(answer, parts, sources)
    pages = {key for key in places if _is_endpoint(places[key], sources)}
    # A person reaches the app at a page or command, so a line ends there and not where the page is plugged in.
    uses = {key: {} if key in pages else users for key, users in uses.items()}
    used_by_change = {key for users in uses.values() for key in users}
    endings = [key for key in places if not uses[key] and (key in used_by_change or key in pages)]
    people = [key for key in endings if key in pages] or endings
    routes = _routes_to_endings(places, uses, people)
    reached = _leading_to(people, uses)
    return {
        "title": answer["title"],
        "parts": [{"name": place["name"], "did": place["did"], "path": place["path"], "line": place["line"], "reached": key in reached}
                  for key, place in places.items() if place["changed"]],
        "stops": _draw(routes, places, uses),
        "others": [{"name": places[key]["name"], "path": places[key]["path"], "line": places[key]["line"]}
                   for key in endings if key not in people and not places[key]["changed"]],
        "dropped": dropped,
    }
