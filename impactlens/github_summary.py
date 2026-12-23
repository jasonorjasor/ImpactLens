"""Write an ImpactLens report as Markdown for a GitHub Actions job summary.

python -m impactlens.github_summary REPOSITORY BASE_COMMIT HEAD_COMMIT [--import-root FOLDER]
"""
import argparse
import sys

from .cli import describe_suggestion
from .domain import split_symbol_id
from .git_analyzer import analyze_change
from .git_reader import AnalysisGitError, AnalysisTimeoutError
from .pytest_facts import is_test_path
from .request_budget import AnalysisLimitExceeded
from .resolution import ImportRootError

NOTE = (
    "> ImpactLens reads source code; it does not run tests. Suggestions come from calls it "
    "could resolve, so an empty section does not mean the change is safe. Calls on object "
    "instances, constructors, and framework hooks are often missed."
)


def _code(text):
    return "`" + text.replace("`", "'") + "`"


def _short(commit):
    return commit[:7] if commit else "working tree"


def _count(number, noun):
    return f"{number} {noun}{'' if number == 1 else 's'}"


def _section(title, items, limit, intro=None):
    lines = ["", f"### {title} ({len(items)})"] + ([intro] if intro and items else [])
    lines.extend(f"- {item}" for item in items[:limit])
    if len(items) > limit:
        lines.append(f"- … and {len(items) - limit} more")
    if not items:
        lines.append("- none")
    return lines


def format_markdown(report, limit=10):
    changed = report["changed_symbols"]
    changed_ids = {symbol["id"] for symbol in changed}
    suggestions = report.get("test_suggestions", [])
    traced = sum(1 for item in suggestions if item["reason"] != "import")
    callers = [
        symbol for symbol in report["affected_symbols"]
        if symbol not in changed_ids and symbol not in report["related_tests"] and not is_test_path(split_symbol_id(symbol)[0])
    ]
    paths = [path for path in report["evidence_paths"] if path["source"] == "target"]

    lines = [
        "## ImpactLens impact summary",
        "",
        f"Compared {_code(_short(report['base_commit']))} (merge base) to "
        f"{_code(_short(report['target_commit']))} (pull request head)."
        + (f" Python import root: {_code(report['import_root'])}"
           f"{' (chosen automatically)' if report.get('import_root_detected') else ''}." if report.get("import_root") else ""),
        "",
        f"**{_count(len(changed), 'changed function')} · {_count(len(callers), 'unchanged caller')} · "
        f"{_count(len(suggestions), 'suggested test file')} ({traced} edited or reached through calls)**",
        "",
        NOTE,
    ]
    if report.get("evidence_limit"):
        stopped = report["evidence_limit"]
        lines += ["", f"> ImpactLens stopped listing impact paths after reaching its limit of {stopped['limit']} "
                      f"{stopped['resource']}, so some paths are missing. Changed functions, callers, and test "
                      "files are complete."]
    lines += _section("Changed functions", [
        _code(symbol["id"]) + (f" ({symbol['change_type']})" if symbol.get("change_type") else "")
        for symbol in changed
    ], limit)
    lines += _section("Suggested test files", [
        f"{_code(item['path'])}: {describe_suggestion(item, _code)}" for item in suggestions
    ], limit, intro="Ranked: edited tests first, then tests reached through calls (fewest steps first), "
                    "then files that only import the changed code (fewest imports first).")
    lines += _section("Unchanged callers", [_code(symbol) for symbol in callers], limit)
    lines += _section("Impact paths", [
        " ← ".join(_code(split_symbol_id(symbol)[1]) for symbol in path["symbols"]) for path in paths
    ], limit)
    history = report.get("historical_impact") or {}
    former_tests = sorted({split_symbol_id(test)[0] for test in history.get("related_tests", [])})
    former_paths = [path for path in report["evidence_paths"] if path["source"] == "base"]
    if former_tests or former_paths:
        lines += ["", "### Before this change",
                  "Connections found in the base version, such as callers of deleted code. "
                  "Unchanged tests here may now fail or need updating."]
        lines += _section("Former related test files", [_code(path) for path in former_tests], limit)
        lines += _section("Former impact paths", [
            " ← ".join(_code(split_symbol_id(symbol)[1]) for symbol in path["symbols"]) for path in former_paths
        ], limit)
    routes = report["affected_routes"]
    if routes:
        lines += _section("Affected routes", [_code(f"{route['method']} {route['path']}") for route in routes], limit)
    grouped = {}
    for item in [*report["analysis_errors"], *report["analysis_warnings"]]:
        grouped.setdefault(item.get("message") or item.get("error"), set()).add(item["path"])
    if grouped:
        total = sum(len(report[key]) for key in ("analysis_errors", "analysis_warnings"))
        lines += ["", "<details>", f"<summary>{_count(total, 'analysis warning')}</summary>", ""]
        for message, files in sorted(grouped.items(), key=lambda entry: -len(entry[1])):
            example = sorted(files)[0]
            lines.append(f"- {message} ({_count(len(files), 'file')}, e.g. {_code(example)})")
        lines += ["", "</details>"]
    return "\n".join(lines) + "\n"


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("repository")
    parser.add_argument("base_commit")
    parser.add_argument("head_commit")
    parser.add_argument("--import-root", metavar="FOLDER")
    parser.add_argument("--limit", type=int, default=10, help="Items shown per section")
    args = parser.parse_args(arguments)
    try:
        report = analyze_change(args.repository, args.base_commit, args.head_commit, import_root=args.import_root,
                                detect_import_root=args.import_root is None)
    except (ImportRootError, AnalysisGitError, AnalysisTimeoutError, AnalysisLimitExceeded) as error:
        print(f"## ImpactLens impact summary\n\nImpactLens could not analyze this change: {error}\n")
        return 1
    sys.stdout.write(format_markdown(report, limit=args.limit))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
