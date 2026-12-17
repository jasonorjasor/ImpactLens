"""Rank the test files a change may affect and keep the evidence for each one."""

from .graph import build_import_graph, caller_chains, caller_distances, import_dependents

MAX_TEST_LINKS = 5000


def suggest_test_files(report, call_graph, import_graph, changed_ids, changed_paths, source):
    """Rank test files for a change: edited test files, then tests reached through calls (fewest
    steps first), then test files that only load the changed code through imports (fewest imports
    first). Import-only suggestions are possible effects; they keep a missed call from hiding a test.
    """
    tests_by_id = {test["id"]: test for file in report["files"] for test in file["tests"]}
    test_files = {file["path"] for file in report["files"] if file["tests"]}
    suggestions = {}

    for path in sorted(changed_paths & test_files):
        suggestions[path] = {"path": path, "reason": "edited", "distance": 0, "source": source}

    traced = {}
    for changed_id in changed_ids:
        for symbol, distance in caller_distances(changed_id, call_graph).items():
            test = tests_by_id.get(symbol)
            if test is None or test["path"] in suggestions:
                continue
            entry = traced.setdefault(test["path"], {"distance": distance, "tests": set()})
            entry["distance"] = min(entry["distance"], distance)
            entry["tests"].add(test["qualname"])
    for path, entry in sorted(traced.items(), key=lambda item: (item[1]["distance"], item[0])):
        suggestions[path] = {"path": path, "reason": "call", "distance": entry["distance"],
                             "tests": sorted(entry["tests"]), "source": source}

    known_paths = {file["path"] for file in report["files"]}
    dependents = import_dependents(changed_paths & known_paths, import_graph)
    for path, chain in sorted(dependents.items(), key=lambda item: (len(item[1]), item[0])):
        if path in test_files and path not in suggestions:
            suggestions[path] = {"path": path, "reason": "import", "distance": len(chain) - 1,
                                 "via": chain, "source": source}
    return list(suggestions.values())


def test_links(report, call_graph, import_graph, changed_ids, changed_paths, source, *, include_edited=True):
    """Every connection from a changed function or file to a test file, for the map's evidence.

    A call link names the nearest test function in that file and the call chain from the changed
    function to it. An import link gives the shortest import chain from one changed file. Returns
    {test file: [link]}; ranking stays with suggest_test_files.
    """
    tests_by_id = {test["id"]: test for file in report["files"] for test in file["tests"]}
    test_files = {file["path"] for file in report["files"] if file["tests"]}
    links = {}

    if include_edited:
        for path in sorted(changed_paths & test_files):
            links.setdefault(path, []).append(
                {"kind": "edited", "changed": path, "distance": 0, "source": source, "chain": [path]})

    for changed_id in changed_ids:
        nearest = {}
        for symbol, chain in caller_chains(changed_id, call_graph, lambda symbol: symbol in tests_by_id):
            if tests_by_id[symbol]["path"] not in nearest:
                nearest[tests_by_id[symbol]["path"]] = chain
        for path, chain in nearest.items():
            links.setdefault(path, []).append({"kind": "call", "changed": changed_id,
                                               "distance": len(chain) - 1, "source": source, "chain": chain})

    known_paths = {file["path"] for file in report["files"]}
    for changed_path in sorted(changed_paths & known_paths):
        for path, chain in sorted(import_dependents({changed_path}, import_graph).items()):
            if path in test_files:
                links.setdefault(path, []).append({"kind": "import", "changed": changed_path,
                                                   "distance": len(chain) - 1, "source": source, "chain": chain})
    return links


def _attach_links(suggestions, links_by_source):
    """Attach links to suggestions, keeping at most MAX_TEST_LINKS; edited and call links are kept first.
    Returns the total number of links when some were left out."""
    order = {"edited": 0, "call": 1, "import": 2}
    entries = [(path, link) for links in links_by_source for path, items in links.items() for link in items]
    entries.sort(key=lambda entry: (order[entry[1]["kind"]], entry[1]["distance"]))
    by_path = {}
    for path, link in entries[:MAX_TEST_LINKS]:
        by_path.setdefault(path, []).append(link)
    for item in suggestions:
        item["links"] = by_path.get(item["path"], [])
    return len(entries) if len(entries) > MAX_TEST_LINKS else None


def suggest_tests(reports, call_graphs, changed_ids, changed_paths, removed_paths):
    """Ranked test files with their links, and the total number of links when some were left out."""
    paths = {"target": changed_paths, "base": removed_paths}
    suggestions = []
    links = []
    # The base version is analyzed only when the change deletes or moves code.
    for source in ("target", "base"):
        if source not in reports:
            continue
        inputs = (reports[source], call_graphs[source], build_import_graph(reports[source]["files"]),
                  changed_ids[source], paths[source], source)
        # Only files in the version under review can be run; deleted tests stay in historical_impact.
        listed = {item["path"] for item in suggestions}
        present = {file["path"] for file in reports["target"]["files"]}
        suggestions += [item for item in suggest_test_files(*inputs) if item["path"] not in listed and item["path"] in present]
        links.append(test_links(*inputs, include_edited=source == "target"))
    return suggestions, _attach_links(suggestions, links)
