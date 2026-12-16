"""Git-based change analysis for ImpactLens."""

import difflib
import re
import subprocess
from pathlib import Path

from . import function_details
from .function_details import source_lines
from .git_process import GitDiskLimitExceeded, run_git_command
from .repository_loader import RepositoryLoadError
from .analyzer import (
    ImportRootError,
    analyze_sources,
    analyze_repository,
    build_reverse_graph,
    decode_python_source,
    extract_symbols,
    find_impact_paths,
    normalize_import_root,
)
from .graph import build_import_graph, caller_chains, caller_distances, import_dependents, reachable_callers
from .request_budget import AnalysisLimitExceeded, TraversalBudget, check_deadline, command_timeout


GIT_TIMEOUT_SECONDS = 60
MAX_TEST_LINKS = 5000


class AnalysisTimeoutError(RuntimeError):
    pass


class AnalysisGitError(RuntimeError):
    def __init__(self, operation, returncode=None, stderr=None, *, message=None):
        super().__init__(message or (
            "Git could not read the repository during analysis. "
            "Try again. If it keeps failing, report the problem."
        ))
        self.operation = operation
        self.returncode = returncode
        detail = (stderr[:2000].decode("utf-8", errors="replace")
                  if isinstance(stderr, bytes) else str(stderr or "")[:2000])
        self.diagnostic_stderr = " ".join(
            "".join(character if character.isprintable() else " " for character in detail).split()
        )
        if stderr and len(stderr) > 2000:
            self.diagnostic_stderr += " [truncated]"


def run_git(repository, *arguments, binary=False, input_data=None):
    operation = arguments[0] if arguments else "unknown"
    # Otherwise these commands escape non-English file names in their output.
    options = ["-c", "core.quotePath=false"] if operation in {"diff", "ls-files"} else []
    try:
        result = run_git_command(
            ["git", "-C", str(repository), *options, *arguments],
            input_data=input_data,
            timeout=command_timeout(GIT_TIMEOUT_SECONDS),
        )
    except GitDiskLimitExceeded as error:
        raise RepositoryLoadError(str(error)) from error
    except subprocess.TimeoutExpired as error:
        check_deadline()
        raise AnalysisTimeoutError("Analysis Git command timed out") from error
    except subprocess.CalledProcessError as error:
        check_deadline()
        raise AnalysisGitError(operation, error.returncode, error.stderr) from error
    except OSError as error:
        check_deadline()
        message = "Git is required to analyze a repository." if isinstance(error, FileNotFoundError) else None
        raise AnalysisGitError(operation, stderr=str(error), message=message) from error
    check_deadline()
    if binary:
        return result.stdout
    return result.stdout.decode("utf-8", errors="surrogateescape")


def untracked_python_files(repository):
    output = run_git(
        repository,
        "ls-files",
        "--others",
        "--exclude-standard",
        "--",
        "*.py",
    )
    return {path for path in output.splitlines() if path}


def python_file_changes(repository, base_commit, target_commit=None):
    arguments = ["diff", "--name-status", "--find-renames", base_commit]
    if target_commit is not None:
        arguments.append(target_commit)
    output = run_git(repository, *arguments, "--", "*.py")
    deleted = set()
    renamed = {}
    added = set()

    for line in output.splitlines():
        parts = line.split("\t")
        status = parts[0]
        if status.startswith("R") and len(parts) >= 3:
            if _is_utf8(parts[1]) and _is_utf8(parts[2]):
                renamed[parts[2]] = parts[1]
            else:
                deleted.add(parts[1])
                added.add(parts[2])
        elif status == "D" and len(parts) >= 2:
            deleted.add(parts[1])
        elif status == "A" and len(parts) >= 2:
            added.add(parts[1])

    return set(filter(_is_utf8, deleted)), renamed, set(filter(_is_utf8, added))


def detect_untracked_renames(repository, base_commit, deleted, untracked):
    candidates = []
    for new_path in sorted(untracked):
        try:
            new_source = (Path(repository) / new_path).read_bytes().replace(b"\r\n", b"\n")
        except OSError:
            continue

        for old_path in sorted(deleted):
            old_source = run_git(repository, "show", f"{base_commit}:{old_path}", binary=True)
            old_source = old_source.replace(b"\r\n", b"\n")

            similarity = difflib.SequenceMatcher(
                None,
                old_source,
                new_source,
            ).ratio()
            if similarity >= 0.8:
                candidates.append((similarity, old_path, new_path))

    renames = {}
    used_old_paths = set()
    used_new_paths = set()
    for _, old_path, new_path in sorted(candidates, reverse=True):
        if old_path in used_old_paths or new_path in used_new_paths:
            continue
        renames[new_path] = old_path
        used_old_paths.add(old_path)
        used_new_paths.add(new_path)

    return renames


def _is_utf8(path):
    try:
        path.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def changed_python_line_ranges(repository, base_commit, target_commit=None):
    # Fixed prefixes and no color, so personal Git settings cannot change the format parsed below.
    arguments = ["diff", "--unified=0", "--no-renames", "--no-color", "--no-ext-diff",
                 "--src-prefix=a/", "--dst-prefix=b/", base_commit]
    if target_commit is not None:
        arguments.append(target_commit)
    arguments.extend(["--", "*.py"])
    diff = run_git(repository, *arguments)
    changed = {}
    current_path = None
    old_line = None
    new_line = None
    pattern = re.compile(r"@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@")

    for line in diff.splitlines():
        check_deadline()
        # Git ends a header path with a tab when the path contains a space.
        if line.startswith("diff --git "):
            current_path = None
            old_line = None
            new_line = None
        elif old_line is None and line.startswith("--- a/"):
            current_path = line[6:].removesuffix("\t")
        elif old_line is None and line.startswith("+++ b/"):
            current_path = line[6:].removesuffix("\t")
        elif line.startswith("@@"):
            match = pattern.match(line)
            if match:
                old_line = int(match.group(1))
                new_line = int(match.group(2))
                changed.setdefault(
                    current_path,
                    {"added_lines": set(), "removed_lines": set()},
                )
        elif current_path and new_line is not None:
            if line.startswith("+"):
                changed[current_path]["added_lines"].add(new_line)
                new_line += 1
            elif line.startswith("-"):
                changed[current_path]["removed_lines"].add(old_line)
                old_line += 1
            elif line.startswith(" "):
                old_line += 1
                new_line += 1

    if target_commit is None:
        for path in untracked_python_files(repository):
            try:
                source = (Path(repository) / path).read_bytes()
            except OSError:
                continue
            line_count = len(source.splitlines())
            if line_count:
                changed.setdefault(
                    path,
                    {"added_lines": set(), "removed_lines": set()},
                )["added_lines"].update(range(1, line_count + 1))

    # analyze_commit reports file names that are not UTF-8; they cannot appear in a JSON report.
    return {path: ranges for path, ranges in changed.items() if path and _is_utf8(path)}


def changed_python_lines(repository, base_commit, target_commit=None):
    return {
        path: ranges["added_lines"]
        for path, ranges in changed_python_line_ranges(
            repository, base_commit, target_commit
        ).items()
    }


def changed_symbols(repository, base_commit, target_commit=None):
    repository = Path(repository).resolve()
    changed_ranges = changed_python_line_ranges(repository, base_commit, target_commit)
    symbols = []
    diff_lines = 0
    untracked = untracked_python_files(repository) if target_commit is None else set()
    deleted, renamed, added = python_file_changes(repository, base_commit, target_commit)
    if target_commit is None:
        renamed.update(
            detect_untracked_renames(repository, base_commit, deleted, untracked)
        )
    renamed_sources = set(renamed.values())
    unmatched_untracked = untracked - set(renamed)
    base_paths = set(run_git(
        repository, "ls-tree", "-r", "--name-only", "-z", base_commit, "--",
    ).split("\0")) if unmatched_untracked else set()

    for path, ranges in changed_ranges.items():
        check_deadline()
        if path in renamed_sources:
            continue
        added_lines = ranges["added_lines"]
        removed_lines = ranges["removed_lines"]
        try:
            if path in deleted:
                source = b""
            elif target_commit is None:
                source = (repository / path).read_bytes()
            else:
                source = run_git(repository, "show", f"{target_commit}:{path}", binary=True)
        except OSError:
            continue

        try:
            current_symbols = {
                symbol["qualname"]: symbol
                for symbol in extract_symbols(decode_python_source(source))
                if symbol["kind"] in {"function", "async_function"}
            }
        except (SyntaxError, UnicodeDecodeError):
            continue

        previous_path = renamed.get(path, path)
        if path in added or (path in unmatched_untracked and path not in base_paths):
            old_source = b""
        else:
            old_source = run_git(repository, "show", f"{base_commit}:{previous_path}", binary=True)
        try:
            old_symbols = {
                symbol["qualname"]: symbol
                for symbol in extract_symbols(decode_python_source(old_source))
                if symbol["kind"] in {"function", "async_function"}
            }
        except (SyntaxError, UnicodeDecodeError):
            old_symbols = None

        old_lines = source_lines(decode_python_source(old_source)) if old_symbols is not None else []
        new_lines = source_lines(decode_python_source(source))
        matched_symbols = {}
        for symbol in current_symbols.values():
            affected_lines = [
                line
                for line in sorted(added_lines)
                if symbol["line_start"] <= line <= symbol["line_end"]
            ]
            if affected_lines:
                matched_symbols[symbol["qualname"]] = {
                    **symbol,
                    "changed_lines": affected_lines,
                }

        if removed_lines and old_symbols is not None:
            for symbol in old_symbols.values():
                removed = [
                    line
                    for line in sorted(removed_lines)
                    if symbol["line_start"] <= line <= symbol["line_end"]
                ]
                if not removed:
                    continue
                current = current_symbols.get(symbol["qualname"])
                matched_symbols.setdefault(
                    symbol["qualname"],
                    {
                        **(current or symbol),
                        "changed_lines": [],
                    },
                )["removed_lines"] = removed

        for symbol in matched_symbols.values():
            symbol_id = f"{path}::{symbol['qualname']}"
            changed_symbol = {
                "id": symbol_id,
                "path": path,
                "qualname": symbol["qualname"],
                "line_start": symbol["line_start"],
                "line_end": symbol["line_end"],
                "changed_lines": symbol["changed_lines"],
            }
            if "removed_lines" in symbol:
                changed_symbol["removed_lines"] = symbol["removed_lines"]
            if symbol["qualname"] not in current_symbols:
                changed_symbol["change_type"] = "deleted"
            elif path in renamed and old_symbols is not None and symbol["qualname"] in old_symbols:
                changed_symbol["change_type"] = "renamed"
                changed_symbol["previous_id"] = (
                    f"{renamed[path]}::{symbol['qualname']}"
                )
            elif old_symbols is not None and symbol["qualname"] not in old_symbols:
                changed_symbol["change_type"] = "added"
            if old_symbols is not None and diff_lines < function_details.MAX_REPORT_DIFF_LINES:
                name = symbol["qualname"]
                diff = function_details.function_diff(
                    old_lines, old_symbols.get(name), new_lines, current_symbols.get(name))
                if diff is not None:
                    changed_symbol["diff"] = diff
                    diff_lines += len(diff["lines"])
            symbols.append(changed_symbol)

    return symbols


def analyze_commit(repository, commit=None, *, import_root=None):
    if commit is None:
        return analyze_repository(repository, import_root=import_root)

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
        report = analyze_sources({})
        report["errors"] = name_errors
        return report

    output = run_git(
        repository,
        "cat-file",
        "--batch",
        binary=True,
        input_data=b"\n".join(object_id for _, object_id in entries) + b"\n",
    )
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
    report = analyze_sources(sources, import_root=import_root)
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


def resolve_commit(repository, revision):
    commit = run_git(repository, "rev-parse", "--verify", "--end-of-options", f"{revision}^{{commit}}").strip()
    if not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", commit):
        raise ValueError("Git returned an invalid commit ID")
    return commit


def source_evidence(reports, paths, changed, extra_paths=()):
    edges = set()
    identifiers = {
        ("base" if symbol.get("change_type") == "deleted" else "target", symbol["id"])
        for symbol in changed
    }
    for path in [*paths, *extra_paths]:
        symbols = [identifier.removesuffix(" (cycle)") for identifier in path["symbols"]]
        identifiers.update((path["source"], identifier) for identifier in symbols)
        edges.update((path["source"], caller, callee) for callee, caller in zip(symbols, symbols[1:]))

    locations = []
    sites = []
    for source, report in reports.items():
        for file in report["files"]:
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
                    if call.get("receiver_annotation"):
                        site["receiver_annotation"] = call["receiver_annotation"]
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


def suggest_test_files(report, call_graph, changed_ids, changed_paths, source):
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
    dependents = import_dependents(changed_paths & known_paths, build_import_graph(report["files"]))
    for path, chain in sorted(dependents.items(), key=lambda item: (len(item[1]), item[0])):
        if path in test_files and path not in suggestions:
            suggestions[path] = {"path": path, "reason": "import", "distance": len(chain) - 1,
                                 "via": chain, "source": source}
    return list(suggestions.values())


def test_links(report, call_graph, changed_ids, changed_paths, source, *, include_edited=True):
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
    import_graph = build_import_graph(report["files"])
    for changed_path in sorted(changed_paths & known_paths):
        for path, chain in sorted(import_dependents({changed_path}, import_graph).items()):
            if path in test_files:
                links.setdefault(path, []).append({"kind": "import", "changed": changed_path,
                                                   "distance": len(chain) - 1, "source": source, "chain": chain})
    return links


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
    resolved = 0
    for file in files:
        for item in file["imports"]:
            module = item.get("resolved_module")
            if not module:
                continue
            if module in known or module.split(".", 1)[0] in known:
                resolved += 1
                continue
            for folder in folders:
                if f"{folder}.{module}" in known:
                    counts[folder] = counts.get(folder, 0) + 1
                    examples.setdefault(folder, module)
    if not counts:
        return None
    folder, imports = max(sorted(counts.items()), key=lambda item: item[1])
    # Only when most of the project's own imports would resolve from that folder instead.
    if imports < 3 or imports <= resolved:
        return None
    return {"folder": folder, "imports": imports, "example": examples[folder]}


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


def analyze_change(repository, base_commit, target_commit=None, *, import_root=None, detect_import_root=False):
    """Compare two versions. With detect_import_root, a clear import root is used without being asked for;
    the result stays as it was when that folder would make a module name ambiguous."""
    import_root = normalize_import_root(import_root)
    if detect_import_root and import_root is None:
        plain = analyze_change(repository, base_commit, target_commit)
        hint = plain.get("import_root_hint")
        if hint is None:
            return plain
        try:
            rooted = analyze_change(repository, base_commit, target_commit, import_root=hint["folder"])
        except ImportRootError:
            return plain
        return {**rooted, "import_root_detected": hint}
    resolved_base = resolve_commit(repository, base_commit)
    resolved_target = resolve_commit(repository, target_commit) if target_commit is not None else None
    if import_root and not any(
        _contains_import_root(repository, commit, import_root) for commit in (resolved_target, resolved_base)
    ):
        raise ImportRootError(f"Import root {import_root!r} was not found in either version being compared.")
    changed = changed_symbols(repository, resolved_base, resolved_target)
    reports = {"target": analyze_commit(repository, resolved_target, import_root=import_root)}
    changed_paths = set(changed_python_line_ranges(repository, resolved_base, resolved_target))
    deleted, renamed, _ = python_file_changes(repository, resolved_base, resolved_target)
    removed_paths = changed_paths & (deleted | set(renamed.values()))
    if removed_paths or any(symbol.get("change_type") == "deleted" for symbol in changed):
        reports["base"] = analyze_commit(repository, resolved_base, import_root=import_root)
    graphs = {
        source: build_reverse_graph([
            call for file in report["files"] for call in file["calls"]
        ])
        for source, report in reports.items()
    }
    evidence_paths = []
    affected = {"base": [], "target": []}
    changed_ids = {"base": [], "target": []}
    traversal_budget = TraversalBudget()
    evidence_limit = None

    for symbol in changed:
        check_deadline()
        source = "base" if symbol.get("change_type") == "deleted" else "target"
        changed_ids[source].append(symbol["id"])
        found = []
        if evidence_limit is None:
            try:
                find_impact_paths(symbol["id"], graphs[source], traversal_budget, found)
            except AnalysisLimitExceeded as error:
                evidence_limit = {"resource": error.resource, "limit": error.limit}
        paths = [path for path in found if len(path) > 1]
        symbol["impact_paths"] = [
            {"source": source, "symbols": path} for path in paths
        ]
        for evidence in symbol["impact_paths"]:
            if evidence not in evidence_paths:
                evidence_paths.append(evidence)
            for identifier in evidence["symbols"][1:]:
                if identifier not in affected[source]:
                    affected[source].append(identifier)

    if evidence_limit is not None:
        # Paths stopped early, but reachability is complete: keep every affected symbol and test.
        for symbol in changed:
            source = "base" if symbol.get("change_type") == "deleted" else "target"
            for identifier in reachable_callers(symbol["id"], graphs[source]):
                if identifier not in affected[source]:
                    affected[source].append(identifier)

    test_suggestions = suggest_test_files(
        reports["target"], graphs["target"], changed_ids["target"], changed_paths, "target")
    if "base" in reports:
        # Only files in the version under review can be run; deleted tests stay in historical_impact.
        # Use the same paths as the links below, so every suggestion also appears on the map.
        listed = {item["path"] for item in test_suggestions}
        present = {file["path"] for file in reports["target"]["files"]}
        test_suggestions += [
            item for item in suggest_test_files(
                reports["base"], graphs["base"], changed_ids["base"], removed_paths, "base")
            if item["path"] not in listed and item["path"] in present
        ]

    links = [test_links(reports["target"], graphs["target"], changed_ids["target"], changed_paths, "target")]
    if "base" in reports:
        # Former connections to deleted functions. Import links only for files that no longer exist.
        links.append(test_links(reports["base"], graphs["base"], changed_ids["base"], removed_paths, "base",
                                include_edited=False))
    links_limit = _attach_links(test_suggestions, links)
    chains = [{"source": link["source"], "symbols": link["chain"]}
              for item in test_suggestions for link in item["links"] if link["kind"] == "call"]

    target_errors = {error["path"] for error in reports["target"]["errors"]}
    locations, sites = source_evidence(reports, evidence_paths, changed, chains)
    return {
        "schema_version": 3,
        **({"import_root": import_root} if import_root else {}),
        "resolved_commits": {"base": resolved_base, "target": resolved_target},
        "symbol_locations": locations,
        "call_sites": sites,
        "base_commit": base_commit,
        "target_commit": target_commit or "WORKING_TREE",
        "changed_symbols": changed,
        "evidence_paths": evidence_paths,
        **({"evidence_limit": evidence_limit} if evidence_limit else {}),
        "test_suggestions": test_suggestions,
        **({"test_links_limit": links_limit} if links_limit else {}),
        "changed_python_files": sorted(changed_paths),
        **({} if import_root else {"import_root_hint": hint} if (hint := import_root_hint(reports["target"]["files"])) else {}),
        **summarize_impact(reports["target"], changed_ids["target"], affected["target"]),
        "historical_impact": summarize_impact(
            reports.get("base", {"files": []}), changed_ids["base"], affected["base"]
        ),
        "analysis_errors": [
            {"source": source, **error}
            for source, report in reports.items()
            for error in report["errors"]
            if source == "target" or changed_ids["base"] or error["path"] not in target_errors
        ],
        "analysis_warnings": [
            {"source": source, **warning}
            for source, report in reports.items()
            # Older-version framework warnings matter only when deleted functions are traced there.
            if source == "target" or changed_ids["base"]
            for warning in report.get("warnings", [])
        ],
    }


def analyze_working_tree(repository, base_commit="HEAD", *, import_root=None):
    return analyze_change(repository, base_commit, None, import_root=import_root)
