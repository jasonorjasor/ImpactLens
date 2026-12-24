"""Rank the test files a change may affect and keep the evidence for each one."""

from pathlib import PurePosixPath

from .domain import Link
from .graph import caller_chains, caller_distances, import_dependents

MAX_TEST_LINKS = 5000


def plain_name(path):
    """What a file is about, by its name: tests/test_trusted_host.py and trustedhost.py both give trustedhost."""
    stem = PurePosixPath(path).stem.lower().removeprefix("test_").removesuffix("_test")
    return "".join(filter(str.isalnum, stem))


def suggest_test_files(version):
    """Rank test files for a change: edited test files, then tests reached through calls (fewest
    steps first), then test files that only load the changed code through imports (fewest imports
    first). Import-only suggestions are possible effects; they keep a missed call from hiding a test.
    A test file named after a changed file comes first among equals.
    """
    source = version.source
    suggestions = {}
    changed_names = {plain_name(path) for path in version.changed_paths - version.test_files}

    def tie_break(path):
        return plain_name(path) not in changed_names, path

    for path in sorted(version.changed_paths & version.test_files, key=tie_break):
        suggestions[path] = {"path": path, "reason": "edited", "distance": 0, "source": source}

    traced = {}
    for changed_id in version.changed_ids:
        for symbol, distance in caller_distances(changed_id, version.callers).items():
            test = version.tests.get(symbol)
            if test is None or test["path"] in suggestions:
                continue
            entry = traced.setdefault(test["path"], {"distance": distance, "tests": set()})
            entry["distance"] = min(entry["distance"], distance)
            entry["tests"].add(test["qualname"])
    for path, entry in sorted(traced.items(), key=lambda item: (item[1]["distance"], tie_break(item[0]))):
        suggestions[path] = {"path": path, "reason": "call", "distance": entry["distance"],
                             "tests": sorted(entry["tests"]), "source": source}

    dependents = import_dependents(version.changed_paths & version.paths, version.imports)
    for path, chain in sorted(dependents.items(), key=lambda item: (len(item[1]), tie_break(item[0]))):
        if path in version.test_files and path not in suggestions:
            suggestions[path] = {"path": path, "reason": "import", "distance": len(chain) - 1,
                                 "via": chain, "source": source}
    return list(suggestions.values())


def test_links(version):
    """Every connection from a changed function or file to a test file, for the map's evidence.

    A call link names the nearest test function in that file and the call chain from the changed
    function to it. An import link gives the shortest import chain from one changed file. Returns
    (test file, link) pairs; ranking stays with suggest_test_files.
    """
    source = version.source
    links = []

    if source == "target":
        for path in sorted(version.changed_paths & version.test_files):
            links.append((path, Link("edited", path, source, [path])))

    for changed_id in version.changed_ids:
        nearest = {}
        for symbol, chain in caller_chains(changed_id, version.callers, lambda symbol: symbol in version.tests):
            nearest.setdefault(version.tests[symbol]["path"], chain)
        links += [(path, Link("call", changed_id, source, chain)) for path, chain in nearest.items()]

    for changed_path in sorted(version.changed_paths & version.paths):
        for path, chain in sorted(import_dependents({changed_path}, version.imports).items()):
            if path in version.test_files:
                links.append((path, Link("import", changed_path, source, chain)))
    return links


def _attach_links(suggestions, links):
    """Attach links to suggestions, keeping at most MAX_TEST_LINKS, strongest first.
    Returns the total number of links when some were left out."""
    by_path = {}
    for path, link in sorted(links, key=lambda entry: entry[1].rank)[:MAX_TEST_LINKS]:
        by_path.setdefault(path, []).append(link.as_dict())
    for item in suggestions:
        item["links"] = by_path.get(item["path"], [])
    return len(links) if len(links) > MAX_TEST_LINKS else None


def suggest_tests(versions):
    """Ranked test files with their links, and the total number of links when some were left out."""
    suggestions = []
    links = []
    # The base version is analyzed only when the change deletes or moves code.
    for version in versions.values():
        # Only files in the version under review can be run; deleted tests stay in historical_impact.
        listed = {item["path"] for item in suggestions}
        suggestions += [item for item in suggest_test_files(version)
                        if item["path"] not in listed and item["path"] in versions["target"].paths]
        links += test_links(version)
    return suggestions, _attach_links(suggestions, links)
