"""What a function is and what changed in it, taken only from its source."""

import ast
import difflib

MAX_TEXT = 300
MAX_LINE = 240
CONTEXT_LINES = 3
MAX_DIFF_LINES = 80
MAX_COMPARED_LINES = 2000
MAX_REPORT_DIFF_LINES = 4000


def _shorten(text, limit):
    return text if len(text) <= limit else text[:limit - 1] + "…"


def describe(node):
    """The signature, and the first paragraph of the docstring when the author wrote one."""
    prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
    returns = f" -> {ast.unparse(node.returns)}" if node.returns else ""
    details = {"signature": _shorten(f"{prefix} {node.name}({ast.unparse(node.args)}){returns}", MAX_TEXT)}
    docstring = ast.get_docstring(node) or ""
    description = " ".join(docstring.strip().split("\n\n")[0].split())
    # An escaped surrogate such as "\\ud800" is valid Python but cannot be sent as JSON.
    description = description.encode("utf-8", errors="replace").decode("utf-8")
    if description:
        details["description"] = _shorten(description, MAX_TEXT)
    return details


def source_lines(source):
    return source.replace("\r\n", "\n").replace("\r", "\n").split("\n")


def function_diff(old_lines, old_symbol, new_lines, new_symbol):
    """Compare the two versions of one function. A missing version means it was added or deleted.
    Returns None when the function is too long to compare."""
    old_start = old_symbol["line_start"] if old_symbol else 1
    new_start = new_symbol["line_start"] if new_symbol else 1
    old = old_lines[old_start - 1:old_symbol["line_end"]] if old_symbol else []
    new = new_lines[new_start - 1:new_symbol["line_end"]] if new_symbol else []
    if len(old) + len(new) > MAX_COMPARED_LINES:
        return None

    lines = []
    added = removed = 0
    old_end = new_end = 0
    groups = difflib.SequenceMatcher(None, old, new).get_grouped_opcodes(CONTEXT_LINES)
    for group in groups:
        if group[0][1] > old_end or group[0][3] > new_end:
            lines.append({"kind": "skipped", "text": ""})
        for operation, old_from, old_to, new_from, new_to in group:
            if operation == "equal":
                lines += [{"kind": "same", "old": old_start + old_from + index, "new": new_start + new_from + index, "text": text}
                          for index, text in enumerate(new[new_from:new_to])]
                continue
            lines += [{"kind": "removed", "old": old_start + index, "text": old[index]} for index in range(old_from, old_to)]
            lines += [{"kind": "added", "new": new_start + index, "text": new[index]} for index in range(new_from, new_to)]
            removed += old_to - old_from
            added += new_to - new_from
        old_end, new_end = group[-1][2], group[-1][4]
    if lines and (old_end < len(old) or new_end < len(new)):
        lines.append({"kind": "skipped", "text": ""})

    diff = {"added": added, "removed": removed,
            "lines": [{**line, "text": _shorten(line["text"], MAX_LINE)} for line in lines[:MAX_DIFF_LINES]]}
    if len(lines) > MAX_DIFF_LINES:
        diff["truncated"] = True
    return diff
