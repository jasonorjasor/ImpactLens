"""Compare two versions of a repository and report what the change can affect."""

from itertools import pairwise
from pathlib import Path

from .analyzer import analyze_repository, analyze_sources, read_imports
from .changes import changed_python_line_ranges, changed_symbols, python_file_changes
from .domain import Version
from .git_reader import fetch_missing_files, resolve_commit, run_git
from .graph import find_impact_paths, reachable_callers
from .request_budget import AnalysisLimitExceeded, TraversalBudget, check_deadline
from .resolution import ImportRootError, import_root_hint, normalize_import_root
from .suggestions import suggest_tests


def read_python_files(repository, commit):
    """The Python files of a commit, and an error for each file name that could not be read."""
    listing = run_git(repository, "ls-tree", "-r", "-z", commit, "--", binary=True)
    entries = []
    name_errors = []
    for record in listing.split(b"\0"):
        check_deadline()
        if not record:
            continue
        metadata, raw_path = record.split(b"\t", 1)
        _, kind, object_id = metadata.split(b" ")
        if kind == b"blob" and raw_path.endswith(b".py"):
            try:
                entries.append((raw_path.decode("utf-8"), object_id))
            except UnicodeDecodeError:
                name_errors.append({"path": raw_path.decode("utf-8", errors="backslashreplace"),
                                    "error": "The file name is not valid UTF-8."})

    if not entries:
        return {}, name_errors

    object_ids = [object_id for _, object_id in entries]
    fetch_missing_files(repository, commit, object_ids)
    output = run_git(repository, "cat-file", "--batch", binary=True, input_data=b"\n".join(object_ids) + b"\n")
    sources = {}
    offset = 0
    for path, object_id in entries:
        check_deadline()
        line_end = output.find(b"\n", offset)
        if line_end < 0:
            raise ValueError("Git returned an incomplete blob header")
        header = output[offset:line_end].split(b" ")
        if len(header) != 3 or header[:2] != [object_id, b"blob"]:
            raise ValueError("Git returned an unexpected blob header")
        size = int(header[2])
        start = line_end + 1
        end = start + size
        if output[end:end + 1] != b"\n":
            raise ValueError("Git returned an incomplete blob")
        sources[path] = output[start:end]
        offset = end + 1

    if offset != len(output):
        raise ValueError("Git returned extra blob data")
    return sources, name_errors


def analyze_commit(repository, commit=None, *, import_root=None):
    if commit is None:
        return analyze_repository(repository, import_root=import_root)
    sources, name_errors = read_python_files(repository, commit)
    report = analyze_sources(sources, import_root=import_root if sources else None)
    report["errors"] = name_errors + report["errors"]
    return report


def summarize_impact(report, changed_ids, affected_symbols):
    impacted_ids = set(changed_ids) | set(affected_symbols)
    affected_routes = [
        {
            "symbol_id": route["id"],
            "method": route["method"],
            "path": route["path"],
            "registration": route["registration"],
        }
        for file in report["files"]
        for route in file["routes"]
        if route["id"] in impacted_ids
    ]
    related_tests = [
        test["id"]
        for file in report["files"]
        for test in file["tests"]
        if test["id"] in impacted_ids
    ]

    return {
        "affected_symbols": affected_symbols,
        "affected_routes": affected_routes,
        "related_tests": related_tests,
    }


def source_evidence(versions, paths, changed, extra_paths=()):
    edges = set()
    identifiers = {
        (_symbol_source(symbol), symbol["id"])
        for symbol in changed
    }
    for path in [*paths, *extra_paths]:
        symbols = [identifier.removesuffix(" (cycle)") for identifier in path["symbols"]]
        identifiers.update((path["source"], identifier) for identifier in symbols)
        edges.update((path["source"], caller, callee) for callee, caller in pairwise(symbols))

    locations = []
    sites = []
    for source, version in versions.items():
        for file in version.files:
            check_deadline()
            for symbol in file["symbols"]:
                if (source, symbol["id"]) in identifiers:
                    locations.append({
                        "source": source, "id": symbol["id"], "path": symbol["path"],
                        "qualname": symbol["qualname"], "line_start": symbol["line_start"],
                        "line_end": symbol["line_end"],
                        **{key: symbol[key] for key in ("signature", "description") if key in symbol},
                    })
            for call in file["calls"]:
                if (source, call["caller_id"], call["callee_id"]) in edges:
                    site = {"source": source, "relationship": call.get("relationship", "call"), **{
                        key: call[key] for key in (
                            "caller_id", "callee_id", "path", "line", "line_end", "column",
                            "expression", "resolution", "code", "code_truncated",
                        )
                    }}
                    for key in ("receiver_annotation", "receiver_constructor", "receiver_line"):
                        if call.get(key):
                            site[key] = call[key]
                    sites.append(site)
    return locations, sites


def _contains_import_root(repository, commit, import_root):
    if commit is None:
        root = Path(repository).resolve()
        folder = (root / import_root).resolve()
        return folder.is_relative_to(root) and folder.is_dir()
    directories = run_git(
        repository, "ls-tree", "--full-tree", "-d", "--name-only", "-z", commit, "--", import_root,
        binary=True,
    )
    return import_root.encode("utf-8", errors="surrogateescape") in directories.split(b"\0")


def _comparison(repository, base_commit, target_commit, import_root):
    """Pin both revisions to commit IDs, and check that the import root exists in one of them."""
    resolved = {
        "base": resolve_commit(repository, base_commit),
        "target": resolve_commit(repository, target_commit) if target_commit is not None else None,
    }
    if import_root and not any(_contains_import_root(repository, resolved[source], import_root) for source in ("target", "base")):
        raise ImportRootError(f"Import root {import_root!r} was not found in either version being compared.")
    return resolved


def _symbol_source(symbol):
    return "base" if symbol.get("change_type") == "deleted" else "target"


def _trace_callers(changed, versions):
    """Follow callers of every changed function, adding ``impact_paths`` to each one.

    Returns the unique paths, the affected symbols per version, and the limit that stopped the listing, if any.
    """
    evidence_paths = []
    affected = {"base": {}, "target": {}}
    budget = TraversalBudget()
    evidence_limit = None

    for symbol in changed:
        check_deadline()
        source = _symbol_source(symbol)
        found = []
        if evidence_limit is None:
            try:
                find_impact_paths(symbol["id"], versions[source].callers, budget, found)
            except AnalysisLimitExceeded as error:
                evidence_limit = {"resource": error.resource, "limit": error.limit}
        symbol["impact_paths"] = [{"source": source, "symbols": path} for path in found if len(path) > 1]
        for evidence in symbol["impact_paths"]:
            if evidence not in evidence_paths:
                evidence_paths.append(evidence)
            affected[source].update(dict.fromkeys(evidence["symbols"][1:]))

    if evidence_limit is not None:
        # Paths stopped early, but reachability is complete: keep every affected symbol and test.
        for symbol in changed:
            source = _symbol_source(symbol)
            affected[source].update(dict.fromkeys(reachable_callers(symbol["id"], versions[source].callers)))
    return evidence_paths, {source: list(symbols) for source, symbols in affected.items()}, evidence_limit


def _analysis_problems(reports, deleted_functions):
    """Files that could not be analyzed, and framework code that was not fully traced, in each version."""
    target_errors = {error["path"] for error in reports["target"]["errors"]}
    errors = [
        {"source": source, **error}
        for source, report in reports.items()
        for error in report["errors"]
        if source == "target" or deleted_functions or error["path"] not in target_errors
    ]
    warnings = [
        {"source": source, **warning}
        for source, report in reports.items()
        # Older-version framework warnings matter only when deleted functions are traced there.
        if source == "target" or deleted_functions
        for warning in report.get("warnings", [])
    ]
    return errors, warnings


def _optional(**fields):
    return {name: value for name, value in fields.items() if value}


def _analyze_with_detected_root(repository, base_commit, target_commit):
    target = _comparison(repository, base_commit, target_commit, None)["target"]
    hint = import_root_hint(read_imports(read_python_files(repository, target)[0]))
    if hint is not None:
        try:
            rooted = analyze_change(repository, base_commit, target_commit, import_root=hint["folder"])
            return {**rooted, "import_root_detected": hint}
        except ImportRootError:
            pass
    return analyze_change(repository, base_commit, target_commit)


def analyze_change(repository, base_commit, target_commit=None, *, import_root=None, detect_import_root=False):
    """Compare two versions. With detect_import_root, a clear import root is used without being asked for;
    the result stays as it was when that folder would make a module name ambiguous."""
    import_root = normalize_import_root(import_root)
    if detect_import_root and import_root is None:
        return _analyze_with_detected_root(repository, base_commit, target_commit)
    commits = _comparison(repository, base_commit, target_commit, import_root)
    comparison = (repository, commits["base"], commits["target"])

    changed = changed_symbols(*comparison)
    changed_ids = {"base": [], "target": []}
    for symbol in changed:
        changed_ids[_symbol_source(symbol)].append(symbol["id"])
    changed_paths = set(changed_python_line_ranges(*comparison))
    deleted, renamed, _ = python_file_changes(*comparison)
    removed_paths = changed_paths & (deleted | set(renamed.values()))

    reports = {"target": analyze_commit(repository, commits["target"], import_root=import_root)}
    if removed_paths or changed_ids["base"]:
        reports["base"] = analyze_commit(repository, commits["base"], import_root=import_root)
    touched = {"target": changed_paths, "base": removed_paths}
    versions = {source: Version(source, report, changed_ids[source], touched[source]) for source, report in reports.items()}
    evidence_paths, affected, evidence_limit = _trace_callers(changed, versions)
    test_suggestions, links_limit = suggest_tests(versions)
    chains = [{"source": link["source"], "symbols": link["chain"]}
              for item in test_suggestions for link in item["links"] if link["kind"] == "call"]
    locations, sites = source_evidence(versions, evidence_paths, changed, chains)
    errors, warnings = _analysis_problems(reports, changed_ids["base"])
    return {
        "schema_version": 3,
        **_optional(import_root=import_root),
        "resolved_commits": commits,
        "symbol_locations": locations,
        "call_sites": sites,
        "base_commit": base_commit,
        "target_commit": target_commit or "WORKING_TREE",
        "changed_symbols": changed,
        "evidence_paths": evidence_paths,
        **_optional(evidence_limit=evidence_limit),
        "test_suggestions": test_suggestions,
        **_optional(test_links_limit=links_limit),
        "changed_python_files": sorted(changed_paths),
        **_optional(import_root_hint=None if import_root else import_root_hint(reports["target"]["files"])),
        **summarize_impact(reports["target"], changed_ids["target"], affected["target"]),
        "historical_impact": summarize_impact(
            reports.get("base", {"files": []}), changed_ids["base"], affected["base"]
        ),
        "analysis_errors": errors,
        "analysis_warnings": warnings,
    }


def analyze_working_tree(repository, base_commit="HEAD", *, import_root=None):
    return analyze_change(repository, base_commit, None, import_root=import_root)
