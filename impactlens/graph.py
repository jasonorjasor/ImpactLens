"""Follow reverse call edges from a changed symbol to the code and tests that depend on it."""

from collections import deque

from .request_budget import TraversalBudget, check_deadline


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



def reachable_callers(changed_function, graph):
    """Every symbol that calls the changed one, directly or through other callers, nearest first.

    Unlike listing paths, this grows with the size of the graph, not the number of routes through it.
    """
    seen = {changed_function}
    callers = []
    queue = deque([changed_function])
    while queue:
        check_deadline()
        for caller in graph.get(queue.popleft(), ()):
            if caller not in seen:
                seen.add(caller)
                callers.append(caller)
                queue.append(caller)
    return callers


def find_impact_paths(changed_function, graph, budget=None, found=None):
    """List caller paths from a changed symbol. Paths are also appended to ``found`` as they are
    discovered, so a caller keeps them if the budget runs out partway."""
    check_deadline()
    budget = budget if budget is not None else TraversalBudget()
    budget.consume_step()
    callers = graph.get(changed_function, ())
    paths = found if found is not None else []
    if not callers:
        paths.append([changed_function])
        return paths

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


def build_import_graph(files):
    """Map each analyzed file to the files that loading it also loads.

    An import loads the imported module and every package above it (`import a.b.c`
    runs a/__init__.py and a/b/__init__.py). A test file also depends on a conftest.py
    in its folder or a folder above it when it requests one of that conftest's fixtures
    by parameter name, or when one of them is autouse, as pytest does. A conftest.py
    depends on a parent conftest.py the same way, through its own fixtures' parameters.
    """
    by_module = {}
    for file in files:
        by_module.setdefault(file["module"], file["path"])

    def loaded(module):
        parts = module.split(".") if module else []
        for end in range(len(parts), 0, -1):
            path = by_module.get(".".join(parts[:end]))
            if path:
                yield path

    conftests = {file["path"].rpartition("/")[0]: file for file in files
                 if file["path"] == "conftest.py" or file["path"].endswith("/conftest.py")}
    graph = {}
    for file in files:
        check_deadline()
        targets = set()
        for item in file["imports"]:
            module = item["resolved_module"]
            if item.get("name") and item["name"] != "*":
                targets.update(loaded(f"{module}.{item['name']}" if module else item["name"]))
            targets.update(loaded(module))
        for module in file.get("module_bindings", {}).get("*", ()):
            if module:
                targets.update(loaded(module))
        is_conftest = file["path"] == "conftest.py" or file["path"].endswith("/conftest.py")
        if file["tests"] or is_conftest:
            requested = set(file.get("requested_fixtures", ()))
            folder = file["path"].rpartition("/")[0]
            while True:
                conftest = conftests.get(folder)
                if conftest and conftest is not file and any(
                        name in requested or autouse for name, autouse in conftest.get("fixtures", {}).items()):
                    targets.add(conftest["path"])
                if not folder:
                    break
                folder = folder.rpartition("/")[0]
        targets.discard(file["path"])
        graph[file["path"]] = sorted(targets)
    return graph


def import_dependents(changed_paths, import_graph):
    """Files that load any changed file, directly or through other files, nearest first.

    Returns {path: chain}, where chain runs from a changed file to that path through
    the shortest sequence of imports.
    """
    importers = {}
    for path, targets in import_graph.items():
        for target in targets:
            importers.setdefault(target, []).append(path)
    chains = {path: [path] for path in changed_paths}
    queue = deque(sorted(changed_paths))
    while queue:
        check_deadline()
        current = queue.popleft()
        for importer in sorted(importers.get(current, ())):
            if importer not in chains:
                chains[importer] = chains[current] + [importer]
                queue.append(importer)
    return {path: chain for path, chain in chains.items() if path not in changed_paths}


def caller_chains(changed_function, graph, wanted=lambda symbol: True):
    """Yield (caller, chain) for wanted callers, nearest first, where chain is the shortest call chain
    from the changed function to that caller (it starts with the changed function, like an impact path).
    """
    parents = {changed_function: None}
    queue = deque([changed_function])
    while queue:
        check_deadline()
        current = queue.popleft()
        for caller in graph.get(current, ()):
            if caller not in parents:
                parents[caller] = current
                queue.append(caller)
                if wanted(caller):
                    chain = [caller]
                    while chain[-1] != changed_function:
                        chain.append(parents[chain[-1]])
                    yield caller, chain[::-1]


def caller_distances(changed_function, graph):
    """Fewest call steps from each caller to the changed function."""
    distances = {changed_function: 0}
    queue = deque([changed_function])
    while queue:
        check_deadline()
        current = queue.popleft()
        for caller in graph.get(current, ()):
            if caller not in distances:
                distances[caller] = distances[current] + 1
                queue.append(caller)
    distances.pop(changed_function)
    return distances
