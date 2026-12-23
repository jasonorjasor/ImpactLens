"""Find which Python files, lines, and functions differ between two versions."""

import difflib
import re
from pathlib import Path

from . import function_details
from .domain import symbol_id
from .function_details import source_lines
from .git_reader import run_git
from .parsing import decode_python_source, extract_symbols
from .request_budget import check_deadline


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


def _parse_line_ranges(diff):
    """Added and removed line numbers per path, read from `git diff --unified=0` output."""
    changed = {}
    current_path = old_line = new_line = None
    pattern = re.compile(r"@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@")

    for line in diff.splitlines():
        check_deadline()
        if line.startswith("diff --git "):
            current_path = old_line = new_line = None
        elif old_line is None and line.startswith(("--- a/", "+++ b/")):
            # Git ends a header path with a tab when the path contains a space.
            current_path = line[6:].removesuffix("\t")
        elif line.startswith("@@"):
            match = pattern.match(line)
            if match:
                old_line, new_line = int(match.group(1)), int(match.group(2))
                changed.setdefault(current_path, {"added_lines": set(), "removed_lines": set()})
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
    return changed


def changed_python_line_ranges(repository, base_commit, target_commit=None):
    # Fixed prefixes and no color, so personal Git settings cannot change the format parsed above.
    arguments = ["diff", "--unified=0", "--no-renames", "--no-color", "--no-ext-diff",
                 "--src-prefix=a/", "--dst-prefix=b/", base_commit]
    if target_commit is not None:
        arguments.append(target_commit)
    changed = _parse_line_ranges(run_git(repository, *arguments, "--", "*.py"))

    if target_commit is None:
        for path in untracked_python_files(repository):
            try:
                source = (Path(repository) / path).read_bytes()
            except OSError:
                continue
            line_count = len(source.splitlines())
            if line_count:
                ranges = changed.setdefault(path, {"added_lines": set(), "removed_lines": set()})
                ranges["added_lines"].update(range(1, line_count + 1))

    # analyze_commit reports file names that are not UTF-8; they cannot appear in a JSON report.
    return {path: ranges for path, ranges in changed.items() if path and _is_utf8(path)}


class _FileVersion:
    """One version of a file. ``functions`` is None when the source cannot be parsed."""

    def __init__(self, source):
        self.functions = None
        self.lines = []
        try:
            text = decode_python_source(source)
            self.functions = {
                symbol["qualname"]: symbol for symbol in extract_symbols(text)
                if symbol["kind"] in {"function", "async_function"}
            }
            self.lines = source_lines(text)
        except (SyntaxError, UnicodeDecodeError):
            pass


def _lines_inside(symbol, line_numbers):
    return [line for line in sorted(line_numbers) if symbol["line_start"] <= line <= symbol["line_end"]]


def _touched_functions(ranges, old, new):
    """Functions with an added or removed line, as {qualname: (symbol, added lines, removed lines)}."""
    touched = {}
    for name, symbol in new.items():
        added = _lines_inside(symbol, ranges["added_lines"])
        if added:
            touched[name] = (symbol, added, [])
    for name, symbol in old.items():
        removed = _lines_inside(symbol, ranges["removed_lines"])
        if removed:
            current, added, _ = touched.get(name, (new.get(name, symbol), [], []))
            touched[name] = (current, added, removed)
    return touched


def _change_type(name, old, new, renamed):
    if name not in new:
        return "deleted"
    if old is None:
        return None
    if name not in old:
        return "added"
    return "renamed" if renamed else None


def _file_history(repository, base_commit, target_commit):
    """Which files were deleted, moved ({new path: old path}), or added."""
    deleted, renamed, added = python_file_changes(repository, base_commit, target_commit)
    if target_commit is None:
        untracked = untracked_python_files(repository)
        renamed.update(detect_untracked_renames(repository, base_commit, deleted, untracked))
        created = untracked - set(renamed)
        if created:
            listing = run_git(repository, "ls-tree", "-r", "--name-only", "-z", base_commit, "--")
            added = added | (created - set(listing.split("\0")))
    return deleted, renamed, added


def changed_symbols(repository, base_commit, target_commit=None):
    repository = Path(repository).resolve()
    changed_ranges = changed_python_line_ranges(repository, base_commit, target_commit)
    deleted, renamed, added = _file_history(repository, base_commit, target_commit)
    moved_away = set(renamed.values())
    symbols = []
    diff_lines = 0

    for path, ranges in changed_ranges.items():
        check_deadline()
        if path in moved_away:
            continue
        try:
            if path in deleted:
                source = b""
            elif target_commit is None:
                source = (repository / path).read_bytes()
            else:
                source = run_git(repository, "show", f"{target_commit}:{path}", binary=True)
        except OSError:
            continue
        new = _FileVersion(source)
        if new.functions is None:
            continue
        previous_path = renamed.get(path, path)
        old = _FileVersion(
            b"" if path in added else run_git(repository, "show", f"{base_commit}:{previous_path}", binary=True))

        for name, (symbol, added_lines, removed_lines) in _touched_functions(ranges, old.functions or {}, new.functions).items():
            changed = {
                "id": symbol_id(path, name),
                "path": path,
                "qualname": name,
                "line_start": symbol["line_start"],
                "line_end": symbol["line_end"],
                "changed_lines": added_lines,
            }
            if removed_lines:
                changed["removed_lines"] = removed_lines
            change_type = _change_type(name, old.functions, new.functions, path in renamed)
            if change_type:
                changed["change_type"] = change_type
            if change_type == "renamed":
                changed["previous_id"] = symbol_id(previous_path, name)
            if old.functions is not None and diff_lines < function_details.MAX_REPORT_DIFF_LINES:
                diff = function_details.function_diff(
                    old.lines, old.functions.get(name), new.lines, new.functions.get(name))
                if diff is not None:
                    changed["diff"] = diff
                    diff_lines += len(diff["lines"])
            symbols.append(changed)

    return symbols
