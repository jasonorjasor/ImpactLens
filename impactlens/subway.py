"""Check an AI's description of what uses a change, and turn it into the subway map.

ImpactLens finds the changed functions. The AI finds what uses them and names each stop in plain
words. Every connection is looked up in the source here, and one that is not there is dropped.
"""

import ast
from dataclasses import dataclass, field

from .domain import split_symbol_id
from .parsing import decode_python_source
from .pytest_facts import is_test_path

MODULE = "<module>"
ENDPOINT_DECORATORS = {"get", "post", "put", "patch", "delete", "route", "api_route", "websocket", "command"}
PROPERTY_DECORATORS = {"property", "cached_property"}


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

    def is_function(self, key):
        path, qualname = key
        return any(not isinstance(node, ast.ClassDef) for node in self.get(path).functions.get(qualname, []))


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


def _walk(box):
    """Everything in a function or class. For a whole file, only the code outside functions."""
    pending = [box]
    while pending:
        node = pending.pop()
        yield node
        if isinstance(box, ast.Module) and isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            pending += [*node.decorator_list, node.args]
        else:
            pending += ast.iter_child_nodes(node)


def _handed_on(node):
    """Names a statement passes on without calling them, as in ``steps = [send]`` or ``send.delay()``."""
    if isinstance(node, (ast.Assign, ast.AnnAssign, ast.Return)):
        yield node.value
    elif isinstance(node, (ast.List, ast.Tuple, ast.Set)):
        yield from node.elts
    elif isinstance(node, ast.Dict):
        yield from node.values
    elif isinstance(node, ast.IfExp):
        yield from (node.body, node.orelse)
    elif isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
        yield node.func.value


def _call_lines(file, box, name, same_file, making=False):
    """Lines that use ``name``. ``making`` is for a class, where only creating one counts."""
    bare = _bare_names(file, name, same_file)
    if making:
        bare |= {child for child, nodes in file.functions.items() for node in nodes
                 if isinstance(node, ast.ClassDef) and f"{child}.__init__" not in file.functions
                 and any(isinstance(base, ast.Name) and base.id in bare for base in node.bases)}
    variables = {getattr(node, "id", getattr(node, "arg", None)) for node in ast.walk(box)
                 if isinstance(node, ast.arg) or isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store)}
    for node in _walk(box):
        for value in _used_values(node):
            if (isinstance(value, ast.Name) and value.id in bare) or (isinstance(value, ast.Attribute) and value.attr == name):
                yield value.end_lineno
        for value in _handed_on(node):
            if isinstance(value, ast.Name) and value.id in bare - variables and not (making and isinstance(node, ast.Call)):
                yield value.end_lineno


def _method_lines(box, qualname, function):
    """Lines that hand on a method without calling it: ``Button.press``, or ``self.press`` inside Button."""
    owner, _, name = qualname.rpartition(".")
    holders = {owner.split(".")[-1]} | ({"self", "cls"} if function.startswith(f"{owner}.") else set())
    for node in _walk(box):
        for value in _handed_on(node):
            if isinstance(value, ast.Attribute) and value.attr == name and isinstance(value.value, ast.Name) and value.value.id in holders:
                yield value.end_lineno


def _reached_through(file, qualname):
    """The function other code calls to get ``qualname``: the outermost one it is defined inside."""
    names = qualname.split(".")
    for end in range(1, len(names)):
        outer = ".".join(names[:end])
        if any(not isinstance(node, ast.ClassDef) for node in file.functions.get(outer, [])):
            return outer
    return qualname


def _marked_function(file, line):
    """The function whose decorator is on this line."""
    return next((name for name, nodes in file.functions.items() for node in nodes for decorator in node.decorator_list
                 if decorator.lineno <= line <= decorator.end_lineno), None)


def _is_property(file, qualname):
    """Whether a function is read like a value, as in event.slug, and not called."""
    return file is not None and any(
        getattr(decorator, "attr", getattr(decorator, "id", None)) in PROPERTY_DECORATORS
        for node in file.functions.get(qualname, []) for decorator in node.decorator_list)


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
    file, used_file = sources.get(path), sources.get(used["path"])
    if file is None or is_test_path(path):
        return None
    names = used["qualname"].split(".")
    making = names[-1] == "__init__" and len(names) > 1
    name = names[-2] if making else names[-1]
    outer = _reached_through(used_file, used["qualname"]) if used_file else used["qualname"]
    same_file = path == used["path"]
    lines = []
    for box in file.find(stop["function"]):
        if used.get("alias"):
            lines += _annotation_lines(file, box, used["alias"], same_file)
            lines += _call_lines(file, box, used["alias"], same_file)
        else:
            lines += _call_lines(file, box, name, same_file, making)
            lines += _method_lines(box, used["qualname"], stop["function"] if same_file else "")
            if outer not in (used["qualname"], stop["function"]):
                lines += _call_lines(file, box, outer.split(".")[-1], same_file)
            if _is_property(used_file, used["qualname"]):
                lines += [node.end_lineno for node in ast.walk(box) if isinstance(node, ast.Attribute) and node.attr == name]
    if not lines:
        return None
    line = min(lines, key=lambda number: abs(number - stop["line"]))
    alias = _assigned_name(file, line) if stop["function"] == MODULE else None
    marked = _marked_function(file, line) if stop["function"] == MODULE else None
    return {"path": path, "qualname": alias or marked or stop["function"], "alias": alias, "line": line,
            "code": file.lines[line - 1].strip()[:200]}


def _marks_a_page(decorator):
    """Whether a decorator names a kind of page, or carries a web address such as "/add"."""
    if not isinstance(decorator, ast.Call) or not isinstance(decorator.func, ast.Attribute):
        return False
    first = decorator.args[0] if decorator.args else None
    return decorator.func.attr in ENDPOINT_DECORATORS or (
        isinstance(first, ast.Constant) and isinstance(first.value, str) and first.value.startswith("/"))


def _is_endpoint(place, sources):
    file = sources.get(place["path"])
    return file is not None and any(
        _marks_a_page(decorator)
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
            uses[known[stop["from"]]].setdefault(key, {
                "name": stop["name"], "say": stop["say"], "line": place["line"], "code": place["code"]})
        ready = [stop for stop in waiting if stop["from"] in known]
    _add_traced_links(parts, places, uses, sources)
    return places, uses, dropped + len(waiting)


def _add_traced_links(parts, places, uses, sources):
    """Join stops the AI named with calls ImpactLens traced itself, in case the AI missed the link."""
    for part in parts:
        for path in part.get("impact_paths", []):
            if path["source"] != "target":
                continue
            keys = [split_symbol_id(symbol) for symbol in path["symbols"]]
            for used, user in zip(keys, keys[1:]):
                if used not in places or user not in places or user in uses[used]:
                    continue
                stop = {"file": user[0], "function": user[1], "line": places[user]["line"]}
                place = _locate(stop, places[used], sources)
                if place:
                    uses[used][user] = {"name": places[user]["name"], "say": "It uses the stop before it.",
                                        "line": place["line"], "code": place["code"]}


def _routes_from(start, uses):
    """The shortest route from a stop to everything it leads to. Each stop is extended once, so a circle ends."""
    routes, queue = {start: [start]}, [start]
    while queue:
        last = queue.pop(0)
        for key in uses[last]:
            if key not in routes:
                routes[key] = [*routes[last], key]
                queue.append(key)
    return routes


def _ending_name(route, places, uses):
    return uses[route[-2]][route[-1]]["name"] if len(route) > 1 else places[route[-1]]["name"]


def _routes_to_endings(places, uses, endings):
    """A route to each ending: the one through the most changed code, then the shortest.

    A changed part that is on none of them gets a route of its own, if the AI named its ending differently.
    """
    def rank(route):
        return -sum(places[key]["changed"] for key in route), len(route)

    changed = [key for key, place in places.items() if place["changed"]]
    reach = {key: _routes_from(key, uses) for key in changed}
    drawn = [min(found, key=rank) for ending in endings
             if (found := [routes[ending] for routes in reach.values() if ending in routes])]
    for part in changed:
        onward = [reach[part][ending] for ending in endings if ending in reach[part]]
        if not onward or any(part in route for route in drawn):
            continue
        onward = min(onward, key=rank)
        before = [routes[part] for routes in reach.values() if part in routes and not set(routes[part][:-1]) & set(onward)]
        route = [*min(before, key=rank), *onward[1:]]
        name = _ending_name(route, places, uses)
        if name not in {_ending_name(other, places, uses) for other in drawn if other[-1] == route[-1]}:
            drawn.append(route)
    return drawn


def _shared_ending(part, places, uses, endings):
    """Where a changed part leads when its line would only repeat one already on the map."""
    routes = _routes_from(part, uses)
    return next(_ending_name(routes[key], places, uses) for key in endings if key in routes)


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
            end = index == len(route) - 1
            drawn[prefix] = f"s{len(drawn)}"
            stops.append({
                "id": drawn[prefix], "from": drawn[prefix[:-1]] if index else None,
                "name": _ending_name(route, places, uses) if end and not place["changed"] else place["name"],
                "changed": place["changed"], "did": place.get("did"),
                "say": use["say"] if use else place["did"], "path": place["path"],
                "line": use["line"] if use else place["line"], "code": use["code"] if use else None,
                "icon": place["icon"], "end": end,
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
    # Code outside functions only connects things, so it is an ending when there is no other.
    people = [key for key in endings if sources.is_function(key)] or endings
    routes = _routes_to_endings(places, uses, people)
    reached = _leading_to(people, uses)
    on_a_line = {key for route in routes for key in route}
    return {
        "title": answer["title"],
        "parts": [{"name": place["name"], "did": place["did"], "path": place["path"], "line": place["line"], "reached": key in reached,
                   "leads_to": _shared_ending(key, places, uses, people) if key in reached and key not in on_a_line else None}
                  for key, place in places.items() if place["changed"]],
        "stops": _draw(routes, places, uses),
        "others": [{"name": places[key]["name"], "path": places[key]["path"], "line": places[key]["line"]}
                   for key in endings if key not in people and not places[key]["changed"]],
        "dropped": dropped,
    }
