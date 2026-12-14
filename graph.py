"""Follow reverse call edges from a changed symbol to the code and tests that depend on it."""

from request_budget import TraversalBudget, check_deadline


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
