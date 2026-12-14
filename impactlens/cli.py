import argparse
import json
from pathlib import Path

from .analyzer import ImportRootError, normalize_import_root
from .git_analyzer import AnalysisGitError, AnalysisTimeoutError, analyze_change, analyze_working_tree
from .repository_loader import RepositoryLoadError, is_github_url, normalize_github_url, open_repository
from .request_budget import AnalysisLimitExceeded


def is_test_identifier(identifier):
    relative_path = identifier.split("::", 1)[0]
    path = Path(relative_path)
    return (
        "tests" in path.parts
        or path.name.startswith("test_")
        or path.name.endswith("_test.py")
    )


def format_impact_sections(report, historical=False, changed_ids=()):
    changed_ids = set(changed_ids)
    related_tests = set(report["related_tests"])
    affected = [
        symbol for symbol in report["affected_symbols"]
        if symbol not in changed_ids
        and symbol not in related_tests
        and not is_test_identifier(symbol)
    ]
    code_title = "Historical callers" if historical else "Affected code symbols"
    lines = ["", f"{code_title} ({len(affected)})"]
    lines.extend(f"- {symbol}" for symbol in affected or ["none"])

    routes = report["affected_routes"]
    route_title = "Historical routes" if historical else "Affected routes"
    lines.extend(["", f"{route_title} ({len(routes)})"])
    if routes:
        lines.extend(
            f"- {route['method']} {route['path']} "
            f"({route['symbol_id']}; "
            f"{'changed directly' if route['symbol_id'] in changed_ids else 'reached via dependencies'}"
            f"{'; router declaration, app registration not found; address may be partial' if route.get('registration') == 'declared' else ''})"
            for route in routes
        )
    else:
        lines.append("- none")

    tests = [test for test in report["related_tests"] if test not in changed_ids]
    test_title = "Historical related tests" if historical else "Related tests"
    lines.extend(["", f"{test_title} ({len(tests)})"])
    lines.extend(f"- {test} (reached via dependencies)" for test in tests)
    if not tests:
        lines.append("- changed tests are listed above" if related_tests else "- none")
    return lines


def describe_suggestion(item, code=str):
    """One line saying why a test file is suggested."""
    if item["reason"] == "edited":
        text = "edited in this change"
    elif item["reason"] == "call":
        steps = "1 call step" if item["distance"] == 1 else f"{item['distance']} call steps"
        names = item.get("tests") or []
        text = f"reaches the change in {steps}: " + ", ".join(code(name) for name in names[:3])
        if len(names) > 3:
            text += f" and {len(names) - 3} more"
    else:
        between = item.get("via", [])[1:-1]
        text = "imports the changed code " + (
            "directly" if not between else "through " + " → ".join(code(path) for path in between))
    return text + (" (before this change)" if item.get("source") == "base" else "")


def format_suggestions(report, limit=None):
    suggestions = report.get("test_suggestions", [])
    lines = ["", f"Suggested test files ({len(suggestions)})",
             "Ranked: edited tests, then tests reached through calls, then files that only import the changed code."]
    shown = suggestions if limit is None else suggestions[:limit]
    lines.extend(f"- {item['path']}: {describe_suggestion(item)}" for item in shown)
    if not suggestions:
        lines.append("- none")
    elif len(shown) < len(suggestions):
        lines.append(f"- {len(suggestions) - len(shown)} more (use --all-paths)")
    return lines


def format_report(report, max_paths=20):
    lines = [
        "ImpactLens",
        f"Comparison: {report['base_commit']} -> {report['target_commit']}",
    ]
    if report.get("import_root"):
        lines.append(f"Python import root: {report['import_root']}")
    lines.append("")

    changed = report["changed_symbols"]
    target_changed_ids = {
        symbol["id"] for symbol in changed if symbol.get("change_type") != "deleted"
    }
    base_changed_ids = {
        symbol["id"] for symbol in changed if symbol.get("change_type") == "deleted"
    }
    lines.append(f"Changed symbols ({len(changed)})")
    if changed:
        for symbol in changed:
            details = []
            if symbol.get("change_type"):
                details.append(symbol["change_type"])
            if symbol.get("previous_id"):
                details.append(f"from {symbol['previous_id']}")
            if symbol["changed_lines"]:
                changed_lines = ", ".join(
                    str(line) for line in symbol["changed_lines"]
                )
                details.append(f"lines: {changed_lines}")
            if symbol.get("removed_lines"):
                removed_lines = ", ".join(str(line) for line in symbol["removed_lines"])
                details.append(f"removed lines (base): {removed_lines}")
            detail = f" ({'; '.join(details)})" if details else ""
            lines.append(f"- {symbol['id']}{detail}")
    else:
        lines.append("- none")

    lines.extend(["Results from the target version:"])
    lines.extend(format_impact_sections(report, changed_ids=target_changed_ids))
    paths = report["evidence_paths"]
    if base_changed_ids:
        lines.extend(["", "Historical results come from the base version; they may no longer exist or depend on the deleted code."])
        lines.extend(format_impact_sections(
            report["historical_impact"], historical=True, changed_ids=base_changed_ids
        ))
    lines.extend(format_suggestions(report, max_paths))
    lines.extend(["", f"Impact paths ({len(paths)})"])
    if report.get("evidence_limit"):
        limit = report["evidence_limit"]
        lines.append(
            f"Some impact paths are missing: ImpactLens stopped listing paths after reaching its limit of "
            f"{limit['limit']} {limit['resource']}. Affected symbols, routes, and tests above are complete."
        )
    visible_paths = paths if max_paths is None else paths[:max_paths]
    if visible_paths:
        for path in visible_paths:
            label = "base, historical" if path["source"] == "base" else "target"
            lines.append(f"- [{label}] {' -> '.join(path['symbols'])}")
    else:
        lines.append("- no caller paths found" if changed else "- none")
    if len(visible_paths) < len(paths):
        remaining = len(paths) - len(visible_paths)
        lines.append(f"- {remaining} more paths (use --all-paths)")

    sites = report.get("call_sites", [])
    if sites:
        lines.extend(["", f"Source evidence ({len(sites)})"])
        for site in sites if max_paths is None else sites[:max_paths]:
            commit = report["resolved_commits"][site["source"]] or "WORKING_TREE"
            relation = "depends on (FastAPI Depends)" if site.get("relationship") == "fastapi_dependency" else "calls"
            match = f"{site['resolution']} match"
            if site.get("receiver_annotation"):
                match = f"parameter annotation {site['receiver_annotation']}"
            lines.append(
                f"- [{site['source']} {commit}] {site['caller_id']} {relation} {site['callee_id']} "
                f"at {site['path']}:{site['line']} (column {site['column']}; {match})"
            )
            lines.append(f"  {site['code']}{' …' if site['code_truncated'] else ''}")
        if max_paths is not None and len(sites) > max_paths:
            lines.append(f"- {len(sites) - max_paths} more call sites (use --all-paths)")

    errors = report["analysis_errors"]
    if errors:
        lines.extend(["", f"Files not analyzed ({len(errors)})"])
        lines.extend(
            f"- [{item['source']}] {item['path']}: {item['error']}"
            for item in errors
        )
        lines.append("Results may be incomplete.")

    warnings = report.get("analysis_warnings", [])
    if warnings:
        lines.extend(["", f"Analysis limitations ({len(warnings)})"])
        lines.extend(f"- [{item['source']}] {item['path']}:{item['line']}: {item['message']}" for item in warnings)
        lines.append("Routes or dependencies may be missing.")

    return "\n".join(lines)


def build_parser():
    parser = argparse.ArgumentParser(
        description="Analyze the impact of a Python change between two commits or against the working tree."
    )
    parser.add_argument(
        "repository",
        help="Path to a local Git repository or a public GitHub URL",
    )
    parser.add_argument("base_commit", help="Older commit to compare")
    parser.add_argument(
        "target_commit",
        nargs="?",
        help="Newer commit to analyze",
    )
    parser.add_argument(
        "--working-tree",
        action="store_true",
        help="Compare the current files against the base commit",
    )
    parser.add_argument(
        "--import-root", metavar="FOLDER",
        help="Repository-relative folder used as the Python import root, such as backend or src",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Print the report as JSON",
    )
    parser.add_argument(
        "--all-paths",
        action="store_true",
        help="Print every impact path in human-readable output",
    )
    return parser


def main(arguments=None):
    parser = build_parser()
    args = parser.parse_args(arguments)
    try:
        import_root = normalize_import_root(args.import_root)
        options = {"import_root": import_root} if import_root else {}
        if args.working_tree:
            if args.target_commit is not None:
                parser.error("target_commit cannot be used with --working-tree")
            with open_repository(args.repository) as repository:
                report = analyze_working_tree(repository, args.base_commit, **options)
        else:
            if args.target_commit is None:
                parser.error("target_commit is required unless --working-tree is used")
            if is_github_url(args.repository):
                with open_repository(
                    args.repository,
                    args.base_commit,
                    args.target_commit,
                ) as repository:
                    report = analyze_change(
                        repository,
                        args.base_commit,
                        args.target_commit,
                        **options,
                    )
            else:
                with open_repository(args.repository) as repository:
                    report = analyze_change(
                        repository,
                        args.base_commit,
                        args.target_commit,
                        **options,
                    )
    except (ImportRootError, RepositoryLoadError, AnalysisTimeoutError, AnalysisGitError, AnalysisLimitExceeded) as error:
        parser.error(str(error))

    if is_github_url(args.repository):
        report["repository_url"] = normalize_github_url(args.repository).removesuffix(".git")
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        max_paths = None if args.all_paths else 20
        print(format_report(report, max_paths=max_paths))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
